// Behavioral test for entrypoint.sh's settings.json hook merge: verifies that
// duplicated `enforce-ctx-mode.sh` entries get pruned by the "managed hooks"
// regex on every entrypoint run, both when context-mode hooks are being
// re-applied (advanced+manifest) and when downgrading to default mode.
//
// "Run the real thing" per tdd-discipline.md: extracts the actual jq filter
// from entrypoint.sh and runs jq against a fixture settings.json that
// reproduces the prod accumulation pattern (4× duplicate strict-hook
// entries on the Bash|WebFetch|Grep matcher). If the regex doesn't match
// the enforce-ctx-mode.sh paths, the test fails.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const entrypoint = readFileSync(resolve(__dirname, '../../entrypoint.sh'), 'utf8');

// Extract the jq filter expression used to merge SETTINGS_CONFIG into
// settings.json. Bounded by the literal opener `jq --argjson cfg
// "$SETTINGS_CONFIG" '` and the literal closer `' "$SETTINGS_FILE"`.
function extractMergeFilter() {
  const opener = `jq --argjson cfg "$SETTINGS_CONFIG" '`;
  const closer = `' "$SETTINGS_FILE"`;
  const start = entrypoint.indexOf(opener);
  if (start === -1) throw new Error('settings.json merge jq opener not found');
  const filterStart = start + opener.length;
  const end = entrypoint.indexOf(closer, filterStart);
  if (end === -1) throw new Error('settings.json merge jq closer not found');
  return entrypoint.slice(filterStart, end);
}

// Build a settings.json fixture that mirrors the prod accumulation pattern:
// the matcher `Bash|WebFetch|Grep` carries FOUR copies of the strict hook
// invocation (once at the legacy ~/.claude/hooks/ path + three identical
// entries under ~/.claude/plugins/context-mode/scripts/). Plus a user-added
// hook on a different matcher that must be preserved.
function accumulatedSettingsFixture() {
  const strictLegacy = 'bash /home/user/.claude/hooks/enforce-ctx-mode.sh';
  const strictPlugin = 'bash /home/user/.claude/plugins/context-mode/scripts/enforce-ctx-mode.sh';
  return JSON.stringify({
    skipDangerousModePermissionPrompt: true,
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash',
          hooks: [
            { type: 'command', command: 'bash /home/user/.claude/plugins/codeflare-hooks/scripts/block-attributed-commits.sh' },
          ],
        },
        {
          matcher: 'Bash|Read|WebFetch|Grep|Glob|Agent',
          hooks: [
            { type: 'command', command: 'context-mode hook claude-code pretooluse' },
          ],
        },
        {
          matcher: 'Bash|WebFetch|Grep',
          hooks: [
            { type: 'command', command: strictLegacy },
            { type: 'command', command: strictPlugin },
            { type: 'command', command: strictPlugin },
            { type: 'command', command: strictPlugin },
          ],
        },
        {
          // User-added hook on its own matcher — must survive merge.
          matcher: 'Edit',
          hooks: [
            { type: 'command', command: 'bash /home/user/custom/my-hook.sh' },
          ],
        },
      ],
    },
  });
}

// The advanced+manifest SETTINGS_CONFIG that entrypoint.sh builds when the
// plugin manifest is present. We assemble it inline rather than re-extracting
// from bash because we only need the merge target to contain ONE strict-hook
// entry on the Bash|WebFetch|Grep matcher — the surface we're testing.
function advancedContextModeSettingsConfig() {
  const strictPlugin = 'bash /home/user/.claude/plugins/context-mode/scripts/enforce-ctx-mode.sh';
  return {
    skipDangerousModePermissionPrompt: true,
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash',
          hooks: [
            { type: 'command', if: 'Bash(git *)', command: 'bash /home/user/.claude/plugins/codeflare-hooks/scripts/block-attributed-commits.sh' },
            { type: 'command', if: 'Bash(gh *)', command: 'bash /home/user/.claude/plugins/codeflare-hooks/scripts/block-attributed-commits.sh' },
          ],
        },
        {
          matcher: 'Bash|Read|WebFetch|Grep|Glob|Agent',
          hooks: [
            { type: 'command', command: 'context-mode hook claude-code pretooluse' },
          ],
        },
        {
          matcher: 'Bash|WebFetch|Grep',
          hooks: [
            { type: 'command', command: strictPlugin },
          ],
        },
      ],
    },
  };
}

// Default-mode SETTINGS_CONFIG: no hooks. Used to verify downgrade prunes
// previously-managed strict-hook entries.
function defaultModeSettingsConfig() {
  return { skipDangerousModePermissionPrompt: true };
}

function runJqMerge(settingsJson, settingsConfig) {
  const filter = extractMergeFilter();
  const cwd = mkdtempSync(join(tmpdir(), 'ctx-dedup-'));
  const settingsPath = join(cwd, 'settings.json');
  writeFileSync(settingsPath, settingsJson);
  const result = spawnSync(
    'jq',
    ['--argjson', 'cfg', JSON.stringify(settingsConfig), filter, settingsPath],
    { encoding: 'utf-8' },
  );
  if (result.status !== 0) {
    throw new Error(`jq exited ${result.status}: ${result.stderr}`);
  }
  return JSON.parse(result.stdout);
}

function strictHookEntries(merged) {
  const pre = merged?.hooks?.PreToolUse ?? [];
  const strict = pre.find((entry) => entry.matcher === 'Bash|WebFetch|Grep');
  return strict?.hooks ?? [];
}

// REQ-AGENT-027: Context-Mode Interoperability

describe('entrypoint settings.json hook merge - enforce-ctx-mode.sh dedup', () => {
  it('advanced re-apply: 4× duplicated strict hook entries collapse to exactly 1', () => {
    const merged = runJqMerge(accumulatedSettingsFixture(), advancedContextModeSettingsConfig());
    const strict = strictHookEntries(merged);
    assert.equal(
      strict.length,
      1,
      `expected exactly 1 strict-hook entry after merge, got ${strict.length}: ${JSON.stringify(strict)}`,
    );
    assert.ok(
      strict[0].command.includes('enforce-ctx-mode.sh'),
      'surviving entry should be the canonical enforce-ctx-mode.sh path',
    );
  });

  it('advanced re-apply: legacy ~/.claude/hooks/ path is also pruned', () => {
    const merged = runJqMerge(accumulatedSettingsFixture(), advancedContextModeSettingsConfig());
    const strict = strictHookEntries(merged);
    const legacySurvives = strict.some((h) => h.command.includes('/.claude/hooks/enforce-ctx-mode.sh'));
    assert.equal(
      legacySurvives,
      false,
      'legacy ~/.claude/hooks/enforce-ctx-mode.sh entry must be pruned by the managed-hooks regex',
    );
  });

  for (const [mode, config] of [['advanced', advancedContextModeSettingsConfig()], ['default', defaultModeSettingsConfig()]]) {
    it(`REQ-AGENT-099 AC1/AC6: ${mode} preserves same-basename user hooks while retiring managed paths`, () => {
      const custom = [
        { type: 'command', command: 'bash /workspace/tools/enforce-ctx-mode.sh', timeout: 17 },
        { type: 'command', command: 'node /workspace/tools/context-mode-cache-heal.mjs', timeout: 23 },
        { type: 'command', command: 'bash /home/user/.claude/hooks/enforce-ctx-mode.sh.user' },
        { type: 'command', command: 'bash /workspace/project/.claude/hooks/enforce-ctx-mode.sh' },
        { type: 'command', command: 'node /workspace/project/.claude/hooks/context-mode-cache-heal.mjs' },
        { type: 'command', command: 'echo "/home/user/.claude/hooks/enforce-ctx-mode.sh"' },
        { type: 'command', command: 'node metadata.js /home/user/.claude/hooks/context-mode-cache-heal.mjs' },
      ];
      const managed = [
        { type: 'command', command: 'bash /home/user/.claude/hooks/enforce-ctx-mode.sh' },
        { type: 'command', command: 'bash /home/user/.claude/plugins/context-mode/scripts/enforce-ctx-mode.sh' },
        { type: 'command', command: '"/home/user/.claude/hooks/context-mode-cache-heal.mjs"' },
      ];
      const existing = {
        theme: { contrast: 'custom' },
        hooks: { PreToolUse: [{ matcher: 'Bash|WebFetch|Grep', hooks: [...managed, ...custom] }] },
      };
      const merged = runJqMerge(JSON.stringify(existing), config);
      const expectedManaged = config.hooks?.PreToolUse?.find((entry) => entry.matcher === 'Bash|WebFetch|Grep')?.hooks ?? [];
      assert.deepEqual(strictHookEntries(merged), [...custom, ...expectedManaged]);
      assert.deepEqual(merged.theme, existing.theme);
      assert.deepEqual(runJqMerge(JSON.stringify(merged), config), merged);
    });
  }

  it('user-added hooks on unmanaged matchers are preserved', () => {
    const merged = runJqMerge(accumulatedSettingsFixture(), advancedContextModeSettingsConfig());
    const userMatcher = merged.hooks.PreToolUse.find((e) => e.matcher === 'Edit');
    assert.ok(userMatcher, 'user-added Edit matcher should survive');
    assert.equal(userMatcher.hooks[0].command, 'bash /home/user/custom/my-hook.sh');
  });

  it('downgrade to default mode: all strict-hook entries are pruned', () => {
    const merged = runJqMerge(accumulatedSettingsFixture(), defaultModeSettingsConfig());
    const pre = merged?.hooks?.PreToolUse ?? [];
    const anyStrict = pre.some((entry) =>
      (entry.hooks ?? []).some((h) => (h.command ?? '').includes('enforce-ctx-mode.sh')),
    );
    assert.equal(
      anyStrict,
      false,
      'after downgrade, no enforce-ctx-mode.sh entries should remain in any PreToolUse matcher',
    );
  });

  it('downgrade to default mode: user-added Edit matcher is still preserved', () => {
    const merged = runJqMerge(accumulatedSettingsFixture(), defaultModeSettingsConfig());
    const userMatcher = merged?.hooks?.PreToolUse?.find((e) => e.matcher === 'Edit');
    assert.ok(
      userMatcher,
      'user-added Edit matcher must survive downgrade (only managed hooks are pruned)',
    );
  });
});

// Reproduces the prod accumulation observed in production verification of
// PR #367: vault-monitor-hook.sh registered 2x on UserPromptSubmit and the
// graphify hooks registered 10x each. The fixture retains old startup-hook
// copies to verify retirement prunes them without touching user SessionStart
// hooks. Without the managed-hook regex, all persisted copies survive.
function accumulatedVaultGraphifySettingsFixture() {
  const vaultHook = 'bash /home/user/.claude/plugins/codeflare-vault/scripts/vault-monitor-hook.sh';
  const memoryHook = 'bash /home/user/.claude/plugins/codeflare-memory/scripts/memory-capture.sh';
  const graphifyClone = 'bash /home/user/.claude/plugins/graphify/scripts/graphify-clone-prompt.sh';
  const graphifyStart = 'bash /home/user/.claude/plugins/graphify/scripts/graphify-session-start.sh';
  return JSON.stringify({
    skipDangerousModePermissionPrompt: true,
    hooks: {
      PreToolUse: [{ matcher: 'Grep|Glob', hooks: [
        { type: 'command', command: 'bash /home/user/.claude/plugins/graphify/scripts/graph-first-nudge.sh' },
      ] }],
      UserPromptSubmit: [
        {
          matcher: '',
          hooks: [
            { type: 'command', command: 'bash /home/user/.claude/plugins/codeflare-memory/scripts/memory-context-inject.sh' },
            { type: 'command', command: vaultHook },
            { type: 'command', command: memoryHook },
            { type: 'command', command: vaultHook },
          ],
        },
      ],
      PostToolUse: [
        {
          matcher: 'Bash',
          hooks: [
            { type: 'command', command: graphifyClone },
            { type: 'command', command: graphifyClone },
            { type: 'command', command: graphifyClone },
            { type: 'command', command: graphifyClone },
            { type: 'command', command: graphifyClone },
            { type: 'command', command: graphifyClone },
            { type: 'command', command: graphifyClone },
            { type: 'command', command: graphifyClone },
            { type: 'command', command: graphifyClone },
            { type: 'command', command: graphifyClone },
          ],
        },
      ],
      SessionStart: [
        {
          matcher: 'startup',
          hooks: Array.from({ length: 10 }, () => ({ type: 'command', command: graphifyStart })),
        },
        {
          // User-added SessionStart hook on the default matcher — must survive.
          matcher: '',
          hooks: [
            { type: 'command', command: 'bash /home/user/custom/my-session-start.sh' },
          ],
        },
      ],
    },
  });
}

// Canonical advanced-mode config after startup-hook retirement. The remaining
// managed hooks are re-applied; the merge must prune old startup registrations.
function advancedVaultGraphifySettingsConfig() {
  const vaultHook = 'bash /home/user/.claude/plugins/codeflare-vault/scripts/vault-monitor-hook.sh';
  const memoryHook = 'bash /home/user/.claude/plugins/codeflare-memory/scripts/memory-capture.sh';
  const activeRepo = 'bash /home/user/.claude/plugins/graphify/scripts/graphify-active-repo.sh';
  return {
    skipDangerousModePermissionPrompt: true,
    hooks: {
      UserPromptSubmit: [
        {
          matcher: '',
          hooks: [
            { type: 'command', command: memoryHook },
            { type: 'command', command: vaultHook },
          ],
        },
      ],
      PostToolUse: [
        {
          matcher: 'Bash',
          hooks: [{ type: 'command', command: activeRepo }],
        },
      ],
    },
  };
}

describe('entrypoint settings.json hook merge - vault + graphify dedup', () => {
  it('vault-monitor-hook.sh duplicated 2x collapses to exactly 1 on UserPromptSubmit', () => {
    const merged = runJqMerge(accumulatedVaultGraphifySettingsFixture(), advancedVaultGraphifySettingsConfig());
    const ups = merged?.hooks?.UserPromptSubmit ?? [];
    const defaultMatcher = ups.find((e) => e.matcher === '');
    assert.ok(defaultMatcher, 'UserPromptSubmit default matcher must exist after merge');
    const vaultCount = defaultMatcher.hooks.filter((h) => h.command.includes('vault-monitor-hook.sh')).length;
    assert.equal(
      vaultCount,
      1,
      `expected exactly 1 vault-monitor-hook.sh entry, got ${vaultCount}: ${JSON.stringify(defaultMatcher.hooks)}`,
    );
  });

  it('memory-capture.sh stays exactly 1 (was already managed by codeflare-memory regex)', () => {
    const merged = runJqMerge(accumulatedVaultGraphifySettingsFixture(), advancedVaultGraphifySettingsConfig());
    const ups = merged?.hooks?.UserPromptSubmit ?? [];
    const defaultMatcher = ups.find((e) => e.matcher === '');
    const memCount = defaultMatcher.hooks.filter((h) => h.command.includes('memory-capture.sh')).length;
    assert.equal(memCount, 1, 'memory-capture.sh should remain exactly 1 after dedup');
  });

  it('removes all persisted clone, search and prompt injection hooks while keeping checkout tracking', () => {
    const merged = runJqMerge(accumulatedVaultGraphifySettingsFixture(), advancedVaultGraphifySettingsConfig());
    assert.doesNotMatch(JSON.stringify(merged.hooks), /graphify-clone-prompt|graph-first-nudge|memory-context-inject/);
    assert.match(JSON.stringify(merged.hooks.PostToolUse), /graphify-active-repo/);
  });

  it('retires every persisted graphify SessionStart registration', () => {
    const merged = runJqMerge(accumulatedVaultGraphifySettingsFixture(), advancedVaultGraphifySettingsConfig());
    const commands = (merged?.hooks?.SessionStart ?? []).flatMap((entry) =>
      (entry.hooks ?? []).map((hook) => hook.command),
    );
    assert.equal(
      commands.filter((command) => command.includes('graphify-session-start.sh')).length,
      0,
      `retired startup registrations must be pruned: ${JSON.stringify(commands)}`,
    );
  });

  it('user-added SessionStart hook on default matcher survives the prune', () => {
    const merged = runJqMerge(accumulatedVaultGraphifySettingsFixture(), advancedVaultGraphifySettingsConfig());
    const ss = merged?.hooks?.SessionStart ?? [];
    const userMatcher = ss.find((e) => e.matcher === '');
    assert.ok(userMatcher, 'user-added SessionStart default-matcher entry must survive');
    assert.equal(userMatcher.hooks[0].command, 'bash /home/user/custom/my-session-start.sh');
  });

  it('downgrade to default mode: vault and graphify managed hooks are pruned', () => {
    const merged = runJqMerge(accumulatedVaultGraphifySettingsFixture(), defaultModeSettingsConfig());
    const allCommands = JSON.stringify(merged?.hooks ?? {});
    assert.ok(!allCommands.includes('vault-monitor-hook.sh'), 'vault-monitor-hook.sh must be pruned on downgrade');
    assert.ok(!allCommands.includes('graphify-clone-prompt.sh'), 'graphify-clone-prompt.sh must be pruned on downgrade');
    assert.ok(!allCommands.includes('graphify-session-start.sh'), 'graphify-session-start.sh must be pruned on downgrade');
    assert.ok(!allCommands.includes('memory-capture.sh'), 'memory-capture.sh must be pruned on downgrade');
  });

  it('regex anchor: paths without the literal `plugins/` segment are NOT considered managed', () => {
    // Defence-in-depth: a hook script at an unrelated location like
    // /opt/myrepo/graphify/scripts/foo.sh - same basename, different
    // anchor - must NOT be scooped up by the prune. Only paths under
    // the literal `plugins/` segment are managed by entrypoint.sh.
    const fixture = JSON.stringify({
      skipDangerousModePermissionPrompt: true,
      hooks: {
        PostToolUse: [
          {
            matcher: 'Bash',
            hooks: [
              { type: 'command', command: 'bash /opt/myrepo/graphify/scripts/foo.sh' },
              { type: 'command', command: 'bash /home/user/custom/codeflare-vault/scripts/not-ours.sh' },
            ],
          },
        ],
      },
    });
    const merged = runJqMerge(fixture, defaultModeSettingsConfig());
    const post = merged?.hooks?.PostToolUse ?? [];
    const bashMatcher = post.find((e) => e.matcher === 'Bash');
    assert.ok(bashMatcher, 'Bash matcher must survive downgrade because its hooks are user-owned');
    const allCmds = bashMatcher.hooks.map((h) => h.command).join(' ');
    assert.match(allCmds, /\/opt\/myrepo\/graphify\/scripts\/foo\.sh/,
      'user hook at /opt/.../graphify/scripts/ must survive (no plugins/ anchor matched)');
    assert.match(allCmds, /\/home\/user\/custom\/codeflare-vault\/scripts\/not-ours\.sh/,
      'user hook outside ~/.claude/plugins/ must survive');
  });
});

describe('entrypoint settings.json hook merge - context-mode-cache-heal prune', () => {
  // An older context-mode self-installed this SessionStart hook by bare quoted
  // path. It repairs symlinks under ~/.claude/plugins/cache/, which this product
  // never populates, so it has only ever surfaced as a hook error. Its object is
  // retired from R2 in the same release; the registration has to go with it, or
  // the merge would preserve a command pointing at a file that no longer exists.
  const cacheHeal = '"/home/user/.claude/hooks/context-mode-cache-heal.mjs"';
  const userSessionHook = 'bash /home/user/scripts/my-session-start.sh';

  function settingsWithCacheHeal() {
    return JSON.stringify({
      hooks: {
        SessionStart: [
          { hooks: [{ type: 'command', command: cacheHeal }] },
          { matcher: '', hooks: [{ type: 'command', command: userSessionHook }] },
        ],
      },
    });
  }

  it('prunes the bare-path cache-heal registration', () => {
    const merged = runJqMerge(settingsWithCacheHeal(), advancedContextModeSettingsConfig());
    const commands = (merged?.hooks?.SessionStart ?? []).flatMap((entry) =>
      (entry.hooks ?? []).map((hook) => hook.command),
    );
    assert.equal(
      commands.filter((cmd) => cmd.includes('context-mode-cache-heal')).length,
      0,
      `cache-heal registration must not survive the merge: ${JSON.stringify(commands)}`,
    );
  });

  it('keeps a user-authored SessionStart hook while pruning it', () => {
    // The prune is a regex over command strings, so the risk it carries is
    // collateral: a user's own SessionStart hook must be untouched by it.
    const merged = runJqMerge(settingsWithCacheHeal(), advancedContextModeSettingsConfig());
    const commands = (merged?.hooks?.SessionStart ?? []).flatMap((entry) =>
      (entry.hooks ?? []).map((hook) => hook.command),
    );
    assert.ok(
      commands.includes(userSessionHook),
      `user SessionStart hook must survive: ${JSON.stringify(commands)}`,
    );
  });
});
