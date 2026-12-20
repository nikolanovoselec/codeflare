// Image-only backport of https://github.com/juicesharp/rpiv-mono/pull/401 at
// 7fd368c0405039facb80ab3ad685fd27fada41bc plus recovery on registration.
// Remove when the locked release passes completion and replay tests unmodified.
/*
MIT License

Copyright (c) 2026 juicesharp

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const completion = `import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { commitState, getState } from "./state/store.ts";
import { sanitizeTerminalText } from "./tool/sanitize.ts";
import { STATE_ENTRY_TYPE, type Task, type TaskDetails } from "./tool/types.ts";

export interface TodoCompletion {
	toolCallId: string;
	before: Task;
	after: Task;
}

type Session = ExtensionContext["sessionManager"];
type OnCommitted = (reopen: () => boolean) => void;
type Decision = { allow: false; reason: string } | { allow: true; onCommitted?: OnCommitted };
export type TodoCompletionGuard = (candidate: TodoCompletion) => Decision;

// Pi can load the same package separately for the tool and the consumer. Share
// only the registration table, keyed by the actual manager, not a reusable id.
const key = Symbol.for("@juicesharp/rpiv-todo:completion-guards");
const recoveryKey = Symbol.for("@juicesharp/rpiv-todo:completion-recovery");
type Unresolved = (task: Task) => boolean;
const registry = globalThis as typeof globalThis & {
	[key]?: WeakMap<Session, Set<TodoCompletionGuard>>;
	[recoveryKey]?: WeakMap<Session, (unresolved: Unresolved) => void>;
};

// Only the native tool's module owns the replayed state. Never retain a row
// or an undo handle across replay, even when the new row has the same ID.
export function bindTodoRecovery(pi: ExtensionAPI, session: Session, onReopen: () => void): void {
	registry[recoveryKey] ??= new WeakMap();
	registry[recoveryKey].set(session, unresolved => {
		const id = session.getSessionId();
		for (const task of getState(id).tasks) {
			if (task.status !== "completed" || !unresolved(structuredClone(task))) continue;
			notifyCompletion(pi, id, task, [reopen => { reopen(); }], onReopen);
		}
	});
}

/** Register on session_start. Disposing also revokes outstanding reopen handles. */
export function registerTodoCompletionGuard(session: Session, guard: TodoCompletionGuard, unresolved?: Unresolved): () => void {
	registry[key] ??= new WeakMap();
	const guards = registry[key].get(session) ?? new Set<TodoCompletionGuard>();
	// Each registration has its own lifetime, even for the same function.
	const check: TodoCompletionGuard = (candidate) => guard(candidate);
	if (unresolved) registry[recoveryKey]?.get(session)?.(unresolved);
	guards.add(check);
	registry[key].set(session, guards);
	return () => {
		guards.delete(check);
	};
}

export function clearCompletionGuards(session: Session): void {
	registry[recoveryKey]?.delete(session);
	registry[key]?.get(session)?.clear();
	registry[key]?.delete(session);
}

/** Run admission synchronously: no other tool call can slip in across an await. */
export function checkCompletion(session: Session, candidate: TodoCompletion): string | OnCommitted[] {
	const guards = registry[key]?.get(session);
	const committed: OnCommitted[] = [];
	if (!guards?.size) return committed;
	const failed = \`Completion check failed for #\${candidate.after.id}\`;
	for (const guard of [...guards]) {
		try {
			const decision = guard(structuredClone(candidate));
			if (decision instanceof Promise) {
				// An accidental async guard must neither approve nor leak an unhandled rejection.
				void decision.catch(() => {});
				return failed;
			}
			if (decision.allow === false) return sanitizeTerminalText(decision.reason).trim() || failed;
			if (decision.allow !== true) return failed;
			const notify = decision.onCommitted;
			if (notify !== undefined) {
				if (typeof notify !== "function") return failed;
				committed.push(async (reopen) => {
					if (!guards.has(guard)) return;
					const undo = () => guards.has(guard) && reopen();
					try {
						await notify(undo);
					} catch {
						undo();
					}
				});
			}
		} catch {
			return failed;
		}
	}
	return committed;
}

/** Each real edit replaces the row. Its identity survives edits to other rows,
 * but not a replay, a deletion, or clear followed by reuse of the same id. */
export function notifyCompletion(
	pi: ExtensionAPI,
	sessionId: string,
	task: Task,
	callbacks: OnCommitted[],
	onReopen: () => void,
): void {
	function reopen(): boolean {
		const current = getState(sessionId);
		const index = current.tasks.indexOf(task);
		if (index < 0) return false;
		const tasks = [...current.tasks];
		tasks[index] = { ...task, status: "pending" };
		const next = { tasks, nextId: current.nextId };
		const details: TaskDetails = { action: "update", params: { id: task.id, status: "pending" }, ...next };
		pi.appendEntry(STATE_ENTRY_TYPE, details);
		commitState(sessionId, next);
		onReopen();
		return true;
	}

	for (const notify of callbacks) {
		if (!getState(sessionId).tasks.includes(task)) break;
		void Promise.resolve(notify(reopen)).catch(() => console.warn("[rpiv-todo] Could not reopen task"));
	}
}
`;

// The previous complete backport can also be present in an image fixture.
const bindRecovery = source => source
  .replace('import { clearCompletionGuards }', 'import { bindTodoRecovery, clearCompletionGuards }')
  .replace('if (!ctx.hasUI) return;', 'bindTodoRecovery(pi, ctx.sessionManager, () => todoOverlay?.update());\n\t\tif (!ctx.hasUI) return;');

const files = [
  {
    name: 'index.ts',
    pristine: 'bd70bce30accf9260194eaa54e09228af8c307ba2e012c395e6c4e4ac05c5f79',
    previous: 'e4056eab02fa40bcd9cd6a43a557edfe8d378c70d188c0dc1d2d691c57ba21dd',
    prepared: 'eac4b1d0951d769f1d57a10a539882589c78e7253504d8fb8fa3e1c64f327dad',
    transform: source => bindRecovery(source
      .replace('import { COLLAPSE_KEY_OFF', 'import { clearCompletionGuards } from "./completion.ts";\nimport { COLLAPSE_KEY_OFF')
      .replace('registerTodoTool(pi);', 'registerTodoTool(pi, () => todoOverlay?.update());')
      .replace('s = sid(ctx);', 's = sid(ctx);\n\t\t\tclearCompletionGuards(ctx.sessionManager);')),
  },
  {
    name: 'todo.ts',
    pristine: 'ceff1cfc7ee82d0379b950a10190ee157933f48e6c7f48f2ee6e2d793c8252c7',
    prepared: '99547d94999f8d0bd0052b30f83a553336b51f695bb0434e25d40209a9a3f2f7',
    transform: source => source
      .replace('import { loadConfig,', 'import { checkCompletion, notifyCompletion } from "./completion.ts";\nimport { loadConfig,')
      .replace('registerTodoTool(pi: ExtensionAPI)', 'registerTodoTool(pi: ExtensionAPI, onReopen: () => void = () => {})')
      .replace(`async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const result = applyTaskMutation(getState(sid(ctx)), params.action, params as TaskMutationParams);
			commitState(sid(ctx), result.state);
			const toolResult = buildToolResult(params.action, params as TaskMutationParams, result.state, result.op);
			// Persist the snapshot as a custom entry on the calling session's branch, however the
			// tool was reached: a call made through another tool (\`ctx.executeTool\`, e.g. codemode)
			// never lands as a standalone \`toolResult\`, so its \`details\` alone would not survive
			// replay. Pi's own codemode persists its \`store()\` the same way.
			if (changesState(result.op)) pi.appendEntry(STATE_ENTRY_TYPE, toolResult.details);
			`, `async execute(toolCallId, params, _signal, _onUpdate, ctx) {
			const id = sid(ctx);
			const current = getState(id);
			const input = params as TaskMutationParams;
			const { state, op } = applyTaskMutation(current, params.action, input);
			if (!changesState(op)) return buildToolResult(params.action, input, current, op);

			let committed: (() => void) | undefined;
			if (op.kind === "update" && op.toStatus === "completed" && op.fromStatus !== op.toStatus) {
				const index = state.tasks.findIndex((task) => task.id === op.id);
				const after = state.tasks[index];
				const checks = checkCompletion(ctx.sessionManager, { toolCallId, before: current.tasks[index], after });
				if (getState(id) !== current) {
					return buildToolResult("update", input, getState(id), {
						kind: "error",
						message: "Task list changed; retry",
					});
				}
				if (typeof checks === "string") {
					return buildToolResult("update", input, current, { kind: "error", message: checks });
				}
				if (checks.length) committed = () => notifyCompletion(pi, id, after, checks, onReopen);
			}
			const toolResult = buildToolResult(params.action, input, state, op);
			// Persist the snapshot as a custom entry on the calling session's branch, however the
			// tool was reached: a call made through another tool (\`ctx.executeTool\`, e.g. codemode)
			// never lands as a standalone \`toolResult\`, so its \`details\` alone would not survive
			// replay. Pi's own codemode persists its \`store()\` the same way.
			pi.appendEntry(STATE_ENTRY_TYPE, toolResult.details);
			commitState(id, state);
			committed?.();
			`),
  },
  {
    name: 'completion.ts',
    pristine: undefined,
    previous: '566fecb5c218d25e69ce53df3f592020f434ba9a012c70c31959a9d72c4f61a3',
    prepared: 'd1f55e997a3a98a849d35a4d7d59c099a8c577a3ea8cb066ddf02d49311fde00',
    transform: () => completion,
  },
];

function readSource(path, optional = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat && optional) return undefined;
  if (!stat?.isFile() || stat.nlink !== 1) throw new Error(`Unsafe RPIV Todo file: ${path}`);
  return readFileSync(path, 'utf8');
}
const digest = source => source === undefined ? undefined : createHash('sha256').update(source).digest('hex');

export function patchRpivTodoCompletion(root) {
  const pkg = resolve(root);
  if (realpathSync(pkg) !== pkg || !pkg.endsWith('/node_modules/@juicesharp/rpiv-todo')) {
    throw new Error(`Unsafe RPIV Todo package path: ${pkg}`);
  }
  const manifest = JSON.parse(readSource(join(pkg, 'package.json')));
  if (manifest.name !== '@juicesharp/rpiv-todo' || manifest.version !== '2.16.0') {
    throw new Error(`RPIV Todo ${manifest.version} is not qualified. Review or retire the completion backport.`);
  }
  // Only accept a wholly pristine or wholly prepared package. Validate all
  // inputs and outputs before writing so source drift cannot leave a partial patch.
  const inputs = files.map(file => {
    const path = join(pkg, file.name);
    const source = readSource(path, file.pristine === undefined);
    return { ...file, path, source, hash: digest(source) };
  });
  if (inputs.every(file => file.hash === file.prepared)) return;
  const previous = inputs.every(file => file.hash === (file.previous ?? file.prepared));
  const changes = inputs.filter(file => !previous || file.previous).map(file => {
    if (!previous && file.hash !== file.pristine) throw new Error(`RPIV Todo source changed: ${file.name}`);
    const output = previous && file.name === 'index.ts' ? bindRecovery(file.source) : file.transform(file.source);
    if (digest(output) !== file.prepared) throw new Error(`RPIV Todo output mismatch: ${file.name}`);
    return { path: file.path, output, flag: file.source === undefined ? 'wx' : 'w' };
  });
  for (const { path, output, flag } of changes) writeFileSync(path, output, { flag });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('usage: patch-rpiv-todo-completion.mjs TODO_PACKAGE_ROOT');
  patchRpivTodoCompletion(process.argv[2]);
}
