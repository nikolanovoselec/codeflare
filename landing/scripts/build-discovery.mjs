import { readFile, writeFile } from 'node:fs/promises';
import { publicDocuments } from './discovery.mjs';

const dist = new URL('../../web-ui/dist/', import.meta.url);
const pages = publicDocuments(
  await readFile(new URL('landing/index.html', dist), 'utf8'),
  await readFile(new URL('landing/privacy/index.html', dist), 'utf8'),
);
for (const [path, content] of Object.entries(pages)) {
  await writeFile(new URL(path, dist), content);
}
