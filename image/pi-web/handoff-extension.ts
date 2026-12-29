import { randomUUID } from "node:crypto";
import {
	closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { EditorComponent, TUI } from "@earendil-works/pi-tui";
import { registerBoundPiStartup } from "./enterprise-pi-startup.ts";
import { writeClassicPiBinding } from "./classic-session-state.mjs";

// REQ-AGENT-272: this reports native evidence, not ownership. Host admits work,
// closes stock sessiond sessions and verifies the terminal process really exited.
type Surface = "chat" | "terminal";
type Binding = { id: string; cwd: string; path: string };
type Owner = {
	generation: number;
	surface: Surface | null;
	phase: "active" | "waiting" | "stopping" | "releasing" | "opening" | "complete" | "failed" | "uncertain" | "cancelled";
	target?: Surface;
	requestId?: string;
	binding?: Binding;
	terminalTicket?: string;
	rebindTerminal?: true;
};

const ticketPattern = /^[A-Za-z0-9_-]{1,128}$/;
const nativeIdPattern = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,126}[A-Za-z0-9])?$/;
const phases = new Set(["active", "waiting", "stopping", "releasing", "opening", "complete", "failed", "uncertain", "cancelled"]);
const runtime = process.env.CODEFLARE_RUNTIME_ROOT || "/run/codeflare";
const stateDir = join(runtime, "pi-web");
const ownerPath = join(stateDir, "owner.json");
const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException)?.code === code;
const matchesBinding = (left: Binding | undefined, right: Binding) =>
	left?.id === right.id && left?.cwd === right.cwd && left?.path === right.path;

function readOwner(generation: number): Owner | undefined | null {
	try {
		const value = JSON.parse(readFileSync(ownerPath, "utf8")) as Owner;
		if (!value || value.generation !== generation || !phases.has(value.phase) ||
			(value.surface !== "terminal" && value.surface !== "chat" && value.surface !== null) ||
			(value.target !== undefined && value.target !== "terminal" && value.target !== "chat") ||
			(value.requestId !== undefined && (typeof value.requestId !== "string" || !value.requestId)) ||
			(value.rebindTerminal !== undefined && (value.rebindTerminal !== true || value.target !== "terminal")) ||
			(value.terminalTicket !== undefined && (typeof value.terminalTicket !== "string" || !ticketPattern.test(value.terminalTicket))) ||
			(value.binding !== undefined && (!value.binding ||
				![value.binding.id, value.binding.cwd, value.binding.path].every((part) => typeof part === "string" && part.length > 0)))) {
			return null;
		}
		return value;
	} catch (error) {
		if (!hasCode(error, "ENOENT")) return null;
		// A dangling link is not absent state and cannot grant the initial ticket.
		try { lstatSync(ownerPath); } catch (statError) { if (hasCode(statError, "ENOENT")) return undefined; }
		return null;
	}
}

function processStartTime(): string | undefined {
	try {
		const stat = readFileSync("/proc/self/stat", "utf8");
		const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
		return start && /^[0-9]+$/.test(start) ? start : undefined;
	} catch { return; }
}

function atomicWrite(path: string, value: string) {
	const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, value, { mode: 0o600, flag: "wx" });
		renameSync(temp, path);
	} finally {
		rmSync(temp, { force: true });
	}
}

function readFileEdge(fd: number, length: number, offset: number): string {
	const buffer = Buffer.alloc(length);
	const count = readSync(fd, buffer, 0, length, offset);
	return buffer.subarray(0, count).toString("utf8");
}

function verifyDiskHeader(fd: number, size: number, binding: Binding) {
	const head = readFileEdge(fd, Math.min(size, 65536), 0);
	const newline = head.indexOf("\n");
	if (newline < 0) throw new Error("Unterminated Pi session header");
	const header = JSON.parse(head.slice(0, newline));
	if (header.type !== "session" || header.id !== binding.id || header.cwd !== binding.cwd) {
		throw new Error("Pi session header no longer matches the binding");
	}
}

// Compare the native header and the last physical entry that an unmodified Pi
// will use as its leaf. Bound the reads; unreadable or ambiguous files cannot
// be released. This is only needed on the final idle boundary, not every poll.
function diskLeaf(binding: Binding): string | null {
	const fd = openSync(binding.path, "r");
	try {
		const stat = fstatSync(fd);
		verifyDiskHeader(fd, stat.size, binding);
		const offset = Math.max(0, stat.size - 1_048_576);
		const tail = readFileEdge(fd, stat.size - offset, offset).trimEnd();
		const lineStart = tail.lastIndexOf("\n");
		if (offset && lineStart < 0) throw new Error("Pi session leaf is too large to verify");
		const entry = JSON.parse(tail.slice(lineStart + 1));
		if (!offset && lineStart < 0 && entry.type === "session") return null;
		if (typeof entry.id !== "string" || entry.type === "session") throw new Error("Invalid Pi session leaf");
		return entry.id;
	} finally {
		closeSync(fd);
	}
}

// Both the image-owned path and the daemon's discovery symlink can be loaded by
// Pi. Claim once per SessionManager even if its loader evaluates both paths.
const claimsKey = Symbol.for("codeflare.pi-web.session-managers");
const globalClaims = globalThis as typeof globalThis & { [claimsKey]?: WeakSet<object> };
const claims = globalClaims[claimsKey] ??= new WeakSet<object>();
const chatInstancesKey = Symbol.for("codeflare.pi-web.chat-instances");
const globalInstances = globalThis as typeof globalThis & { [chatInstancesKey]?: WeakMap<object, string> };
const chatInstances = globalInstances[chatInstancesKey] ??= new WeakMap<object, string>();

type TodoState = "active" | "none" | "unavailable";
type Feedback = { validation: "checking" | "accepted" | "reopened" | "unverified"; reason?: string };
type TodoTask = { id: number; subject: string; status: "pending" | "in_progress" | "completed"; blockedBy: number[] } & Partial<Feedback>;
type Validator = {
	repairing?: boolean;
	state: "enabled" | "paused" | "unavailable";
	running: number;
	queued: number;
	feedback: Map<number, Feedback>;
	leaf?: string | null;
	snapshot?: object;
};
const maxAgents = 999_999;
const validCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= maxAgents;

function validatorDeclaration(event: Record<string, unknown>): Validator | undefined {
	const { state, running, queued, tasks } = event;
	const repairing = state === "paused" && event.repairing === true;
	if ((state !== "enabled" && state !== "paused" && state !== "unavailable") || !Array.isArray(tasks)
		|| !validCount(running) || !validCount(queued) || Object.keys(event).length !== (repairing ? 6 : 5)) return;
	const feedback = new Map<number, Feedback>();
	if (state === "unavailable") return { state, running: 0, queued: 0, feedback };
	for (const row of tasks) {
		if (!row || !Number.isSafeInteger(row.id) || Object.keys(row).some(key => !["id", "validation", "reason"].includes(key))) continue;
		const { id, validation, reason } = row;
		if (validation !== "checking" && validation !== "accepted" && validation !== "reopened" && validation !== "unverified") continue;
		if (feedback.has(id)) return;
		const correction = (validation === "reopened" || validation === "unverified") && typeof reason === "string"
			&& reason.length <= 240 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason);
		feedback.set(id, correction ? { validation, reason } : { validation });
	}
	return { state, running, queued, feedback, repairing };
}

type TodoView = { revision: string; branchEpoch: string; tasks: TodoTask[] | null };
const maxTodoViewBytes = 64 * 1024;

// Only a committed RPIV snapshot can carry a validation result.
function readTodoState(pi: ExtensionAPI, context: ExtensionContext, validator?: Validator): { state: TodoState; tasks: TodoTask[] | null } {
	let legacy: { state: TodoState; tasks: TodoTask[] | null } | undefined;
	const branch = context.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		const native = entry?.type === "custom" && entry.customType === "rpiv-todo-state";
		const result = entry?.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "todo";
		const snapshot = (native ? entry.data : result ? entry.message.details : undefined) as
			{ nextId?: unknown; tasks?: unknown } | undefined;
		if (!snapshot || !Number.isSafeInteger(snapshot.nextId) || !Array.isArray(snapshot.tasks)) {
			if (native) return { state: "unavailable", tasks: null };
			continue;
		}
		// Bind feedback once, not just by task ID: clear + create can recycle
		// a task before Validator sees the next tool_result.
		if (native && validator) validator.snapshot ??= entry;
		let open = false;
		let valid = true;
		const tasks: TodoTask[] = [];
		for (const task of snapshot.tasks) {
			if (!task || !Number.isSafeInteger(task.id) || typeof task.subject !== "string"
				|| !["pending", "in_progress", "completed", "deleted"].includes(task.status)
				|| [task.description, task.activeForm, task.owner].some(value => value !== undefined && typeof value !== "string")
				|| (task.blockedBy !== undefined && !(Array.isArray(task.blockedBy) && task.blockedBy.every(Number.isSafeInteger)))
				|| (task.metadata !== undefined && (!task.metadata || typeof task.metadata !== "object"))) { valid = false; break; }
			if (task.status === "deleted") continue;
			let feedback = native && validator?.snapshot === entry ? validator.feedback.get(task.id) : undefined;
			if ((feedback?.validation === "accepted" || feedback?.validation === "checking") && task.status !== "completed") feedback = undefined;
			if (feedback?.validation === "reopened" && task.status === "completed") feedback = undefined;
			if (task.status !== "completed" || feedback?.validation === "checking" || feedback?.validation === "unverified") open = true;
			tasks.push({ id: task.id, subject: task.subject, status: task.status, blockedBy: task.blockedBy ?? [], ...feedback });
		}
		if (!valid) {
			if (native) return { state: "unavailable", tasks: null };
			continue;
		}
		const value = { state: open ? "active" as const : "none" as const,
			tasks: Buffer.byteLength(JSON.stringify(tasks)) <= maxTodoViewBytes ? tasks : null };
		if (native) return value;
		legacy ??= value;
	}
	return legacy ?? (pi.getAllTools().some(tool => tool.name === "todo") ? { state: "none", tasks: [] } : { state: "unavailable", tasks: null });
}

type WorkflowState = {
	todo: TodoState;
	loop: "enabled" | "paused" | "unavailable";
	goal: "active" | "resumable" | "none" | "unavailable";
};
const workflowStates = {
	loop: new Set(["enabled", "paused", "unavailable"]),
	goal: new Set(["active", "resumable", "none", "unavailable"]),
};

export default function (pi: ExtensionAPI) {
	const generation = Number(process.env.CODEFLARE_PI_GENERATION);
	const ticket = process.env.CODEFLARE_PI_TERMINAL_TICKET;
	const terminal = process.env.CODEFLARE_PI_TERMINAL_PID === String(process.pid) && !!ticket && ticketPattern.test(ticket);
	const surface: Surface = terminal ? "terminal" : "chat";
	if (!Number.isSafeInteger(generation) || generation < 1 ||
		(!terminal && process.env.CODEFLARE_PI_WEB_DAEMON !== "1")) return;

	const startTime = processStartTime();
	if (!startTime) return;
	let instance: string = randomUUID();
	const reportPath = join(stateDir, `${surface}.json`);
	const workflowPath = join(stateDir, "chat-workflow.json");
	const observedWorkflows = new WeakMap<object, Partial<WorkflowState> & { todoView?: TodoView; validator?: Validator }>();
	let publishedWorkflow: string | undefined;
	let agents: { running: number; queued: number } | undefined;
	let refreshAgents: (() => void) | undefined;
	const home = process.env.HOME ?? "";
	const agentDir = process.env.PI_CODING_AGENT_DIR || join(home, ".pi/agent");
	const sessionId = process.env.SESSION_ID ?? "";
	const mode = (terminal ? process.env.HERDR_ENV === "1" : process.env.CODEFLARE_TERMINAL_MODE === "herdr") ? "herdr" : "classic";
	const bindingDir = join(home, ".codeflare", mode, "sessions", `cf-${sessionId}`);
	let savedId: string | undefined;
	let ctx: ExtensionContext | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let unsubscribe: (() => void) | undefined;
	let editorIsIdle: (() => boolean) | undefined;
	let ready = false;
	let sessionStartedAt: number | undefined;
	let resourcesReadyAt: number | undefined;
	let promptRenderedAt: number | undefined;
	let requestStartupRender: (() => void) | undefined;
	let startupQuestionOpenedAt: number | undefined;
	let everPersisted = false;
	let uiPrompt = false;
	// Pi 1.5.2's editor returns before the native prompt promise. A missing
	// managed probe must never turn an in-flight request into idle evidence.
	const promptPending = () => {
		const probe = Reflect.get(globalThis, Symbol.for("codeflare.pi.nativePromptPending"));
		return typeof probe !== "function" || probe() !== false;
	};
	let stopRequested: string | undefined;
	let release: { requestId: string; draft?: string } | undefined;

	const advancedHandover = process.env.SESSION_MODE === "advanced";
	const handover = advancedHandover ? import("/opt/codeflare/pi-agent/extensions/session-handover.ts").catch(() => undefined) : undefined;
	const cloneOffers = new Set<string>();
	const offerAbort = new AbortController();
	let openedOldest: Promise<string | undefined> | undefined;
	let offering = false;
	let nextCloneCheck = 0;

	async function offerNextClone(context: ExtensionContext): Promise<void> {
		const helpers = await handover;
		if (!helpers || context !== ctx || offerAbort.signal.aborted) return;
		const writer = { generation, id: context.sessionManager.getSessionId(), instance };
		const reply = await helpers.requestHandoverMailbox<{ path?: string; oldest?: string }>(runtime,
			{ op: "next-clone", openedOldest: await openedOldest, writer });
		if (!reply || context !== ctx || offerAbort.signal.aborted) return;
		const direct = cloneOffers.values().next().value;
		if (direct) cloneOffers.delete(direct);
		if (reply.path && direct && direct !== reply.path) cloneOffers.add(reply.path);
		const repo = direct ?? reply.path;
		if (!repo) return;
		const saved = helpers.readCloneHandover(repo);
		if (!saved) return;
		const manager = context.sessionManager;
		const active = manager.getSessionId() === saved.id;
		const leaf = manager.getLeafId();
		const warn = () => {
			if (context === ctx && !offerAbort.signal.aborted) {
				context.ui.notify("Pi transcript offer could not be verified; the clone is unchanged.", "warning");
			}
		};
		let comparedStamp: string;
		let action: ReturnType<typeof helpers.decideTranscriptHandover>;
		try {
			comparedStamp = helpers.snapshotHandoverTarget(manager.getSessionDir(), saved.id).stamp;
			const local = active ? { id: saved.id, branch: manager.getBranch(), active: true, openedOldest: reply.oldest }
				: (await helpers.findLocalHandover(manager.getSessionDir(), saved.id))?.saved;
			action = helpers.decideTranscriptHandover(saved, local && { ...local, active });
		} catch { return warn(); }
		if (action === "none" || context !== ctx) return;
		const request = { op: "offer-clone", repo, id: saved.id, blob: saved.blob, action, writer, comparedStamp, leaf };
		const deadline = Date.now() + 30_000;
		let token: string | undefined;
		let missed = 0;
		while (Date.now() < deadline) {
			const result = await helpers.requestHandoverMailbox<string | false | { pending: true }>(runtime, request);
			if (context !== ctx || offerAbort.signal.aborted) return;
			if (typeof result === "string") { token = result; break; }
			if (result === false || (!result && ++missed >= 3)) break;
			await new Promise(resolve => setTimeout(resolve, 250));
		}
		if (context !== ctx || offerAbort.signal.aborted) return;
		if (!token) return warn();
		const yes = await helpers.confirmTranscriptHandover(context.ui, action, repo, offerAbort.signal)
			&& (!active || manager.getLeafId() === leaf);
		if (context !== ctx) return;
		const accepted = await helpers.requestHandoverMailbox<boolean>(runtime,
			{ op: yes ? "resume-clone" : "decline-clone", token, writer });
		if (!yes) return;
		if (!accepted && context === ctx) context.ui.notify("Pi transcript could not be opened; the clone is unchanged.", "warning");
	}

	function accepts(owner: Owner | undefined | null): boolean {
		if (owner === undefined) return terminal && ticket === "initial" && process.env.CODEFLARE_PI_SURFACE === "terminal";
		if (!owner || (terminal && owner.terminalTicket !== ticket)) return false;
		if (owner.phase === "opening" || (terminal && owner.phase === "uncertain")) {
			return owner.target === surface && (owner.surface === null || owner.surface === surface);
		}
		return owner.surface === surface && ["active", "waiting", "stopping", "releasing", "complete", "cancelled", "failed"].includes(owner.phase);
	}

	function frozen(): boolean {
		const owner = readOwner(generation);
		return !!release || !accepts(owner) || owner?.phase === "waiting" || owner?.phase === "stopping" ||
			owner?.phase === "releasing" || owner?.phase === "opening" || owner?.phase === "uncertain";
	}

	function identity(context: ExtensionContext) {
		const manager = context.sessionManager;
		const header = manager.getHeader();
		const path = manager.getSessionFile();
		const id = manager.getSessionId();
		const cwd = manager.getCwd();
		const workspace = realpathSync(join(home, "workspace"));
		const root = join(agentDir, "sessions", `--${workspace.slice(1).replace(/[/:]/g, "-")}--`);
		if (!header || header.type !== "session" || !nativeIdPattern.test(id) || header.id !== id || header.cwd !== cwd ||
			cwd !== workspace || !path || !path.endsWith(`_${id}.jsonl`) || resolve(path) !== path || !path.startsWith(root + sep) ||
			dirname(path) !== root) return;
		// Pi 1.8 leaves a fresh terminal session directory absent until its
		// first conversation write. Prove the existing prefix is canonical.
		let directory = root;
		let stat = lstatSync(directory, { throwIfNoEntry: false });
		while (!stat && terminal && !everPersisted && directory !== home) {
			directory = dirname(directory);
			stat = lstatSync(directory, { throwIfNoEntry: false });
		}
		if (!stat?.isDirectory() || realpathSync(directory) !== directory) return;
		return { id, cwd, path, header };
	}

	function inspect(context: ExtensionContext) {
		const binding = identity(context);
		if (!binding) return;
		let persisted = false;
		try {
			const stat = lstatSync(binding.path);
			everPersisted = true;
			if (!stat.isFile()) return;
			persisted = true;
		} catch (error) {
			if (!hasCode(error, "ENOENT") || everPersisted) return;
		}
		return { binding, persisted };
	}

	function persistBinding(binding: Binding) {
		if (!/^[a-z0-9]{8,24}$/.test(sessionId) || savedId === binding.id) return;
		if (mode === "classic") {
			writeClassicPiBinding(home, sessionId, binding.id, binding.path, { rootOnly: true });
		} else {
			// Verification reads the native header from disk, not just the filename.
			const fd = openSync(binding.path, "r");
			try { verifyDiskHeader(fd, fstatSync(fd).size, binding); } finally { closeSync(fd); }
			mkdirSync(bindingDir, { recursive: true, mode: 0o700 });
			atomicWrite(join(bindingDir, "agent-session-id"), binding.id + "\n");
		}
		savedId = binding.id;
	}

	function sample(closing = false, startupOnly = false) {
		if (!ctx || !ready) return;
		const owner = readOwner(generation);
		if (!accepts(owner) || (startupOnly && owner?.phase !== "active")) return;
		const evidence = inspect(ctx);
		if (!evidence) return;
		const { binding, persisted } = evidence;
		const bound = matchesBinding(owner?.binding, binding);
		if (!terminal && owner?.binding && !bound) return;
		const stopping = terminal && owner?.phase === "stopping" && bound
			&& (owner.target === "chat" || owner.rebindTerminal) ? owner.requestId : undefined;
		if (terminal && owner?.phase === "stopping" && !stopping) return;
		const promptIdle = !uiPrompt && (!terminal || !promptPending() && (closing || editorIsIdle?.() === true));
		if (!stopping || closing) stopRequested = undefined;
		else if ((!ctx.isIdle() || promptIdle) && (stopRequested !== stopping || ctx.hasPendingMessages())) {
			// TUI Abort restores native queued messages to the draft. Do not
			// acknowledge an idle-looking input hook that has not started a run yet.
			ctx.abort();
			stopRequested = stopping;
		}
		const releasing = owner?.phase === "releasing" && owner.target !== undefined && !!owner.requestId
			&& (!terminal || owner.target !== surface || owner.rebindTerminal === true);
		let idle = ctx.isIdle() && !ctx.hasPendingMessages() && promptIdle;
		let leaf = ctx.sessionManager.getLeafId();
		if (!persisted) {
			// Pi defers the file until the first conversation message. A previously
			// seen or populated transcript must never become a new empty session.
			idle &&= !ctx.sessionManager.getEntries().some((entry) => entry.type === "message" || entry.type === "custom_message");
			if (idle) leaf = null;
		}
		const quitting = terminal && closing && !release && !releasing;
		if (releasing || quitting) {
			if (releasing) idle &&= bound;
			if (idle && persisted && diskLeaf(binding) !== leaf) {
				if (closing && !quitting) idle = false;
				else {
					pi.appendEntry("codeflare-handoff-branch", { leaf });
					leaf = ctx.sessionManager.getLeafId();
					idle = diskLeaf(binding) === leaf;
				}
			}
		}
		const released = closing && releasing && idle && (!terminal || release?.requestId === owner?.requestId);
		if (closing && !released && !(quitting && idle)) return;
		if (persisted && (terminal || bound) && !releasing && owner?.phase !== "waiting" && owner?.phase !== "stopping" && owner?.phase !== "opening") {
			persistBinding(binding);
		}
		atomicWrite(reportPath, JSON.stringify({
			generation, pid: process.pid, startTime, instance, ...binding, leaf, idle, persisted,
			...(terminal ? { ticket, promptRenderedAt: uiPrompt ? undefined : promptRenderedAt } : { sessionStartedAt, resourcesReadyAt }),
			...(stopping && stopRequested === stopping ? { stopRequested } : {}),
			...(releasing && idle ? { releaseReady: owner.requestId } : {}),
			...(released ? { released: true, ...(release?.draft ? { draft: release.draft } : {}) } : {}),
			...(quitting && idle ? { quit: true } : {}),
		}) + "\n");
		if (terminal && !closing && !release && releasing && idle && owner?.requestId) {
			const draft = ctx.ui.getEditorText();
			release = { requestId: owner.requestId, ...(draft ? { draft } : {}) };
			ctx.shutdown();
		}
	}

	function publish(closing = false, startupOnly = false) {
		// Withhold evidence on failed I/O or unexpected native state. Host must
		// require this process/instance and a fresh record; age never implies idle.
		try { sample(closing, startupOnly); } catch { /* no evidence */ }
	}

	function publishWorkflow() {
		if (terminal || !ctx || !ready) return;
		try {
			const owner = readOwner(generation);
			const binding = identity(ctx);
			if (!accepts(owner) || !binding || !matchesBinding(owner?.binding, binding)) return;
			const { id, cwd, path } = binding;
			const state = observedWorkflows.get(ctx.sessionManager);
			const running = Math.min(maxAgents, agents?.running ?? 0);
			const queued = Math.min(maxAgents, agents?.queued ?? 0);
			const report = JSON.stringify({ generation, pid: process.pid, startTime, instance, id, cwd, path,
				...(state?.validator?.repairing ? { validatorRepairPending: true } : {}),
				validator: state?.validator?.state ?? "unavailable", ...(running || queued ? { running, queued } : {}),
				loop: state?.loop ?? "unavailable", goal: state?.goal ?? "unavailable", todo: state?.todo ?? "unavailable", todoView: state?.todoView }) + "\n";
			if (report === publishedWorkflow) return;
			atomicWrite(workflowPath, report);
			publishedWorkflow = report;
		} catch { retractWorkflow(); }
	}

	function retractWorkflow() {
		if (publishedWorkflow === undefined) return;
		try {
			// Do not unlink another instance’s report during retirement.
			const info = lstatSync(workflowPath);
			if (info.isFile() && info.size === Buffer.byteLength(publishedWorkflow)
				&& readFileSync(workflowPath, "utf8") === publishedWorkflow) {
				rmSync(workflowPath, { force: true });
			}
		} catch { /* Reporting cannot interrupt native workflow transitions. */ }
		publishedWorkflow = undefined;
	}

	function observeWorkflow<K extends keyof typeof workflowStates>(workflow: K) {
		return pi.events.on(`codeflare:workflow:${workflow}`, (event: unknown) => {
			if (!event || typeof event !== "object") return;
			const { session, state } = event as { session?: object; state?: string };
			if (!session || typeof session !== "object" || !state || !workflowStates[workflow].has(state)) return;
			// The runners can dispatch startup in either order. Stage by exact
			// native manager, and publish only for the claimed Chat context.
			const current = observedWorkflows.get(session) ?? {};
			current[workflow] = state as WorkflowState[K];
			observedWorkflows.set(session, current);
			if (session === ctx?.sessionManager) publishWorkflow();
		});
	}
	function observeValidator() {
		return pi.events.on("codeflare:workflow:validator", (event: unknown) => {
			if (!event || typeof event !== "object" || !("session" in event)) return;
			const { session } = event;
			if (!session || typeof session !== "object" || (ctx && session !== ctx.sessionManager)) return;
			const validator = validatorDeclaration(event);
			if (!validator) return;
			const state = observedWorkflows.get(session) ?? {};
			state.validator = validator;
			observedWorkflows.set(session, state);
			if (ctx && session === ctx.sessionManager) {
				validator.leaf = ctx.sessionManager.getLeafId();
				// Reopening writes a fresh snapshot without invoking the Todo tool.
				updateTodo(ctx);
			}
		});
	}
	const stopObserving = terminal ? [] : [observeWorkflow("loop"), observeWorkflow("goal"), observeValidator()];
	async function observeAgents(context: ExtensionContext) {
		// Capture the root service at startup, before a child can publish its own.
		const entry = "/opt/codeflare/pi-agent/npm/node_modules/@gotgenes/pi-subagents/src/service/service.ts";
		const api = await import(entry).catch(() => undefined);
		const service = api?.getSubagentsService?.();
		if (!service || ctx !== context) return;
		refreshAgents = () => {
			if (ctx !== context) return;
			let running = 0, queued = 0;
			try {
				for (const record of service.listAgents()) {
					if (!record.isBackground) continue;
					if (record.status === "running") running++;
					if (record.status === "queued") queued++;
				}
				agents = running || queued ? { running, queued } : undefined;
			} catch { agents = undefined; }
			publishWorkflow();
		};
		for (const event of ["created", "started", "completed", "failed", "resuming", "resumed"]) {
			stopObserving.push(pi.events.on(`subagents:${event}`, refreshAgents));
		}
		refreshAgents();
	}
	if (advancedHandover) stopObserving.push(pi.events.on("codeflare:repository-cloned", repo => {
		if (typeof repo === "string" && cloneOffers.size < 8) cloneOffers.add(repo);
	}));
	function updateTodo(context: ExtensionContext, branchChanged = false) {
		if (terminal) return;
		try {
			const session = context.sessionManager;
			if (session !== ctx?.sessionManager) return;
			const state = observedWorkflows.get(session) ?? {};
			let value: ReturnType<typeof readTodoState>;
			try { value = readTodoState(pi, context, state.validator); }
			catch { value = { state: "unavailable", tasks: null }; }
			// No native snapshot at publication means no IDs can be bound. Never
			// carry an orphaned correction forward to a future creation.
			if (state.validator && !state.validator.snapshot) state.validator.feedback.clear();
			state.todo = value.state;
			if (branchChanged || !state.todoView || JSON.stringify(state.todoView.tasks) !== JSON.stringify(value.tasks)) {
				state.todoView = { revision: randomUUID(),
					branchEpoch: branchChanged ? randomUUID() : state.todoView?.branchEpoch ?? randomUUID(), tasks: value.tasks };
			}
			observedWorkflows.set(session, state);
			publishWorkflow();
		} catch { /* Stale context cannot publish or interrupt native task changes. */ }
	}
	// Successful waits and terminal Goal outcomes already notify through their
	// owners. Fill only the silent decisions, never echo arguments or tool errors.
	function workflowNotice(tool: string, text: string) {
		if (tool === "todo_loop_block") {
			if (text === "The todo loop is not running in this session, so there is nothing to block.") return "Todo Loop: " + text;
			if (text.startsWith("todo_loop_block needs a reason:")) return "Todo Loop: No wait started. A reason is required.";
			if (text.startsWith("Not waiting. Finish other work first,")) return "Todo Loop: No wait started while other work was running.";
			if (text === "Not waiting. Shorten the reason to 2048 characters or fewer.") return "Todo Loop: No wait started. Shorten the reason to 2048 characters or fewer.";
		}
		if (tool === "goal_complete") {
			if (text.startsWith("Waiting for final Todo validation.")) return "Goal: Waiting for final Todo validation.";
		}
	}
	pi.on("tool_result", (event, context) => {
		if (event.toolName === "todo") updateTodo(context);
		// A queued resume has no created event and only emits resuming on admission.
		if (event.toolName === "subagent" && context.sessionManager === ctx?.sessionManager) refreshAgents?.();
		if (!terminal && context.sessionManager === ctx?.sessionManager && !event.parentToolCallId && event.isError === false
			&& (event.toolName === "todo_loop_block" || event.toolName === "goal_complete")) {
			const part = event.content[0];
			const notice = part?.type === "text" && workflowNotice(event.toolName, part.text);
			if (notice) {
				try { context.ui.notify(notice, "info"); } catch { /* Notification delivery must not change the result. */ }
			}
		}
		// Direct tool results already persist. Nested calls have no transcript result.
		if (terminal || context.sessionManager !== ctx?.sessionManager || event.toolName !== "ask_user_question"
			|| !event.parentToolCallId || event.isError !== false) return;
		const details = event.details as { cancelled?: unknown; answers?: unknown; codeflareDialogIds?: unknown } | undefined;
		if (details?.cancelled !== false || !Array.isArray(details.answers)) return;
		const answers = (details.answers as { question?: string; kind: string; selected?: unknown; answer?: unknown; automatic?: unknown }[]).flatMap(row => {
			if (typeof row?.question !== "string" || !["option", "custom", "multi"].includes(row.kind)) return [];
			const answer = typeof row.answer === "string" && row.answer.trim() ? row.answer : null;
			const selected = row.kind === "multi" && Array.isArray(row.selected)
				? row.selected.filter((label: unknown) => typeof label === "string" && label.trim()) : [];
			const empty = row.kind === "multi" && row.answer === null && Array.isArray(row.selected) && row.selected.length === 0;
			return answer || selected.length || empty ? [{ question: row.question, kind: row.kind, answer,
				...((selected.length || empty) && { selected }), ...(row.automatic === true && { automatic: true }) }] : [];
		});
		if (!answers.length) return;
		const codeflareDialogIds = Array.isArray(details.codeflareDialogIds)
			? details.codeflareDialogIds.filter((id): id is string => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id)) : [];
		try { pi.appendEntry("codeflare-questionnaire-result", { cancelled: false, answers,
			...(codeflareDialogIds.length && { codeflareDialogIds }) }); }
		catch { /* Display history must not interrupt the tool result. */ }
	});
	pi.on("session_tree", (event, context) => {
		const changed = event.oldLeafId !== event.newLeafId;
		const state = observedWorkflows.get(context.sessionManager);
		// The Validator's tree handler may already have declared the target branch.
		if (changed && state?.validator && state.validator.leaf !== event.newLeafId) delete state.validator;
		updateTodo(context, changed);
	});
	pi.on("session_compact", (_event, context) => updateTodo(context));

	function fenceEditor(context: ExtensionContext) {
		const ui = context.ui;
		const previous = ui.getEditorComponent();
		let editor: EditorComponent | undefined;
		let tui: TUI | undefined;
		let matches: ((data: string) => boolean) | undefined;
		let submissions = 0;
		const factory: NonNullable<ReturnType<typeof ui.getEditorComponent>> = (terminalUi, theme, keys) => {
			tui = terminalUi;
			matches = (data) => keys.matches(data, "tui.input.submit") || keys.matches(data, "app.message.followUp") || keys.matches(data, "app.message.dequeue");
			const component = previous?.(terminalUi, theme, keys) ?? new CustomEditor(terminalUi, theme, keys, { embedWorkingStatus: true });
			if (ticket === "initial" && process.env.CODEFLARE_PI_SURFACE === "terminal") {
				requestStartupRender = () => terminalUi.requestRender();
				const render = component.render;
				component.render = width => {
					const lines = render.call(component, width);
					if (promptRenderedAt === undefined && typeof component.onSubmit === "function" && !uiPrompt) {
						promptRenderedAt = Date.now();
						publish(false, true);
					}
					return lines;
				};
			}
			return editor = component;
		};
		ui.setEditorComponent(factory);
		if (!editor?.onSubmit || !tui) return;
		const submit = editor.onSubmit.bind(editor);
		editor.onSubmit = async (text) => {
			if (frozen()) {
				ui.setEditorText(text);
				return;
			}
			submissions++;
			try { await submit(text); } finally { submissions--; }
		};
		// Only the actual prompt editor is fenced. A question/selector has its
		// own focus and receives native keys, including Enter and Escape.
		const promptFocused = () => (tui as TUI & { getFocusedComponent(): unknown }).getFocusedComponent() === editor;
		unsubscribe = ui.onTerminalInput((data) => {
			if (frozen() && promptFocused() && matches?.(data)) return { consume: true };
		});
		editorIsIdle = () => submissions === 0 && ui.getEditorComponent() === factory && promptFocused() && !tui?.hasOverlay();
	}

	function restoreDraft(context: ExtensionContext) {
		try {
			const previous = JSON.parse(readFileSync(reportPath, "utf8"));
			const binding = identity(context);
			if (binding && previous.generation === generation && previous.pid !== process.pid &&
				typeof previous.ticket === "string" && ticketPattern.test(previous.ticket) && previous.ticket !== ticket &&
				previous.released === true && matchesBinding(previous, binding) && typeof previous.draft === "string") {
				context.ui.setEditorText(previous.draft);
			}
		} catch { /* no matching draft */ }
	}

	if (process.env.ENTERPRISE_MODE === "active") {
		registerBoundPiStartup(pi, context => {
			if (context.mode !== (terminal ? "tui" : "rpc")) return false;
			const owner = readOwner(generation);
			if (!accepts(owner) || !owner?.binding) return false;
			try { return matchesBinding(identity(context), owner.binding); } catch { return false; }
		});
	}

	pi.on("session_start", async (event, context) => {
		if (context.mode !== (terminal ? "tui" : "rpc") || claims.has(context.sessionManager)) return;
		claims.add(context.sessionManager);
		if (!terminal) {
			sessionStartedAt = performance.timeOrigin + performance.now();
			// Reload replaces extension code, not the native writer/manager.
			if (event.reason === "reload") instance = chatInstances.get(context.sessionManager) ?? instance;
			chatInstances.set(context.sessionManager, instance);
		}
		ctx = context;
		if (handover && event.reason !== "reload") {
			const branch = context.sessionManager.getBranch();
			openedOldest = handover.then(module => module?.oldestConversationTimestamp(branch));
		}
		const path = context.sessionManager.getSessionFile();
		const initialPath = terminal ? process.env.CODEFLARE_PI_TERMINAL_SESSION_PATH : readOwner(generation)?.binding?.path;
		everPersisted = event.reason === "resume" || (event.reason === "startup" && !!path && path === initialPath);
		try { inspect(context); } catch { /* withhold until the identity can be inspected */ }
		if (terminal && event.reason === "startup") restoreDraft(context);
		if (!terminal) await observeAgents(context);
	});
	pi.on("resources_discover", () => {
		if (!ctx || ready) return;
		if (terminal) fenceEditor(ctx);
		else resourcesReadyAt = performance.timeOrigin + performance.now();
		ready = true;
		publish();
		updateTodo(ctx);
		publishWorkflow();
		timer = setInterval(() => {
			publish();
			if (!handover || offering || !ctx?.hasUI || Date.now() < nextCloneCheck) return;
			nextCloneCheck = Date.now() + 1500;
			offering = true;
			void offerNextClone(ctx).catch(() => {}).finally(() => { offering = false; });
		}, 250);
		timer.unref();
	});
	// Startup questions allow interaction without asserting writer readiness.
	function publishStartupQuestion(context: ExtensionContext, waiting: boolean) {
		try {
			if (terminal) {
				if (process.env.CODEFLARE_PI_SURFACE !== "terminal" || ticket !== "initial" || !accepts(readOwner(generation))) return;
				if (waiting) {
					startupQuestionOpenedAt ??= Date.now();
					promptRenderedAt = undefined;
				}
				if (startupQuestionOpenedAt === undefined) return;
				const closedAt = waiting ? undefined : Date.now();
				atomicWrite(join(stateDir, "terminal-startup-question.json"), JSON.stringify({
					generation, ticket, pid: process.pid, startTime, waiting, openedAt: startupQuestionOpenedAt, closedAt,
				}));
				if (waiting) publish(false, true);
				// Pi may have rendered the restored editor before the end event.
				else if (promptRenderedAt === undefined) requestStartupRender?.();
				return;
			}
			if (ready || context.mode !== "rpc") return;
			const owner = readOwner(generation);
			if (owner?.phase !== "opening" || owner.target !== "chat" || !owner.requestId) return;
			const binding = identity(context);
			if (!binding || !matchesBinding(owner.binding, binding)) return;
			const { id, cwd, path } = binding;
			atomicWrite(join(stateDir, "chat-startup-question.json"), JSON.stringify({
				generation, pid: process.pid, startTime, requestId: owner.requestId, id, cwd, path, waiting,
			}));
		} catch { /* Withhold waiting evidence if the identity cannot be verified. */ }
	}
	pi.on("ui_prompt_start", (event, context) => {
		uiPrompt = true;
		if (terminal || event.kind === "confirm" || event.kind === "select" || event.kind === "input") publishStartupQuestion(context, true);
	});
	pi.on("ui_prompt_end", (_event, context) => {
		uiPrompt = false;
		publishStartupQuestion(context, false);
	});
	pi.on("before_agent_start", () => {
		if (terminal) {
			// Pi 1.5.2 latches Abort once a run starts preparing. A new
			// run has its own latch, even if the switch already stopped one.
			stopRequested = undefined;
			publish();
		}
	});
	pi.on("agent_start", () => {
		// A switch can land during another before_agent_start hook and
		// that hook can unblock before the next receipt poll.
		if (terminal) publish();
	});
	pi.on("session_before_switch", () => ctx && (!terminal || frozen()) ? { cancel: true } : undefined);
	pi.on("session_before_fork", () => ctx && (!terminal || frozen()) ? { cancel: true } : undefined);
	pi.on("session_before_tree", () => ctx && terminal && frozen() ? { cancel: true } : undefined);
	pi.on("session_shutdown", (event) => {
		offerAbort.abort();
		for (const unsubscribe of stopObserving) unsubscribe();
		if (!ctx) return;
		retractWorkflow();
		clearInterval(timer);
		unsubscribe?.();
		if (event.reason === "quit") publish(true);
		claims.delete(ctx.sessionManager);
		ctx = undefined;
	});
}
