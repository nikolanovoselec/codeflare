import { spawn } from 'node:child_process';
import { createServer, type Socket } from 'node:net';

// Node does not expose SO_PEERCRED. Read it on the accepted socket in a
// bounded, isolated child; no request fields or credential env enter the helper.
function peerPid(socket: Socket): Promise<number | undefined> {
  return new Promise(resolve => {
    const child = spawn('/usr/bin/python3', ['-IS', '-c',
      'import socket, struct; s=socket.socket(fileno=3); print(struct.unpack("3i", s.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))[0])'],
    { stdio: ['ignore', 'pipe', 'ignore', socket], env: {}, timeout: 750 });
    let output = '';
    child.stdout?.on('data', chunk => { output += chunk; });
    child.on('error', () => resolve(undefined));
    child.on('close', code => {
      const pid = Number(output.trim());
      resolve(code === 0 && Number.isSafeInteger(pid) && pid > 1 ? pid : undefined);
    });
  });
}

// Private Unix socket under the existing mode-0700 runtime directory. The
// unprivileged Pi Web process never receives the Host HTTP credential.
export function listenForPiWebAttention(
  path: string,
  currentConversation: () => string | undefined,
  accept: (kind: 'input-required' | 'goal-blocked') => void,
  handover?: (request: unknown, peer?: number) => Promise<unknown>,
) {
  const server = createServer({ allowHalfOpen: true }, socket => {
    const chunks: Buffer[] = [];
    let byteLength = 0;
    socket.setTimeout(1_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk: Buffer) => {
      byteLength += chunk.length;
      if (byteLength > (handover ? 4096 : 144)) socket.destroy();
      else chunks.push(chunk);
    });
    socket.on('end', () => {
      const message = Buffer.concat(chunks).toString('utf8');
      if (handover && message.startsWith('{') && byteLength <= 4096) {
        void Promise.resolve().then(async () => {
          const parsed = JSON.parse(message);
          const peer = parsed?.op === 'next-native-clone' ? undefined : await peerPid(socket);
          return handover(parsed, peer);
        }).then(
          result => socket.end(JSON.stringify(result ?? null)),
          () => socket.end('null'),
        );
        return;
      }
      const parts = /^(input-required|goal-blocked) ([A-Za-z0-9][A-Za-z0-9_.-]{0,127})$/.exec(message);
      if (parts && parts[0] === message && parts[2] === currentConversation()) {
        accept(parts[1] === 'input-required' ? 'input-required' : 'goal-blocked');
      }
      socket.end();
    });
  });
  server.maxConnections = 16;
  return server.listen(path);
}
