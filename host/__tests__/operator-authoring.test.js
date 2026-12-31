import { it } from 'node:test';
import assert from 'node:assert/strict';
import { compileAgentSeed } from '../../scripts/agent-seed-core.mjs';
import { materializeStarter } from '../../src/__tests__/operators/fixtures/operator-authoring.mjs';

it('REQ-AGENT-366: packages and exercises the projected brief and launch milestone without a host checkout', async () => {
  const { documents } = await compileAgentSeed();
  for (const milestone of [false, true]) {
    const first = await materializeStarter(documents, 'default', milestone);
    const second = await materializeStarter(documents, 'advanced', milestone);
    assert.deepEqual(first.files, second.files);
    assert.deepEqual([...first.files.keys()].sort(), ['operator-bundle.json', 'operator-manifest.json', 'operator-provenance.json']);
    assert.equal(first.manifest.id, milestone ? 'milestone-brief' : 'release-brief');
    assert.deepEqual(first.manifest.requiredCapabilities.toSorted(), ['fetch', 'inference']);
    const app = first.bundle.modules[first.bundle.mainModule].js;
    const queries = [];
    // A standalone adapter would run here. The private application requires the host module.
    await assert.rejects(import(`data:text/javascript;base64,${Buffer.from(app).toString('base64')}`),
      error => error.code === 'ERR_UNSUPPORTED_RESOLVE_REQUEST' || error.code === 'ERR_INVALID_URL');
    const entry = first.linked;
    const invoke = async payload => entry.default.fetch(new Request('https://operator.internal/step', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    }), { OPERATOR: { async fetch(request) { queries.push(await request.json()); return Response.json({ code: 'OPERATOR_CAPABILITY_DENIED' }, { status: 403 }); } } });
    const initialData = { input: {}, configuration: { repository: 'acme/widget' }, settings: { githubApiOrigin: 'https://api.example.test', sourceResponseBytes: 1048576 } };
    const decision = await (await invoke({ kind: 'prepare', checkpoint: null, initialData })).json();
    const refused = await invoke({ kind: 'tool', context: decision.context, name: decision.tools[0].name, args: {} });
    assert.equal(refused.status, 403);
    assert.deepEqual(queries, [{ operationId: milestone ? 'milestone' : 'release', method: 'GET',
      url: `https://api.example.test/repos/acme/widget/${milestone ? 'milestones/1' : 'releases/latest'}` }]);
  }
  for (const altered of ['compiler.mjs', 'dispatcher-runtime.mjs']) {
    await assert.rejects(materializeStarter(documents, 'advanced', false, altered), /Compiler mismatch/);
  }
});
