// Image PREPARE only: transform the integrity-locked upstream install, never
// the npm archive/lock or a running Pi session. No package code is executed.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const layouts = [
  {
    path: 'src/index.ts',
    pristine: '3c40ea414c1afbc9ed79e430f9c7b68597f1efa3e0c48ff727bd2377cf64170a',
    prepared: '21117ccc9b2096267d935a0fa8d3c357ddb4d0ba68f3bc1dce4de3a513e74479',
    replacements: [
      [`  // Gate nudge delivery on the parent's agent run. agent_settled fires exactly
  // once per run (from a finally block, so it also covers error and abort),
  // whereas agent_end fires once per run segment — retries, auto-compaction and
  // followUp continuations each emit one.`,
      `  // Flush withheld announcements after all tool results, before the next
  // model request. Keep agent_settled as the idle/error/abort fallback; turn_end
  // does not mean the parent's run is idle.`],
      ['  pi.on("agent_start", () => notifications.onParentAgentStart());',
        '  pi.on("agent_start", () => notifications.onParentAgentStart());\n  pi.on("turn_end", (event) => {\n    if (event.outcome === "completed") notifications.onParentTurnEnd();\n  });'],
    ],
  },
  {
    path: 'src/observation/notification.ts',
    pristine: 'c28122cde4de0d068d740bd17bddaec9c2ae1eeffd7215bce9bf84e62756126e',
    prepared: 'ecd11694d210dae195fd6c5788e2fef6cadc4302d6d07a612d2a2b11988f21c3',
    replacements: [
      [`  // pi.sendMessage is fire-and-forget: while the parent's agent run is active,
  // a followUp is handed to a queue the extension cannot recall, yet it is only
  // delivered when the run drains that queue at turn end. A parent that pulls
  // the result in between would receive it twice. So nudges that arrive mid-run
  // are withheld here — where the run's consumption is still consultable — and
  // flushed once the run settles.`,
      `  // pi.sendMessage is fire-and-forget. Withhold mid-run announcements until
  // turn_end so every tool result has landed and consumption is re-checked.
  // Steer then reaches the next model request without waiting for queued
  // followUps to drain. agent_settled remains the idle/error/abort fallback.`],
      ["  /** The parent's agent run became active; nudges are withheld until it settles. */",
        "  /** The parent's agent run became active; withhold until a safe boundary. */"],
      [`  /**
   * The parent's agent run settled. Flush the nudges withheld during it, each
   * re-checking consumption, so a result the parent pulled mid-run is dropped
   * rather than announced a second time.
   */
  onParentAgentSettled(): void {
    this.parentRunActive = false;
    const withheld = this.pending.splice(0);`,
      `  /** All tool results have landed; flush without declaring the run idle. */
  onParentTurnEnd(): void {
    this.flushPending("steer");
  }

  /** Idle fallback, including runs that errored or were aborted. */
  onParentAgentSettled(): void {
    this.parentRunActive = false;
    this.flushPending("followUp");
  }

  private flushPending(deliverAs: "steer" | "followUp"): void {
    if (this.disposed) return;
    const withheld = this.pending.splice(0);`],
      ['        if (entry.kind === "update") this.emitUpdate(entry.record, entry.run, entry.message);\n        else this.emitIndividualNudge(entry.record, entry.run);',
        '        if (entry.kind === "update") this.emitUpdate(entry.record, entry.run, entry.message, deliverAs);\n        else this.emitIndividualNudge(entry.record, entry.run, deliverAs);'],
      ['  private emitUpdate(record: Subagent, run: RunOutcome, message: string): void {',
        '  private emitUpdate(record: Subagent, run: RunOutcome, message: string, deliverAs: "steer" | "followUp" = "followUp"): void {'],
      [`      { deliverAs: "followUp", triggerTurn: true },
    );
  }

  private emitIndividualNudge(record: Subagent, run: RunOutcome): void {`,
      `      { deliverAs, triggerTurn: true },
    );
  }

  private emitIndividualNudge(record: Subagent, run: RunOutcome, deliverAs: "steer" | "followUp" = "followUp"): void {`],
      [`        customType: "subagent-notification",
        content: notification + pointerLines,
        display: true,`,
        `        customType: "subagent-notification",
        content: notification + pointerLines,
        // Keep routine success in model context without displaying its raw payload.
        display: run.status !== "completed" || Boolean(
          run.pendingQuestion || record.resumeRefusal || run.workspaceNotice || run.runUpdates.length
        ),`],
      [`      { deliverAs: "followUp", triggerTurn: true },
    );
  }

  /**
   * The trailing pointer lines:`,
      `      { deliverAs, triggerTurn: true },
    );
  }

  /**
   * The trailing pointer lines:`],
    ],
  },
  // Pi children share their parent's process. Scope only child setup and the
  // initial/resumed turn loop, not parent observers or queue handoff. A reload
  // and either Pi SDK copy must see the same async-local lane, never a global
  // current priority or an environment change.
  {
    path: 'src/lifecycle/subagent.ts',
    pristine: 'f52bfe4a4a286e3b58b493a084b4fe4b9c3aed99c1328518fc78432d98adb490',
    prepared: 'ea309879a5183901e7656ee2b85aa61bbc926eb9cdd6026e69b3ee03ee3c66e7',
    replacements: [
      ['export class Subagent {',
        `import { AsyncLocalStorage } from "node:async_hooks";
const priorityKey = Symbol.for("codeflare.pi.toolPriority");
const shared = globalThis as typeof globalThis & { [priorityKey]?: AsyncLocalStorage<number> };
const toolPriority = shared[priorityKey] ??= new AsyncLocalStorage<number>();

export class Subagent {
\tprivate milestone?: number;

\t// Abort the run signal, not the public stop action. The existing turn loop
\t// must settle before its owner can observe an error and consider a retry.
\tprivate async watchPrompt<T>(run: SubagentRun, session: SubagentSession, prompt: () => Promise<T>): Promise<T> {
\t\tthis.milestone = undefined;
\t\tif (!this.isBackground || !['memory-capture', 'vault-extract', 'transcript-trim',
\t\t\t'code-reviewer', 'spec-reviewer', 'doc-updater', 'ci-monitor'].includes(this.type)) return prompt();

\t\tthis.milestone = run.startedAt;
\t\tlet timeout: Error | undefined;
\t\tconst expire = (phase: string) => {
\t\t\tif (run.aborted) return;
\t\t\ttimeout = new Error('Watchdog timeout: ' + phase);
\t\t\trun.abort();
\t\t};
\t\tconst elapsed = Date.now() - run.startedAt;
\t\tconst total = this.type === 'ci-monitor' ? undefined : setTimeout(expire, 600_000 - elapsed, 'total');
\t\tlet inference = setTimeout(expire, 90_000 - elapsed, 'first tool');
\t\tconst unsubscribe = session.subscribe(event => {
\t\t\tif (event.type !== 'tool_execution_start' && event.type !== 'tool_execution_end') return;
\t\t\tthis.milestone = Date.now();
\t\t\tclearTimeout(inference);
\t\t\t// The native observer has already updated the set, including parallel tools.
\t\t\tif (!this.activeTools.size) inference = setTimeout(expire, 180_000, 'next response');
\t\t});
\t\ttry {
\t\t\tconst result = await prompt();
\t\t\tif (timeout) throw timeout;
\t\t\treturn result;
\t\t} catch (error) {
\t\t\tthrow timeout ?? error;
\t\t} finally {
\t\t\tclearTimeout(inference);
\t\t\tclearTimeout(total);
\t\t\tunsubscribe();
\t\t}
\t}

\tprivate withToolPriority<T>(start: () => T): T {
\t\tconst maintenance = ["memory-capture", "vault-extract", "transcript-trim"].includes(this.type);
\t\treturn toolPriority.run(maintenance ? 19 : this.isBackground ? 15 : 5, start);
\t}
`],
      ['await this.execution.createSubagentSession({',
        `await this.withToolPriority(() => this.execution.createSubagentSession({`],
      ['wrapUpTurns: runConfig?.wrapUpTurns,\n\t\t\t\t},\n\t\t\t});',
        `wrapUpTurns: runConfig?.wrapUpTurns,
\t\t\t\t},
\t\t\t}));`],
      ['get lastProgressAt(): number { return this.state.lastProgressAt; }',
        'get lastProgressAt(): number { return this.milestone ?? this.state.lastProgressAt; }'],
      ['await session.runTurnLoop(prompt, {',
        `await this.watchPrompt(run, session, () => this.withToolPriority(() => session.runTurnLoop(prompt, {`],
      ['onTurnBudget: (budget) => { run.setTurnBudget(budget); },\n\t\t\t}));',
        `onTurnBudget: (budget) => { run.setTurnBudget(budget); },
\t\t\t}))));`],
    ],
  },
];
const manifestDigest = 'df909f1c8dc560a63702f60ef205cf3a6244b4e3a1916103eac17a2374c0f224';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function readRegular(path) {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Unsafe subagents file: ${path}`);
  return readFileSync(path);
}

export function patchPiSubagentsNotifications(root) {
  for (const path of [root, join(root, 'src'), join(root, 'src/observation'), join(root, 'src/lifecycle')]) {
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Unsafe subagents directory: ${path}`);
  }
  const manifestBytes = readRegular(join(root, 'package.json'));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.name !== '@gotgenes/pi-subagents' || manifest.version !== '26.0.2') {
    throw new Error('Unsupported subagents package identity/version; expected @gotgenes/pi-subagents 26.0.2');
  }
  if (digest(manifestBytes) !== manifestDigest) throw new Error('Subagents manifest digest changed');

  // Authentic npm file hashes, with only the exact prepared hashes allowed on
  // repeat. Calculate and validate all changes before the first write.
  const files = layouts.map(layout => {
    const path = join(root, layout.path);
    const bytes = readRegular(path);
    const actual = digest(bytes);
    if (actual === layout.prepared) return { path, changed: false, source: bytes };
    if (actual !== layout.pristine) throw new Error(`Subagents source digest changed: ${layout.path}`);
    let source = bytes.toString('utf8');
    for (const [before, after] of layout.replacements) {
      if (source.split(before).length !== 2) throw new Error(`Subagents source layout changed: ${layout.path}`);
      source = source.replace(before, after);
    }
    if (digest(source) !== layout.prepared) throw new Error(`Subagents prepared digest changed: ${layout.path}`);
    return { path, changed: true, source };
  });
  for (const file of files) {
    if (file.changed) writeFileSync(file.path, file.source);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('usage: patch-pi-subagents-notifications.mjs SUBAGENTS_PACKAGE_ROOT');
    patchPiSubagentsNotifications(process.argv[2]);
  } catch (error) {
    console.error(`[patch-pi-subagents-notifications] FATAL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
