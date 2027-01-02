import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as yieldToTerminal } from "node:timers/promises";
import { getAgentDir, VERSION, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, stripTerminalSequences, truncateToWidth, type Component } from "@earendil-works/pi-tui";
// Runtime layout: the managed agent's npm directory links to the image inventory.
// Package auto-discovery is filtered; this adapter initializes the native UI once.
import openTui from "../npm/node_modules/pi-open-tui/extensions/open-tui/index.ts";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Entrypoint owns configuration writes. Validate before native activation so an
// unsafe restored file cannot reach upstream's ordinary path-based config read.
function validateConfig(ctx: ExtensionContext): boolean {
	let descriptor: number | undefined;
	try {
		descriptor = openSync(join(getAgentDir(), "open-tui.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		if (!fstatSync(descriptor).isFile()) throw new Error("Unsafe configuration");
		const config: unknown = JSON.parse(readFileSync(descriptor, "utf8"));
		if (!record(config)) throw new Error("Invalid configuration");
		for (const key of ["icons", "thinkingPeek", "footerSegments", "telemetry"]) {
			if (config[key] !== undefined && !record(config[key])) throw new Error("Invalid configuration");
		}
		return true;
	} catch {
		ctx.ui.notify("Open TUI configuration could not be safely read; using Pi's built-in UI.", "warning");
		return false;
	} finally {
		if (descriptor !== undefined) closeSync(descriptor);
	}
}

function boundProperty(target: object, key: PropertyKey): unknown {
	const value = Reflect.get(target, key, target);
	return typeof value === "function" ? value.bind(target) : value;
}

const BLOCK_MARK = [
	"███ ██  ███ █   ██ ",
	"█   █ █ █   █   █ █",
	"█   █ █ ██  █   ██ ",
	"███ ██  █   ███ █ █",
];

// Brand the rendered native header without owning its layout or lifecycle.
function brandHeaderLine(line: string, index: number, width: number, accent: (text: string) => string): string {
	if (index === 0) {
		if (width < 24) return accent(`CODEFLARE v${VERSION}`);
		const nativeTitle = `${accent("Pi")} v${VERSION}`;
		if (line.includes(nativeTitle)) {
			const title = line.replace(nativeTitle, `${accent("CODEFLARE")} v${VERSION}`);
			return truncateToWidth(title, width - 1, "") + accent("╮");
		}
	}
	const mark = BLOCK_MARK[index - 3];
	if (!mark) return line;
	const plain = stripTerminalSequences(line);
	// The first pane contains only the native mark on these rows. Leave the
	// divider and tips pane intact, and do not rewrite unrecognized layouts.
	const divider = plain.indexOf("│", 1);
	if (!plain.startsWith("│") || divider < 0 || !/^ *█[█ ]*$/u.test(plain.slice(1, divider))) return line;
	const paneEnd = divider === plain.length - 1 ? divider : divider - 1;
	const padding = paneEnd - 1 - mark.length;
	if (padding < 0) return line;
	const left = Math.floor(padding / 2);
	return sliceByColumn(line, 0, 1) + " ".repeat(left) + accent(mark) + " ".repeat(padding - left)
		+ sliceByColumn(line, paneEnd, width - paneEnd);
}

// Theme previews repaint the native UI without starting a new session. Report
// transitions only; never send a theme name or user-controlled terminal bytes.
function isClassicPrimary() {
	return process.env.TERMINAL_ID === "1" && process.env.HERDR_ENV !== "1" && process.env.MANUAL_TAB !== "1";
}
let classicTheme: boolean | undefined;
function reportClassicTheme(enabled: boolean) {
	if (!isClassicPrimary()) return;
	if (classicTheme === enabled) return;
	classicTheme = enabled;
	process.stdout.write(enabled ? "\x1b]6973;1\x07" : "\x1b]6973;0\x07");
}

// Open TUI selects its tips once per header. Reuse just the last frame;
// Pi can preview a theme in place, so sampling its actual colors matters.
function memoizeHeader(component: Component, ctx: ExtensionContext, pi: ExtensionAPI): Component {
	let previous: readonly unknown[] | undefined;
	let lines: string[] = [];
	return new Proxy(component, {
		get(target, property) {
			if (property === "invalidate") return () => {
				previous = undefined;
				target.invalidate();
			};
			if (property !== "render") return boundProperty(target, property);
			return (width: number) => {
				const theme = ctx.ui.theme, model = ctx.model;
				const inputs = [width, ctx.cwd, model?.provider, model?.id, pi.getThinkingLevel(), theme.name,
					theme.fg("accent", "a"), theme.fg("muted", "m"), theme.fg("dim", "d")];
				if (!previous || inputs.some((value, index) => value !== previous![index])) {
					lines = target.render(width);
					previous = inputs;
				}
				return lines.slice();
			};
		},
	});
}

function terminalContext<T extends ExtensionContext>(ctx: T, pi: ExtensionAPI): T {
	const ui = new Proxy(ctx.ui, {
		get(target, key) {
			if (key !== "setHeader" && key !== "setFooter") return boundProperty(target, key);
			return (factory?: (...args: unknown[]) => Component) => Reflect.apply(target[key], target, [
				factory && ((...args: unknown[]) => {
					const component = factory(...args);
					const bounded = new Proxy(component, {
						get(target, property) {
							if (property !== "render") return boundProperty(target, property);
							return (width: number) => {
								if (width <= 0) return [];
								const accent = (text: string) => ui.theme.fg("accent", text);
								return target.render(width).map((line, index) => truncateToWidth(
									key === "setHeader" ? brandHeaderLine(line, index, width, accent) : line, width, "",
								));
							};
						},
					});
					return key === "setHeader" ? memoizeHeader(bounded, ctx, pi) : bounded;
				}),
			]);
		},
	});
	return new Proxy(ctx, {
		get(target, key) {
			if (key === "ui") return ui;
			return boundProperty(target, key);
		},
	});
}

export default function (pi: ExtensionAPI): void {
	let prepared = false;
	openTui(new Proxy(pi, {
		get(target, key) {
			if (key === "on") return (event: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) =>
				Reflect.apply(target.on, target, [event, async (data: unknown, ctx: ExtensionContext) => {
					if (ctx.mode !== "tui" || !ctx.hasUI) return;
					if (event === "session_start") {
						// A zero-row widget follows Pi repaints even with the built-in header.
						if (isClassicPrimary()) {
							const update = () => reportClassicTheme(ctx.ui.theme.name === "Codeflare");
							update();
							ctx.ui.setWidget("codeflare-theme", () => ({
								invalidate() {},
								render() { update(); return []; },
							}), { placement: "belowEditor" });
						}
						prepared = validateConfig(ctx);
					}
					if (event === "session_shutdown" && isClassicPrimary()) {
						ctx.ui.setWidget("codeflare-theme", undefined);
						reportClassicTheme(false);
					}
					if (!prepared) return;
					try {
						const result = await handler(data, terminalContext(ctx, pi));
						// Pi rebuilds the preview after each turn_end handler. Use this existing
						// callback to service pending input before the next synchronous rebuild.
						if (event === "turn_end" && record(data) && data.outcome === "completed"
							&& Array.isArray(data.toolResults) && data.toolResults.length > 0) {
							await yieldToTerminal();
						}
						return result;
					} finally { if (event === "session_shutdown") prepared = false; }
				}]);
			if (key === "registerCommand") return (name: string, command: Parameters<ExtensionAPI["registerCommand"]>[1]) =>
				target.registerCommand(name, { ...command, async handler(args, ctx) {
					if (ctx.mode === "tui" && ctx.hasUI && prepared) await command.handler(args, terminalContext(ctx, pi));
				} });
			return boundProperty(target, key);
		},
	}));
}
