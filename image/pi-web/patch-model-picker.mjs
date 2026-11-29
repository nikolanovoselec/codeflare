// The pinned stock client carries name and id separately but prints id in both picker tabs.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('./node_modules/@jmfederico/pi-web/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
if (manifest.name !== '@jmfederico/pi-web' || manifest.version !== '1.202611.6') {
  throw new Error('Review the model label patch against the new Pi Web artifact');
}
const assets = new URL('dist/client/assets/', root);
const mains = readdirSync(assets).filter(name => /^main-[\w-]+\.js$/.test(name));
if (mains.length !== 1) throw new Error('Expected one pinned Pi Web main asset');
const path = new URL(join(mains[0]), assets);
const label = 'codeflarePickerModelLabel';
const replacements = [
  ['function NN(e){', `function ${label}(e){return e.provider===\`codeflare-gateway\`&&(e.name??\`\`).replace(/^(?:Native|Dynamic) Route - /,\`\`)||e.id||\`\`}function NN(e){`],
  ['model:e.id}):e.id}</span>', `model:${label}(e)}):${label}(e)}</span>`],
  ['this.renderDefaultPin(n,e.name??e.id,e.enabled)', `this.renderDefaultPin(n,e.provider===\`codeflare-gateway\`?${label}(e):e.name??e.id,e.enabled)`],
  ['model:r}):r},description:n', `model:${label}(e)}):${label}(e)},description:n`],
  ['let t=e.model?.id??G.t(`noModel`),n=e.model?.provider', `let t=e.model?.provider===\`codeflare-gateway\`?${label}(e.model):e.model?.id??G.t(\`noModel\`),n=e.model?.provider`],
];
export function patchPiWebModelPicker(source) {
  if (replacements.every(([, changed]) => source.split(changed).length === 2)) return source;
  for (const [original, changed] of replacements) {
    if (source.includes(changed) || source.split(original).length !== 2) {
      throw new Error(`Pinned Pi Web model picker source drift: ${original}`);
    }
  }
  return replacements.reduce((result, [original, changed]) => result.replace(original, changed), source);
}
const source = readFileSync(path, 'utf8');
const patched = patchPiWebModelPicker(source);
if (patched !== source) writeFileSync(path, patched);
