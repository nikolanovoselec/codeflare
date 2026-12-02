import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

const INPUT_NEEDED = '\u001b]777;notify;Pi;Agent needs your input\u0007';

export function isPiRpcMode(argv: readonly string[]): boolean {
  return argv.some((value, index) => value === '--mode' && argv[index + 1] === 'rpc');
}

const GOAL_BLOCKED = '\u001b]777;notify;Pi;Goal blocked\u0007';

function emitAttention(kind: 'input-required' | 'goal-blocked'): void {
  if (process.env.HERDR_ENV === '1') {
    const child = spawn('/usr/local/bin/codeflare-agent-event', [kind], {
      stdio: 'ignore',
    });
    child.unref();
    return;
  }
  process.stdout.write(kind === 'input-required' ? INPUT_NEEDED : GOAL_BLOCKED);
}

// The ask_user_question package's public notifier channel. Channel names in
// the rpiv:* namespace are immutable with append-only payloads, so this
// subscription survives package releases and fires only after validation.
const ASK_USER_PROMPT_EVENT = 'rpiv:ask-user:prompt';

export default function nativeNotifications(
  pi: ExtensionAPI,
  argv: readonly string[] = process.argv,
): void {
  const vibe = process.env.CODEFLARE_PI_WEB_DAEMON === '1';
  // Unmanaged RPC stdout is strict JSONL; only managed Vibe has private ingress.
  if (!vibe && isPiRpcMode(argv)) return;

  let context: ExtensionContext | undefined;
  if (vibe) {
    pi.on('session_start', (_event, ctx) => { context = ctx; });
    pi.on('session_shutdown', () => { context = undefined; });
  }
  const notify = (kind: 'input-required' | 'goal-blocked') => {
    if (!vibe) { emitAttention(kind); return; }
    const id = context?.sessionManager.getSessionId();
    if (!id || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id)) return;
    try {
      const socket = createConnection(`${process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare'}/pi-web-attention.sock`);
      socket.on('error', () => socket.destroy());
      socket.setTimeout(1_000, () => socket.destroy());
      socket.unref();
      socket.end(`${kind} ${id}`);
    } catch { /* Notification transport must not interrupt Pi. */ }
  };
  pi.events.on('codeflare:goal:stalled-blocked', () => notify('goal-blocked'));

  let emittedForRun = false;
  pi.on('agent_start', async () => {
    emittedForRun = false;
  });

  // Ignore model-authored question text. One foreground run emits at most one
  // fixed attention event; Herdr status owns completion notification timing.
  pi.events.on(ASK_USER_PROMPT_EVENT, () => {
    if (emittedForRun) return;
    emittedForRun = true;
    notify('input-required');
  });
}
