#!/usr/bin/env node
// Qualify the exact locked Hermes build before writing any package files.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const pkg = process.argv[2];
if (!pkg || JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version !== '0.11.0') {
  throw new Error('Unsupported Hermes version: review the live index patch before updating the pin');
}
const reviewed = {
  'src/index.ts': 'e7d210d045c8b7eb78ec7d1cf08a21692ca39d00d73a2f2df6eb580a53eef1fa',
  'src/store/session-parser.ts': 'd0c0888f3d26b11381aa4ace5411a0505e61ecc4b76ac7363aaaa80794c4b2fb',
  'src/store/session-indexer.ts': '408a2733e1af6b479967ce61b15d7600db4572328fd80654cd088ac13232318b',
};
const files = {};
for (const [file, hash] of Object.entries(reviewed)) {
  const path = join(pkg, file);
  if (!lstatSync(path).isFile()) throw new Error(`Hermes ${file} is not a regular file`);
  const source = readFileSync(path, 'utf8');
  if (createHash('sha256').update(source).digest('hex') !== hash) {
    throw new Error(`Hermes ${file} source drift: review the live index patch`);
  }
  files[file] = source;
}
function change(src, from, to) {
  if (!src.includes(from) || src.indexOf(from) !== src.lastIndexOf(from)) throw new Error('Hermes live index boundary changed');
  return src.replace(from, to);
}
const additions = {};
for (const file of ['hermes-live-index.mjs', 'hermes-live-index-worker.mjs']) {
  const target = `src/handlers/codeflare-${file.replace(/^hermes-/, '')}`;
  if (existsSync(join(pkg, target))) throw new Error(`Hermes patch destination already exists: ${target}`);
  additions[target] = readFileSync(new URL(file, import.meta.url), 'utf8');
}
let main = files['src/index.ts'];
main = change(main, 'indexSession, upsertSessionFileMetadata, pruneEphemeralReviewSessions', 'pruneEphemeralReviewSessions');
main = change(main, main.split('\n').find(line => line.startsWith('import { scheduleLiveSessionIndex,')),
  'import { createLiveIndex } from "./handlers/codeflare-live-index.mjs";');
main = change(main, 'import { parseSessionFile } from "./store/session-parser.js";\n', '');
main = change(main, 'const liveIndexState: SessionLiveIndexState = { inProgress: false, promise: null };',
  'const liveIndex = createLiveIndex(path.join(globalDir, "sessions.db"), (error) => console.warn(`⚠️ Live session indexing failed: ${error}`));');
main = change(main, `scheduleLiveSessionIndex(dbManager, ctx.sessionManager, {
      state: liveIndexState,
      // A close is teardown noise, not a failure; real errors still warn.
      onError: (err) => reportLiveSessionIndexError(err, (message) => console.warn(message)),
    });`, 'liveIndex.enqueue(ctx.sessionManager.getSessionFile(), ctx.sessionManager.getSessionId());');
const start = main.indexOf('    // First, before anything is closed: no further live-index timer');
const end = main.indexOf('\n  });', start);
if (start < 0 || end < 0) throw new Error('Hermes shutdown boundary changed');
main = main.slice(0, start) + `    liveIndex.stop();
    try {
      await initialization.close();
      const ready = !lazy || initialization.isReady();
      await measureLifecycle("shutdown.index-waits", () => Promise.all([
        waitForSessionBackfill(SESSION_BACKFILL_SHUTDOWN_TIMEOUT_MS, backfillState),
        liveIndex.close(ready ? ctx.sessionManager.getSessionFile() : undefined, ctx.sessionManager.getSessionId()),
      ]));
    } finally {
      try { await liveIndex.close(); }
      finally {
        databaseClosed = true;
        try { measureLifecycleSync("shutdown.database-close", () => dbManager.close()); }
        catch { /* Best effort only. */ }
      }
    }` + main.slice(end);
const parser = change(files['src/store/session-parser.ts'],
  "  const content = readUtf8WithoutBom(filePath);\n  const lines = content.split('\\n').filter(line => line.trim());",
  "  return parseSessionText(readUtf8WithoutBom(filePath));\n}\n\nexport function parseSessionText(content: string): ParsedSession | null {\n  const lines = stripLeadingBom(content).split('\\n').filter(line => line.trim());");
for (const [file, source] of Object.entries(additions)) writeFileSync(join(pkg, file), source, { flag: 'wx' });
writeFileSync(join(pkg, 'src/index.ts'), main);
writeFileSync(join(pkg, 'src/store/session-parser.ts'), parser);
console.log('Prepared Hermes live transcript index worker (0.11.0)');
