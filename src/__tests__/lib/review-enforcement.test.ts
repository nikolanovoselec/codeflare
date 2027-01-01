import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { rememberActiveRepo } from '../../../preseed/agents/pi/extensions/active-repo-memory';
import { completionPath, readCompletion, writeCompletion, type ReviewIdentity } from '../../../preseed/agents/pi/extensions/review-completion-state';

type ReviewLane = 'code-reviewer' | 'spec-reviewer' | 'doc-updater';
type PrState = {
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  baseRefName: 'main' | 'master' | 'develop';
  headRefOid: string;
  headRefName: string;
  number: number;
};
type Handler = (event: any, ctx: TestContext) => unknown | Promise<unknown>;
type TestContext = {
  cwd: string;
  mode?: 'tui' | 'rpc';
  signal?: AbortSignal;
  hasUI: boolean;
  sessionManager: {
    getSessionFile(): string;
    getEntries(): Record<string, unknown>[];
    getBranch?(): Record<string, unknown>[];
    getHeader(): { parentSession?: string };
  };
  ui: {
    select(title: string, options: string[], opts?: { signal?: AbortSignal; timeout?: number; onCodeflareReviewTimeout?(): void }): Promise<string | undefined>;
    notify(message: string): void;
  };
};

const roots: string[] = [];
let sequence = 0;
const activeRepoMemory = globalThis as { [key: symbol]: string | undefined };
const activeRepoKey = Symbol.for('codeflare.activeRepo');

function tempRoot(prefix: string): string {
  const value = mkdtempSync(join(tmpdir(), prefix));
  roots.push(value);
  return value;
}

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

function write(repo: string, path: string, contents: string): void {
  const target = join(repo, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents, 'utf8');
}

function fixture(options: { child?: boolean; sdd?: boolean; docsCi?: boolean } = {}) {
  const home = tempRoot('review-home-');
  const repo = tempRoot('review-repo-');
  git(repo, 'init', '-q');
  git(repo, 'branch', '-M', 'feature');
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'test@example.test');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/owner/repo.git');
  if (options.sdd !== false) write(repo, 'sdd/README.md', '# SDD\n');
  write(repo, 'README.md', '# Repo\n');
  if (options.docsCi) for (const name of ['test', 'fuzz', 'codeql']) {
    write(repo, `.github/workflows/${name}.yml`, `name: ${name}\n`);
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  write(repo, 'src/review.ts', 'export const changed = true;\n');
  if (options.sdd !== false) write(repo, 'sdd/spec/review.md', '# Review\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'change');
  const head = git(repo, 'rev-parse', 'HEAD');
  const sessionFile = join(repo, 'session.jsonl');
  writeFileSync(sessionFile, `${JSON.stringify({
    type: 'session',
    version: 3,
    id: 'session',
    cwd: repo,
    ...(options.child ? { parentSession: '/tmp/parent.jsonl' } : {}),
  })}\n`, 'utf8');
  const pr: PrState = {
    state: 'OPEN',
    baseRefName: 'main',
    headRefOid: head,
    headRefName: 'feature',
    number: 42,
  };
  const identity: ReviewIdentity = {
    gitHost: 'github.com',
    repository: 'owner/repo',
    pr: 42,
    branch: 'feature',
    base: 'main',
    head,
  };
  return { home, repo, base, head, sessionFile, pr, identity };
}

function generatedOnlyFixture() {
  const input = fixture();
  writeCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') });
  write(input.repo, 'graphify-out/graph.json', '{}\n');
  git(input.repo, 'add', 'graphify-out/graph.json');
  git(input.repo, 'commit', '-m', 'refresh graph');
  input.head = git(input.repo, 'rev-parse', 'HEAD');
  input.pr.headRefOid = input.head;
  input.identity.head = input.head;
  return input;
}

function append(file: string, ...entries: Record<string, unknown>[]): void {
  appendFileSync(file, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`, 'utf8');
}

function toolCall(id: string, name: string, arguments_: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'message',
    id: `message-${sequence += 1}`,
    message: { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: arguments_ }] },
  };
}

function toolResult(id: string, name: string, details?: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'message',
    id: `result-${sequence += 1}`,
    message: { role: 'toolResult', toolCallId: id, toolName: name, content: [{ type: 'text', text: 'ok' }], isError: false, details },
  };
}

function notification(id: string, result = ''): Record<string, unknown> {
  return {
    type: 'custom_message',
    id: `notification-${sequence += 1}`,
    customType: 'subagent-notification',
    content: `<task-notification><tool-use-id>${id}</tool-use-id><status>Done</status>${result}</task-notification>`,
  };
}

function markdownTriage(): Record<string, unknown> {
  return {
    type: 'message', id: `triage-${sequence += 1}`,
    message: { role: 'assistant', content: [{ type: 'text', text: [
      '| FINDING | VALIDITY | PROPOSED FIX | PROPORTIONALITY | MINIMAL DECISION |',
      '|---|---|---|---|---|',
      '| Exact-head CI | Valid | CI_RESULT failure | Proportional | Fix CI |',
    ].join('\n') }] },
  };
}

function reviewerPrompt(head: string, lane: ReviewLane, pr = 42): string {
  return [
    'scope=diff',
    'review_base=origin/main',
    `output_file=/tmp/codeflare-pr-${pr}-${head.slice(0, 12)}-${lane}.md`,
  ].join('\n');
}

function appendRoundLaunches(input: ReturnType<typeof fixture>, lanes: ReviewLane[], prefix: string): void {
  append(input.sessionFile,
    ...lanes.flatMap((lane, index) => {
      const id = `${prefix}-review-${index}`;
      return [toolCall(id, 'subagent', { subagent_type: lane, run_in_background: true,
        inherit_context: false, prompt: reviewerPrompt(input.head, lane, input.pr.number) }), toolResult(id, 'subagent')];
    }),
    toolCall(`${prefix}-ci`, 'subagent', {
      subagent_type: 'ci-monitor', run_in_background: true, inherit_context: false,
      prompt: JSON.stringify({ repo: 'owner/repo', pr: input.pr.number, head: input.head, cwd: input.repo }),
    }),
    toolResult(`${prefix}-ci`, 'subagent', { status: 'background', agentId: `${prefix}-ci`, subagentType: 'ci-monitor' }),
  );
}

function appendRoundResults(input: ReturnType<typeof fixture>, lanes: ReviewLane[], prefix: string): void {
  append(input.sessionFile,
    ...lanes.map((_, index) => notification(`${prefix}-review-${index}`)),
    notification(`${prefix}-ci`, `<result>CI_RESULT success\npr=${input.pr.number} head=${input.head} repo=owner/repo</result>`),
  );
}

function appendSuccessfulRound(input: ReturnType<typeof fixture>, lanes: ReviewLane[], prefix: string): void {
  appendRoundLaunches(input, lanes, prefix);
  appendRoundResults(input, lanes, prefix);
}

function boundary(command: string, id = `boundary-${sequence += 1}`, output = 'ok') {
  return {
    toolName: 'bash',
    toolCallId: id,
    input: { command },
    args: { command },
    result: { isError: false, content: [{ type: 'text', text: output }] },
  };
}

function originalVariablePathPush(input: ReturnType<typeof fixture>): string {
  return [
    'set -euo pipefail',
    `repo=${input.repo}`,
    `[ "$(grep -Rhc '^### REQ-SESSION-034:' "$repo/sdd/spec" | awk '{s+=$1} END {print s}')" = 1 ]`,
    `grep -Fq 'persists one fallback baseline across a second coordinator reconstruction' "$repo/src/__tests__/container-metrics.test.ts"`,
    `grep -Fq 'keeps host transport healthy when startup-reference storage cannot be read' "$repo/src/__tests__/container-metrics.test.ts"`,
    `sed -n '150,175p' "$repo/sdd/spec/session-lifecycle.md"`,
    `git -C "$repo" diff --check`,
    `git -C "$repo" diff -- sdd/spec/session-lifecycle.md sdd/spec/changes.md`,
    `git -C "$repo" add sdd/spec/session-lifecycle.md sdd/spec/changes.md`,
    `git -C "$repo" commit -m "docs: isolate durable idle baseline"`,
    `git -C "$repo" push origin feature`,
  ].join('\n');
}

async function harness(
  input: ReturnType<typeof fixture>,
  decisions: Array<string | undefined> = ['Launch review'],
  dependencyOverrides: Record<string, any> = {},
  route?: (event: any, ctx: TestContext) => ReturnType<typeof import('../../../preseed/agents/pi/extensions/operator-review-selector').selectOperatorReviewApplicability>,
  remoteDependencies?: Parameters<typeof import('../../../preseed/agents/pi/extensions/operator-review-remote').registerOperatorReviewRemote>[1],
) {
  process.env.HOME = input.home;
  process.env.CODEFLARE_SYNC_DAEMON_PIDFILE = join(input.home, 'missing.pid');
  const { registerReviewEnforcement } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
  const handlers = new Map<string, Handler[]>();
  const sent: Array<{ customType: string; content?: string; details?: Record<string, unknown> }> = [];
  const prompts: Array<{ title: string; options: string[] }> = [];
  const entries = () => readFileSync(input.sessionFile, 'utf8').split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.type !== 'session');
  const markerAtFix: string[] = [];
  const notices: string[] = [];
  const tools = new Map<string, { name: string; execute: (...args: any[]) => Promise<any> }>();
  const recordMessage = (message: typeof sent[number]) => {
    if (message.customType === 'pr-boundary-fix-follow-up') markerAtFix.push(readCompletion(input.identity).status);
    sent.push(message);
    append(input.sessionFile, { type: 'custom_message', ...message });
  };
  let activeTools = ['read', 'bash'];
  const pi = {
    on: (event: string, handler: Handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    events: { on: () => () => {} },
    appendEntry: (customType: string, data: unknown) => append(input.sessionFile, { type: 'custom', customType, data }),
    sendMessage: recordMessage,
    registerTool: (tool: { name: string; execute: (...args: any[]) => Promise<any> }) => { tools.set(tool.name, tool); },
    getActiveTools: () => activeTools,
    getAllTools: () => ['read', 'bash', 'subagent', ...tools.keys()].map(name => ({ name, description: '' })),
    setActiveTools: (names: string[]) => { activeTools = names; },
  };
  const ctx: TestContext = {
    cwd: input.repo,
    hasUI: true,
    sessionManager: {
      getSessionFile: () => input.sessionFile,
      getEntries: entries,
      getBranch: entries,
      getHeader: () => optionsHeader(input),
    },
    ui: {
      select: async (title, options) => {
        prompts.push({ title, options });
        return decisions.shift();
      },
      notify: (message: string) => { notices.push(message); },
    },
  };
  const registerLocal = (reviewPi: typeof pi) => registerReviewEnforcement(reviewPi as never, {
    queryPr: async () => input.pr,
    checkoutClean: async () => true,
    queryHead: async () => input.head,
    queryBranch: async () => input.pr.headRefName,
    queryRepository: async () => ({ gitHost: 'github.com', repository: 'owner/repo' }),
    headRetryDelaysMs: [0],
    ...dependencyOverrides,
  });
  if (route) {
    const { registerOperatorReviewSelector } = await import('../../../preseed/agents/pi/extensions/operator-review-selector');
    const remote = remoteDependencies && (await import('../../../preseed/agents/pi/extensions/operator-review-remote')).registerOperatorReviewRemote;
    registerOperatorReviewSelector(pi as never, { local: registerLocal,
      remote: reviewPi => remote && remote(reviewPi, remoteDependencies!), applicability: route });
  } else registerLocal(pi);
  const emit = async (event: string, payload: any = {}) => {
    let result: any;
    for (const handler of handlers.get(event) ?? []) result = await handler(payload, ctx) ?? result;
    return result;
  };
  const turn = async (options: { toolResults?: any[]; entries?: any[]; continue?: boolean; outcome?: string } = {}) => {
    const response = await emit('turn_end', { outcome: 'completed', toolResults: [], entries: [],
      continue: false, context: { canContinue: !!options.continue }, ...options });
    for (const entry of (response?.entries ?? []).slice(options.entries?.length ?? 0)) {
      if (entry.type === 'custom_message') recordMessage(entry);
      else append(input.sessionFile, entry);
    }
    return response;
  };
  return {
    ctx, sent, prompts, markerAtFix, notices, emit, turn,
    activeTools: () => activeTools,
    submit: async (params: Record<string, unknown> = { rows: [] }, outcome = 'completed') => {
      const name = 'submit_review_triage';
      const id = `submit-${sequence += 1}`;
      append(input.sessionFile, toolCall(id, name, params));
      const result = await tools.get(name)!.execute(id, params, undefined, undefined, ctx);
      const message = { role: 'toolResult', toolCallId: id, toolName: name, ...result };
      append(input.sessionFile, { type: 'message', message });
      await turn({ toolResults: [message], outcome });
      return result;
    },
  };
}

function optionsHeader(input: ReturnType<typeof fixture>): { parentSession?: string } {
  const header = JSON.parse(readFileSync(input.sessionFile, 'utf8').split('\n', 1)[0]) as { parentSession?: string };
  return header.parentSession ? { parentSession: header.parentSession } : {};
}

let savedActiveRepo: string | undefined;

beforeEach(() => {
  savedActiveRepo = activeRepoMemory[activeRepoKey];
  delete activeRepoMemory[activeRepoKey];
});

afterEach(() => {
  delete process.env.CODEFLARE_SYNC_DAEMON_PIDFILE;
  if (savedActiveRepo === undefined) delete activeRepoMemory[activeRepoKey];
  else activeRepoMemory[activeRepoKey] = savedActiveRepo;
  for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true });
});

describe('Pi marker-or-dialog review ingress', () => {
  it('preserves the real local Review round through external remote and unavailable selection', async () => {
    const input = fixture();
    let mode: 'local' | 'remote' | 'unavailable' = 'remote';
    const app = await harness(input, [], {}, async () => mode);
    await app.emit('session_start', { reason: 'startup' });
    expect(app.prompts).toEqual([]);
    mode = 'local';
    await app.emit('tool_result', boundary('git push origin feature', 'local-first'));
    expect(app.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan']);
    mode = 'remote';
    await app.emit('tool_result', boundary('git push origin feature', 'remote-exposure'));
    mode = 'unavailable';
    await app.emit('tool_result', boundary('git push origin feature', 'unavailable-exposure'));
    mode = 'local';
    await app.emit('tool_result', boundary('git push origin feature', 'local-return'));
    expect(app.sent.map(message => message.customType)).toEqual([
      'pr-boundary-launch-plan', 'pr-boundary-remote-unavailable',
    ]);
    expect(app.prompts).toEqual([]);
  });

  it('prunes marker state once on first root startup without traversing symlinks', async () => {
    const input = fixture();
    const stateRoot = join(input.home, '.codeflare/review-state/v1');
    const old = { ...input.identity, head: 'c'.repeat(40) };
    writeCompletion(old, { root: stateRoot, now: () => new Date(0) });
    const outside = join(input.home, 'outside');
    mkdirSync(outside);
    const outsideMarker = join(outside, 'keep.json');
    writeFileSync(outsideMarker, '{}');
    symlinkSync(outside, join(stateRoot, 'linked'));
    const app = await harness(input, [undefined, undefined]);

    await app.emit('session_start', { reason: 'startup' });
    expect(existsSync(completionPath(old, stateRoot))).toBe(false);
    expect(existsSync(outsideMarker)).toBe(true);

    const later = { ...input.identity, repository: 'owner/unrelated', head: 'd'.repeat(40) };
    writeCompletion(later, { root: stateRoot, now: () => new Date(0) });
    await app.emit('session_start', { reason: 'resume' });
    expect(existsSync(completionPath(later, stateRoot))).toBe(true);
  });

  it('REQ-STOR-027 AC4: child startup preserves markers and leaves the first root prune available', async () => {
    vi.resetModules();
    const input = fixture({ child: true });
    const stateRoot = join(input.home, '.codeflare/review-state/v1');
    const old = { ...input.identity, head: 'c'.repeat(40) };
    writeCompletion(old, { root: stateRoot, now: () => new Date(0) });
    const app = await harness(input, [undefined]);

    await app.emit('session_start', { reason: 'startup' });
    expect(existsSync(completionPath(old, stateRoot))).toBe(true);
    expect(app.prompts).toEqual([]);

    writeFileSync(input.sessionFile, `${JSON.stringify({ type: 'session', version: 3, id: 'root', cwd: input.repo })}\n`);
    await app.emit('session_start', { reason: 'resume' });
    expect(existsSync(completionPath(old, stateRoot))).toBe(false);

    const later = { ...old, repository: 'owner/unrelated' };
    writeCompletion(later, { root: stateRoot, now: () => new Date(0) });
    await app.emit('session_start', { reason: 'resume' });
    expect(existsSync(completionPath(later, stateRoot))).toBe(true);
  });

  it('asks on startup with simple copy and exact choices', async () => {
    const input = fixture();
    const app = await harness(input, [undefined]);
    await app.emit('session_start', { reason: 'startup' });

    expect(app.prompts).toEqual([{
      title: 'Review completion is missing for repo:feature.\nReason: no saved completion.',
      options: ['Mark review complete', 'Launch review'],
    }]);
    expect(app.prompts[0]?.title).not.toContain(input.head);
    expect(app.sent).toHaveLength(0);
  });

  describe.each(['tui', 'rpc'] as const)('review consent in %s', mode => {
    it.each(['expiry', 'recovery', 'generated', 'generated recovery', 'dirty', 'cancel', 'abort', 'shutdown', 'mark', 'launch'])(
      'REQ-AGENT-171 AC5: only unanswered consent launches automatically at five minutes (%s)', async scenario => {
        const { PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
        const generated = scenario === 'generated' || scenario === 'generated recovery';
        const recovery = scenario === 'recovery' || scenario === 'generated recovery';
        const input = generated ? generatedOnlyFixture() : fixture();
        let offline = recovery;
        let clean = true;
        const app = await harness(input, [], {
          queryPr: async () => offline ? PR_LOOKUP_FAILED : { ...input.pr,
            url: 'https://github.com/owner/repo/pull/42', headRepository: { nameWithOwner: 'owner/repo' } },
          checkoutClean: async () => clean,
        });
        if (offline) {
          await app.emit('tool_result', boundary('git push origin feature', 'outage',
            `To https://github.com/owner/repo.git\n   1234567..${input.head.slice(0, 7)}  feature -> feature\n`));
          offline = false;
        }
        const turn = new AbortController();
        app.ctx.mode = mode;
        app.ctx.signal = turn.signal;
        let answer: ((choice?: string) => void) | undefined;
        // Both selectors dismiss on abort. Only Pi Web reports why its own timer closed the dialog.
        app.ctx.ui.select = async (_title, choices, opts) => new Promise(resolve => {
          expect(choices).toEqual(recovery ? ['Launch review'] : ['Mark review complete', 'Launch review']);
          const timer = opts?.timeout && setTimeout(() => {
            if (mode === 'rpc') opts.onCodeflareReviewTimeout?.();
            answer?.();
          }, opts.timeout);
          answer = choice => {
            if (timer) clearTimeout(timer);
            answer = undefined;
            resolve(choice);
          };
          opts?.signal?.addEventListener('abort', () => answer?.(), { once: true });
        });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          const pending = app.emit('session_start');
          await vi.advanceTimersByTimeAsync(299_999);
          expect(answer).toBeDefined();
          expect(app.sent).toEqual([]);
          if (scenario === 'cancel') answer?.();
          if (scenario === 'abort') turn.abort();
          if (scenario === 'shutdown') await app.emit('session_shutdown');
          if (scenario === 'mark') answer?.('Mark review complete');
          if (scenario === 'launch') answer?.('Launch review');
          if (scenario === 'dirty') clean = false;
          if (['cancel', 'abort', 'shutdown', 'mark', 'launch'].includes(scenario)) expect(answer).toBeUndefined();
          await vi.advanceTimersByTimeAsync(1);
          expect(answer).toBeUndefined();
          await pending;
          const launch = recovery || scenario === 'expiry' || scenario === 'launch';
          expect(app.sent.map(message => message.customType)).toEqual(launch ? ['pr-boundary-launch-plan'] : []);
          expect(app.sent[0]?.details?.ciEvent).toBe(recovery ? 'push' : undefined);
          if (generated && recovery) expect(app.sent[0]?.details?.requiredLanes).toEqual([]);
          expect(readCompletion(input.identity).status).toBe(generated ? 'changed' : scenario === 'mark' ? 'complete' : 'missing');
        } finally { vi.useRealTimers(); }
      });
  });

  it('asks on non-delivery exposures but keeps inert commands silent', async () => {
    const input = fixture();
    const app = await harness(input, Array.from({ length: 4 }, () => undefined));
    for (const command of [
      'git switch feature',
      'git checkout feature',
      'gh pr checkout 42',
      'git pull',
      'git status',
    ]) await app.emit('tool_result', boundary(command));

    expect(app.prompts).toHaveLength(4);
    expect(app.sent).toHaveLength(0);
  });

  it('asks only when a successful PR merge changes checkout identity into an unacknowledged open PR', async () => {
    const input = fixture();
    const mergedHead = 'a'.repeat(40);
    let branch = 'feature';
    let head = input.head;
    const app = await harness(input, [undefined], {
      queryBranch: async () => branch,
      queryHead: async () => head,
      queryPr: async () => ({ ...input.pr, headRefName: branch, headRefOid: head, number: 969 }),
    });
    const event = boundary('git merge --ff-only origin/develop', 'merge-transition');

    await app.emit('tool_call', event);
    branch = 'develop';
    head = mergedHead;
    await app.emit('tool_result', event);

    expect(app.prompts).toEqual([{
      title: 'Review completion is missing for repo:develop.\nReason: no saved completion.',
      options: ['Mark review complete', 'Launch review'],
    }]);
    expect(app.sent).toHaveLength(0);
  });

  it('keeps a merge followed by an unattributable REST creation result inert in Pi', async () => {
    const input = fixture();
    const mergedHead = 'a'.repeat(40);
    const checkoutReads: string[] = [];
    let head = input.head;
    const app = await harness(input, [], {
      queryBranch: async () => { checkoutReads.push('branch'); return input.pr.headRefName; },
      queryHead: async () => { checkoutReads.push('HEAD'); return head; },
      queryPr: async () => head === mergedHead ? { ...input.pr, headRefOid: head } : undefined,
    }, async () => 'local');
    await app.emit('session_start');
    checkoutReads.length = 0;
    const event = boundary('git merge --ff-only origin/develop && gh api -X POST repos/owner/repo/pulls',
      'merge-before-rest', '{"number":42,"html_url":"https://github.com/owner/repo/pull/42"}');
    await app.emit('tool_execution_start', {
      type: 'tool_execution_start', toolCallId: event.toolCallId, toolName: event.toolName, args: event.args,
    });
    await app.emit('tool_call', event);
    expect(checkoutReads).toEqual([]);
    head = mergedHead;
    await app.emit('tool_result', event);
    expect(app.prompts).toEqual([]);
    expect(app.sent).toEqual([]);
  });

  it('keeps PR merge commands silent without a successful checkout transition or with an exact marker', async () => {
    const input = fixture();
    const mergedHead = 'b'.repeat(40);
    let branch = 'feature';
    let head = input.head;
    const dependencies = {
      queryBranch: async () => branch,
      queryHead: async () => head,
      queryPr: async () => ({ ...input.pr, headRefName: branch, headRefOid: head, number: 969 }),
    };
    const unchanged = await harness(input, [], dependencies);
    const unchangedEvent = boundary('gh pr merge 976 --merge', 'merge-unchanged');
    await unchanged.emit('tool_call', unchangedEvent);
    await unchanged.emit('tool_result', unchangedEvent);
    expect(unchanged.prompts).toHaveLength(0);

    const failed = await harness(input, [], dependencies);
    const failedEvent = boundary('gh pr merge 976 --merge', 'merge-failed');
    failedEvent.result.isError = true;
    await failed.emit('tool_call', failedEvent);
    branch = 'develop';
    head = mergedHead;
    await failed.emit('tool_result', failedEvent);
    expect(failed.prompts).toHaveLength(0);

    const marked = await harness(input, [], dependencies);
    const markedEvent = boundary('gh pr merge 976 --merge', 'merge-marked');
    branch = 'feature';
    head = input.head;
    await marked.emit('tool_call', markedEvent);
    branch = 'develop';
    head = mergedHead;
    writeCompletion({ ...input.identity, pr: 969, branch, head }, { root: join(input.home, '.codeflare/review-state/v1') });
    await marked.emit('tool_result', markedEvent);
    expect(marked.prompts).toHaveLength(0);
    expect(marked.sent).toHaveLength(0);
  });

  it('keeps an ordinary classified boundary authoritative in a compound merge command', async () => {
    const input = fixture();
    const app = await harness(input, []);
    const event = boundary('gh pr merge 976 --merge && git push origin feature', 'merge-then-push');

    await app.emit('tool_call', event);
    await app.emit('tool_result', event);

    expect(app.prompts).toHaveLength(0);
    expect(app.sent.map((message) => message.customType)).toEqual(['pr-boundary-launch-plan']);
    expect(app.sent[0]?.details).toMatchObject({ ciEvent: 'push', head: input.head });
  });

  async function expectAutomaticDeliveryPlan(command: string, hasUI = true) {
    const input = fixture();
    const app = await harness(input, []);
    app.ctx.hasUI = hasUI;
    if (!hasUI) app.ctx.ui = undefined as never;
    await app.emit('tool_result', boundary(command, 'delivery-1'));

    expect(app.prompts).toHaveLength(0);
    expect(app.sent.map((message) => message.customType)).toEqual(['pr-boundary-launch-plan']);
    expect(app.sent[0]?.details).toMatchObject({
      head: input.head,
      requiredLanes: ['code-reviewer', 'spec-reviewer', 'doc-updater'],
    });
    expect(app.sent[0]).toMatchObject({ display: false });
    expect(app.notices).toEqual(hasUI ? ['Codeflare Review System Launched: PR #42'] : []);
    expect(app.sent[0]?.content).toContain('**Order:** REVIEWERS → CI → JOINT TRIAGE → REMEDIATION\n');
    expect(app.sent[0]?.content).toContain('Do not poll or retrieve in-flight results.');
    expect(app.sent[0]?.content).toContain('If a finished reviewer’s full findings are missing, activate `get_subagent_result` with `capability` if needed. Before triage, call it with the agent ID from that exact finished launch.');
    expect(app.sent[0]?.content).toContain('verify that it is evidence-backed and in scope');
    expect(app.sent[0]?.content).toContain('judge the finding separately from its proposed fix');
    expect(app.sent[0]?.content).toContain('reject unsupported or overengineered proposals');
    expect(app.sent[0]?.content).toContain('prefer the smallest correction that reuses existing machinery');
    expect(app.sent[0]?.content).toContain('cheapest independent check');
    expect(app.sent[0]?.content).toContain('defer valid low-impact findings when another review cycle costs more than the fix delivers');
    expect(app.sent[0]?.content).toContain('report the gap without submitting triage');
    expect(app.sent[0]?.content).toContain('`submit_review_triage`');
  }

  it('ignores protected-base delivery in a repository without SDD', async () => {
    const input = fixture({ sdd: false });
    const app = await harness(input, []);

    await app.emit('tool_result', boundary('git push origin feature', 'push-without-sdd'));

    expect(app.prompts).toHaveLength(0);
    expect(app.sent).toHaveLength(0);
  });

  it('automatically emits the exact review plan after successful push', async () => {
    await expectAutomaticDeliveryPlan('git push origin feature');
  });

  it.each(['skip', 'normal', 'pending', 'unfinished-job', 'failed-job', 'late', 'stale-attempt', 'stale-base', 'different-pr', 'different-before', 'changed-workflow', 'mixed-update', 'promotion'] as const)(
    'REQ-AGENT-080: chooses the boundary launch from exact hosted CI evidence (%s)', async (scenario) => {
      const input = fixture({ docsCi: true });
      const base = input.base;
      if (scenario === 'changed-workflow') {
        write(input.repo, '.github/workflows/fuzz.yml', 'name: changed-workflow\n');
        git(input.repo, 'add', '.github/workflows/fuzz.yml');
        git(input.repo, 'commit', '-m', 'change workflow before prose follow-up');
      }
      const previous = git(input.repo, 'rev-parse', 'HEAD');
      write(input.repo, 'documentation/notes.md', '# Updated notes\n');
      if (scenario === 'mixed-update') write(input.repo, 'src/review.ts', 'export const changed = false;\n');
      git(input.repo, 'add', 'documentation', 'src');
      git(input.repo, 'commit', '-m', 'follow-up');
      const head = git(input.repo, 'rev-parse', 'HEAD');
      input.head = input.pr.headRefOid = input.identity.head = head;
      const repo = { id: 100, full_name: 'owner/repo' };
      const target = scenario === 'promotion' ? 'main' : 'develop';
      input.pr.baseRefName = target;
      input.identity.base = target;
      const workflows = ['test.yml', 'fuzz.yml', 'codeql.yml'];
      const runs = () => workflows.map((workflow, i) => ({
        id: i + 101, run_attempt: i === 2 && scenario === 'stale-attempt' ? 2 : 1,
        path: `.github/workflows/${workflow}`, event: 'pull_request', repository: repo, head_repository: repo,
        head_sha: head, head_branch: 'feature', status: 'in_progress', conclusion: null, pull_requests: [],
      }));
      let now = 0;
      const queryCiJson = async (_cwd: string, endpoint: string) => {
        if (endpoint.endsWith('/pulls/42')) return {
          number: 42, state: 'open', base: { ref: target, sha: base, repo }, head: { ref: 'feature', sha: head, repo },
        };
        if (endpoint.includes('/actions/runs?')) {
          if (scenario === 'late') now += 30_001;
          return { total_count: 3, workflow_runs: runs() };
        }
        const attempt = /\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(endpoint);
        if (!attempt) throw Error(`Unexpected evidence route: ${endpoint}`);
        const id = Number(attempt[1]);
        const run = runs().find(candidate => candidate.id === id)!;
        const verdict = id === 103 && scenario === 'normal' ? 'normal' : 'skip';
        const markerBase = id === 103 && scenario === 'stale-base' ? 'f'.repeat(40) : base;
        const markerPr = id === 103 && scenario === 'different-pr' ? 41 : 42;
        const before = id === 103 && scenario === 'different-before' ? 'b'.repeat(40) : previous;
        const markerStatus = id === 103 && scenario === 'pending' ? 'queued' : 'completed';
        const status = id === 103 && scenario === 'unfinished-job' ? 'in_progress' : markerStatus;
        const conclusion = status === 'completed' ? id === 103 && scenario === 'failed-job' ? 'failure' : 'success' : null;
        return { total_count: 1, jobs: [{
          name: id === 101 ? 'Detect changed areas' : 'Docs-only CI decision', run_id: id,
          run_attempt: run.run_attempt, head_sha: head, status, conclusion,
          steps: [{ name: `codeflare-docs-ci/v1 ${verdict} pr=${markerPr} head=${head} base=${markerBase} before=${before} run=${id} attempt=1`,
            status: markerStatus, conclusion: markerStatus === 'completed' ? 'success' : null }],
        }] };
      };
      const app = await harness(input, [], { queryCiJson, ciSkipNow: () => now, sleep: async (ms: number) => { now += ms; } });
      await app.emit('tool_result', boundary('git push origin feature', 'docs-ci-boundary'));
      const plan = app.sent.find(message => message.customType === 'pr-boundary-launch-plan');
      expect(plan?.details).toMatchObject({ boundaryToolUseId: 'docs-ci-boundary', boundaryEvent: 'push', prNumber: 42, head });
      expect(plan?.content).toContain('Start reviewers together');
      if (scenario === 'skip') {
        expect(plan?.content).toContain('**Order:** REVIEWERS → JOINT TRIAGE → REMEDIATION\n');
        expect(plan?.content).not.toContain('ci-monitor');
        expect(plan?.content).not.toContain('terminal exact-head CI evidence');
        const assignments = plan?.content?.match(/scope=diff\nreview_(?:range|base)=[^\n]+\noutput_file=[^\n]+/g) ?? [];
        const lanes = plan?.details?.requiredLanes as ReviewLane[];
        expect(lanes).toEqual(['code-reviewer', 'spec-reviewer', 'doc-updater']);
        expect(assignments).toHaveLength(lanes.length);
        for (const [index, lane] of lanes.entries()) {
          const id = `docs-ci-review-${index}`;
          append(input.sessionFile, toolCall(id, 'subagent', { subagent_type: lane, run_in_background: true,
            inherit_context: false, prompt: assignments[index] }), toolResult(id, 'subagent'));
          if (index < lanes.length - 1) append(input.sessionFile, notification(id));
        }
        expect(await app.submit()).toMatchObject({ isError: true });
        await app.turn();
        expect(readCompletion(input.identity).status).toBe('missing');
        expect(app.markerAtFix).toEqual([]);

        append(input.sessionFile, notification(`docs-ci-review-${lanes.length - 1}`));
        await app.submit();
        const table = app.sent.find(message => message.customType === 'pr-boundary-triage-report');
        expect(table?.content).toContain('| FINDING | VALIDITY | PROPOSED FIX | PROPORTIONALITY | MINIMAL DECISION |');
        expect(table?.content).not.toContain('Exact-head CI');
        await app.turn();
        expect(app.markerAtFix).toEqual(['complete']);
        await app.emit('tool_result', boundary('git push origin feature', 'docs-ci-boundary'));
        expect(app.sent.filter(message => message.customType === 'pr-boundary-launch-plan')).toHaveLength(1);
      } else {
        expect(plan?.content).toContain('ci-monitor');
        expect(plan?.content).toContain('terminal exact-head CI evidence');
      }
    });

  it('REQ-AGENT-122 AC1: the boundary assigns the newest of two same-PR ancestors', async () => {
    const input = fixture();
    const root = join(input.home, '.codeflare/review-state/v1');
    const newest = input.head;
    const now = Date.now();
    expect(writeCompletion({ ...input.identity, head: input.base }, {
      root, now: () => new Date(now - 60_000),
    })).toEqual({ written: true });
    expect(writeCompletion(input.identity, { root, now: () => new Date(now) })).toEqual({ written: true });
    write(input.repo, 'src/review.ts', 'export const changed = false;\n');
    git(input.repo, 'add', 'src/review.ts');
    git(input.repo, 'commit', '-m', 'next change');
    input.head = git(input.repo, 'rev-parse', 'HEAD');
    input.pr.headRefOid = input.head;
    input.identity.head = input.head;

    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'incremental-push'));

    const plans = app.sent.filter(message => message.customType === 'pr-boundary-launch-plan');
    expect(plans).toHaveLength(1);
    const assignments = plans[0].content?.split('\n').filter(line => /^review_(range|base)=/.test(line)) ?? [];
    expect(assignments).not.toHaveLength(0);
    expect([...new Set(assignments)]).toEqual([`review_range=${newest}..${input.head}`]);
  });

  it('resolves one preceding literal git -C variable assignment for a push boundary', async () => {
    const input = fixture();
    const app = await harness(input);
    app.ctx.cwd = dirname(input.repo);
    const id = 'literal-variable-push';

    await app.emit('tool_result', boundary(originalVariablePathPush(input), id));

    expect(app.sent).toHaveLength(1);
    expect(app.sent[0]).toMatchObject({
      customType: 'pr-boundary-launch-plan',
      details: { repo: input.repo, head: input.head, boundaryToolUseId: id, ciEvent: 'push' },
    });
  });

  it('preserves complete literal relative and quoted-space git -C paths', async () => {
    const input = fixture();
    const app = await harness(input);
    app.ctx.cwd = dirname(input.repo);
    const relative = `./${basename(input.repo)}`;

    await app.emit('tool_result', boundary(`git -C ${relative} push origin feature`, 'relative-path'));
    expect(app.sent[0]?.details).toMatchObject({ repo: input.repo, ciEvent: 'push' });

    const workspace = tempRoot('review-spaced-');
    const spaced = join(workspace, 'repo with spaces');
    symlinkSync(input.repo, spaced, 'dir');
    const spacedApp = await harness(input);
    spacedApp.ctx.cwd = workspace;
    await spacedApp.emit('tool_result', boundary('git -C "./repo with spaces" push origin feature', 'spaced-path'));
    expect(spacedApp.sent[0]?.details).toMatchObject({ repo: spaced, ciEvent: 'push' });
  });

  it.each([
    (input: ReturnType<typeof fixture>) => `repo=${input.repo} && repo=$(pwd) && git -C "$repo" push origin feature`,
    (input: ReturnType<typeof fixture>) => `repo=${input.repo} && unset -v repo && git -C "$repo" push origin feature`,
    () => `. /tmp/untrusted && git -C "$repo" push origin feature`,
    (input: ReturnType<typeof fixture>) => `repo=${input.repo} && printf -v repo %s ${input.repo} && git -C "$repo" push origin feature`,
    (input: ReturnType<typeof fixture>) => `(repo=${input.repo}; git -C "$repo" push origin feature)`,
    (input: ReturnType<typeof fixture>) => `if true; then repo=${input.repo}; fi\ngit -C "$repo" push origin feature`,
    (input: ReturnType<typeof fixture>) => `repo=${input.repo} && git -C '$repo' push origin feature`,
    (input: ReturnType<typeof fixture>) => `repo=${input.repo} && git -C "${'${repo}'}" push origin feature`,
    () => `git -C "$(pwd)" push origin feature`,
    (input: ReturnType<typeof fixture>) => `repo=${input.repo} && command git -C "$repo" push origin feature`,
    (input: ReturnType<typeof fixture>) => `repo=${input.repo} && git -c x=y -C "$repo" push origin feature`,
    (input: ReturnType<typeof fixture>) => `repo=${input.repo} && git -C "$repo"/other push origin feature`,
    (input: ReturnType<typeof fixture>) => `git -C "${input.repo}"/other push origin feature`,
    (_input: ReturnType<typeof fixture>) => `git -C/another/repo push origin feature`,
    (input: ReturnType<typeof fixture>) => `repo=${input.repo} && git -C $repo push origin feature`,
  ])('does not resolve an ambiguous or unsupported git -C variable push boundary', async (command) => {
    const input = fixture();
    const other = fixture();
    const queryPr = vi.fn(async () => input.pr);
    const app = await harness(input, [], { queryPr });
    app.ctx.cwd = other.repo;

    await app.emit('tool_result', boundary(command(input)));

    expect(queryPr).not.toHaveBeenCalled();
    expect(app.sent).toHaveLength(0);
  });

  it('activates subagent and emits independent launch waves before ending the boundary turn', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-tools'));

    expect(app.activeTools()).toContain('subagent');
    expect(app.sent[0]).toMatchObject({
      customType: 'pr-boundary-launch-plan',
      details: {
        launchWaves: [
          ['code-reviewer', 'spec-reviewer', 'doc-updater'],
          ['ci-monitor'],
        ],
      },
    });
    expect(app.sent[0]?.content).toContain('After the final launch:** End this turn immediately.');
  });

  it('emits copy-ready standalone reviewer assignment contracts without punctuation', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-contracts'));

    const content = app.sent[0]?.content ?? '';
    for (const lane of ['code-reviewer', 'spec-reviewer', 'doc-updater']) {
      expect(content).toContain([
        `- \`${lane}\``,
        '```text',
        'scope=diff',
        'review_base=origin/main',
        `output_file=/tmp/codeflare-pr-42-${input.head.slice(0, 12)}-${lane}.md`,
        '```',
      ].join('\n'));
    }
    expect(content).not.toMatch(/output_file=\S+\.md[.,]/);
    expect(content).toContain('put the same short **Approved requirements and non-goals** block in every reviewer prompt for this head');
    expect(content).toContain('Keep reviewer feedback and suggested fixes out of the requirements block');
    expect(content).toContain('Identify what changed in this range and which supported outcomes it can affect');
    expect(content).toContain('Check related coverage before calling proof missing');
    expect(content).toContain('Do not treat editorial preferences or duplicate coverage as blockers');
    expect(content).toContain('Immediately implement and test ready, authorized tasks in isolation while review or CI runs');
    expect(content).toContain('Keep the reviewed checkout clean through triage and acknowledgement');
    expect(content).toContain('identify the supported action, expected result and concrete impact');
    expect(content).toContain('Flag contradictory older specs or docs as stale');
    expect(content).toContain('Still report real security, data-loss, and regression risks');
    expect(content).toContain('accepting a fix does not create a new requirement');
    expect(content).toContain('check the finding and its proposed fix against the approved requirements and non-goals sent to reviewers');
  });

  it('automatically emits the exact review plan after successful PR creation without requiring UI', async () => {
    await expectAutomaticDeliveryPlan('gh pr create --base main', false);
  });

  it.each([
    ['POST', 'repos/owner/repo/pulls', '{"number":42,"url":"https://github.com/owner/repo/pull/42"}', true],
    ['POST', 'repos/owner/repo/pulls', '{"html_url":"https://github.com/owner/repo/pull/42"}', true],
    ['POST', 'repos/owner/repo/pulls', 'https://github.com/owner/repo/pull/42', true],
    ['POST', 'repos/owner/repo/pulls', '"https://github.com/owner/repo/pull/42"', true],
    ['POST', 'repos/owner/repo/pulls', '{\n  "html_url":"https://github.com/owner/repo/pull/42"\n}', true],
    ['POST', 'repos/owner/repo/pulls', 'ok', false],
    ['POST', 'repos/other/repo/pulls', 'https://github.com/owner/repo/pull/42', false],
    ['POST', 'repos/owner/repo/pulls', 'https://github.com/other/repo/pull/42', false],
    ['GET', 'repos/owner/repo/pulls', 'https://github.com/owner/repo/pull/42', false],
    ['PATCH', 'repos/owner/repo/pulls/42', 'https://github.com/owner/repo/pull/42', false],
  ] as const)('qualifies gh api %s %s only with exact creation evidence (%s)', async (method, endpoint, output, expected) => {
    const input = fixture();
    const queryPr = vi.fn(async () => input.pr);
    const app = await harness(input, [], { queryPr });
    app.ctx.cwd = dirname(input.repo);
    rememberActiveRepo(input.repo);
    await app.emit('tool_result', boundary(`gh api --hostname github.com -X ${method} ${endpoint} --input -`, 'api-create', output));
    expect(app.sent.map(message => message.customType)).toEqual(expected ? ['pr-boundary-launch-plan'] : []);
    if (expected) expect(queryPr).toHaveBeenCalledWith(input.repo, 'https://github.com/owner/repo/pull/42');
  });

  const restCommand = 'gh api -X POST repos/owner/repo/pulls';
  const restReceipt = '{"number":42,"html_url":"https://github.com/owner/repo/pull/42"}';
  const projectedReceipt = (head = 'a'.repeat(40)) => JSON.stringify({
    number: 42, html_url: 'https://github.com/owner/repo/pull/42', head, base: 'main',
  });
  const bodyPipeline = [
    'set -euo pipefail; r=repos/owner/repo; h=' + 'a'.repeat(40) + '; b=' + 'b'.repeat(40),
    'test "$(gh api "$r/git/ref/heads/develop" --jq .object.sha)" = "$h"; test "$(gh api "$r/git/ref/heads/main" --jq .object.sha)" = "$b"',
    'jq -n --rawfile body /dev/stdin \'{title:"Fix",head:"develop",base:"main",body:$body}\' <<\'EOF\' | gh api -X POST "$r/pulls" --input - --jq \'{number,html_url,head:.head.sha,base:.base.ref}\'',
    'Review body',
    'EOF',
  ].join('\n');

  it('launches exact PR Review through the selector for a jq request-body pipeline', async () => {
    const input = fixture();
    const queryPr = vi.fn(async () => input.pr);
    const { selectOperatorReviewApplicability } = await import('../../../preseed/agents/pi/extensions/operator-review-selector');
    const app = await harness(input, [], { queryPr }, selectOperatorReviewApplicability);
    app.ctx.cwd = dirname(input.repo);
    rememberActiveRepo(input.repo);
    await app.emit('tool_result', boundary(bodyPipeline, 'jq-pr-create', projectedReceipt(input.head)));
    expect(queryPr).toHaveBeenCalledWith(input.repo, 'https://github.com/owner/repo/pull/42');
    expect(app.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan']);
    expect(app.sent[0]?.details).toMatchObject({ ciEvent: 'pr-create', head: input.head });
  });

  it('keeps the local PR creation pipeline inert in Enterprise mode', async () => {
    const input = fixture();
    const previous = process.env.ENTERPRISE_MODE;
    process.env.ENTERPRISE_MODE = 'active';
    try {
      const { currentOperatorBoundary } = await import('../../../preseed/agents/pi/extensions/operator-review-remote');
      const runner = (async (program: string, args: string[]) => {
        if (program === 'git') return { stdout: args[0] === 'symbolic-ref' ? input.pr.headRefName : input.head };
        if (args[0] === 'repo') return { stdout: JSON.stringify({ nameWithOwner: 'owner/repo', url: 'https://github.com/owner/repo' }) };
        if (args[0] === 'api') return { stdout: '138' };
        if (args[0] === 'pr') return { stdout: JSON.stringify(input.pr) };
        throw Error('Unexpected checkout or GitHub read');
      }) as never;
      const submissions: unknown[] = [];
      const app = await harness(input, [], {}, async () => 'remote', {
        currentBoundary: (event, ctx) => currentOperatorBoundary(event, ctx, runner),
        selectBoundary: async (target, readOnly) => {
          if (!readOnly) submissions.push(target);
          return { mode: 'remote', activityId: 'activity-42' };
        },
        readPublishedResult: async () => undefined,
      });
      try {
        await app.emit('tool_result', boundary(restCommand, 'standalone-rest', restReceipt));
        expect(submissions).toMatchObject([{ repository: 'owner/repo', pullRequest: 42, head: input.head }]);
        expect(app.sent).toMatchObject([{ customType: 'pr-boundary-remote-plan',
          details: { repository: 'owner/repo', pr: 42, head: input.head } }]);

        await app.emit('tool_result', boundary(bodyPipeline, 'no-enterprise-pipeline', projectedReceipt(input.head)));
        expect(submissions).toHaveLength(1);
        expect(app.sent).toHaveLength(1);
        expect(app.prompts).toEqual([]);
      } finally { await app.emit('session_shutdown'); }
    } finally {
      if (previous === undefined) delete process.env.ENTERPRISE_MODE;
      else process.env.ENTERPRISE_MODE = previous;
    }
  });

  it.each(['head', 'base'] as const)('does not launch Review for a pipeline receipt with a stale %s', async field => {
    const input = fixture();
    const app = await harness(input, [], {}, async () => 'local');
    const receipt = JSON.parse(projectedReceipt(input.head));
    receipt[field] = field === 'head' ? input.base : 'develop';
    await app.emit('tool_result', boundary(bodyPipeline, 'stale-receipt', JSON.stringify(receipt)));
    expect(app.sent).toEqual([]);
  });

  it('retries a lagging GitHub head for an exact pipeline receipt', async () => {
    const input = fixture();
    const queryPr = vi.fn(async () => input.pr).mockResolvedValueOnce({ ...input.pr, headRefOid: input.base });
    const app = await harness(input, [], { queryPr, headRetryDelaysMs: [0, 1], sleep: async () => {} }, async () => 'local');
    await app.emit('tool_result', boundary(bodyPipeline, 'pipeline-head-sync', projectedReceipt(input.head)));
    expect(app.sent[0]?.details).toMatchObject({ ciEvent: 'pr-create', head: input.head });
  });

  it('does not inherit delivery CI from a legacy REST outage record', async () => {
    const input = fixture();
    append(input.sessionFile, { type: 'custom', customType: 'pr-boundary-launch-blocked', data: {
      repo: input.repo, branch: input.pr.headRefName, head: input.head, boundaryToolUseId: 'legacy-rest',
      event: 'pr-create', command: `${restCommand} --input -`, createdPrUrl: 'https://github.com/owner/repo/pull/42',
    } });
    const app = await harness(input, ['Launch review'], { queryPr: async () => ({ ...input.pr, baseRefName: 'develop' }) });
    await app.emit('session_start');
    expect(app.prompts[0]?.options).toEqual(['Mark review complete', 'Launch review']);
    expect(app.sent).toMatchObject([{ customType: 'pr-boundary-launch-plan', details: { prNumber: 42, head: input.head } }]);
    expect(app.sent[0]?.details?.ciEvent).toBeUndefined();
  });

  it('does not recover pipeline delivery after the PR is retargeted', async () => {
    const { PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
    const input = fixture();
    let offline = true;
    const app = await harness(input, ['Launch review'], {
      queryPr: async () => offline ? PR_LOOKUP_FAILED : { ...input.pr, baseRefName: 'develop' },
    });
    await app.emit('tool_result', boundary(bodyPipeline, 'pipeline-outage', projectedReceipt(input.head)));
    expect(app.notices).toHaveLength(1);
    offline = false;
    await app.emit('session_start');
    expect(app.prompts[0]?.options).toEqual(['Mark review complete', 'Launch review']);
    expect(app.sent[0]?.details?.ciEvent).toBeUndefined();
  });

  it.each([
    ['compound command', boundary(`git status --short && ${restCommand}`, 'compound', restReceipt)],
    ['background command', boundary(`${restCommand} &`, 'background', restReceipt)],
    ['projected output', boundary(`${restCommand} --jq .html_url`, 'projected', 'https://github.com/owner/repo/pull/42')],
    ['pipeline with unrelated prefix', boundary(`git status; ${bodyPipeline}`, 'pipeline-prefix', projectedReceipt())],
    ['pipeline with synthetic receipt projection', boundary(bodyPipeline.replace('number,html_url,head:', 'number,html_url:"https://github.com/owner/repo/pull/42",head:'), 'pipeline-projection', projectedReceipt())],
    ['pipeline with invalid projected receipt', boundary(bodyPipeline, 'pipeline-bad-receipt', restReceipt)],
    ['batch tool output', { ...boundary(restCommand, 'batch', restReceipt), toolName: 'functions.ctx_batch',
      input: { commands: [restCommand, 'git status --short'] } }],
    ['multiple response records', boundary(restCommand, 'multiple', `${restReceipt}\n${restReceipt}`)],
    ['diagnostic-only output', { ...boundary(restCommand, 'diagnostic'), result: { stderr: restReceipt } }],
  ] as const)('does not launch local Review for unattributed REST evidence: %s', async (_label, event) => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', event);
    expect(app.sent).toEqual([]);
  });

  it('launches Review for a successful push before an unattributable REST receipt', async () => {
    const input = fixture();
    const app = await harness(input, [], {}, async () => 'local');
    await app.emit('tool_result', boundary(`git push origin feature && ${restCommand}`, 'push-before-rest', restReceipt));
    expect(app.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan']);
    expect(app.sent[0]?.details).toMatchObject({ ciEvent: 'push', head: input.head });
  });

  it('uses the exact created PR URL with the remembered checkout from a workspace CWD', async () => {
    const input = fixture();
    const queryPr = vi.fn(async () => input.pr);
    const app = await harness(input, [], { queryPr });
    const workspace = dirname(input.repo);
    app.ctx.cwd = workspace;
    rememberActiveRepo(input.repo);

    await app.emit('tool_result', boundary(
      'gh pr create --repo owner/repo --base main --head feature',
      'workspace-pr-create',
      'https://github.com/owner/repo/pull/42\n',
    ));

    expect(app.sent.map((message) => message.customType)).toEqual(['pr-boundary-launch-plan']);
    expect(app.sent[0]?.details).toMatchObject({
      prNumber: 42,
      head: input.head,
      boundaryToolUseId: 'workspace-pr-create',
      ciEvent: 'pr-create',
    });
    expect(queryPr).toHaveBeenCalledTimes(2);
    expect(queryPr).toHaveBeenNthCalledWith(1, input.repo, 'https://github.com/owner/repo/pull/42');
    expect(queryPr).toHaveBeenNthCalledWith(2, input.repo, 'https://github.com/owner/repo/pull/42');

    await app.emit('tool_result', boundary(
      'gh pr create --repo owner/repo --base main --head feature',
      'workspace-pr-create-repeat',
      'https://github.com/owner/repo/pull/42\n',
    ));
    expect(app.sent).toHaveLength(1);
  });

  it.each([
    ['no created PR URL', 'ok'],
    ['multiple created PR URLs', 'https://github.com/owner/repo/pull/42\nhttps://github.com/owner/repo/pull/43\n'],
    ['a malformed created PR URL', 'https://[/owner/repo/pull/42\n'],
    ['a different host', 'https://other.example/owner/repo/pull/42\n'],
    ['a different repository', 'https://github.com/other/repo/pull/42\n'],
  ])('does not use the remembered checkout for workspace PR creation with %s', async (_case, output) => {
    const input = fixture();
    const app = await harness(input, []);
    app.ctx.cwd = dirname(input.repo);
    rememberActiveRepo(input.repo);

    await app.emit('tool_result', boundary(
      'gh pr create --repo owner/repo --base main --head feature',
      `workspace-pr-create-${output.length}`,
      output,
    ));

    expect(app.sent).toHaveLength(0);
  });

  it('does not fall back when a workspace PR creation has no remembered checkout', async () => {
    const input = fixture();
    const app = await harness(input, []);
    app.ctx.cwd = dirname(input.repo);

    await app.emit('tool_result', boundary(
      'gh pr create --repo owner/repo --base main --head feature',
      'workspace-pr-create-no-memory',
      'https://github.com/owner/repo/pull/42\n',
    ));

    expect(app.sent).toHaveLength(0);
  });

  it('does not replace an explicit checkout with remembered memory', async () => {
    const input = fixture();
    const other = fixture();
    const queryRepository = vi.fn(async (repo: string) => ({
      gitHost: 'github.com',
      repository: repo === other.repo ? 'other/repo' : 'owner/repo',
    }));
    const queryPr = vi.fn(async () => input.pr);
    const app = await harness(input, [], { queryRepository, queryPr });
    app.ctx.cwd = dirname(input.repo);
    rememberActiveRepo(input.repo);

    await app.emit('tool_result', boundary(
      `cd ${other.repo} && gh pr create --repo owner/repo --base main --head feature`,
      'workspace-pr-create-explicit-checkout',
      'https://github.com/owner/repo/pull/42\n',
    ));

    expect(queryRepository).toHaveBeenCalledWith(other.repo);
    expect(queryPr).not.toHaveBeenCalled();
    expect(app.sent).toHaveLength(0);
  });

  it.each([
    ['a different branch', (input: ReturnType<typeof fixture>) => ({ ...input.pr, headRefName: 'other' })],
    ['a different head', (input: ReturnType<typeof fixture>) => ({ ...input.pr, headRefOid: input.base })],
  ])('does not emit a plan when the exact created PR has %s', async (_case, result) => {
    const input = fixture();
    const queryPr = vi.fn(async () => result(input));
    const app = await harness(input, [], { queryPr, headRetryDelaysMs: [0] });
    app.ctx.cwd = dirname(input.repo);
    rememberActiveRepo(input.repo);

    await app.emit('tool_result', boundary(
      'gh pr create --repo owner/repo --base main --head feature',
      `workspace-pr-create-${_case}`,
      'https://github.com/owner/repo/pull/42\n',
    ));

    expect(queryPr).toHaveBeenCalledWith(input.repo, 'https://github.com/owner/repo/pull/42');
    expect(app.sent).toHaveLength(0);
  });

  it('does not fall back after an ambiguous cd path', async () => {
    const input = fixture();
    const app = await harness(input, []);
    app.ctx.cwd = dirname(input.repo);
    rememberActiveRepo(input.repo);

    await app.emit('tool_result', boundary(
      'cd "$unknown" && gh pr create --repo owner/repo --base main --head feature',
      'workspace-pr-create-ambiguous-cd',
      'https://github.com/owner/repo/pull/42\n',
    ));

    expect(app.sent).toHaveLength(0);
  });

  it('retains the exact created PR target through completion lookup', async () => {
    const input = fixture();
    const queryPr = async (_repo: string, target?: string) =>
      target === 'https://github.com/owner/repo/pull/42' ? input.pr : { ...input.pr, number: 43 };
    const app = await harness(input, [], { queryPr });
    app.ctx.cwd = dirname(input.repo);
    rememberActiveRepo(input.repo);

    await app.emit('tool_result', boundary(
      'gh pr create --repo owner/repo --base main --head feature',
      'workspace-pr-create-completion',
      'https://github.com/owner/repo/pull/42\n',
    ));
    await app.emit('agent_end');
    appendSuccessfulRound(input, ['code-reviewer', 'spec-reviewer', 'doc-updater'], 'workspace-completion');
    await app.submit();
    await app.turn();

    expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status).toBe('complete');
    expect(app.sent.map((message) => message.customType)).toEqual([
      'pr-boundary-launch-plan',
      'pr-boundary-triage-report',
      'pr-boundary-fix-follow-up',
    ]);
  });

  it('automatically emits the exact review plan after successful PR reopen without requiring UI', async () => {
    await expectAutomaticDeliveryPlan('gh pr reopen 42', false);
  });

  it('retries delivery while the authoritative PR head is synchronizing', async () => {
    const input = fixture();
    const stale = { ...input.pr, headRefOid: input.base };
    let calls = 0;
    const sleep = vi.fn(async () => undefined);
    const app = await harness(input, [], {
      queryPr: async () => { calls += 1; return calls === 1 ? stale : input.pr; },
      headRetryDelaysMs: [0, 1],
      sleep,
    });
    await app.emit('tool_result', boundary('git push origin feature', 'push-retry'));

    expect(sleep).toHaveBeenCalledWith(1);
    expect(app.sent.map((message) => message.customType)).toEqual(['pr-boundary-launch-plan']);
  });

  it.each([1, 2])('delivers one exact-head plan when PR lookup %s fails transiently', async failure => {
    const { PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
    const input = fixture();
    let calls = 0;
    const app = await harness(input, [], {
      queryPr: async () => ++calls === failure ? PR_LOOKUP_FAILED : input.pr,
      headRetryDelaysMs: [0, 1],
      sleep: async () => undefined,
    });
    await app.emit('tool_result', boundary('git push origin HEAD:feature', 'push-transient'));
    expect(app.sent).toEqual([expect.objectContaining({ customType: 'pr-boundary-launch-plan',
      details: expect.objectContaining({ head: input.head }) })]);
  });

  it('delivers one exact-head plan after transient repository discovery failure', async () => {
    let failed = false;
    const input = fixture();
    const app = await harness(input, [], {
      queryRepository: async () => {
        if (!failed) { failed = true; return undefined; }
        return { gitHost: 'github.com', repository: 'owner/repo' };
      },
      sleep: async () => undefined,
    });
    await app.emit('tool_result', boundary('git push origin HEAD:feature', 'push-repo-transient'));
    expect(app.sent).toEqual([expect.objectContaining({ customType: 'pr-boundary-launch-plan',
      details: expect.objectContaining({ head: input.head }) })]);
  });

  it('warns without launching an unverified plan when PR lookups keep failing after push', async () => {
    const { PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
    const app = await harness(fixture(), [], {
      queryPr: async () => PR_LOOKUP_FAILED,
      headRetryDelaysMs: [0, 1],
      sleep: async () => undefined,
    });
    await app.emit('tool_result', boundary('git push origin HEAD:feature', 'push-unverified'));
    expect(app.sent).toHaveLength(0);
    expect(app.notices).toEqual([expect.stringContaining('PR verification unavailable')]);
  });

  it.each([
    ['PR outage', 'fork/repo', 'github.com', true],
    ['repository outage', 'fork/repo', 'github.com', true],
    ['wrong slug', 'other/repo', 'github.com', false],
    ['missing slug', null, 'github.com', false],
    ['wrong host', 'fork/repo', 'github.example.test', false],
    ['PR host mismatch', 'fork/repo', 'github.com', false],
    ['PR base mismatch', 'fork/repo', 'github.com', false],
    ['missing PR URL', 'fork/repo', 'github.com', false],
    ['cancelled consent', 'fork/repo', 'github.com', true],
  ] as const)('recovers pinned push CI only with a matching PR head repository (%s)', async (scenario, headRepository, gitHost, matches) => {
    const { PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
    const input = fixture();
    let offline = true;
    const app = await harness(input, [scenario === 'cancelled consent' ? undefined : 'Launch review'], {
      queryRepository: async () => offline && scenario === 'repository outage' ? undefined : { gitHost, repository: 'owner/repo' },
      queryPr: async () => offline && scenario !== 'repository outage' ? PR_LOOKUP_FAILED : { ...input.pr,
        url: scenario === 'missing PR URL' ? undefined : `https://${scenario === 'PR host mismatch' ? 'github.example.test' : gitHost}/${scenario === 'PR base mismatch' ? 'other/repo' : 'owner/repo'}/pull/42`,
        headRepository: headRepository ? { nameWithOwner: headRepository } : null },
      sleep: async () => {},
    });
    const branch = input.pr.headRefName;
    const command = `git push --force-with-lease=refs/heads/${branch}: -- 'https://github.com/fork/repo.git' '${input.head}:refs/heads/${branch}'`;
    await app.emit('tool_result', boundary(command, 'pinned-outage'));
    expect(app.notices).toEqual([expect.stringContaining('PR verification unavailable')]);
    expect(app.sent).toEqual([]);
    offline = false;
    await app.emit('session_start');
    expect(app.prompts[0]?.options).toEqual(matches ? ['Launch review'] : ['Mark review complete', 'Launch review']);
    if (scenario === 'cancelled consent') {
      expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status).toBe('missing');
      expect(app.sent).toEqual([]);
      return;
    }
    expect(app.sent).toHaveLength(1);
    expect(app.sent[0]).toMatchObject({ customType: 'pr-boundary-launch-plan', details: { head: input.head } });
    expect(app.sent[0]?.details?.ciEvent).toBe(matches ? 'push' : undefined);
  });

  it.each([null, 'other/repo'])('does not credit a develop push when the final lookup returns %s', async finalRepository => {
    const input = fixture();
    let finalLookup = false;
    const app = await harness(input, [], {
      queryPr: async () => ({ ...input.pr, baseRefName: 'develop', url: 'https://github.com/owner/repo/pull/42', headRepository: finalLookup
        ? (finalRepository ? { nameWithOwner: finalRepository } : null) : { nameWithOwner: 'fork/repo' } }),
      queryCiJson: async () => { finalLookup = true; return undefined; },
    });
    const branch = input.pr.headRefName;
    const command = `git push --force-with-lease=refs/heads/${branch}: -- 'https://github.com/fork/repo.git' '${input.head}:refs/heads/${branch}'`;
    await app.emit('tool_result', boundary(command, 'pinned-develop-refresh'));
    expect(finalLookup).toBe(true);
    expect(app.sent).toEqual([]);
  });

  it.each((['after consent', 'final develop refresh'] as const).flatMap(point => [
    [point, 'head attribution lost', 'https://github.com/owner/repo/pull/42', true, undefined],
    [point, 'wrong PR host', 'https://github.example.test/owner/repo/pull/42', false, undefined],
    [point, 'wrong PR base repository', 'https://github.com/other/repo/pull/42', false, undefined],
    [point, 'wrong PR number in URL', 'https://github.com/owner/repo/pull/99', false, undefined],
    [point, 'missing PR URL', undefined, false, undefined],
    [point, 'branch moves during lookup', 'https://github.com/owner/repo/pull/42', false, 'branch'],
    [point, 'HEAD moves during lookup', 'https://github.com/owner/repo/pull/42', false, 'head'],
  ] as const))('checks consented recovery %s: %s', async (lossPoint, _case, refreshedUrl, launches, drift) => {
    const { PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
    const input = fixture();
    let offline = true;
    let onlineLookups = 0;
    let finalLookup = false;
    let liveBranch = input.pr.headRefName;
    let liveHead = input.head;
    const app = await harness(input, ['Launch review'], {
      queryBranch: async () => liveBranch,
      queryHead: async () => liveHead,
      queryPr: async () => {
        if (offline) return PR_LOOKUP_FAILED;
        onlineLookups += 1;
        const lost = lossPoint === 'after consent' ? onlineLookups > 1 : finalLookup;
        if (lost && drift === 'branch') liveBranch = 'other-branch';
        if (lost && drift === 'head') liveHead = input.base;
        return { ...input.pr, baseRefName: 'develop', url: lost ? refreshedUrl : 'https://github.com/owner/repo/pull/42',
          headRepository: lost && launches ? null : { nameWithOwner: 'fork/repo' } };
      },
      queryCiJson: async () => { finalLookup = true; return undefined; },
    });
    const branch = input.pr.headRefName;
    const command = `git push --force-with-lease=refs/heads/${branch}: -- 'https://github.com/fork/repo.git' '${input.head}:refs/heads/${branch}'`;
    await app.emit('tool_result', boundary(command, 'pinned-develop-recovery'));
    offline = false;
    await app.emit('session_start');
    expect(app.prompts[0]?.options).toEqual(['Launch review']);
    expect(finalLookup).toBe(lossPoint === 'final develop refresh');
    if (!launches) {
      expect(app.sent).toEqual([]);
      return;
    }
    expect(app.sent).toHaveLength(1);
    expect(app.sent[0]).toMatchObject({ customType: 'pr-boundary-launch-plan', details: { head: input.head } });
    expect(app.sent[0]?.details?.ciEvent).toBeUndefined();
    expect(app.sent[0]?.details?.boundaryEvent).toBeUndefined();
  });

  it('keeps explicit other-repository reopens silent during a PR lookup outage', async () => {
    const { PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
    const app = await harness(fixture(), [], { queryPr: async () => PR_LOOKUP_FAILED });
    await app.emit('tool_result', boundary('gh --repo other/repo pr reopen 42', 'reopen-outage'));
    expect(app.notices).toEqual([]);
    expect(app.sent).toEqual([]);
  });

  it.each(['unrelated reopen', 'different created PR', 'exact created PR', 'no branch PR'] as const)('binds outage recovery to the delivery target (%s)', async scenario => {
    const { PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
    const input = fixture();
    let offline = true;
    const exactTarget = scenario === 'exact created PR' || scenario === 'no branch PR';
    const app = await harness(input, ['Launch review'], {
      queryPr: async (_repo: string, target?: string) => {
        if (offline) return PR_LOOKUP_FAILED;
        if (exactTarget && target === 'https://github.com/owner/repo/pull/99') return { ...input.pr, number: 99 };
        return scenario === 'no branch PR' ? undefined : input.pr;
      },
    });
    if (scenario === 'unrelated reopen') {
      await app.emit('tool_result', boundary('git push origin feature', 'push-blocked'));
      await app.emit('tool_result', boundary('gh pr reopen 99', 'reopen-blocked'));
    } else {
      await app.emit('tool_result', { ...boundary('gh pr create', 'create-blocked'),
        content: [{ type: 'text', text: 'https://github.com/owner/repo/pull/99' }] });
    }
    offline = false;
    await app.emit('session_start');
    expect(app.prompts[0]?.options).toEqual(scenario === 'different created PR' ? ['Mark review complete', 'Launch review'] : ['Launch review']);
    expect(app.sent[0]?.details).toMatchObject({ prNumber: exactTarget ? 99 : 42, head: input.head });
    expect(app.sent[0]?.details?.ciEvent).toBe(scenario === 'unrelated reopen' ? 'push'
      : exactTarget ? 'pr-create' : undefined);
  });

  it('does not retry an unrelated push while the current PR head is stale', async () => {
    const input = fixture();
    const stale = { ...input.pr, headRefOid: input.base };
    const sleep = vi.fn(async () => undefined);
    const queryPr = vi.fn(async () => stale);
    const app = await harness(input, [], {
      queryPr,
      headRetryDelaysMs: [0, 1, 3],
      sleep,
    });
    await app.emit('tool_result', boundary('git push origin unrelated', 'push-unrelated-stale'));

    expect(queryPr).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(app.sent).toHaveLength(0);
  });

  it('keeps unrelated PR reopen delivery inert', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('gh pr reopen 99', 'reopen-unrelated'));
    await app.emit('tool_result', boundary('gh --repo other/repo pr reopen 42', 'reopen-other-repo'));

    expect(app.prompts).toHaveLength(0);
    expect(app.sent).toHaveLength(0);
  });

  it('repeats after cancellation and stays silent after marking complete', async () => {
    const input = fixture();
    const app = await harness(input, [undefined, 'Mark review complete']);
    await app.emit('tool_result', boundary('git pull'));
    expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status).toBe('missing');
    expect(app.sent).toHaveLength(0);
    await app.emit('tool_result', boundary('git pull'));
    await app.emit('tool_result', boundary('git pull'));

    expect(app.prompts).toHaveLength(2);
    expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status).toBe('complete');
    expect(app.sent).toHaveLength(0);
  });

  it('retains explicit Mark review complete across a fresh extension instance without launching review', async () => {
    const input = fixture();
    const first = await harness(input, ['Mark review complete']);
    await first.emit('tool_result', boundary('git pull'));
    expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') })).toMatchObject({
      status: 'complete', marker: input.identity,
    });
    expect(first.sent).toHaveLength(0);

    const resumed = await harness(input);
    await resumed.emit('session_start', { reason: 'resume' });
    expect(resumed.prompts).toHaveLength(0);
    expect(resumed.sent).toHaveLength(0);
  });

  it('does not apply Mark review complete to a head that changed while the choice was open', async () => {
    const input = fixture();
    const app = await harness(input);
    app.ctx.ui.select = async () => {
      input.head = 'b'.repeat(40);
      input.pr.headRefOid = input.head;
      return 'Mark review complete';
    };
    await app.emit('tool_result', boundary('git pull'));
    const root = join(input.home, '.codeflare/review-state/v1');
    expect(readCompletion(input.identity, { root }).status).toBe('missing');
    expect(readCompletion({ ...input.identity, head: input.head }, { root }).status).toBe('missing');
    expect(app.sent).toHaveLength(0);
  });

  it('honors an existing user-scoped marker without prompting', async () => {
    const input = fixture();
    writeCompletion(input.identity, {
      root: join(input.home, '.codeflare/review-state/v1'),
    });
    const app = await harness(input);
    await app.emit('session_start', { reason: 'resume' });
    await app.emit('tool_result', boundary('git push origin feature'));

    expect(app.prompts).toHaveLength(0);
    expect(app.sent).toHaveLength(0);
  });

  it('launches current contextual reviewers and CI and suppresses dialogs while active', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-1'));
    await app.emit('tool_result', boundary('git pull', 'pull-2'));

    expect(app.prompts).toHaveLength(0);
    expect(app.sent.map((message) => message.customType)).toEqual(['pr-boundary-launch-plan']);
    expect(app.sent[0]?.details).toMatchObject({
      head: input.head,
      requiredLanes: ['code-reviewer', 'spec-reviewer', 'doc-updater'],
      ciEvent: 'push',
    });
    expect(app.sent[0]?.content).toContain('output_file=/tmp/codeflare-pr-42-');
  });

  it('keeps concurrent delivery identities independent while suppressing only an active exact round', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-first'));
    write(input.repo, 'src/next.ts', 'export const next = true;\n');
    git(input.repo, 'add', 'src/next.ts');
    git(input.repo, 'commit', '-m', 'next review head');
    input.head = git(input.repo, 'rev-parse', 'HEAD');
    input.pr.headRefOid = input.head;
    input.identity.head = input.head;
    await app.emit('tool_result', boundary('git push origin feature', 'push-next'));

    expect(app.sent.filter((message) => message.customType === 'pr-boundary-launch-plan').map((message) => message.details?.head))
      .toEqual([expect.any(String), input.head]);
  });

  it('REQ-AGENT-153 AC2: overlapping native attempts for one exact identity emit one effective round', async () => {
    const input = fixture();
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const refreshing = new Promise<void>((resolve) => { entered = resolve; });
    let lookups = 0;
    const app = await harness(input, [], { queryPr: async () => {
      if (++lookups === 2) { entered(); await held; }
      return { ...input.pr };
    } });
    const first = app.emit('tool_result', boundary('git push origin feature', 'native-attempt-A'));
    await refreshing;
    try {
      await app.emit('tool_result', boundary('git push origin feature', 'native-attempt-B'));
      expect(app.sent.map((message) => message.details?.boundaryToolUseId)).toEqual(['native-attempt-B']);
    } finally { release(); }
    await first;
    expect(app.sent.map((message) => message.customType)).toEqual(['pr-boundary-launch-plan']);
    expect(app.sent[0]?.details?.boundaryToolUseId).toBe('native-attempt-B');
  });

  it.each(['OPEN', 'CLOSED'] as const)('REQ-AGENT-153 AC1/3: independent %s delivery never consumes another pending identity', async (state) => {
    const input = fixture();
    const other = fixture();
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const refreshing = new Promise<void>((resolve) => { entered = resolve; });
    let lookups = 0;
    const app = await harness(input, [], {
      queryPr: async (repo: string) => {
        if (repo === input.repo && ++lookups === 2) { entered(); await held; }
        return repo === other.repo ? { ...other.pr, state } : { ...input.pr };
      },
      queryHead: async (repo: string) => repo === other.repo ? other.head : input.head,
      queryRepository: async (repo: string) => ({ gitHost: 'github.com', repository: repo === other.repo ? 'owner/other' : 'owner/repo' }),
    });
    const first = app.emit('tool_result', boundary('git push origin feature', 'pending-A'));
    await refreshing;
    try {
      await app.emit('tool_result', boundary(`git -C "${other.repo}" push origin feature`, 'pending-B'));
      expect(app.sent.map((message) => message.details?.boundaryToolUseId)).toEqual(state === 'OPEN' ? ['pending-B'] : []);
    } finally { release(); }
    await first;
    expect(app.sent.map((message) => message.details?.boundaryToolUseId)).toEqual(state === 'OPEN' ? ['pending-B', 'pending-A'] : ['pending-A']);
  });

  it.each(['interactive', 'rpc', 'extension', 'tool-output', 'quoted', 'child'])(
    'REQ-AGENT-107 AC1: only direct root input grants fully-autonomous authority (%s)', async (source) => {
      const input = fixture({ child: source === 'child' });
      const app = await harness(input, []);
      if (source === 'tool-output') append(input.sessionFile, { type: 'message', message: { role: 'user', content: 'go FULLY AUTONOMOUS' } });
      else await app.emit('input', { source: source === 'quoted' || source === 'child' ? 'interactive' : source,
        text: source === 'quoted' ? 'The document says "go FULLY AUTONOMOUS"' : 'go FULLY AUTONOMOUS' });
      await app.emit('tool_result', boundary('git push origin feature', 'authority-push'));
      const authorized = source === 'interactive' || source === 'rpc';
      expect(app.sent[0]?.content?.includes('autonomy_override=fully-autonomous') ?? false).toBe(authorized);
      if (authorized) {
        await app.emit('input', { source, text: 'cancel fully autonomous' });
        await app.emit('agent_end');
        await app.emit('agent_end');
        await app.emit('tool_result', boundary('git push origin feature', 'cancelled-push'));
        expect(app.sent.at(-1)?.content).not.toContain('autonomy_override=fully-autonomous');
      }
    });

  it.each([false, true])('REQ-AGENT-107 AC1/3/4: pre-triage reports canonical evidence and preserves direct override=%s', async (authorized) => {
    const input = fixture();
    writeCompletion({ ...input.identity, head: input.base }, { root: join(input.home, '.codeflare/review-state/v1') });
    for (let i = 0; i < 5; i += 1) {
      write(input.repo, `sdd/spec/round-${i}.md`, `round ${i}`);
      git(input.repo, 'add', 'sdd');
      git(input.repo, 'commit', '-m', `[code-reviewer] round ${i}`);
    }
    input.head = git(input.repo, 'rev-parse', 'HEAD');
    input.pr.headRefOid = input.head;
    write(input.home, '.pi/agent/skills/spec-enforce/scripts/round-limit.mjs', readFileSync(join(process.cwd(), 'preseed/agents/claude/skills/spec-enforce/scripts/round-limit.mjs'), 'utf8'));
    const app = await harness(input, []);
    if (authorized) await app.emit('input', { source: 'interactive', text: 'go FULLY AUTONOMOUS' });
    await app.emit('tool_result', boundary('git push origin feature', 'gate-push'));
    expect(app.sent[0]?.content).toContain(`spec-reviewer: counted=5 gate=${authorized ? 'continue' : 'stop'}`);
    expect(((app.sent[0]?.details?.requiredLanes ?? []) as string[]).includes('spec-reviewer')).toBe(authorized);
  });

  it('acknowledges a valid zero-lane delta and emits only independent CI', async () => {
    const input = generatedOnlyFixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-generated'));

    expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status).toBe('complete');
    expect(app.sent).toHaveLength(1);
    expect(app.sent[0]?.details?.requiredLanes).toEqual([]);
    expect(app.sent[0]?.content).toContain('No reviewer launch is required; start CI now.');
    expect(app.sent[0]?.content).not.toContain('JOINT TRIAGE');
    expect(app.sent[0]?.content).not.toContain('REMEDIATION');
  });

  it.each([
    'ordinary push', 'variable path push', 'recovered delivery', 'transient lookup', 'unavailable lookup', 'changed head', 'unwritable marker',
  ] as const)('stamps completion only after terminal evidence and canonical triage, then emits FIX (%s)', async scenario => {
    const input = fixture();
    const { PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
    let settling = false;
    let changedHeadObserved = false;
    let transient = scenario === 'transient lookup';
    let deliveryUnavailable = scenario === 'recovered delivery';
    const app = await harness(input, deliveryUnavailable ? ['Launch review'] : [], {
      sleep: async () => {},
      queryPr: async () => {
        if (deliveryUnavailable) return PR_LOOKUP_FAILED;
        if (settling && (transient || scenario === 'unavailable lookup')) {
          transient = false;
          return PR_LOOKUP_FAILED;
        }
        if (settling && scenario === 'changed head') {
          return changedHeadObserved ? { ...input.pr, headRefOid: input.base } : PR_LOOKUP_FAILED;
        }
        return input.pr;
      },
    });
    const commandText = scenario === 'variable path push' ? originalVariablePathPush(input) : 'git push origin feature';
    if (commandText.includes('git -C')) app.ctx.cwd = dirname(input.repo);
    if (deliveryUnavailable) append(input.sessionFile, toolCall('push-1', 'bash', { command: commandText }), toolResult('push-1', 'bash'));
    await app.emit('tool_result', boundary(commandText, 'push-1'));
    if (deliveryUnavailable) {
      expect(app.notices).toEqual([expect.stringContaining('PR verification unavailable')]);
      expect(app.sent).toEqual([]);
      deliveryUnavailable = false;
      await app.emit('session_start');
    }
    await app.emit('agent_end');

    const plan = app.sent[0]!;
    const lanes = plan.details?.requiredLanes as ReviewLane[];
    const launches = lanes.flatMap((lane, index) => {
      const id = `review-${index}`;
      return [
        toolCall(id, 'subagent', {
          subagent_type: lane,
          run_in_background: true,
          inherit_context: false,
          prompt: reviewerPrompt(input.head, lane),
        }),
        toolResult(id, 'subagent'),
        notification(id),
      ];
    });
    if (scenario === 'recovered delivery') {
      expect(plan.details).toMatchObject({ head: input.head, ciEvent: 'push' });
      append(input.sessionFile, ...launches);
      expect(await app.submit()).toMatchObject({ isError: true });
      await app.emit('agent_settled');
      expect(app.sent.filter(message => message.customType === 'pr-boundary-fix-follow-up')).toEqual([]);
      expect(readCompletion(input.identity).status).not.toBe('complete');
    }
    const ciId = 'ci-1';
    append(input.sessionFile,
      ...(scenario === 'recovered delivery' ? [] : launches),
      toolCall(ciId, 'subagent', {
        subagent_type: 'ci-monitor',
        run_in_background: true,
        inherit_context: false,
        prompt: JSON.stringify({ repo: 'owner/repo', pr: 42, head: input.head, cwd: input.repo }),
      }),
      toolResult(ciId, 'subagent', { status: 'background', agentId: ciId, subagentType: 'ci-monitor' }),
      notification(ciId, `<result>CI_RESULT success\npr=42 head=${input.head} repo=owner/repo</result>`),
    );
    const root = join(input.home, '.codeflare/review-state/v1');
    const markerDirectory = dirname(completionPath(input.identity, root));
    if (scenario === 'unwritable marker') {
      mkdirSync(dirname(markerDirectory), { recursive: true });
      symlinkSync(input.repo, markerDirectory);
    }
    await app.submit();
    if (scenario === 'recovered delivery') {
      const replacement = await harness(input, ['Launch review']);
      await replacement.emit('session_start');
      await replacement.emit('agent_end');
      await replacement.emit('agent_settled');
      expect(replacement.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan']);
      expect(readCompletion(input.identity, { root }).status).not.toBe('complete');
    }
    settling = true;
    await app.turn();

    if (scenario === 'changed head') {
      const originalMessages = ['pr-boundary-launch-plan', 'pr-boundary-triage-report'];
      expect(app.sent.map(message => message.customType)).toEqual(originalMessages);
      expect(app.notices.at(-1)).toMatch(/Remediation not sent:.+unavailable/i);
      changedHeadObserved = true;
      await app.emit('agent_settled');
      expect(app.sent.at(-1)?.content).toMatch(/superseded.*round is closed/i);
      expect(await app.submit()).toMatchObject({ isError: true });
      expect(await app.turn()).toBeUndefined();
      await app.emit('agent_settled');
      expect(app.sent.map(message => message.customType)).toEqual([...originalMessages, 'pr-boundary-triage-correction']);
      expect(app.markerAtFix).toEqual([]);
      for (const head of [input.head, input.base]) {
        expect(readCompletion({ ...input.identity, head }, { root }).status).not.toBe('complete');
      }
      return;
    }
    if (scenario === 'unavailable lookup' || scenario === 'unwritable marker') {
      await app.emit('agent_settled');
      expect(readCompletion(input.identity, { root }).status).not.toBe('complete');
      expect(app.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan', 'pr-boundary-triage-report']);
      expect(app.notices).toEqual(['Codeflare Review System Launched: PR #42', expect.stringMatching(/Remediation not sent:.+(?:unavailable|changed|save)/i)]);
      settling = false;
      if (scenario === 'unwritable marker') rmSync(markerDirectory);
      await app.emit('agent_settled');
    }
    await app.emit('agent_settled');
    expect(app.markerAtFix).toEqual(['complete']);
    expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status).toBe('complete');
    expect(app.sent.map((message) => message.customType)).toEqual([
      'pr-boundary-launch-plan',
      'pr-boundary-triage-report',
      'pr-boundary-fix-follow-up',
    ]);
  });

  it('treats every exact-head CI result as terminal and writes completion before FIX', async () => {
    for (const result of ['success', 'failure', 'timeout'] as const) {
      const input = fixture();
      const app = await harness(input, []);
      await app.emit('tool_result', boundary('git push origin feature', `push-${result}`));
      await app.emit('agent_end');
      const lanes = app.sent[0]!.details?.requiredLanes as ReviewLane[];
      append(input.sessionFile,
        ...lanes.flatMap((lane, index) => {
          const id = `${result}-review-${index}`;
          return [
            toolCall(id, 'subagent', {
              subagent_type: lane,
              run_in_background: true,
              inherit_context: false,
              prompt: reviewerPrompt(input.head, lane),
            }),
            toolResult(id, 'subagent'),
            notification(id),
          ];
        }),
        toolCall(`${result}-ci`, 'subagent', {
          subagent_type: 'ci-monitor',
          run_in_background: true,
          inherit_context: false,
          prompt: JSON.stringify({ repo: 'owner/repo', pr: 42, head: input.head, cwd: input.repo }),
        }),
        toolResult(`${result}-ci`, 'subagent', { status: 'background', agentId: `${result}-ci`, subagentType: 'ci-monitor' }),
        notification(`${result}-ci`, `<result>CI_RESULT ${result}\npr=42 head=${input.head} repo=owner/repo</result>`),
      );
      await app.submit();
      expect(readCompletion(input.identity).status).not.toBe('complete');
      const table = app.sent.find(message => message.customType === 'pr-boundary-triage-report');
      expect(table).toMatchObject({ display: true, content: expect.stringContaining('## Codelfare Review System Triage: PR #42') });
      expect(table?.content).toContain(`| Exact-head CI | Terminal exact-head ${result} | CI_RESULT ${result} | Required CI evidence | Status only |`);
      await app.turn();

      const marker = readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') });
      const fix = app.sent.find((message) => message.customType === 'pr-boundary-fix-follow-up');
      expect(marker.status).toBe('complete');
      expect(fix).toMatchObject({ display: false, content: expect.stringContaining('Apply only accepted minimal decisions') });
      expect(fix?.content).toContain('If multiple Todos are active, select the owning Todo with `todo update id=<id> status=in_progress` before any work calls, including parallel reads.');
      expect(fix?.content).toContain('No fixes were accepted. Still include authorized additions');
      expect(fix?.content).toContain('If neither exists, do not edit, commit or push');
      expect(fix?.content).not.toContain('No fixes were accepted. Do not edit');
      expect(app.notices).toEqual(['Codeflare Review System Launched: PR #42', 'Codeflare Review Remediation Launched: PR #42']);
    }
  });

  it('REQ-AGENT-244: unrelated PR creation cannot suppress the active exact-head FIX', async () => {
    const input = fixture();
    const unrelated = join(input.home, 'curation');
    mkdirSync(join(unrelated, '.git'), { recursive: true });
    const { selectOperatorReviewApplicability } = await import('../../../preseed/agents/pi/extensions/operator-review-selector');
    const app = await harness(input, [], {}, async event => {
      if (event.toolCallId !== 'other-pr') return 'local';
      const previous = process.env.ENTERPRISE_MODE;
      process.env.ENTERPRISE_MODE = 'active';
      try { return await selectOperatorReviewApplicability(event, { cwd: input.repo }); }
      finally {
        if (previous === undefined) delete process.env.ENTERPRISE_MODE;
        else process.env.ENTERPRISE_MODE = previous;
      }
    });
    await app.emit('tool_result', boundary('gh pr create --base main', 'owner-pr', 'https://github.com/owner/repo/pull/42'));
    await app.emit('agent_end');
    const lanes = app.sent[0]!.details?.requiredLanes as ReviewLane[];
    appendRoundLaunches(input, lanes, 'owned');
    const otherPr = boundary(`cd ${JSON.stringify(unrelated)} && gh pr create --base main`, 'other-pr', 'https://github.com/owner/curation/pull/95');
    await app.emit('tool_call', otherPr);
    await app.emit('tool_result', otherPr);
    await app.emit('agent_end');
    appendRoundResults(input, lanes, 'owned');
    await app.submit();
    await app.turn();
    expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status).toBe('complete');
    await app.emit('agent_end');
    expect(app.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan', 'pr-boundary-triage-report', 'pr-boundary-fix-follow-up']);
    expect(app.markerAtFix).toEqual(['complete']);
  });

  it.each([false, true])('REQ-AGENT-244: offers FIX on the next native turn without waiting for settlement (prior continuation=%s)', async priorContinuation => {
    const input = fixture();
    input.pr.number = input.identity.pr = 95;
    const app = await harness(input, [], {}, async () => 'local');
    await app.emit('tool_result', boundary('git push origin feature', 'timing-push'));
    await app.emit('agent_end');
    const lanes = app.sent[0]!.details?.requiredLanes as ReviewLane[];
    const entries = priorContinuation ? [{ type: 'custom_message', customType: 'todo-loop-continuation', content: 'Continue open work.', display: false }] : [];
    const boundaryEvent = { entries, continue: priorContinuation };
    appendRoundLaunches(input, lanes, 'timing');
    expect(await app.turn(boundaryEvent)).toBeUndefined();
    appendRoundResults(input, lanes, 'timing');
    await app.submit();
    const next = await app.turn(boundaryEvent);
    expect(readCompletion(input.identity).status).toBe('complete');
    expect(next).toEqual({ continue: true, entries: [...entries,
      expect.objectContaining({ type: 'custom_message', customType: 'pr-boundary-fix-follow-up', display: false,
        content: expect.stringContaining('Apply only accepted minimal decisions'),
        details: expect.objectContaining({ head: input.head }) })] });
    expect(await app.turn(boundaryEvent)).toBeUndefined();
    await app.emit('agent_end');
    await app.emit('agent_settled');
    expect(app.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan', 'pr-boundary-triage-report', 'pr-boundary-fix-follow-up']);
    expect(app.notices).toEqual(['Codeflare Review System Launched: PR #95', 'Codeflare Review Remediation Launched: PR #95']);
  });

  it('reminds once when a completed tool-free turn omits submission, even with a Markdown table', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-awaiting-triage'));
    await app.emit('agent_end');
    appendSuccessfulRound(input, app.sent[0]!.details?.requiredLanes as ReviewLane[], 'awaiting');
    append(input.sessionFile, markdownTriage());
    await app.turn({ outcome: 'aborted' });
    expect(app.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan']);
    await app.turn();
    await app.turn();
    await app.emit('agent_settled');
    expect(app.sent.slice(1)).toEqual([expect.objectContaining({ customType: 'pr-boundary-triage-correction',
      display: false, content: expect.stringContaining('submit_review_triage') })]);
    expect(readCompletion(input.identity).status).not.toBe('complete');
    await app.submit();
    await app.turn();
    expect(app.markerAtFix).toEqual(['complete']);
  });

  it('REQ-AGENT-053 AC2: recovers an exact reviewer completion without its notification', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-lost-notification'));
    await app.emit('agent_end');
    const lanes = app.sent[0]!.details?.requiredLanes as ReviewLane[];
    const lane = lanes[0]!;
    const others = lanes.slice(1);
    const agentId = 'reviewer-without-notification';
    const record = (id: string, type: ReviewLane, status = 'completed') => ({
      type: 'custom', customType: 'subagents:record', data: { id, type, status, startedAt: 1, completedAt: 2 },
    });
    const abandoned = { ...record(agentId, lane), id: 'abandoned-branch-entry' };
    append(input.sessionFile,
      ...others.flatMap(type => [
        toolCall(type, 'subagent', { subagent_type: type, run_in_background: true, inherit_context: false,
          prompt: reviewerPrompt(input.head, type) }),
        toolResult(type, 'subagent'), notification(type),
      ]),
      toolCall('older-review', 'subagent', { subagent_type: lane, run_in_background: true, inherit_context: false,
        prompt: reviewerPrompt(input.base, lane) }),
      toolResult('older-review', 'subagent', { agentId: 'earlier-head', subagentType: lane }),
      toolCall('current-review', 'subagent', { subagent_type: lane, run_in_background: true, inherit_context: false,
        prompt: reviewerPrompt(input.head, lane) }),
      toolResult('current-review', 'subagent', { agentId, subagentType: lane }),
      toolCall('current-ci', 'subagent', { subagent_type: 'ci-monitor', run_in_background: true, inherit_context: false,
        prompt: JSON.stringify({ repo: 'owner/repo', pr: 42, head: input.head, cwd: input.repo }) }),
      toolResult('current-ci', 'subagent', { status: 'background', agentId: 'current-ci', subagentType: 'ci-monitor' }),
      notification('current-ci', `<result>CI_RESULT success\npr=42 head=${input.head} repo=owner/repo</result>`),
      record('earlier-head', lane), record(agentId, lane === 'doc-updater' ? 'code-reviewer' : 'doc-updater'),
      record(agentId, lane, 'stopped'), abandoned,
    );
    const completion = () => readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status;
    const expectNoFix = async () => {
      await app.emit('agent_settled');
      expect(completion()).not.toBe('complete');
      expect(app.sent.some(message => message.customType === 'pr-boundary-fix-follow-up')).toBe(false);
    };
    app.ctx.sessionManager.getBranch = undefined;
    expect(await app.submit()).toMatchObject({ isError: true });
    await expectNoFix(); // Full history alone cannot establish branch membership.
    app.ctx.sessionManager.getBranch = () => app.ctx.sessionManager.getEntries().filter(entry => entry.id !== abandoned.id);
    await expectNoFix(); // A matching completion on another branch cannot authorize FIX.

    append(input.sessionFile, record(agentId, lane));
    await app.emit('agent_settled');
    expect(completion()).not.toBe('complete');
    await app.submit();
    await app.turn();
    expect(completion()).toBe('complete');
    expect(app.sent.at(-1)?.customType).toBe('pr-boundary-fix-follow-up');
  });

  it('reports malformed reviewer and CI launches once, then accepts corrected launches', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-rejected-launches'));
    await app.emit('agent_end');
    const requiredLanes = app.sent[0]?.details?.requiredLanes;
    expect(Array.isArray(requiredLanes)).toBe(true);
    const lane = (requiredLanes as ReviewLane[])[0]!;

    append(input.sessionFile,
      toolCall('bad-review', 'subagent', {
        subagent_type: lane,
        run_in_background: true,
        inherit_context: false,
        max_turns: 7,
        prompt: reviewerPrompt(input.head, lane),
      }),
      toolResult('bad-review', 'subagent'),
      toolCall('bad-inherit', 'subagent', {
        subagent_type: lane,
        run_in_background: true,
        prompt: reviewerPrompt(input.head, lane),
      }),
      toolResult('bad-inherit', 'subagent'),
      toolCall('bad-ci', 'subagent', {
        subagent_type: 'ci-monitor',
        run_in_background: true,
        inherit_context: false,
        prompt: JSON.stringify({ repo: 'owner/repo', pr: 42, head: '0'.repeat(40), cwd: input.repo }),
      }),
      toolResult('bad-ci', 'subagent'),
    );

    await app.emit('agent_settled');
    expect(app.sent.map((message) => message.customType)).toEqual([
      'pr-boundary-launch-plan',
      'pr-boundary-launch-rejection',
      'pr-boundary-launch-rejection',
      'pr-boundary-launch-rejection',
    ]);
    expect(app.sent[1]?.content).toContain('max_turns must be omitted');
    expect(app.sent[2]?.content).toContain('inherit_context must be false');
    expect(app.sent[3]?.content).toContain(`prompt head must equal ${input.head}`);

    await app.emit('agent_settled');
    expect(app.sent).toHaveLength(4);

    appendSuccessfulRound(input, app.sent[0]!.details?.requiredLanes as ReviewLane[], 'corrected');
    await app.submit();
    await app.turn();
    expect(app.sent.at(-1)?.customType).toBe('pr-boundary-fix-follow-up');
  });

  it('rejects premature and stale submissions without table or FIX, then uses only accepted decisions once', async () => {
    const input = fixture();
    let head = input.head;
    const app = await harness(input, [], { queryHead: async () => head });
    await app.emit('tool_result', boundary('git push origin feature', 'push-structured-triage'));
    await app.emit('agent_end');
    const lanes = app.sent[0]!.details?.requiredLanes as ReviewLane[];
    appendRoundLaunches(input, lanes, 'structured');
    append(input.sessionFile, ...lanes.map((_, index) => notification(`structured-review-${index}`)),
      notification('wrong-launch', `<result>CI_RESULT success\npr=42 head=${input.head} repo=owner/repo</result>`));
    expect(await app.submit()).toMatchObject({ isError: true });
    append(input.sessionFile, notification('structured-ci', `<result>CI_RESULT failure\npr=42 head=${input.head} repo=owner/repo</result>`));
    head = input.base;
    expect(await app.submit()).toMatchObject({ isError: true });
    head = input.head;
    const row = { finding: 'pipes | <script>\nand `code`', validity: 'confirmed', proposedFix: 'Rewrite everything', proportionality: 'too broad' };
    for (const invalid of [
      { finding: 'Missing fields' },
      { ...row, decision: { action: 'accept', text: 'Wrong action' } },
      { ...row, decision: { action: 'fix', text: '   ' } },
      { ...row, finding: 'Exact-head CI', decision: { action: 'fix', text: 'Invented CI status' } },
    ]) expect(await app.submit({ rows: [invalid] })).toMatchObject({ isError: true });
    expect(app.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan']);
    expect(readCompletion(input.identity).status).not.toBe('complete');

    await app.submit({ rows: [
      { ...row, decision: { action: 'fix', text: 'Narrow accepted correction' } },
      { ...row, finding: 'low impact', decision: { action: 'defer', text: 'Deferred correction' } },
      { ...row, finding: 'unproven', decision: { action: 'reject', text: 'Rejected correction' } },
    ] });
    await app.emit('agent_end');
    await app.emit('agent_settled');
    expect(readCompletion(input.identity).status).not.toBe('complete');
    expect(app.sent.slice(1)).toEqual([expect.objectContaining({ customType: 'pr-boundary-triage-report', display: true,
      content: expect.stringContaining('pipes \\| \\<script\\> and \\`code\\`') })]);
    expect(app.sent[1]?.content).toContain('| Exact-head CI | Terminal exact-head failure | CI_RESULT failure |');
    await app.turn();
    await app.turn();
    await app.emit('agent_settled');
    expect(app.markerAtFix).toEqual(['complete']);
    const fix = app.sent.at(-1)!;
    expect(fix.customType).toBe('pr-boundary-fix-follow-up');
    expect(fix.content).toContain('**Phase:** Remediation');
    expect(fix.content).toMatch(/If multiple Todos are active, select the owning Todo with `todo update id=<id> status=in_progress` before any work calls, including parallel reads\.[\s\S]*Narrow accepted correction/);
    expect(fix.content).toContain('Combine authorized additions and accepted fixes in the very next push');
    expect(fix.content).toContain('Do not push fixes first');
    expect(fix.content).toContain('Respect explicit holds and separation');
    for (const text of ['Rewrite everything', 'Deferred correction', 'Rejected correction', 'CI_RESULT failure']) {
      expect(fix.content).not.toContain(text);
    }
  });

  it('allows retry after an interrupted submission without publishing or acknowledging it', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-interrupted-triage'));
    await app.emit('agent_end');
    appendSuccessfulRound(input, app.sent[0]!.details?.requiredLanes as ReviewLane[], 'interrupted');

    await app.submit({ rows: [] }, 'aborted');
    await app.emit('agent_end');
    // Retry must work even before final settlement of the interrupted turn.
    expect(app.sent.map(message => message.customType)).toEqual(['pr-boundary-launch-plan']);
    expect(readCompletion(input.identity).status).toBe('missing');
    expect(await app.submit()).not.toMatchObject({ isError: true });
    await app.turn();
    expect(app.sent.map(message => message.customType)).toEqual([
      'pr-boundary-launch-plan', 'pr-boundary-triage-report', 'pr-boundary-fix-follow-up',
    ]);
    expect(app.markerAtFix).toEqual(['complete']);
  });

  it('delivers review and FIX through native completion', async () => {
    const input = fixture();
    const app = await harness(input, []);
    await app.emit('tool_result', boundary('git push origin feature', 'push-completion'));
    await app.emit('agent_end');
    appendSuccessfulRound(input, app.sent[0]!.details?.requiredLanes as ReviewLane[], 'completion');
    await app.submit();
    await app.turn();
    expect(app.sent.map((message) => message.customType)).toEqual([
      'pr-boundary-launch-plan',
      'pr-boundary-triage-report',
      'pr-boundary-fix-follow-up',
    ]);
    expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status).toBe('complete');
  });

  it('clears stopped work without a recovery message or marker', async () => {
    const input = fixture();
    const app = await harness(input, ['Launch review', undefined]);
    await app.emit('tool_result', boundary('git pull', 'pull-1'));
    await app.emit('agent_end');
    append(input.sessionFile, notification('stopped-review', 'Stopped'));
    await app.emit('agent_end');
    await app.emit('tool_result', boundary('git pull', 'pull-2'));

    expect(app.prompts).toHaveLength(2);
    expect(app.sent.filter((message) => /follow-up|missing/i.test(message.customType))).toHaveLength(0);
    expect(readCompletion(input.identity, { root: join(input.home, '.codeflare/review-state/v1') }).status).not.toBe('complete');
  });

  it('fails closed for child sessions, GitHub outages, and unrelated pushes', async () => {
    const child = fixture({ child: true });
    const childApp = await harness(child);
    await childApp.emit('session_start');
    expect(childApp.prompts).toHaveLength(0);

    const input = fixture();
    const { registerReviewEnforcement, PR_LOOKUP_FAILED } = await import('../../../preseed/agents/pi/extensions/review-enforcement');
    const app = await harness(input, [undefined]);
    input.pr.state = 'CLOSED';
    await app.emit('tool_result', boundary('git pull'));
    await app.emit('tool_result', boundary('git push origin unrelated'));
    expect(app.prompts).toHaveLength(0);
    expect(PR_LOOKUP_FAILED).toBeTypeOf('symbol');
    expect(registerReviewEnforcement).toBeTypeOf('function');
  });

  it('supports linked worktrees and writes outside clone-local Git metadata', async () => {
    const input = fixture();
    const worktree = tempRoot('review-worktree-');
    rmSync(worktree, { recursive: true, force: true });
    git(input.repo, 'branch', 'worktree-branch');
    git(input.repo, 'worktree', 'add', worktree, 'worktree-branch');
    input.repo = worktree;
    input.pr.headRefName = 'worktree-branch';
    input.identity.branch = 'worktree-branch';
    input.sessionFile = join(worktree, 'session.jsonl');
    writeFileSync(input.sessionFile, `${JSON.stringify({ type: 'session', version: 3, id: 'worktree', cwd: worktree })}\n`);
    const app = await harness(input, ['Mark review complete']);
    await app.emit('tool_result', boundary('git pull'));

    expect(completionPath(input.identity, join(input.home, '.codeflare/review-state/v1'))).not.toContain('/.git/');
    expect(app.prompts).toHaveLength(1);
  });
});


describe('Pi native runtime callers', () => {
  it('REQ-AGENT-025 AC1: main Pi clone eligibility rejects quoted separators but keeps real clones', async () => {
    const { shouldHandleClonePrompt } = await import('../../../preseed/agents/pi/extensions/codeflare-pi');
    expect(shouldHandleClonePrompt('echo "data; git clone https://example.test/a.git"', false, 0)).toBe(false);
    expect(shouldHandleClonePrompt("printf '%s' 'data && gh repo clone owner/a'", false, 0)).toBe(false);
    expect(shouldHandleClonePrompt('echo "data; && |" && git clone https://example.test/a.git', false, 0)).toBe(true);
  });

  it('REQ-AGENT-052 AC4: uses the native session cwd and cannot exempt a wrapper via graph-query text', async () => {
    const input = fixture();
    const outside = tempRoot('pi-analyzer-outside-');
    write(outside, 'secret.js', 'outside');
    symlinkSync(outside, join(input.repo, 'escape'));
    const { default: registerRuntime } = await import('../../../preseed/agents/pi/extensions/codeflare-pi');
    const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
    registerRuntime({ registerCommand: () => {}, on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    } } as never);
    const wrapper = 'node /home/user/.pi/agent/skills/safe-local-checks/scripts/safe-local-check.mjs';
    const ctx = { cwd: input.repo, sessionManager: { getCwd: () => input.repo } };
    for (const command of [`${wrapper} oxlint escape/secret.js`, `${wrapper} oxlint "${outside}/secret.js"`,
      `echo "data; graphify query unused"; ${wrapper} oxlint escape/secret.js`]) {
      const result = await handlers.get('tool_call')![0]!({ toolName: 'bash', toolCallId: `guard-${command}`, input: { command } }, ctx) as { block?: boolean };
      expect(result?.block).toBe(true);
    }
  });
});
