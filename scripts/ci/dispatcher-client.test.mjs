import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { compileOperatorPackage } from '../operator-package/compiler.mjs';
import { clientSource } from '../operator-package/dispatcher-runtime.mjs';

// Execute the same module the parent adds to a private Worker, without live I/O.
const { application, Operations, UnknownEffect, TransportDenied, CapacityExceeded } =
  await import(`data:text/javascript;base64,${Buffer.from(clientSource).toString('base64')}`);
const url = 'https://example.test/items';
const envelope = { url, status: 200, headers: {}, body: 'original' };
const hash = body => createHash('sha256').update(JSON.stringify(body)).digest('hex');
const receipt = { operationId: 'original', generation: 1, method: 'GET', url, phase: 'completed',
  requestDigest: 'a'.repeat(64), responseDigest: hash(envelope), operationCount: 2, operationLimit: 3 };
const reply = body => ({ status: 200, body });
const step = value => new Request('https://operator.internal/step', { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

test('private application receives only scoped operations; recovery has no grant', async () => {
  const entry = application({
    async plan({ initialData }, api) {
      const { response } = await api.source('report', url);
      return { kind: 'complete', checkpoint: null, result: { status: response.status, activity: initialData.activityId } };
    },
    recovery: () => ({ items: [] }),
  });
  const env = { OPERATOR: { async fetch(request) {
    assert.equal(request.url, 'https://operator.internal/v1/dispatcher/source');
    assert.deepEqual([...request.headers.keys()], ['content-type']);
    assert.deepEqual(await request.json(), { operationId: 'report', method: 'GET', url });
    return Response.json({ ...envelope, status: 404 });
  } } };
  const initialData = { activityId: 'one', settings: { sourceResponseBytes: 512 } };
  const prepare = { kind: 'prepare', initialData, checkpoint: null };
  assert.equal((await entry.fetch(step(prepare), {})).status, 403);
  assert.deepEqual(await (await entry.fetch(step(prepare), env)).json(),
    { kind: 'complete', checkpoint: null, result: { status: 404, activity: 'one' } });
  assert.equal((await entry.fetch(step({ kind: 'recovery' }), env)).status, 403);
  assert.deepEqual(await (await entry.fetch(step({ kind: 'recovery' }), {})).json(), { items: [] });
  assert.equal((await entry.fetch(step({ kind: 'tool', name: 'other', args: {} }), env)).status, 403);
});

test('settled evidence uses only identified archived bytes, even after a fresh load', async () => {
  for (const [field, changed] of [['valid', true], ['generation', 2], ['url', url + '/other'],
    ['sourceResponse', { ...envelope, body: 'substituted' }], ['extra', 'foreign']]) {
    const api = new Operations(async (path, body) => {
      assert.equal(path, '/v1/dispatcher/receipt');
      if (!body.sourceResponse) return reply(receipt);
      return reply({ ...receipt, sourceResponse: envelope, ...(field !== 'valid' && { [field]: changed }) });
    });
    if (field === 'valid') assert.deepEqual(await api.evidence('original', 1), envelope);
    else await assert.rejects(api.evidence('original', 1));
  }
  await assert.rejects(new Operations(async () => reply(receipt)).requireCapacity('original', 2), CapacityExceeded);
});

test('ambiguous writes are never retried and an acknowledgement is not an HTTP response', async () => {
  for (const send of [() => { throw Error('lost'); }, () => reply({ ...envelope, status: 503 }),
    () => reply({ resolved: true }), () => reply({ ...envelope, headers: { authorization: 'private' } }),
    () => ({ status: 409, body: { code: 'OPERATOR_OPERATION_UNKNOWN' } })]) {
    const effects = [];
    const api = new Operations(async (path, body) => { effects.push([path, body]); return send(); });
    await assert.rejects(api.source('write', url, 'PUT', '{}'), UnknownEffect);
    assert.deepEqual(effects, [['/v1/dispatcher/source', { operationId: 'write', url, method: 'PUT', body: '{}' }]]);
  }
  const denied = new Operations(async () => ({ status: 403, body: { reason: 'policy-denied', disposition: 'operation-local' } }));
  await assert.rejects(denied.source('write', url, 'POST', '{}'), TransportDenied);
  const api = new Operations(async (path, body) => {
    if (path === '/v1/dispatcher/receipt') return reply(body.operationId === 'write'
      ? { ...receipt, operationId: 'write', method: 'PUT', phase: 'unknown' } : receipt);
    assert.equal(path, '/v1/dispatcher/resolve');
    assert.deepEqual(body.readbacks, [{ operationId: 'original', requestDigest: receipt.requestDigest, responseDigest: receipt.responseDigest }]);
    return reply({ resolved: true, operationId: 'write', requestDigest: receipt.requestDigest });
  });
  assert.deepEqual(await api.resolve('write', ['original']), { resolved: true, operationId: 'write', requestDigest: receipt.requestDigest });
});

test('scoped state carries no caller-supplied owner; conflict is not a successful write', async () => {
  const api = new Operations(async (path, body) => {
    assert.equal(path, '/v1/dispatcher/state');
    if (body.operation === 'read') return reply({ entries: [{ key: 'job', status: 'absent', version: null }] });
    assert.deepEqual(body, { operation: 'compare-exchange', expected: [{ key: 'job', version: null }], writes: [{ key: 'job', value: 1 }] });
    return { status: 409, body: { status: 'conflict' } };
  });
  assert.deepEqual(await api.state.read(['job']), [{ key: 'job', version: null, status: 'absent' }]);
  await assert.rejects(api.state.read(['job', 'job']));
  assert.equal(await api.state.compareExchange([{ key: 'job', version: null }], [{ key: 'job', value: 1 }]), 'conflict');
  await assert.rejects(api.state.compareExchange([{ key: 'job', version: null }], [{ key: 'other', value: 1 }]));
});

test('MCP tool calls carry only exact names and data; a lost reply is an unknown effect', async () => {
  const request = { operationId: 'selected', portal: 'research', tool: 'lookup', arguments: { id: 2 } };
  const api = new Operations(async (path, body) => {
    assert.equal(path, '/v1/dispatcher/mcp'); assert.deepEqual(body, request);
    return reply({ result: { content: [] } });
  });
  assert.deepEqual(await api.mcp('selected', 'research', 'lookup', { id: 2 }), { content: [] });
  await assert.rejects(new Operations(async () => { throw Error('lost'); }).mcp('selected', 'research', 'lookup', {}), UnknownEffect);
});

test('model tools receive only read access and cannot turn a read into a write', async () => {
  const entry = application({ tool: async (_step, api) => {
    await assert.rejects(api.source('report', url, 'POST', 'forged'));
    return { state: 'state' in api, mcp: 'mcp' in api, body: (await api.source('report', url)).envelope.body };
  } });
  const request = step({ kind: 'tool', name: 'lookup', args: {} });
  const result = await entry.fetch(request, { OPERATOR: { async fetch(input) {
    assert.deepEqual(await input.json(), { operationId: 'report', url, method: 'GET' });
    return Response.json(envelope);
  } } });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { state: false, mcp: false, body: 'original' });
});

test('a coordination hold, incomplete proof or competing release cannot authorize a new claim', async () => {
  const ref = { key: 'work', version: 'a'.repeat(64) };
  const proof = { status: 'safe', outcome: 'failed', terminalAt: 123, fenced: true, noExternalWrites: true };
  for (const body of [proof, { ...proof, noExternalWrites: false }, { status: 'held' }]) {
    const { state } = new Operations(async (path, request) => {
      assert.equal(path, '/v1/dispatcher/execution');
      if (request.operation === 'release-coordination') return { status: 409, body: { status: 'conflict' } };
      assert.deepEqual(request, { operation: 'read-coordination', ...ref });
      return reply(body);
    });
    assert.deepEqual(await state.coordination(ref), body === proof ? proof : null);
    assert.equal(await state.release(ref), null);
  }
});

test('REQ-OPERATOR-220: a local build reproduces its exact bytes without executing code or asserting GitHub identity', async () => {
  const sourceCommit = 'a'.repeat(40);
  const input = { bundle: { schemaVersion: 3, sourceCommit, compatibilityDate: '2026-09-10', compatibilityFlags: ['nodejs_compat'],
    mainModule: 'app.js', modules: { 'app.js': { js: 'throw new Error("must not execute");' } } },
    manifest: { schemaVersion: 1, interfaceVersion: 1, profile: 'dispatcher', id: 'release-brief', name: 'Release brief',
      description: '', coreVersion: '1', intentVersion: '1', inputSchema: {}, outputSchema: {},
      application: { controlVersion: 1 }, requiredCapabilities: ['fetch'] },
    provenance: { origin: 'local', sourceCommit, compilerCommit: 'c'.repeat(40) } };
  const built = await compileOperatorPackage(input);
  const read = name => JSON.parse(new TextDecoder().decode(built.files.get(`operator-${name}.json`)));
  assert.deepEqual(read('provenance'), { ...input.provenance, manifestDigest: built.manifestDigest, bundleDigest: built.bundleDigest });
  const manifest = read('manifest');
  manifest.artifact.url = 'https://local-build.invalid/operator-bundle.json';
  assert.deepEqual((await compileOperatorPackage({ manifest, bundle: read('bundle'), provenance: read('provenance') })).files, built.files);
  for (const change of [{ repositoryId: 1 }, { workflow: {} }, { compilerCommit: 'main' }, { sourceCommit: 'b'.repeat(40) }]) {
    await assert.rejects(compileOperatorPackage({ ...input, provenance: { ...input.provenance, ...change } }));
  }
});

test('compiler reserves the host module and requires explicit, exact portal requests', async () => {
  const sourceCommit = 'a'.repeat(40);
  const input = { bundle: { schemaVersion: 3, sourceCommit, compatibilityDate: '2026-09-10',
    compatibilityFlags: ['nodejs_compat'], mainModule: 'app.js', modules: { 'app.js': { js: 'export default {}' } } },
    manifest: { schemaVersion: 1, interfaceVersion: 1, profile: 'dispatcher', id: 'report', name: 'Report', description: '',
      coreVersion: '1', intentVersion: '1', inputSchema: {}, outputSchema: {}, application: { controlVersion: 1 },
      requiredCapabilities: ['fetch', 'mcp:research:lookup'] },
    provenance: { repositoryId: 1, sourceCommit, compilerCommit: 'b'.repeat(40), workflow: { id: 2, ref: 'refs/heads/main', runId: 3, runAttempt: 1 } } };
  await compileOperatorPackage(input);
  for (const requiredCapabilities of [['mcp:research:lookup'], ['fetch', 'mcp:research:*'], ['fetch', 'mcp::lookup'], ['fetch', 'mcp']]) {
    await assert.rejects(compileOperatorPackage({ ...input, manifest: { ...input.manifest, requiredCapabilities } }));
  }
  await assert.rejects(compileOperatorPackage({ ...input, bundle: { ...input.bundle,
    modules: { ...input.bundle.modules, 'codeflare-dispatcher-v1.js': { js: 'export default {}' } } } }));
});
