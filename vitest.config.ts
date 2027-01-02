import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { NODE_SUITE_FILES } from './vitest.node-suite.mjs';
import { loadWorkerSeed } from './scripts/ci/load-worker-seed.mjs';
import { testDispatcherOAuth } from './scripts/dispatcher-oauth.mjs';

const workersShard = process.env.NAME?.startsWith('backend-shard-');

export const CLOUDFLARE_TEST_OPTIONS = {
  /**
   * Workers pool mock hoisting (TQ-ST3):
   * Tests run inside the Cloudflare Workers runtime via miniflare.
   * vi.mock() calls are hoisted to the top of the module by Vite's transform,
   * but the Workers pool evaluates modules differently from Node.js.
   *
   * IMPORTANT: Always place vi.mock() at module level BEFORE any imports
   * that depend on the mocked modules. vi.hoisted(() => ...) can be used
   * to define shared mutable state that vi.mock() factories reference.
   */
  miniflare: {
    bindings: { LOG_LEVEL: 'silent' },
    ...(workersShard && {
      modulesRules: [{ type: 'ESModule' as const, include: ['**/src/lib/*.worker-seed.mjs'], fallthrough: true }],
    }),
    compatibilityFlags: [
      // Pi MCP re-exports its unused stdio transport. Match the deployed
      // Worker's April compatibility date: imports resolve, spawning is unsupported.
      'enable_nodejs_child_process_module',
      'enable_nodejs_tty_module',
      'enable_nodejs_fs_module',
      'enable_nodejs_http_modules',
      'enable_nodejs_perf_hooks_module',
      // Required by the Vitest runner — explicit so the pool doesn't
      // auto-inject (and log [vpw:debug] noise) on every test file.
      'enable_nodejs_v8_module',
      'enable_nodejs_process_v2',
      'increase_websocket_message_size',
      // The production compatibility date predates the workerd #6020 fix.
      // Check for unhandled rejections after promise adoption has settled.
      'unhandled_rejection_after_microtask_checkpoint',
    ],
  },
};

// The plugin's `containers: false` option is not valid for Wrangler projects.
// Keep relative paths, DO bindings and migrations identical without building
// the workspace image in every test shard or changing interactive development.
let testConfigPath: string | undefined;
function workerPoolOptions() {
  if (!testConfigPath) {
    const path = fileURLToPath(new URL(`./wrangler.vitest-${randomUUID()}.toml`, import.meta.url));
    const source = readFileSync(new URL('./wrangler.toml', import.meta.url), 'utf8');
    writeFileSync(path, `${source}\n[dev]\nenable_containers = false\n`, { flag: 'wx' });
    process.once('exit', () => rmSync(path, { force: true }));
    testConfigPath = path;
  }
  return { ...CLOUDFLARE_TEST_OPTIONS, wrangler: { configPath: testConfigPath } };
}

export default defineConfig({
  plugins: [
    workersShard && {
      name: 'compact-worker-seed',
      enforce: 'pre',
      load: (id: string) => loadWorkerSeed(id),
    },
    testDispatcherOAuth(),
    cloudflareTest(workerPoolOptions),
  ],
  test: {
    // Only run backend tests - web-ui tests are run separately with their own vitest config
    slowTestThreshold: 5000,
    testTimeout: 30000,
    hookTimeout: 30000,
    // Keep Workers logs on native output, not buffered per-test console RPC.
    // This retains logging; the separate Node-suite configuration is unchanged.
    disableConsoleIntercept: true,
    include: ['src/**/*.test.ts'],
    exclude: [
      'web-ui/**',
      // Pi-extension tests need node:child_process/node:fs and kill workerd at
      // collection — they run under plain Node via vitest.node.config.ts.
      ...NODE_SUITE_FILES,
    ],
    // Run the Workers pool across several workers. @cloudflare/vitest-pool-workers
    // crashes workerd at pool teardown ("Worker exited unexpectedly") AFTER every
    // test passes — the documented WebSockets + Durable Objects under per-file
    // storage-isolation limitation (known-issues#websockets). Serializing to one
    // worker never fixed that (the crash is a teardown, not a concurrency, bug);
    // it only cost wall clock, so the pool is parallel again and the crash stays
    // tolerated by the fingerprinted guard in scripts/ci/check-vitest-report.mjs
    // (which still fails on any real failure, and on any file collecting zero tests).
    // Cloudflare's other documented knob, --no-isolate, remains unusable: isolate:false
    // crashes workerd during *collection* (0 tests run) on pool-workers 0.16.14 AND
    // 0.16.16 — both verified in CI 2026-06-16 — so per-file isolation stays.
    //
    // Each worker is a full workerd + miniflare instance, so memory rather than
    // core count is the binding constraint: cap at 4 however large the runner is.
    maxWorkers: Math.max(1, Math.min(4, availableParallelism() - 1)),

    // Compact per-test output in CI (dots + summary); full reporter locally.
    // The deploy/test guards grep only the summary + pool-crash lines, which
    // the dot reporter still prints.
    reporters: process.env.CI ? ['dot'] : ['default'],

    coverage: {
      // istanbul, not v8. The v8 provider collects coverage through the V8
      // inspector in the Node host, which cannot see inside workerd isolates —
      // running this suite under the Workers pool with provider 'v8' reports a
      // flat 0% for every file and fails every threshold. istanbul instruments
      // the source at transform time, so it is runtime-agnostic and reports real
      // numbers from inside the pool.
      provider: 'istanbul',
      // Emit the report even when tests fail. Vitest skips report generation on
      // failure by default, so the coverage lane's "was a table produced?" check
      // fired first and blamed a missing report for what was actually a failing
      // test - and its explicit test-failure branch never ran.
      reportOnFailure: true,
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/__tests__/**', 'src/**/*.test.ts', 'src/**/*.generated.ts'],
      // Whole-tree statement percentage is not a product contract and moves on
      // generated/additive implementation structure. Changed-line coverage and
      // the branch/function/line floors retain behavioral regression pressure.
      thresholds: {
        statements: 0,
        branches: 80,
        functions: 89,
        lines: 89,
      },
    },
  },
});
