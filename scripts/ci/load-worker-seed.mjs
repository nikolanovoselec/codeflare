import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const seed = fileURLToPath(new URL('../../src/lib/agent-seed.generated.ts', import.meta.url));

// Keep the large literal out of Vitest's per-file RPC and source maps. The
// pool loads the sibling ES module natively, and each isolate decodes its own data.
export function loadWorkerSeed(id, directory = dirname(seed)) {
  if (id !== seed) return;
  const source = readFileSync(id, 'utf8');
  // The generator emits a pretty-printed JSON array with escaped document
  // newlines. Leave both hashes, the retirement list and all declarations intact.
  return source.replace(/^(export const AGENTS_SEEDED_CONFIGS: SeedDocument\[\] = )(\[[\s\S]*?\n\]);/m,
    (_, declaration, docs) => {
      const bytes = deflateRawSync(docs, { level: 1 }).toString('base64');
      const name = `${randomUUID()}.worker-seed.mjs`;
      const file = join(directory, name);
      writeFileSync(file, `export default '${bytes}';`, { flag: 'wx', mode: 0o600 });
      process.once('exit', () => rmSync(file, { force: true }));
      return `import encoded from './${name}';
import { inflateRawSync } from 'node:zlib';
import { Buffer } from 'node:buffer';
${declaration}JSON.parse(inflateRawSync(Buffer.from(encoded, 'base64')).toString('utf8'));`;
    });
}
