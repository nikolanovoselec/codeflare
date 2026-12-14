import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const nativeHandle = 'cf-native-99c2c827-dd91-4093-b181-918a1c773944';
export const authorizedRoutes = ['bedrock_opus', nativeHandle];
export const nativeLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const siblingProvider = { api: 'openai-completions', baseUrl: 'https://example.invalid/v1', apiKey: 'fixture-only', models: [{ id: 'unrelated', name: 'Unrelated' }] };

// Only the unrelated system CA operations are stubbed; startup initialization and
// Pi file generation remain the production shell. No system filesystem writes.
export const systemTrustIsolation = `
cp() {
  if [ "$1" = "/etc/cloudflare/certs/cloudflare-containers-ca.crt" ] && [ "$2" = "/usr/local/share/ca-certificates/cloudflare-containers-ca.crt" ]; then return 0; fi
  command cp "$@"
}
update-ca-certificates() { :; }
`;

export function extractPiCleanup(entrypoint) {
  const start = entrypoint.indexOf('    # Managed Pi cleanup:');
  const end = entrypoint.indexOf('    # End managed Pi cleanup.', start);
  if (start < 0 || end < 0) throw new Error('Pi cleanup markers not found');
  return entrypoint.slice(start, end);
}

export function extractEnterpriseBlock(entrypoint) {
  const caSetup = entrypoint.indexOf('\nCF_CA_SRC=');
  const terminalLaunch = entrypoint.indexOf('\nif [ "${CODEFLARE_OPERATOR_SESSION:-}" != true ]; then\n    rm -f -- "$CODEFLARE_RUNTIME_ROOT/services/workspace-ready"', caSetup);
  const section = entrypoint.indexOf('# Gated strictly on ENTERPRISE_MODE=active');
  const start = entrypoint.indexOf('if [ "${ENTERPRISE_MODE:-}" = "active" ]; then', section);
  const end = entrypoint.indexOf('\nfi\n\n# --- TLS: trust the Cloudflare containers CA for NON-ENTERPRISE OAuth sessions ---', start);
  if (caSetup < 0 || terminalLaunch < 0 || section < 0 || start < 0 || end < 0) throw new Error('Enterprise startup markers not found');
  // Load the real CA setup but isolate routing fixtures from the host's mount.
  // The mounted-CA path has its own terminal inheritance tests.
  return [entrypoint.slice(caSetup, terminalLaunch), 'CF_CA_SRC="$USER_HOME/.fixture-unmounted-ca"',
    entrypoint.slice(start, end + '\nfi\n'.length)].join('\n');
}

// Run the real outer startup boundary, including environment initialization, against
// restored files. No agent is launched and no provider/network request is made.
export function enterpriseStartup({ reasoning, personalProviders, piDefaultSource, settings, settingsBytes, settingsLink, shellSetup = "", auth, levels = { bedrock_opus: [], [nativeHandle]: nativeLevels } } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'enterprise-pi-startup-'));
  const agentDir = join(home, '.pi/agent');
  mkdirSync(agentDir, { recursive: true });
  const modelsPath = join(agentDir, 'models.json');
  const settingsPath = join(agentDir, 'settings.json');
  writeFileSync(modelsPath, JSON.stringify({ providers: {
    'codeflare-gateway': { api: 'openai-completions', baseUrl: 'https://api.openai.com/v1', apiKey: 'codeflare-enterprise',
      models: ['general_usage', 'development'].map((id) => ({ id, name: id, reasoning: true })) },
    'unrelated-provider': siblingProvider,
  } }));
  if (settingsLink) symlinkSync(settingsLink, settingsPath);
  else if (settings !== null) writeFileSync(settingsPath, settingsBytes ?? JSON.stringify(settings ?? { defaultProvider: 'codeflare-gateway', defaultModel: 'development', defaultThinkingLevel: 'high', theme: 'dark' }));
  if (auth !== undefined) writeFileSync(join(agentDir, 'auth.json'), JSON.stringify(auth), { mode: 0o600 });
  const entrypoint = readFileSync(new URL('../../entrypoint.sh', import.meta.url), 'utf8');
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USER_HOME: home, CODEFLARE_RUNTIME_ROOT: home,
    ENTERPRISE_MODE: 'active', ENTERPRISE_ROUTE_CATALOG: JSON.stringify(authorizedRoutes),
    ENTERPRISE_DEFAULT_ROUTE: 'bedrock_opus', ENTERPRISE_ROUTE_REASONING_LEVELS: JSON.stringify(levels),
    ENTERPRISE_ROUTE_CONTEXT_WINDOWS: JSON.stringify({ bedrock_opus: 1048576, [nativeHandle]: 200000 }),
    ENTERPRISE_MODEL_DISPLAY_NAMES: JSON.stringify({ [nativeHandle]: 'bedrock-opus-5' }),
    ...(personalProviders !== undefined && { ENTERPRISE_PI_PERSONAL_PROVIDERS: String(personalProviders) }),
    ...(piDefaultSource !== undefined && { ENTERPRISE_PI_DEFAULT_SOURCE: piDefaultSource }),
    ...(reasoning !== undefined && { ENTERPRISE_DEFAULT_REASONING: reasoning }),
  };
  const result = spawnSync('bash', ['-c', `set -euo pipefail\n${systemTrustIsolation}\n${shellSetup}\n${extractEnterpriseBlock(entrypoint)}`], { encoding: 'utf8', env });
  return { home, agentDir, modelsPath, settingsPath, result,
    readModels: () => JSON.parse(readFileSync(modelsPath, 'utf8')),
    readSettings: () => JSON.parse(readFileSync(settingsPath, 'utf8')),
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}
