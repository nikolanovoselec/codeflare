import { writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

// Both the packaged PR fixture and the shadow preflight serve this checkout.
export const client = new URL('../../image/pi-web/node_modules/@jmfederico/pi-web/dist/client/', import.meta.url);
export const chromePlugin = new URL('../../image/pi-web/codeflare-chrome/browser/', import.meta.url);

export async function reportQualification(checks) {
  const { version } = JSON.parse(await readFile(new URL('../../package.json', client), 'utf8'));
  writeSync(3, JSON.stringify({ version, checks }));
}

export class FixtureTimeout extends Error {}

// A fresh Chromium may recover before the fixture has started. Once the
// fixture begins, failures must stay visible and must not be retried.
export async function startStockFixture(run, close, counters) {
  const isStartupStall = () => counters.documentRequests === 1 && counters.moduleRequests === 0 && !counters.resultReported;
  try {
    return await run(1);
  } catch (error) {
    if (!(error instanceof FixtureTimeout) || !isStartupStall() || !await close() || !isStartupStall()) throw error;
    console.warn(`${error.message}\nRetrying stock fixture startup once with a fresh Chromium profile.`);
    return run(2);
  }
}
