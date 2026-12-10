#!/usr/bin/env node
// Apply only to the reviewed npm-ci package, before the installed entrypoint is warmed.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NAME = '@dumbmice/pi-todo-loop';
const VERSION = '0.4.1';
const ENTRYPOINT = './src/index.ts';
const PRISTINE_SHA256 = '83d5d97487a8964f4611b6d54d9dc1bb9a0bd08647c59c2505b3268e9f43115e';
const PRISTINE = '\n\t\t...initialState(),\n\t\tpaused: false,\n';
const PAUSED = '\n\t\t...initialState(),\n\t\tpaused: true,\n';
const CONTINUE = 'content: decision.hint ? MARKER_BODY_HINT : MARKER_BODY,';
const REVIEW_WAIT = 'If you are waiting on PR reviewers or exact-head CI already started, call todo_loop_block once with the pending work and end the turn. Wait for the next completion notification or human reply. Do not poll, relaunch, or post an unchanged status.';
const CONTINUE_WITH_REVIEW_WAIT = `content: (decision.hint ? MARKER_BODY_HINT : MARKER_BODY) + ${JSON.stringify(' ' + REVIEW_WAIT)},`;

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

const REPLACEMENTS = [
  [PRISTINE, PAUSED],
  ['\n\t// The agent\'s own exit.', `${LOOP_HOOK}\n\t// The agent's own exit.`],
  ['state.reason = "paused by user";', 'state.reason = "paused by user";\n\t\t\t\treportWorkflowState(ctx);'],
  ['\n\t\t\t\tstate.reason = "resumed by user";', '\n\t\t\t\tstate.reason = "resumed by user";\n\t\t\t\treportWorkflowState(ctx);'],
  ['\n\t\t\tif (command === "reset")', '\n\t\t\treportWorkflowState(ctx);\n\t\t\tif (command === "reset")'],
  ['pi.on("turn_end", async (event: any, ctx: SessionContext) => {\n\t\tif (isDisabled(ctx) || state.paused)',
    'pi.on("turn_end", async (event: any, ctx: SessionContext) => {\n\t\tconst disabled = isDisabled(ctx);\n\t\treportWorkflowState(ctx, disabled);\n\t\tif (disabled || state.paused)'],
  [CONTINUE, CONTINUE_WITH_REVIEW_WAIT],
  [BLOCK_RESULT, BLOCK_RESULT.replace('return {', 'return {\n\t\t\t\tterminate: true,')],
  ['`todo-loop: waiting \u2014 ${reason}`', '`loop: waiting: ${reason}`'],
  ['`todo-loop: ${waiting}`', '`loop: ${waiting}`'],
];

function patchTodoLoopDefaultPause(root) {
  if (!lstatSync(root).isDirectory() || !lstatSync(join(root, 'src')).isDirectory()) {
    throw new Error('Unsafe Todo Loop package directory');
  }
  const manifestPath = join(root, 'package.json');
  const sourcePath = join(root, ENTRYPOINT);
  if (!lstatSync(manifestPath).isFile() || !lstatSync(sourcePath).isFile()) {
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

  const current = readFileSync(sourcePath, 'utf8');
  const pristine = REPLACEMENTS.reduce((source, [before, after]) => source.replace(after, before), current);
  if (createHash('sha256').update(pristine).digest('hex') !== PRISTINE_SHA256
      || REPLACEMENTS.some(([before]) => pristine.split(before).length !== 2)) {
    throw new Error('Todo Loop source digest or patch anchor changed');
  }
  const patched = REPLACEMENTS.reduce((source, [before, after]) => source.replace(before, after), pristine);
  if (patched !== current) writeFileSync(sourcePath, patched);
}

try {
  if (process.argv.length !== 3) throw new Error('usage: patch-pi-todo-loop-default-pause.mjs PACKAGE_ROOT');
  patchTodoLoopDefaultPause(process.argv[2]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
