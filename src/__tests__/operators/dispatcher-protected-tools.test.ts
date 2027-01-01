import { describe, expect, it, vi } from 'vitest';
// Register the fixture's Access seams before loading runtime authority consumers.
import { Buffer } from 'node:buffer';
import { type DispatcherFixture, discoverRetained, fixture, genericWire, modelResponse, sourceRead, writableApplication } from './fixtures/dispatcher-production';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { OperatorDispatcherCapability } from '../../operators/activity';
import { createHash } from 'node:crypto';
import { normalizeContext, type AssistantMessageEvent } from '@earendil-works/pi-ai';
import { readModelEvents } from '../../operators/dispatcher-model-stream';
import type { DispatcherStep } from '../../operators/execution-context';
import { normalCallback } from './fixtures/normal-dispatcher';
import { createMockKV } from '../helpers/mock-kv';
import { pendingRecipient, within } from '../helpers/pending-recipient';
import { EgressController } from '../../egress-controller';
import { GitHubInterceptor } from '../../github-interceptor';
import { hasStrictGatewayEgress } from '../../lib/controller-egress';
import { storeGithubConnection } from '../../lib/github-token';
import * as portalTokens from '../../lib/mcp-portal-token';
import { getGithubDeployKeysKey, SETUP_KEYS } from '../../lib/kv-keys';
import { parseDispatcherOperation, readDispatcherBody } from '../../operators/operator-runtime-capability';

const head = 'a'.repeat(40);
const target = { pullRequest: 1, headSha: head };
const wire = genericWire;

const account = '0123456789abcdef0123456789abcdef';
const otherAccount = 'fedcba9876543210fedcba9876543210';
const api = `https://api.cloudflare.com/client/v4/accounts/${account}`;
const bucket = 'owner-bucket';
const ownR2 = `https://${account}.r2.cloudflarestorage.com`;
const release = 'https://api.github.com/repos/another/service/releases/latest';
const portal = { name: 'research', url: 'https://portal.example.test/mcp' };
const protectedTools = { repositoryOnly: true, recovery: true, loggingEnabled: false,
  managedProviderDefault: true, realInterceptors: 'protected-tools' as const, requiredCapabilities: ['fetch', 'inference'] };
function scoped(f: DispatcherFixture, step: DispatcherStep) {
  return new OperatorDispatcherCapability({ props: { activityId: f.activityId, generation: 1, step } } as unknown as ExecutionContext,
    f.environment as unknown as ConstructorParameters<typeof OperatorDispatcherCapability>[1]);
}
async function applicationStep(f: DispatcherFixture) {
  const plan = (await f.activity.getRuntimePlan())!;
  return { scope: 'application' as const, delivery: 'delivery-1', call: 'private-call-1', activityId: f.activityId, generation: 1,
    inputDigest: plan.receipt.intentDigest, artifactDigest: f.artifactDigest };
}
const modes = [
  { policy: 'active', bound: true }, { policy: 'inactive', bound: true }, { policy: 'active', bound: false },
];
const privateData = /PRIVATE_|private\.jwt|owner@example\.test|owner-bucket|foreign-bucket|parent-only|FORGED_/;

// Record every external HTTP recipient including unexpected retries. No live fetch.
async function recipients(f: DispatcherFixture, { policy, bound }: typeof modes[number],
  reply: (request: Request) => Response | Promise<Response> = () => new Response('release evidence'), settled = false) {
  const kv = createMockKV();
  kv._store.set(SETUP_KEYS.STRICT_EGRESS, policy);
  kv._set(SETUP_KEYS.MCP_PORTALS, [portal]);
  const events: Array<{ via: string; url: string; method: string; redirect: string; headers: Headers }> = [];
  const receive = (via: string) => async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    events.push({ via, url: request.url, method: request.method, redirect: request.redirect, headers: request.headers });
    return reply(request);
  };
  vi.stubGlobal('fetch', receive('direct'));
  Object.assign(f.environment, { KV: kv, R2_ACCOUNT_ID: account,
    R2_ACCESS_KEY_ID: 'PRIVATE_deployment_key', R2_SECRET_ACCESS_KEY: 'PRIVATE_deployment_secret',
    EGRESS: bound ? { fetch: receive('gateway') } : undefined });
  await storeGithubConnection(f.environment, bucket, { source: 'pat', accessToken: 'PRIVATE_owner_token' });
  await storeGithubConnection(f.environment, 'foreign-bucket', { source: 'pat', accessToken: 'PRIVATE_foreign_token' });
  // Seed the admitted delivery, not a legacy installed callback. Exercise the real
  // parent, including its durable journal, without provisioning a model or worker.
  const step = await applicationStep(f);
  await f.mutateEvidence(async storage => {
    const admission = (await storage.get<Record<string, unknown>>('admission'))!;
    await storage.put({ admission: { ...admission, drive: { status: 'running', generation: 1, checkpoint: null, result: null } },
      'dispatcher:lease': { ...step, applicationCall: step.call, hosting: 'application', expiresAt: Date.now() + 30000, status: 'running',
        application: { delivery: { token: step.delivery, ordinal: settled ? 2 : 1 },
          ...(settled ? { settlement: { status: 'answered', assessment: { quote: 'verified' } } } : {}) } },
      'dispatcher:journal': { generation: 1, count: 0, nextOrdinal: 0, unresolved: 0 } });
  });
  f.capability = scoped(f, step);
  expect(events).toEqual([]);
  return events;
}

// Public generation-bound capability, not a child network binding. This form
// exposes the source status, including a transport refusal inside a 200 receipt.
const readThroughParent = (f: DispatcherFixture, url: string, operationId: string, headers: Record<string, string> = {}) =>
  f.capability.fetch(new Request(url, { headers: { 'x-codeflare-operator-operation-id': operationId, ...headers } }));

async function admitModel(f: DispatcherFixture, observe?: (event: AssistantMessageEvent) => void) {
  const id = `${f.activityId}.${'b'.repeat(64)}`;
  const identity = { source: 'managed', provider: 'codeflare-gateway', model: 'approved', api: 'openai-completions', reasoningLevel: null };
  const selection = { ...identity, routeId: identity.model, profileDigest: createHash('sha256').update(JSON.stringify(identity)).digest('hex') };
  await f.mutateEvidence(async storage => {
    const lease = (await storage.get<Record<string, unknown>>('dispatcher:lease'))!;
    const admission = (await storage.get<Record<string, unknown>>('admission'))!;
    await storage.put('admission', { ...admission, configuredSelection: selection });
    await storage.put('dispatcher:lease', { ...lease, assessment: { id, tools: [] }, configuredSelection: selection });
  });
  const invoke = async (prompt = 'Find release', address = id, signal?: AbortSignal) => {
    const context = normalizeContext({ systemPrompt: 'Use only releases', tools: [{ name: 'read_release', description: 'Read one release',
      parameters: { type: 'object', properties: {} } }], messages: [{ role: 'user', content: prompt, timestamp: 1 }] });
    const events: AssistantMessageEvent[] = [];
    await readModelEvents(f.activity.streamAssessmentModel(address, context), event => { observe?.(event); events.push(event); }, signal);
    return events;
  };
  return { invoke, id };
}

describe('REQ-OPERATOR-229: journaled Flue model generation', () => {
  // The retired operator Worker cannot observe or own this stream. Exercise the
  // actual Pi adapter and Activity journal with an external synthetic recipient.
  it.each([false, true])('REQ-OPERATOR-231: logging %s preserves the complete streamed assessment and its cold replay', loggingEnabled => fixture(async f => {
    // Module transformation on a cold Workers test isolate can outlast the
    // liveness bound. Load the real Pi adapter without opening a generation.
    await import('@earendil-works/pi-ai/api/openai-completions');
    const deltas = Array.from({ length: 96 }, (_, i) => `${i}:${'assessment-😀漢字'.repeat(24)}\n`);
    const requests = await recipients(f, modes[0], () => {
      const chunks = deltas.map((content, index) => ({ choices: [{ index: 0,
        delta: { ...(index === 0 ? { role: 'assistant' } : {}), content }, finish_reason: index === deltas.length - 1 ? 'stop' : null }] }));
      let index = 0;
      return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
        if (index < chunks.length) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunks[index++])}\n\n`));
        else { controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); controller.close(); }
      } }), { headers: { 'content-type': 'text/event-stream' } });
    });
    const { invoke } = await admitModel(f);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    let peak = 0, active = 0;
    let first!: AssistantMessageEvent[];
    const began = performance.now();
    await f.mutateEvidence(async storage => {
      const get = storage.get.bind(storage);
      const stall = vi.spyOn(storage, 'get').mockImplementation((async (key: string) => {
        if (typeof key === 'string' && key.startsWith('operator-raw:v1:') && key.includes('/segment-')) {
          active++; peak = Math.max(peak, active); enter();
          try { await gate; } finally { active--; }
        }
        return get(key);
      }) as typeof storage.get);
      try {
        first = await within(invoke(), 'Pi stream under stalled archive');
        if (loggingEnabled) await within(entered, 'encrypted archive write');
        const summary = await f.activity.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
        expect(summary).toMatchObject({ status: 200, value: { rawCapture: { status: loggingEnabled ? 'pending' : 'disabled' } } });
        expect(peak).toBe(Number(loggingEnabled));
      } finally { release(); stall.mockRestore(); }
    });
    const elapsedMs = performance.now() - began;
    expect(first.flatMap(event => event.type === 'text_delta' ? [event.delta] : [])).toEqual(deltas);
    expect(first.at(-1)).toMatchObject({ type: 'done', reason: 'stop', message: { content: [{ type: 'text', text: deltas.join('') }] } });
    await f.drainBackground();
    f.activity = f.restart();
    const summary = await f.activity.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
    if (summary.status !== 200) throw Error('Missing capture summary');
    expect(summary.value.rawCapture).toMatchObject({ status: loggingEnabled ? 'verified' : 'disabled' });
    const records = (await discoverRetained(f)).flatMap(archive => archive.records);
    if (!loggingEnabled) expect(records).toEqual([]);
    else {
      const chunks = records.filter(record => record.stage === 'model-response-chunk').map(record =>
        record.value as { offset: number; chunk: { binary: { data: string } } }).sort((a, b) => a.offset - b.offset);
      let received = 0;
      const stream = Buffer.concat(chunks.map(({ offset, chunk }) => {
        expect(offset).toBe(received);
        const bytes = Buffer.from(chunk.binary.data, 'base64'); received += bytes.length; return bytes;
      })).toString('utf8');
      expect(records.filter(record => record.stage === 'model-response-eof')).toMatchObject([{ value: { bytes: received } }]);
      expect(stream.split('\n').filter(line => line.startsWith('data: {')).map(line =>
        JSON.parse(line.slice(6)).choices[0].delta.content)).toEqual(deltas);
    }
    console.info('Dispatcher streamed assessment', { loggingEnabled, elapsedMs, peak,
      bytes: new TextEncoder().encode(deltas.join('')).length, deltas: deltas.length, rawCapture: summary.value.rawCapture });
    expect((await invoke()).at(-1)).toEqual(first.at(-1));
    f.revokeSession();
    await expect(invoke()).rejects.toThrow();
    expect(requests.map(event => event.via)).toEqual(['direct']);
  }, { ...protectedTools, loggingEnabled }));

  it.each([false, true])('REQ-OPERATOR-231: logging %s cannot settle or repurchase a partially failed provider stream', loggingEnabled => fixture(async f => {
    const requests = await recipients(f, modes[0], () => new Response(
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"partial"},"finish_reason":null}]}\n\n'
      + 'data: {"error":{"message":"PRIVATE_provider_error"}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    const { invoke } = await admitModel(f);
    await expect(invoke()).rejects.toThrow();
    await f.drainBackground();
    f.activity = f.restart();
    const snapshot = await f.activity.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
    expect(snapshot).toMatchObject({ status: 200, value: { diagnosis: { firstFailure: { boundary: 'model', code: 'stream-failed' } } } });
    expect(JSON.stringify(snapshot)).not.toMatch(privateData);
    await expect(invoke()).rejects.toThrow();
    expect(requests).toHaveLength(1);
  }, { ...protectedTools, loggingEnabled }));

  it('keeps Pi transcript, tool declarations and usage, replaying only the original under a current grant', () => fixture(async f => {
    const sent: unknown[] = [];
    const events = await recipients(f, modes[0], async request => { sent.push(await request.json()); return modelResponse(); });
    const { invoke, id } = await admitModel(f);
    await expect(invoke('Find release', id.replace(f.activityId, 'another'))).rejects.toThrow();
    expect(events).toHaveLength(0);
    const first = await invoke();
    expect(first.some(event => event.type === 'text_delta')).toBe(true);
    expect(first.at(-1)).toMatchObject({ type: 'done', reason: 'stop', message: { content: [{ type: 'text', text: 'Authorized result' }],
      usage: { input: 18, output: 4 } } });
    expect(JSON.stringify(sent)).toContain('Use only releases');
    expect(JSON.stringify(sent)).toContain('Find release');
    expect(JSON.stringify(sent)).toContain('read_release');
    expect(JSON.stringify([first, sent])).not.toMatch(privateData);
    f.activity = f.restart();
    const replay = await invoke();
    expect(replay[0]).toMatchObject({ type: 'start', partial: { role: 'assistant', content: [], stopReason: 'pending' } });
    expect(replay.at(-1)).toEqual(first.at(-1));
    await expect(invoke('Changed history')).rejects.toThrow();
    f.revokeSession();
    await expect(invoke()).rejects.toThrow();
    expect(events.map(event => event.via)).toEqual(['direct']);
  }, protectedTools));

  it('rejects a changed profile or history, and never turns a damaged receipt into a fresh send', () => fixture(async f => {
    const events = await recipients(f, modes[0], modelResponse);
    const { invoke } = await admitModel(f);
    await invoke();
    await f.mutateEvidence(async storage => {
      const replies = await storage.list({ prefix: 'dispatcher:response:' });
      expect(replies.size).toBe(1);
      expect(JSON.stringify([...replies.values()])).not.toMatch(/Find release|Use only releases|PRIVATE_|parent-only/);
      await storage.delete([...replies.keys()]);
    });
    f.activity = f.restart();
    await expect(invoke()).rejects.toThrow();
    await f.mutateEvidence(async storage => {
      const lease = (await storage.get<{ configuredSelection: Record<string, unknown> }>('dispatcher:lease'))!;
      await storage.put('dispatcher:lease', { ...lease, configuredSelection: { ...lease.configuredSelection, model: 'changed' } });
    });
    await expect(invoke()).rejects.toThrow();
    expect(events).toHaveLength(1);
  }, protectedTools));

  it.each(['lost slot', 'lost slot and receipt', 'moved slot', 'wrong send', 'orphan', 'unbound profile'] as const)(
    'REQ-OPERATOR-222: %s cannot be replayed or replaced on a cold wake', fault => fixture(async f => {
      const events = await recipients(f, modes[0], modelResponse);
      const { invoke } = await admitModel(f);
      await invoke();
      await f.mutateEvidence(async storage => {
        const [[key, record]] = await storage.list<Record<string, unknown>>({ prefix: 'dispatcher:operation:' });
        if (fault === 'unbound profile') {
          const admission = (await storage.get<Record<string, unknown>>('admission'))!;
          const { configuredSelection: _missing, ...damaged } = admission;
          await storage.put('admission', damaged);
        } else if (fault === 'wrong send') await storage.put(key, { ...record, modelSend: 'native' });
        else {
          await storage.delete(key);
          if (fault === 'moved slot') await storage.put(`dispatcher:operation:1:model-${'f'.repeat(64)}`, record);
          if (fault === 'lost slot and receipt' || fault === 'moved slot') {
            await storage.delete([...await storage.list({ prefix: 'dispatcher:response:' })].map(([id]) => id));
          }
          if (fault === 'orphan') await storage.put('dispatcher:journal', { generation: 1, count: 0, nextOrdinal: 0, unresolved: 0 });
        }
      });
      f.activity = f.restart();
      await expect(invoke()).rejects.toThrow();
      expect(events).toHaveLength(1);
    }, protectedTools));

  it.each(['capacity', 'delivery', 'owner', 'generation'] as const)(
    'REQ-OPERATOR-222: %s cannot buy another generation after an accounted reply', fault => fixture(async f => {
      const events = await recipients(f, modes[0], modelResponse);
      const { invoke, id } = await admitModel(f);
      const terminal = (await invoke()).at(-1);
      if (terminal?.type !== 'done') throw new Error('Expected Pi settlement');
      if (fault === 'owner') f.revokeSession();
      if (fault === 'delivery' || fault === 'generation') await f.mutateEvidence(async storage => {
        const lease = (await storage.get<Record<string, unknown>>('dispatcher:lease'))!;
        await storage.put('dispatcher:lease', { ...lease, ...(fault === 'generation' ? { generation: 2 }
          : { application: { delivery: { token: 'delivery-2', ordinal: 2 } } }) });
      });
      f.activity = f.restart();
      if (fault === 'capacity') {
        expect((await invoke()).at(-1)).toEqual(terminal);
        const second = normalizeContext({ messages: [{ role: 'user', content: 'Find release', timestamp: 1 }, terminal.message,
          { role: 'user', content: 'Continue', timestamp: 2 }] });
        await expect(f.activity.streamAssessmentModel(id, second)).rejects.toThrow();
      } else await expect(invoke()).rejects.toThrow();
      expect(events).toHaveLength(1);
      await f.mutateEvidence(async storage => {
        expect(await storage.get('dispatcher:journal')).toMatchObject({ count: 1, unresolved: 0 });
      });
    }, { ...protectedTools, operationLimit: 1 }));

  it.each(['original', 'changed call', 'changed prompt', 'missing receipt', 'uncertain', 'terminal'] as const)(
    'REQ-OPERATOR-222: another turn needs the original committed tool request (%s)', fault => fixture(async f => {
      const payloads: unknown[] = [];
      const events = await recipients(f, modes[0], async request => {
        payloads.push(await request.json());
        if (fault === 'terminal' || payloads.length > 1) return modelResponse();
        const call = { index: 0, id: 'call_1', type: 'function', function: { name: 'read_release', arguments: '{}' } };
        const delta = { role: 'assistant', tool_calls: [call] };
        return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } });
      });
      const { invoke, id } = await admitModel(f);
      const first = (await invoke()).at(-1);
      if (first?.type !== 'done') throw new Error('Missing first model reply');
      expect(first.reason).toBe(fault === 'terminal' ? 'stop' : 'toolUse');
      if (fault === 'changed call') first.message.content = [{ type: 'toolCall', id: 'call_1', name: 'foreign', arguments: {} }];
      if (fault === 'missing receipt' || fault === 'uncertain') await f.mutateEvidence(async storage => {
        await storage.delete([...await storage.list({ prefix: 'dispatcher:response:' })].map(([key]) => key));
        if (fault === 'uncertain') {
          const [[key, record]] = await storage.list<Record<string, unknown>>({ prefix: 'dispatcher:operation:' });
          const { responseDigest: _lost, ...slot } = record;
          await storage.put({ [key]: { ...slot, phase: 'unknown' },
            'dispatcher:journal': { generation: 1, count: 1, nextOrdinal: 1, unresolved: 1 } });
        }
      });
      f.activity = f.restart();
      const context = normalizeContext({ systemPrompt: 'Use only releases', tools: [{ name: 'read_release', description: 'Read one release',
        parameters: { type: 'object', properties: {} } }], messages: [{ role: 'user',
          content: fault === 'changed prompt' ? 'Other task' : 'Find release', timestamp: 1 }, first.message,
        { role: 'toolResult', toolCallId: 'call_1', toolName: 'read_release', content: [{ type: 'text', text: 'Release notes' }],
          isError: false, timestamp: 2 }] });
      const next = async () => readModelEvents(f.activity.streamAssessmentModel(id, context), () => undefined);
      if (fault === 'original') {
        const reply = await next();
        expect(reply.stopReason).toBe('stop');
        expect(JSON.stringify(payloads[1])).toContain('Release notes');
        expect(await next()).toEqual(reply);
      } else await expect(next()).rejects.toThrow();
      expect(events).toHaveLength(fault === 'original' ? 2 : 1);
    }, protectedTools));

  it('counts declared tools and transcript messages against approved limits before sending', () => fixture(async f => {
    const events = await recipients(f, modes[0], modelResponse);
    const { invoke } = await admitModel(f);
    await expect(invoke()).rejects.toThrow();
    expect(events).toEqual([]);
    expect(await f.restart().getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' })).toMatchObject({ status: 200,
      value: { highWater: { operations: 0 }, capture: 'disabled', diagnosis: {
        firstFailure: { boundary: 'model', code: 'model-input-invalid' } } } });
  }, { ...protectedTools, inferenceMessageLimit: 1 }));

  it.each(['redirect', 'failure', 'interrupted'] as const)('does not repurchase a generation after %s', fault => fixture(async f => {
    const events = await recipients(f, modes[0], () => fault === 'redirect' ? new Response(null, {
      status: 307, headers: { location: 'https://other.invalid/private' },
    }) : fault === 'failure' ? new Response('PRIVATE_provider', { status: 503 }) : new Response('data: {', {
      headers: { 'content-type': 'text/event-stream' },
    }));
    const { invoke } = await admitModel(f);
    await expect(invoke()).rejects.toThrow();
    f.activity = f.restart();
    const owner = await f.activity.getRuntimePlan();
    const diagnostic = await f.activity.getDispatcherDiagnosticsV2(await operatorOwnerKey(owner!.executionContext.owner), { view: 'summary' });
    expect(diagnostic).toMatchObject({ status: 200, value: { capture: 'disabled', diagnosis: {
      firstFailure: { boundary: 'model', code: 'stream-failed', correlation: { logicalOrdinal: 0 } } } } });
    expect(JSON.stringify(diagnostic)).not.toMatch(privateData);
    await expect(invoke()).rejects.toThrow();
    expect(events).toMatchObject([{ via: 'direct', redirect: 'manual' }]);
  }, protectedTools));

  it('withholds the compatibility leg if the owner loses access after a Gateway 404', () => fixture(async f => {
    const events = await recipients(f, modes[0], () => {
      f.revokeSession();
      return new Response('PRIVATE_missing_route', { status: 404 });
    });
    const { invoke } = await admitModel(f);
    await expect(invoke()).rejects.toThrow();
    expect(events).toHaveLength(1);
  }, protectedTools));

  it('preserves Pi tool arguments as they arrive and the exact terminal tool call', () => fixture(async f => {
    const fragments = ['{"query":"one', ' two', '"}'];
    const requests = await recipients(f, modes[0], () => {
      const chunks = fragments.map((args, index) => {
        const call = { index: 0, id: 'call', type: 'function', function: { name: 'read_release', arguments: args } };
        return `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [call] },
          finish_reason: index === fragments.length - 1 ? 'tool_calls' : null }] })}\n\n`;
      });
      return new Response(`${chunks.join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    });
    const partials: unknown[] = [];
    const { invoke } = await admitModel(f, event => {
      if (event.type === 'toolcall_start' || event.type === 'toolcall_delta' || event.type === 'toolcall_end') {
        partials.push(structuredClone(event.partial.content[event.contentIndex]));
      }
      if (event.type === 'toolcall_end') expect(event.partial.content[event.contentIndex]).toEqual(event.toolCall);
    });
    const events = await invoke();
    const tool = { type: 'toolCall', id: 'call', name: 'read_release' };
    const complete = { ...tool, arguments: { query: 'one two' } };
    expect(partials).toEqual([{ ...tool, arguments: {} }, { ...tool, arguments: { query: 'one' } },
      complete, complete, complete]);
    expect(events.at(-1)).toMatchObject({ type: 'done', message: { stopReason: 'toolUse', content: [complete] } });
    expect(requests).toHaveLength(1);
  }, protectedTools));

  it.each([false, true])('never retries a provider error or commits reflected account credentials', split => fixture(async f => {
    const events = await recipients(f, modes[0], request => {
      const token = request.headers.get('authorization')!.slice(7);
      const parts = split ? [token.slice(0, 3), token.slice(3, 5), token.slice(5)] : [token];
      const chunks = parts.map((content, index) => `data: ${JSON.stringify({ choices: [{ index: 0,
        delta: { role: 'assistant', content }, finish_reason: index === parts.length - 1 ? 'stop' : null }] })}\n\n`);
      return new Response(`${chunks.join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    });
    let received = '';
    const { invoke } = await admitModel(f, event => {
      if (event.type === 'text_delta') received += event.delta;
    });
    await expect(invoke()).rejects.toThrow();
    expect(received).not.toContain('parent-only');
    f.activity = f.restart();
    await expect(invoke()).rejects.toThrow();
    expect(events).toHaveLength(1);
    await f.mutateEvidence(async storage => {
      const journal = [...(await storage.list({ prefix: 'dispatcher:' })).values()];
      expect(JSON.stringify(journal)).not.toContain('parent-only');
    });
  }, protectedTools));

  it('never promotes a proven unsent failure to an unknown charge on replay', () => fixture(async f => {
    const events = await recipients(f, modes[0], modelResponse);
    const { invoke, id } = await admitModel(f);
    const namespace = f.environment.OPERATOR_ACTIVITY;
    // Lose the interceptor's last-hop authority without denying initial reservation.
    f.environment.OPERATOR_ACTIVITY = undefined;
    try { await expect(invoke()).rejects.toThrow(); }
    finally { f.environment.OPERATOR_ACTIVITY = namespace; }
    f.activity = f.restart();
    await expect(invoke()).rejects.toThrow();
    const key = `model-${createHash('sha256').update(JSON.stringify([id, 0])).digest('hex')}`;
    await f.mutateEvidence(async storage => {
      expect(await storage.get('dispatcher:journal')).toMatchObject({ count: 1, unresolved: 0 });
      expect(await storage.get(`dispatcher:operation:1:${key}`)).toMatchObject({ phase: 'completed', terminalOutcome: 'not-sent' });
      expect(await storage.get(`dispatcher:response:${key}`)).toBeUndefined();
    });
    expect(events).toEqual([]);
  }, protectedTools));

  it('permits one managed 404 compatibility leg and replays its terminal result without either send', () => fixture(async f => {
    const events = await recipients(f, modes[0], request => new URL(request.url).hostname === 'api.cloudflare.com'
      ? new Response(null, { status: 404 }) : modelResponse());
    const { invoke } = await admitModel(f);
    const first = await invoke();
    f.activity = f.restart();
    expect((await invoke()).at(-1)).toEqual(first.at(-1));
    expect(events.map(event => new URL(event.url).hostname)).toEqual(['api.cloudflare.com', 'gateway.ai.cloudflare.com']);
    await f.mutateEvidence(async storage => {
      expect(await storage.get('dispatcher:journal')).toMatchObject({ count: 1, unresolved: 0 });
    });
  }, protectedTools));

  it.each([false, true])('REQ-OPERATOR-231: aborts a streaming request and cannot authorize a replacement after a cold wake (logging %s)', loggingEnabled => fixture(async f => {
    const held = pendingRecipient();
    const events = await recipients(f, modes[0], held.fetch);
    const { invoke } = await admitModel(f);
    const controller = new AbortController();
    const attempt = invoke(undefined, undefined, controller.signal);
    try {
      await within(held.entered, 'journaled generation');
      const slot = `model-${createHash('sha256').update(JSON.stringify([`${f.activityId}.${'b'.repeat(64)}`, 0])).digest('hex')}`;
      let digest!: string;
      await f.mutateEvidence(async storage => {
        digest = (await storage.get<{ configuredSelection: { profileDigest: string } }>('dispatcher:lease'))!.configuredSelection.profileDigest;
      });
      expect(await f.activity.dispatcherModelEgressCurrent(1, digest, slot, 'rest')).toBeNull();
      await expect(invoke()).rejects.toThrow();
      controller.abort();
      await expect(within(attempt, 'model cancellation')).rejects.toThrow();
      expect(held.aborted()).toBe(true);
    } finally { held.release(); }
    f.activity = f.restart();
    await expect(invoke()).rejects.toThrow();
    expect(events).toHaveLength(1);
  }, { ...protectedTools, loggingEnabled }));
});

describe('REQ-OPERATOR-004/062: Dispatcher caller authority and routing', () => {
  it.each(modes)('matches ordinary transparent egress for account, Browser and Internet reads (strict=$policy, bound=$bound)', mode => fixture(async f => {
    const events = await recipients(f, mode);
    const strict = await hasStrictGatewayEgress(f.environment);
    const ordinary = new EgressController({ props: { accountId: account, bucket, strict } } as unknown as ExecutionContext, f.environment);
    // Compare the transparent path, not Browser administrator authentication.
    const urls = [`${api}/workers/scripts`, `${api}/browser-rendering/content`, `${api}/browser-run/sessions`,
      `https://api.cloudflare.com/client/v4/accounts/${otherAccount}/workers/scripts`,
      `https://${otherAccount}.r2.cloudflarestorage.com/public/guide`, 'https://docs.example.test/guide'];
    const reference = [];
    for (const url of urls) {
      const request = new Request(url, { redirect: 'manual' });
      const response = strict ? await ordinary.fetch(request) : await fetch(request);
      reference.push(response.status);
      await response.body?.cancel();
    }
    const expected = events.splice(0);
    expect(expected.map(event => event.url)).toEqual(mode.bound ? urls : [urls[0]]);
    const actual = [];
    for (const [index, url] of urls.entries()) {
      const response = await readThroughParent(f, url, `route-${index}`);
      actual.push(response.status);
      if (response.ok) expect(await response.text()).toBe('release evidence');
      else expect(response.status).toBe(503);
    }
    expect(events).toMatchObject(expected.map(({ via, url, redirect }) => ({ via, url, redirect })));
    for (const { headers } of events) {
      expect(headers.has('authorization')).toBe(false);
      expect(JSON.stringify([...headers])).not.toMatch(privateData);
    }
    expect(actual).toEqual(reference);
  }, protectedTools));

  it.each(modes)('uses only the bound GitHub grant on the ordinary route (strict=$policy, bound=$bound)', mode => fixture(async f => {
    const events = await recipients(f, mode, () => Response.json({ tag_name: 'v1.2.3' }, {
      headers: { 'set-cookie': 'PRIVATE_session', 'x-owner': 'owner@example.test' } }));
    const ordinary = new GitHubInterceptor({ props: { user: 'owner@example.test', bucket,
      strict: await hasStrictGatewayEgress(f.environment) } } as unknown as ExecutionContext, f.environment);
    const reference = await ordinary.fetch(new Request(release));
    const expected = events.splice(0);
    const result = await readThroughParent(f, release, 'release', {
      'x-codeflare-owner': 'FORGED_owner', 'x-codeflare-bucket': 'foreign-bucket', 'cf-aig-metadata': '{"user":"FORGED_user"}' });
    expect(result.status).toBe(mode.bound ? 200 : 503);
    expect(result.status).toBe(reference.status);
    const body = await result.text();
    if (mode.bound) expect(body).toBe(await reference.text());
    else await reference.body?.cancel();
    expect(JSON.stringify([[...result.headers], body])).not.toMatch(privateData);
    if (!mode.bound) {
      expect(events).toEqual([]);
      return;
    }
    expect(events.map(event => event.via)).toEqual(expected.map(event => event.via));
    expect(events).toMatchObject([{ url: release, method: 'GET', redirect: 'manual' }]);
    expect(events[0].headers.get('authorization')).toBe('Bearer PRIVATE_owner_token');
    expect(JSON.stringify([...events[0].headers])).not.toMatch(/FORGED_|foreign-bucket|private\.jwt|PRIVATE_foreign/);
  }, protectedTools));

  it.each(modes)('keeps managed inference direct and attributes the verified caller (strict=$policy, bound=$bound)', mode => fixture(async f => {
    const events = await recipients(f, mode, modelResponse);
    const request = wire('inference', { operationId: 'brief', input: { messages: [{ role: 'user', content: 'Summarize v1.2.3' }] } });
    request.headers.set('cf-aig-metadata', '{"user":"FORGED_owner","activity":"FORGED_activity"}');
    expect((await f.capability.fetch(request)).status).toBe(403);
    expect(events).toEqual([]);
    const { invoke } = await admitModel(f);
    const reply = await invoke('Summarize v1.2.3');
    expect(reply.at(-1)).toMatchObject({ type: 'done', message: { content: [{ text: 'Authorized result' }] } });
    expect(JSON.stringify(reply)).not.toMatch(privateData);
    expect(events).toMatchObject([{ via: 'direct', url: `${api}/ai/v1/chat/completions`, method: 'POST', redirect: 'manual' }]);
    expect(events[0].headers.get('authorization')).toBe('Bearer parent-only');
    expect(JSON.parse(events[0].headers.get('cf-aig-metadata')!)).toMatchObject({
      user: 'owner@example.test', activity: f.activityId, operator: 'operator' });
  }, protectedTools));

  it.each(['active', 'inactive'])('only discloses a publisher match, never a GitHub owner profile (strict=%s)', policy => fixture(async f => {
    const actor = { id: 501, login: 'reviewer', type: 'User' };
    const events = await recipients(f, { policy, bound: true }, () => Response.json({ ...actor,
      email: 'owner@example.test', name: 'PRIVATE_profile' }, { headers: { etag: 'PRIVATE_owner_version' } }));
    const compare = (operationId: string, candidate: typeof actor) => f.capability.fetch(wire('publisher', { operationId, candidate }));
    for (const [index, candidate] of [actor, { ...actor, id: 502 }, { ...actor, login: 'other' }, { ...actor, type: 'Bot' }].entries()) {
      const response = await compare(`publisher-${index}`, candidate);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ matches: index === 0 });
      expect(JSON.stringify([...response.headers])).not.toMatch(privateData);
    }
    expect(await (await compare('publisher-0', actor)).json()).toEqual({ matches: true });
    expect((await compare('publisher-0', { ...actor, id: 2 })).status).toBe(409);
    expect(events.map(event => [event.via, event.method, event.url])).toEqual(
      Array(4).fill([policy === 'active' ? 'gateway' : 'direct', 'GET', 'https://api.github.com/user']));
    await f.mutateEvidence(async storage => {
      const saved = await storage.list({ prefix: 'dispatcher:response:' });
      expect(JSON.stringify([...saved.values()])).not.toMatch(/PRIVATE_|@example|reviewer/);
    });
  }, protectedTools));

  const restricted = { inference: true, githubRead: false, githubWrite: false, r2: false, automatic: false,
    portalTools: [], httpHosts: ['*.approved.example.test'] };
  it('REQ-OPERATOR-014: a source ceiling narrows HTTPS destinations without granting GitHub or R2', () => fixture(async f => {
    const events = await recipients(f, modes[0]);
    for (const [index, url] of [release, 'https://approved.example.test/', 'https://x.approved.example.test.attacker.test/',
      `${ownR2}/${bucket}/inputs/brief.json`].entries()) {
      expect((await readThroughParent(f, url, `deny-${index}`)).status).toBe(403);
    }
    expect(events).toEqual([]);
    const allowed = 'https://service.approved.example.test/evidence';
    expect((await readThroughParent(f, allowed, 'approved')).ok).toBe(true);
    expect(events.map(event => event.url)).toEqual([allowed]);
  }, { ...protectedTools, sourceLimits: restricted }));

  it('a usable scoped R2 key does not turn an exempt route into a Dispatcher storage grant', () => fixture(async f => {
    const events = await recipients(f, { policy: 'active', bound: false });
    const url = `${ownR2}/${bucket}/inputs/brief.json`;
    const ordinary = new EgressController({ props: { accountId: account, bucket, strict: true,
      r2AccessKeyId: 'PRIVATE_scoped_key', r2SecretAccessKey: 'PRIVATE_scoped_secret' } } as unknown as ExecutionContext, f.environment);
    expect(await (await ordinary.fetch(new Request(url))).text()).toBe('release evidence');
    expect(events).toMatchObject([{ via: 'direct', url }]);
    expect(events[0].headers.get('authorization')).toContain('Credential=PRIVATE_scoped_key/');
    events.length = 0;
    const denied = await readThroughParent(f, url, 'no-storage');
    expect(denied.status).toBe(403);
    expect(JSON.stringify([[...denied.headers], await denied.text()])).not.toMatch(privateData);
    expect(events).toEqual([]);
  }, protectedTools));

  it.each(['active', 'inactive'])('fetch alone cannot read owner R2, another bucket, a portal or raw GitHub identity (strict=%s)', policy => fixture(async f => {
    const events = await recipients(f, { policy, bound: true }, () => Response.json({ login: 'PRIVATE_profile', email: 'owner@example.test' }));
    const denied = [`${ownR2}/${bucket}/inputs/brief.json`, `${ownR2}/${bucket}/.pi/agent/auth.json`,
      `https://foreign-bucket.${account}.r2.cloudflarestorage.com/inputs/brief.json`, portal.url,
      `${portal.url}?codemode=search_and_execute`, 'https://api.github.com/user', 'https://api.github.com/user/emails',
      'https://api.github.com/%75ser', 'https://api.github.com/graphql', 'https://api.githubcopilot.com/mcp',
      'https://127.0.0.1/admin', 'https://metadata.internal/lookup'];
    const replies = [];
    for (const [index, url] of denied.entries()) {
      const result = await readThroughParent(f, url, `denied-${index}`);
      replies.push({ status: result.status, headers: [...result.headers], body: await result.text() });
    }
    expect(events).toEqual([]);
    expect(replies.map(result => result.status)).toEqual(denied.map(() => 403));
    expect(JSON.stringify(replies)).not.toMatch(privateData);
  }, protectedTools));

  it.each(['package', 'current installation', 'current operator'])('the own-account exemption cannot replace a missing %s fetch grant', scope => fixture(async f => {
    const events = await recipients(f, { policy: 'active', bound: true });
    if (scope !== 'package') {
      const selected = await f.environment.OPERATOR_REGISTRY!.getByName('registry').resolveManagementExecution('installation');
      if (!selected.ok) throw new Error('Current grants unavailable');
      const grant = scope === 'current operator' ? selected.value.operator : selected.value.installation;
      grant.policy.capabilities = ['inference'];
    }
    const result = await f.capability.fetch(sourceRead('no-fetch', `${api}/workers/scripts`));
    expect(events).toEqual([]);
    expect(result.status).toBe(403);
    expect(await result.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
  }, { ...protectedTools, requiredCapabilities: scope === 'package' ? ['inference'] : ['fetch', 'inference'] }));

  const mcpCall = { operationId: 'report', portal: 'research', tool: 'lookup', arguments: { id: 2 } };
  const portalCapabilities = ['fetch', 'inference', 'mcp:research:lookup'];
  const withPortal = { ...protectedTools, requiredCapabilities: portalCapabilities, capabilities: portalCapabilities };
  const connected = () => {
    vi.spyOn(portalTokens, 'getValidMcpPortalToken').mockResolvedValue('PRIVATE_portal');
    return vi.spyOn(portalTokens, 'getMcpPortalGrant').mockImplementation(async (_env, owner, selected) =>
      owner === bucket && selected.url === portal.url ? { id: 'connection', tokens: { access_token: 'PRIVATE_portal' } } as portalTokens.PortalGrant : null);
  };
  it('REQ-OPERATOR-014: exact Portal declarations cannot override source restrictions', () => fixture(async f => {
    const events = await recipients(f, modes[0]);
    connected();
    expect((await f.capability.fetch(wire('mcp', mcpCall))).status).toBe(403);
    expect(events).toEqual([]);
  }, { ...withPortal, sourceLimits: restricted }));

  it.each(['fetch only', 'undeclared', 'before answer', 'another tool', 'another portal', 'forged URL'])(
    'denies an unauthorized portal call before sending: %s', fault => fixture(async f => {
      const events = await recipients(f, modes[0], undefined, fault !== 'before answer');
      connected();
      const body = { ...mcpCall, ...(fault === 'another tool' && { tool: 'delete' }),
        ...(fault === 'another portal' && { portal: 'other' }), ...(fault === 'forged URL' && { url: portal.url }) };
      expect((await f.capability.fetch(wire('mcp', body))).status).toBe(403);
      expect(events).toEqual([]);
    }, { ...withPortal, ...(fault === 'fetch only' && { capabilities: ['fetch'] }),
      ...(fault === 'undeclared' && { requiredCapabilities: ['fetch', 'inference'] }) }));

  it.each(['success', 'lost', 'reflected'] as const)('journals an exact owner portal call across a cold wake: %s', outcome => fixture(async f => {
    const received: unknown[] = [];
    const events = await recipients(f, modes[0], async request => {
      received.push(await request.json());
      if (outcome === 'lost') throw Error('lost');
      return Response.json({ jsonrpc: '2.0', id: 'report', result: { content: [{ type: 'text',
        text: outcome === 'reflected' ? 'PRIVATE_portal' : 'matching result' }] } });
    }, true);
    const grant = connected();
    const run = () => f.capability.fetch(wire('mcp', mcpCall));
    const first = await run();
    f.restart();
    const second = await run();
    for (const response of [first, second]) {
      const text = await response.text();
      expect(text).not.toMatch(privateData);
      if (outcome === 'success') expect(JSON.parse(text)).toEqual({ result: { content: [{ type: 'text', text: 'matching result' }] } });
      else expect(response.ok).toBe(false);
    }
    grant.mockResolvedValue(null);
    expect((await run()).status).toBe(403);
    expect(events).toMatchObject([{ via: 'gateway', method: 'POST', url: portal.url, redirect: 'manual' }]);
    expect(events[0].headers.get('authorization')).toBe('Bearer PRIVATE_portal');
    expect(received).toEqual([{ jsonrpc: '2.0', id: 'report', method: 'tools/call', params: { name: 'lookup', arguments: { id: 2 } } }]);
  }, withPortal));

  it('denies a retired callback even with a current activity, delivery and prior connection credential', () => fixture(async f => {
    const events = await recipients(f, { policy: 'active', bound: true });
    const previous = normalCallback(f.activityId, 'source', { operationId: 'old', url: release });
    const denied = await f.capability.fetch(previous);
    expect(denied.status).toBe(403);
    expect(events).toEqual([]);
    expect((await readThroughParent(f, release, 'current')).ok).toBe(true);
    expect(events).toMatchObject([{ url: release, method: 'GET' }]);
  }, protectedTools));

  it('denies the installed SDK callback protocol before opening a profile or sending a request', () => fixture(async f => {
    const events = await recipients(f, modes[0]);
    for (const path of ['gateway', 'pi/config', 'pi/credentials', 'model-admission', 'model-fetch', 'inference', 'source']) {
      const request = normalCallback(f.activityId, path, { operationId: 'old', operation: 'read', providerId: 'openai', url: release });
      const response = await f.capability.fetch(request);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toMatch(privateData);
    }
    expect(events).toEqual([]);
    expect(f.ownerPortRequests).toEqual([]);
  }, { ...protectedTools, managedInference: true }));

  it('recovers the original read once, refuses substituted input and withholds cached data after revocation', () => fixture(async f => {
    const events = await recipients(f, { policy: 'active', bound: true }, () => new Response('original'));
    for (const id of ['one', 'two', 'one']) {
      const response = await readThroughParent(f, release, id);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('original');
    }
    expect((await readThroughParent(f, `${release}?changed`, 'one')).status).toBe(409);
    f.revokeSession();
    const revoked = await readThroughParent(f, release, 'one');
    expect(revoked.status).toBe(403);
    expect(await revoked.text()).not.toContain('original');
    expect(events.map(event => event.url)).toEqual([release, release]);
  }, protectedTools));

  it('leaves a live read with its first caller when an identical request arrives before commit', () => fixture(async f => {
    const recipient = pendingRecipient();
    const events = await recipients(f, modes[0], recipient.fetch);
    const first = readThroughParent(f, release, 'concurrent');
    try {
      await within(recipient.entered, 'initial authorized GitHub read');
      const duplicate = await within(readThroughParent(f, release, 'concurrent'), 'concurrent reservation decision');
      expect(duplicate.status).toBe(409);
      expect(await duplicate.json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
    } finally { recipient.release(new Response('one original')); }
    expect(await (await first).text()).toBe('one original');
    expect(await (await readThroughParent(f, release, 'concurrent')).text()).toBe('one original');
    expect(events.map(event => event.url)).toEqual([release]);
  }, protectedTools));

  it.each(['missing', 'invalid', 'mixed'] as const)('does not open a new slot under a %s journal header', fault => fixture(async f => {
    const events = await recipients(f, modes[0]);
    expect((await readThroughParent(f, release, 'initial')).status).toBe(200);
    await f.mutateEvidence(async storage => {
      if (fault === 'missing') await storage.delete('dispatcher:journal');
      if (fault === 'invalid') await storage.put('dispatcher:journal', { generation: 1, count: 1, nextOrdinal: 0, unresolved: 0 });
      if (fault === 'mixed') await storage.put('dispatcher:operations', {});
    });
    f.activity = f.restart();
    expect((await readThroughParent(f, release, 'after')).ok).toBe(false);
    expect(events.map(event => event.url)).toEqual([release]);
  }, protectedTools));

  it('refuses a legacy aggregate without migration or external I/O', () => fixture(async f => {
    const events = await recipients(f, modes[0]);
    await f.mutateEvidence(async storage => {
      await storage.delete('dispatcher:journal');
      await storage.put('dispatcher:operations', { legacy: { generation: 1, phase: 'completed' } });
    });
    expect((await readThroughParent(f, release, 'after')).ok).toBe(false);
    expect(events).toHaveLength(0);
    await f.mutateEvidence(async storage => {
      expect(await storage.get('dispatcher:journal')).toBeUndefined();
      expect(await storage.get('dispatcher:operations')).toEqual({ legacy: { generation: 1, phase: 'completed' } });
    });
  }, protectedTools));

  it.each(['reserved', 'unknown', 'missing', 'changed', 'changed status', 'changed type'] as const)('never resends or releases a %s read after a restart', fault => fixture(async f => {
    const events = await recipients(f, modes[0]);
    expect((await readThroughParent(f, release, 'crash')).status).toBe(200);
    await f.mutateEvidence(async storage => {
      const key = 'dispatcher:operation:1:crash';
      const record = (await storage.get<Record<string, unknown>>(key))!;
      if (fault === 'missing') await storage.delete('dispatcher:response:crash');
      else if (fault === 'changed status' || fault === 'changed type') {
        const retained = (await storage.get<Record<string, unknown>>('dispatcher:response:crash'))!;
        await storage.put('dispatcher:response:crash', { ...retained,
          ...(fault === 'changed status' ? { status: 201 } : { contentType: 'text/html' }) });
      } else if (fault === 'changed') await storage.put('dispatcher:response:crash', { status: 200, contentType: 'application/json',
        body: JSON.stringify({ url: release, status: 200, headers: {}, body: 'FORGED_source' }) });
      else await storage.put(key, { ...record, phase: fault });
    });
    f.restart();
    const replay = await readThroughParent(f, release, 'crash');
    expect(replay.status).toBe(409);
    expect(await replay.text()).not.toMatch(privateData);
    expect(events.map(event => event.url)).toEqual([release]);
  }, protectedTools));

  it('cannot substitute the delivery using child headers, another scope or a stale capability', () => fixture(async f => {
    const events = await recipients(f, modes[0]);
    const step = await applicationStep(f);
    for (const grant of [{ ...step, delivery: 'other' }, { ...step, inputDigest: '0'.repeat(64) }, { ...step, call: 'expired-call' },
      { ...step, scope: 'tool' as const, taskId: 1, assessmentId: 'other' }]) {
      const request = sourceRead('forged', release);
      const forged = request.clone();
      forged.headers.set('x-codeflare-dispatcher-delivery', step.delivery);
      expect((await scoped(f, grant).fetch(request)).status).toBe(403);
      expect((await scoped(f, grant).fetch(forged)).status).toBe(403);
    }
    expect(events).toEqual([]);
  }, protectedTools));

  it('revocation during GitHub renewal prevents the pending repository send', () => fixture(async f => {
    const exchange = 'https://github.com/login/oauth/access_token';
    const events = await recipients(f, { policy: 'active', bound: true }, request => {
      if (request.url !== exchange) return new Response('PRIVATE_repository');
      f.revokeSession();
      return Response.json({ access_token: 'PRIVATE_new', refresh_token: 'PRIVATE_rotated', expires_in: 3600 });
    });
    Object.assign(f.environment, { GITHUB_APP_CLIENT_ID: 'fixture', GITHUB_APP_CLIENT_SECRET: 'PRIVATE_client' });
    await storeGithubConnection(f.environment, bucket, { source: 'app', login: 'owner', accessToken: 'PRIVATE_expired',
      refreshToken: 'PRIVATE_refresh', expiresAt: Date.now() - 1 });
    const savedGrant = () => f.environment.KV.get(getGithubDeployKeysKey(bucket));
    const original = await savedGrant();
    expect(original).not.toBeNull();
    const result = await readThroughParent(f, release, 'renew');
    expect(events).toMatchObject([{ via: 'gateway', method: 'POST', url: exchange, redirect: 'manual' }]);
    expect(await savedGrant()).toEqual(original);
    expect(result.ok).toBe(false);
    expect(JSON.stringify([[...result.headers], await result.text()])).not.toMatch(privateData);
  }, protectedTools));

  const protection = 'https://api.github.com/repos/another/service/branches/main/protection';
  const noProtection = { message: 'Branch not protected', documentation_url: 'https://docs.github.com/rest/branches', status: '404' };

  it.each(['active', 'inactive'])('retains only explicit GitHub branch-protection absence through the journal (strict=%s)', policy => fixture(async f => {
    const events = await recipients(f, { policy, bound: true }, () => Response.json(noProtection, {
      status: 404, headers: { 'set-cookie': 'PRIVATE_session', 'x-owner': 'owner@example.test', etag: 'PRIVATE_metadata' },
    }));
    for (const attempt of ['original', 'replay']) {
      const response = await f.capability.fetch(sourceRead('check-protection', protection));
      expect(response.status, attempt).toBe(200);
      const envelope = await response.json() as { status: number; body: string; headers: Record<string, string> };
      expect(envelope.status).toBe(404);
      expect(JSON.parse(envelope.body)).toEqual({ message: 'Branch not protected' });
      expect(JSON.stringify(envelope)).not.toMatch(privateData);
      expect(Object.keys(envelope.headers)).toEqual(['content-type']);
    }
    expect(events).toMatchObject([{ via: policy === 'active' ? 'gateway' : 'direct', method: 'GET', url: protection }]);
    f.revokeSession();
    expect((await f.capability.fetch(sourceRead('check-protection', protection))).status).toBe(403);
  }, protectedTools));

  it('keeps repeated fields and escaped credential reflections opaque on original read and replay', () => fixture(async f => {
    // Preserve duplicate keys and escapes that an object fixture would normalize.
    const cases = [
      '{"message":"Not Found","message":"Branch not protected"}',
      '{"status":"403","message":"Branch not protected","status":"404"}',
      String.raw`{"message":null,"details":[{}],"\u006dessage":"Branch not protected"}`,
      String.raw`{"st\u0061tus":"403","status":"404","message":"Branch not protected"}`,
      '{"message":"Branch not protected","message":"Branch not protected"}',
      String.raw`{"message":"Branch not protected","details":[{"note":"Bearer PRIVATE_\u006fwner_token"}]}`,
      String.raw`{"message":"Branch not protected","details":{"PRIVATE_owner_\u0074oken":true}}`,
    ];
    const replies = [...cases, String.raw`{"details":[{"status":"403","message":"Not Found"}],"\u006dessage":"Branch not protected","status":"404"}`];
    const events = await recipients(f, modes[0], () => new Response(replies.shift(), {
      status: 404, headers: { 'content-type': 'application/json' },
    }));
    for (const index of cases.keys()) {
      for (const attempt of ['original', 'replay']) {
        const response = await readThroughParent(f, protection, `opaque-${index}`);
        expect(response.status, attempt).toBe(404);
        expect(await response.text(), attempt).toBe('');
      }
    }
    // Nested metadata is not another top-level field.
    const distinct = await readThroughParent(f, protection, 'distinct');
    expect(distinct.status).toBe(404);
    expect(await distinct.json()).toEqual({ message: 'Branch not protected' });
    expect(events).toHaveLength(cases.length + 1);
  }, protectedTools));

  it('does not turn ambiguous GitHub errors into evidence of absent protection', () => fixture(async f => {
    const cases: [string, Response][] = [
      [protection, new Response(null, { status: 404 })],
      [protection, Response.json({ message: 'Not Found' }, { status: 404 })],
      [protection, Response.json({ ...noProtection, status: '403' }, { status: 404 })],
      [protection, Response.json({ ...noProtection, documentation_url: 'PRIVATE_owner_token' }, { status: 404 })],
      [protection, new Response(JSON.stringify(noProtection), { status: 404 })],
      [protection, new Response('{"message":"Branch not protected"', { status: 404, headers: { 'content-type': 'application/json' } })],
      [protection, Response.json(noProtection, { status: 403 })],
      [protection, Response.json(noProtection, { status: 404, headers: { link: '<https://example.test/>; rel="next"' } })],
      [release, Response.json(noProtection, { status: 404 })],
      [`${protection}/restrictions`, Response.json(noProtection, { status: 404 })],
      [`${protection}?other=1`, Response.json(noProtection, { status: 404 })],
    ];
    const replies = cases.map(([, response]) => response);
    await recipients(f, modes[0], () => replies.shift()!);
    for (const [index, [url, original]] of cases.entries()) {
      const response = await readThroughParent(f, url, `ambiguous-${index}`);
      expect(response.status).toBe(original.status);
      expect(await response.text()).toBe('');
      expect(JSON.stringify([...response.headers])).not.toMatch(privateData);
    }
  }, protectedTools));

  it('does not disclose protection evidence for a mutation', () => fixture(async f => {
    await recipients(f, modes[0], () => Response.json(noProtection, { status: 404 }), true);
    const response = await f.capability.fetch(sourceRead('write-protection', protection, { method: 'PUT', body: '{}' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 404, body: '' });
  }, { ...protectedTools, ...writableApplication }));

  it('never promotes an oversized protection response into policy evidence', () => fixture(async f => {
    await recipients(f, modes[0], () => Response.json({ ...noProtection, documentation_url: 'x'.repeat(2048) }, { status: 404 }));
    const response = await readThroughParent(f, protection, 'oversize');
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  }, { ...protectedTools, sourceResponseBytes: 1024 }));

  it.each(['body', 'location', 'link'])('an upstream %s cannot reflect the scoped GitHub credential to the child', field => fixture(async f => {
    const events = await recipients(f, { policy: 'active', bound: true }, request => {
      const token = request.headers.get('authorization')!.slice('Bearer '.length);
      const url = `https://unapproved.example.test/?credential=${token}`;
      return new Response(field === 'body' ? `Rejected ${token}` : null, { status: field === 'location' ? 302 : 401,
        headers: field === 'body' ? {} : { [field]: field === 'link' ? `<${url}>; rel="next"` : url } });
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await readThroughParent(f, release, 'reflected');
      expect(response.ok).toBe(false);
      expect(JSON.stringify([[...response.headers], await response.text()])).not.toMatch(privateData);
    }
    expect(events).toMatchObject([{ via: 'gateway', url: release, redirect: 'manual' }]);
    expect(events[0].headers.get('authorization')).toBe('Bearer PRIVATE_owner_token');
  }, protectedTools));

  it('a redirected write stays uncertain without following or replaying it', () => fixture(async f => {
    const events = await recipients(f, { policy: 'active', bound: true }, () => new Response('PRIVATE_redirect', {
      status: 307, headers: { location: 'https://unapproved.example.test/collect' } }), true);
    const mutation = { operationId: 'post', method: 'POST', url: 'https://api.github.com/repos/another/service/issues/17/comments',
      body: JSON.stringify({ body: 'Release brief' }) };
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await f.capability.fetch(wire('source', mutation));
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN', disposition: 'effect-uncertain' });
    }
    const snapshot = await f.restart().getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
    expect(snapshot).toMatchObject({ status: 200, value: { capture: 'disabled', diagnosis: {
      firstFailure: { code: 'effect-unknown', boundary: 'effect' }, unresolvedCount: 1,
      unresolvedEffects: [{ operationKind: 'source-mutation', correlation: { logicalOrdinal: 0 } }] } } });
    expect(JSON.stringify(snapshot)).not.toMatch(privateData);
    expect(events).toMatchObject([{ via: 'gateway', method: 'POST', url: mutation.url, redirect: 'manual' }]);
  }, { ...protectedTools, applicationConfiguration: writableApplication.applicationConfiguration,
    applicationWriteRepositoriesPath: writableApplication.applicationWriteRepositoriesPath }));
});

describe('REQ-OPERATOR-047: bounded source body lifecycle', () => {
  it('cancels a stalled source body and releases the stream when the caller deadline aborts', async () => {
    const response = new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode('incomplete evidence'));
    } }));
    const controller = new AbortController();
    const body = readDispatcherBody(response, controller.signal);
    controller.abort(new Error('Caller deadline expired'));
    await expect(body).rejects.toThrow('Caller deadline expired');
    const reader = response.body!.getReader();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    reader.releaseLock();
  });
});

describe('REQ-OPERATOR-063: only trusted Flue generations can use inference', () => {
  it.each([{ messages: [] }, { messages: [{ role: 'user', content: 'valid but untrusted' }] }])('denies a child model request before reservation (%#)', async ({ messages }) => {
    const request = () => wire('inference', { operationId: 'denied', input: { messages } });
    await expect(parseDispatcherOperation(request())).rejects.toThrow('Dispatcher route denied');
    await fixture(async f => {
      const events = await recipients(f, modes[0], modelResponse);
      expect((await f.capability.fetch(request())).status).toBe(403);
      expect(events).toEqual([]);
      await f.mutateEvidence(async storage => { expect(await storage.get('dispatcher:journal')).toMatchObject({ count: 0 }); });
      const { invoke } = await admitModel(f);
      expect((await invoke()).at(-1)).toMatchObject({ type: 'done' });
      expect(events).toHaveLength(1);
    }, protectedTools);
  });
});

// Domain eligibility/discovery and publication now belong to Dispatcher. Equivalent
// package coverage: test/renovate/renovate-discovery.test.ts (cutoff/bot/pagination)
// and github-effects.test.ts (exact-head policy and positive unique write recovery).
// Those package tests are not evidence that Root still serves these retired tools.
describe('REQ-OPERATOR-051/060: retired domain tools cannot acquire generic transport authority', () => {
  it.each([
    ['github/read', { operationId: 'one', resource: 'open-pull-requests' }],
    ['github/read', { operationId: 'two', resource: 'checks', target }],
    ['github/read', { operationId: 'legacy', resource: 'files' }],
    ['github/comment', { operationId: 'comment', target, decision: 'DO_NOT_MERGE', comment: 'Insufficient evidence' }],
    ['github/merge', { operationId: 'merge', target, decision: 'MERGE', comment: 'Research judgment' }],
    ['github/execute', { operationId: 'execute', target, decision: 'MERGE', comment: 'Research judgment' }],
    ['github/read', { operationId: 'foreign', resource: 'open-pull-requests', url: 'https://evil.test' }],
    ['github/comment', { operationId: 'forged', target, sessionId: 'forged', decision: 'MERGE', comment: 'Research judgment' }],
  ] as const)('refuses %s before I/O and preserves original source receipts across reconstruction (%#)', (path, body) => fixture(async f => {
    const events = await recipients(f, modes[0]);
    const source = { operationId: 'authorized-source', url: 'https://api.github.com/repos/another/service' };
    const original = await f.capability.fetch(wire('source', source));
    expect(original.status).toBe(200);
    const bytes = await original.text();
    const receipt = async () => {
      const response = await f.capability.fetch(wire('receipt', { operationId: source.operationId }));
      expect(response.status).toBe(200);
      return response.json();
    };
    const before = await receipt();
    expect(before).toMatchObject({ phase: 'completed', operationCount: 1 });
    expect(events).toMatchObject([{ method: 'GET', url: source.url }]);
    for (const reload of [false, true]) {
      if (reload) f.restart();
      await expect(parseDispatcherOperation(wire(path, body))).rejects.toThrow('Dispatcher route denied');
      const denied = await f.capability.fetch(wire(path, body));
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({ code: 'OPERATOR_CAPABILITY_DENIED', reason: 'policy-denied', disposition: 'operation-local' });
      expect(await receipt()).toEqual(before);
      const cached = await f.capability.fetch(wire('source', source));
      expect(cached.status).toBe(200);
      expect(await cached.text()).toBe(bytes);
      expect(events).toMatchObject([{ method: 'GET', url: source.url }]);
      expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
      expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    }
  }, protectedTools));
});
