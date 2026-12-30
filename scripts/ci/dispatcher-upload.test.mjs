import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyUpload } from './dispatcher-upload.mjs';

const files = new Map([
  ['entry.js', Buffer.from('import "./chunks/a.js";')],
  ['chunks/a.js', Buffer.from('export default {};')],
  ['image.wasm', Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])],
]);
async function upload(change) {
  const body = new FormData();
  body.set('metadata', JSON.stringify({ main_module: 'entry.js' }));
  for (const [path, content] of files) {
    const type = path.endsWith('.wasm') ? 'application/wasm' : 'application/javascript+module';
    body.set(path, new Blob([content], { type }), path);
  }
  change?.(body);
  return Buffer.from(await new Response(body).arrayBuffer());
}

test('REQ-OPERATOR-229: checks all dry-run parts, including nested chunks and binary modules', async () => {
  const bytes = await verifyUpload(await upload(), 'entry.js', files);
  assert.equal(bytes, [...files.values()].reduce((sum, content) => sum + content.length, 0));
});

test('rejects a missing chunk, wrong entry, wrong MIME type, changed bytes or extra module', async () => {
  for (const change of [
    body => body.delete('chunks/a.js'),
    body => body.set('metadata', JSON.stringify({ main_module: 'chunks/a.js' })),
    body => body.set('image.wasm', new Blob([files.get('image.wasm')], { type: 'text/plain' })),
    body => body.set('entry.js', new Blob(['changed'], { type: 'application/javascript+module' })),
    body => body.append('extra.js', new Blob(['extra'])),
  ]) await assert.rejects(verifyUpload(await upload(change), 'entry.js', files), assert.AssertionError);
});
