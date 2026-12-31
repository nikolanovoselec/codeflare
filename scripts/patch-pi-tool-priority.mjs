// Prepare both Pi installations before use. The CLI bundles its spawn sites
// into the same chunk as the existing display/startup patch.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { patchPiNativeModelDisplay } from './patch-pi-native-model-display.mjs';

// Pi 1.11 changes shell discovery and file lookup, not the four spawn sites.
// Admit each release's exact SDK bytes, never a mix of reviewed versions.
const sharedHashes = {
  'exec.js': '7301c1656cc47bcadc9211c757cec2268940d9f250e51e50935795835469646b',
  'tools/bash.js': '5ab52ebac7060b2cd239de12830f1dd882a55771846f2e397b424458762645e1',
  'tools/find.js': '97dd507d15d0cb6b789ff1edfa792a672213015af3ebf56b9e7cc6fc39571190',
  'tools/grep.js': '99187a58f9aeae86c70889f7beeb0e8a516d831c87fe7068def84dc068ead922',
};
const reviewedVersions = {
  '1.8.0': { chunk: 'F5RK6SS3', hashes: sharedHashes },
  '1.10.0': { chunk: 'A6IMDCBN', hashes: sharedHashes },
  '1.11.0': {
    chunk: 'MQWENWES',
    hashes: {
      'exec.js': sharedHashes['exec.js'],
      'tools/bash.js': '08a167b0602cdce1d8b4f48bf4581ec7ca1e2fc019fb0846ad86e74f7989a54d',
      'tools/find.js': 'bf8105047a9b47c6b8fb991507031069ba49f379b8fa85fb7ba4b75dd81b3f8e',
      'tools/grep.js': '0b6c32476d121e7c04a61e329578bcca1aaded7ac7ce2334fc697aaa31216925',
    },
  },
  '1.12.0': {
    chunk: 'I52WLI6L',
    hashes: {
      'exec.js': sharedHashes['exec.js'],
      'tools/bash.js': '07c0e2c592f3509dfe5a401395e5bf081a4a7ceb6ff8b6e2fbffe0be6b19117d',
      'tools/find.js': 'bf8105047a9b47c6b8fb991507031069ba49f379b8fa85fb7ba4b75dd81b3f8e',
      'tools/grep.js': '0b6c32476d121e7c04a61e329578bcca1aaded7ac7ce2334fc697aaa31216925',
    },
  },
};
// Limit the bundle changes to these calls, not completion, clipboard or installs.
const tools = [
  ['exec.js', 'command, args', 'spawn'],
  ['tools/bash.js', 'shellConfig.shell, transport === "argv" ? [...shellConfig.args, command] : shellConfig.args', 'spawn2'],
  ['tools/find.js', 'fdPath, args', 'spawn3'],
  ['tools/grep.js', 'rgPath, args', 'spawn4'],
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
  if (name !== '@earendil-works/pi-coding-agent' || !Object.hasOwn(reviewedVersions, version)) {
    throw new Error('Pi tool priority requires a reviewed Pi version');
  }
  const { chunk, hashes } = reviewedVersions[version];
  const bundle = `dist/bundle/chunks/chunk-${chunk}.js`;
  const bundled = read(bundle);
  const prepared = bundled.startsWith(helper);
  const pending = new Map();
  function original(source, anchors, path) {
    if (prepared !== source.startsWith(helper)) throw new Error(`Partial Pi tool priority patch: ${path}`);
    return prepared ? transform(source.slice(helper.length), anchors, true, path) : source;
  }
  for (const [file, args] of tools) {
    const path = `dist/core/${file}`;
    const anchors = [invocation('spawn', args)];
    const source = original(read(path), anchors, path);
    if (createHash('sha256').update(source).digest('hex') !== hashes[file]) throw new Error(`Pi SDK source drift: ${path}`);
    pending.set(path, helper + transform(source, anchors, false, path));
  }

  // Validate the entire shared chunk via the native patch's pinned hashes.
  // On repeat, undo only our exact edits in scratch. Never temporarily revert
  // the live package, or write one target before all have passed admission.
  const stage = mkdtempSync(join(tmpdir(), 'pi-priority-'));
  try {
    const anchors = tools.map(([, args, spawn]) => invocation(spawn, args.replaceAll(' ', '')));
    const display = [bundle, 'dist/core/agent-session.js', ...(version === '1.12.0' ? ['dist/core/session-manager.js'] : []),
      'dist/modes/interactive/interactive-mode.js',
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
