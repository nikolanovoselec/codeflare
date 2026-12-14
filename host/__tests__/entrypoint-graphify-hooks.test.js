// Execute the Claude settings assembly; inspect only the resulting hook registrations.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const entrypoint = readFileSync(resolve(__dirname, '../../entrypoint.sh'), 'utf8');

// Extract the entire advanced-mode SETTINGS_CONFIG assembly block, from
// `if [ "${SESSION_MODE:-default}" = "advanced" ]; then` through the
// validating `if ! printf '%s' "$SETTINGS_CONFIG" | jq empty` guard, so
// the harness exercises the real merge chain (codeflare-memory + ctx +
// graphify) rather than the graphify slice alone.
function extractAdvancedSettingsBlock() {
  // The SETTINGS_CONFIG assembly is the advanced-mode guard immediately
  // preceding the unique "Hardening: validate SETTINGS_CONFIG" marker. Anchor
  // on that marker and search backwards, so other advanced-mode guards added
  // earlier in entrypoint.sh (e.g. the vault rclone-filter gate) are not picked
  // up by mistake.
  const validateMarker = entrypoint.indexOf("Hardening: validate SETTINGS_CONFIG");
  if (validateMarker === -1) throw new Error('SETTINGS_CONFIG validate marker not found');
  const start = entrypoint.lastIndexOf('if [ "${SESSION_MODE:-default}" = "advanced" ]; then', validateMarker);
  if (start === -1) throw new Error('advanced-mode SETTINGS_CONFIG block start not found');
  const fiIdx = entrypoint.indexOf('\nfi\n', validateMarker);
  if (fiIdx === -1) throw new Error('advanced-mode block fi-terminator not found');
  return entrypoint.slice(start, fiIdx + 4);
}

function buildHarness(cwd, { sessionMode, graphifyManifest, ctxManifest }) {
  const userHome = join(cwd, 'user-home');
  const pluginDir = join(userHome, '.claude', 'plugins');
  mkdirSync(pluginDir, { recursive: true });

  const graphifyManifestPath = join(pluginDir, 'graphify', '.claude-plugin', 'plugin.json');
  if (graphifyManifest) {
    mkdirSync(dirname(graphifyManifestPath), { recursive: true });
    writeFileSync(graphifyManifestPath, JSON.stringify({ name: 'graphify', version: '0.7.19' }));
  }
  const ctxManifestPath = join(pluginDir, 'context-mode', '.claude-plugin', 'plugin.json');
  if (ctxManifest) {
    mkdirSync(dirname(ctxManifestPath), { recursive: true });
    writeFileSync(ctxManifestPath, JSON.stringify({ name: 'context-mode', version: '1.0.118' }));
  }

  const block = extractAdvancedSettingsBlock();

  const script = `
set -e
SESSION_MODE="${sessionMode}"
USER_HOME="${userHome}"
PLUGIN_DIR="${pluginDir}"
GRAPHIFY_MANIFEST="${graphifyManifestPath}"
CONTEXT_MODE_MANIFEST="${ctxManifestPath}"
CONTEXT_MODE_VERSION="1.0.118"
${block}
echo "SETTINGS_CONFIG_BEGIN"
printf '%s' "$SETTINGS_CONFIG"
echo
echo "SETTINGS_CONFIG_END"
`;

  const result = spawnSync('bash', ['-c', script], { encoding: 'utf-8' });
  if (result.status !== 0) {
    throw new Error(`harness bash exited ${result.status}: ${result.stderr}`);
  }
  const match = result.stdout.match(/SETTINGS_CONFIG_BEGIN\n([\s\S]*?)\nSETTINGS_CONFIG_END/);
  if (!match) throw new Error(`SETTINGS_CONFIG envelope not found in stdout:\n${result.stdout}`);
  const settings = JSON.parse(match[1]);
  return { settings, pluginDir };
}

describe('entrypoint graphify hooks (advanced session mode)', () => {
  let baseTmp;
  before(() => {
    baseTmp = mkdtempSync(join(tmpdir(), 'gf-hooks-'));
  });

  after(() => rmSync(baseTmp, { recursive: true, force: true }));
  for (const sessionMode of ['advanced', 'default']) {
    for (const ctxManifest of [false, true]) {
      it(`REQ-AGENT-091: ${sessionMode}, context-mode=${ctxManifest}: no automatic graph or memory injection hooks`, () => {
        const cwd = mkdtempSync(join(baseTmp, 'settings-'));
        const { settings } = buildHarness(cwd, { sessionMode, graphifyManifest: true, ctxManifest });
        const hooks = settings.hooks ?? {};
        assert.doesNotMatch(JSON.stringify(hooks), /graph-first-nudge|graphify-clone-prompt|graphify-session-start|memory-context-inject/);
        assert.equal(settings.skipDangerousModePermissionPrompt, true);
        if (sessionMode === 'default') {
          assert.doesNotMatch(JSON.stringify(hooks), /graphify-active-repo/);
          return;
        }
        const tracked = hooks.PostToolUse.filter(group => group.hooks.some(hook => hook.command.includes('graphify-active-repo.sh')));
        for (const tool of ['Bash', 'Edit', 'Write', 'Read', 'NotebookEdit', 'mcp__context-mode__ctx_execute', 'mcp__context-mode__ctx_batch']) {
          assert.ok(tracked.some(({ matcher }) => new RegExp(matcher).test(tool)), `missing checkout bookkeeping on ${tool}`);
        }
        assert.match(JSON.stringify(hooks.PostToolUse), /git-push-review-reminder/);
        if (ctxManifest) assert.match(JSON.stringify(hooks.PostToolUse), /context-mode hook claude-code posttooluse/);
      });
    }
  }
  it('no plugin manifest: no checkout hook', () => {
    const { settings } = buildHarness(baseTmp, { sessionMode: 'advanced', graphifyManifest: false, ctxManifest: false });
    assert.doesNotMatch(JSON.stringify(settings.hooks), /graphify-active-repo/);
  });
});
