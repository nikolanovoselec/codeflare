import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraphCommand } from '../../../preseed/agents/pi/extensions/graphify-helpers';

const original = process.env.PATH;
let root: string;
afterEach(() => {
  process.env.PATH = original;
  rmSync(root, { recursive: true, force: true });
});

it('REQ-VAULT-014: native queries run at lowest priority without refreshing or saving results', async () => {
  root = mkdtempSync(join(tmpdir(), 'graphify-read-only-'));
  const file = join(root, 'graph.json');
  const bytes = '{"nodes":[]}';
  writeFileSync(file, bytes);
  writeFileSync(join(root, 'graphify'), `#!/bin/sh
[ "$(nice)" = 19 ] && [ "$GRAPHIFY_NO_AUTO_REFRESH" = 1 ] && [ "$GRAPHIFY_QUERY_LOG_DISABLE" = 1 ] || exit 1
case "$1" in query|path|explain) printf '%s' "$1";; *) exit 2;; esac
`, { mode: 0o755 });
  process.env.PATH = `${root}:${original}`;
  for (const verb of ['query', 'path', 'explain']) {
    expect(await runGraphCommand('graphify', [verb, 'topic', '--graph', file], root)).toBe(verb);
  }
  expect(readFileSync(file, 'utf8')).toBe(bytes);
  expect(readdirSync(root).sort()).toEqual(['graph.json', 'graphify']);
});
