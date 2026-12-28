import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Prime Linux's shared file cache, not a throwaway JS module cache. Never
// import the SDK, service entrypoints or extension factories during restore.
export function readPiWebDependencies(root: string, surface: 'chat' | 'terminal' = 'chat'): { files: number; bytes: number } {
  const web = 'pi-web/node_modules/@jmfederico/pi-web/dist';
  const pi = 'npm-tools/node_modules/@earendil-works';
  const sdk = `${pi}/pi-coding-agent/dist`;
  const fastify = 'pi-web/node_modules/fastify';
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const maxBytes = 16 * 1024 * 1024;
  let files = 0;
  let bytes = 0;
  // Fixed image directories only. Do not resolve via PATH, home, package
  // metadata or restored links. Reject links even in intermediate components.
  const bundle = `${sdk}/bundle`;
  const directories = surface === 'terminal' ? [bundle, `${bundle}/chunks`]
    : [web, `${web}/server`, `${web}/server/sessions`, `${web}/server/sessiond`, `${web}/shared`,
      bundle, `${bundle}/chunks`, `${pi}/pi-ai/dist`, fastify, `${fastify}/lib`];
  for (const relative of directories) {
    // Both surfaces share multi-MiB chunks. Keep the total read budget fixed.
    const maxFileBytes = surface === 'terminal' || relative === `${bundle}/chunks` ? 4 * 1024 * 1024 : 512 * 1024;
    let dir = root;
    if (!relative.split('/').every(part => {
      dir = join(dir, part);
      return lstatSync(dir, { throwIfNoEntry: false })?.isDirectory();
    })) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (files >= 768 || bytes >= maxBytes) return { files, bytes };
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      if (surface === 'chat' && relative === bundle && entry.name !== 'index.js') continue;
      const fd = openSync(join(dir, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > maxFileBytes || stat.size > maxBytes - bytes) continue;
        let remaining = stat.size;
        while (remaining > 0) {
          const count = readSync(fd, buffer, 0, Math.min(remaining, buffer.length), null);
          if (!count) break;
          bytes += count;
          remaining -= count;
        }
        files++;
      } finally { closeSync(fd); }
    }
  }
  return { files, bytes };
}

// No inherited NODE_OPTIONS, compile cache, profile, credentials or workspace.
// A single serial reader yields both CPU and disk to restore on small machines.
export function startPiWebPreload(surface: 'chat' | 'terminal' | undefined, restoreFlag: string | undefined,
  script = fileURLToPath(import.meta.url)): ChildProcess | undefined {
  if (!surface || !restoreFlag || existsSync(restoreFlag)) return;
  try {
    const child = spawn('/usr/bin/nice', ['-n', '19', '/usr/bin/ionice', '-c', '3', process.execPath, script, surface], {
      cwd: '/', env: { NODE_V8_COVERAGE: '' }, stdio: 'ignore', timeout: 5000, killSignal: 'SIGKILL',
    });
    child.on('error', () => { /* An unavailable scheduler is a cold launch. */ });
    child.unref();
    return child;
  } catch { return undefined; } // A synchronous spawn failure must not block init either.
}

if (import.meta.main) readPiWebDependencies('/opt/codeflare', process.argv[2] === 'terminal' ? 'terminal' : 'chat');
