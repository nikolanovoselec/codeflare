import assert from 'node:assert/strict';

// Wrangler --outfile is the serialized multipart upload without its HTTP headers.
// Compare the upload itself, not just a list of files visible to the bundler.
export async function verifyUpload(bytes, entry, files) {
  const boundary = bytes.subarray(2, bytes.indexOf('\r\n')).toString('ascii');
  assert.match(boundary, /^[\w-]+$/);
  const form = await new Response(bytes, {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  }).formData();
  assert.deepEqual([...form.keys()].sort(), ['metadata', ...files.keys()].sort());
  const metadata = JSON.parse(form.get('metadata'));
  assert.equal(metadata.main_module, entry);
  assert.equal(metadata.exports, undefined, 'Build-only exports must not replace the Wrangler migrations');
  let total = 0;
  for (const [path, content] of files) {
    const part = form.get(path);
    assert.equal(part.type, path.endsWith('.wasm') ? 'application/wasm' : 'application/javascript+module', path);
    assert.ok(content.equals(Buffer.from(await part.arrayBuffer())), `Upload changed ${path}`);
    total += part.size;
  }
  assert.ok(total <= 64 * 1024 * 1024, `Worker exceeds 64 MiB uncompressed: ${total} bytes`);
  return total;
}
