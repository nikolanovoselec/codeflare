import * as fs from 'node:fs';
import { strictSemverUpgrade } from './semver-forward.mjs';
const { PKG, CUR, LAT } = process.env;
const pinned = JSON.parse(fs.readFileSync('preseed/agents/pi/package.json', 'utf8')).dependencies;
if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(PKG ?? '')
    || ['context-mode', '@earendil-works/pi-coding-agent'].includes(PKG)
    || !Object.hasOwn(pinned, PKG) || pinned[PKG] !== CUR
    || !strictSemverUpgrade(CUR, LAT)) {
  throw new Error('Invalid or stale Pi extension candidate');
}
// Name-anchored replacements only (never a bare version replaceAll) so an
// unrelated version string elsewhere can never be rewritten.
function bump(s) {
  return s
    .replaceAll(`"${PKG}": "${CUR}"`, `"${PKG}": "${LAT}"`)
    .replaceAll(`npm:${PKG}@${CUR}`, `npm:${PKG}@${LAT}`)
    .replaceAll(`pkg.dependencies['${PKG}'], '${CUR}'`, `pkg.dependencies['${PKG}'], '${LAT}'`)
    .replaceAll(`piPackage.dependencies['${PKG}'], '${CUR}'`, `piPackage.dependencies['${PKG}'], '${LAT}'`);
}
for (const f of [
  'preseed/agents/pi/package.json',
  'preseed/npm-tools/package.json',
  'entrypoint.sh',
  'host/__tests__/pi-settings-packages.test.js',
]) {
  const before = fs.readFileSync(f, 'utf-8');
  let after;
  if (f.endsWith('/package.json')) {
    const manifest = JSON.parse(before);
    if (manifest.dependencies?.[PKG] === CUR) {
      manifest.dependencies[PKG] = LAT;
      if (manifest.overrides?.[PKG] === CUR) manifest.overrides[PKG] = LAT;
      after = JSON.stringify(manifest, null, 2) + '\n';
    } else {
      after = before;
    }
  } else {
    after = bump(before);
  }
  if (before !== after) { fs.writeFileSync(f, after); console.log(`updated ${f}`); }
}
