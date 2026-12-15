import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { importPiExtension } from './fixtures/pi-extension-module.mjs';
import { prepareNativeHandover } from '../src/pi-web-transcript-handover.ts';
import { createPiWebHandoff } from '../src/pi-web-handoff.ts';

const { createHandoverBaseline, decideTranscriptHandover, confirmTranscriptHandover, readCloneHandover, buildImportedTranscript, findLocalHandover, prepareHandoverTarget, snapshotHandoverTarget, resumeAfterNativeTeardown } = await importPiExtension('session-handover');
const { default: registerCodeflarePi } = await importPiExtension('codeflare-pi');
const { shellInvocations, resolveShellInvocationRepo } = await importPiExtension('active-repo-memory');
const { classifyReviewBoundaryCommand } = await importPiExtension('review-helpers');

test('REQ-AGENT-330: a managed first push waits for a committed handover decision', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-handover-push-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, 'project');
  const remote = join(dir, 'remote.git');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(dir, 'init', '--template=', '--bare', remote);
  git(dir, 'init', '--template=', '-b', 'main', repo);
  const commit = message => git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', 'commit', '-m', message);
  writeFileSync(join(repo, 'README.md'), 'Synthetic project');
  git(repo, 'add', 'README.md');
  commit('fixture');
  git(repo, 'remote', 'add', 'origin', remote);
  const callbacks = {};
  registerCodeflarePi({ registerCommand() {}, on: (name, handler) => { callbacks[name] = handler; },
    getAllTools: () => [], getActiveTools: () => [] });
  const ctx = { cwd: dir, sessionManager: { getCwd: () => dir } };
  const admission = async (command, cwd) => {
    const input = { command, cwd };
    const result = await callbacks.tool_call({ toolName: 'bash', input }, ctx);
    return { result, command: input.command };
  };
  const check = async (...args) => (await admission(...args)).result;
  const run = command => execFileSync('bash', ['-c', command], { cwd: dir, stdio: 'pipe' });
  // Exercise the admitted command against real disposable refs with an offline
  // transport stand-in. Only the exact synthetic HTTPS endpoint is mapped.
  const endpoint = 'https://github.com/fixture/handover.git';
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const gitBin = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const defaultHook = join(repo, '.git/hooks/pre-push');
  const lateHook = join(dir, 'install-hook-on-read');
  const lateTip = join(dir, 'move-ref-on-push');
  writeFileSync(join(bin, 'git'), `#!/bin/bash
args=("$@")
transport=0
for arg in "\${args[@]}"; do
  case "$arg" in ls-remote|push) transport=$arg; break ;; esac
done
if [ "$transport" = 0 ]; then exec '${gitBin}' "$@"; fi
for i in "\${!args[@]}"; do
  case "\${args[i]}" in
    '${endpoint}')
      if [ "$transport" = ls-remote ] && [ -f '${lateHook}' ]; then
        mv -- '${lateHook}' '${defaultHook}' || exit 1
      fi
      if [ "$transport" = push ] && [ -f '${lateTip}' ]; then
        '${gitBin}' --git-dir='${remote}' update-ref refs/heads/main "$(cat '${lateTip}')" || exit 1
      fi
      args[i]='${remote}' ;;
    https://*) exit 1 ;;
  esac
done
exec '${gitBin}' "\${args[@]}"
`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  t.after(() => { if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath; });
  process.env.PATH = `${bin}:${oldPath}`;
  git(repo, 'remote', 'set-url', 'origin', endpoint);
  assert.match((await check('git push origin HEAD:main', repo))?.reason ?? '', /pr-workflow.*ask_user_question/);
  assert.match((await check('git -C project push origin HEAD:main'))?.reason ?? '', /pr-workflow/);
  assert.equal((await check('cd project && git push origin HEAD:main'))?.block, true);
  assert.match((await check('cd ./project && git push origin HEAD:main'))?.reason ?? '', /ask_user_question/);
  assert.equal((await check(`'${gitBin}' push origin HEAD:main`, repo))?.block, true);
  assert.match((await check('/usr/bin/gh repo create owner/project --private --source=. --push', repo))?.reason ?? '', /without --push/);
  const createRepo = 'gh repo create owner/project --private --source=.';
  for (const flag of ['--push', '--push=TRUE', '--push=invalid']) {
    assert.match((await check(`${createRepo} ${flag}`, repo))?.reason ?? '', /without --push/);
  }
  assert.match((await check(`${createRepo} $options`, repo))?.reason ?? '', /without --push/);
  for (const flag of ['', '--push=false', "--description ''", '-d ""', "--description '--push=TRUE'", "-d '--push'", '--description="A & B"', '-- --push']) {
    assert.notEqual((await check(`${createRepo} ${flag}`, repo))?.block, true);
  }
  assert.equal(git(remote, 'for-each-ref'), '');
  git(repo, 'branch', 'before-policy');
  mkdirSync(join(repo, 'transcript'));
  const config = join(repo, 'transcript/config.json');
  writeFileSync(config, '{"enabled":false}');
  assert.match((await check('git push origin HEAD:main', repo))?.reason ?? '', /ask_user_question/, 'an uncommitted No is not saved');
  git(repo, 'checkout', '-b', 'invalid-policy');
  writeFileSync(config, '{"enabled":"false"}');
  git(repo, 'add', 'transcript/config.json');
  commit('invalid decision');
  assert.match((await check('git push origin HEAD:main', repo))?.reason ?? '', /ask_user_question/, 'a malformed decision is not saved');
  git(repo, 'checkout', 'main');
  mkdirSync(join(repo, 'transcript'), { recursive: true });
  writeFileSync(config, '{"enabled":false}');
  git(repo, 'add', 'transcript/config.json');
  commit('save No');
  assert.match((await check('git push origin before-policy:main', repo))?.reason ?? '', /ask_user_question/);
  git(repo, 'branch', 'clean-policy');
  const indirect = join(dir, 'indirect');
  const metadata = join(dir, 'indirect.git');
  git(dir, 'init', '--template=', `--separate-git-dir=${metadata}`, indirect);
  git(repo, 'remote', 'set-url', 'origin', indirect);
  assert.equal((await check('git -C project push origin HEAD:main'))?.block, true);
  assert.equal(git(metadata, 'for-each-ref'), '');
  assert.equal(git(remote, 'for-each-ref'), '');
  git(repo, 'remote', 'set-url', 'origin', remote);
  assert.equal((await check('git -C project push origin HEAD:main'))?.block, true);
  assert.equal(git(remote, 'for-each-ref'), '');
  git(repo, 'remote', 'set-url', 'origin', endpoint);
  git(repo, 'checkout', 'before-policy');
  assert.equal((await check('git push origin clean-policy:main', repo))?.block, undefined);
  git(repo, 'checkout', 'main');
  writeFileSync(join(repo, 'transcript/synthetic.jsonl'), 'synthetic transcript');
  git(repo, 'add', '--', 'transcript');
  commit('add unauthorized synthetic history');
  git(repo, 'branch', 'removed-transcript');
  git(repo, 'rm', '--', 'transcript/synthetic.jsonl');
  commit('remove synthetic file from tip');
  assert.equal((await check('git push origin HEAD:main', repo))?.block, true);
  assert.equal(git(remote, 'for-each-ref'), '');
  assert.equal((await check('git push origin clean-policy:main', repo))?.block, undefined);
  git(repo, 'checkout', 'clean-policy');
  const piped = await check('git push origin HEAD:refs/heads/main | tail -3', repo);
  assert.equal(piped?.block, true);
  assert.match(piped.reason, /No pipes, redirects, variables, or additional commands/);
  assert.equal((await check('cd project && git push origin HEAD:main'))?.block, true,
    'bare cd could be resolved by CDPATH even when the lexical checkout is eligible');
  assert.equal((await check('git -C project/../project push origin HEAD:main'))?.block, true,
    'parent-traversing paths are outside the managed push contract');
  assert.equal((await check('git -C project/no-such-directory push origin HEAD:main'))?.block, true);
  assert.equal(git(remote, 'for-each-ref'), '');
  const installHook = path => writeFileSync(path, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  mkdirSync(dirname(defaultHook), { recursive: true });
  installHook(defaultHook);
  assert.match((await check('git -C project push origin HEAD:main'))?.reason ?? '', /pre-push hook/);
  assert.equal(git(remote, 'for-each-ref'), '');
  rmSync(defaultHook);
  const hooks = join(repo, 'fixture-hooks');
  mkdirSync(hooks);
  git(repo, 'config', 'core.hooksPath', 'fixture-hooks');
  installHook(join(hooks, 'pre-push'));
  assert.match((await check('git -C project push origin HEAD:main'))?.reason ?? '', /pre-push hook/);
  assert.equal(git(remote, 'for-each-ref'), '');
  git(repo, 'config', '--unset', 'core.hooksPath');
  const command = 'git -C project push origin HEAD:main';
  writeFileSync(defaultHook, 'ignored', { mode: 0o644 });
  assert.notEqual((await check(command))?.block, true);
  rmSync(defaultHook);
  symlinkSync(join(hooks, 'pre-push'), defaultHook);
  assert.match((await check(command))?.reason ?? '', /pre-push hook/);
  git(repo, 'config', 'core.hooksPath', '/dev/null');
  assert.notEqual((await check(command))?.block, true);
  git(repo, 'config', '--unset', 'core.hooksPath');
  rmSync(defaultHook);
  const configPath = join(repo, '.git/config');
  const configBytes = readFileSync(configPath);
  appendFileSync(configPath, Buffer.concat([Buffer.from('\n[core]\n\thooksPath = fixture-'), Buffer.from([0xff]), Buffer.from('\n')]));
  assert.equal((await check(command))?.block, true, 'an undecodable hook path must fail closed');
  assert.equal(git(remote, 'for-each-ref'), '');
  writeFileSync(configPath, configBytes);

  installHook(lateHook);
  assert.match((await check(command))?.reason ?? '', /pre-push hook/);
  assert.equal(git(remote, 'for-each-ref'), '');
  rmSync(defaultHook);
  const beforeTransfer = await admission(command);
  assert.notEqual(beforeTransfer.result?.block, true);
  installHook(lateHook);
  assert.throws(() => run(beforeTransfer.command), /pre-push hook/);
  assert.equal(git(remote, 'for-each-ref'), '');
  rmSync(defaultHook);
  const initial = await admission('git -C project push origin HEAD:main');
  assert.equal(initial.result?.block, undefined);
  const reviewPush = command => shellInvocations({ toolName: 'bash', input: { command } }, dir)
    .find(invocation => classifyReviewBoundaryCommand(invocation.command).event === 'push');
  const managedInvocation = reviewPush(initial.command);
  assert.ok(managedInvocation);
  assert.equal(resolveShellInvocationRepo(managedInvocation), repo, 'review resolves the checkout after managed push rewrites the command');
  const arbitraryWrapper = reviewPush(`UNVERIFIED=1 git -C '${repo}' push origin HEAD:main`);
  assert.ok(arbitraryWrapper);
  assert.equal(resolveShellInvocationRepo(arbitraryWrapper), undefined);
  assert.match(initial.command, /--force-with-lease=refs\/heads\/main:/, 'an absent remote ref is an explicit precondition');
  assert.ok(initial.command.includes(git(repo, 'rev-parse', 'HEAD').trim() + ':refs/heads/main'));
  const source = git(repo, 'rev-parse', 'HEAD').trim();
  const unrelatedRemote = join(dir, 'unrelated.git');
  git(dir, 'init', '--template=', '--bare', unrelatedRemote);
  git(repo, 'remote', 'set-url', 'origin', unrelatedRemote);
  commitEmpty();
  run(initial.command);
  assert.equal(git(unrelatedRemote, 'for-each-ref'), '');
  assert.equal(git(remote, 'rev-parse', 'refs/heads/main').trim(), source);
  git(repo, 'remote', 'set-url', 'origin', endpoint);
  function commitEmpty() {
    git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'advance fixture');
  }
  const staleCreation = await admission('git -C project push origin HEAD:refs/heads/other');
  assert.equal(staleCreation.result?.block, undefined);
  git(repo, 'push', remote, 'HEAD:refs/heads/other');
  assert.throws(() => run(staleCreation.command), /destination ref changed/);
  const staleToSource = await admission('git -C project push origin HEAD:main');
  assert.equal(staleToSource.result?.block, undefined);
  git(repo, 'push', remote, 'HEAD:main');
  assert.throws(() => run(staleToSource.command), /destination ref changed/);
  const advancedTip = git(remote, 'rev-parse', 'refs/heads/main').trim();
  git(repo, 'branch', 'older-policy', source);
  assert.equal((await check('git -C project push origin older-policy:main'))?.block, true);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/main').trim(), advancedTip);
  const rewrite = 'git -C project push origin older-policy:refs/heads/main';
  const lease = `--force-with-lease=refs/heads/main:${advancedTip}`;
  for (const option of ['--force-with-lease', `--force-with-lease=refs/heads/main:${source}`,
    `--force-with-lease=refs/heads/other:${advancedTip}`, `${lease} ${lease}`]) {
    assert.equal((await check(`${rewrite} ${option}`))?.block, true);
  }
  assert.equal((await check(`git -C project push ${lease} origin main:refs/heads/main`))?.block, true,
    'an exact lease does not authorize an old transcript blob in rewritten history');
  assert.notEqual((await check(`${rewrite} ${lease}`))?.block, true);
  const approvedRewrite = await admission(`${rewrite} --force`);
  assert.notEqual(approvedRewrite.result?.block, true);
  git(remote, 'update-ref', 'refs/heads/main', source);
  assert.throws(() => run(approvedRewrite.command), /destination ref changed/);
  git(remote, 'update-ref', 'refs/heads/main', advancedTip);
  git(repo, 'push', remote, 'main:refs/heads/concurrent-writer');
  const interveningTip = git(remote, 'rev-parse', 'refs/heads/concurrent-writer').trim();
  writeFileSync(lateTip, interveningTip);
  assert.throws(() => run(approvedRewrite.command), error => error.status !== 0 && /stale info/.test(String(error.stdout)));
  rmSync(lateTip);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/main').trim(), interveningTip);
  const restore = await admission('git -C project push --force origin removed-transcript:refs/heads/main');
  assert.equal(restore.result?.block, true, 'rewinding must not restore a removed transcript without authorization');
  assert.equal(git(remote, 'rev-parse', 'refs/heads/main').trim(), interveningTip);
  assert.equal(git(remote, 'ls-tree', '-r', '--name-only', 'refs/heads/main', '--', 'transcript'), 'transcript/config.json\n');
  git(remote, 'update-ref', 'refs/heads/main', advancedTip);
  run(approvedRewrite.command);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/main').trim(), source);
  git(remote, 'update-ref', 'refs/heads/main', advancedTip);
  // Use a different fast-forward source so Git cannot treat this as up to date.
  commitEmpty();
  const audited = await admission('git -C project push origin HEAD:main');
  assert.equal(audited.result?.block, undefined);
  git(remote, 'update-ref', 'refs/heads/main', source);
  assert.throws(() => run(audited.command), /destination ref changed/);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/main').trim(), source);
  assert.deepEqual(JSON.parse(git(remote, 'show', 'refs/heads/main:transcript/config.json')), { enabled: false });
  assert.equal(git(remote, 'ls-tree', '-r', '--name-only', 'refs/heads/main', '--', 'transcript'), 'transcript/config.json\n');

  const name = '2026-12-09T08-00-00-000Z_fixture.jsonl';
  const active = join(dir, name);
  const bytes = JSON.stringify({ type: 'session', id: 'fixture', version: 3, cwd: repo }) + '\n';
  writeFileSync(active, bytes);
  writeFileSync(join(repo, 'transcript', name), bytes);
  git(repo, 'add', '--', 'transcript');
  commit('stage owned transcript');
  appendFileSync(active, JSON.stringify({ type: 'message', id: 'appended-after-stage' }) + '\n');
  let choice = 'No';
  Object.assign(ctx.sessionManager, { getSessionFile: () => active, getSessionId: () => 'fixture',
    getHeader: () => ({ id: 'fixture' }) });
  Object.assign(ctx, { ui: { select: async (prompt, options) => {
    assert.deepEqual(options, ['No', 'Yes']);
    assert.ok(prompt.includes(endpoint) && prompt.endsWith('refs/heads/main?'));
    return choice;
  } } });
  const before = git(remote, 'rev-parse', 'refs/heads/main').trim();
  assert.match((await check('git push origin HEAD:refs/heads/main', repo))?.reason ?? '', /not authorized/);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/main').trim(), before);
  assert.equal(git(remote, 'ls-tree', '-r', '--name-only', 'refs/heads/main', '--', 'transcript'), 'transcript/config.json\n');
  choice = 'Yes';
  const approved = await admission('git push origin HEAD:refs/heads/main', repo);
  assert.equal(approved.result?.block, undefined);
  assert.ok(approved.command.includes('--force-with-lease=refs/heads/main:' + before));
  run(approved.command);
  assert.equal(git(remote, 'show', `refs/heads/main:transcript/${name}`), bytes);
  assert.deepEqual(JSON.parse(git(remote, 'show', 'refs/heads/main:transcript/config.json')), { enabled: false });

  writeFileSync(config, '{"enabled":true}');
  git(repo, 'add', '--', 'transcript/config.json');
  commit('enable handover');
  ctx.ui.select = async () => assert.fail('An enabled repository must not prompt to publish');
  for (const id of ['first', 'second']) {
    appendFileSync(active, JSON.stringify({ type: 'message', id }) + '\n');
    const current = readFileSync(active);
    writeFileSync(join(repo, 'transcript', name), current);
    git(repo, 'add', '--', `transcript/${name}`);
    commit(`update transcript ${id}`);
    const automatic = await admission('git push origin HEAD:refs/heads/main', repo);
    assert.equal(automatic.result?.block, undefined, automatic.result?.reason);
    run(automatic.command);
    assert.equal(git(remote, 'show', `refs/heads/main:transcript/${name}`), current.toString());
  }
  assert.deepEqual(JSON.parse(git(remote, 'show', 'refs/heads/main:transcript/config.json')), { enabled: true });

  // Model an invalid decision already on the destination, outside the outgoing range.
  for (const [branch, policy, mode] of [
    ['extra-key', '{"enabled":true,"unknown":true}', '-x'],
    ['wrong-mode', '{"enabled":true}', '+x'],
  ]) {
    git(repo, 'checkout', '-b', branch, 'main');
    writeFileSync(config, policy);
    git(repo, 'add', `--chmod=${mode}`, '--', 'transcript/config.json');
    commit('save nonconforming decision');
    git(repo, 'push', remote, `HEAD:refs/heads/${branch}`);
    const baseline = git(remote, 'rev-parse', `refs/heads/${branch}`);
    appendFileSync(active, JSON.stringify({ type: 'message', id: branch }) + '\n');
    writeFileSync(join(repo, 'transcript', name), readFileSync(active));
    git(repo, 'add', '--', `transcript/${name}`);
    commit('stage owned transcript after invalid decision');
    assert.match((await check(`git push origin HEAD:refs/heads/${branch}`, repo))?.reason ?? '', /ask_user_question/);
    assert.equal(git(remote, 'rev-parse', `refs/heads/${branch}`), baseline);
  }
});

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const time = minute => new Date(Date.UTC(2026, 11, 9, 8, minute)).toISOString();
const entry = (id, minute, role = 'user') => ({ id, timestamp: time(minute), type: 'message', message: { role } });
const repo = { id: 'pi-shared', branch: [entry('begin', 0), entry('shared', 10, 'assistant')] };
const match = (branch, active = true, openedOldest) => ({ id: repo.id, branch, active, openedOldest });

test('REQ-AGENT-330: only a native reopen establishes the saved comparison baseline', () => {
  const baseline = createHandoverBaseline();
  baseline.open(repo.id, [entry('old', 2)], true);
  const branch = [entry('weather', 30), entry('recap', 31), entry('clone', 32)];
  baseline.open(repo.id, branch, false);
  assert.equal(decideTranscriptHandover(repo, match(branch, true, baseline.get(repo.id))), 'replace-local');
  const lost = createHandoverBaseline();
  lost.open(repo.id, branch, false);
  assert.equal(decideTranscriptHandover(repo, match(branch, true, lost.get(repo.id))), 'replace-local');
  assert.equal(decideTranscriptHandover(repo, match([...branch, repo.branch.at(-1)], true, lost.get(repo.id))), 'none');
  baseline.open(repo.id, branch, true);
  assert.equal(decideTranscriptHandover(repo, match(branch, true, baseline.get(repo.id))), 'none');
});

test('REQ-AGENT-330: offers only one committed native transcript and reads the saved leaf branch', async t => {
  const root = mkdtempSync(join(tmpdir(), 'git-handover-test-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
  git('init', '--template=');
  mkdirSync(join(root, 'transcript'));
  const name = '2026-12-09T08-00-00-000Z_pi-shared.jsonl';
  const file = join(root, 'transcript', name);
  const header = { type: 'session', id: repo.id, version: 3, cwd: '/old/workspace', timestamp: time(0) };
  const rows = [header, { ...entry('begin', 0), parentId: 'trimmed-away', message: { role: 'user', timestamp: Date.parse(time(0)), content: 'Keep my question' } },
    { ...entry('other-branch', 20), parentId: 'begin', message: { role: 'user', timestamp: Date.parse(time(20)), content: 'Other branch' } },
    { id: 'foreign-workflow', parentId: 'begin', type: 'custom', customType: 'rpiv-todo-state', data: { active: true } },
    { ...entry('shared', 10, 'assistant'), parentId: 'foreign-workflow', message: { role: 'assistant',
      api: 'anthropic-messages', provider: 'anthropic', model: 'synthetic', usage, timestamp: Date.parse(time(10)),
      content: [{ type: 'text', text: 'Keep my reply' }, { type: 'toolCall', id: 'foreign-tool', name: 'bash' }], stopReason: 'toolUse' } }];
  const commit = () => {
    git('add', '--', 'transcript');
    git('-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'test fixture');
  };
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  assert.equal(readCloneHandover(root), undefined, 'an untracked transcript cannot be offered');
  commit();
  writeFileSync(file, 'changed worktree bytes');
  const saved = readCloneHandover(root);
  assert.equal(saved?.id, repo.id);
  assert.equal(saved?.name, name);
  assert.deepEqual(saved?.branch.map(item => item.id), ['begin', 'foreign-workflow', 'shared']);
  await t.test('REQ-AGENT-331: Classic resumes a newer local superset without importing the older clone', async () => {
    const dir = join(root, 'sessions');
    mkdirSync(dir);
    const path = join(dir, name);
    const local = [{ ...header, cwd: root }, ...rows.slice(1), { ...entry('later', 20), parentId: 'shared',
      message: { role: 'user', content: 'Local work after sharing', timestamp: Date.parse(time(20)) } }];
    const bytes = local.map(row => JSON.stringify(row)).join('\n') + '\n';
    writeFileSync(path, bytes);
    const comparedStamp = snapshotHandoverTarget(dir, saved.id).stamp;
    const match = (await findLocalHandover(dir, saved.id)).saved;
    const action = decideTranscriptHandover(saved, { ...match, active: false });
    assert.equal(action, 'resume-local');
    assert.equal(decideTranscriptHandover(saved, { ...match, active: true }), 'none');
    const prepare = prepareNativeHandover(dir, root, resolve(import.meta.dirname, '../../preseed/agents/pi/extensions/session-handover.ts'));
    const offer = { repo: root, blob: saved.blob, id: saved.id, action, comparedStamp, leaf: null };
    await assert.rejects(prepare({ ...offer, action: 'replace-local' }, false), /changed/);
    const resume = await prepare(offer, false);
    assert.equal(await confirmTranscriptHandover({ select: async () => 'Yes' }, action, root), true);
    resume.validate();
    assert.deepEqual(resume(), { id: saved.id, path, cwd: root });
    assert.equal(readFileSync(path, 'utf8'), bytes);
    assert.deepEqual(readdirSync(dir), [name]);
  });
  const imported = buildImportedTranscript(saved, '/receiving/workspace').trim().split('\n').map(JSON.parse);
  assert.deepEqual(imported[0], { ...header, cwd: '/receiving/workspace' });
  assert.deepEqual(imported.slice(1).map(item => [item.id, item.parentId]), [['begin', null], ['shared', 'begin']]);
  assert.equal(imported[1].message.content, 'Keep my question');
  assert.deepEqual(imported[2].message.content, [{ type: 'text', text: 'Keep my reply' }]);
  assert.equal(imported[2].message.stopReason, 'stop');
  writeFileSync(file, rows.map(row => JSON.stringify(row.type === 'message' && row.message.role === 'assistant'
    ? { ...row, message: { ...row.message, usage: { cost: null } } } : row)).join('\n') + '\n');
  commit();
  assert.equal(readCloneHandover(root), undefined, 'malformed assistant statistics cannot reach the replacement question');
  for (const [label, target, patch] of [
    ['malformed user text', 'begin', row => ({ ...row, message: { ...row.message, content: [{ type: 'text', text: 42 }] } })],
    ['malformed user image', 'begin', row => ({ ...row, message: { ...row.message, content: [{ type: 'image', data: null, mimeType: 'image/png' }] } })],
    ['malformed assistant text', 'shared', row => ({ ...row, message: { ...row.message, content: [{ type: 'text' }] } })],
    ['malformed entry timestamp', 'shared', row => ({ ...row, timestamp: 'invalid' })],
    ['malformed native message timestamp', 'begin', row => ({ ...row, message: { ...row.message, timestamp: null } })],
  ]) {
    writeFileSync(file, rows.map(row => JSON.stringify(row.id === target ? patch(row) : row)).join('\n') + '\n');
    commit();
    assert.equal(readCloneHandover(root), undefined, `${label} cannot reach the replacement question`);
  }
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYGAAAAAEAAHI6uv5AAAAAElFTkSuQmCC';
  const withImage = (data, mimeType) => rows.map(row => row.id === 'begin'
    ? { ...row, message: { ...row.message, content: [{ type: 'image', data, mimeType }] } } : row);
  const commitRows = history => {
    writeFileSync(file, history.map(row => JSON.stringify(row)).join('\n') + '\n');
    commit();
  };
  const sessionName = { type: 'session_info', id: 'named', parentId: 'shared', name: 'Shared', timestamp: time(11) };
  const { timestamp: _timestamp, ...untimedName } = sessionName;
  const pngBytes = Buffer.from(png, 'base64');
  const pngImageData = pngBytes.subarray(33, -12);
  const pngTextChunk = Buffer.from('00000003744558744b0056c82795b8', 'hex');
  const gif = 'R0lGODdhAQABAIEAAAAAAAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==';
  const webp = 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v02aAA=';
  // Two lossless 2×2 frames, generated with Pillow.
  const animation = Buffer.from('UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GJgAAAAAAAAAAAAEAAAEAAGQAAAJWUDhMDgAAAC8BQAAABxAR/Q9ERP8DQU5NRioAAAAAAAAAAAABAAABAABkAAAAVlA4TBEAAAAvAUAAAAfQ//73v/+BiOh/AAA=', 'base64');
  const extendedHeader = animation.subarray(12, 30);
  const animationControl = animation.subarray(30, 44);
  const animationFrames = animation.subarray(44);
  const webpWithChunks = (...chunks) => {
    const bytes = Buffer.concat([animation.subarray(0, 12), ...chunks]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    return bytes.toString('base64');
  };
  const withWebpChunks = (...chunks) => withImage(webpWithChunks(...chunks), 'image/webp');
  // Indexed PNG and lossy animated WebP with separate alpha, generated with Pillow.
  const transparentPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAABlBMVEUAAAD///+l2Z/dAAAAAXRSTlMAQObYZgAAAApJREFUeJxjYAAAAAIAAUivpHEAAAAASUVORK5CYII=', 'base64');
  const transparency = transparentPng.subarray(51, 64);
  const alphaAnimation = Buffer.from('UklGRrAAAABXRUJQVlA4WAoAAAASAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GPgAAAAAAAAAAAAEAAAEAAGQAAAJBTFBIBQAAAACAgICAAFZQOCAYAAAAMAEAnQEqAgACAAFAJiWkAANwAP79NmgAQU5NRj4AAAAAAAAAAAABAAABAABkAAACQUxQSAUAAAAAQEBAQABWUDggGAAAADABAJ0BKgIAAgABQCYlpAADcAD+/PQAAA==', 'base64');
  const stillAlpha = Buffer.from('UklGRkQAAABXRUJQVlA4WAoAAAAQAAAAAQAAAQAAQUxQSAUAAAAAgICAgABWUDggGAAAADABAJ0BKgIAAgABQCYlpAADcAD+/TZoAA==', 'base64');
  const stillHeaderWithoutAlpha = Buffer.from(stillAlpha.subarray(12, 30));
  stillHeaderWithoutAlpha[8] &= ~0x10;
  const alpha = alphaAnimation.subarray(68, 82);
  const lossyFrame = alphaAnimation.subarray(82, 114);
  const withAlphaFrameChunks = (...chunks) => {
    const frame = Buffer.concat([alphaAnimation.subarray(44, 68), ...chunks]);
    frame.writeUInt32LE(frame.length - 8, 4);
    return withWebpChunks(alphaAnimation.subarray(12, 44), frame, alphaAnimation.subarray(114));
  };
  const gifHeader = Buffer.from('R0lGODlhAQABAIEAAAAAAAAAAAAAAAAAAA==', 'base64');
  const gifFrame = Buffer.from(gif, 'base64').subarray(25);
  const withGifExtension = extension => Buffer.concat([gifHeader, Buffer.from(extension, 'hex'), gifFrame]).toString('base64');
  const webpStillHeader = stillAlpha.subarray(12, 30);
  const stillBitstream = stillAlpha.subarray(30);
  const nonzeroPadding = Buffer.from(stillBitstream);
  nonzeroPadding[13] = 1;
  const frameHeaderOnlyAlpha = Buffer.from('414c5048010000000000', 'hex');
  const iccChunk = Buffer.from('SUNDUEwCAAAAAAJMbGNtcwRAAABtbnRyUkdCIFhZWiAH6gAMAAkADQA3AAZhY3NwQVBQTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA9tYAAQAAAADTLWxjbXMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAtkZXNjAAABCAAAADZjcHJ0AAABQAAAAEx3dHB0AAABjAAAABRjaGFkAAABoAAAACxyWFlaAAABzAAAABRiWFlaAAAB4AAAABRnWFlaAAAB9AAAABRyVFJDAAACCAAAACBnVFJDAAACCAAAACBiVFJDAAACCAAAACBjaHJtAAACKAAAACRtbHVjAAAAAAAAAAEAAAAMZW5VUwAAABoAAAAcAHMAUgBHAEIAIABiAHUAaQBsAHQALQBpAG4AAG1sdWMAAAAAAAAAAQAAAAxlblVTAAAAMAAAABwATgBvACAAYwBvAHAAeQByAGkAZwBoAHQALAAgAHUAcwBlACAAZgByAGUAZQBsAHlYWVogAAAAAAAA9tYAAQAAAADTLXNmMzIAAAAAAAEMQgAABd7///MlAAAHkwAA/ZD///uh///9ogAAA9wAAMBuWFlaIAAAAAAAAG+gAAA49QAAA5BYWVogAAAAAAAAJJ8AAA+EAAC2w1hZWiAAAAAAAABilwAAt4cAABjZcGFyYQAAAAAAAwAAAAJmZgAA8qcAAA1ZAAAT0AAACltjaHJtAAAAAAADAAAAAKPXAABUewAATM0AAJmaAAAmZgAAD1w=', 'base64');
  const iccHeader = Buffer.from(webpStillHeader);
  iccHeader[8] |= 0x20;
  const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ/AB//Z';
  const jpegBytes = Buffer.from(jpeg, 'base64');
  const gifBytes = Buffer.from(gif, 'base64');
  const timestampOutsideDateRange = row => ({ ...row, message: { ...row.message, timestamp: 9e15 } });
  const invalid = [
    ['GIF graphic control with a short fixed block', withImage(withGifExtension('21f90300000000'), 'image/gif')],
    ['GIF graphic control with an extra sub-block', withImage(withGifExtension('21f90400000000010000'), 'image/gif')],
    ['WebP frame with an empty ALPH', withAlphaFrameChunks(Buffer.from('414c504800000000', 'hex'), lossyFrame)],
    ['WebP frame with only an ALPH header byte', withAlphaFrameChunks(frameHeaderOnlyAlpha, lossyFrame)],
    ['WebP with nonzero RIFF padding', withWebpChunks(webpStillHeader, nonzeroPadding)],
    ['WebP with ICC after the bitstream', withWebpChunks(iccHeader, stillBitstream, iccChunk)],
    ['invalid header date', [{ ...header, timestamp: 'invalid' }, ...rows.slice(1)]],
    ['PNG with a repeated header', withImage(Buffer.concat([pngBytes.subarray(0, 33), pngBytes.subarray(8)]).toString('base64'), 'image/png')],
    ['PNG with nonconsecutive image data', withImage(Buffer.concat([pngBytes.subarray(0, -12), pngTextChunk, pngImageData, pngBytes.subarray(-12)]).toString('base64'), 'image/png')],
    ['PNG transparency after image data', withImage(Buffer.concat([transparentPng.subarray(0, 51), transparentPng.subarray(64, 86), transparency, transparentPng.subarray(86)]).toString('base64'), 'image/png')],
    ['PNG transparency before palette', withImage(Buffer.concat([transparentPng.subarray(0, 33), transparency, transparentPng.subarray(33, 51), transparentPng.subarray(64)]).toString('base64'), 'image/png')],
    ['PNG duplicate transparency', withImage(Buffer.concat([transparentPng.subarray(0, 64), transparency, transparentPng.subarray(64)]).toString('base64'), 'image/png')],
    ['still WebP with separate alpha but no extended header', withWebpChunks(stillAlpha.subarray(30))],
    ['still WebP with separate alpha but no alpha feature flag', withWebpChunks(stillHeaderWithoutAlpha, stillAlpha.subarray(30))],
    ['still WebP with empty ALPH', withWebpChunks(stillAlpha.subarray(12, 30), Buffer.from('414c504800000000', 'hex'), stillAlpha.subarray(44))],
    ['still WebP with only an ALPH header byte', withWebpChunks(stillAlpha.subarray(12, 30), Buffer.from('414c5048010000000000', 'hex'), stillAlpha.subarray(44))],
    ['WebP frame with trailing alpha', withAlphaFrameChunks(lossyFrame, alpha)],
    ['WebP frame with duplicate alpha', withAlphaFrameChunks(alpha, alpha, lossyFrame)],
    ['WebP lossless frame with separate alpha', withAlphaFrameChunks(alpha, animation.subarray(68, 90))],
    ['WebP frame without its animation envelope', withWebpChunks(animationFrames)],
    ['WebP frame before animation control', withWebpChunks(extendedHeader, animationFrames, animationControl)],
    ['WebP with duplicate animation control', withWebpChunks(extendedHeader, animationControl, animationControl, animationFrames)],
    ['out-of-range native message date', rows.map(row => row.id === 'begin'
      ? timestampOutsideDateRange(row) : row)],
    ['non-image bytes declared as PNG', withImage(Buffer.from('not an image').toString('base64'), 'image/png')],
    ['PNG declared as JPEG', withImage(png, 'image/jpeg')],
    ['PNG without image data', withImage(Buffer.concat([pngBytes.subarray(0, 33), pngBytes.subarray(-12)]).toString('base64'), 'image/png')],
    ['JPEG without a scan', withImage(Buffer.concat([jpegBytes.subarray(0, jpegBytes.indexOf(Buffer.from([0xff, 0xda]))), jpegBytes.subarray(-2)]).toString('base64'), 'image/jpeg')],
    ['GIF without an image', withImage(Buffer.concat([gifBytes.subarray(0, 25), gifBytes.subarray(-1)]).toString('base64'), 'image/gif')],
    ['WebP with an empty frame chunk', withImage(Buffer.from('524946460c000000574542505650382000000000', 'hex').toString('base64'), 'image/webp')],
    ['retained metadata with an invalid date', [...rows, { ...sessionName, timestamp: 'invalid' }]],
    ['retained metadata missing its date', [...rows, untimedName]],
  ];
  const offered = [];
  for (const [label, history] of invalid) {
    commitRows(history);
    if (readCloneHandover(root)) offered.push(label);
  }
  const discardedDateHistory = rows.map(row => row.id === 'other-branch' ? timestampOutsideDateRange(row) : row);
  commitRows(discardedDateHistory);
  const retained = readCloneHandover(root)?.branch.map(row => row.id);

  for (const [mimeType, data] of [['image/png', png], ['image/gif', gif], ['image/webp', webp],
    ['image/webp', animation.toString('base64')], ['image/webp', alphaAnimation.toString('base64')],
    ['image/webp', stillAlpha.toString('base64')], ['image/webp', webpWithChunks(iccHeader, iccChunk, stillBitstream)],
    ['image/gif', withGifExtension('21f9040000000000')],
    ['image/png', transparentPng.toString('base64')], ['image/jpeg', jpeg]]) {
    commitRows([...withImage(data, mimeType), sessionName]);
    const valid = readCloneHandover(root);
    assert.ok(valid, `${mimeType} remains eligible`);
    const projected = buildImportedTranscript(valid, '/receiving/workspace').trim().split('\n').map(JSON.parse);
    assert.deepEqual(projected[1].message.content, [{ type: 'image', data, mimeType }]);
    assert.deepEqual(projected.at(-1), sessionName);
  }
  await t.test('Herdr reload retains the newer opening range without a shared last message', async sub => {
    const env = { SESSION_ID: 'synthetic', SESSION_MODE: 'advanced', CODEFLARE_TERMINAL_MODE: 'herdr', TERMINAL_ID: '1',
      MANUAL_TAB: undefined, CODEFLARE_OPERATOR_SESSION: undefined, CODEFLARE_PI_TERMINAL_PID: undefined };
    const previousEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    const setEnv = values => { for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    } };
    setEnv(env);
    sub.after(() => setEnv(previousEnv));
    const receiving = join(root, 'receiving');
    mkdirSync(receiving);
    writeFileSync(join(receiving, name), 'synthetic local transcript\n');
    let branch = [entry('newer-local', 30)];
    const manager = { getSessionId: () => repo.id, getBranch: () => branch, getHeader: () => header,
      getSessionDir: () => receiving, getCwd: () => root, getLeafId: () => branch.at(-1).id };
    const dialogs = [];
    const context = { hasUI: true, mode: 'tui', sessionManager: manager, ui: { async select(title) { dialogs.push(title); return 'No'; } } };
    let tick;
    sub.mock.method(globalThis, 'setInterval', callback => { tick = callback; return { unref() {} }; });
    sub.mock.method(globalThis, 'clearInterval', () => {});
    const open = async (version, reason, sessionManager = manager) => {
      const events = new Map();
      const pi = { on: (name, callback) => events.set(name, callback), registerCommand() {},
        events: { on: (name, callback) => { events.set(name, callback); return () => events.delete(name); } } };
      (await importPiExtension('session-handover', version)).default(pi);
      events.get('session_start')({ reason }, { ...context, sessionManager });
      return { async clone() {
        events.get('codeflare:repository-cloned')(root);
        tick();
        await new Promise(resolve => setImmediate(resolve));
      }, close: () => events.get('session_shutdown')({ reason: 'reload' }) };
    };
    const first = await open('initial-herdr', 'resume');
    first.close();
    branch = [entry('later-prompt', 35)];
    const reloaded = await open('reloaded-herdr', 'reload');
    await reloaded.clone();
    assert.deepEqual(dialogs, [], 'extension reload must not discard the strictly newer opening range');
    reloaded.close();
    const lost = await open('lost-herdr', 'reload', { ...manager });
    await lost.clone();
    assert.equal(dialogs.length, 1, 'a lost baseline must not be reconstructed from newer prompts');
    assert.match(dialogs[0], /^Replace the local transcript/);
    lost.close();
  });
  assert.deepEqual({ offered, retained },
    { offered: [], retained: ['begin', 'foreign-workflow', 'shared'] }, 'reject bad retained records, not dates on discarded branches');
  writeFileSync(file, [{ ...header, parentSession: '/old/private-parent.jsonl' }, ...rows.slice(1)].map(row => JSON.stringify(row)).join('\n') + '\n');
  commit();
  assert.equal(readCloneHandover(root), undefined, 'lineage-bearing history cannot be offered');
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  writeFileSync(join(root, 'transcript', 'second.jsonl'), 'ambiguous');
  commit();
  assert.equal(readCloneHandover(root), undefined, 'a second committed JSONL is ambiguous');
  rmSync(file);
  rmSync(join(root, 'transcript', 'second.jsonl'));
  symlinkSync('../outside.jsonl', file);
  commit();
  assert.equal(readCloneHandover(root), undefined, 'a tracked symlink is not a transcript');
});

test('REQ-AGENT-330: saved local comparison finds a matching message above the repository size cap', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'git-local-handover-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, '2026-12-09T08-00-00-000Z_pi-shared.jsonl');
  const header = { type: 'session', id: repo.id, version: 3, cwd: dir, timestamp: time(0) };
  const history = [header, { ...entry('shared', 10, 'assistant'), parentId: 'trimmed-away',
    message: { role: 'assistant', content: [{ type: 'text', text: 'a'.repeat(25_000_000) }] } }];
  writeFileSync(path, history.map(row => JSON.stringify(row)).join('\n') + '\n');
  const local = await findLocalHandover(dir, repo.id);
  assert.equal(local.path, path);
  assert.equal(decideTranscriptHandover(repo, { ...local.saved, active: false }), 'resume-local');
});

test('REQ-AGENT-330: replacement is deferred and refuses a different local file after consent', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'git-install-handover-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const name = '2026-12-09T08-00-00-000Z_pi-shared.jsonl';
  const path = join(dir, name);
  const header = { type: 'session', id: repo.id, version: 3, cwd: '/old/workspace', timestamp: time(0) };
  const remote = { id: repo.id, name, header, branch: [{ ...entry('shared', 10), message: { role: 'user', content: 'remote history' } }] };
  const local = content => `${JSON.stringify({ ...header, cwd: dir })}\n${JSON.stringify({ ...entry('local', 5), message: { role: 'user', content } })}\n`;
  writeFileSync(path, local('current history'));
  const compared = snapshotHandoverTarget(dir, repo.id);
  const superseded = prepareHandoverTarget(remote, dir, dir, 'replace-local', compared.stamp, 'local');
  assert.equal(readFileSync(path, 'utf8'), local('current history'), 'preparation is read-only');
  renameSync(path, join(dir, 'original.bak'));
  writeFileSync(path, local('unrelated replacement'));
  assert.throws(() => prepareHandoverTarget(remote, dir, dir, 'replace-local', compared.stamp, 'local'), /changed/, 'refuses a change while the dialog was open');
  assert.throws(() => superseded.validate(), /changed/, "refuses before interrupting the writer");
  assert.throws(superseded, /changed/);
  assert.equal(readFileSync(path, 'utf8'), local('unrelated replacement'));
  const prepare = () => prepareHandoverTarget(remote, dir, dir, 'replace-local', snapshotHandoverTarget(dir, repo.id).stamp, 'local');
  // The coordinator invokes the installer after the outgoing writer releases.
  const appended = prepare();
  appended.validate();
  const lateEntry = JSON.stringify({ ...entry('new-user', 6), parentId: 'local', message: { role: 'user', content: 'New local work' } }) + '\n';
  const beforeRelease = readFileSync(path, 'utf8');
  const handoff = createPiWebHandoff({ generation: 1, initialSurface: 'chat',
    async stopWork() {}, async waitForIdle() {},
    async release() { appendFileSync(path, lateEntry); return { id: repo.id, path, cwd: dir }; },
    async open() { assert.fail('must not open an installation refused after release'); },
  });
  const state = await handoff.rebindChat({ generation: 1, requestId: 'synthetic-approval' }, async () => appended());
  assert.equal(state.phase, 'failed');
  assert.equal(readFileSync(path, 'utf8'), beforeRelease + lateEntry);

  const release = [
    { ...entry('aborted', 6, 'assistant'), parentId: 'local', message: { role: 'assistant', stopReason: 'aborted', content: [] } },
    { type: 'custom', id: 'release-marker', parentId: 'aborted', customType: 'codeflare-handoff-branch', data: { leaf: 'aborted' } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(path, local('current history'));
  const rewritten = prepare();
  rewritten.validate();
  writeFileSync(path, local('changed history') + release);
  assert.throws(rewritten, /changed/);
  assert.equal(readFileSync(path, 'utf8'), local('changed history') + release);

  writeFileSync(path, local('current history'));
  const install = prepare();
  install.validate();
  appendFileSync(path, release);
  assert.deepEqual(install(), { id: repo.id, path, cwd: dir });
  assert.match(readFileSync(path, 'utf8'), /remote history/);
  assert.throws(() => prepareHandoverTarget(remote, dir, dir, 'import', ''), /changed/);
});

test('REQ-AGENT-330: native Code installs only in the replacement context and opens the same file', async () => {
  const path = '/native/pi-shared.jsonl';
  let released = false;
  let installed = false;
  const result = await resumeAfterNativeTeardown({ async newSession({ withSession }) {
    assert.equal(installed, false);
    released = true;
    await withSession({ sessionManager: { getSessionFile: () => undefined }, async switchSession(file) {
      assert.equal(file, path);
      assert.equal(installed, true);
      return { cancelled: false };
    } });
    return { cancelled: false };
  } }, () => {
    assert.equal(released, true);
    installed = true;
    return { id: 'pi-shared', path };
  });
  assert.equal(result, true);
});

test('REQ-AGENT-330: a cancelled native release never installs the imported transcript', async () => {
  assert.equal(await resumeAfterNativeTeardown({ async newSession() { return { cancelled: true }; } }, () => {
    assert.fail('an unconfirmed native release cannot write a transcript');
  }), false);
});

for (const [label, local, expected] of [
  ['no saved match', undefined, 'import'],
  ['newer conversation with another session ID', { ...match([entry('weather', 40)], true, time(40)), id: 'pi-weather' }, 'import'],
  ['matching message already loaded', match([...repo.branch, entry('weather', 40)]), 'none'],
  ['matching message in an unloaded session', match(repo.branch, false), 'resume-local'],
  ['same ID has a newer retained range after repeated trims', match([entry('retained', 30)], true, time(28)), 'none'],
  ['unloaded match starts after the repo ends', match([entry('retained', 30)], false), 'resume-local'],
  ['weather, recap and clone after opening an older transcript', match([
    entry('weather', 30), entry('recap', 31), entry('clone', 32), entry('clone-result', 33, 'toolResult'),
  ], true, time(2)), 'replace-local'],
  ['same range boundary without the shared entry', match([entry('different', 10)], true, time(10)), 'replace-local'],
  ['newer tail but missing loaded baseline', match([entry('recap', 31), entry('clone', 32)]), 'replace-local'],
  ['tool results are not saved conversation messages', match([entry('tool', 45, 'toolResult')], false), 'replace-local'],
]) {
  test(`REQ-AGENT-330: Git handover chooses ${expected} for ${label}`, () => {
    assert.equal(decideTranscriptHandover(repo, local), expected);
  });
}

for (const answer of ['No', undefined, 'Yes']) {
  test(`REQ-AGENT-330: only explicit Yes authorizes transcript replacement (${answer ?? 'timeout'})`, async () => {
    const ui = { async select(question, options, { timeout }) {
      assert.match(question, /replace.*local transcript.*resume/i);
      assert.deepEqual(options, ['No', 'Yes']);
      assert.equal(timeout, 300_000);
      return answer;
    } };
    assert.equal(await confirmTranscriptHandover(ui, 'replace-local', 'example'), answer === 'Yes');
  });
}

test('REQ-AGENT-330: installed Pi SDK reopens overwritten same-ID history without persisting an intermediate session', async t => {
  const localSdk = fileURLToPath(new URL('../../preseed/agents/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js', import.meta.url));
  const imageSdk = '/opt/codeflare/pi-agent/npm/node_modules/@earendil-works/pi-coding-agent/dist/index.js';
  const sdk = existsSync(localSdk) ? localSdk : imageSdk;
  if (!existsSync(sdk)) return t.skip('requires packaged Pi SDK');
  const { createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager } = await import(pathToFileURL(sdk));
  const { createAssistantMessageEventStream } = await import(pathToFileURL(resolve(dirname(sdk), '../../pi-ai/dist/index.js')));
  const cwd = mkdtempSync(join(tmpdir(), 'pi-native-handover-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const agentDir = join(cwd, 'profile');
  const sessionDir = join(agentDir, 'sessions');
  mkdirSync(sessionDir, { recursive: true });
  const path = join(sessionDir, '2026-12-09T08-00-00-000Z_pi-shared.jsonl');
  const header = { type: 'session', id: repo.id, version: 3, cwd, timestamp: time(0) };
  const serialize = (id, content) => [header, { ...entry(id, 1), parentId: null,
    message: { role: 'user', content, timestamp: Date.now() } }].map(row => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(path, serialize('old-message', 'Old saved history'));
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), refreshOnCreate: false });
  await modelRuntime.setRuntimeApiKey('anthropic', 'synthetic-offline-handover');
  const model = modelRuntime.getModels('anthropic')[0];
  assert.ok(model);
  const runtime = await createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
    const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime });
    return { ...await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model }), services, diagnostics: services.diagnostics };
  }, { cwd, agentDir, sessionManager: SessionManager.open(path, sessionDir) });
  t.after(() => runtime.dispose());
  const actions = {
    newSession: runtime.newSession.bind(runtime), switchSession: runtime.switchSession.bind(runtime),
  };
  runtime.setRebindSession(session => session.bindExtensions({ mode: 'interactive', commandContextActions: actions }));
  let releases = 0;
  runtime.setBeforeSessionInvalidate(() => { releases++; });
  const { promise: streaming, resolve: streamStarted } = Promise.withResolvers();
  runtime.session.agent.streamFunction = (_model, _context, { signal }) => {
    const stream = createAssistantMessageEventStream();
    signal.addEventListener('abort', () => {
      const message = { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
        stopReason: 'aborted', timestamp: Date.now(), errorMessage: 'Fixture aborted', usage: { input: 0, output: 0,
          cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      stream.push({ type: 'error', reason: 'aborted', error: message });
      stream.end(message);
    }, { once: true });
    streamStarted(signal);
    return stream;
  };
  const held = runtime.session.prompt('Stay active until the native stop');
  void held.catch(() => {});
  const signal = await streaming;
  assert.equal(await resumeAfterNativeTeardown(actions, () => {
    assert.equal(releases, 1);
    assert.equal(signal.aborted, true);
    assert.equal(readFileSync(path, 'utf8').includes('Old saved history'), true);
    writeFileSync(path, serialize('received-message', 'Received saved history'));
    return { path };
  }), true);
  await held;
  assert.equal(runtime.session.sessionManager.getSessionId(), repo.id);
  assert.equal(runtime.session.sessionManager.getSessionFile(), path);
  assert.deepEqual(runtime.session.sessionManager.getBranch().filter(row => row.type === 'message').map(row => row.id), ['received-message']);
  assert.deepEqual(readdirSync(sessionDir), [path.split('/').at(-1)]);
});
