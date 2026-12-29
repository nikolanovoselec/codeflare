import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { resolveDeploymentRequest } from '../../preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs';

const extensions = fileURLToPath(new URL('../../preseed/agents/pi/extensions/', import.meta.url));
const bundleRoot = mkdtempSync(join(tmpdir(), 'pi-review-protocol-module-'));
let registerCodeflarePi, registerReviewEnforcement, registerReviewerToolGuard, registerOperatorReviewSelector, PR_LOOKUP_FAILED, readCompletion, writeCompletion, finalizeToolExposure;
try {
  const output = join(bundleRoot, 'review.mjs');
  await build({
    stdin: { contents: `
      export { registerReviewEnforcement, PR_LOOKUP_FAILED } from './review-enforcement.ts';
      export { registerReviewerToolGuard } from './review-tool-guard.ts';
      export { readCompletion, writeCompletion } from './review-completion-state.ts';
      export { registerOperatorReviewSelector } from './operator-review-selector.ts';
    `, resolveDir: extensions },
    bundle: true, platform: 'node', format: 'esm', outfile: output, logLevel: 'silent',
  });
  ({ registerReviewEnforcement, registerReviewerToolGuard, registerOperatorReviewSelector, PR_LOOKUP_FAILED, readCompletion, writeCompletion } = await import(pathToFileURL(output).href));
  // Separate bundles model extension loaders that do not share module instances.
  const handover = join(bundleRoot, 'handover.mjs');
  await build({ entryPoints: [join(extensions, 'codeflare-pi.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile: handover, logLevel: 'silent' });
  ({ default: registerCodeflarePi } = await import(pathToFileURL(handover).href));
  const finalizer = join(bundleRoot, 'finalizer.mjs');
  await build({ entryPoints: [join(extensions, 'zz-tool-exposure-finalizer.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile: finalizer, logLevel: 'silent' });
  ({ finalizeToolExposure } = await import(pathToFileURL(finalizer).href));
} finally {
  rmSync(bundleRoot, { recursive: true, force: true });
}

function fixture(t, checkout = 'checkout') {
  const home = mkdtempSync(join(tmpdir(), 'pi-review-protocol-'));
  const savedHome = process.env.HOME;
  const savedMode = process.env.SESSION_MODE;
  const savedRepo = globalThis[Symbol.for('codeflare.activeRepo')];
  process.env.HOME = home;
  delete process.env.SESSION_MODE;
  delete globalThis[Symbol.for('codeflare.activeRepo')];
  t.after(() => {
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    if (savedMode === undefined) delete process.env.SESSION_MODE; else process.env.SESSION_MODE = savedMode;
    if (savedRepo === undefined) delete globalThis[Symbol.for('codeflare.activeRepo')]; else globalThis[Symbol.for('codeflare.activeRepo')] = savedRepo;
    rmSync(home, { recursive: true, force: true });
  });
  const repo = join(home, checkout);
  // Most cases substitute checkout and GitHub reads; the Git-status case
  // initializes this disposable checkout and uses the production verifier.
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(join(repo, 'sdd'));
  writeFileSync(join(repo, 'sdd/README.md'), '# SDD');
  const sessionFile = join(home, 'session.jsonl');
  writeFileSync(sessionFile, JSON.stringify({ type: 'session', version: 3, id: 'root', cwd: repo }) + '\n');
  const entries = [];
  const identity = { gitHost: 'github.com', repository: 'owner/repo', pr: 42, branch: 'feature', base: 'main', head: 'a'.repeat(40) };
  const stateRoot = join(home, '.codeflare/review-state/v1');
  const f = { home, repo, sessionFile, entries, identity, stateRoot };
  f.application = (overrides = {}, applicability) => {
    const handlers = new Map();
    const messages = [];
    const prompts = [];
    const tools = new Map();
    const send = (message, options) => { messages.push({ ...message, options }); entries.push({ type: 'custom_message', ...message }); };
    let active = ['read', 'bash'];
    let submissions = 0;
    const bus = new EventEmitter();
    const pi = {
      on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
      events: {
        emit: (name, data) => bus.emit(name, data),
        on: (name, handler) => { bus.on(name, handler); return () => bus.off(name, handler); },
      },
      appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
      sendMessage: send,
      registerTool: tool => tools.set(tool.name, tool),
      getAllTools: () => ['read', 'bash', 'subagent', ...tools.keys()].map(name => ({ name, description: name })),
      getActiveTools: () => active,
      setActiveTools: names => { active = names; },
    };
    const ctx = {
      cwd: repo, hasUI: true,
      sessionManager: { getSessionFile: () => sessionFile, getHeader: () => ({}), getBranch: () => entries, getEntries: () => entries },
      ui: { select: async (title, options) => { prompts.push({ title, options }); return undefined; }, notify() {} },
    };
    const dependencies = {
      checkoutClean: async () => true,
      queryHead: async () => identity.head,
      queryBranch: async () => identity.branch,
      queryRepository: async () => ({ gitHost: identity.gitHost, repository: identity.repository }),
      queryPr: async () => ({ state: 'OPEN', baseRefName: identity.base, headRefOid: identity.head, headRefName: identity.branch, number: identity.pr }),
      headRetryDelaysMs: [0], ...overrides,
    };
    if (applicability) registerOperatorReviewSelector(pi, { applicability, local: localPi => registerReviewEnforcement(localPi, dependencies), remote() {} });
    else registerReviewEnforcement(pi, dependencies);
    finalizeToolExposure(pi, () => undefined);
    const emit = async (name, event = {}) => {
      let result;
      for (const handler of handlers.get(name) ?? []) result = await handler(event, ctx) ?? result;
      return result;
    };
    const turn = async (toolResults = [], prior = {}) => {
      const draft = await emit('turn_end', { outcome: 'completed', entries: [], toolResults, continue: false, ...prior });
      for (const entry of draft?.entries ?? prior.entries ?? []) {
        if (entry.type === 'custom_message') send(entry);
      }
    };
    const submit = async ({ expectError = false, siblings = [], prior } = {}) => {
      const tool = tools.get('submit_review_triage');
      const args = { rows: [] };
      const toolCallId = `structured-submission-${++submissions}`;
      entries.push({ type: 'message', message: { role: 'assistant', content: [{
        type: 'toolCall', id: toolCallId, name: tool.name, arguments: args,
      }] } });
      const result = await tool.execute(toolCallId, args, undefined, undefined, ctx);
      assert.equal(result.isError === true, expectError, result.content[0]?.text);
      const message = { role: 'toolResult', toolCallId, toolName: tool.name, ...result };
      entries.push({ type: 'message', message });
      await turn([message, ...siblings], prior);
    };
    return { ctx, messages, prompts, emit, turn, submit,
      activeTools: pi.getActiveTools, setActiveTools: pi.setActiveTools };
  };
  f.push = id => ({ toolName: 'bash', toolCallId: id, input: { command: 'git push origin feature' }, result: { isError: false } });
  f.reviewerCall = (plan, lane, id) => ({ type: 'toolCall', id, name: 'subagent', arguments: {
    subagent_type: lane, run_in_background: true, inherit_context: false,
    prompt: `scope=diff\nreview_base=origin/main\noutput_file=/tmp/codeflare-pr-42-${plan.details.head.slice(0, 12)}-${lane}.md`,
  } });
  f.terminal = (plan, ciResult = 'success') => {
    // Public Pi transcript wire contract: exact launches and their terminal receipts.
    for (const lane of plan.details.requiredLanes) {
      const id = `${plan.details.boundaryToolUseId}-${lane}`;
      entries.push(
        { type: 'message', message: { role: 'assistant', content: [f.reviewerCall(plan, lane, id)] } },
        { type: 'message', message: { role: 'toolResult', toolCallId: id, toolName: 'subagent', content: [{ type: 'text', text: 'accepted' }], isError: false } },
        { type: 'custom_message', customType: 'subagent-notification', content: `<task-notification><tool-use-id>${id}</tool-use-id><status>Done</status></task-notification>` },
      );
    }
    f.terminalCi(plan, ciResult);
  };
  f.terminalCi = (plan, ciResult) => {
    const ci = `${plan.details.boundaryToolUseId}-ci`;
    entries.push(
      { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: ci, name: 'subagent', arguments: {
        subagent_type: 'ci-monitor', run_in_background: true, inherit_context: false,
        prompt: JSON.stringify({ repo: identity.repository, pr: identity.pr, head: plan.details.head, cwd: repo }),
      } }] } },
      { type: 'message', message: { role: 'toolResult', toolCallId: ci, toolName: 'subagent', details: { status: 'background', subagentType: 'ci-monitor', agentId: `agent-${ci}` }, content: [{ type: 'text', text: 'accepted' }], isError: false } },
      { type: 'custom_message', customType: 'subagent-notification', content: `<task-notification><tool-use-id>${ci}</tool-use-id><status>Done</status><result>CI_RESULT ${ciResult}\npr=42 head=${plan.details.head} repo=owner/repo${ciResult === 'failure' ? ' merge_conflict' : ''}</result></task-notification>` },
    );
  };
  f.status = (id = identity) => readCompletion(id, { root: stateRoot }).status;
  return f;
}

function recoveryRemote(f) {
  const git = (...args) => execFileSync('git', args, { cwd: f.repo, encoding: 'utf8' });
  git('init', '-q');
  git('remote', 'add', 'origin', 'https://github.com/owner/repo.git');
  return git;
}

function deliveredPush(f, command = 'git push origin feature', destination = 'owner/repo') {
  return { ...f.push('blocked'), input: { command }, content: [{ type: 'text', text:
    `To https://github.com/${destination}.git\n   1234567..aaaaaaa  feature -> feature\n` }] };
}

test('REQ-AGENT-171 AC5: unrelated output cannot attest a push even when its receipt matches', async t => {
  for (const scenario of ['no-op then log', 'silent push then log', 'batch', 'contradictory no-op', 'split fields',
    'conflicting structured output', 'truncated', 'legacy receipt', 'managed wrapper', 'altered wrapper', 'copied wrapper']) {
    await t.test(scenario, async t => {
      const f = fixture(t);
      const git = recoveryRemote(f);
      const push = deliveredPush(f);
      if (scenario.endsWith('wrapper')) {
        // Run the real preflight offline, never execute the generated transport.
        git('symbolic-ref', 'HEAD', 'refs/heads/feature');
        mkdirSync(join(f.repo, 'transcript'));
        writeFileSync(join(f.repo, 'transcript/config.json'), '{"enabled":false}');
        git('add', 'transcript/config.json', 'sdd/README.md');
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
        f.identity.head = git('rev-parse', 'HEAD').trim();
        const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
        writeFileSync(join(f.home, 'git'), `#!/bin/sh
case " $* " in *' ls-remote '*) exit 0 ;; *' push '*) exit 1 ;; esac
exec '${realGit}' "$@"\n`, { mode: 0o755 });
        const hooks = {};
        registerCodeflarePi({ on(name, fn) { hooks[name] = fn; }, registerCommand() {}, getAllTools: () => [], getActiveTools: () => [] });
        push.input.command = 'cd ./checkout && git push origin HEAD:refs/heads/feature';
        const path = process.env.PATH;
        try {
          process.env.PATH = `${f.home}:${path}`;
          const gate = await hooks.tool_call(push, { sessionManager: { getCwd: () => f.home } });
          assert.notEqual(gate?.block, true, gate?.reason);
        } finally { process.env.PATH = path; }
        push.content[0].text = `To https://github.com/owner/repo.git\n*\t${f.identity.head}:refs/heads/feature\t[new branch]\nDone\n`;
        push.structuredContent = { output: push.content[0].text, exit_code: 0, truncated: false };
        if (scenario === 'altered wrapper') push.input.command += '\ncat previous-push.log';
        if (scenario === 'copied wrapper') push.input = { command: push.input.command };
      } else {
        if (scenario.endsWith('then log')) push.input.command += ' && cat previous-push.log';
        if (scenario === 'batch') {
          push.toolName = 'ctx_batch_execute';
          push.input = { commands: ['git push origin feature', 'cat previous-push.log'] };
        }
        if (scenario === 'truncated') push.details = { truncation: { truncated: true } };
        if (scenario === 'conflicting structured output') push.structuredContent = { output: 'Everything up-to-date', exit_code: 0 };
        if (scenario === 'split fields') {
          push.result.stdout = push.content[0].text;
          push.content[0].text = 'Everything up-to-date';
        }
        if (scenario === 'no-op then log' || scenario === 'contradictory no-op') push.content[0].text = `Everything up-to-date\n${push.content[0].text}`;
      }
      let offline = true;
      const app = f.application({ queryPr: async () => offline ? PR_LOOKUP_FAILED : {
        state: 'OPEN', baseRefName: 'main', headRefOid: f.identity.head, headRefName: 'feature', number: 42,
        url: 'https://github.com/owner/repo/pull/42', headRepository: { nameWithOwner: 'owner/repo' },
      } });
      if (scenario === 'legacy receipt') {
        f.entries.push({ type: 'custom', customType: 'pr-boundary-launch-blocked', data: {
          repo: f.repo, head: f.identity.head, branch: 'feature', boundaryToolUseId: 'blocked', reason: 'verification',
          event: 'push', command: push.input.command, updatedRepository: 'owner/repo',
        } });
      } else await app.emit('tool_result', push);
      offline = false;
      let options;
      app.ctx.ui.select = async (_title, choices, opts) => { options = choices; opts.onCodeflareReviewTimeout(); };
      await app.emit('session_start');
      assert.deepEqual(options, ['Launch review']);
      assert.deepEqual(app.messages.map(m => m.customType), ['pr-boundary-launch-plan']);
      assert.equal(app.messages[0].details.ciEvent, scenario === 'managed wrapper' ? 'push' : undefined);
      assert.equal(f.status(), 'missing');
    });
  }
});

test('REQ-AGENT-171 AC5: timeout requires one attributable branch update and a live push target', async t => {
  const head = 'a'.repeat(40);
  const url = 'https://github.com/owner/repo.git';
  const normal = '   1234567..aaaaaaa  feature -> feature';
  const porcelain = ` \t${head}:refs/heads/feature\t1234567..aaaaaaa`;
  for (const [scenario, status, eligible = false] of [
    ['ordinary update', normal, true], ['ordinary new branch', ' * [new branch]      feature -> feature', true],
    ['wrong ref', '   1234567..aaaaaaa  feature -> other'], ['missing status', ''],
    ['ambiguous', `${normal}\n   1234567..aaaaaaa  other -> other`], ['no update', ' = [up to date]      feature -> feature'],
    ['different head', '   1234567..bbbbbbb  feature -> feature'], ['two pushes', normal],
    ['nonzero exit', normal], ['managed failed exit', porcelain],
    ['managed update', porcelain, true], ['managed new branch', `*\t${head}:refs/heads/feature\t[new branch]`, true],
    ['managed wrong ref', porcelain.replace('heads/feature', 'heads/other')],
    ['managed no update', `=\t${head}:refs/heads/feature\t[up to date]`],
    ['managed rejected', `!\t${head}:refs/heads/feature\t[rejected] (stale info)`],
    ['managed wrong head', porcelain.replace(head, 'b'.repeat(40))],
    ['managed changed push URL', porcelain], ['managed two push URLs', porcelain], ['managed missing remote', porcelain],
    ['managed two remotes', porcelain],
  ]) {
    await t.test(scenario, async t => {
      const f = fixture(t);
      const git = recoveryRemote(f);
      const managed = scenario.startsWith('managed');
      // Exercise standalone porcelain here; the separate preflight case owns the full managed wrapper.
      const command = managed ? `git push --porcelain --no-follow-tags --recurse-submodules=no --force-with-lease=refs/heads/feature: -- '${url}' '${head}:refs/heads/feature'`
        : scenario === 'two pushes' ? 'git push origin feature && git push origin feature' : 'git push origin feature';
      const push = deliveredPush(f, command);
      if (scenario === 'nonzero exit') push.exitCode = 1;
      if (scenario === 'managed failed exit') push.result.exitCode = 1;
      push.content[0].text = `To ${url}\n${status}\n${managed ? 'Done\n' : ''}`;
      let offline = true;
      const app = f.application({ queryPr: async () => offline ? PR_LOOKUP_FAILED : {
        state: 'OPEN', baseRefName: 'main', headRefOid: head, headRefName: 'feature', number: 42,
        url: 'https://github.com/owner/repo/pull/42', headRepository: { nameWithOwner: 'owner/repo' },
      } });
      await app.emit('tool_result', push);
      offline = false;
      const wrong = 'https://github.com/other/repo.git';
      if (scenario === 'managed changed push URL') git('remote', 'set-url', '--push', 'origin', wrong);
      if (scenario === 'managed missing remote') git('remote', 'remove', 'origin');
      if (scenario === 'managed two remotes') git('remote', 'add', 'mirror', url);
      if (scenario === 'managed two push URLs') {
        git('remote', 'set-url', '--push', 'origin', url);
        git('remote', 'set-url', '--push', '--add', 'origin', wrong);
      }
      let options;
      app.ctx.ui.select = async (_title, choices, opts) => { options = choices; opts.onCodeflareReviewTimeout(); };
      await app.emit('session_start');
      assert.deepEqual(options, ['Launch review']);
      assert.deepEqual(app.messages.map(m => m.customType), ['pr-boundary-launch-plan']);
      assert.equal(app.messages[0].details.ciEvent, eligible ? 'push' : undefined);
      assert.equal(f.status(), 'missing');
    });
  }
});

test('REQ-AGENT-171 AC5: automatic recovery binds the original push destination and converged PR', async t => {
  for (const scenario of ['other URL', 'remote changed', 'wrong original remote', 'missing receipt', 'multiple remotes',
    'pinned', 'converged', 'stale refresh', 'still stale', 'retargeted', 'replaced', 'absent', 'wrong branch']) {
    await t.test(scenario, async t => {
      const f = fixture(t);
      const git = recoveryRemote(f);
      const pr = { state: 'OPEN', baseRefName: 'main', headRefOid: f.identity.head, headRefName: 'feature', number: 42,
        url: 'https://github.com/owner/repo/pull/42', headRepository: { nameWithOwner: 'owner/repo' } };
      const lag = ['converged', 'still stale', 'retargeted', 'replaced', 'wrong branch'].includes(scenario);
      let live = lag ? { ...pr, headRefOid: 'b'.repeat(40) } : scenario === 'absent' ? undefined : PR_LOOKUP_FAILED;
      let first = true;
      if (scenario === 'stale refresh') live = { ...pr, headRefOid: 'b'.repeat(40) };
      const app = f.application({ queryPr: async () => {
        if (first && scenario === 'stale refresh') { first = false; return pr; }
        return live;
      }, headRetryDelaysMs: [0, 1], sleep: async () => {} });
      const wrong = 'https://github.com/other/repo.git';
      if (scenario === 'wrong original remote') git('remote', 'set-url', '--push', 'origin', wrong);
      const push = scenario === 'other URL' ? deliveredPush(f, `git push ${wrong} HEAD:feature`, 'other/repo')
        : scenario === 'wrong original remote' ? deliveredPush(f, 'git push origin feature', 'other/repo')
        : scenario === 'missing receipt' ? f.push('blocked')
        : scenario === 'wrong branch' ? deliveredPush(f, 'git push origin HEAD:unrelated')
        : scenario === 'pinned' ? deliveredPush(f, `git push --porcelain --no-follow-tags --recurse-submodules=no --force-with-lease=refs/heads/feature: -- 'https://github.com/owner/repo.git' '${f.identity.head}:refs/heads/feature'`)
        : deliveredPush(f);
      if (scenario === 'pinned') push.content[0].text = `To https://github.com/owner/repo.git\n \t${f.identity.head}:refs/heads/feature\t1234567..aaaaaaa\nDone\n`;
      if (scenario === 'multiple remotes') push.content[0].text += `To ${wrong}\n`;
      await app.emit('tool_result', push);
      assert.deepEqual(app.messages, []);
      if (scenario === 'wrong original remote') git('remote', 'set-url', '--push', 'origin', 'https://github.com/owner/repo.git');
      if (scenario !== 'still stale') live = { ...pr };
      if (scenario === 'replaced') Object.assign(live, { number: 43, url: 'https://github.com/owner/repo/pull/43' });
      if (scenario === 'retargeted') live.baseRefName = 'develop';
      app.ctx.ui.select = async (_title, _options, opts) => {
        if (scenario === 'remote changed') git('remote', 'set-url', '--push', 'origin', wrong);
        opts.onCodeflareReviewTimeout();
      };
      await app.emit('session_start');
      const eligible = ['converged', 'stale refresh', 'pinned'].includes(scenario);
      assert.deepEqual(app.messages.map(m => m.customType), scenario === 'still stale' ? [] : ['pr-boundary-launch-plan']);
      assert.equal(app.messages[0]?.details.ciEvent, eligible ? 'push' : undefined);
      assert.equal(f.status(), 'missing');
    });
  }
});

test('REQ-AGENT-171 AC5: expiry defaults to review and only verified delivery inherits CI', async t => {
  for (const scenario of ['timeout', 'cancel', 'ordinary', 'dirty', 'moved', 'completed', 'interrupted', 'CI recovery', 'shutdown', 'different repository', 'branch changed', 'conflicting round', 'unverified host']) {
    await t.test(scenario, async t => {
      const f = fixture(t);
      let offline = true;
      const pr = { state: 'OPEN', baseRefName: 'main', headRefOid: f.identity.head, headRefName: 'feature', number: 42,
        url: 'https://github.com/owner/repo/pull/42', headRepository: { nameWithOwner: 'owner/repo' } };
      const deps = { queryPr: async () => offline ? PR_LOOKUP_FAILED : pr, sleep: async () => {},
        checkoutClean: async () => scenario !== 'dirty' };
      const app = f.application(deps);
      recoveryRemote(f);
      if (scenario !== 'ordinary') await app.emit('tool_result', deliveredPush(f));
      offline = false;
      if (scenario === 'interrupted') f.entries.push({ type: 'custom_message', customType: 'pr-boundary-launch-plan',
        details: { repo: f.repo, head: f.identity.head, prNumber: 42 } });
      if (scenario === 'CI recovery') Object.assign(f.entries.at(-1).data, { pr: 42, repository: 'owner/repo', reason: 'ci-monitor' });
      const expire = async (_title, _options, opts) => {
        if (scenario === 'moved') pr.headRefOid = 'b'.repeat(40);
        if (scenario === 'unverified host') pr.url = 'https://other.invalid/owner/repo/pull/42';
        if (scenario === 'branch changed') app.ctx.sessionManager.getBranch = () => [];
        if (scenario === 'conflicting round') {
          pr.headRefOid = f.identity.head = 'b'.repeat(40);
          await app.emit('tool_result', f.push('other-head'));
          pr.headRefOid = f.identity.head = 'a'.repeat(40);
        }
        if (scenario === 'different repository') pr.headRepository = { nameWithOwner: 'fork/repo' };
        if (scenario === 'completed') writeCompletion(f.identity);
        if (scenario === 'shutdown') await app.emit('session_shutdown');
        if (scenario !== 'cancel') opts?.onCodeflareReviewTimeout?.();
      };
      app.ctx.ui.select = expire;
      await app.emit('session_start');
      if (['timeout', 'ordinary', 'CI recovery', 'interrupted'].includes(scenario)) {
        assert.deepEqual(app.messages.map(m => m.customType), ['pr-boundary-launch-plan']);
        const [plan] = app.messages;
        assert.deepEqual(plan.options, { deliverAs: 'followUp', triggerTurn: true });
        assert.equal(plan.details.head, f.identity.head);
        assert.equal(plan.details.ciEvent, ['timeout', 'interrupted'].includes(scenario) ? 'push' : undefined);
        await app.emit('tool_result', { toolName: 'bash', toolCallId: 'current', input: { command: 'git switch feature' } });
        assert.equal(app.messages.length, 1);
      } else if (scenario === 'conflicting round') {
        assert.deepEqual(app.messages.map(m => m.customType), ['pr-boundary-launch-plan']);
        assert.equal(app.messages[0].details.head, 'b'.repeat(40));
      } else assert.deepEqual(app.messages, []);
      assert.equal(f.status(), scenario === 'completed' ? 'complete' : 'missing');
    });
  }
});

test('REQ-AGENT-171 AC5: promotion timeout includes CI only for a matching reviewed merge into the checked-out head', async t => {
  for (const scenario of ['reviewed merge', 'unreviewed', 'wrong base', 'wrong receipt', 'failed merge', 'cancel']) {
    await t.test(scenario, async t => {
      const f = fixture(t);
      f.identity.branch = 'develop';
      const source = { ...f.identity, pr: 41, branch: 'feature', base: 'develop', head: 'b'.repeat(40) };
      if (scenario !== 'unreviewed') writeCompletion(source);
      const target = { state: 'OPEN', baseRefName: 'main', headRefOid: f.identity.head, headRefName: 'develop', number: 42,
        url: 'https://github.com/owner/repo/pull/42', headRepository: { nameWithOwner: 'owner/repo' } };
      const app = f.application({ queryPr: async (_repo, ref) => ref === 'develop' ? target : {
        ...target, number: 41, state: 'MERGED', headRefName: 'feature', headRefOid: source.head,
        url: 'https://github.com/owner/repo/pull/41', baseRefName: scenario === 'wrong base' ? 'main' : 'develop',
        mergeCommit: { oid: f.identity.head },
      } }, async () => 'local');
      await app.emit('session_start');
      const command = `cd ${f.repo} && gh api --method PUT repos/owner/repo/pulls/41/merge -f sha=${source.head} -f merge_method=squash`;
      await app.emit('tool_result', { toolName: 'bash', toolCallId: 'merge', input: { command },
        isError: scenario === 'failed merge', content: [{ type: 'text', text: JSON.stringify({ merged: true,
          sha: scenario === 'wrong receipt' ? source.head : f.identity.head }) }] });
      assert.deepEqual(app.messages, []);
      app.ctx.ui.select = async (_title, _options, opts) => {
        if (scenario !== 'cancel') opts?.onCodeflareReviewTimeout?.();
      };
      await app.emit('tool_result', { toolName: 'bash', toolCallId: 'switch', input: { command: 'git switch develop' } });
      assert.deepEqual(app.messages.map(m => m.customType), scenario === 'cancel' ? [] : ['pr-boundary-launch-plan']);
      assert.equal(app.messages[0]?.details.ciEvent, scenario === 'reviewed merge' ? 'push' : undefined);
      assert.equal(f.status(), 'missing');
    });
  }
});

test('REQ-AGENT-177: reserve report assignments without blocking read-only references', async t => {
  const f = fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: f.repo, encoding: 'utf8', timeout: 5_000 }).trim();
  git('init', '-q', '-b', f.identity.branch);
  const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
  git('add', 'sdd/README.md');
  commit();
  const base = git('rev-parse', 'HEAD');
  writeCompletion({ ...f.identity, head: base });
  writeFileSync(join(f.repo, 'fixture.js'), 'export const value = 1;\n');
  git('add', 'fixture.js');
  commit();
  f.identity.head = git('rev-parse', 'HEAD');
  const app = f.application({ loadReviewerService: async () => undefined });
  await app.emit('tool_result', f.push('report-ownership'));
  const plan = app.messages.find(message => message.customType === 'pr-boundary-launch-plan');
  assert.deepEqual(plan.details.requiredLanes, ['code-reviewer']);
  const report = `/tmp/codeflare-pr-42-${f.identity.head.slice(0, 12)}-code-reviewer.md`;
  const args = { run_in_background: true, inherit_context: false };
  const ownerPrompt = `scope=diff\nreview_range=${base}..${f.identity.head}\noutput_file=${report}`;
  const warnings = [];
  app.ctx.ui.notify = (...args) => warnings.push(args);
  const check = async (toolCallId, subagent_type, prompt) => {
    const result = await app.emit('tool_call', {
      toolName: 'subagent', toolCallId, input: { ...args, subagent_type, prompt },
    });
    assert.deepEqual(warnings.splice(0), result?.block ? [[result.reason, 'warning']] : []);
    return result;
  };
  const admission = {
    readOnlyBlocked: (await check('read-only', 'doc-updater', `Read ${report}; do not write it.`))?.block === true,
    neighborBlocked: (await check('neighbor', 'doc-updater', `${ownerPrompt}.copy`))?.block === true,
    wrongLaneBlocked: (await check('wrong-lane', 'doc-updater', ownerPrompt))?.block === true,
    caseVariantBlocked: (await check('case-variant', 'CoDe-ReViEwEr', ownerPrompt))?.block === true,
    conflictBlocked: (await check('conflicting', 'code-reviewer', `${ownerPrompt}\noutput_file=/tmp/other-report.md`))?.block === true,
  };
  assert.deepEqual(admission, { readOnlyBlocked: false, neighborBlocked: false, wrongLaneBlocked: true,
    caseVariantBlocked: true, conflictBlocked: true });
  const input = { ...args, subagent_type: 'code-reviewer', prompt: ownerPrompt };
  assert.equal((await app.emit('tool_call', { toolName: 'subagent', toolCallId: 'owner', input }))?.block, undefined);
  assert.equal(reviewerCwd(input, f.home), f.repo);
});

function reviewerCwd(input, cwd) {
  const hooks = {};
  registerReviewerToolGuard({ on: (name, handler) => { hooks[name] = handler; } });
  const systemPrompt = readFileSync(join(extensions, '../agents', `${input.subagent_type}.md`), 'utf8');
  hooks.session_start();
  hooks.before_agent_start({ systemPrompt, prompt: input.prompt });
  const bash = { command: 'pwd -P' };
  hooks.tool_call({ toolName: 'bash', input: bash });
  return execFileSync('bash', ['-c', bash.command], { cwd, encoding: 'utf8' }).trimEnd();
}

test('REQ-AGENT-085: every admitted PR reviewer starts in the verified checkout, not the parent workspace', async t => {
  const f = fixture(t, "team's checkout");
  const app = f.application({ loadReviewerService: async () => undefined });
  app.ctx.cwd = f.home;
  await app.emit('session_start');
  const push = f.push('from-parent');
  push.input.command = `cd "team's checkout" && ${push.input.command}`;
  await app.emit('tool_result', push);
  await app.emit('agent_end');
  const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
  assert.equal(plan.details.repo, f.repo);
  const roots = {};
  for (const lane of plan.details.requiredLanes) {
    const input = f.reviewerCall(plan, lane, lane).arguments;
    assert.equal((await app.emit('tool_call', { toolName: 'subagent', toolCallId: lane, input }))?.block, undefined);
    roots[lane] = reviewerCwd(input, app.ctx.cwd);
  }
  assert.deepEqual(roots, { 'code-reviewer': f.repo, 'spec-reviewer': f.repo, 'doc-updater': f.repo });
});

test('REQ-AGENT-085: caller-supplied paths cannot redirect a reserved reviewer or bind an unrelated audit', async t => {
  const f = fixture(t);
  const app = f.application({ loadReviewerService: async () => undefined });
  await app.emit('session_start');
  await app.emit('tool_result', f.push('verified-root'));
  await app.emit('agent_end');
  const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
  const input = f.reviewerCall(plan, 'code-reviewer', 'review').arguments;
  const launch = (toolCallId, prompt) => app.emit('tool_call', { toolName: 'subagent', toolCallId, input: { ...input, prompt } });
  const redirects = [`Project root: ${f.home}`, `Repository root: ${f.home}`, `repo=${f.home} scope=diff`,
    `Project root: ${f.repo}\nrepo=${f.home}`];
  for (const [index, redirect] of redirects.entries()) {
    assert.equal((await launch(`redirect-${index}`, `${input.prompt}\n${redirect}`))?.block, true);
  }
  const audit = { ...input, prompt: `Project root: ${f.home}\nInspect this directory only.` };
  assert.equal((await app.emit('tool_call', { toolName: 'subagent', toolCallId: 'audit', input: audit }))?.block, undefined);
  assert.equal(reviewerCwd(audit, f.repo), f.home);
  input.prompt += `\nProject root: ${f.repo}`;
  assert.equal((await app.emit('tool_call', { toolName: 'subagent', toolCallId: 'owner', input }))?.block, undefined);
  assert.equal(reviewerCwd(input, f.home), f.repo);
});

const cleanResult = 'REVIEW_RESULT clean\nNo findings in the assigned diff.';

test('REQ-AGENT-053: a completed reviewer without a verdict can be replaced without repeating siblings or CI', async t => {
  for (const carrier of ['record', 'notification', 'retrieval', 'watchdog', 'repeated stalls', 'user stop']) await t.test(carrier, async t => {
    const f = fixture(t);
    const app = f.application({ loadReviewerService: async () => undefined });
    await app.emit('session_start');
    await app.emit('tool_result', f.push('review-verdict'));
    await app.emit('agent_end');
    const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
    f.terminal(plan);
    const target = 'spec-reviewer';
    const original = lane => f.entries.flatMap(e => e.message?.content ?? [])
      .find(part => part.id === `${plan.details.boundaryToolUseId}-${lane}`);
    const launch = async (lane, id, blocked = false) => {
      const call = original(lane);
      const event = { toolName: 'subagent', toolCallId: id, input: { ...call.arguments } };
      assert.equal((await app.emit('tool_call', event))?.block === true, blocked);
      if (blocked) return;
      const details = { agentId: `agent-${id}`, subagentType: lane, status: 'background' };
      await app.emit('tool_result', { ...event, details, isError: false });
      assert.match(event.input.prompt, /REVIEW_RESULT clean/); // Native reviewer wire contract.
      assert.match(event.input.prompt, /REVIEW_RESULT findings/);
      if (id === 'replacement') assert.equal(reviewerCwd(event.input, f.home), f.repo);
      if (id === call.id) {
        f.entries.find(e => e.message?.toolCallId === id).message.details = details;
        f.entries.splice(f.entries.findIndex(e => e.content?.includes(`<tool-use-id>${id}</tool-use-id>`)), 1);
      } else f.entries.push(
        { type: 'message', message: { role: 'assistant', content: [{ ...call, id }] } },
        { type: 'message', message: { role: 'toolResult', toolName: 'subagent', toolCallId: id, details } },
      );
    };
    const finish = (lane, id, result) => {
      const agent = `agent-${id}`;
      const timestamp = new Date().toISOString();
      if (carrier === 'watchdog' || carrier === 'repeated stalls' || carrier === 'user stop') {
        const stalled = lane === target && id !== 'replacement';
        f.entries.push({ type: 'custom', customType: 'subagents:record', data: {
          id: agent, type: lane, completedAt: Date.now(),
          ...(stalled ? { status: 'error', error: 'Watchdog timeout: first tool' } : { status: 'completed', result }),
        } });
      }
      if (carrier === 'record') f.entries.push(
        { type: 'custom_message', customType: 'subagent-notification', timestamp,
          content: `<task-notification><tool-use-id>${id}</tool-use-id><status>Done</status><result>...(truncated, use get_subagent_result for full output)</result></task-notification>` },
        { type: 'custom', customType: 'subagents:record',
          data: { id: agent, type: lane, status: 'completed', completedAt: Date.now(), result } },
      );
      if (carrier === 'notification') f.entries.push({ type: 'custom_message', customType: 'subagent-notification', timestamp,
        content: `<task-notification><task-id>${agent}</task-id><tool-use-id>${id}</tool-use-id><status>Done</status><result>${result}</result></task-notification>` });
      if (carrier === 'retrieval') f.entries.push(
        { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: `result-${id}`, name: 'get_subagent_result', arguments: { agent_id: agent } }] } },
        { type: 'message', timestamp, message: { role: 'toolResult', toolName: 'get_subagent_result', toolCallId: `result-${id}`,
          content: [{ type: 'text', text: `Agent: ${agent}\nType: ${lane} | Status: completed | Tool uses: 3\nDescription: review\n\n${result}` }] } },
      );
    };
    for (const lane of plan.details.requiredLanes) {
      const id = original(lane).id;
      await launch(lane, id);
      const incomplete = carrier === 'notification' ? 'REVIEW_RESULT clean'
        : carrier === 'retrieval' ? 'Review incomplete.\n\n--- Agent Conversation ---\nREVIEW_RESULT clean\nNot the result.'
          : 'Review evidence gathered; report not yet written.';
      finish(lane, id, lane === target ? incomplete : cleanResult);
    }
    await app.submit({ expectError: true });
    await app.emit('agent_end');
    await app.emit('agent_settled');
    assert.equal(f.status(), 'missing');
    const notices = app.messages.filter(m => m.customType === 'pr-boundary-triage-correction');
    assert.equal(notices.length, 1);
    assert.ok(notices[0].content.includes(target) && notices[0].content.includes(plan.details.head));
    assert.equal(notices[0].options.triggerTurn, true);
    await launch('code-reviewer', 'duplicate', true);
    if (carrier === 'user stop') {
      await launch(target, 'retry');
      f.entries.push({ type: 'custom', customType: 'subagents:record', data: {
        id: 'agent-retry', type: target, status: 'stopped', completedAt: Date.now(),
      } });
      await app.emit('agent_settled');
      await launch(target, 'after-stop', true);
      return;
    }
    if (carrier === 'repeated stalls') {
      for (const id of ['second-stall', 'third-stall']) {
        if (id === 'third-stall') {
          const event = { toolName: 'subagent', toolCallId: 'rejected', input: { ...original(target).arguments } };
          assert.equal((await app.emit('tool_call', event))?.block, undefined);
          await app.emit('tool_result', { ...event, content: [{ type: 'text', text: 'Cannot spawn: disabled' }] });
          await app.emit('tool_execution_end', event);
        }
        await launch(target, id);
        finish(target, id);
        await app.emit('agent_end');
      }
      await launch(target, 'fourth-attempt', true);
      await app.submit({ expectError: true });
      return;
    }
    if (carrier === 'record') {
      await launch(target, 'failed-replacement');
      f.entries.push({ type: 'custom_message', customType: 'subagent-notification',
        content: '<task-notification><tool-use-id>failed-replacement</tool-use-id><status>Failed</status></task-notification>' });
      await launch(target, 'before-settlement', true);
      f.entries.push({ type: 'custom', customType: 'subagents:record', data: {
        id: 'agent-failed-replacement', type: target, status: 'error', completedAt: Date.now(),
      } });
      await app.emit('agent_end');
      await app.emit('agent_settled');
      await launch('code-reviewer', 'repeat-credited', true);
      await app.submit({ expectError: true });
    }
    await launch(target, 'replacement');
    const resume = id => app.emit('tool_call', { toolName: 'subagent', toolCallId: `resume-${id}`,
      input: { subagent_type: 'general-purpose', resume: id, prompt: 'continue' } });
    assert.equal((await resume(`agent-${original(target).id}`))?.block, true);
    assert.equal((await resume('unrelated'))?.block, undefined);
    await launch(target, 'overlap', true);
    finish(target, original(target).id, cleanResult);
    await app.submit({ expectError: true });
    finish(target, 'replacement', 'REVIEW_RESULT findings\nOne issue with the selected period.');
    await app.submit();
    await app.turn();
    assert.equal(f.status(), 'complete');
  });
});

test('REQ-AGENT-053: reviewers launched in one message recover independently across the original deadlines', async t => {
  for (const order of ['forward', 'reverse']) await t.test(order, async t => {
    const f = fixture(t);
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
    const app = f.application({ loadReviewerService: async () => undefined });
    await app.emit('session_start');
    await app.emit('tool_result', f.push('shared-launch'));
    await app.emit('agent_end');
    const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
    const [first, second, healthy] = plan.details.requiredLanes;
    const launch = async calls => {
      f.entries.push({ type: 'message', message: { role: 'assistant', content: calls } });
      for (const call of calls) {
        const event = { toolName: 'subagent', toolCallId: call.id, input: { ...call.arguments } };
        assert.equal((await app.emit('tool_call', event))?.block, undefined);
        const details = { agentId: `agent-${call.id}`, subagentType: call.arguments.subagent_type, status: 'background' };
        await app.emit('tool_result', { ...event, details, isError: false });
        f.entries.push({ type: 'message', message: { role: 'toolResult', toolName: 'subagent', toolCallId: call.id, details } });
      }
    };
    const finish = (id, result) => f.entries.push({ type: 'custom_message', customType: 'subagent-notification',
      timestamp: new Date().toISOString(),
      content: `<task-notification><tool-use-id>${id}</tool-use-id><status>Done</status><result>${result}</result></task-notification>` });
    await launch([first, second, healthy].map(lane => f.reviewerCall(plan, lane, lane)));
    f.terminalCi(plan, 'success');
    finish(first, 'Report pending.');
    finish(second, 'No verdict yet.');
    finish(healthy, cleanResult);
    await app.emit('agent_end');
    const notices = () => app.messages.filter(m => m.customType === 'pr-boundary-triage-correction');
    for (const lane of [first, second]) {
      assert.equal(notices().filter(m => m.content.includes(lane) && m.options.triggerTurn).length, 1, lane);
    }
    t.mock.timers.tick(15 * 60_000 + 1);
    await app.emit('agent_settled');
    assert.equal(notices().length, 2, 'no duplicate notices or spurious timeouts');
    for (const lane of order === 'forward' ? [first, second] : [second, first]) {
      await app.submit({ expectError: true });
      await launch([f.reviewerCall(plan, lane, `retry-${lane}`)]);
      finish(`retry-${lane}`, cleanResult);
    }
    await app.submit();
    await app.turn();
    assert.equal(f.status(), 'complete', 'the original successful sibling and CI still count');
  });
});

test('REQ-AGENT-053: a queued reviewer times out before a blocked sibling finishes', async t => {
  for (const scenario of ['still queued at expiry', 'moves from queued to running', 'mixed timeout and early failure']) await t.test(scenario, async t => {
    const startsRunning = scenario === 'moves from queued to running';
    const mixedFailure = scenario === 'mixed timeout and early failure';
    const f = fixture(t);
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
    const records = new Map();
    const aborted = [];
    const root = { getRecord: id => records.get(id), abort: id => {
      aborted.push(id);
      records.get(id).status = 'stopped'; // Cancellation is not yet settlement.
      return true;
    } };
    let published = root;
    const app = f.application({ loadReviewerService: async () => published }, async event =>
      event.toolName === 'bash' ? 'local' : 'none');
    await app.emit('session_start');
    published = { getRecord: () => undefined, abort: () => assert.fail('child manager must not cancel root reviewers') };
    await app.emit('tool_result', f.push('review-timeout'));
    await app.emit('agent_end');
    const plan = app.messages.find(message => message.customType === 'pr-boundary-launch-plan');
    f.terminal(plan);
    const [lane, ...healthyLanes] = plan.details.requiredLanes;
    const launch = async (target, callId, agentId, { initial = false, blocked = false, prompt, deferPublication = false } = {}) => {
      const original = `${plan.details.boundaryToolUseId}-${target}`;
      const call = f.entries.flatMap(entry => entry.message?.content ?? []).find(part => part.id === original);
      const input = { ...call.arguments, prompt: prompt ?? call.arguments.prompt };
      const event = { toolName: 'subagent', toolCallId: callId, input };
      assert.equal((await app.emit('tool_call', event))?.block === true, blocked);
      if (blocked) return;
      if (deferPublication) t.mock.timers.tick(1_000); // Admission precedes native enqueue.
      records.set(agentId, { status: 'queued', type: target, startedAt: Date.now() });
      if (deferPublication) t.mock.timers.tick(1_000); // Enqueue precedes the public receipt.
      const details = { agentId, subagentType: target, status: 'background' };
      await app.emit('tool_result', { ...event, details, isError: false });
      if (deferPublication) return { toolName: 'subagent', role: 'toolResult', toolCallId: callId, details };
      if (initial) f.entries.find(entry => entry.message?.toolCallId === original).message.details = details;
      else f.entries.push(
        { type: 'message', message: { role: 'assistant', content: [{ ...call, id: callId }] } },
        { type: 'message', message: { role: 'toolResult', toolName: 'subagent', toolCallId: callId, details } },
      );
    };
    const finish = (target, agentId, status, completedAt = Date.now()) => {
      Object.assign(records.get(agentId), { status, completedAt });
      f.entries.push({ type: 'custom', customType: 'subagents:record', data: { id: agentId, type: target, status, completedAt, result: cleanResult } });
    };
    const callId = `${plan.details.boundaryToolUseId}-${lane}`;
    const notification = f.entries.findIndex(entry => entry.customType === 'subagent-notification' && entry.content.includes(`<tool-use-id>${callId}</tool-use-id>`));
    f.entries.splice(notification, 1);
    let siblingFinished = false;
    const pendingSibling = Promise.withResolvers();
    const resultIndex = f.entries.findIndex(entry => entry.message?.toolCallId === callId);
    f.entries.splice(resultIndex, 1);
    // Pi emits each receipt while the batch is still pending. The tool result
    // is absent from the branch from before the receipt until the sibling returns.
    await app.emit('tool_execution_start', { toolName: 'bash', toolCallId: 'sibling', args: { command: 'pwd' } });
    const batch = pendingSibling.promise.then(async message => {
      await app.emit('tool_result', { toolName: 'bash', toolCallId: 'sibling', input: { command: 'pwd' }, isError: false });
      siblingFinished = true;
      f.entries.splice(resultIndex, 0, { type: 'message', message });
      await app.turn([message]);
    });
    t.mock.timers.tick(1_000); // The plan predates the individual launch receipt.
    const unpublished = await launch(lane, callId, 'stalled', { deferPublication: true });
    await launch(lane, 'overlap', 'overlap', { blocked: true });
    const assignments = target => f.entries.flatMap(entry => entry.message?.content ?? [])
      .find(part => part.id === `${plan.details.boundaryToolUseId}-${target}`).arguments.prompt;
    await launch(healthyLanes[0], 'wrong-report', 'wrong-report', { blocked: true, prompt: assignments(lane) });
    const secondOutput = assignments(lane).split('\n').at(-1);
    await launch(healthyLanes[0], 'conflicting-report', 'conflicting-report', {
      blocked: true, prompt: `${assignments(healthyLanes[0])}\n${secondOutput}`,
    });
    const failed = mixedFailure ? healthyLanes[0] : undefined;
    for (const sibling of healthyLanes) {
      const siblingCallId = `${plan.details.boundaryToolUseId}-${sibling}`;
      await launch(sibling, siblingCallId, sibling, { initial: true });
      if (sibling === failed) {
        const notice = f.entries.find(entry => entry.customType === 'subagent-notification' && entry.content.includes(`<tool-use-id>${siblingCallId}</tool-use-id>`));
        notice.content = notice.content.replace('<status>Done</status>', '<status>Failed</status>');
      }
      finish(sibling, sibling, sibling === failed ? 'error' : 'completed');
    }
    if (failed) await launch(failed, 'before-retention', 'before-retention', { blocked: true });
    t.mock.timers.tick(898_000); // Admission plus 15 minutes.
    assert.deepEqual(aborted, []);
    t.mock.timers.tick(1_000); // Enqueue plus 15 minutes.
    assert.deepEqual(aborted, []);
    t.mock.timers.tick(999); // One millisecond before the receipt deadline.
    if (startsRunning) Object.assign(records.get('stalled'), { status: 'running', startedAt: Date.now() });
    assert.deepEqual(aborted, []);
    t.mock.timers.tick(1);
    assert.deepEqual(aborted, ['stalled']);
    assert.equal(siblingFinished, false);
    assert.ok(!f.entries.some(entry => entry.message?.toolCallId === callId));
    const notice = app.messages.find(message => message.content?.includes('timed out'));
    assert.ok(notice?.display && notice.options.triggerTurn);
    assert.ok(notice.content.includes('#42') && notice.content.includes(plan.details.head) && notice.content.includes(lane));
    pendingSibling.resolve(unpublished);
    await batch;
    await launch(lane, 'premature', 'premature', { blocked: true });
    await launch(healthyLanes.find(sibling => sibling !== failed), 'healthy-duplicate', 'healthy-duplicate', { blocked: true });
    finish(lane, 'stalled', 'completed', Date.now() + 1);
    await app.submit({ expectError: true });
    await launch(lane, 'replacement', 'replacement');
    await launch(lane, 'replacement-duplicate', 'replacement-duplicate', { blocked: true });
    finish(lane, 'replacement', 'completed');
    if (failed) {
      await app.submit({ expectError: true });
      await launch(failed, 'failed-replacement', 'failed-replacement');
      await launch(failed, 'failed-overlap', 'failed-overlap', { blocked: true });
      finish(failed, 'failed-replacement', 'completed');
    }
    await app.submit();
    await app.turn();
    assert.equal(f.status(), 'complete', 'an exact replacement can complete the round without restarting CI');
  });
});

test('REQ-AGENT-053: completion credit uses finish time rather than timer callback order', async t => {
  for (const outcome of ['on time', 'overdue success', 'overdue failure']) await t.test(outcome, async t => {
    const late = outcome !== 'on time';
    const f = fixture(t);
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
    const records = new Map();
    const app = f.application({ loadReviewerService: async () => ({ getRecord: id => records.get(id),
      abort: () => assert.fail('completed runs must not be aborted') }) });
    await app.emit('session_start');
    await app.emit('tool_result', f.push('finish-cutoff'));
    await app.emit('agent_end');
    const plan = app.messages.find(message => message.customType === 'pr-boundary-launch-plan');
    f.terminal(plan);
    for (const [index, lane] of plan.details.requiredLanes.entries()) {
      const toolCallId = `${plan.details.boundaryToolUseId}-${lane}`;
      const input = f.entries.flatMap(entry => entry.message?.content ?? []).find(part => part.id === toolCallId).arguments;
      assert.equal((await app.emit('tool_call', { toolName: 'subagent', toolCallId, input }))?.block, undefined);
      const details = { agentId: lane, subagentType: lane, status: 'background' };
      await app.emit('tool_result', { toolName: 'subagent', toolCallId, input, details, isError: false });
      f.entries.find(entry => entry.message?.toolCallId === toolCallId).message.details = details;
      const completedAt = late && index === 0 ? 901_001 : 900_999;
      const status = outcome === 'overdue failure' && index === 0 ? 'error' : 'completed';
      const record = { id: lane, type: lane, status, completedAt, result: cleanResult };
      if (status === 'error') {
        const notice = f.entries.find(entry => entry.customType === 'subagent-notification' && entry.content.includes(`<tool-use-id>${toolCallId}</tool-use-id>`));
        notice.content = notice.content.replace('<status>Done</status>', '<status>Failed</status>');
      }
      records.set(lane, record);
      f.entries.push({ type: 'custom', customType: 'subagents:record', data: record });
    }
    t.mock.timers.setTime(901_002); // Wall time moved past the cutoff without running timers.
    if (outcome === 'overdue failure') {
      await app.emit('agent_end');
      t.mock.timers.tick(1);
      assert.equal(app.messages.filter(message => message.content?.includes('timed out')).length, 1);
      await app.submit({ expectError: true });
      const lane = plan.details.requiredLanes[0];
      const originalCall = f.entries.flatMap(entry => entry.message?.content ?? [])
        .find(part => part.id === `${plan.details.boundaryToolUseId}-${lane}`);
      const args = { toolName: 'subagent', toolCallId: 'failed-reviewer-replacement', input: originalCall.arguments };
      assert.equal((await app.emit('tool_call', args))?.block, undefined);
      const details = { agentId: 'replacement', subagentType: lane, status: 'background' };
      await app.emit('tool_result', { ...args, details, isError: false });
      f.entries.push(
        { type: 'message', message: { role: 'assistant', content: [{ ...originalCall, id: args.toolCallId }] } },
        { type: 'message', message: { role: 'toolResult', toolName: 'subagent', toolCallId: args.toolCallId, details } },
        { type: 'custom', customType: 'subagents:record', data: { id: 'replacement', type: lane, status: 'completed', completedAt: Date.now(), result: cleanResult } },
      );
    }
    await app.submit({ expectError: outcome === 'overdue success' });
    await app.turn();
    assert.equal(f.status() === 'complete', outcome !== 'overdue success');
  });
});

test('REQ-AGENT-170/214: the finalizer exposes triage only in the owning root round', async t => {
  const f = fixture(t);
  const app = f.application();
  const triage = 'submit_review_triage';
  await app.emit('before_agent_start');
  assert.ok(!app.activeTools().includes(triage));
  await app.emit('tool_result', f.push('round'));
  await app.emit('agent_end');
  await app.emit('before_agent_start'); // Plan starts a new run.
  assert.ok(app.activeTools().includes(triage));

  app.setActiveTools(['codeflare_submit_inline_result']);
  await app.emit('before_agent_start');
  assert.deepEqual(app.activeTools(), ['codeflare_submit_inline_result']);
  app.setActiveTools(['read', 'bash']);
  app.ctx.sessionManager.getHeader = () => ({ parentSession: '/parent.jsonl' });
  await app.emit('before_agent_start');
  assert.ok(!app.activeTools().includes(triage));
  app.ctx.sessionManager.getHeader = () => ({});
  app.ctx.sessionManager.getSessionFile = () => join(f.home, 'unrelated-root.jsonl');
  await app.emit('before_agent_start');
  assert.ok(!app.activeTools().includes(triage));

  app.ctx.sessionManager.getSessionFile = () => f.sessionFile;
  const planState = { type: 'custom', customType: 'plan-mode-state', data: { enabled: true,
    workflowToolPolicy: { kind: 'explicit', resolved: true, allowedNames: ['read'], desiredNames: ['read'] } } };
  f.entries.push(planState);
  await app.emit('before_agent_start');
  assert.deepEqual(app.activeTools(), ['read']);
  f.entries.pop();
  f.terminal(app.messages[0]);
  await app.emit('before_agent_start'); // Notification starts another run.
  assert.ok(app.activeTools().includes(triage));
  await app.submit();
  await app.turn();
  await app.emit('before_agent_start');
  assert.ok(!app.activeTools().includes(triage));
  assert.equal(f.status(), 'complete');
  assert.deepEqual(app.messages.map(message => message.customType), [
    'pr-boundary-launch-plan', 'pr-boundary-triage-report', 'pr-boundary-fix-follow-up',
  ]);
});

test('REQ-AGENT-170: a review opened during a run can submit triage without a second run start', async t => {
  const f = fixture(t);
  const app = f.application();
  await app.emit('before_agent_start');
  assert.ok(!app.activeTools().includes('submit_review_triage'));
  await app.emit('tool_result', f.push('same-run'));
  f.terminal(app.messages[0]);
  assert.ok(app.activeTools().includes('submit_review_triage'));
  await app.submit();
  await app.turn();
  assert.equal(f.status(), 'complete');
  assert.deepEqual(app.messages.map(message => message.customType), [
    'pr-boundary-launch-plan', 'pr-boundary-triage-report', 'pr-boundary-fix-follow-up',
  ]);
});

test('REQ-AGENT-170: a stalled CI monitor cannot overlap or launch a fourth attempt', async t => {
  const f = fixture(t);
  const app = f.application({ loadReviewerService: async () => undefined });
  await app.emit('session_start');
  await app.emit('tool_result', f.push('watch-ci'));
  await app.emit('agent_end');
  const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
  for (let i = 1; i <= 3; i++) {
    f.terminalCi({ ...plan, details: { ...plan.details, boundaryToolUseId: `monitor-${i}` } }, 'success');
    const notice = f.entries.pop();
    const input = f.entries.at(-2).message.content[0].arguments;
    const attempt = () => app.emit('tool_call', { toolName: 'subagent', toolCallId: `new-${i}`, input });
    assert.equal((await attempt())?.block, true);
    notice.content = notice.content.replace('<status>Done</status>', '<status>Error: Watchdog timeout: next response</status>');
    f.entries.push(notice);
    assert.equal((await attempt())?.block === true, i === 3);
    if (i < 3) {
      assert.equal((await app.emit('tool_call', { toolName: 'subagent', toolCallId: 'overlap', input }))?.block, true);
      await app.emit('tool_result', { toolName: 'subagent', toolCallId: `new-${i}`, input, isError: true });
    }
  }
  await app.submit({ expectError: true });
});

test('REQ-AGENT-363: standalone monitors can launch alongside PR CI without reserving the round', async t => {
  const f = fixture(t);
  const app = f.application({ loadReviewerService: async () => undefined });
  await app.emit('session_start');
  await app.emit('tool_result', f.push('parallel'));
  await app.emit('agent_end');
  const { repository: repo, pr, head, branch } = f.identity;
  const launch = async (toolCallId, input) => (await app.emit('tool_call', { toolName: 'subagent', toolCallId, input }))?.block;
  const deployment = { repo, head, branch, run: 123, workflowId: 456, target: 'integration' };
  const monitor = resolveDeploymentRequest(deployment);
  const check = { subagent_type: 'ci-monitor', run_in_background: true, inherit_context: false,
    prompt: JSON.stringify({ repo, head, pr, cwd: f.repo }) };
  for (const patch of [{ prompt: JSON.stringify({ ...JSON.parse(monitor.prompt), pr }) }, { inherit_context: true },
    { description: '' }, { model: 'other' }, { run_in_background: false }]) {
    assert.equal(await launch('invalid', { ...monitor, ...patch }), true);
  }
  assert.notEqual(await launch('deploy', monitor), true);
  assert.notEqual(await launch('check', check), true);
  assert.notEqual(await launch('second', resolveDeploymentRequest({ ...deployment, run: 124, target: 'enterprise-integration' })), true);
  assert.equal(await launch('duplicate', check), true);
});

test('REQ-AGENT-170: only the exact CI request can reserve the round before a receipt', async t => {
  const f = fixture(t);
  const app = f.application({ loadReviewerService: async () => undefined });
  await app.emit('session_start');
  await app.emit('tool_result', f.push('dispatch'));
  await app.emit('agent_end');
  const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
  const request = { repo: f.identity.repository, pr: f.identity.pr, head: plan.details.head, cwd: f.repo };
  const launch = (toolCallId, prompt, overrides = {}) => app.emit('tool_call', { toolName: 'subagent', toolCallId,
    input: { subagent_type: 'ci-monitor', run_in_background: true, inherit_context: false, prompt, ...overrides } });
  assert.equal((await launch('malformed', '{'))?.block, true);
  assert.equal((await launch('wrong-head', JSON.stringify({ ...request, head: 'bad' })))?.block, true);
  for (const override of [{ max_turns: 1 }, { thinking: 'low' }, { model: 'other' }]) {
    assert.equal((await launch('override', JSON.stringify(request), override))?.block, true);
  }
  const alias = { subagent_type: 'CI-MONITOR' };
  assert.equal((await launch('mixed-wrong', JSON.stringify({ ...request, head: 'bad' }), alias))?.block, true);
  assert.equal((await launch('mixed', JSON.stringify(request), alias))?.block, true);
  assert.equal((await launch('resume', JSON.stringify(request), { resume: 'unrelated' }))?.block, undefined);
  assert.equal((await launch('valid', JSON.stringify(request)))?.block, undefined);
  assert.equal((await launch('duplicate', JSON.stringify(request)))?.block, true);
  assert.equal((await launch('mixed-duplicate', JSON.stringify(request), alias))?.block, true);
});

test('REQ-AGENT-080: retained monitor identity prevents disguised resume but allows a fresh replacement', async t => {
  const f = fixture(t);
  const app = f.application({ loadReviewerService: async () => undefined });
  await app.emit('session_start');
  await app.emit('tool_result', f.push('retained'));
  await app.emit('agent_end');
  const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
  const input = { subagent_type: 'ci-monitor', run_in_background: true, inherit_context: false,
    prompt: JSON.stringify({ repo: f.identity.repository, pr: f.identity.pr, head: plan.details.head, cwd: f.repo }) };
  const call = (toolCallId, args = input) => app.emit('tool_call', { toolName: 'subagent', toolCallId, input: args });
  const toolCallId = `${plan.details.boundaryToolUseId}-ci`;
  assert.equal((await call(toolCallId))?.block, undefined);
  const details = { agentId: 'old-monitor', status: 'background', subagentType: 'ci-monitor' };
  await app.emit('tool_result', { toolName: 'subagent', toolCallId, input, details });
  f.terminalCi(plan, 'success');
  f.entries.at(-2).message.details = details;
  f.entries.at(-1).content = `<tool-use-id>${toolCallId}</tool-use-id><status>Done</status>`;
  await app.emit('agent_settled');
  const resume = id => call(`resume-${id}`, { subagent_type: 'general-purpose', resume: id, prompt: 'continue' });
  assert.equal((await resume('old-monitor'))?.block, true);
  assert.equal((await call('protected', { ...input, resume: 'old-monitor' }))?.block, true);
  assert.equal((await call('other', { ...input, resume: 'unrelated' }))?.block, undefined);
  assert.equal((await resume('unrelated'))?.block, undefined);
  for (const override of [{ max_turns: 1 }, { thinking: 'low' }, { model: 'other' }]) {
    assert.equal((await call('override', { ...input, ...override }))?.block, true);
  }
  assert.equal((await call('fresh'))?.block, undefined);
  assert.equal((await call('duplicate'))?.block, true);
});

test('REQ-AGENT-170: recover persisted CI verdicts and release rejected spawns', async t => {
  for (const kind of ['rejected', 'record', 'generic', 'wrong head', 'stopped', 'stopped wrong head', 'stopped empty', 'stopped timeout']) await t.test(kind, async t => {
    const f = fixture(t);
    const app = f.application({ loadReviewerService: async () => undefined });
    await app.emit('session_start');
    await app.emit('tool_result', f.push('persisted'));
    await app.emit('agent_end');
    const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
    f.terminal(plan);
    for (const lane of plan.details.requiredLanes) {
      const id = `${plan.details.boundaryToolUseId}-${lane}`;
      const event = { toolName: 'subagent', toolCallId: id, input: f.reviewerCall(plan, lane, id).arguments };
      await app.emit('tool_call', event);
      const details = { agentId: `agent-${id}`, subagentType: lane, status: 'background' };
      await app.emit('tool_result', { ...event, details });
      f.entries.find(entry => entry.message?.toolCallId === id).message.details = details;
      const reply = f.entries.find(entry => entry.content?.includes(`<tool-use-id>${id}</tool-use-id>`));
      reply.timestamp = new Date().toISOString();
      reply.content = reply.content.replace('</task-notification>', '<result>REVIEW_RESULT clean\nNo findings.</result></task-notification>');
    }
    const notice = f.entries.pop();
    const receipt = f.entries.pop();
    const request = f.entries.pop();
    const input = request.message.content[0].arguments;
    const launch = toolCallId => app.emit('tool_call', { toolCallId, toolName: 'subagent', input });
    assert.equal((await launch(receipt.message.toolCallId))?.block, undefined);
    if (kind === 'rejected') {
      delete receipt.message.details;
      receipt.message.content = [{ type: 'text', text: 'Cannot spawn: agent disabled' }];
    }
    await app.emit('tool_result', { ...receipt.message, input });
    f.entries.push(request, receipt);
    if (kind === 'generic') f.entries.push({ ...notice, content: notice.content.replace(/<result>[\s\S]*<\/result>/, '') });
    const stopped = kind.startsWith('stopped');
    const head = kind.endsWith('wrong head') ? 'b'.repeat(40) : plan.details.head;
    if (kind !== 'rejected') f.entries.push({ type: 'custom', customType: 'subagents:record', data: {
      id: receipt.message.details.agentId, type: 'ci-monitor', status: stopped ? 'stopped' : 'completed', completedAt: Date.now(),
      result: kind === 'stopped empty' ? undefined : kind === 'stopped timeout' ? 'Command timed out after 900 seconds'
        : `CI_RESULT success\npr=42 head=${head} repo=owner/repo`,
    } });
    await app.emit('agent_settled');
    const credit = kind === 'record' || kind === 'generic' || kind === 'stopped';
    assert.equal((await launch('replacement'))?.block === true, credit || stopped);
    if (!credit) assert.equal((await launch('overlap'))?.block, true);
    await app.submit({ expectError: !credit });
  });
});

test('REQ-AGENT-170: replace consumed CI turn exhaustion once', async t => {
  for (const carrier of ['record', 'retrieval']) await t.test(carrier, async t => {
    const f = fixture(t);
    const app = f.application({ loadReviewerService: async () => undefined });
    await app.emit('session_start');
    await app.emit('tool_result', f.push('budget'));
    await app.emit('agent_end');
    const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
    f.terminal(plan);
    f.entries.pop();
    f.entries.at(-1).message.details = { agentId: 'exhausted' };
    const input = f.entries.at(-2).message.content[0].arguments;
    if (carrier === 'record') f.entries.push({ type: 'custom', customType: 'subagents:record', data: {
      id: 'exhausted', type: 'ci-monitor', status: 'aborted', completedAt: Date.now(),
    } });
    else f.entries.push(
      { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'pull', name: 'get_subagent_result', arguments: { agent_id: 'exhausted' } }] } },
      { type: 'message', message: { role: 'toolResult', toolName: 'get_subagent_result', toolCallId: 'pull', content: [
        { type: 'text', text: `Agent: exhausted\nType: ci-monitor | Status: aborted (aborted — turn limit reached, output may be incomplete) | Tool uses: 1\nCI_RESULT success\npr=42 head=${plan.details.head} repo=owner/repo` },
      ] } },
    );
    await app.submit({ expectError: true });
    const launch = (toolCallId, prompt = input.prompt) => app.emit('tool_call', { toolName: 'subagent', toolCallId, input: { ...input, prompt } });
    assert.equal((await launch('correct'))?.block, undefined);
    assert.equal((await launch('duplicate'))?.block, true);
  });
});

test('REQ-AGENT-170: consumed CI errors settle once and a user stop ends replacement', async t => {
  const f = fixture(t);
  const app = f.application({ loadReviewerService: async () => undefined });
  await app.emit('session_start');
  await app.emit('tool_result', f.push('consumed'));
  await app.emit('agent_end');
  const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
  f.terminal(plan);
  const notice = f.entries.pop();
  f.entries.at(-1).message.details = { agentId: 'monitor' };
  const input = f.entries.at(-2).message.content[0].arguments;
  f.entries.push(
    { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'get', name: 'get_subagent_result', arguments: { agent_id: 'monitor' } }] } },
    { type: 'message', message: { role: 'toolResult', toolName: 'get_subagent_result', toolCallId: 'get', content: [
      { type: 'text', text: 'Agent: monitor\nType: ci-monitor | Status: error | Tool uses: 0\nDescription: CI\n\nError: Watchdog timeout: first tool' },
    ] } },
  );
  await app.emit('agent_settled');
  const corrections = () => app.messages.filter(m => m.customType === 'pr-boundary-triage-correction');
  assert.equal(corrections().length, 1);
  f.entries.push({ ...notice, content: notice.content.replace('Done', 'Error: Watchdog timeout: first tool') });
  const event = { toolName: 'subagent', toolCallId: 'retry-ci', input };
  assert.equal((await app.emit('tool_call', event))?.block, undefined);
  await app.emit('tool_result', { ...event, details: { agentId: 'replacement', status: 'background', subagentType: 'ci-monitor' } });
  const duplicate = { ...event, toolCallId: 'duplicate' };
  assert.equal((await app.emit('tool_call', duplicate))?.block, true);
  f.terminalCi({ ...plan, details: { ...plan.details, boundaryToolUseId: 'retry' } }, 'success');
  f.entries.at(-1).content = '<tool-use-id>retry-ci</tool-use-id><status>Stopped (user request)</status>';
  await app.emit('agent_settled');
  assert.equal(corrections().length, 1);
  assert.equal((await app.emit('tool_call', duplicate))?.block, true);
});

test('REQ-AGENT-098/170: generic CI completion waits for the exact merge-conflict verdict, then releases one FIX', async t => {
  for (const replaceMonitor of [false, true]) await t.test(replaceMonitor ? 'replacement' : 'original', async t => {
    const f = fixture(t);
    const app = f.application();
    await app.emit('tool_result', f.push('round'));
    await app.emit('agent_end');
    f.terminal(app.messages[0], 'failure');
    const verdict = f.entries.at(-1);
    const generic = { ...verdict, content: '<task-notification><tool-use-id>round-ci</tool-use-id><status>Done</status><result>Could not run monitor.</result></task-notification>' };
    if (replaceMonitor) generic.content = generic.content.replace('Done', 'Error: Watchdog timeout: first tool');
    f.entries.splice(f.entries.length - 1, 0, generic);
    app.ctx.sessionManager.getBranch = () => f.entries.filter(entry => entry !== verdict);
    await app.submit({ expectError: true });
    await app.turn();
    await app.emit('agent_settled');
    assert.equal(f.status(), 'missing');
    assert.deepEqual(app.messages.map(message => message.customType), ['pr-boundary-launch-plan', 'pr-boundary-triage-correction']);

    // Only a verdict correlated with an exact launch on the active branch counts.
    if (replaceMonitor) {
      const launch = f.entries.find(entry => entry.message?.content?.some(part => part.id === 'round-ci'));
      const tool = f.entries.find(entry => entry.message?.toolCallId === 'round-ci');
      f.entries.push(
        { ...launch, message: { ...launch.message, content: [{ ...launch.message.content[0], id: 'replacement-ci' }] } },
        { ...tool, message: { ...tool.message, toolCallId: 'replacement-ci' } },
        { ...verdict, content: verdict.content.replace('round-ci', 'replacement-ci') },
      );
    } else f.entries.push({ ...verdict });
    await app.submit();
    await app.turn();
    await app.turn();
    await app.emit('agent_settled');
    assert.equal(f.status(), 'complete');
    assert.deepEqual(app.messages.map(message => message.customType), [
      'pr-boundary-launch-plan', 'pr-boundary-triage-correction', 'pr-boundary-triage-report', 'pr-boundary-fix-follow-up',
    ]);
    assert.match(app.messages[2].content, /CI_RESULT failure/);
  });
});

test('REQ-AGENT-170: reopening after a missing verdict retains exact-head CI', async t => {
  const f = fixture(t);
  const app = f.application();
  await app.emit('tool_result', f.push('round'));
  await app.emit('agent_end');
  f.terminal(app.messages[0]);
  f.entries.at(-1).content = '<task-notification><tool-use-id>round-ci</tool-use-id><status>Failed</status></task-notification>';
  await app.turn();
  const reopened = f.application();
  reopened.ctx.ui.select = async (_title, options) => {
    assert.deepEqual(options, ['Launch review']);
    return 'Launch review';
  };
  await reopened.emit('session_start');
  assert.match(reopened.messages[0].content, /Start CI immediately/);
  await reopened.submit({ expectError: true });
  assert.equal(f.status(), 'missing');
});

test('REQ-AGENT-170: mixed submission and an intervening dirty checkout cannot authorize FIX even after restoration', async t => {
  for (const mixed of [true, false]) {
    const f = fixture(t);
    let clean = true;
    const app = f.application({ checkoutClean: async () => clean });
    await app.emit('tool_result', f.push('round'));
    await app.emit('agent_end');
    f.terminal(app.messages[0]);
    const other = { role: 'toolResult', toolCallId: 'other', toolName: 'edit', content: [] };
    await app.submit({ siblings: mixed ? [other] : [] });
    if (!mixed) {
      clean = false;
      await app.turn([other]);
      clean = true;
      await app.turn([{ ...other, toolCallId: 'restored' }]);
    }
    await app.turn();
    await app.emit('agent_settled');
    assert.equal(f.status(), 'missing');
    assert.ok(!app.messages.some(message => message.customType === 'pr-boundary-fix-follow-up'));
    const visible = app.messages.filter(message => message.customType === 'pr-boundary-triage-report'
      || (message.customType === 'pr-boundary-triage-correction' && /superseded/i.test(message.content)));
    assert.deepEqual(visible.map(message => message.customType), mixed ? [] : ['pr-boundary-triage-report', 'pr-boundary-triage-correction']);
    if (!mixed) assert.match(visible[1].content, /previous triage report is superseded/i);
    clean = true;
    await app.submit();
    await app.turn();
    assert.equal(f.status(), 'complete', 'a fresh submission can authorize FIX in the same round');
    assert.equal(app.messages.filter(message => message.customType === 'pr-boundary-fix-follow-up').length, 1);
  }
});

test('REQ-AGENT-170/214: triage reminder stays hidden and a clean intervening tool turn needs no resubmission', async t => {
  const f = fixture(t);
  const app = f.application();
  await app.emit('tool_result', f.push('round'));
  await app.emit('agent_end');
  f.terminal(app.messages[0]);
  await app.turn();
  assert.match(app.messages.at(-1).content, /submit_review_triage/);
  assert.equal(app.messages.at(-1).display, false);
  await app.submit();
  await app.turn([{ role: 'toolResult', toolCallId: 'inspect', toolName: 'bash', content: [] }]);
  assert.equal(f.status(), 'missing', 'tool turn cannot release FIX');
  await app.turn();
  assert.equal(f.status(), 'complete');
  assert.deepEqual(app.messages.filter(message => message.display).map(message => message.customType), ['pr-boundary-triage-report']);
  assert.equal(app.messages.filter(message => message.customType === 'pr-boundary-fix-follow-up').length, 1);
});

test('REQ-AGENT-244: a read-only turn cannot release FIX after transient verification failure', async t => {
  const f = fixture(t);
  const { identity } = f;
  let unavailable = false;
  const app = f.application({ sleep: async () => {}, queryPr: async () => unavailable ? PR_LOOKUP_FAILED : ({
    state: 'OPEN', baseRefName: identity.base, headRefOid: identity.head, headRefName: identity.branch, number: identity.pr,
  }) });
  await app.emit('tool_result', f.push('round'));
  await app.emit('agent_end');
  f.terminal(app.messages[0]);
  await app.submit();
  unavailable = true;
  await app.turn();
  assert.equal(f.status(), 'missing');
  unavailable = false;
  await app.turn([{ role: 'toolResult', toolCallId: 'inspect', toolName: 'read', content: [] }]);
  await app.emit('agent_end');
  await app.emit('agent_settled');
  assert.equal(f.status(), 'missing');
  assert.deepEqual(app.messages.map(message => message.customType), ['pr-boundary-launch-plan', 'pr-boundary-triage-report']);
  await app.turn();
  assert.equal(f.status(), 'complete');
  assert.equal(app.messages.filter(message => message.customType === 'pr-boundary-fix-follow-up').length, 1);
});

test('REQ-AGENT-170: a clean checkout change after submission prevents FIX', async t => {
  const f = fixture(t);
  let checkout = f.identity.head;
  const app = f.application({ checkoutClean: async (_repo, expected) => checkout === expected.head });
  await app.emit('tool_result', f.push('round'));
  await app.emit('agent_end');
  f.terminal(app.messages[0]);
  await app.submit();
  checkout = 'b'.repeat(40);
  await app.turn();
  await app.emit('agent_settled');
  assert.equal(f.status(), 'missing');
  assert.ok(!app.messages.some(message => message.customType === 'pr-boundary-fix-follow-up'));
});

test('REQ-AGENT-170: triage preserves an earlier continuation draft without authorizing FIX early', async t => {
  const f = fixture(t);
  const app = f.application();
  await app.emit('tool_result', f.push('round'));
  await app.emit('agent_end');
  f.terminal(app.messages[0]);
  const draft = { type: 'custom_message', customType: 'earlier-continuation', content: 'Preserve this continuation', display: true };
  await app.submit({ prior: { entries: [draft], continue: true, context: { canContinue: true } } });
  assert.deepEqual(app.messages.slice(1).map(message => message.customType), ['earlier-continuation', 'pr-boundary-triage-report']);
  assert.equal(app.messages[1].content, draft.content);
  assert.equal(f.status(), 'missing');
  await app.turn();
  assert.equal(f.status(), 'complete');
  assert.equal(app.messages.at(-1).customType, 'pr-boundary-fix-follow-up');
});

test('REQ-AGENT-170: Git verifies the exact clean branch and commit before FIX', async t => {
  for (const state of ['exact', 'branch', 'head', 'staged', 'unstaged']) await t.test(state, async t => {
    const f = fixture(t);
    const git = (...args) => execFileSync('git', args, { cwd: f.repo, encoding: 'utf8', timeout: 5_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-b', f.identity.branch);
    git('add', 'sdd/README.md');
    const commit = (...args) => git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'fixture', ...args);
    commit();
    f.identity.head = git('rev-parse', 'HEAD');
    const app = f.application({ checkoutClean: undefined });
    await app.emit('tool_result', f.push('round'));
    await app.emit('agent_end');
    f.terminal(app.messages[0]);
    await app.submit();
    // Keep the earlier PR/checkout lookup fixed; test the final local read.
    if (state === 'branch') git('switch', '-c', 'other');
    if (state === 'head') commit('--allow-empty');
    if (state === 'staged' || state === 'unstaged') writeFileSync(join(f.repo, 'sdd/README.md'), '# Changed');
    if (state === 'staged') git('add', 'sdd/README.md');
    await app.turn();
    assert.equal(f.status(), state === 'exact' ? 'complete' : 'missing');
    assert.equal(app.messages.some(message => message.customType === 'pr-boundary-fix-follow-up'), state === 'exact');
  });
});

test('REQ-AGENT-153: overlapping same-identity reconciliation exposes one exact-head launch plan', async t => {
  const f = fixture(t);
  let release, arrived;
  const gate = new Promise(resolve => { release = resolve; });
  const firstRefresh = new Promise(resolve => { arrived = resolve; });
  let hold = true;
  const app = f.application({ queryPr: async () => {
    const pr = { state: 'OPEN', baseRefName: 'main', headRefOid: f.identity.head, headRefName: 'feature', number: 42 };
    if (hold) { hold = false; arrived(); await gate; }
    return pr;
  } });
  const first = app.emit('tool_result', f.push('first'));
  await firstRefresh;
  await app.emit('tool_result', f.push('overlapping'));
  release();
  await first;
  assert.deepEqual(app.messages.map(message => ({ type: message.customType, head: message.details.head })),
    [{ type: 'pr-boundary-launch-plan', head: f.identity.head }]);
  assert.equal(f.status(), 'missing');
});

test('REQ-AGENT-153: delayed old identity cannot replace the overlapping current-head plan', async t => {
  const f = fixture(t);
  let release, arrived;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = new Promise(resolve => { arrived = resolve; });
  let hold = true;
  const app = f.application({ queryPr: async () => {
    const pr = { state: 'OPEN', baseRefName: 'main', headRefOid: f.identity.head, headRefName: 'feature', number: 42 };
    if (hold) { hold = false; arrived(); await gate; }
    return pr;
  } });
  const first = app.emit('tool_result', f.push('old'));
  await pending;
  f.identity.head = 'b'.repeat(40);
  await app.emit('tool_result', f.push('current'));
  release();
  await first;
  assert.deepEqual(app.messages.map(message => message.details.head), [f.identity.head]);
  assert.equal(f.status(), 'missing');
});

test('REQ-AGENT-153/171: overlapping terminal reconciliation emits one durable FIX follow-up', async t => {
  const f = fixture(t);
  let release, arrived;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = new Promise(resolve => { arrived = resolve; });
  let hold = false;
  const app = f.application({ queryPr: async () => {
    const pr = { state: 'OPEN', baseRefName: 'main', headRefOid: f.identity.head, headRefName: 'feature', number: 42 };
    if (hold) { hold = false; arrived(); await gate; }
    return pr;
  } });
  await app.emit('tool_result', f.push('round'));
  f.terminal(app.messages[0]);
  await app.submit();
  hold = true;
  const first = app.turn();
  await pending;
  await app.emit('agent_settled');
  release();
  await first;
  assert.equal(f.status(), 'complete');
  // Public protocol delivery contract: a completed round owns one FIX handoff.
  assert.deepEqual(app.messages.map(message => message.customType), ['pr-boundary-launch-plan', 'pr-boundary-triage-report', 'pr-boundary-fix-follow-up']);
});

test('REQ-AGENT-214: a consented switch visibly supersedes the prior published triage before launching', async t => {
  const f = fixture(t);
  const original = { ...f.identity };
  const app = f.application();
  await app.emit('tool_result', f.push('round'));
  await app.emit('agent_end');
  f.terminal(app.messages[0]);
  await app.submit();
  Object.assign(f.identity, { branch: 'other-feature', head: 'b'.repeat(40), pr: 43 });
  app.ctx.ui.select = async () => 'Launch review';
  await app.emit('tool_result', { toolName: 'bash', toolCallId: 'switch-round',
    input: { command: 'git switch other-feature' }, result: { isError: false } });
  await app.turn();
  assert.deepEqual(app.messages.map(({ customType }) => customType), [
    'pr-boundary-launch-plan', 'pr-boundary-triage-report', 'pr-boundary-triage-correction', 'pr-boundary-launch-plan',
  ]);
  assert.equal(app.messages[2].display, true);
  assert.match(app.messages[2].content, /superseded.*round is closed/i);
  assert.equal(app.messages[3].details.head, f.identity.head);
  assert.equal(f.status(original), 'missing');
});

test('REQ-AGENT-169: consent identity drift does not save either head or expose a launch', async t => {
  const f = fixture(t);
  const old = { ...f.identity };
  const app = f.application();
  app.ctx.ui.select = async () => { f.identity.head = 'b'.repeat(40); return 'Mark review complete'; };
  await app.emit('session_start');
  assert.equal(f.status(old), 'missing');
  assert.equal(f.status(), 'missing');
  assert.deepEqual(app.messages, []);
});

test('REQ-AGENT-171: terminal identity drift before marker write withholds FIX and completion', async t => {
  const f = fixture(t);
  const old = { ...f.identity };
  const app = f.application();
  await app.emit('tool_result', f.push('round'));
  f.terminal(app.messages[0]);
  await app.submit();
  f.identity.head = 'b'.repeat(40);
  await app.turn();
  assert.equal(f.status(old), 'missing');
  assert.equal(f.status(), 'missing');
  assert.deepEqual(app.messages.map(message => message.customType), [
    'pr-boundary-launch-plan', 'pr-boundary-triage-report', 'pr-boundary-triage-correction',
  ]);
  assert.match(app.messages.at(-1).content, /superseded.*round is closed/i);
});

test('REQ-AGENT-171: marker-write failure withholds FIX; retry persists before FIX and reload suppresses exact exposure', async t => {
  const f = fixture(t);
  const app = f.application();
  await app.emit('tool_result', f.push('round'));
  f.terminal(app.messages[0]);
  await app.submit();
  mkdirSync(join(f.home, '.codeflare'));
  const blocker = join(f.home, '.codeflare/review-state');
  writeFileSync(blocker, 'not a directory');
  await app.turn();
  assert.equal(f.status(), 'missing');
  assert.deepEqual(app.messages.map(message => message.customType), ['pr-boundary-launch-plan', 'pr-boundary-triage-report']);
  rmSync(blocker);
  await app.emit('agent_settled');
  assert.equal(f.status(), 'complete');
  assert.equal(app.messages.at(-1).customType, 'pr-boundary-fix-follow-up');
  assert.equal(app.messages.at(-1).details.head, f.identity.head);
  const reloaded = f.application();
  await reloaded.emit('session_start');
  await reloaded.emit('tool_result', f.push('same-after-reload'));
  assert.deepEqual(reloaded.prompts, []);
  assert.deepEqual(reloaded.messages, []);
  f.identity.head = 'b'.repeat(40);
  await reloaded.emit('tool_result', f.push('new-after-reload'));
  assert.equal(reloaded.messages[0].customType, 'pr-boundary-launch-plan');
  assert.equal(reloaded.messages[0].details.head, f.identity.head);
  assert.notEqual(f.status(), 'complete');
});

test('REQ-AGENT-168/171: unfinished reload reoffers consent; default and child sessions remain suppressed', async t => {
  const f = fixture(t);
  const app = f.application();
  await app.emit('tool_result', f.push('unfinished'));
  const reloaded = f.application();
  await reloaded.emit('session_start');
  assert.deepEqual(reloaded.prompts[0].options, ['Mark review complete', 'Launch review']);
  assert.deepEqual(reloaded.messages, []);
  assert.equal(f.status(), 'missing');
  process.env.SESSION_MODE = 'default';
  await reloaded.emit('tool_result', f.push('default'));
  assert.deepEqual(reloaded.messages, []);
  delete process.env.SESSION_MODE;
  reloaded.ctx.sessionManager.getHeader = () => ({ parentSession: '/parent.jsonl' });
  await reloaded.emit('tool_result', f.push('child'));
  assert.deepEqual(reloaded.messages, []);
  assert.equal(f.status(), 'missing');
});

test('REQ-AGENT-177/085: reject ambiguous scope and window assignments before reserving a reviewer', async t => {
  for (const extra of ['scope=all', 'SCOPE = all', 'scope=diff', 'review_base=origin/main', 'review_base=origin/other', 'review_range=wrong', 'REVIEW_RANGE = other']) {
    await t.test(extra, async t => {
      const f = fixture(t);
      const app = f.application({ loadReviewerService: async () => undefined });
      await app.emit('session_start');
      await app.emit('tool_result', f.push('scope'));
      await app.emit('agent_end');
      const plan = app.messages.find(m => m.customType === 'pr-boundary-launch-plan');
      const input = f.reviewerCall(plan, 'code-reviewer', 'review').arguments;
      const launch = (toolCallId, prompt) => app.emit('tool_call', { toolName: 'subagent', toolCallId, input: { ...input, prompt } });
      assert.equal((await launch('bad', `${input.prompt}\n${extra}`))?.block, true);
      assert.equal((await launch('valid', input.prompt))?.block, undefined);
    });
  }
});

test('REQ-AGENT-177: contradictory reviewer assignments cannot earn replayed completion credit', async t => {
  const f = fixture(t);
  const app = f.application();
  await app.emit('before_agent_start');
  await app.emit('tool_result', f.push('scope-replay'));
  f.terminal(app.messages[0]);
  const call = f.entries.find(e => e.message?.content?.[0]?.arguments?.subagent_type === 'code-reviewer').message.content[0];
  call.arguments.prompt += '\nreview_base=origin/other';
  await app.submit({ expectError: true });
  await app.turn();
  assert.notEqual(f.status(), 'complete');
  assert.equal(app.messages.some(m => m.customType === 'pr-boundary-triage-report'), false);
});
