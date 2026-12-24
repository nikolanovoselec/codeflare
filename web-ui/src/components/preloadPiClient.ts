// Warm the private HTTP cache without executing the app in the dashboard.
// No session ID, attachment or document is needed for these build-only bytes.
export async function preloadPiClient() {
  try {
    const response = await fetch('/api/pi-client/manifest.json', { redirect: 'error', cache: 'no-store' });
    if (!response.ok) return;
    const { version, modules } = await response.json();
    if (!/^[a-f0-9]{64}$/.test(version) || !Array.isArray(modules) || modules.length > 11) return;
    await Promise.allSettled(modules.map(async path => {
      if (typeof path !== 'string' || !path.startsWith(`/api/pi-client/${version}/`)
        || !/^\/api\/pi-client\/[a-f0-9]{64}\/(?:assets|pi-web-dependencies(?:\/icu(?:\/@formatjs)?)?)\/[\w.-]+\.js$/.test(path)) return;
      const script = await fetch(path, { redirect: 'error', credentials: 'same-origin' });
      if (script.ok) await script.arrayBuffer();
    }));
  } catch { /* The scoped document is authoritative during rollout. */ }
}
