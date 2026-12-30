// Build-only inputs for the private Dispatcher qualification. Deployment remains on
// Wrangler. The second build has synthetic bindings and never reaches the uploader.
if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('Dispatcher proof is CI-only');
export default {
  worker: {
    name: 'codeflare',
    entrypoint: process.env.DISPATCHER_RESUME_TEST === '1'
      ? './__tests__/operators/fixtures/dispatcher-resume.mjs' : './dispatcher-worker.mjs',
    compatibilityDate: '2026-04-01',
    // Retain the application's pre-March WebSocket semantics.
    compatibilityFlags: ['nodejs_compat', 'no_websocket_standard_binary_type', 'no_websocket_close_reason_byte_limit'],
  },
};
