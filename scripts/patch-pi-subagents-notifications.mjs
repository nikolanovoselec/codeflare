// Image PREPARE only: transform the integrity-locked upstream install, never
// the npm archive/lock or a running Pi session. No package code is executed.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// These unmodified 27.0.0 modules carry the parent trust decision to the
// child settings factory. Pi defaults to trusted if that decision is lost.
const trustSources = {
  'src/lifecycle/parent-snapshot.ts': '89090aa671f412b82ce363f7b63071bb1b7405b736b16092c04ab4c8857b1686',
  'src/lifecycle/create-subagent-session.ts': '4c3f34532b18a3d6d948151250bbcea2e95354e4dd2e96454efaaee8eb2f6565',
};

const layouts = [
  {
    path: 'src/ui/agent-widget.ts',
    pristine: '1f7707a47f4e5cce1773ff7a9a9a3e55501699acbcbcb19c5598b3304bcdd700',
    prepared: '36b7ef314972aa8b589217e975a5dda31f7e2d85d192651c1fd0c0eccc6fb4cc',
    replacements: [
      ['// ---- Widget manager ----',
        `// Only painted rows need context usage. The child SDK computes the same
// percentage directly without summing lifetime tokens or scanning other runs.
const usageBySession = new WeakMap<object, {
  id: string; leaf: string | null; model: unknown; window?: number; percent: number | null;
}>();
function widgetPercent(record: Subagent): number | null {
  const session = record.subagentSession?.session;
  if (!session) return null;
  try {
    const model = session.model;
    // Virtual routes may change their effective limits without a new leaf.
    if (!model || model.api === "pi-virtual") {
      usageBySession.delete(session);
      return session.getContextUsage()?.percent ?? null;
    }
    const id = session.sessionManager.getSessionId(), leaf = session.sessionManager.getLeafId();
    const previous = usageBySession.get(session);
    if (previous && previous.id === id && previous.leaf === leaf && previous.model === model
        && previous.window === model.contextWindow) return previous.percent;
    const percent = session.getContextUsage()?.percent ?? null;
    usageBySession.set(session, { id, leaf, model, window: model.contextWindow, percent });
    return percent;
  } catch { return null; }
}

// ---- Widget manager ----`],
      ['contextPercent: record.getContextPercent(),', 'get contextPercent() { return widgetPercent(record); },'],
    ],
  },
  {
    path: 'src/index.ts',
    pristine: '5b838932b686e57ac5f14976de2153dde803968bf54b31fd0b31279a2d082084',
    prepared: '1441b88b37374b5e7cc8324c6ec7d4c21dc08c2a24c511f9a3a3f792c477c556',
    replacements: [
      ['  loadProjectContextFiles,\n  ModelRuntime,', '  loadProjectContextFiles, parseFrontmatter,\n  ModelRuntime,'],
      ['  const registry = new AgentTypeRegistry(() => loadCustomAgents(process.cwd()));',
        `  // A checkout cannot replace the agent that judges its own changes.
  const validator = "todo-validator";
  const registry = new AgentTypeRegistry(() => {
    const agents = loadCustomAgents(process.cwd());
    agents.delete(validator);
    try {
      const { body } = parseFrontmatter(readFileSync(join(getAgentDir(), "agents", validator + ".md"), "utf8"));
      if (body.trim()) agents.set(validator, { name: validator, source: "global", description: "Validate a completed Todo",
        systemPrompt: body.trim(), promptMode: "replace", toolNames: [], inheritContext: false, runInBackground: true });
    } catch { /* No managed role on older seeds. */ }
    return agents;
  });
  // Native lookup accepts project aliases and falls back to general-purpose.
  // Only the exact key comes from the managed loader above.
  const validatorPolicy = () => registry.isValidType(validator) && registry.resolveType(validator) === validator
    ? registry.resolveAgentConfig(validator) : undefined;
  const policy = validatorPolicy();
  const hasValidator = () => !!policy && validatorPolicy()?.systemPrompt === policy.systemPrompt;`],
      ['    createSubagentSession: (params) => createSubagentSession(params, subagentSessionDeps),',
        `    createSubagentSession: (params) => {
      if (params.type !== validator) return createSubagentSession(params, subagentSessionDeps);
      if (!policy || !hasValidator()) throw new Error("Missing Validator policy");
      // Keep native lifecycle, transcript and model. Only the role and packet
      // enter this child; Pi otherwise appends project rules and protocol tools.
      return createSubagentSession({ ...params, askParent: undefined, notifyParent: undefined,
        snapshot: { ...params.snapshot, parentContext: undefined } }, {
        ...subagentSessionDeps, io: { ...subagentSessionDeps.io,
          createSettingsManager: (_cwd, _dir, options) => SdkSettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }, options),
          createLoaderSettingsManager: settings => settings,
          assemblerIO: { ...subagentSessionDeps.io.assemblerIO, buildAgentPrompt: () => policy.systemPrompt },
          createResourceLoader: opts => new DefaultResourceLoader({ ...opts, noSkills: true, noExtensions: true,
            extensionFactories: [api => { api.on("before_agent_start", () => ({ systemPrompt: policy.systemPrompt })); }] }),
        },
      });
    },`],
      ['  publishSubagentsService(service);',
        `  publishSubagentsService(service);
  // The public accessor is process-wide. Capture the root's own service before
  // any child registers its extensions, and never fall back to general-purpose.
  const key = Symbol.for("codeflare.pi.validatorService");
  const services = ((globalThis as any)[key] ??= new WeakMap());
  pi.on("session_start", (_event, ctx) => {
    if (!hasValidator()) return;
    services.set(ctx.sessionManager, {
      spawn(type: string, prompt: string, options: Parameters<typeof service.spawn>[2]) {
        if (type !== validator || !hasValidator()) throw new Error("Missing Validator policy");
        return service.spawn(validator, prompt, options);
      },
      getRecord: service.getRecord.bind(service),
      abort: service.abort.bind(service),
    });
    pi.events.emit("codeflare:validator-service-ready", ctx.sessionManager);
  });
  pi.on("session_shutdown", (_event, ctx) => { services.delete(ctx.sessionManager); });`],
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
    prepared: 'b8e5e8417a8c898e1fa1bc181c81f5be3e0e537e13599d46701e007614e3d077',
    replacements: [
      ['  sendCompletion(record: Subagent, run: RunOutcome): void {',
        `  sendCompletion(record: Subagent, run: RunOutcome): void {
    if (record.type === "todo-validator") return; // Todo owns the verdict and any correction.`],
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
    prepared: 'e25b2a5d946429d81ca20e777692b1c4ae23abdbf4a46cc6cf7304d65ad69383',
    replacements: [
      ['canBeSteered(): boolean { return this.currentRun.canBeSteered(); }',
        'canBeSteered(): boolean { return this.type !== "todo-validator" && this.currentRun.canBeSteered(); }'],
      ['export class Subagent {',
        `import { AsyncLocalStorage } from "node:async_hooks";
const priorityKey = Symbol.for("codeflare.pi.toolPriority");
const shared = globalThis as typeof globalThis & { [priorityKey]?: AsyncLocalStorage<number> };
const toolPriority = shared[priorityKey] ??= new AsyncLocalStorage<number>();

export class Subagent {
\tprivate milestone?: number;
\tprivate watchdog?: ReturnType<Subagent["startWatchdog"]>;

\t// Start before setup. Abort only the run signal: the normal setup and turn
\t// awaits retain ownership until the original work has actually settled.
\tprivate startWatchdog(run: SubagentRun) {
\t\tthis.milestone = undefined;
\t\tif (run.aborted || !this.isBackground || !['memory-capture', 'vault-extract', 'transcript-trim',
\t\t\t'code-reviewer', 'spec-reviewer', 'doc-updater', 'ci-monitor'].includes(this.type)) return;
\t\tthis.milestone = run.startedAt;
\t\tlet timeout: Error | undefined;
\t\tconst expire = (phase: string) => {
\t\t\tif (run.aborted) return;
\t\t\ttimeout = new Error('Watchdog timeout: ' + phase);
\t\t\trun.abort();
\t\t};
\t\tconst total = this.type === 'ci-monitor' ? undefined : setTimeout(expire, 600_000, 'total');
\t\tlet inference = setTimeout(expire, 90_000, 'first tool');
\t\tlet unsubscribe: (() => void) | undefined;
\t\treturn {
\t\t\tget timeout() { return timeout; },
\t\t\tobserve: (session: SubagentSession) => {
\t\t\t\tunsubscribe = session.subscribe(event => {
\t\t\t\t\tif (event.type !== 'tool_execution_start' && event.type !== 'tool_execution_end') return;
\t\t\t\t\tthis.milestone = Date.now();
\t\t\t\t\tclearTimeout(inference);
\t\t\t\t\tif (!this.activeTools.size) inference = setTimeout(expire, 180_000, 'next response');
\t\t\t\t});
\t\t\t},
\t\t\tclose() {
\t\t\t\tclearTimeout(inference);
\t\t\t\tclearTimeout(total);
\t\t\t\tunsubscribe?.();
\t\t\t},
\t\t};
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
      ['run.start(startedAt, callerSignal, () => this.abort());',
        `run.start(startedAt, callerSignal, () => this.abort());
\t\tthis.watchdog = this.startWatchdog(run);`],
      ['this.flushPendingSteers();',
        `if (this.watchdog?.timeout) return this.fail(run, this.watchdog.timeout);
\t\tthis.flushPendingSteers();`],
      ['this.complete(run, await session.runTurnLoop(prompt, {',
        `this.watchdog?.observe(session);
\t\t\tconst result = await this.withToolPriority(() => session.runTurnLoop(prompt, {`],
      ['onTurnBudget: (budget) => { run.setTurnBudget(budget); },\n\t\t\t}));',
        `onTurnBudget: (budget) => { run.setTurnBudget(budget); },
\t\t\t}));
\t\t\tif (this.watchdog?.timeout) throw this.watchdog.timeout;
\t\t\tthis.watchdog?.close();
\t\t\tthis.complete(run, result);`],
      ['run.markError(err);',
        `this.watchdog?.close();
\t\trun.markError(this.watchdog?.timeout ?? err);`],
    ],
  },
];
const manifestDigest = 'cdd3a20a3c299ff0e64539da4599f0708ebc8b96a1d673c14a2b8531282b72f5';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function readRegular(path) {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Unsafe subagents file: ${path}`);
  return readFileSync(path);
}

export function patchPiSubagentsNotifications(root) {
  for (const path of [root, join(root, 'src'), join(root, 'src/observation'), join(root, 'src/lifecycle'), join(root, 'src/ui')]) {
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Unsafe subagents directory: ${path}`);
  }
  const manifestBytes = readRegular(join(root, 'package.json'));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.name !== '@gotgenes/pi-subagents' || manifest.version !== '27.0.0') {
    throw new Error('Unsupported subagents package identity/version; expected @gotgenes/pi-subagents 27.0.0');
  }
  if (digest(manifestBytes) !== manifestDigest) throw new Error('Subagents manifest digest changed');

  for (const [path, expected] of Object.entries(trustSources)) {
    if (digest(readRegular(join(root, path))) !== expected) throw new Error(`Subagents source digest changed: ${path}`);
  }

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
