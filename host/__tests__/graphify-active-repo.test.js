// REQ-AGENT-245 AC1: the PostToolUse active-repo hook writes
// the agent's current repo root to ~/.cache/codeflare-hooks/graphify-active-cwd
// across all matcher shapes (Bash, Edit/Write/Read/NotebookEdit,
// mcp__context-mode__ctx_execute / _file / batch). Resolution walks up
// from the candidate dir to the nearest ancestor that is a checkout (.git).
// Sentinel is only rewritten on change.
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, utimesSync, statSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOOK = resolve(
  __dirname,
  '../../preseed/agents/claude/plugins/graphify/scripts/graphify-active-repo.sh'
);

// Isolate checkout hints and any unintended graph access from the real HOME.
function hermeticEnv(sentinelDir, extra = {}) {
  return {
    ...process.env,
    HOME: sentinelDir,
    GRAPHIFY_SENTINEL_DIR: sentinelDir,
    GRAPHIFY_GLOBAL_MANIFEST: join(sentinelDir, 'absent-manifest.json'),
    PATH: '/usr/bin:/bin',
    ...extra,
  };
}

function runHook(input, sentinelDir) {
  const result = spawnSync('bash', [HOOK], {
    input: JSON.stringify(input),
    encoding: 'utf-8',
    env: hermeticEnv(sentinelDir),
  });
  return {
    stdout: result.stdout.trim(),
    stderr: result.stderr,
    status: result.status,
  };
}

// Same isolation, plus an overridden $HOME so the vault guard can be
// exercised against a temporary vault instead of the real one.
function runHookWithHome(input, sentinelDir, home) {
  return spawnSync('bash', [HOOK], {
    input: JSON.stringify(input),
    encoding: 'utf-8',
    env: hermeticEnv(sentinelDir, { HOME: home }),
  });
}

function sentinel(sentinelDir) {
  const p = join(sentinelDir, 'graphify-active-cwd');
  return existsSync(p) ? readFileSync(p, 'utf-8').trim() : null;
}

function makeRepo(parent, name) {
  const repo = join(parent, name);
  mkdirSync(join(repo, '.git'), { recursive: true });
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  return repo;
}

describe('graphify-active-repo.sh / REQ-VAULT-004 (unified global graph merges vault + active repos)', () => {
  let baseTmp, sentinelDir, workspace;

  before(() => {
    baseTmp = mkdtempSync(join(tmpdir(), 'gf-active-'));
  });

  after(() => {
    // rmSync removes symlinks as links (does NOT follow them), so the
    // per-test symHome is unlinked without recursing into realHome.
    // realHome is itself a subtree under baseTmp and gets removed
    // independently on the same pass. `force: true` swallows ENOENT
    // for anything an individual test already cleaned up.
    rmSync(baseTmp, { recursive: true, force: true });
  });

  beforeEach(() => {
    sentinelDir = mkdtempSync(join(baseTmp, 'sentinel-'));
    workspace = mkdtempSync(join(baseTmp, 'ws-'));
  });

  it('Bash shape: writes session cwd when it is inside a repo', () => {
    const repoA = makeRepo(workspace, 'repo-a');
    const { status } = runHook(
      { tool_name: 'Bash', cwd: repoA, tool_input: { command: 'ls' } },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoA);
  });

  it('Edit shape: walks up from file_path to the repo root', () => {
    const repoA = makeRepo(workspace, 'repo-a');
    mkdirSync(join(repoA, 'src', 'sub'), { recursive: true });
    const { status } = runHook(
      {
        tool_name: 'Edit',
        tool_input: { file_path: join(repoA, 'src', 'sub', 'deep.py') },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoA);
  });

  it('Write and Read shapes also resolve via file_path', () => {
    const repoA = makeRepo(workspace, 'repo-a');
    runHook(
      { tool_name: 'Write', tool_input: { file_path: join(repoA, 'new.py') } },
      sentinelDir
    );
    assert.equal(sentinel(sentinelDir), repoA);

    const sentinelDir2 = mkdtempSync(join(baseTmp, 'sentinel2-'));
    runHook(
      { tool_name: 'Read', tool_input: { file_path: join(repoA, 'new.py') } },
      sentinelDir2
    );
    assert.equal(sentinel(sentinelDir2), repoA);
  });

  it('NotebookEdit shape: notebook_path is consulted instead of file_path', () => {
    const repoA = makeRepo(workspace, 'repo-a');
    const { status } = runHook(
      {
        tool_name: 'NotebookEdit',
        tool_input: { notebook_path: join(repoA, 'notebook.ipynb') },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoA);
  });

  it('ctx_execute shape: cd inside shell code resolves relative to session cwd', () => {
    const repoB = makeRepo(workspace, 'repo-b');
    const { status } = runHook(
      {
        tool_name: 'mcp__context-mode__ctx_execute',
        cwd: workspace,
        tool_input: { language: 'shell', code: 'cd repo-b && ls' },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoB);
  });

  it('ctx_execute shape: absolute cd path is honoured', () => {
    const repoB = makeRepo(workspace, 'repo-b');
    const { status } = runHook(
      {
        tool_name: 'mcp__context-mode__ctx_execute',
        cwd: workspace,
        tool_input: { language: 'shell', code: `cd ${repoB} && ls` },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoB);
  });

  it('ctx_execute shape: quoted path with spaces is parsed correctly', () => {
    const spacesRepo = makeRepo(workspace, 'repo with spaces');
    const { status } = runHook(
      {
        tool_name: 'mcp__context-mode__ctx_execute',
        cwd: workspace,
        tool_input: { language: 'shell', code: 'cd "repo with spaces" && ls' },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), spacesRepo);
  });

  it('ctx_batch_execute shape: iterates commands[] for cd targets', () => {
    const repoB = makeRepo(workspace, 'repo-b');
    const { status } = runHook(
      {
        tool_name: 'mcp__context-mode__ctx_batch_execute',
        cwd: workspace,
        tool_input: {
          commands: [
            { label: 'first', command: 'echo hi' },
            { label: 'switch', command: `cd ${repoB} && ls` },
          ],
        },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoB);
  });

  it('ctx_batch shape: iterates commands[] for cd targets', () => {
    const repoB = makeRepo(workspace, 'repo-b');
    const { status } = runHook(
      {
        tool_name: 'mcp__context-mode__ctx_batch',
        cwd: workspace,
        tool_input: {
          commands: [
            'echo hi',
            `cd ${repoB} && ls`,
          ],
        },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoB);
  });

  it('ctx_execute_file shape: same parsing as ctx_execute', () => {
    const repoB = makeRepo(workspace, 'repo-b');
    const { status } = runHook(
      {
        tool_name: 'mcp__context-mode__ctx_execute_file',
        cwd: workspace,
        tool_input: { language: 'shell', code: 'cd repo-b' },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoB);
  });

  it('git clone with flags: positional target dir is extracted', () => {
    const repoD = makeRepo(workspace, 'repo-d');
    const { status } = runHook(
      {
        tool_name: 'Bash',
        cwd: workspace,
        tool_input: {
          command: 'git clone --depth 1 -b main https://example.com/foo.git repo-d',
        },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoD);
  });

  it('gh repo clone with explicit target dir is detected', () => {
    const repoE = makeRepo(workspace, 'repo-e');
    const { status } = runHook(
      {
        tool_name: 'Bash',
        cwd: workspace,
        tool_input: { command: 'gh repo clone owner/foo repo-e' },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoE);
  });

  it('git clone URL with no explicit target: falls back to session cwd if not a repo', () => {
    // session cwd is workspace (not a repo), so no sentinel write
    const { status } = runHook(
      {
        tool_name: 'Bash',
        cwd: workspace,
        tool_input: { command: 'git clone https://example.com/foo.git' },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), null);
  });

  it('cwd not under any repo: no sentinel written', () => {
    const { status } = runHook(
      { tool_name: 'Bash', cwd: workspace, tool_input: { command: 'ls' } },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), null);
  });

  it('unknown tool: exits 0 without touching sentinel', () => {
    const repoA = makeRepo(workspace, 'repo-a');
    // pre-populate the sentinel
    mkdirSync(sentinelDir, { recursive: true });
    writeFileSync(join(sentinelDir, 'graphify-active-cwd'), repoA + '\n');

    const { status } = runHook(
      { tool_name: 'SomeOtherTool', cwd: repoA, tool_input: {} },
      sentinelDir
    );
    assert.equal(status, 0);
    // unchanged
    assert.equal(sentinel(sentinelDir), repoA);
  });

  it('sentinel only rewritten on change (idempotent)', () => {
    const repoA = makeRepo(workspace, 'repo-a');
    runHook(
      { tool_name: 'Bash', cwd: repoA, tool_input: { command: 'ls' } },
      sentinelDir
    );
    const sentinelPath = join(sentinelDir, 'graphify-active-cwd');

    // Backdate the file so a subsequent rewrite would visibly change mtime
    const past = new Date(Date.now() - 60_000);
    utimesSync(sentinelPath, past, past);
    const backdated = statSync(sentinelPath).mtimeMs;

    runHook(
      { tool_name: 'Bash', cwd: repoA, tool_input: { command: 'ls again' } },
      sentinelDir
    );
    const afterMtime = statSync(sentinelPath).mtimeMs;
    assert.equal(afterMtime, backdated, 'sentinel must NOT be rewritten when value unchanged');
  });

  it('repo switch: sentinel is rewritten with the new repo root', () => {
    const repoA = makeRepo(workspace, 'repo-a');
    const repoB = makeRepo(workspace, 'repo-b');
    runHook(
      { tool_name: 'Bash', cwd: repoA, tool_input: { command: 'ls' } },
      sentinelDir
    );
    assert.equal(sentinel(sentinelDir), repoA);
    runHook(
      { tool_name: 'Bash', cwd: repoB, tool_input: { command: 'ls' } },
      sentinelDir
    );
    assert.equal(sentinel(sentinelDir), repoB);
  });

  // A checkout is identified by .git and nothing else. graphify-out/ used to
  // count as a repo-root marker too, which let any directory holding graph
  // output mint a repo tag from its basename. Because that tag is what the
  // reconcile adds and removes, a stray graphify-out/ beside the clones was
  // enough to evict the real repo from the global graph.
  it('a bare graphify-out/ directory is NOT a repo root', () => {
    const repoX = join(workspace, 'repo-x');
    mkdirSync(join(repoX, 'graphify-out'), { recursive: true });
    writeFileSync(join(repoX, 'graphify-out', 'graph.json'), '{"nodes":[]}');
    const { status } = runHook(
      { tool_name: 'Bash', cwd: repoX, tool_input: { command: 'ls' } },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), null, 'graph output alone must not resolve as an active repo');
  });

  it('a worktree .git file counts as a repo root, not just a .git directory', () => {
    const worktree = join(workspace, 'wt');
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, '.git'), 'gitdir: /elsewhere/.git/worktrees/wt\n');
    const { status } = runHook(
      { tool_name: 'Bash', cwd: worktree, tool_input: { command: 'ls' } },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), worktree);
  });

  it('cd inside echo string is NOT a false positive', () => {
    const repoB = makeRepo(workspace, 'repo-b');
    // Real cd is to repo-b, but there is also an echo with "cd elsewhere"
    const { status } = runHook(
      {
        tool_name: 'mcp__context-mode__ctx_execute',
        cwd: workspace,
        tool_input: {
          language: 'shell',
          // The echo's cd should be skipped; the real cd is to repo-b
          code: 'echo "cd /tmp/elsewhere" && cd repo-b',
        },
      },
      sentinelDir
    );
    assert.equal(status, 0);
    assert.equal(sentinel(sentinelDir), repoB);
  });

  // Vault is never an active repository, even if it is Git-initialized.
  it('vault skip: candidate at $HOME/Vault exits without sentinel write', () => {
    const fakeHome = mkdtempSync(join(baseTmp, 'home-'));
    const vault = join(fakeHome, 'Vault');
    mkdirSync(join(vault, 'graphify-out'), { recursive: true });
    mkdirSync(join(vault, 'notes'));
    mkdirSync(join(vault, '.git'));
    writeFileSync(join(vault, 'graphify-out', 'graph.json'), '{"nodes":[]}');

    const result = runHookWithHome(
      { tool_name: 'Read', tool_input: { file_path: join(vault, 'notes', 'foo.md') } },
      sentinelDir,
      fakeHome
    );
    assert.equal(result.status, 0);
    assert.equal(sentinel(sentinelDir), null, 'vault must not be written to the active-repo sentinel');
  });

  it('vault skip: a tool call inside the vault does NOT clobber the active repo sentinel', () => {
    const fakeHome = mkdtempSync(join(baseTmp, 'home-'));
    const vault = join(fakeHome, 'Vault');
    mkdirSync(join(vault, 'graphify-out'), { recursive: true });
    mkdirSync(join(vault, 'notes'));
    mkdirSync(join(vault, '.git'));
    writeFileSync(join(vault, 'graphify-out', 'graph.json'), '{"nodes":[]}');

    const repoA = makeRepo(workspace, 'repo-a');
    // Prime the sentinel with repoA via a normal call
    runHook(
      { tool_name: 'Bash', cwd: repoA, tool_input: { command: 'ls' } },
      sentinelDir
    );
    assert.equal(sentinel(sentinelDir), repoA);

    // Now simulate a tool call inside the vault (capture sonnet etc).
    // The hook must NOT rewrite the sentinel away from repoA.
    const result = runHookWithHome(
      { tool_name: 'Read', tool_input: { file_path: join(vault, 'raw', 'sessions', 'x.md') } },
      sentinelDir,
      fakeHome
    );
    assert.equal(result.status, 0);
    assert.equal(sentinel(sentinelDir), repoA, 'active repo must remain unchanged by a vault tool call');
  });

  // Regression: when $HOME is itself a symlink (or otherwise non-canonical),
  // the raw string `$HOME/Vault` does NOT match the canonicalized
  // REPO path. The production hook handles this via two guards (canonicalize
  // $HOME, OR basename match). Because the script hardcodes `Vault`
  // as the literal in BOTH branches, a test that uses the same literal
  // cannot isolate one branch from the other - both fire on a vault under
  // a symlinked $HOME. We therefore keep one union test for that case
  // (asserts the skip happens; doesn't claim to isolate which branch
  // caught it) AND one outside-$HOME test where only the basename branch
  // can possibly match (legitimate isolation for that branch).
  it('vault skip: symlinked $HOME (union of canonicalization + basename guards)', () => {
    const realHome = mkdtempSync(join(baseTmp, 'real-home-'));
    // randomUUID() under the already-unique `baseTmp`: no syscalls, no
    // TOCTOU window between rm and symlink, no millisecond-collision risk.
    const symHome = join(baseTmp, `sym-home-${randomUUID()}`);
    symlinkSync(realHome, symHome);
    const vault = join(realHome, 'Vault');
    mkdirSync(join(vault, 'graphify-out'), { recursive: true });
    mkdirSync(join(vault, 'notes'));
    mkdirSync(join(vault, '.git'));
    writeFileSync(join(vault, 'graphify-out', 'graph.json'), '{"nodes":[]}');

    const result = runHookWithHome(
      { tool_name: 'Read', tool_input: { file_path: join(symHome, 'Vault', 'notes', 'foo.md') } },
      sentinelDir,
      symHome
    );
    assert.equal(result.status, 0);
    assert.equal(
      sentinel(sentinelDir),
      null,
      'symlinked HOME must still trigger the vault skip; raw-string compare would miss this',
    );
  });

  it('vault skip: basename fallback catches a vault reached from outside $HOME', () => {
    // Counter-test: vault lives OUTSIDE $HOME (so the canonicalized-$HOME
    // equality compare does NOT match), but is named `Vault`. The
    // basename fallback is the only guard that can fire here. Reverting
    // only the basename branch would leave this test red.
    const realHome = mkdtempSync(join(baseTmp, 'real-home-bn-'));
    const outsideVaultParent = mkdtempSync(join(baseTmp, 'outside-'));
    const vault = join(outsideVaultParent, 'Vault');
    mkdirSync(join(vault, 'graphify-out'), { recursive: true });
    mkdirSync(join(vault, 'notes'));
    mkdirSync(join(vault, '.git'));
    writeFileSync(join(vault, 'graphify-out', 'graph.json'), '{"nodes":[]}');

    const result = runHookWithHome(
      { tool_name: 'Read', tool_input: { file_path: join(vault, 'notes', 'foo.md') } },
      sentinelDir,
      realHome
    );
    assert.equal(result.status, 0);
    assert.equal(
      sentinel(sentinelDir),
      null,
      'a vault directory outside $HOME but named `Vault` must trigger the basename-fallback skip',
    );
  });

  it('REQ-VAULT-004 AC4: ordinary tools, clone and branch switches track only the checkout path', () => {
    const repo = makeRepo(workspace, 'active');
    const bin = mkdtempSync(join(baseTmp, 'bin-'));
    const graph = join(repo, 'graphify-out', 'graph.json');
    mkdirSync(dirname(graph));
    writeFileSync(graph, '{"nodes":[]}');
    const manifest = join(sentinelDir, 'manifest.json');
    writeFileSync(manifest, '{"repos":{"old":{}}}');
    const access = join(bin, 'unexpected');
    for (const name of ['stat', 'graphify', 'flock', 'sha256sum']) {
      writeFileSync(join(bin, name), `#!/bin/sh
case "$*" in *graphify-out*|*global.lock*|*global*) echo "$*" >> "${access}"; exit 1 ;; esac
exec /usr/bin/${name} "$@"
`, { mode: 0o755 });
    }
    for (const event of [
      { tool_name: 'Bash', cwd: workspace, tool_input: { command: 'git clone owner/repo active' } },
      { tool_name: 'Bash', cwd: repo, tool_input: { command: 'git switch other' } },
      { tool_name: 'Read', cwd: workspace, tool_input: { file_path: join(repo, 'src.js') } },
      { tool_name: 'Edit', cwd: workspace, tool_input: { file_path: join(repo, 'src.js') } },
      { tool_name: 'Write', cwd: workspace, tool_input: { file_path: join(repo, 'src.js') } },
      { tool_name: 'mcp__context-mode__ctx_execute', cwd: workspace, tool_input: { code: 'cd active && ls' } },
    ]) {
      if (event.tool_input.command === 'git switch other') writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/other\n');
      const result = spawnSync('bash', [HOOK], { input: JSON.stringify(event), encoding: 'utf8',
        env: hermeticEnv(sentinelDir, { GRAPHIFY_GLOBAL_MANIFEST: manifest, PATH: `${bin}:/usr/bin:/bin` }) });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, '');
      assert.equal(readFileSync(join(sentinelDir, 'graphify-active-cwd'), 'utf8'), `${repo}\n`);
      assert.equal(existsSync(access), false, existsSync(access) && readFileSync(access, 'utf8'));
      assert.equal(existsSync(join(sentinelDir, 'graphify-active-state')), false);
    }
  });
});
