import { describe, it, expect, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { DurableObject as NativeDurableObject } from 'cloudflare:workers';

vi.mock('../../lib/r2-config', () => ({
  getR2Config: vi.fn().mockResolvedValue({ accountId: 'test-account', endpoint: 'https://r2.test' }),
}));

vi.mock('../../lib/logger', () => ({
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn().mockReturnThis(),
  })),
}));

vi.mock('@cloudflare/containers', () => ({
  Container: class MockContainer {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
    async fetch(): Promise<Response> { return new Response('base fetch', { status: 200 }); }
    async destroy(): Promise<void> {}
    async getState(): Promise<{ status: string }> { return { status: 'running' }; }
    async getActivityInfo(): Promise<null> { return null; }
    async schedule(seconds: number, method: string, payload?: unknown) {
      return { taskId: 'mock-schedule', callback: method, payload, type: 'delayed' as const,
        time: Math.floor(Date.now() / 1000) + seconds, delayInSeconds: seconds };
    }
    async listSchedules(): Promise<unknown[]> { return []; }
    deleteSchedules(): void {}
    renewActivityTimeout(): void {}
    async stop(): Promise<void> {}
    onStart(): void {}
    onStop(): void {}
    onError(): void {}
    onActivityExpired(): void {}
    async startAndWaitForPorts(): Promise<void> {}
  },
}));

import { container as ContainerClass } from '../../container/index';
import { createMockKV } from '../helpers/mock-kv';
import { createMockSessionD1 } from '../helpers/mock-session-d1';

const CONTAINER_TOKEN = 'existing-token';
const PI_WEB_SESSION = 'abcdef1234567890';
const PI_WEB_WS = `/api/pi-web/${PI_WEB_SESSION}/g/7/ws`;

type PortBehaviour = 'answers-with-socket' | 'throws';

type ContainerSide = {
  readonly send: (data: string | ArrayBuffer | ArrayBufferView) => Promise<void>;
  readonly close: (code?: number, reason?: string) => Promise<void>;
  readonly raiseError: () => Promise<void>;
  readonly reportAbnormalClose: () => Promise<void>;
  readonly deliverOnHandedOverSocket: (data: string) => Promise<void>;
  readonly pendingTimers: () => Promise<number>;
  readonly advanceClock: (milliseconds: number) => Promise<void>;
  readonly received: unknown[];
  readonly closes: { code: number; reason: string }[];
};

type RelayFixture = {
  readonly response: Response;
  readonly client: WebSocket;
  readonly container: ContainerSide;
  readonly wasStarted: () => boolean;
  readonly lifecycleGeneration: () => unknown;
  readonly privateRequests: readonly { url: string; method: string; authorization: string | null }[];
  readonly reconnect: () => Promise<Response>;
};

type RecordedEvents = {
  readonly messages: unknown[];
  readonly closes: { code: number; reason: string }[];
};

function recordEvents(socket: WebSocket): RecordedEvents {
  const messages: unknown[] = [];
  const closes: { code: number; reason: string }[] = [];
  socket.addEventListener('message', event => { messages.push(event.data); });
  socket.addEventListener('close', event => { closes.push({ code: event.code, reason: event.reason }); });
  return { messages, closes };
}

async function upgrade(options: {
  readonly path: string;
  readonly sdkRunning: boolean;
  readonly port: PortBehaviour;
  readonly httpMethod?: 'GET' | 'HEAD';
  readonly readOwner?: string;
  readonly shutdownTiming?: 'before-request' | 'during-forward';
  readonly beforeReadPort?: (instance: ContainerClass) => void;
  readonly duringReadPort?: (instance: ContainerClass) => void;
}): Promise<{ response: Response; fixture: Omit<RelayFixture, 'response' | 'client'> }> {
  const persisted = new Map<string, unknown>([['containerAuthToken', CONTAINER_TOKEN], ['lifecycleGeneration', 7]]);
  const mockKV = createMockKV();
  const piWeb = options.path.startsWith(`/api/pi-web/${PI_WEB_SESSION}/`);
  if (piWeb) {
    // The native relay is downstream of owner/generation admission, so give
    // this process a matching ordinary session and durable runtime identity.
    persisted.set('bucketName', 'test-bucket');
    persisted.set('_sessionId', PI_WEB_SESSION);
    persisted.set('userEmail', 'owner@example.test');
    if (options.shutdownTiming) persisted.set('hermes:direct-generation', 7);
    mockKV._set(`session:test-bucket:${PI_WEB_SESSION}`, {
      id: PI_WEB_SESSION, status: 'running', lifecycleGeneration: 7, agentType: 'pi', workspace: 'terminal',
      ...(options.shutdownTiming === 'before-request' && { shutdown: { intent: 'stop-fixture', phase: 'saving', delete: false } }),
    });
  }
  let started = false;
  // Sockets must be created inside the Durable Object's own I/O context, so the
  // fake private port builds the pair and the test drives the container end
  // through the same Durable Object context.
  let containerEnd: WebSocket | null = null;
  let containerOwnClientFacingEnd: WebSocket | null = null;
  const received: unknown[] = [];
  const closes: { code: number; reason: string }[] = [];

  const privateRequests: { url: string; method: string; authorization: string | null }[] = [];
  const portFetch = vi.fn(async (input: Request | string, init?: RequestInit): Promise<Response> => {
    const request = typeof input === 'string' ? new Request(input, init) : input;
    if (new URL(request.url).pathname === '/health') {
      return new Response(null, { status: options.port === 'throws' ? 503 : 200 });
    }
    privateRequests.push({ url: request.url, method: request.method, authorization: request.headers.get('Authorization') });
    if (options.port === 'throws') throw new Error('no existing process');
    if (options.shutdownTiming === 'during-forward') {
      mockKV._set(`session:test-bucket:${PI_WEB_SESSION}`, {
        id: PI_WEB_SESSION, status: 'running', lifecycleGeneration: 7, agentType: 'pi', workspace: 'terminal',
        shutdown: { intent: 'stop-fixture', phase: 'saving', delete: false },
      });
    }
    if (options.httpMethod) {
      options.duringReadPort?.(instance);
      const body = request.method === 'HEAD' ? null : new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode('private app '));
          controller.enqueue(encoder.encode('asset'));
          controller.close();
        },
      });
      return new Response(body);
    }
    const pair = new WebSocketPair();
    containerOwnClientFacingEnd = pair[0];
    containerEnd = pair[1];
    pair[1].accept();
    pair[1].addEventListener('message', event => { received.push(event.data); });
    pair[1].addEventListener('close', event => { closes.push({ code: event.code, reason: event.reason }); });
    return new Response(null, { status: 101, webSocket: pair[0] });
  });
  let initialized: Promise<void> | undefined;
  let beforeReadPort: (() => void) | undefined;
  const ctx = {
    storage: {
      get: vi.fn(async (key: string) => {
        if (key === 'containerAuthToken' && beforeReadPort) {
          const change = beforeReadPort;
          beforeReadPort = undefined;
          await Promise.resolve();
          change();
        }
        return persisted.get(key) ?? null;
      }),
      put: vi.fn(async (key: string, value: unknown) => { persisted.set(key, value); }),
      delete: vi.fn().mockResolvedValue(undefined),
      deleteAll: vi.fn().mockResolvedValue(undefined),
      setAlarm: vi.fn().mockResolvedValue(undefined),
      deleteAlarm: vi.fn().mockResolvedValue(undefined),
      transaction: vi.fn(async (fn: (txn: unknown) => Promise<unknown>) => fn({})),
    },
    id: { toString: () => 'test-do-id-hex' },
    blockConcurrencyWhile: vi.fn((fn: () => Promise<void>) => { initialized = fn(); return initialized; }),
    waitUntil: vi.fn(),
    container: {
      running: options.sdkRunning,
      getTcpPort: vi.fn().mockReturnValue({ fetch: portFetch }),
      start: vi.fn(() => { started = true; throw new Error('replacement started'); }),
      destroy: vi.fn(),
      monitor: vi.fn(() => new Promise<void>(() => {})),
      signal: vi.fn(),
    },
  };
  const environment = {
    ...(options.shutdownTiming && { ENTERPRISE_MODE: 'active' }),
    R2_ACCOUNT_ID: 'test-account',
    R2_ENDPOINT: 'https://r2.test',
    R2_ACCESS_KEY_ID: 'test-key',
    R2_SECRET_ACCESS_KEY: 'test-secret',
    KV: mockKV,
    USAGE_DB: createMockSessionD1(mockKV),
  };
  // The harness fakes the Cloudflare platform collaborators with partial stand-ins.
  const instance = new ContainerClass(ctx as never, environment as never);
  const namespace = (env as unknown as { OPERATOR_ACTIVITY: DurableObjectNamespace }).OPERATOR_ACTIVITY;
  const nativeStub = namespace.getByName(`terminal-relay-fixture-${crypto.randomUUID()}`);
  // The fixture namespace is a native Durable Object; runInDurableObject needs that typing.
  const nativeObjectStub = nativeStub as DurableObjectStub<NativeDurableObject>;
  await runInDurableObject<NativeDurableObject, void>(nativeObjectStub, async nativeInstance => {
    nativeInstance.fetch = async (request: Request) => {
      await initialized;
      if (options.readOwner !== undefined) {
        if (options.beforeReadPort) beforeReadPort = () => options.beforeReadPort?.(instance);
        return instance.forwardPiWebRead(request, { bucket: 'test-bucket', sessionId: PI_WEB_SESSION,
          email: options.readOwner, generation: 7 });
      }
      return instance.fetch(request);
    };
  });
  // Each request reuses the same existing-process stand-in, storage and coordinator.
  const reconnect = () => nativeStub.fetch(new Request(`https://codeflare.ch${options.path}?reconnect=a%2Fb`, {
    method: options.httpMethod ?? 'GET',
    headers: {
      ...(!options.httpMethod && { Upgrade: 'websocket' }),
      ...(piWeb && { 'X-Codeflare-Pi-Generation': '7', 'X-Forwarded-Host': 'codeflare.ch', 'X-Forwarded-Proto': 'https' }),
    },
  }));
  const response = await reconnect();
  const inDurableObject = (act: (end: WebSocket) => void): Promise<void> =>
    runInDurableObject<NativeDurableObject, void>(nativeObjectStub, async () => {
      if (!containerEnd) throw new Error('the container end does not exist: the private port was never reached');
      act(containerEnd);
    });
  return {
    response,
    fixture: {
      container: {
        send: data => inDurableObject(end => end.send(data)),
        close: (code, reason) => inDurableObject(end => end.close(code, reason)),
        // Delivers a frame to whoever listens on the socket the container handed
        // over: only a Durable Object relay is listening there.
        deliverOnHandedOverSocket: data => inDurableObject(() => {
          if (!containerOwnClientFacingEnd) throw new Error('the container handed over no socket');
          containerOwnClientFacingEnd.dispatchEvent(new MessageEvent('message', { data }));
        }),
        // A WebSocket cannot be made to fail natively; an error event raised on
        // the socket the container handed over is what a transport failure
        // delivers to whoever listens on it.
        raiseError: () => inDurableObject(() => {
          if (!containerOwnClientFacingEnd) throw new Error('the container handed over no socket');
          containerOwnClientFacingEnd.dispatchEvent(new Event('error'));
        }),
        // An abnormal close (1006) cannot be sent natively either; the closing
        // handshake is reported to listeners as a close event.
        reportAbnormalClose: () => inDurableObject(() => {
          if (!containerOwnClientFacingEnd) throw new Error('the container handed over no socket');
          containerOwnClientFacingEnd.dispatchEvent(new CloseEvent('close', { code: 1006, reason: '' }));
        }),
        // Timers armed by the relay fire in the Durable Object's I/O context, so
        // the fake clock must be advanced from inside that same context.
        // Counts fake timers still pending, read inside the Durable Object context
        // where the relay arms its interval.
        pendingTimers: async () => {
          let count = -1;
          await runInDurableObject<NativeDurableObject, void>(nativeObjectStub, async () => { count = vi.getTimerCount(); });
          return count;
        },
        advanceClock: milliseconds => runInDurableObject<NativeDurableObject, void>(nativeObjectStub, async () => {
          await vi.advanceTimersByTimeAsync(milliseconds);
        }),
        received,
        closes,
      },
      wasStarted: () => started,
      lifecycleGeneration: () => persisted.get('lifecycleGeneration'),
      privateRequests,
      reconnect,
    },
  };
}

async function openRelay(path = '/terminal', sdkRunning = true): Promise<RelayFixture> {
  const { response, fixture } = await upgrade({ path, sdkRunning, port: 'answers-with-socket' });
  expect(response.status, 'upgrade to a running container must answer 101').toBe(101);
  const client = response.webSocket;
  if (!client) throw new Error('101 response carried no webSocket: the client has nothing to talk to; return the relayed client end');
  client.accept();
  return { response, client, ...fixture };
}

async function eventually<T>(read: () => T | undefined, what: string): Promise<T> {
  const value = await vi.waitFor(() => {
    const found = read();
    if (found === undefined) throw new Error(what);
    return found;
  }, { timeout: 1000 });
  return value;
}

async function withRelay(
  options: { path?: string; sdkRunning?: boolean },
  body: (relay: RelayFixture) => Promise<void>,
): Promise<void> {
  const relay = await openRelay(options.path, options.sdkRunning);
  try {
    await body(relay);
  } finally {
    try { relay.client.close(1000); } catch { /* already closed by the scenario */ }
  }
}

function bytesOf(frame: unknown): Uint8Array {
  if (!(frame instanceof ArrayBuffer)) throw new Error('expected a binary frame (ArrayBuffer)');
  return new Uint8Array(frame);
}

describe('terminal and IDE WebSocket relay owned by the Container Durable Object', () => {
  const expectDurableObjectOwnsRelay = async (relay: RelayFixture) => {
    const seen = recordEvents(relay.client);
    await relay.container.deliverOnHandedOverSocket('owned-probe');
    await eventually(
      () => seen.messages[0],
      'WHAT: nothing listens on the socket the container handed over. WHY: the client holds the container\'s own unaccepted socket, which dies when the Durable Object shuts down at an alarm boundary. HOW: accept both ends and relay through a Durable Object-owned WebSocketPair.',
    );
    expect(seen.messages[0]).toBe('owned-probe');
  };

  it.each(['/terminal', '/api/vscode/abcdef1234567890/ws'])(
    'a %s upgrade to a running container answers 101 with a socket the Durable Object owns, not the container socket',
    path => withRelay({ path }, expectDurableObjectOwnsRelay),
  );

  it('a container frame reaches the client through a relay the Durable Object owns', () =>
    withRelay({}, async relay => {
      const seen = recordEvents(relay.client);
      await relay.container.send('hello from container');
      await eventually(() => seen.messages[0], 'client must receive the container frame');
      expect(seen.messages).toEqual(['hello from container']);
      await expectDurableObjectOwnsRelay(relay);
    }));

  it('frames flow both ways, including a binary frame', () =>
    withRelay({}, async relay => {
      const atClient = recordEvents(relay.client);
      const binary = Uint8Array.from({ length: 4096 }, (_, index) => index % 251);

      relay.client.send('keystroke');
      relay.client.send(binary);
      await relay.container.send('prompt');
      await relay.container.send(binary);

      await eventually(() => relay.container.received[1], 'container must receive both client frames');
      await eventually(() => atClient.messages[1], 'client must receive both container frames');
      expect(relay.container.received[0]).toBe('keystroke');
      expect(bytesOf(relay.container.received[1])).toEqual(binary);
      expect(atClient.messages[0]).toBe('prompt');
      expect(bytesOf(atClient.messages[1])).toEqual(binary);
      expect(relay.wasStarted()).toBe(false);
    }));

  it('a container close with code 1012 and reason "restart" reaches the client unchanged', () =>
    withRelay({}, async relay => {
      const seen = recordEvents(relay.client);
      await relay.container.close(1012, 'restart');
      await eventually(() => seen.closes[0], 'client must see a close');
      expect(seen.closes[0]).toEqual({ code: 1012, reason: 'restart' });
    }));

  it.each<{ how: string; closeContainer: (container: ContainerSide) => Promise<void> }>([
    { how: 'with 1000', closeContainer: container => container.close(1000) },
    { how: 'without a status (1005)', closeContainer: container => container.close() },
  ])(
    'a container close $how reaches the client as a final 1000',
    ({ closeContainer }) => withRelay({}, async relay => {
      const seen = recordEvents(relay.client);
      await closeContainer(relay.container);
      await eventually(() => seen.closes[0], 'client must see a close');
      expect(
        seen.closes[0].code,
        'Normal and absent-status closes remain final, distinct from abnormal terminal transport loss.',
      ).toBe(1000);
    }),
  );

  it('REQ-SESSION-012 AC7: abnormal terminal upstream close delivers 1011 and a reconnect restores I/O on the same generation without starting', () =>
    withRelay({ sdkRunning: false }, async relay => {
      const first = recordEvents(relay.client);
      await relay.container.send('before interruption');
      await eventually(() => first.messages[0], 'original transport must deliver output');
      // No preceding error event: the upstream reports reserved 1006 locally.
      await relay.container.reportAbnormalClose();
      await eventually(() => first.closes[0], 'client must receive the relay close');
      expect(first.closes).toEqual([{ code: 1011, reason: '' }]);

      // Native transport layer only: browser backoff/restore consumption is
      // covered separately in terminal.test.ts, not in this Workers fixture.
      const response = await relay.reconnect();
      expect(response.status).toBe(101);
      const recovered = response.webSocket;
      if (!recovered) throw new Error('reconnect did not return a socket');
      recovered.accept();
      try {
        const seen = recordEvents(recovered);
        const restore = JSON.stringify({ type: 'restore', state: 'before interruption' });
        await relay.container.send(restore);
        recovered.send('fresh input\r');
        await eventually(() => relay.container.received[0], 'same process must receive fresh input');
        expect(relay.container.received[0]).toBe('fresh input\r');
        await relay.container.send('fresh output');
        await eventually(() => seen.messages[1], 'reconnected transport must deliver restore and new output');
        expect(seen.messages).toEqual([restore, 'fresh output']);
        expect(relay.wasStarted()).toBe(false);
        expect(relay.lifecycleGeneration()).toBe(7);
      } finally {
        recovered.close(1000);
      }
    }));

  it('IDE abnormal upstream close retains its existing final 1000 policy', () =>
    withRelay({ path: '/api/vscode/abcdef1234567890/ws' }, async relay => {
      const seen = recordEvents(relay.client);
      await relay.container.reportAbnormalClose();
      await eventually(() => seen.closes[0], 'IDE client must see a close');
      expect(seen.closes).toEqual([{ code: 1000, reason: '' }]);
    }));

  it.each([
    { code: 1000, reason: 'finished' },
    { code: 4503, reason: 'container-stopped' },
    { code: 1011, reason: 'dashboard-disconnect' },
  ])('upstream close $code preserves reason "$reason"', ({ code, reason }) =>
    withRelay({}, async relay => {
      const seen = recordEvents(relay.client);
      await relay.container.close(code, reason);
      await eventually(() => seen.closes[0], 'client must receive close and reason unchanged');
      expect(seen.closes).toEqual([{ code, reason }]);
    }));

  it('a container socket error closes the client with 1011 so the client reconnects', () =>
    withRelay({}, async relay => {
      const seen = recordEvents(relay.client);
      await relay.container.raiseError();
      await eventually(() => seen.closes[0], 'WHAT: the client socket stayed open after the container socket reported an error. WHY: the client cannot reconnect. HOW: close the client end with 1011 on container error.');
      expect(seen.closes[0].code).toBe(1011);
    }));

  it('a client close ends the container socket as well', () =>
    withRelay({}, async relay => {
      relay.client.close(1000, 'bye');
      await eventually(() => relay.container.closes[0], 'container end must be closed after the client closes');
      expect(relay.container.closes).toHaveLength(1);
    }));

  it('an upgrade is relayed without starting the container while the SDK running flag is false', () =>
    withRelay({ sdkRunning: false }, async relay => {
      const seen = recordEvents(relay.client);
      await relay.container.send('still alive');
      await eventually(() => seen.messages[0], 'client must receive the container frame');
      expect(seen.messages).toEqual(['still alive']);
      expect(relay.wasStarted()).toBe(false);
      expect(relay.lifecycleGeneration()).toBe(7);
    }));

  it('an upgrade to a container whose private port does not answer returns 503 and never starts it', async () => {
    const { response, fixture } = await upgrade({ path: '/terminal', sdkRunning: false, port: 'throws' });
    expect(response.status).toBe(503);
    expect(response.webSocket).toBeNull();
    expect(fixture.wasStarted()).toBe(false);
    expect(fixture.lifecycleGeneration()).toBe(7);
  });
  it('REQ-AGENT-272 AC5: relays a scoped Pi web upgrade through the existing authenticated private port despite a stale SDK running hint', () =>
    withRelay({ path: PI_WEB_WS, sdkRunning: false }, async relay => {
      await expectDurableObjectOwnsRelay(relay);
      relay.client.send('pi-web browser frame');
      expect(await eventually(() => relay.container.received[0], 'the private socket must receive the frame')).toBe('pi-web browser frame');
      expect(relay.privateRequests).toEqual([{
        url: `http://container${PI_WEB_WS}?reconnect=a%2Fb`, method: 'GET', authorization: `Bearer ${CONTAINER_TOKEN}`,
      }]);
      expect(relay.wasStarted()).toBe(false);
    }));

  it('REQ-AGENT-272 AC5: returns Pi web HTTP responses from the authenticated existing process without starting it', async () => {
    const path = '/api/pi-web/abcdef1234567890/g/7/assets/main.js';
    const { response, fixture } = await upgrade({ path, sdkRunning: true, port: 'answers-with-socket', httpMethod: 'GET' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('private app asset');
    expect(fixture.privateRequests).toEqual([{
      url: `http://container${path}?reconnect=a%2Fb`, method: 'GET', authorization: `Bearer ${CONTAINER_TOKEN}`,
    }]);
    expect(fixture.wasStarted()).toBe(false);
  });

  it('REQ-AGENT-272 AC5: an owned passive GET preserves the private response body and exact scoped URL', async () => {
    const path = `/api/pi-web/${PI_WEB_SESSION}/g/7/assets/main.js`;
    const { response, fixture } = await upgrade({ path, sdkRunning: false, port: 'answers-with-socket',
      httpMethod: 'GET', readOwner: 'owner@example.test' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('private app asset');
    expect(fixture.privateRequests).toEqual([{
      url: `http://container${path}?reconnect=a%2Fb`, method: 'GET', authorization: `Bearer ${CONTAINER_TOKEN}`,
    }]);
    expect(fixture.wasStarted()).toBe(false);
    expect(fixture.lifecycleGeneration()).toBe(7);
  });

  it('REQ-AGENT-272 AC5: forwards a scoped HEAD to the existing Pi web port without a response body', async () => {
    const path = `/api/pi-web/${PI_WEB_SESSION}/g/7/assets/main.js`;
    const { response, fixture } = await upgrade({ path, sdkRunning: false, port: 'answers-with-socket',
      httpMethod: 'HEAD', readOwner: 'owner@example.test' });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(fixture.privateRequests).toEqual([{
      url: `http://container${path}?reconnect=a%2Fb`, method: 'HEAD', authorization: `Bearer ${CONTAINER_TOKEN}`,
    }]);
    expect(fixture.wasStarted()).toBe(false);
    expect(fixture.lifecycleGeneration()).toBe(7);
  });

  it.each(['before-request', 'during-forward'] as const)(
    'rejects a passive Chat app read when graceful shutdown begins %s', async shutdownTiming => {
      const { response, fixture } = await upgrade({
        path: `/api/pi-web/${PI_WEB_SESSION}/g/7/app/`, sdkRunning: true, port: 'answers-with-socket',
        httpMethod: 'GET', readOwner: 'owner@example.test', shutdownTiming,
      });
      expect(response.status).toBe(409);
      expect(fixture.privateRequests).toHaveLength(shutdownTiming === 'before-request' ? 0 : 1);
      expect(fixture.wasStarted()).toBe(false);
    },
  );

  it('REQ-AGENT-272 AC5: a different principal cannot forward a passive Pi web app read', async () => {
    const { response, fixture } = await upgrade({ path: `/api/pi-web/${PI_WEB_SESSION}/g/7/assets/main.js`,
      sdkRunning: false, port: 'answers-with-socket', httpMethod: 'GET', readOwner: 'other@example.test' });
    expect(response.ok).toBe(false);
    expect(fixture.privateRequests).toEqual([]);
    expect(fixture.wasStarted()).toBe(false);
  });

  it('REQ-AGENT-272 AC5: discards the private response if the owner changes at the port', async () => {
    const { response, fixture } = await upgrade({ path: `/api/pi-web/${PI_WEB_SESSION}/g/7/assets/main.js`,
      sdkRunning: false, port: 'answers-with-socket', httpMethod: 'GET', readOwner: 'owner@example.test',
      duringReadPort: instance => { instance._userEmail = 'other@example.test'; } });
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain('private app asset');
    expect(fixture.privateRequests).toHaveLength(1);
    expect(fixture.wasStarted()).toBe(false);
  });

  it('REQ-AGENT-272 AC5: an owner change during an admitted read prevents private delivery', async () => {
    const { response, fixture } = await upgrade({ path: `/api/pi-web/${PI_WEB_SESSION}/g/7/assets/main.js`,
      sdkRunning: false, port: 'answers-with-socket', httpMethod: 'GET', readOwner: 'owner@example.test',
      beforeReadPort: instance => { instance._userEmail = 'other@example.test'; } });
    expect(response.status).toBe(409);
    expect(fixture.privateRequests).toEqual([]);
    expect(fixture.wasStarted()).toBe(false);
    expect(fixture.lifecycleGeneration()).toBe(7);
  });

  it('REQ-AGENT-272 AC5: reconnect after Pi web’s private process exits cannot start a new generation', async () => {
    const { response, fixture } = await upgrade({ path: PI_WEB_WS, sdkRunning: false, port: 'throws' });
    expect(response.status).toBe(503);
    expect(response.webSocket).toBeNull();
    expect((await fixture.reconnect()).status).toBe(503);
    expect(fixture.wasStarted()).toBe(false);
    expect(fixture.lifecycleGeneration()).toBe(7);
  });

  describe('keepalive while a relay is open', () => {
    const HEARTBEAT_FRAME = '{"type":"heartbeat"}';
    const HEARTBEAT_INTERVAL_MS = 15_000;

    const withFakeClock = async (body: () => Promise<void>): Promise<void> => {
      vi.useFakeTimers();
      try {
        await body();
      } finally {
        vi.useRealTimers();
      }
    };
    const heartbeatsAt = (frames: unknown[]): number => frames.filter(frame => frame === HEARTBEAT_FRAME).length;

    it('REQ-AGENT-272 AC5: a live but passive Pi web socket sends no terminal keepalive frames', () =>
      withFakeClock(() => withRelay({ path: PI_WEB_WS }, async relay => {
        await relay.container.advanceClock(3 * HEARTBEAT_INTERVAL_MS);
        relay.client.send('browser probe after idle');
        await eventually(() => relay.container.received.at(-1) === 'browser probe after idle' ? true : undefined,
          'the Pi web socket must still relay browser frames');
        expect(relay.container.received).toEqual(['browser probe after idle']);
      })));

    it('a /terminal relay sends the heartbeat frame to the container every 15 seconds and never to the client', () =>
      withFakeClock(() => withRelay({}, async relay => {
        const atClient = recordEvents(relay.client);

        await relay.container.advanceClock(HEARTBEAT_INTERVAL_MS - 1);
        expect(heartbeatsAt(relay.container.received), 'no heartbeat is due before 15 000 ms').toBe(0);

        await relay.container.advanceClock(1);
        expect(
          heartbeatsAt(relay.container.received),
          'WHAT: no {"type":"heartbeat"} frame reached the container end after 15 000 ms. WHY: a relay without periodic traffic is closed by the platform 20 ms after each 60 s alarm, so the terminal reconnects every minute. HOW: while the relay is open, send the heartbeat text frame to the container end every 15 000 ms.',
        ).toBe(1);

        await relay.container.advanceClock(2 * HEARTBEAT_INTERVAL_MS);
        expect(heartbeatsAt(relay.container.received), 'one heartbeat per 15 000 ms').toBe(3);
        expect(heartbeatsAt(atClient.messages), 'the browser client must never receive the heartbeat').toBe(0);
        expect(atClient.closes).toEqual([]);
      })));

    const NO_LEAKED_TIMER =
      'WHAT: the relay interval timer is still pending after the relay ended. WHY: a timer that outlives the relay keeps the Durable Object busy and sends into a dead socket forever. HOW: clear the interval on close and on error of both relay ends.';

    const expectRelayEndedCleanly = async (relay: RelayFixture, heartbeatsBeforeEnd: number): Promise<void> => {
      await relay.container.advanceClock(3 * HEARTBEAT_INTERVAL_MS);
      expect(heartbeatsAt(relay.container.received), 'heartbeats must stop once the relay is closed').toBe(heartbeatsBeforeEnd);
      expect(await relay.container.pendingTimers(), NO_LEAKED_TIMER).toBe(0);
    };

    it('the relay interval timer is pending while a /terminal relay is open', () =>
      withFakeClock(() => withRelay({}, async relay => {
        expect(await relay.container.pendingTimers(), 'the keepalive interval must be armed while the relay is open').toBe(1);
      })));

    it('no heartbeat is sent and no timer is left after the client closes the relay', () =>
      withFakeClock(() => withRelay({}, async relay => {
        await relay.container.advanceClock(HEARTBEAT_INTERVAL_MS);
        const beforeClose = heartbeatsAt(relay.container.received);

        relay.client.close(1000, 'bye');
        await relay.container.advanceClock(0);
        await eventually(() => relay.container.closes[0], 'container end must be closed after the client closes');

        await expectRelayEndedCleanly(relay, beforeClose);
      })));

    it('no heartbeat is sent and no timer is left after the container closes the relay', () =>
      withFakeClock(() => withRelay({}, async relay => {
        const seen = recordEvents(relay.client);
        await relay.container.advanceClock(HEARTBEAT_INTERVAL_MS);
        const beforeClose = heartbeatsAt(relay.container.received);

        await relay.container.close(1000);
        await relay.container.advanceClock(0);
        await eventually(() => seen.closes[0], 'client must see the container close');

        await expectRelayEndedCleanly(relay, beforeClose);
        expect(seen.closes).toHaveLength(1);
      })));

    it('no heartbeat is sent and no timer is left after the container socket errors', () =>
      withFakeClock(() => withRelay({}, async relay => {
        const seen = recordEvents(relay.client);
        await relay.container.advanceClock(HEARTBEAT_INTERVAL_MS);
        const beforeError = heartbeatsAt(relay.container.received);

        await relay.container.raiseError();
        await relay.container.advanceClock(0);
        await eventually(() => seen.closes[0], 'client must see the close after the container socket error');

        await expectRelayEndedCleanly(relay, beforeError);
        expect(seen.closes[0].code).toBe(1011);
      })));

    it('IDE case: a /api/vscode relay never sends the heartbeat frame to the IDE container end', () =>
      withFakeClock(() => withRelay({ path: '/api/vscode/abcdef1234567890/ws' }, async relay => {
        const atClient = recordEvents(relay.client);
        await relay.container.advanceClock(3 * HEARTBEAT_INTERVAL_MS);
        expect(
          heartbeatsAt(relay.container.received),
          'WHAT: an injected heartbeat text frame reached the IDE server. WHY: the IDE protocol is not known to ignore it and could corrupt the session. HOW: send the heartbeat on the /terminal relay only.',
        ).toBe(0);
        expect(heartbeatsAt(atClient.messages)).toBe(0);
      })));
  });
});
