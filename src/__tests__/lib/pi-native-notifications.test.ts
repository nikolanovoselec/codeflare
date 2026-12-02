import { afterEach, describe, expect, it, vi } from 'vitest';

const spawnMock = vi.hoisted(() => vi.fn(() => ({ unref: vi.fn() })));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));

const socket = vi.hoisted(() => ({ on: vi.fn(), setTimeout: vi.fn(), unref: vi.fn(), end: vi.fn() }));
const connectMock = vi.hoisted(() => vi.fn(() => socket));
vi.mock('node:net', () => ({ createConnection: connectMock }));

import nativeNotifications, {
  isPiRpcMode,
} from '../../../preseed/agents/pi/extensions/native-notifications';

type Handler = (event?: unknown, ctx?: { sessionManager: { getSessionId(): string } }) => Promise<void> | void;

function notificationRuntime(argv: readonly string[] = ['/usr/local/bin/pi']) {
  const handlers = new Map<string, Handler>();
  const channels = new Map<string, (data: unknown) => void>();
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  nativeNotifications({
    on: (event: string, handler: Handler) => { handlers.set(event, handler); },
    events: {
      on: (channel: string, handler: (data: unknown) => void) => {
        channels.set(channel, handler);
        return () => {};
      },
    },
  } as never, argv);
  return { handlers, channels, write };
}

describe('Pi native terminal notifications / REQ-TERM-024', () => {
  afterEach(() => {
    delete process.env.HERDR_ENV;
    delete process.env.CODEFLARE_PI_WEB_DAEMON;
    connectMock.mockClear();
    socket.end.mockClear();
    vi.restoreAllMocks();
    spawnMock.mockClear();
  });

  it('REQ-TERM-024 AC3: registers nothing and writes no bytes in RPC mode', () => {
    expect(isPiRpcMode(['/usr/local/bin/pi', '--mode', 'rpc', '--no-session'])).toBe(true);
    expect(isPiRpcMode(['/usr/local/bin/pi'])).toBe(false);

    const runtime = notificationRuntime(['/usr/local/bin/pi', '--mode', 'rpc', '--no-session']);
    expect(runtime.handlers.size).toBe(0);
    expect(runtime.channels.size).toBe(0);
    expect(runtime.write).not.toHaveBeenCalled();
  });

  it('sends fixed Vibe signals for the current conversation without writing RPC stdout', async () => {
    process.env.CODEFLARE_PI_WEB_DAEMON = '1';
    const runtime = notificationRuntime(['pi', '--mode', 'rpc']);
    runtime.channels.get('rpiv:ask-user:prompt')?.({ question: 'private' });
    expect(connectMock).not.toHaveBeenCalled();
    await runtime.handlers.get('session_start')?.({}, { sessionManager: { getSessionId: () => 'current-pi-id' } });
    await runtime.handlers.get('agent_start')?.();
    runtime.channels.get('rpiv:ask-user:prompt')?.({ question: 'private' });
    runtime.channels.get('rpiv:ask-user:prompt')?.({ question: 'private' });
    runtime.channels.get('codeflare:goal:stalled-blocked')?.({ reason: 'private' });
    expect(socket.end.mock.calls).toEqual([['input-required current-pi-id'], ['goal-blocked current-pi-id']]);
    expect(runtime.write).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('uses the fixed loopback helper instead of OSC bytes inside Herdr', () => {
    process.env.HERDR_ENV = '1';
    const runtime = notificationRuntime();
    runtime.channels.get('rpiv:ask-user:prompt')?.({ question: 'untrusted' });

    expect(spawnMock).toHaveBeenCalledWith(
      '/usr/local/bin/codeflare-agent-event',
      ['input-required'],
      { stdio: 'ignore' },
    );
    expect(runtime.write).not.toHaveBeenCalled();
  });

  it('REQ-TERM-024 AC1: emits one fixed input-required frame without question content', () => {
    const runtime = notificationRuntime();
    runtime.channels.get('rpiv:ask-user:prompt')?.({
      questions: [{ question: 'Include this secret?' }],
    });

    expect(runtime.write).toHaveBeenCalledOnce();
    expect(runtime.write).toHaveBeenCalledWith(
      '\u001b]777;notify;Pi;Agent needs your input\u0007',
    );
    expect(String(runtime.write.mock.calls[0]?.[0])).not.toContain('Include this secret?');
  });

  it('emits the fixed Goal blocked frame without using the event payload', () => {
    const runtime = notificationRuntime();
    runtime.channels.get('codeflare:goal:stalled-blocked')?.({ reason: 'untrusted' });
    expect(runtime.write).toHaveBeenCalledExactlyOnceWith('\u001b]777;notify;Pi;Goal blocked\u0007');
  });

  it('uses the fixed ingress for Goal blocked in Herdr', () => {
    process.env.HERDR_ENV = '1';
    const runtime = notificationRuntime();
    runtime.channels.get('codeflare:goal:stalled-blocked')?.({ reason: 'untrusted' });
    expect(spawnMock).toHaveBeenCalledExactlyOnceWith('/usr/local/bin/codeflare-agent-event', ['goal-blocked'], { stdio: 'ignore' });
    expect(runtime.write).not.toHaveBeenCalled();
  });

  it.each(['classic', 'herdr'])('does not send Pi attention on ordinary completion in %s', async mode => {
    if (mode === 'herdr') process.env.HERDR_ENV = '1';
    const runtime = notificationRuntime();
    await runtime.handlers.get('agent_start')?.({ type: 'agent_start' });
    await runtime.handlers.get('agent_end')?.({ type: 'agent_end', messages: [] });
    await runtime.handlers.get('agent_settled')?.({ type: 'agent_settled' });
    expect(runtime.write).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(connectMock).not.toHaveBeenCalled();
  });

  it('emits at most one needs-input event per foreground run', async () => {
    const runtime = notificationRuntime();
    runtime.channels.get('rpiv:ask-user:prompt')?.({});
    runtime.channels.get('rpiv:ask-user:prompt')?.({});
    expect(runtime.write).toHaveBeenCalledOnce();

    await runtime.handlers.get('agent_start')?.();
    runtime.channels.get('rpiv:ask-user:prompt')?.({});
    expect(runtime.write).toHaveBeenCalledTimes(2);
  });
});
