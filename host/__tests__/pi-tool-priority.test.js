import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { getPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { patchPiToolPriority as prepare } from '../../scripts/patch-pi-tool-priority.mjs';
import { patchPiSubagentsNotifications } from '../../scripts/patch-pi-subagents-notifications.mjs';

// Host CI has the pristine lock-matched installation. Local sessions can also
// qualify repeat preparation on a disposable copy of the prewarmed image.
const pinned = fileURLToPath(new URL('../../preseed/agents/pi/node_modules', import.meta.url));
const deps = existsSync(pinned) ? pinned : '/opt/codeflare/pi-agent/npm/node_modules';
function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'pi-tool-priority-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(deps, join(root, 'node_modules'), 'dir');
  return root;
}

function fixture(t) {
  const root = sandbox(t);
  const sdk = join(root, 'sdk');
  const installed = join(deps, '@earendil-works/pi-coding-agent');
  for (const file of ['package.json', 'dist']) cpSync(join(installed, file), join(sdk, file), { recursive: true });
  if (existsSync(join(installed, 'node_modules'))) symlinkSync(join(installed, 'node_modules'), join(sdk, 'node_modules'), 'dir');
  return { root, sdk };
}

test('Hermes live indexing lowers only the Linux worker thread, never the Pi process leader', async t => {
  const root = sandbox(t);
  const owner = getPriority(0);
  const handlers = join(root, 'handlers');
  mkdirSync(handlers);
  symlinkSync(join(deps, 'pi-hermes-memory/src/store'), join(root, 'store'), 'dir');
  cpSync(new URL('../../scripts/hermes-live-index-worker.mjs', import.meta.url), join(handlers, 'codeflare-live-index-worker.mjs'));
  const workerUrl = pathToFileURL(join(handlers, 'codeflare-live-index-worker.mjs'));
  const probe = `import '${workerUrl}';
    import { parentPort } from 'node:worker_threads';
    import { getPriority } from 'node:os';
    parentPort.postMessage(getPriority(0));`;
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(probe)), {
    workerData: 'codeflare-warm-jiti', env: { ...process.env, TMPDIR: root, JITI_FS_CACHE: '0' },
  });
  t.after(() => worker.terminate());
  const priority = await new Promise((resolve, reject) => worker.once('error', reject).once('message', resolve));
  assert.equal(priority, 19);
  assert.equal(getPriority(0), owner);
  assert.equal(getPriority(process.pid), owner);
});

test('tool priority admission refuses changed SDK bytes before preparing any other target', t => {
  const { sdk } = fixture(t);
  const shell = join(sdk, 'dist/core/tools/bash.js');
  const exec = join(sdk, 'dist/core/exec.js');
  const upstream = readFileSync(exec);
  const targets = [exec, shell, join(sdk, 'dist/core/tools/find.js'), join(sdk, 'dist/core/tools/grep.js')];
  const snapshot = () => targets.map(path => readFileSync(path));
  for (const target of targets) {
    const original = readFileSync(target);
    writeFileSync(target, original + '\n// unexpected drift\n');
    const before = snapshot();
    assert.throws(() => prepare(sdk), /SDK source drift/);
    assert.deepEqual(snapshot(), before);
    writeFileSync(target, original);
  }
  prepare(sdk);
  const prepared = readFileSync(shell);
  // A prewarmed image can already contain the complete patch. Only an
  // upstream copy (including Host CI) can model a partially restored SDK.
  if (readFileSync(exec).equals(upstream)) return;
  writeFileSync(exec, upstream);
  assert.throws(() => prepare(sdk), /Partial/);
  assert.deepEqual(readFileSync(shell), prepared);
  assert.deepEqual(readFileSync(exec), upstream);
});

test('SDK and bundled Pi isolate shell and extension exec priorities across concurrent and resumed subagents', async t => {
  const { root, sdk } = fixture(t);
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(() => {
    if (agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = agentDir;
  });
  mkdirSync(join(root, 'bin'));
  for (const name of ['fd', 'rg']) {
    writeFileSync(join(root, 'bin', name), '#!/bin/sh\n/usr/bin/nice > "$0.nice"\n', { mode: 0o755 });
  }
  const parent = getPriority(0);
  const agents = join(root, 'agents');
  cpSync(join(deps, '@gotgenes/pi-subagents'), agents, { recursive: true });
  patchPiSubagentsNotifications(agents);
  prepare(sdk);
  prepare(sdk);
  const jiti = createRequire(join(sdk, 'package.json'))('jiti').createJiti(import.meta.url, { fsCache: false });
  const { Subagent } = await jiti.import(join(agents, 'src/lifecycle/subagent.ts'));
  for (const entry of ['dist/index.js', 'dist/bundle/index.js']) {
    const {
      createBashToolDefinition, createLocalBashOperations, DefaultResourceLoader, createFindToolDefinition, createGrepToolDefinition,
    } = await import(pathToFileURL(join(sdk, entry)));
    let pi;
    const loader = new DefaultResourceLoader({ cwd: root, agentDir: root, noSkills: true, noThemes: true,
      noPromptTemplates: true, noContextFiles: true, extensionFactories: [api => { pi = api; }] });
    await loader.reload();
    const guarded = createBashToolDefinition(root, { spawnHook(context) {
      if (context.command !== 'printf ok') throw new Error('denied');
      return context;
    } });
    assert.equal((await guarded.execute('allowed', { command: 'printf ok' })).structuredContent.output, 'ok');
    await assert.rejects(guarded.execute('blocked', { command: 'printf ok; exit 0' }), /denied/);
    const bash = createLocalBashOperations();
    const literal = '$(not-a-command); * "quoted"';
    async function probe(target) {
      const expected = Math.max(parent, target);
      let output = '';
      const shell = await bash.exec(`printf '%s:' '${literal}' && /usr/bin/nice; exit 23`, root, {
        onData: data => { output += data; },
      });
      assert.equal(shell.exitCode, 23);
      assert.equal(output.trim(), `${literal}:${expected}`, entry);
      const result = await pi.exec('/bin/sh', ['-c', 'echo "$(/usr/bin/nice) $1"; exit 7', 'probe', literal]);
      assert.equal(result.code, 7, result.stderr);
      assert.equal(result.stdout.trim(), `${expected} ${literal}`, entry);
      if (target === 15) {
        await createFindToolDefinition(root).execute('find', { pattern: '*' });
        await createGrepToolDefinition(root).execute('grep', { pattern: 'fixture' });
        for (const name of ['fd', 'rg']) {
          assert.equal(Number(readFileSync(join(root, 'bin', `${name}.nice`), 'utf8')), expected);
        }
      }
      assert.equal(getPriority(0), parent);
    }
    function start(type, isBackground, target) {
      const agent = new Subagent({ id: type, type, isBackground, execution: {
        prompt: String(target), createSubagentSession: async () => {
          await probe(target);
          return { subscribe: () => () => {}, runTurnLoop: async prompt => {
            await probe(Number(prompt));
            return { responseText: 'ok', turnBudget: { phase: 'complete' } };
          } };
        },
      } });
      agent.start();
      return agent;
    }
    const runs = [start('Explore', true, 15), start('general-purpose', false, 5),
      ...['memory-capture', 'vault-extract', 'transcript-trim'].map(type => start(type, true, 19))];
    await Promise.all([probe(5), ...runs.map(run => run.promise)]);
    for (const run of runs) assert.equal(run.status, 'completed', run.error);
    await Promise.all([runs[0].resume('5', { background: false }), runs[1].resume('15', { background: true })]);
    for (const run of runs) assert.equal(run.status, 'completed', run.error);
    const cancelled = await pi.exec(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeout: 50 });
    assert.equal(cancelled.killed, true);
    assert.notEqual(cancelled.code, 0);
    assert.equal(getPriority(0), parent);
  }
});
