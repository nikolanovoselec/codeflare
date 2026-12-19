import type { ExtensionAPI, ModelRegistry } from '@earendil-works/pi-coding-agent';

async function refreshPublicCatalogs(registry: ModelRegistry, signal: AbortSignal, vibe: boolean) {
  // Only Pi's configured, credential-free overlays (e.g. pi.dev). Never run
  // extension discovery hooks, refresh OAuth, or query account-specific APIs.
  const registered = new Set(registry.getRegisteredProviderIds());
  const available = new Set(registry.getAvailable().map(model => model.provider));
  const providers = [...available].filter(id => !registered.has(id) && registry.getProvider(id)?.refreshModelsAuth === 'configured');
  if (!providers.length) return;
  if (vibe) {
    // Opening Vibe’s picker cancels in-flight discovery on its shared runtime.
    // Populate Pi’s own cache independently, then reread it without network I/O.
    const { ModelRuntime } = await import('@earendil-works/pi-coding-agent');
    const catalog = await ModelRuntime.create({ refreshOnCreate: false, signal });
    await catalog.refresh({ providers, allowNetwork: true, signal });
    if (signal.aborted) return;
  }
  await registry.refresh({ providers, allowNetwork: !vibe, signal });
}

export default function modelCatalog(pi: ExtensionAPI) {
  // Fast Start suppresses Pi's normal background refresh along with package
  // checks. Restore only catalog discovery, retaining Pi's cache freshness policy.
  if (process.env.FAST_CLI_START !== 'true' || process.env.PI_OFFLINE !== '1' || process.argv.includes('--offline')
    || process.env.CODEFLARE_OPERATOR_SESSION
    || (process.env.ENTERPRISE_MODE === 'active' && process.env.ENTERPRISE_PI_PERSONAL_PROVIDERS !== 'true')) return;

  const shutdown = new AbortController();
  pi.on('session_shutdown', () => shutdown.abort());
  pi.on('session_start', (event, ctx) => {
    const vibe = ctx.mode === 'rpc' && process.env.CODEFLARE_PI_WEB_DAEMON === '1' && !process.env.PI_WEB_OFFLINE;
    if (event.reason !== 'startup' || (ctx.mode !== 'tui' && !vibe) || pi.getAllTools().some(tool => tool.name === 'ask_parent')) return;
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(15_000)]);
    void refreshPublicCatalogs(ctx.modelRegistry, signal, vibe).catch(() => { /* Keep the local catalog, as on native startup. */ });
  });
}
