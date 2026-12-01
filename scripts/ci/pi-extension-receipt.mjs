import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { strictSemverUpgrade } from './semver-forward.mjs';

const directories = ['preseed/agents/pi', 'preseed/npm-tools'];
const files = [
  ...directories.flatMap(dir => [`${dir}/package.json`, `${dir}/package-lock.json`]),
  'entrypoint.sh', 'host/__tests__/pi-settings-packages.test.js',
];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const node = (script, args = [], env = process.env) => execFileSync(process.execPath, [script, ...args], {
  env, stdio: ['ignore', 2, 2],
});
const digest = () => files.map(path => createHash('sha256').update(readFileSync(path)).digest('hex'));
const [operation, path] = process.argv.slice(2);
const { PKG, CUR, LAT, SKIP } = process.env;
const base = git('rev-parse', 'HEAD');
if (operation === 'record') {
  writeFileSync(path, JSON.stringify(SKIP === 'true'
    ? { package: PKG, base, skip: true }
    : { package: PKG, base, current: CUR, latest: LAT, digest: digest() }));
} else if (operation === 'publish') {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > 4096) throw new Error('Invalid qualification receipt file');
  const receipt = JSON.parse(readFileSync(path, 'utf8'));
  if (receipt.package !== PKG || receipt.base !== base) throw new Error('Qualification receipt package/base mismatch');
  if (receipt.skip === true) process.exit(0);
  const { current, latest } = receipt;
  if (typeof current !== 'string' || typeof latest !== 'string' || !strictSemverUpgrade(current, latest)
      || !Array.isArray(receipt.digest) || receipt.digest.length !== files.length
      || !receipt.digest.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))) {
    throw new Error('Invalid qualification receipt candidate');
  }
  if (git('status', '--porcelain')) throw new Error('Publication requires a clean checkout');
  // Rebuild using only trusted scripts; the receipt supplies no patch, code, Git
  // state or package URL. Lock regeneration does not install or run lifecycle scripts.
  node('scripts/ci/apply-pi-extension-pin.mjs', [], { ...process.env, CUR: current, LAT: latest });
  for (const dir of directories) node('scripts/regenerate-npm-package-lock.mjs', [dir]);
  if (JSON.stringify(digest()) !== JSON.stringify(receipt.digest)) throw new Error('Qualified bump files differ from reconstruction');
  node('scripts/generate-agent-seed.mjs');
  git('add', '--', ...files, 'src/lib/agent-seed.generated.ts');
  git('-c', 'user.email=github-actions[bot]@users.noreply.github.com', '-c', 'user.name=github-actions[bot]',
    'commit', '-m', `chore(deps): bump ${PKG} ${current} -> ${latest}`);
  const branch = `bump/pi-ext-${PKG.replace('@', '').replace('/', '-')}-${latest}`;
  process.stdout.write(`current=${current}\nlatest=${latest}\nbranch=${branch}\nready=true\n`);
} else {
  throw new Error('Expected record or publish');
}
