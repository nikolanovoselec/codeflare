/**
 * CI-only workerd harness. Fixture RPC endpoints expose production primitives for behavioral tests.
 * Synthetic identity/outbound services and deliberate lost-response/eviction faults are not production
 * authorization logic. The adjacent Wrangler file is isolated from deployment configuration.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
import { briefBundle } from './brief-child';
export { FixtureBriefSource } from './brief-child';
import { bundledDispatcherOAuth } from './dispatcher-bundled-oauth';
import { ownerRpcFixture, type FixtureOwnerRpc } from './dispatcher-owner-rpc';
export { FixtureOwnerRpc } from './dispatcher-owner-rpc';
import { flueFixture, type FixtureTailInbox } from './flue-native-fixture';
export { FixtureFlueRoot, FixtureFlueTransport, FixtureTailProbe, FixtureTailInbox } from './flue-native-fixture';
import { loadOperatorWorker, type OperatorLoaderBinding } from '../../../operators/loader';
import { invokeDispatcherChild } from '../../../operators/dispatcher-child';
import { parseOperatorBundle, type OperatorBundle } from '../../../operators/distribution';
import { driveOperatorRuntime } from '../../../operators/runtime';
import type { DispatcherCapacityPolicy } from '../../../operators/dispatcher-capacity-limits';
import conductorBundle from './conductor-review.generated.json';

import { OperatorRegistry, type OperatorAdmissionRequest } from '../../../operators/registry';
import { OperatorActivity as ProductionActivity, type OperatorActivityPreparation } from '../../../operators/activity';
import { OperatorDispatcherTail as ProductionDispatcherTail } from '../../../operators/activity';
import { composedFixture, fixtureObservationId, observeBoundary, fixtureOperatorDispatcherTail, fixtureSubmissionRunning, fixtureFiberLifecycle, type RecoveryServices } from './dispatcher-composed-fixture';

/** Capture closed fixture evidence in its external DO, not a shared-isolate assumption. */
export class OperatorDispatcherTail extends ProductionDispatcherTail {
  override async tail(events: unknown): Promise<void> {
    const props = this.ctx.props as { activityId?: unknown; generation?: unknown };
    if (typeof props?.activityId === 'string' && typeof props.generation === 'number') {
      const env = this.env as unknown as { RECOVERY_SERVICES: DurableObjectNamespace<RecoveryServices> };
      await env.RECOVERY_SERVICES.getByName('services').recordTail(props.activityId, props.generation,
        fixtureOperatorDispatcherTail(events), fixtureSubmissionRunning(events), await fixtureFiberLifecycle(events));
    }
    await super.tail(events);
  }
}
export { OperatorActivity, OperatorDispatcherCapability, RecoveryServices, LlmInterceptor, GitHubInterceptor, EgressController } from './dispatcher-composed-fixture';
/** Native eviction fixture proves state survives a new DO instance, not isolate memory. */
export class FixtureActivity extends ProductionActivity {
  private readonly instanceId = crypto.randomUUID();
  getInstanceId(): string { return this.instanceId; }
  /** Fixture-private owner read; this capability is never bound into the child. */
  async facetBridgeBinding(): Promise<{ generation: number; status: string; deadline: number } | null> {
    const record = await this.ctx.storage.get<unknown>('admission') as {
      intent?: { deadline?: unknown }; drive?: { generation?: unknown; status?: unknown };
    } | undefined;
    const generation = record?.drive?.generation;
    const status = record?.drive?.status;
    const deadline = record?.intent?.deadline;
    if (!record || typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1
      || typeof status !== 'string' || typeof deadline !== 'number' || !Number.isFinite(deadline)) return null;
    return { generation, status, deadline };
  }
  /** Fixture-owner read avoids transporting opaque checkpoint/result values over RPC. */
  async journeySession(): Promise<{ sessionId: string | null } | null> {
    const detail = await this.getBrowserDetail();
    return detail ? { sessionId: detail.sessionId } : null;
  }
  evictForTest(): void { this.ctx.abort('Operator checkpoint fixture eviction'); }
}

/** Simulates one lost RPC response after receipt commit, without changing registry logic. */
export class FixtureRegistry extends OperatorRegistry {
  override async admit(request: OperatorAdmissionRequest) {
    const result = await super.admit(request);
    const faultKey = `fixture:lost:${request.activityId}`;
    if (result.ok && request.operatorId.startsWith('lost-response-') && !await this.ctx.storage.get(faultKey)) {
      await this.ctx.storage.put(faultKey, true);
      throw new Error('Fixture lost admission response after commit');
    }
    return result;
  }
}

export type ActivityFixtureCommand =
  | { action: 'prepare'; intent: OperatorActivityPreparation }
  | { action: 'start'; capability: string }
  | { action: 'start-webhook'; capability: string }
  | { action: 'continue-webhook'; capability: string; generation: number }
  | { action: 'observe' }
  | { action: 'begin-drive' }
  | { action: 'commit-drive'; generation: number; update: unknown }
  | { action: 'cancel-drive' }
  | { action: 'interrupt-drive'; generation: number }
  | { action: 'instance' }
  | { action: 'evict' }
  | { action: 'drive-runtime'; failure?: 'throw' | 'oversized'; deadline?: number; expectedGeneration?: number;
      capacityPolicy?: DispatcherCapacityPolicy; responsePadding?: number; delayMs?: number };

export type RegistryFixtureCommand =
  | { action: 'create'; operatorId: string }
  | { action: 'approve'; operatorId: string; artifactDigest: string; expectedRevision: number }
  | { action: 'enable'; operatorId: string; enabled: boolean; expectedRevision: number }
  | { action: 'admit'; request: OperatorAdmissionRequest }
  | { action: 'receipt'; activityId: string };

interface FixtureEnv {
  LOADER: OperatorLoaderBinding;
  PARENT_SECRET: string;
  OPERATOR_REGISTRY: DurableObjectNamespace<OperatorRegistry>;
  ACTIVITY: DurableObjectNamespace<FixtureActivity>;
  TAIL_INBOX: DurableObjectNamespace<FixtureTailInbox>;
  OWNER_RPC: DurableObjectNamespace<FixtureOwnerRpc>;
}

/** Test-only RPC capability. Identity comes from the parent binding, not arguments. */
export class FixtureCapability extends WorkerEntrypoint<FixtureEnv> {
  identity(_spoofedIdentity: string): string {
    return (this.ctx.props as { principal: string }).principal;
  }
  driveGeneration(): number { return (this.ctx.props as { generation: number }).generation; }
}

const conductorObjects = new Map<string, Uint8Array>();

/** Deterministic transport fixture: no provider, Internet, credentials or billing. */
export class ConductorFixtureCapability extends WorkerEntrypoint<FixtureEnv> {
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const body = await request.json<Record<string, unknown>>();
    if (path === '/v1/session/ensure') return Response.json({ status: 'ready' });
    if (path === '/v1/storage/restore') return Response.json({ status: 'restored',
      path: '/run/codeflare/operator-resources/input/packet.json' });
    if (path === '/v1/pi/ensure') return Response.json({ ready: true, conversationId: 'conversation-1' });
    if (path === '/v1/pi/tasks') return Response.json({ taskId: body.taskId, status: 'completed' });
    if (path === '/v1/sync/seal') {
      const packetDigest = 'a'.repeat(64);
      const files = [];
      for (const lane of ['code-reviewer', 'spec-reviewer', 'doc-updater']) {
        const bytes = new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, lane, packetDigest,
          head: 'b'.repeat(40), generation: 1, complete: true, omissions: [], findings: [] }));
        const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
          .map(byte => byte.toString(16).padStart(2, '0')).join('');
        conductorObjects.set(`Operators/reports/${lane}.json`, bytes);
        files.push({ path: `reports/${lane}.json`, size: bytes.byteLength, sha256 });
      }
      const manifest = new TextEncoder().encode(JSON.stringify({ operationId: body.operationId, files }));
      const manifestDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', manifest)))
        .map(byte => byte.toString(16).padStart(2, '0')).join('');
      conductorObjects.set('.codeflare/operators/conductor-activity/review-generation-1/manifest.json', manifest);
      return Response.json({ status: 'sealed', manifestDigest,
        prefix: '.codeflare/operators/conductor-activity/review-generation-1/', filePrefix: 'Operators/' });
    }
    if (path === '/v1/storage/read') {
      const bytes = conductorObjects.get(String(body.key));
      return bytes ? Response.json({ bytes: btoa(String.fromCharCode(...bytes)) })
        : Response.json({ error: 'Not found' }, { status: 404 });
    }
    if (path === '/v1/session/stop') return Response.json({ status: 'stopped' });
    return Response.json({ error: 'Not found' }, { status: 404 });
  }
}

/** Deterministic transport fixture: no provider, Internet, credentials or billing. */
export class FixtureOutbound extends WorkerEntrypoint<FixtureEnv> {
  fetch(request: Request): Response {
    if (new URL(request.url).hostname !== 'inference.example.test') {
      return new Response('denied', { status: 403 });
    }
    return Response.json({ principal: (this.ctx.props as { principal: string }).principal, intercepted: true });
  }
}

const bundle: OperatorBundle = {
  schemaVersion: 1, interfaceVersion: 1,
  compatibilityDate: '2026-02-05', compatibilityFlags: ['nodejs_compat'],
  mainModule: 'index.js',
  modules: { 'index.js': { js: `
    let counter = 0;
    export default {
      async fetch(request, env) {
        const path = new URL(request.url).pathname;
        if (path === '/identity') return Response.json({
          principal: await env.OPERATOR.identity('attacker'), bindings: Object.keys(env)
        });
        if (path === '/allowed') return fetch('https://inference.example.test/v1/responses');
        if (path === '/denied') return fetch('https://denied.example.test/');
        return Response.json({ counter: ++counter });
      }
    };
  ` } },
};

async function loadConductorBundle(env: FixtureEnv, capability: Fetcher): Promise<Fetcher> {
  const bytes = new TextEncoder().encode(JSON.stringify(conductorBundle));
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  return loadOperatorWorker(env.LOADER, await parseOperatorBundle(bytes, digest), capability, null);
}

export default {
  async fetch(request: Request, env: FixtureEnv, ctx: ExecutionContext): Promise<Response> {
    const observationId = fixtureObservationId(request);
    observeBoundary(observationId, 'worker-entered');
    const entrypoints = (ctx as unknown as { exports: Record<string,
      (options: { props: { principal: string; generation?: number } }) => Fetcher> }).exports;
    const props = { principal: 'fixture-owner' };
    try {
      const url = new URL(request.url);
      // Ordinary Wrangler-packaged public SDK auth only; no Flue/Activity execution.
      if (url.pathname === '/dispatcher-bundled-oauth') return await bundledDispatcherOAuth();
      if (url.pathname === '/brief' && request.method === 'POST') {
        const { repository, generation, input } = await request.json<{ repository: string; generation: number; input: unknown }>();
        const owner = repository === 'other/c' ? 'two' : 'one';
        if (request.headers.get('authorization') !== `synthetic-parent-only:${owner}`
          || request.headers.get('cf-access-jwt-assertion') !== `synthetic-assertion:${owner}`) {
          return new Response(null, { status: 403 });
        }
        const capability = entrypoints.FixtureBriefSource({ props: { principal: repository, generation } });
        return invokeDispatcherChild(env.LOADER, briefBundle, capability, input);
      }
      // This route exercises owner/send RPC only; it never enters Flue/Activity.
      if (url.pathname === '/dispatcher-owner-rpc') return ownerRpcFixture(request, env);
      if (url.pathname === '/dispatcher-composed') {
        try { return await composedFixture(request, env as unknown as Parameters<typeof composedFixture>[1]); }
        catch {
          // Retain a closed asynchronous failure boundary, never its raw exception.
          observeBoundary(observationId, 'worker-rejected');
          console.warn('Native composed fixture failed', { category: 'composed-fixture-rejected', status: 500 });
          return Response.json({ category: 'composed-fixture-rejected' }, { status: 500 });
        }
      }
      if (url.pathname === '/flue') {
        return await flueFixture(request, env as unknown as Parameters<typeof flueFixture>[1]);
      }
      if (url.pathname === '/flue-tail' && request.method === 'GET') {
        const activityId = url.searchParams.get('activity');
        if (!activityId || !/^[A-Za-z0-9_-]{1,128}$/.test(activityId)) return new Response('Invalid activity', { status: 400 });
        return Response.json(await env.TAIL_INBOX.getByName(activityId).snapshot());
      }
      if (url.pathname === '/activity') {
        const activity = env.ACTIVITY.getByName(url.searchParams.get('activity') ?? 'default');
        const command = await request.json<ActivityFixtureCommand>();
        switch (command.action) {
          case 'drive-runtime': {
            const failure = command.failure;
            const runtimeBundle: OperatorBundle = { ...bundle, modules: { 'index.js': { js: `
              let isolateCounter = 0;
              export default { async fetch(request, env) {
                ${failure === 'throw' ? 'throw new Error("uncertain fixture failure");' : ''}
                ${failure === 'oversized' ? 'return new Response("x".repeat(65537), {headers:{"content-type":"application/json"}});' : ''}
                ${command.delayMs === undefined ? '' : `await new Promise(resolve => setTimeout(resolve, ${JSON.stringify(command.delayMs)}));`}
                const input = await request.json();
                if (input.schemaVersion !== 1 || input.generation !== await env.OPERATOR.driveGeneration()) {
                  return new Response('invalid generation binding', {status:400});
                }
                const step = (input.checkpoint?.step ?? 0) + 1;
                return Response.json({schemaVersion:1, status:step === 1 ? 'waiting' : 'completed',
                  checkpoint:{step}, result:{action:input.action, activityId:input.activityId,
                    principal:await env.OPERATOR.identity('attacker'), isolateCounter:++isolateCounter,
                    ${command.responsePadding === undefined ? '' : `padding:'x'.repeat(${JSON.stringify(command.responsePadding)}),`} }});
              }};
            ` } } };
            return Response.json(await driveOperatorRuntime({
              activity, activityId: url.searchParams.get('activity') ?? 'default',
              deadline: command.deadline ?? Date.now() + 60_000, loader: env.LOADER, bundle: runtimeBundle,
              capacityPolicy: command.capacityPolicy,
              ...(command.expectedGeneration === undefined ? {} : { expectedGeneration: command.expectedGeneration }),
              bind: generation => ({
                capability: entrypoints.FixtureCapability({ props: { ...props, generation } }),
                outbound: entrypoints.FixtureOutbound({ props: { ...props, generation } }),
              }),
            }));
          }
          case 'prepare': return Response.json(await activity.prepare(command.intent));
          case 'start': return Response.json(await activity.start(command.capability));
          case 'start-webhook': return Response.json(await activity.startWebhook(command.capability));
          case 'continue-webhook': return Response.json(await activity.continueWebhook(command.capability, command.generation));
          case 'observe': return Response.json(await activity.getAdmission());
          case 'begin-drive': return Response.json(await activity.beginDrive());
          case 'commit-drive': return Response.json(await activity.commitDrive(command.generation, command.update));
          case 'cancel-drive': return Response.json(await activity.cancelDrive());
          case 'interrupt-drive': return Response.json(await activity.interruptDrive(command.generation));
          case 'instance': return Response.json(await activity.getInstanceId());
          case 'evict':
            await activity.evictForTest().catch(() => {});
            return Response.json({ evicted: true });
        }
      }
      if (url.pathname === '/registry') {
        const registry = env.OPERATOR_REGISTRY.getByName(url.searchParams.get('fixture') ?? 'default');
        const command = await request.json<RegistryFixtureCommand>();
        switch (command.action) {
          case 'create': return Response.json(await registry.create(command.operatorId));
          case 'approve': return Response.json(await registry.approve(command.operatorId, command.artifactDigest, command.expectedRevision));
          case 'enable': return Response.json(await registry.setEnabled(command.operatorId, command.enabled, command.expectedRevision));
          case 'admit': return Response.json(await registry.admit(command.request));
          case 'receipt': return Response.json(await registry.getReceipt(command.activityId));
        }
      }
      const create = () => loadOperatorWorker(env.LOADER, bundle,
        entrypoints.FixtureCapability({ props }), entrypoints.FixtureOutbound({ props }));
      if (url.pathname === '/fresh') {
        const first = await create().fetch(new Request('https://child.test/count'));
        const second = await create().fetch(new Request('https://child.test/count'));
        return Response.json([await first.json(), await second.json()]);
      }
      if (url.pathname === '/conductor-publication-producer' && request.method === 'POST') {
        const input = await request.json<{ bundleJson: string; bundleDigest: string; producerSource: string;
          mode: string; previous: unknown; round: number }>();
        const compiled = await parseOperatorBundle(new TextEncoder().encode(input.bundleJson), input.bundleDigest);
        const producer = (env.LOADER as unknown as WorkerLoader).load({ compatibilityDate: compiled.compatibilityDate,
          compatibilityFlags: compiled.compatibilityFlags, mainModule: 'producer-fixture.js',
          modules: { ...compiled.modules, 'producer-fixture.js': { js: input.producerSource } },
          env: {}, globalOutbound: null }).getEntrypoint();
        return producer.fetch(new Request('https://producer.internal/', { method: 'POST',
          body: JSON.stringify({ mode: input.mode, previous: input.previous, round: input.round }) }));
      }
      if (url.pathname === '/conductor-bundle') {
        const loaded = await loadConductorBundle(env, entrypoints.ConductorFixtureCapability({ props }));
        const invocation = { input: { roundGeneration: 1,
          packet: { reference: 'prepared-review-packet-1', digest: 'a'.repeat(64) } },
          attachments: [{ name: 'packet.json', mediaType: 'application/json', size: 128,
            sha256: 'a'.repeat(64), locator: 'packet-1' }] };
        return loaded.fetch(new Request('https://operator.internal/drive', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ generation: 1, invocation }) }));
      }
      return await create().fetch(request);
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : 'fixture failed' }, { status: 500 });
    }
  },
};
