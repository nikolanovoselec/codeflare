// Wrangler supplies deployment bindings. Only the test workflow selects the
// interruption fixture, after validating the real upload.
if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('Worker packaging is CI-only');
export default {
  worker: {
    name: process.env.WORKER_NAME ?? 'codeflare',
    entrypoint: process.env.DISPATCHER_RESUME_TEST === '1'
      ? './__tests__/operators/fixtures/dispatcher-resume.mjs' : './dispatcher-worker.mjs',
    compatibilityDate: '2026-04-01',
    // Retain the application's pre-March WebSocket semantics.
    compatibilityFlags: ['nodejs_compat', 'no_websocket_standard_binary_type', 'no_websocket_close_reason_byte_limit'],
  },
};
