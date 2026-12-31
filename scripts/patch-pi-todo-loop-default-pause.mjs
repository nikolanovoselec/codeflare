#!/usr/bin/env node
// Apply only to the reviewed npm-ci package, before the installed entrypoint is warmed.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NAME = '@dumbmice/pi-todo-loop';
const VERSION = '0.4.4';
const ENTRYPOINT = './src/index.ts';
const PRISTINE_SHA256 = '908627bf9a98b871a41383615f64772601cb8b33fdbc88d085da60c7c419e4a2';
const PRISTINE = '\n\t\t...initialState(),\n\t\tpaused: false,\n';
const PAUSED = '\n\t\t...initialState(),\n\t\tpaused: true,\n';
const CONTINUE = 'content: decision.hint ? MARKER_BODY_HINT : MARKER_BODY,';
// Give the same wait instruction on every continuation, including the stock hint round.
const GUIDANCE = 'During review or CI, implement and test in isolation immediately. Keep the reviewed checkout clean through triage and acknowledgement. Do not poll or relaunch.'
  + ' Continue ready, authorized work. If nothing can proceed without human input, approval, or an external event, call todo_loop_block once and end the turn. Never repeat a request, reminder, or unchanged status. Resume only on a reply or completion notification.';
const CONTINUE_WITH_GUIDANCE = `content: MARKER_BODY + ${JSON.stringify(' ' + GUIDANCE)},`;

const LOOP_HOOK = `
	let reportedState: string | undefined;
	const reportWorkflowState = (ctx: SessionContext, disabled = isDisabled(ctx)) => {
		const stateValue = disabled ? "unavailable" : state.paused ? "paused" : "enabled";
		if (reportedState === stateValue) return;
		reportedState = stateValue;
		try { pi.events.emit("codeflare:workflow:loop", { session: ctx.sessionManager, state: stateValue }); } catch {}
	};
	pi.on("session_start", (_event: unknown, ctx: SessionContext) => {
		reportedState = undefined;
		reportWorkflowState(ctx);
	});
`;

const BLOCK_RESULT = '\n\t\t\treturn {\n\t\t\t\tcontent: [\n\t\t\t\t\t{\n\t\t\t\t\t\ttype: "text",\n\t\t\t\t\t\ttext: `The loop is stopped until a person replies';

// Pi skips the next model turn only if every result terminates. Don't publish
// a wait from a mixed batch or silence the other tools' results to force a stop.
const WAIT_SNAPSHOT = '\t\t\tconst snapshot = readSnapshot(branchEntries(ctx));\n\t\t\tstate.waiting =';
const STANDALONE_WAIT = `			const entries = branchEntries(ctx);
			const turn = entries.findLast((entry: any) => entry?.type === "message" && entry.message?.role === "assistant") as any;
			const calls = turn?.message.content.filter((part: any) => part.type === "toolCall");
			if (calls?.length !== 1 || calls[0].id !== _id) {
				return {
					content: [{ type: "text", text: "Not waiting. Finish other work first, then call todo_loop_block alone if still needed." }],
					details: undefined,
				};
			}
			const snapshot = readSnapshot(entries);
			state.waiting =`;

const REPLACEMENTS = [
  [PRISTINE, PAUSED],
  // Codeflare defers todo until exact capability activation. Only foreground
  // sessions may use that path; a child must have todo in its active allowlist.
  ['if (Array.isArray(active)) return active.includes("todo");', `if (Array.isArray(active)) {
				if (active.includes("todo")) return true;
				if (!active.includes("capability")) return false;
				try {
					const tools = pi.getAllTools();
					return tools.some((tool: { name: string }) => tool.name === "todo") &&
						!tools.some((tool: { name: string }) => tool.name === "ask_parent");
				} catch { return false; }
			}`],
  ['\n\t// The agent\'s own exit.', `${LOOP_HOOK}\n\t// The agent's own exit.`],
  ['state.reason = "paused by user";', 'state.reason = "paused by user";\n\t\t\t\treportWorkflowState(ctx);'],
  ['\n\t\t\t\tstate.reason = "resumed by user";', '\n\t\t\t\tstate.reason = "resumed by user";\n\t\t\t\treportWorkflowState(ctx);'],
  ['\n\t\t\tif (command === "reset")', '\n\t\t\treportWorkflowState(ctx);\n\t\t\tif (command === "reset")'],
  ['pi.on("turn_end", async (event: any, ctx: SessionContext) => {\n\t\tif (isDisabled(ctx) || state.paused)',
    'pi.on("turn_end", async (event: any, ctx: SessionContext) => {\n\t\tconst disabled = isDisabled(ctx);\n\t\treportWorkflowState(ctx, disabled);\n\t\tif (disabled || state.paused)'],
  [CONTINUE, CONTINUE_WITH_GUIDANCE],
  ['Say what you are waiting for: the human sees it, and the loop resumes when they reply or when that work wakes you.',
    'Call alone as your final action, after all progress reports. The user sees the reason; do not repeat it in chat. Resume on reply or completion.'],
  // Never trim a deployment URL into a different, still-valid destination.
  ['const reason = [...cleaned].slice(0, 200).join("");', `const reason = cleaned;
			if ([...reason].length > 2048) {
				return {
					content: [{ type: "text", text: "Not waiting. Shorten the reason to 2048 characters or fewer." }],
					details: undefined,
				};
			}`],
  [WAIT_SNAPSHOT, STANDALONE_WAIT],
  [BLOCK_RESULT, BLOCK_RESULT.replace('return {', 'return {\n\t\t\t\tterminate: true,')],
  ['`todo-loop: waiting \u2014 ${reason}`', '`loop: waiting: ${reason}`'],
  ['`todo-loop: ${waiting}`', '`loop: ${waiting}`'],
];

// A background reopen can be committed before Pi appends the old completion
// receipt. Keep legacy tool results only as fallback for branches without RPIV.
const STATE_REPLACEMENTS = [
  [` * Both shapes are located by their position, and the newer one wins: preference
 * by type alone would serve a stale list forever if the todo tool stopped
 * writing custom entries partway through a session.`,
    ' * Prefer native snapshots, including an empty list, over delayed tool results.'],
  [`\tlet custom: Task[] | undefined;
\tlet customIndex = -1;
\tlet fallback: Task[] | undefined;
\tlet fallbackIndex = -1;`,
  `\tlet custom: Task[] | undefined;
\tlet fallback: Task[] | undefined;`],
  [`\t\tif (record.type === "custom" && custom === undefined) {
\t\t\tconst found = tasksFromEntry(record);
\t\t\tif (found !== undefined) {
\t\t\t\tcustom = found;
\t\t\t\tcustomIndex = index;
\t\t\t}
\t\t} else if (fallback === undefined) {
\t\t\tconst found = tasksFromEntry(record);
\t\t\tif (found !== undefined) {
\t\t\t\tfallback = found;
\t\t\t\tfallbackIndex = index;
\t\t\t}
\t\t}

\t\tif ((custom !== undefined || fallback !== undefined) && anchor !== "") break;
\t}

\tconst newest =
\t\tcustom !== undefined && (fallback === undefined || customIndex > fallbackIndex)
\t\t\t? custom
\t\t\t: fallback !== undefined
\t\t\t\t? fallback
\t\t\t\t: undefined;
\treturn snapshotFrom(newest ?? [], anchor);`,
  `\t\tif (record.type === "custom") custom ??= tasksFromEntry(record);
\t\telse if (custom === undefined) fallback ??= tasksFromEntry(record);
\t\tif (custom !== undefined && anchor !== "") break;
\t}
\treturn snapshotFrom(custom ?? fallback ?? [], anchor);`],
];

function prepare(path, replacements, digest) {
  if (!lstatSync(path).isFile()) throw new Error('Unsafe Todo Loop package file');
  const current = readFileSync(path, 'utf8');
  const pristine = replacements.reduce((source, [before, after]) => source.replace(after, before), current);
  if (createHash('sha256').update(pristine).digest('hex') !== digest
      || replacements.some(([before]) => pristine.split(before).length !== 2)) {
    throw new Error('Todo Loop source digest or patch anchor changed');
  }
  const patched = replacements.reduce((source, [before, after]) => source.replace(before, after), pristine);
  return () => { if (patched !== current) writeFileSync(path, patched); };
}

function patchTodoLoopDefaultPause(root) {
  if (!lstatSync(root).isDirectory() || !lstatSync(join(root, 'src')).isDirectory()) {
    throw new Error('Unsafe Todo Loop package directory');
  }
  const manifestPath = join(root, 'package.json');
  const sourcePath = join(root, ENTRYPOINT);
  if (!lstatSync(manifestPath).isFile()) {
    throw new Error('Unsafe Todo Loop package file');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.name !== NAME || manifest.version !== VERSION) {
    throw new Error(`Unsupported Todo Loop package; expected ${NAME}@${VERSION}`);
  }
  const entries = manifest.pi?.extensions;
  if (!Array.isArray(entries) || entries.length !== 1 || entries[0] !== ENTRYPOINT) {
    throw new Error('Unsupported Todo Loop extension entrypoint');
  }

  const applyEntry = prepare(sourcePath, REPLACEMENTS, PRISTINE_SHA256);
  const applyState = prepare(join(root, 'src/state.ts'), STATE_REPLACEMENTS,
    'f0475c8ca96dbe08ccb7440e6db5988b998607faa442c7fad14c435c6a917aac');
  applyState();
  applyEntry();
}

try {
  if (process.argv.length !== 3) throw new Error('usage: patch-pi-todo-loop-default-pause.mjs PACKAGE_ROOT');
  patchTodoLoopDefaultPause(process.argv[2]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
