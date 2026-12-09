import { createServer } from 'node:net';

// Private Unix socket under the existing mode-0700 runtime directory. The
// unprivileged Pi Web process never receives the Host HTTP credential.
export function listenForPiWebAttention(
  path: string,
  currentConversation: () => string | undefined,
  accept: (kind: 'input-required' | 'goal-blocked') => void,
  handover?: (request: unknown) => Promise<unknown>,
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
        void Promise.resolve().then(() => handover(JSON.parse(message))).then(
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
