import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from '../__fixtures__/workflow-yaml.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'container-image.yml'), 'utf8');
const startMarker = '      - name: Compute image input hash\n';
const endMarker = '\n      - name: Log in to Docker Hub';
const start = workflow.indexOf(startMarker);
const end = workflow.indexOf(endMarker, start);
assert.notEqual(start, -1, 'compute-image-hash step must exist');
assert.notEqual(end, -1, 'compute-image-hash step boundary must exist');
const step = workflow.slice(start + startMarker.length, end);
const runMarker = '        run: |\n';
const runStart = step.indexOf(runMarker);
assert.notEqual(runStart, -1, 'compute-image-hash step must use a shell body');
const hashScript = step.slice(runStart + runMarker.length)
  .split('\n')
  .map((line) => line.startsWith('          ') ? line.slice(10) : line)
  .join('\n');

const root = mkdtempSync(join(tmpdir(), 'container-image-hash-'));
after(() => rmSync(root, { recursive: true, force: true }));

function write(relative, content = `${relative}\n`) {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function commit(message) {
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', message], { cwd: root, stdio: 'ignore' });
}

const bin = join(root, 'bin');
write('bin/date', `#!/bin/sh
case "$*" in
  *%G-W%V*) printf '%s\\n' '2026-W31' ;;
  *) printf '%s\\n' '2026-07-30' ;;
esac
`);
chmodSync(join(bin, 'date'), 0o755);

function imageHashResult(cwd = root, codingAgents = 'claude-code,codex,copilot,antigravity,opencode,pi') {
  const output = join(root, 'github-output');
  writeFileSync(output, '');
  execFileSync('bash', ['-euo', 'pipefail', '-c', hashScript], {
    cwd,
    env: {
      ...process.env,
      GITHUB_OUTPUT: output,
      RAW_CODING_AGENTS: codingAgents,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
    },
    stdio: 'pipe',
  });
  const values = Object.fromEntries(readFileSync(output, 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split('=', 2)));
  return { tag: values.tag, noReuse: values.no_reuse };
}

it('selects Pi qualification for shared Host and container lifecycle changes', () => {
  const workflow = parse(readFileSync(join(ROOT, '.github/workflows/test.yml'), 'utf8'));
  const filter = workflow.jobs.changes.steps.find(step => step.id === 'filter');
  const patterns = parse(filter.with.filters).pi.flat();
  const selectsPi = path => patterns.some(pattern => matchesGlob(path, pattern));

  for (const path of [
    'host/src/server.ts',
    'host/src/request-router.ts',
    'host/package-lock.json',
    'src/container/index.ts',
    'src/container/container-lifecycle.ts',
    'src/container/session-shutdown-queue.ts',
    'src/routes/container/lifecycle.ts',
    'src/routes/session/shutdown.ts',
    'scripts/ci/smoke-pi-web-services.mjs',
    'scripts/pi-session-preview.mjs',
    'scripts/patch-pi-tool-priority.mjs',
    'scripts/patch-pi-goal-review-control.mjs',
    'scripts/patch-pi-plan-mode-tool-policy.mjs',
    'scripts/patch-pi-todo-loop-default-pause.mjs',
    'scripts/patch-rpiv-advisor-picker.mjs',
    'scripts/patch-rpiv-todo-completion.mjs',
  ]) assert.ok(selectsPi(path), `${path} must select Pi qualification`);
  assert.equal(selectsPi('host/__tests__/unrelated-host.test.js'), false);
  assert.equal(selectsPi('README.md'), false);
});

describe('deployment container image input hash', () => {
  it('ignores host test-only changes but changes for host production inputs', () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'ci@example.invalid'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'CI'], { cwd: root });

    // The workflow hashes committed blobs; exercise the real COPY inventory in the fixture repo.
    write('Dockerfile', readFileSync(join(ROOT, 'Dockerfile'), 'utf8'));
    const checkInputs = [
      'package-lock.json', 'web-ui/package-lock.json', 'image/oxlint/package-lock.json', 'image/safe-checks/provision.mjs',
      'host/__tests__/safe-local-check-image.test.js', 'host/__tests__/basic-image-tooling.test.js',
    ];
    for (const path of [
      ...checkInputs,
      '.github/workflows/container-image.yml',
      '.github/workflow-tool-pins.json',
      'scripts/ci/workflow-tool-pins.mjs',
      'scripts/ci/actionlint-input.mjs',
      'scripts/operator-package/private-build.mjs',
      'scripts/operator-package/compiler.mjs',
      '.dockerignore',
      '.trivyignore',
      'entrypoint.sh',
      'transcript-retention.mjs',
      'scripts/compact-session-captures.mjs',
      'scripts/query_graph.py',
      'scripts/rclone-conflict-cleanup.sh',
      'scripts/browser-run-attach.mjs',
      'scripts/merge-pi-mcp-portals.mjs',
      'scripts/qualify-pi-mcp.mjs',
      'host/__tests__/pi-mcp-stock.test.js',
      'host/__tests__/graphify-image.test.js',
      'host/__fixtures__/pi-mcp-extension-server.mjs',
      'host/package.json',
      'host/package-lock.json',
      'host/tsconfig.json',
      'host/src/index.ts',
      'image/herdr/config.toml',
      'openvscode/runtime.txt',
      'preseed/runtime.txt',
      'scripts/browser-ide-ui-state.py',
      'scripts/browser-ide-extensions.py',
      'scripts/materialize-agent-seed.mjs',
      'scripts/restore-operator-attachments.mjs',
      'scripts/materialize-operator-inputs.mjs',
      'scripts/patch-impeccable-engine.py',
      'scripts/ci/impeccable-engine.py',
      'scripts/patch-rclone-bisync.py',
      'scripts/prepare-rclone-s3-fixture.py',
      'scripts/ci/rclone-bookkeeping_test.go',
      'scripts/ci/rclone-hermes-empty_test.go',
      'scripts/patch-context-mode-bundles.mjs',
      'scripts/qualify-context-mode.mjs',
      'scripts/patch-chrome-devtools-timeouts.mjs',
      'scripts/patch-pi-hermes-live-index.mjs',
      'scripts/patch-pi-smart-compact-repair.mjs',
      'scripts/hermes-live-index.mjs',
      'scripts/hermes-live-index-worker.mjs',
      'scripts/patch-pi-goal-review-control.mjs',
      'scripts/patch-pi-plan-mode-tool-policy.mjs',
      'scripts/patch-pi-todo-loop-default-pause.mjs',
      'scripts/patch-pi-native-model-display.mjs',
      'scripts/pi-session-preview.mjs',
      'scripts/patch-pi-tool-priority.mjs',
      'scripts/patch-pi-subagents-notifications.mjs',
      'scripts/patch-rpiv-host-peers.mjs',
      'scripts/patch-rpiv-advisor-picker.mjs',
      'scripts/patch-rpiv-todo-completion.mjs',
      'scripts/patch-rpiv-question-timeout.mjs',
      'scripts/rpiv-question-timeout.mjs',
      'scripts/verify-pi-lockstep.mjs',
      'scripts/verify-pi-prompt.mjs',
      'scripts/pi-prompt-contract.mjs',
      'scripts/ci/coding-agent-selection-core.mjs',
      'scripts/ci/coding-agent-selection.mjs',
      'scripts/ci/prune-npm-platform-artifacts.mjs',
      'scripts/ci/prune-selected-npm-tools.sh',
      'scripts/ci/share-claude-native.mjs',
      'scripts/ci/smoke-openvscode-sidebar-image.mjs',
      'scripts/ci/smoke-pi-web-handoff.mjs',
      'scripts/ci/diagnose-pi-web-startup.mjs',
      'scripts/ci/pi-web-boot-stages.mjs',
      'scripts/ci/validate-trivy-result.mjs',
      'scripts/ci/image-size-inventory.mjs',
      'scripts/ci/image-size-manifest.mjs',
      'src/lib/agent-seed.generated.ts',
    ]) write(path);
    for (const file of ['coding-agent-selection-core.mjs', 'coding-agent-selection.mjs']) {
      write(
        `scripts/ci/${file}`,
        readFileSync(join(ROOT, 'scripts/ci', file), 'utf8'),
      );
    }
    write('.github/workflow-tool-pins.json', JSON.stringify({ trivy: { version: '0.70.0' } }));
    commit('fixture');
    const baseline = imageHashResult();
    assert.match(baseline.tag ?? '', /^in-[a-f0-9]{16}$/);
    assert.equal(baseline.noReuse, '0', 'the real Dockerfile must remain fully covered');
    assert.notEqual(
      imageHashResult(root, 'claude-code,codex,pi').tag,
      baseline.tag,
      'different installed-agent sets must never reuse the same image',
    );
    assert.equal(
      imageHashResult(root, 'pi, claude-code,codex').tag,
      imageHashResult(root, 'claude-code,codex,pi').tag,
      'equivalent selections must canonicalize to one image identity',
    );

    write('host/__tests__/container-image-input-hash.test.js', 'test only\n');
    commit('test-only change');
    assert.equal(imageHashResult().tag, baseline.tag);

    write('host/src/index.ts', 'production change\n');
    commit('production change');
    const productionTag = imageHashResult().tag;
    assert.notEqual(productionTag, baseline.tag);

    write('transcript-retention.mjs', 'retention change\n');
    commit('retention script change');
    const retentionTag = imageHashResult().tag;
    assert.notEqual(retentionTag, productionTag);

    write('scripts/compact-session-captures.mjs', 'compactor change\n');
    commit('compactor script change');
    const compactorTag = imageHashResult().tag;
    assert.notEqual(compactorTag, retentionTag);

    write('scripts/query_graph.py', 'query scope change\n');
    commit('query scope change');
    const queryTag = imageHashResult().tag;
    assert.notEqual(queryTag, compactorTag);

    write('scripts/materialize-operator-inputs.mjs', 'approved input mapping change\n');
    commit('approved input mapping change');
    const materializerTag = imageHashResult().tag;
    assert.notEqual(materializerTag, queryTag);

    write('scripts/rclone-conflict-cleanup.sh', 'bounded cleanup change\n');
    commit('conflict cleanup change');
    const cleanupTag = imageHashResult().tag;
    assert.notEqual(cleanupTag, materializerTag);

    write('scripts/browser-run-attach.mjs', 'attach launcher change\n');
    commit('attach launcher change');
    const launcherTag = imageHashResult().tag;
    assert.notEqual(launcherTag, cleanupTag);

    write('scripts/merge-pi-mcp-portals.mjs', 'portal configuration change\n');
    commit('portal configuration change');
    const portalTag = imageHashResult().tag;
    assert.notEqual(portalTag, launcherTag);

    let qualifierTag = portalTag;
    for (const file of [
      'scripts/qualify-context-mode.mjs',
      'scripts/qualify-pi-mcp.mjs',
      'host/__tests__/pi-mcp-stock.test.js',
      'host/__tests__/graphify-image.test.js',
      'host/__fixtures__/pi-mcp-extension-server.mjs',
      'scripts/ci/smoke-pi-web-handoff.mjs',
      'scripts/ci/diagnose-pi-web-startup.mjs',
      'scripts/ci/pi-web-boot-stages.mjs',
    ]) {
      write(file, 'image qualification change\n');
      commit('image qualification change');
      const changed = imageHashResult().tag;
      assert.notEqual(changed, qualifierTag, `qualification input ${file} must invalidate reuse`);
      qualifierTag = changed;
    }

    write(
      'scripts/ci/coding-agent-selection-core.mjs',
      `${readFileSync(join(root, 'scripts/ci/coding-agent-selection-core.mjs'), 'utf8')}\n// selection core change\n`,
    );
    commit('selection core change');
    const selectionCoreTag = imageHashResult().tag;
    assert.notEqual(selectionCoreTag, qualifierTag);

    write('scripts/verify-pi-lockstep.mjs', 'image script change\n');
    commit('image script change');
    const scriptTag = imageHashResult().tag;
    assert.notEqual(scriptTag, selectionCoreTag);

    write('scripts/patch-pi-goal-review-control.mjs', 'Goal policy patch change\n');
    commit('Goal patch change');
    const goalPatchTag = imageHashResult().tag;
    assert.notEqual(goalPatchTag, scriptTag);

    write('scripts/patch-pi-smart-compact-repair.mjs', 'Smart Compact repair patch change\n');
    commit('Smart Compact patch change');
    const smartCompactPatchTag = imageHashResult().tag;
    assert.notEqual(smartCompactPatchTag, goalPatchTag, 'changing the Smart Compact patch must invalidate image reuse');

    write('scripts/patch-pi-plan-mode-tool-policy.mjs', 'Plan Mode policy patch change\n');
    commit('Plan Mode patch change');
    const planPatchTag = imageHashResult().tag;
    assert.notEqual(planPatchTag, smartCompactPatchTag);

    write('scripts/patch-pi-todo-loop-default-pause.mjs', 'Todo Loop default pause change\n');
    commit('Todo Loop default pause change');
    const todoLoopPatchTag = imageHashResult().tag;
    assert.notEqual(todoLoopPatchTag, planPatchTag, 'changing Todo Loop default pause must invalidate image reuse');

    write('scripts/patch-pi-subagents-notifications.mjs', 'Native notification delivery changed\n');
    commit('notification delivery change');
    const notificationPatchTag = imageHashResult().tag;
    assert.notEqual(notificationPatchTag, todoLoopPatchTag, 'changing native delivery must invalidate image reuse');

    write('scripts/patch-rpiv-host-peers.mjs', 'RPIV compatibility correction changed\n');
    commit('RPIV peer correction change');
    const rpivPatchTag = imageHashResult().tag;
    assert.notEqual(rpivPatchTag, notificationPatchTag, 'changing RPIV compatibility must invalidate image reuse');

    write('scripts/ci/prune-npm-platform-artifacts.mjs', 'pruning change\n');
    commit('pruning change');
    const pruningTag = imageHashResult().tag;
    assert.notEqual(pruningTag, rpivPatchTag);

    write('scripts/ci/prune-selected-npm-tools.sh', 'selected npm prune change\n');
    commit('selected npm prune change');
    const selectedPruningTag = imageHashResult().tag;
    assert.notEqual(selectedPruningTag, pruningTag);

    write('scripts/ci/share-claude-native.mjs', 'native payload sharing change\n');
    commit('native payload sharing change');
    const sharingTag = imageHashResult().tag;
    assert.notEqual(sharingTag, selectedPruningTag, 'native payload sharing changes invalidate image reuse');

    write('.github/workflows/container-image.yml', 'deployment smoke change\n');
    commit('deployment workflow change');
    assert.notEqual(imageHashResult().tag, sharingTag);

    for (const path of [...checkInputs, 'scripts/operator-package/private-build.mjs', 'scripts/operator-package/compiler.mjs',
      'scripts/ci/actionlint-input.mjs', 'scripts/patch-impeccable-engine.py', 'scripts/ci/impeccable-engine.py', 'scripts/prepare-rclone-s3-fixture.py']) {
      const before = imageHashResult().tag;
      write(path, 'image input change\n');
      commit(`change ${path}`);
      assert.notEqual(imageHashResult().tag, before, path);
    }

    const beforeChromePatch = imageHashResult().tag;
    write('scripts/patch-chrome-devtools-timeouts.mjs', 'Chrome timeout profile change\n');
    commit('Chrome timeout patch change');
    assert.notEqual(imageHashResult().tag, beforeChromePatch,
      'changing the Chrome timeout profile must invalidate image reuse');

    for (const path of ['scripts/patch-rpiv-question-timeout.mjs', 'scripts/rpiv-question-timeout.mjs', 'scripts/patch-rpiv-advisor-picker.mjs', 'scripts/patch-rpiv-todo-completion.mjs']) {
      const before = imageHashResult().tag;
      write(path, 'RPIV compatibility change\n');
      commit(`change ${path}`);
      assert.notEqual(imageHashResult().tag, before,
        'changing an RPIV compatibility input must invalidate image reuse');
    }

    // Scanner selection and its interpretation are part of the retained qualification identity.
    const beforeScanner = imageHashResult().tag;
    write('.github/workflow-tool-pins.json', JSON.stringify({ trivy: { version: '0.70.1' } }));
    commit('scanner pin change');
    const scannerTag = imageHashResult().tag;
    assert.notEqual(scannerTag, beforeScanner, 'a new scanner cannot reuse qualification from the previous scanner');
    assert.equal(imageHashResult().noReuse, '0', 'known scanner changes use the normal qualified image path');
    write('scripts/ci/workflow-tool-pins.mjs', 'export const scannerPinContract = 2;\n');
    commit('scanner interpretation change');
    assert.notEqual(imageHashResult().tag, scannerTag, 'scanner interpretation changes invalidate retained qualification');

    write('Dockerfile', `${readFileSync(join(root, 'Dockerfile'), 'utf8')}COPY host/__tests__/ /tmp/tests/\n`);
    commit('uncovered copy source');
    assert.equal(imageHashResult().noReuse, '1');
  });
});
