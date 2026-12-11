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
