import { fileURLToPath, URL } from 'node:url';
import { afterAll, beforeEach } from 'vitest';
import { unstable_startWorker } from 'wrangler';
import { registerNativeDispatcherCases } from './flue-native-cases';

type FixtureWorker = Awaited<ReturnType<typeof unstable_startWorker>>;

/** Each test file owns a separate workerd; every owned case still resets it. */
export function registerFlueShard(index: number) {
  let worker: FixtureWorker | undefined;
  async function disposeWorker() {
    if (!worker) return;
    await worker.dispose();
  }
  async function startWorker() {
    // Pinned unstable_dev ignores experimental.watch; this API honors dev.watch.
    worker = await unstable_startWorker({
      entrypoint: fileURLToPath(new URL('./loader-worker.ts', import.meta.url)),
      config: fileURLToPath(new URL('./wrangler.toml', import.meta.url)),
      dev: {
        remote: false, server: { hostname: '127.0.0.1', port: 0 }, inspector: { port: 0 },
        persist: false, logLevel: 'error', watch: false,
      },
    });
    await worker.ready;
  }
  afterAll(async () => {
    await disposeWorker();
  });

  beforeEach(async () => { await disposeWorker(); await startWorker(); }, 60_000);
  registerNativeDispatcherCases(index, async init =>
    await worker!.fetch(new URL('/brief', 'http://placeholder'), init) as unknown as Response);
}
