import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const seed = fileURLToPath(new URL('../../src/lib/agent-seed.generated.ts', import.meta.url));

// The Workers pool serializes module source for each isolated test file. Load
// before Vite transforms it so the original payload isn't also in the source map.
export function loadWorkerSeed(id) {
  if (id !== seed) return;
  const source = readFileSync(id, 'utf8');
  // The generator emits a pretty-printed JSON array with escaped document
  // newlines. Leave both hashes, the retirement list and all declarations intact.
  return source.replace(/^(export const AGENTS_SEEDED_CONFIGS: SeedDocument\[\] = )(\[[\s\S]*?\n\]);/m,
    (_, declaration, docs) => {
      const bytes = deflateRawSync(docs, { level: 1 }).toString('base64');
      return `import { inflateRawSync } from 'node:zlib';
import { Buffer } from 'node:buffer';
${declaration}JSON.parse(inflateRawSync(Buffer.from('${bytes}', 'base64')).toString('utf8'));`;
    });
}
