import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Bare Host runners don't install the stock web app. Apply the production
// transforms to small executable fragments of its interfaces. Only boundaries
// present in a fragment participate; the complete, fail-closed binding and
// drift checks run against the package in smoke-pi-web-candidate.mjs.
const source = readFileSync(new URL('../../image/pi-web/prepare-client.mjs', import.meta.url), 'utf8');
const declarations = source.slice(source.indexOf('const label ='), source.indexOf('const source = readFileSync(path,'))
  .replaceAll('export function ', 'function ');
const pipeline = source.slice(source.indexOf('const updateHistory ='), source.indexOf('function patchPiWebStartupDocument'));
export function clientFragment(fragment, context, files = false) {
  const emitted = runInNewContext(`${declarations}
    requireReviewedBinding = () => {};
    replaceReviewed = (text, changes) => changes.reduce((value, [from, to]) => value.replace(from, to), text);
    ${pipeline}
    files ? patchPiWebFilesImageOpen(source) : patched`, { source: fragment, files });
  return runInNewContext(emitted, context, { filename: 'pi-web-fixture.js' });
}
