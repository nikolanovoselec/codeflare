import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Only package the image copy after patch-pi-goal-review-control has checked
// the locked version and all prepared digests. Keep that tree for comparison.
export function precompilePiGoal(directory) {
  const src = join(directory, 'src');
  const sources = new Map();
  for (const file of readdirSync(src, { withFileTypes: true })) {
    if (!file.isFile() || !/^[a-z-]+\.ts$/.test(file.name)) {
      throw new Error(`Unexpected Goal source: ${file.name}`);
    }
    sources.set(file.name, readFileSync(join(src, file.name), 'utf8'));
  }
  // Emit type-erased ESM but retain the .ts loader suffix: native .js would
  // bypass Pi's host aliases (notably the active TUI and its theme singleton).
  // The reviewed layout has flat relative re-exports, imports and lazy menus.
  const outputs = new Map();
  for (const [name, source] of sources) {
    const code = stripTypeScriptTypes(source).replace(/(\bfrom |\bimport\()"\.\/([a-z-]+)\.js"/g, (_, prefix, stem) => {
      if (!sources.has(`${stem}.ts`)) throw new Error(`Missing Goal module: ${stem}`);
      return `${prefix}"./${stem}.ts"`;
    });
    outputs.set(name, code);
  }
  // A directory in an earlier Docker layer cannot always be renamed (EXDEV).
  const reviewed = join(directory, 'reviewed-src');
  mkdirSync(reviewed);
  for (const [name, source] of sources) writeFileSync(join(reviewed, name), source, { flag: 'wx' });
  for (const [name, code] of outputs) writeFileSync(join(src, name), code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  precompilePiGoal(process.argv[2]);
}
