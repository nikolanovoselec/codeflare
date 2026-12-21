import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setImmediate as nextIoTurn, setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SENTINEL = '/home/user/.cache/codeflare-hooks/graphify-active-cwd';
const ACTIVE_REPO_KEY = Symbol.for('codeflare.activeRepo');
const filesystem = vi.hoisted(() => ({ sentinel: '' }));
const gitIo = vi.hoisted(() => ({ pending: new Set<Promise<void>>(), started: 0 }));
// Keep real Git results and track I/O settlement so negative assertions run
// after any incorrectly-started probe has had a chance to publish.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: (...args: unknown[]) => {
    const callback = args.pop() as (...values: unknown[]) => void;
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    gitIo.started++;
    gitIo.pending.add(pending);
    function settled() { gitIo.pending.delete(pending); finish(); }
    try {
      return Reflect.apply(actual.execFile, actual, [...args, (...values: unknown[]) => {
        try { callback(...values); } finally { settled(); }
      }]);
    } catch (error) {
      settled();
      throw error;
    }
  } };
});
// Only the platform-owned fixed sentinel path is redirected to a real temp file.
// No fake Git responses, SDK width helpers or native footer implementations.
vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  const mapped = (path: unknown) => String(path) === SENTINEL ? filesystem.sentinel : path;
  return { ...actual,
    readFileSync: (path: unknown, ...args: unknown[]) => Reflect.apply(actual.readFileSync, actual, [mapped(path), ...args]),
    writeFileSync: (path: unknown, ...args: unknown[]) => Reflect.apply(actual.writeFileSync, actual, [mapped(path), ...args]),
  };
});
import { rememberActiveRepo } from '../../../preseed/agents/pi/extensions/active-repo-memory';
import localStatuslineExtension from '../../../preseed/agents/pi/extensions/local-statusline';

type Context = {
  mode: 'tui' | 'rpc'; hasUI: boolean; cwd: string;
  model?: { id: string; provider?: string; name?: string };
  sessionManager: { getCwd(): string };
  getContextUsage(): { percent?: number | null; tokens?: number | null; contextWindow?: number } | undefined;
  ui: { setStatus(key: string, value: string | undefined): void; setFooter(): never };
};
let root: string;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  root = mkdtempSync(join(tmpdir(), 'status-producer-'));
  filesystem.sentinel = join(root, 'sentinel');
  delete (globalThis as any)[ACTIVE_REPO_KEY];
});
afterEach(() => {
  delete (globalThis as any)[ACTIVE_REPO_KEY];
  vi.useRealTimers(); rmSync(root, { recursive: true, force: true });
});
function git(repo: string, ...args: string[]) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env,
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' } }).trim();
}
function repository(name: string, committed = false) {
  const repo = join(root, name); mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'topic');
  if (committed) git(repo, '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture');
  return repo;
}
function producer({ cwd = root, sessionCwd = cwd, mode = 'tui', usage }: {
  cwd?: string; sessionCwd?: string; mode?: 'tui' | 'rpc';
  usage?: ReturnType<Context['getContextUsage']>;
} = {}) {
  const updates: Array<string | undefined> = [];
  const statuses = new Map([['review', 'Review retained']]);
  const handlers = new Map<string, Array<(event: any, ctx: Context) => unknown>>();
  let effort = 'off';
  const ctx: Context = { mode, hasUI: true, cwd,
    model: { id: 'ordinary', provider: 'fixture' }, sessionManager: { getCwd: () => sessionCwd },
    getContextUsage: () => usage,
    ui: { setStatus(key, value) {
      if (key === 'codeflare-session') updates.push(value);
      if (value === undefined) statuses.delete(key); else statuses.set(key, value);
    },
      setFooter() { throw new Error('the status producer must not replace the native footer'); } },
  };
  const events = new EventEmitter();
  localStatuslineExtension({ events, getThinkingLevel: () => effort,
    on(event: string, handler: any) { handlers.set(event, [...(handlers.get(event) ?? []), handler]); return () => {}; },
  } as any);
  async function emit(type: string, extra = {}, context = ctx) {
    for (const handler of handlers.get(type) ?? []) await handler({ type, ...extra }, context);
  }
  function workflow(name: string, state: string, session = ctx.sessionManager) {
    events.emit(`codeflare:workflow:${name}`, { session, state });
  }
  return { ctx, statuses, updates, emit, workflow, effort(value: string) { effort = value; },
    text: () => statuses.get('codeflare-session') ?? '' };
}

async function settleProbes() {
  do {
    await Promise.all(gitIo.pending);
    await nextIoTurn();
  } while (gitIo.pending.size);
}

async function waitForStatus(f: ReturnType<typeof producer>, expected: string) {
  for (let attempt = 0; f.text() !== expected && attempt < 100; attempt++) await delay(10);
  expect(f.text()).toBe(expected);
}

describe('REQ-AGENT-056: compact public status producer', () => {
  it('REQ-AGENT-056 AC2: publishes repository only without duplicate context, model or effort facts', async () => {
    const repo = repository('owned');
    const f = producer({ cwd: repo, usage: { percent: 37, tokens: 20, contextWindow: 40 } });
    await f.emit('session_start');
    await waitForStatus(f, 'owned:topic');
    f.ctx.model = { id: 'routing-id', provider: 'codeflare-gateway', name: 'Published model' };
    f.effort('xhigh');
    f.ctx.getContextUsage = () => ({ tokens: 20, contextWindow: 40 });
    await f.emit('model_select');
    expect(f.text()).toBe('owned:topic');
    expect(f.updates).toEqual(['owned:topic']);
    expect(f.ctx.model.id).toBe('routing-id');
    expect(f.statuses.get('review')).toBe('Review retained');
    await f.emit('session_shutdown', { reason: 'quit' });
  });

  it('REQ-AGENT-056 AC3: resolves session then context repository before remembered fallback, including detached and unborn heads', async () => {
    const sessionRepo = repository('session', true); const contextRepo = repository('context');
    const remembered = repository('remembered'); rememberActiveRepo(remembered);
    const f = producer({ sessionCwd: sessionRepo, cwd: contextRepo });
    await f.emit('session_start'); await waitForStatus(f, 'session:topic');
    git(sessionRepo, 'checkout', '--detach'); const short = git(sessionRepo, 'rev-parse', '--short', 'HEAD');
    await vi.advanceTimersByTimeAsync(15000);
    await waitForStatus(f, `session:${short}`);
    f.ctx.sessionManager.getCwd = () => root;
    await f.emit('resources_discover', { reason: 'reload', cwd: root });
    await waitForStatus(f, 'context:topic'); // Valid unborn repository.
    f.ctx.cwd = root;
    await f.emit('tool_execution_end', { toolCallId: 'done', toolName: 'bash', result: {}, isError: false });
    await waitForStatus(f, 'remembered:topic');
    await f.emit('session_shutdown', { reason: 'quit' });
  });

  it('REQ-AGENT-056 AC4: sentinel fallback accepts only in-root Git repos and never changes sentinel data', async () => {
    const sessionRoot = join(root, 'workspace'); mkdirSync(sessionRoot);
    const inside = repository('workspace/inside'); const sibling = repository('workspace-other');
    const nonGit = join(sessionRoot, 'not-git'); mkdirSync(nonGit);
    const f = producer({ cwd: sessionRoot });
    for (const value of [inside, sibling, root, nonGit, join(root, 'missing'), '']) {
      f.updates.length = 0;
      writeFileSync(filesystem.sentinel, `${value}\n`);
      const before = readFileSync(filesystem.sentinel);
      await f.emit('session_start', { reason: 'startup' });
      if (value === inside) await waitForStatus(f, `${basename(inside)}:topic`);
      else {
        await settleProbes();
        expect(f.updates).toEqual([]);
      }
      expect(readFileSync(filesystem.sentinel)).toEqual(before);
      await f.emit('session_shutdown', { reason: 'new' });
    }
  });

  it('REQ-AGENT-267 AC4: refreshes after tools and on the slower idle fallback', async () => {
    const repo = repository('active');
    const f = producer({ cwd: repo });
    await f.emit('session_start'); await waitForStatus(f, 'active:topic');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/external');
    const checkedAtStartup = gitIo.started;
    for (const type of ['turn_start', 'turn_end', 'model_select', 'thinking_level_select']) await f.emit(type);
    expect(gitIo.started).toBe(checkedAtStartup);
    await vi.advanceTimersByTimeAsync(14999);
    await settleProbes();
    expect(f.updates).toEqual(['active:topic']);
    expect(gitIo.started).toBe(checkedAtStartup);
    await vi.advanceTimersByTimeAsync(1);
    await waitForStatus(f, 'active:external');

    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/from-tool');
    await f.emit('tool_execution_end', { toolName: 'mcp__context-mode_ctx_execute' });
    await waitForStatus(f, 'active:from-tool');
    expect(f.updates).toEqual(['active:topic', 'active:external', 'active:from-tool']);
    await f.emit('session_shutdown', { reason: 'quit' });
  });

  it('REQ-AGENT-267 AC5: does not republish a stable label after a completed refresh', async () => {
    const f = producer({ cwd: repository('stable') });
    await f.emit('session_start');
    await waitForStatus(f, 'stable:topic');
    await f.emit('tool_execution_end');
    await settleProbes();
    expect(f.updates).toEqual(['stable:topic']);
    await f.emit('session_shutdown', { reason: 'quit' });
  });

  it('REQ-AGENT-267 AC6: replacement and shutdown prevent stale status publication', async () => {
    const repo = repository('old');
    const f = producer({ cwd: repo });
    await f.emit('session_start'); await waitForStatus(f, 'old:topic');
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/stale');
    const replacementRepo = repository('replacement');
    const oldRefresh = f.emit('tool_execution_end');
    const replacement = { ...f.ctx, cwd: replacementRepo, sessionManager: { getCwd: () => replacementRepo } };
    await f.emit('session_start', { reason: 'new' }, replacement);
    await waitForStatus(f, 'replacement:topic');
    await oldRefresh;
    await settleProbes();
    expect(f.updates).toEqual(['old:topic', undefined, 'replacement:topic']);
    const finalRefresh = f.emit('tool_execution_end', {}, replacement);
    await f.emit('session_shutdown', { reason: 'quit' }, replacement);
    await finalRefresh;
    await settleProbes();
    const checkedAtStop = gitIo.started;
    await vi.advanceTimersByTimeAsync(30000);
    await settleProbes();
    expect(gitIo.started).toBe(checkedAtStop);
    expect(f.updates).toEqual(['old:topic', undefined, 'replacement:topic', undefined]);
    expect(f.statuses.get('review')).toBe('Review retained');
  });

  it('REQ-AGENT-056 AC8: shows active and paused workflows without timers alongside Goal', async () => {
    const f = producer();
    f.statuses.set('goal', 'goal - active 16h 31m');
    // Workflow extensions can report before or after the footer starts.
    f.workflow('loop', 'paused');
    await f.emit('session_start');
    f.workflow('validator', 'paused');
    expect([...f.statuses.values()]).toEqual(['Review retained', 'goal - active 16h 31m', 'loop - paused', 'validator - paused']);
    f.workflow('loop', 'enabled');
    f.workflow('validator', 'enabled');
    await vi.advanceTimersByTimeAsync(60000);
    expect([...f.statuses.values()]).toEqual(['Review retained', 'goal - active 16h 31m', 'loop - active', 'validator - active']);
    f.workflow('loop', 'paused');
    expect([...f.statuses.values()]).toEqual(['Review retained', 'goal - active 16h 31m', 'loop - paused', 'validator - active']);
    f.workflow('validator', 'paused');
    expect([...f.statuses.values()]).toEqual(['Review retained', 'goal - active 16h 31m', 'loop - paused', 'validator - paused']);
    await f.emit('session_shutdown');
    expect([...f.statuses.values()]).toEqual(['Review retained', 'goal - active 16h 31m']);
  });

  it.each(['loop', 'validator'])('REQ-AGENT-056 AC8: %s belongs only to the current terminal session', async name => {
    const f = producer();
    await f.emit('session_start');
    f.workflow(name, 'enabled');
    expect([...f.statuses.values()]).toContain(`${name} - active`);
    f.workflow(name, 'unavailable');
    expect([...f.statuses.values()]).toEqual(['Review retained']);
    f.workflow(name, 'enabled');
    const replacement = { ...f.ctx, sessionManager: { getCwd: () => root } };
    await f.emit('session_start', {}, replacement);
    f.workflow(name, 'enabled');
    expect([...f.statuses.values()]).toEqual(['Review retained']);
    f.workflow(name, 'enabled', replacement.sessionManager);
    expect([...f.statuses.values()]).toContain(`${name} - active`);
    await f.emit('session_shutdown', { reason: 'reload' }, replacement);
    f.workflow(name, 'paused', replacement.sessionManager);
    await f.emit('session_start', { reason: 'reload' }, replacement);
    expect([...f.statuses.values()]).toContain(`${name} - paused`);
    await f.emit('session_shutdown', {}, replacement);
    f.workflow(name, 'enabled', replacement.sessionManager);
    expect([...f.statuses.values()]).toEqual(['Review retained']);
  });

  it('does not publish terminal statuses in RPC sessions', async () => {
    const f = producer({ cwd: repository('rpc'), mode: 'rpc' });
    await f.emit('session_start');
    f.workflow('loop', 'enabled');
    f.workflow('validator', 'enabled');
    expect([...f.statuses.values()]).toEqual(['Review retained']);
    await f.emit('resources_discover');
    await f.emit('tool_execution_end');
    await vi.advanceTimersByTimeAsync(15000);
    expect(f.updates).toEqual([]);
  });
});
