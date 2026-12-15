// Prepare both Pi installations before use. The CLI bundles its spawn sites
// into the same chunk as the existing display/startup patch.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { patchPiNativeModelDisplay } from './patch-pi-native-model-display.mjs';

// Both reviewed archives have identical SDK dispatch bytes. Limit the bundle
// changes to those same four calls, not e.g. completion, clipboard or installs.
const chunks = { '1.8.0': 'F5RK6SS3', '1.10.0': 'A6IMDCBN' };
const tools = [
  ['exec.js', '7301c1656cc47bcadc9211c757cec2268940d9f250e51e50935795835469646b',
    'command, args', 'spawn'],
  ['tools/bash.js', '5ab52ebac7060b2cd239de12830f1dd882a55771846f2e397b424458762645e1',
    'shellConfig.shell, transport === "argv" ? [...shellConfig.args, command] : shellConfig.args', 'spawn2'],
  ['tools/find.js', '97dd507d15d0cb6b789ff1edfa792a672213015af3ebf56b9e7cc6fc39571190',
    'fdPath, args', 'spawn3'],
  ['tools/grep.js', '99187a58f9aeae86c70889f7beeb0e8a516d831c87fe7068def84dc068ead922',
    'rgPath, args', 'spawn4'],
];

// GNU nice execs in place: keep the child's PID, group, stdio and cancellation
// contract. Adjust relative to inherited niceness; never boost a nicer parent.
// Command text and arguments have already passed Pi's guards at this boundary.
const helper = `import { getPriority as codeflareGetPriority } from "node:os";
function codeflareToolCommand(command, args) {
    const lane = globalThis[Symbol.for("codeflare.pi.toolPriority")]?.getStore();
    const target = lane === 19 || lane === 15 ? lane : 5;
    const increment = target - codeflareGetPriority(0);
    if (increment <= 0) return [command, args];
    return ["/usr/bin/nice", ["-n", String(increment), "--", command, ...args]];
}
`;

function invocation(spawn, args) {
  return [`${spawn}(${args},`, `${spawn}(...codeflareToolCommand(${args}),`];
}

function transform(source, anchors, undo, path) {
  for (const [plain, scheduled] of anchors) {
    const [before, after] = undo ? [scheduled, plain] : [plain, scheduled];
    if (source.split(before).length !== 2) throw new Error(`Pi tool priority anchor drift: ${path}`);
    source = source.replace(before, after);
  }
  return source;
}

export function patchPiToolPriority(root) {
  const read = relative => {
    const path = join(root, relative);
    if (!lstatSync(path).isFile()) throw new Error(`Unsafe Pi file: ${relative}`);
    return readFileSync(path, 'utf8');
  };
  const manifest = read('package.json');
  const { name, version } = JSON.parse(manifest);
  if (name !== '@earendil-works/pi-coding-agent' || !Object.hasOwn(chunks, version)) {
    throw new Error('Pi tool priority requires a reviewed Pi version');
  }
  const bundle = `dist/bundle/chunks/chunk-${chunks[version]}.js`;
  const bundled = read(bundle);
  const prepared = bundled.startsWith(helper);
  const pending = new Map();
  function original(source, anchors, path) {
    if (prepared !== source.startsWith(helper)) throw new Error(`Partial Pi tool priority patch: ${path}`);
    return prepared ? transform(source.slice(helper.length), anchors, true, path) : source;
  }
  for (const [file, hash, args] of tools) {
    const path = `dist/core/${file}`;
    const anchors = [invocation('spawn', args)];
    const source = original(read(path), anchors, path);
    if (createHash('sha256').update(source).digest('hex') !== hash) throw new Error(`Pi SDK source drift: ${path}`);
    pending.set(path, helper + transform(source, anchors, false, path));
  }

  // Validate the entire shared chunk via the native patch's pinned hashes.
  // On repeat, undo only our exact edits in scratch. Never temporarily revert
  // the live package, or write one target before all have passed admission.
  const stage = mkdtempSync(join(tmpdir(), 'pi-priority-'));
  try {
    const anchors = tools.map(([, , args, spawn]) => invocation(spawn, args.replaceAll(' ', '')));
    const display = [bundle, 'dist/core/agent-session.js', 'dist/modes/interactive/interactive-mode.js',
      'dist/modes/interactive/components/model-selector.js', 'dist/modes/interactive/components/settings-selector.js'];
    writeFileSync(join(stage, 'package.json'), manifest);
    for (const path of display) {
      mkdirSync(dirname(join(stage, path)), { recursive: true });
      writeFileSync(join(stage, path), path === bundle ? original(bundled, anchors, path) : read(path));
    }
    patchPiNativeModelDisplay(stage);
    for (const path of display) {
      const source = readFileSync(join(stage, path), 'utf8');
      pending.set(path, path === bundle ? helper + transform(source, anchors, false, path) : source);
    }
  } finally { rmSync(stage, { recursive: true, force: true }); }
  for (const [path, source] of pending) {
    if (source !== read(path)) writeFileSync(join(root, path), source);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('usage: patch-pi-tool-priority.mjs PI_PACKAGE_ROOT');
  patchPiToolPriority(process.argv[2]);
}
