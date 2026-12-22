#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOST_TESTS = fileURLToPath(new URL('../../host/__tests__', import.meta.url));

export function selectHostGroup(group, directory = HOST_TESTS) {
  const match = /^([1-6])\/6$/.exec(group ?? '');
  if (!match) throw new Error('host group must be 1/6 through 6/6');
  const runnable = readdirSync(directory).filter(name => name.endsWith('.test.js')).sort();
  if (runnable.some(name => !/^[A-Za-z0-9._-]+\.test\.js$/.test(name))) {
    throw new Error('host test filename is unsafe for the executable file list');
  }
  const excluded = readFileSync(join(directory, 'ci-excluded.txt'), 'utf8')
    .split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  for (const name of excluded) {
    if (!runnable.includes(name)) throw new Error(`excluded host test is not runnable: ${name}`);
  }
  const files = runnable.filter(name => !excluded.includes(name));
  const groups = Array.from({ length: 6 }, () => []);
  for (const [index, name] of files.entries()) {
    // Keep the native modulo-five owners, including the persistence file's
    // index in the baseline, and move only the measured whole files.
    // Runs 50056163222 and 50057036245: separate Hermes storage and the
    // entrypoint helpers from long transcript cases on legs 4 and 3.
    const owner = name === 'entrypoint-rclone-filters.test.js' ? 6
      // Run 50935094150: move the 18s image hash, 14s shutdown and 10s
      // inference workloads off the long transcript lifecycle leg (2/6).
      : ['enforce-review-spawn.test.js', 'container-image-input-hash.test.js'].includes(name) ? 4
      : name === 'hermes-merge-storage.test.js' ? 2
      : ['herdr-launcher.test.js', 'entrypoint-openvscode.test.js', 'operator-inference.test.js'].includes(name) ? 5
      : ['pi-lockstep.test.js', 'entrypoint-runtime-behavior.test.js', 'entrypoint-shutdown.test.js'].includes(name) ? 1 : index % 5 + 1;
    groups[owner - 1].push(name);
  }
  if (groups.some(files => files.length === 0)) throw new Error('host group is empty');
  return groups[Number(match[1]) - 1];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.stdout.write(`${selectHostGroup(process.argv[2]).map(name => `host/__tests__/${name}`).join('\n')}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
