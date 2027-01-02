/** Source for the private Worker module map, not executable in the parent.
 * No captured bindings, authority, domain decisions or mutable state across calls.
 * The package imports this module by name; it never includes these bytes. */
export const clientModule = 'codeflare-dispatcher-v1.js';
export const clientSource = String.raw`
const encoder = new TextEncoder();
const size = value => encoder.encode(JSON.stringify(value)).length;
const positive = value => Number.isSafeInteger(value) && value > 0;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, names) => record(value) && Object.keys(value).length === names.length
  && names.every(name => Object.hasOwn(value, name));
function check(ok, message = 'Invalid capability response') { if (!ok) throw Error(message); }
function id(value) { check(typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value), 'Invalid operation id'); }
function destination(value) {
  const url = new URL(value);
  check(typeof value === 'string' && url.protocol === 'https:' && !url.port && !url.hash && !url.username
    && !url.password && url.hostname !== 'operator.internal', 'Invalid source URL');
  return url.href;
}
const dispositions = {
  'execution-inactive': 'authority-denied', 'authority-unverified': 'authority-denied',
  'request-invalid': 'operation-local', 'policy-denied': 'operation-local', 'receipt-unavailable': 'operation-local',
  'operation-conflict': 'operation-local', 'operation-limit': 'authority-denied', 'effect-uncertain': 'effect-uncertain',
  'upstream-unavailable': 'retryable', 'operation-failed': 'operation-local',
};
function field(value, name) {
  try { return Object.getOwnPropertyDescriptor(value, name)?.value; } catch { return undefined; }
}
function refusal(value) {
  const reason = field(value, 'reason'), disposition = field(value, 'disposition');
  return record(value) && typeof reason === 'string' && Object.hasOwn(dispositions, reason)
    && dispositions[reason] === disposition ? { reason, disposition } : undefined;
}
export class CapacityExceeded extends Error {}
export class UnknownEffect extends Error {
  constructor(operationId, failure, cause) {
    super('Effect outcome unknown; readback only', { cause });
    this.operationId = operationId;
    if (failure) Object.assign(this, { status: failure.status }, refusal(failure));
  }
}
export class TransportDenied extends Error {
  constructor(status, failure) {
    super('Protected transport denied');
    this.status = status;
    Object.assign(this, refusal(failure));
  }
}
function success({ status, body }, mutation) {
  if (status === 200) return body;
  const reason = refusal(body);
  if (mutation && (!reason || reason.disposition === 'effect-uncertain'
    || ['OPERATOR_OPERATION_UNKNOWN', 'OPERATOR_PRIOR_EFFECT_UNCERTAIN'].includes(field(body, 'code')))) {
    throw new UnknownEffect(mutation, { status, ...reason });
  }
  throw new TransportDenied(status, reason);
}
function keys(values) {
  check(Array.isArray(values) && values.length > 0 && values.length <= 64 && new Set(values).size === values.length
    && values.every(value => typeof value === 'string' && value && encoder.encode(value).length <= 1024), 'Invalid application state keys');
}
function bounded(value, limit) {
  const ancestors = new Set();
  function visit(item) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || Number.isFinite(item)) return;
    check(typeof item === 'object' && !ancestors.has(item) && !Object.getOwnPropertySymbols(item).length
      && (Array.isArray(item) ? Object.keys(item).length === item.length : Object.getPrototypeOf(item) === Object.prototype));
    ancestors.add(item);
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(item))) {
      if (Array.isArray(item) && name === 'length') continue;
      check(descriptor.enumerable && Object.hasOwn(descriptor, 'value'));
      visit(descriptor.value);
    }
    ancestors.delete(item);
  }
  visit(value);
  check(size(value) <= limit, 'Application data oversized');
}
export class ApplicationState {
  #send;
  constructor(send) { this.#send = send; }
  async read(requested) {
    keys(requested);
    const result = success(await this.#send('/v1/dispatcher/state', { operation: 'read', keys: requested }));
    bounded(result, 1048576);
    check(exact(result, ['entries']) && Array.isArray(result.entries) && result.entries.length === requested.length);
    return requested.map(key => {
      const entry = result.entries.find(item => item.key === key);
      check(entry && (entry.status === 'conflict' ? exact(entry, ['key', 'status'])
        : entry.status === 'absent' ? entry.version === null && exact(entry, ['key', 'status', 'version'])
        : digest(entry.version) && (entry.status === 'vacant' ? exact(entry, ['key', 'status', 'version'])
          : ['coordination', 'value'].includes(entry.status) && exact(entry, ['key', 'status', 'version', entry.status]))));
      return entry;
    });
  }
  async compareExchange(expected, writes) {
    keys(expected.map(item => item.key)); keys(writes.map(item => item.key));
    for (const item of expected) check(item.version === null || digest(item.version));
    for (const item of writes) {
      check(expected.some(prior => prior.key === item.key), 'Application state write not compared');
      bounded(item.value, 65536);
      if (item.coordination !== undefined) bounded(item.coordination, 65536);
    }
    const request = { operation: 'compare-exchange', expected, writes };
    bounded(request, 1048576);
    const result = await this.#send('/v1/dispatcher/state', request);
    if (result.status !== 409) success(result);
    check(exact(result.body, ['status']) && (result.body.status === 'conflict'
      || result.status === 200 && result.body.status === 'committed'));
    return result.body.status;
  }
  async coordination({ key, version }) {
    const proof = success(await this.#send('/v1/dispatcher/execution', { operation: 'read-coordination', key, version }));
    if (!exact(proof, ['status', 'outcome', 'terminalAt', 'fenced', 'noExternalWrites']) || proof.status !== 'safe'
      || !positive(proof.terminalAt) || !['completed', 'failed', 'never-started'].includes(proof.outcome)
      || proof.fenced !== true || proof.noExternalWrites !== true) return null;
    return proof;
  }
  async release({ key, version }) {
    const reply = await this.#send('/v1/dispatcher/execution', { operation: 'release-coordination', key, version });
    if (reply.status === 409) return null;
    const result = success(reply);
    return exact(result, ['status', 'key', 'version']) && result.key === key && result.status === 'vacant'
      && digest(result.version) ? result : null;
  }
}
function verifiedReceipt(row, operationId) {
  check(exact(row, ['operationId', 'generation', 'method', 'url', 'phase', 'requestDigest', 'operationCount', 'operationLimit',
    ...(row?.responseDigest === undefined ? [] : ['responseDigest'])]) && row.operationId === operationId
    && positive(row.generation) && ['GET', 'POST', 'PUT'].includes(row.method) && destination(row.url)
    && ['reserved', 'unknown', 'completed'].includes(row.phase) && digest(row.requestDigest)
    && (row.responseDigest === undefined || digest(row.responseDigest)) && positive(row.operationCount)
    && positive(row.operationLimit) && row.operationCount <= row.operationLimit, 'Invalid operation receipt');
  return row;
}
export class Operations {
  #send;
  #limit;
  constructor(send, limit) {
    check(limit === undefined || positive(limit), 'Invalid sourceResponseBytes');
    this.#send = send;
    this.#limit = limit;
    this.state = new ApplicationState(send);
  }
  #envelope(value, url) {
    check(exact(value, ['url', 'status', 'headers', 'body']) && value.url === destination(url)
      && Number.isInteger(value.status) && value.status >= 100 && value.status <= 599 && typeof value.body === 'string'
      && record(value.headers) && Object.entries(value.headers).every(([name, text]) => typeof text === 'string'
        && ['content-type', 'etag', 'last-modified', 'date', 'link', 'location'].includes(name)), 'Invalid source envelope');
    check(this.#limit === undefined || size(value) <= this.#limit, 'Exceeded sourceResponseBytes');
    return value;
  }
  async source(operationId, url, method = 'GET', body) {
    id(operationId); destination(url);
    const write = method !== 'GET';
    check(write ? ['POST', 'PUT'].includes(method) && typeof body === 'string' : body === undefined, 'Invalid source body');
    try {
      const reply = await this.#send('/v1/dispatcher/source', { operationId, url, method, ...(write && { body }) });
      const value = success(reply, write && operationId);
      if (value?.resolved === true) throw new UnknownEffect(operationId);
      const envelope = this.#envelope(value, url);
      if (write && (envelope.status === 408 || envelope.status >= 500)) throw new UnknownEffect(operationId);
      const response = new Response([204, 205, 304].includes(envelope.status) ? null : envelope.body,
        { status: envelope.status, headers: envelope.headers });
      return { operationId, response, envelope };
    } catch (error) {
      if (!write || error instanceof TransportDenied || error instanceof UnknownEffect) throw error;
      throw new UnknownEffect(operationId, undefined, error);
    }
  }
  async pendingReviews(cursor = null) {
    if (cursor !== null) id(cursor);
    const page = success(await this.#send('/v1/dispatcher/catalog-review', { operation: 'pending', cursor }));
    check(exact(page, ['items', 'cursor']) && Array.isArray(page.items) && page.items.length <= 5);
    if (page.cursor !== null) id(page.cursor);
    for (const item of page.items) {
      check(typeof item.valid === 'boolean');
      this.#reviewPin(item.pin);
    }
    return page;
  }
  #reviewPin(pin) {
    check(exact(pin, ['id', 'revision', 'controlsRevision', 'bundleDigest', 'manifestDigest', 'fingerprint'])
      && positive(pin.revision) && positive(pin.controlsRevision) && digest(pin.bundleDigest)
      && digest(pin.manifestDigest) && digest(pin.fingerprint), 'Invalid Catalog pin');
    id(pin.id);
  }
  async decideReview(pin, decision, reason) {
    this.#reviewPin(pin);
    check(['approve', 'flag'].includes(decision) && typeof reason === 'string' && reason.trim() && reason.length <= 2048);
    try {
      const value = success(await this.#send('/v1/dispatcher/catalog-review', { operation: 'decide', pin, decision, reason }), pin.id);
      check(exact(value, ['status', 'revision']) && value.status === (decision === 'approve' ? 'approved' : 'flagged')
        && value.revision === pin.revision + 1);
      return value;
    } catch (error) {
      if (error instanceof TransportDenied || error instanceof UnknownEffect) throw error;
      throw new UnknownEffect(pin.id, undefined, error);
    }
  }
  async storageRead(operationId, key) {
    id(operationId);
    check(typeof key === 'string' && key.length > 0, 'Invalid storage key');
    const value = success(await this.#send('/v1/dispatcher/storage', { operationId, operation: 'read', key }));
    check(exact(value, ['body']) && (value.body === null || typeof value.body === 'string'));
    return value.body;
  }
  async storageWrite(operationId, key, body) {
    id(operationId);
    check(typeof key === 'string' && key.length > 0 && typeof body === 'string', 'Invalid storage write');
    try {
      const value = success(await this.#send('/v1/dispatcher/storage', { operationId, operation: 'write', key, body }), operationId);
      check(exact(value, ['written']) && value.written === true);
    } catch (error) {
      if (error instanceof TransportDenied || error instanceof UnknownEffect) throw error;
      throw new UnknownEffect(operationId, undefined, error);
    }
  }
  async publisher(operationId, candidate) {
    id(operationId);
    const value = success(await this.#send('/v1/dispatcher/publisher', { candidate, operationId }));
    check(exact(value, ['matches']) && typeof value.matches === 'boolean');
    return value.matches;
  }
  async mcp(operationId, portal, tool, args) {
    id(operationId);
    try {
      const value = success(await this.#send('/v1/dispatcher/mcp', { operationId, portal, tool, arguments: args }), operationId);
      check(exact(value, ['result']) && record(value.result));
      return value.result;
    } catch (error) {
      if (error instanceof TransportDenied || error instanceof UnknownEffect) throw error;
      throw new UnknownEffect(operationId, undefined, error);
    }
  }
  async receipt(operationId) {
    id(operationId);
    return verifiedReceipt(success(await this.#send('/v1/dispatcher/receipt', { operationId })), operationId);
  }
  async retainedSource(operationId, reference) {
    id(operationId);
    check(exact(reference, ['generation', 'requestDigest', 'responseDigest', 'url']) && positive(reference.generation)
      && digest(reference.requestDigest) && digest(reference.responseDigest) && destination(reference.url));
    const { sourceResponse, ...fields } = success(await this.#send('/v1/dispatcher/receipt', { operationId, sourceResponse: reference }));
    const row = verifiedReceipt(fields, operationId);
    check(row.method === 'GET' && row.phase === 'completed' && Object.keys(reference).every(key => row[key] === reference[key]));
    this.#envelope(sourceResponse, reference.url);
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(sourceResponse)));
    check(Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') === reference.responseDigest);
    return sourceResponse;
  }
  async evidence(operationId, generation) {
    const row = await this.receipt(operationId);
    check(row.generation === generation && row.method === 'GET' && row.phase === 'completed' && row.responseDigest, 'Original read unavailable');
    return this.retainedSource(operationId, { generation, requestDigest: row.requestDigest, responseDigest: row.responseDigest, url: row.url });
  }
  async requireCapacity(operationId, required, observe) {
    check(positive(required), 'Invalid operation reserve');
    const { operationCount, operationLimit } = await this.receipt(operationId);
    try { observe?.({ operationCount, operationLimit, requiredOperationCount: required }); } catch { /* not authority */ }
    if (operationLimit - operationCount < required) throw new CapacityExceeded('Actual operation capacity unavailable before effects');
  }
  async resolve(operationId, readbackIds) {
    check(readbackIds.length && new Set(readbackIds).size === readbackIds.length, 'Invalid readbacks');
    const mutation = await this.receipt(operationId);
    check(mutation.phase === 'unknown' && mutation.method !== 'GET', 'Unknown mutation receipt required');
    const readbacks = [];
    for (const readbackId of readbackIds) {
      const read = await this.receipt(readbackId);
      check(read.method === 'GET' && read.phase === 'completed' && read.generation === mutation.generation
        && read.responseDigest, 'Readback receipt unavailable');
      readbacks.push({ operationId: readbackId, requestDigest: read.requestDigest, responseDigest: read.responseDigest });
    }
    try {
      const reply = await this.#send('/v1/dispatcher/resolve', { operationId, requestDigest: mutation.requestDigest, readbacks });
      if (reply.status !== 200) throw new UnknownEffect(operationId, { status: reply.status, ...refusal(reply.body) });
      const value = reply.body;
      check(exact(value, ['resolved', 'operationId', 'requestDigest']) && value.resolved === true
        && value.operationId === operationId && value.requestDigest === mutation.requestDigest);
      return value;
    } catch (error) {
      if (error instanceof UnknownEffect) throw error;
      throw new UnknownEffect(operationId, undefined, error);
    }
  }
}
export function application(handlers) {
  return { async fetch(request, env) {
    if (request.method !== 'POST' || request.url !== 'https://operator.internal/step') return new Response(null, { status: 404 });
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return new Response(null, { status: 415 });
    try {
      const step = await request.json();
      if (step.kind === 'recovery') {
        if (env.OPERATOR || !handlers.recovery) return new Response(null, { status: 403 });
        return Response.json(await handlers.recovery(step));
      }
      if (!env.OPERATOR) return new Response(null, { status: 403 });
      const send = async (path, body) => {
        const result = await env.OPERATOR.fetch(new Request('https://operator.internal' + path, { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' }));
        return { status: result.status, body: await result.json() };
      };
      if (step.kind === 'tool') {
        if (!handlers.tool) return new Response(null, { status: 403 });
        if (!record(step.args) || Object.keys(step.args).length && (!exact(step.args, ['query'])
          || typeof step.args.query !== 'string' || !step.args.query)) return new Response(null, { status: 400 });
        const api = new Operations(send);
        const source = async (operationId, url, method = 'GET', body) => {
          check(method === 'GET' && body === undefined, 'Read-only tool');
          return api.source(operationId, url);
        };
        return Response.json(await handlers.tool(step, { source }));
      }
      if (!['prepare', 'settled'].includes(step.kind)) return new Response(null, { status: 400 });
      const limit = step.initialData.settings.sourceResponseBytes;
      if (!positive(limit)) return new Response(null, { status: 400 });
      const api = new Operations(send, limit);
      if (step.kind !== 'settled' || step.settlement?.status !== 'answered') {
        Object.defineProperty(api, 'decideReview', { value: undefined });
      }
      return Response.json(await handlers.plan(step, api));
    } catch (error) {
      return new Response(null, { status: error instanceof UnknownEffect ? 409 : error instanceof TransportDenied ? 403 : 422 });
    }
  } };
}
`;
