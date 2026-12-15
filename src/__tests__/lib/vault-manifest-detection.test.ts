import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  collectVaultFileHashes,
  changedVaultFilesIn,
  commitVaultManifestTo,
  promoteVaultManifest,
  vaultManifestContentHash,
  writeVaultManifest,
} from '../../../preseed/agents/pi/extensions/vault-manifest-fs';

// Fail only an eligible file's read; all traversal and durable writes stay real.
const readFailure = vi.hoisted(() => ({ path: '', code: 'EIO' }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, readFileSync: (path: Parameters<typeof fs.readFileSync>[0], ...args: unknown[]) => {
    if (path === readFailure.path) {
      throw Object.assign(new Error(`fixture read failed: ${readFailure.code}`), { code: readFailure.code });
    }
    return Reflect.apply(fs.readFileSync, fs, [path, ...args]);
  } };
});

/**
 * REQ-VAULT — vault-extract change detection is content-hash based, so it is
 * immune to the R2 restore that rewrites every vault file's mtime to
 * download-time. This is the regression oracle: the old `-newer marker` /
 * `statSync().mtimeMs > since` detector would flag the whole vault as changed
 * after a restore; the hash-based detector flags nothing when the bytes are
 * unchanged. If detection ever reverts to mtimes, the "restore" case below fails.
 */
describe('vault-manifest content-hash detection', () => {
  let vault: string;
  let manifest: string;
  let outside: string | undefined;

  const write = (rel: string, body: string) => {
    const abs = join(vault, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, body, 'utf8');
    return abs;
  };

  beforeEach(() => {
    vault = mkdtempSync(join(tmpdir(), 'codeflare-vault-manifest-'));
    manifest = join(vault, 'graphify-out', 'vault-extract-manifest.json');
    write('Notes/a.md', 'alpha');
    write('Notes/sub/b.md', 'bravo');
    write('Inbox/c.md', 'charlie');
  });

  afterEach(() => {
    readFailure.path = '';
    rmSync(vault, { recursive: true, force: true });
    if (outside) rmSync(outside, { recursive: true, force: true });
    outside = undefined;
  });

  it('reports every file as new when no manifest exists yet (first boot)', () => {
    const changed = changedVaultFilesIn(vault, manifest);
    expect(changed.map((p) => p.slice(vault.length + 1)).sort()).toEqual([
      'Inbox/c.md',
      'Notes/a.md',
      'Notes/sub/b.md',
    ]);
  });

  it.each(['EACCES', 'EIO', 'ENOENT'])('REQ-VAULT-026 AC5: a failed eligible-file read (%s) rejects the complete scan without replacing durable manifests', (code) => {
    commitVaultManifestTo(vault, manifest);
    const stage = join(vault, 'graphify-out', 'vault-extract-manifest.request.pending.json');
    commitVaultManifestTo(vault, stage);
    const committedBefore = readFileSync(manifest);
    const stagedBefore = readFileSync(stage);
    write('Notes/a.md', 'first edited file');
    const unreadable = write('Notes/sub/b.md', 'second edited file');
    readFailure.path = unreadable;
    readFailure.code = code;

    try {
      expect(() => collectVaultFileHashes(vault)).toThrow(`fixture read failed: ${code}`);
      expect(() => changedVaultFilesIn(vault, manifest)).toThrow(`fixture read failed: ${code}`);
      expect(() => commitVaultManifestTo(vault, manifest)).toThrow(`fixture read failed: ${code}`);
      expect(() => commitVaultManifestTo(vault, stage)).toThrow(`fixture read failed: ${code}`);
      expect(readFileSync(manifest)).toEqual(committedBefore);
      expect(readFileSync(stage)).toEqual(stagedBefore);
    } finally {
      readFailure.path = '';
    }

    expect(changedVaultFilesIn(vault, manifest).sort()).toEqual([
      join(vault, 'Notes/a.md'), unreadable,
    ].sort());
    commitVaultManifestTo(vault, manifest);
    expect(changedVaultFilesIn(vault, manifest)).toEqual([]);
  });

  it('reports nothing immediately after committing the baseline', () => {
    commitVaultManifestTo(vault, manifest);
    expect(changedVaultFilesIn(vault, manifest)).toEqual([]);
  });

  it('THE ORACLE: an R2-style restore (rewrite every file, fresh mtime, identical bytes) yields ZERO changes', () => {
    commitVaultManifestTo(vault, manifest);
    // Simulate the restore: re-materialise every file with its OWN bytes. This is
    // exactly what `rclone sync` does — new mtime, unchanged content. A mtime-based
    // detector would now return all three files; a content-based one returns none.
    for (const rel of ['Notes/a.md', 'Notes/sub/b.md', 'Inbox/c.md']) {
      write(rel, readFileSync(join(vault, rel), 'utf8'));
    }
    expect(changedVaultFilesIn(vault, manifest)).toEqual([]);
  });

  it('reports exactly the file whose bytes changed', () => {
    commitVaultManifestTo(vault, manifest);
    write('Notes/a.md', 'alpha EDITED');
    const changed = changedVaultFilesIn(vault, manifest).map((p) => p.slice(vault.length + 1));
    expect(changed).toEqual(['Notes/a.md']);
  });

  it('reports a brand-new file added after the baseline', () => {
    commitVaultManifestTo(vault, manifest);
    write('Notes/new.md', 'fresh');
    const changed = changedVaultFilesIn(vault, manifest).map((p) => p.slice(vault.length + 1));
    expect(changed).toEqual(['Notes/new.md']);
  });

  it('REQ-VAULT-032 AC3: detects new and changed captures without extracting Archive.md or transient files', () => {
    commitVaultManifestTo(vault, manifest);
    const note = write('Raw/Sessions/2026-07-05T00-00-00Z-foo.md', 'agent-owned capture');
    write('Raw/Sessions/working.md.work', 'transient');
    write('Raw/Sessions/.editing.md', 'transient');
    write('Raw/Sessions/Archive.md', 'machine-owned archive');
    write('graphify-out/graph.json', '{"nodes":[]}');
    write('Library/Codeflare/treeview.plug.js', 'bundle');
    expect(changedVaultFilesIn(vault, manifest)).toEqual([note]);
    commitVaultManifestTo(vault, manifest);
    expect(changedVaultFilesIn(vault, manifest)).toEqual([]);
    writeFileSync(note, 'edited');
    expect(changedVaultFilesIn(vault, manifest)).toEqual([note]);
    commitVaultManifestTo(vault, manifest);
    expect(changedVaultFilesIn(vault, manifest)).toEqual([]);
  });

  it('REQ-VAULT-003 AC1: Pi and Claude prune root Memory without hiding nearby notes', () => {
    // A manifest committed before this exclusion can still mention Memory.
    writeVaultManifest(manifest, {
      ...collectVaultFileHashes(vault),
      'Memory/Projects/workspace/MEMORY.md': createHash('sha256').update('old facts').digest('hex'),
    });
    const before = readFileSync(manifest);
    const memory = write('Memory/Projects/workspace/MEMORY.md', 'Hermes workspace facts');
    const recovery = write('Memory/.failures.md.recovery-1', 'Hermes recovery copy');
    const sibling = write('Memory-notes/idea.md', 'ordinary note');
    const nested = write('Notes/Memory/idea.md', 'ordinary nested note');
    const literalBackslash = write('Memory\\adjacent.md', 'ordinary Linux filename');
    const expected = [literalBackslash, nested, sibling].sort();
    const claudeChanges = execFileSync('python3', [
      resolve('preseed/agents/claude/plugins/codeflare-vault/scripts/vault-manifest.py'),
      'changed', vault, manifest,
    ], { encoding: 'utf8' }).trim().split('\n').sort();

    expect(claudeChanges).toEqual(expected);
    readFailure.path = memory;
    try {
      expect(changedVaultFilesIn(vault, manifest).sort()).toEqual(expected);
    } finally {
      readFailure.path = '';
    }
    expect(readFileSync(manifest)).toEqual(before);
    expect(readFileSync(memory, 'utf8')).toBe('Hermes workspace facts');
    expect(readFileSync(recovery, 'utf8')).toBe('Hermes recovery copy');
  });

  it('REQ-VAULT-011: both scanners select Markdown anywhere in eligible Vault paths', () => {
    commitVaultManifestTo(vault, manifest);
    const expected = ['Outside/Deep/page.md', 'root.md', 'Projects/Design.MD', 'Raw/Sessions/new.md'].map(name => write(name, 'note')).sort();
    for (const ext of ['pdf', 'txt', 'json', 'yaml', 'png', 'md.work']) write(`Outside/Deep/other.${ext}`, 'ignored');
    expect(changedVaultFilesIn(vault, manifest).sort()).toEqual(expected);
    expect(execFileSync('python3', [resolve('preseed/agents/claude/plugins/codeflare-vault/scripts/vault-manifest.py'),
      'changed', vault, manifest], { encoding: 'utf8' }).trim().split('\n').sort()).toEqual(expected);
  });

  it('hashes by content: identical bytes at two paths share a hash, different bytes differ', () => {
    write('Notes/same1.md', 'identical');
    write('Notes/same2.md', 'identical');
    const hashes = collectVaultFileHashes(vault);
    expect(hashes['Notes/same1.md']).toBe(hashes['Notes/same2.md']);
    expect(hashes['Notes/a.md']).not.toBe(hashes['Notes/same1.md']);
  });

  it('excludes the four codeflare-authoritative root pages from the manifest', () => {
    write('Index.md', 'x');
    write('README.md', 'x');
    write('CONFIG.md', 'x');
    write('STYLES.md', 'x');
    const hashes = collectVaultFileHashes(vault);
    for (const page of ['Index.md', 'README.md', 'CONFIG.md', 'STYLES.md']) {
      expect(hashes[page]).toBeUndefined();
    }
  });

  it('REQ-VAULT-026 AC5: Claude and Pi commit equivalent manifest content', () => {
    const claudeManifest = join(vault, 'graphify-out', 'claude-manifest.json');
    const piManifest = join(vault, 'graphify-out', 'pi-manifest.json');
    write('Index.md', 'excluded root page');
    write('Raw/Sessions/generated.md', 'saved capture');
    write('Raw/Sessions/Archive.md', 'excluded machine archive');
    write('Raw/Sessions/Archive.mdX/test.md', 'nested');
    write('Raw/Sessions/Archive.md-copy.md', 'direct note');
    // Both contained and outside file/directory links are ineligible in both runtimes.
    symlinkSync(join(vault, 'Notes/a.md'), join(vault, 'Notes/contained-link.md'));
    outside = mkdtempSync(join(tmpdir(), 'vault-symlink-outside-'));
    writeFileSync(join(outside, 'private.md'), 'must not be attributed through a link');
    symlinkSync(join(outside, 'private.md'), join(vault, 'Notes/outside-link.md'));
    symlinkSync(outside, join(vault, 'Inbox/outside-directory'));
    symlinkSync(join(vault, 'Notes/sub'), join(vault, 'Inbox/directory-link'));
    symlinkSync(join(vault, 'missing'), join(vault, 'Notes/dangling-link.md'));

    execFileSync('python3', [
      resolve('preseed/agents/claude/plugins/codeflare-vault/scripts/vault-manifest.py'),
      'commit',
      vault,
      claudeManifest,
    ]);
    commitVaultManifestTo(vault, piManifest);

    const piContent = JSON.parse(readFileSync(piManifest, 'utf8'));
    expect(piContent).toEqual(JSON.parse(readFileSync(claudeManifest, 'utf8')));
    expect(Object.keys(piContent.files).sort()).toEqual(['Inbox/c.md', 'Notes/a.md', 'Notes/sub/b.md', 'Raw/Sessions/Archive.md-copy.md', 'Raw/Sessions/generated.md']);
    expect(Object.keys(piContent.files)).not.toContain('Index.md');
    expect(Object.keys(piContent.files)).not.toContain('Raw/Sessions/Archive.md');
    expect(Object.keys(piContent.files)).not.toContain('Raw/Sessions/Archive.mdX/test.md');
  });

  it('REQ-VAULT-026/027: returns the SHA of the exact atomically written manifest bytes', () => {
    const hashes = collectVaultFileHashes(vault);
    const returnedHash = writeVaultManifest(manifest, hashes);
    const bytes = readFileSync(manifest);

    expect(returnedHash).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(returnedHash).toBe(vaultManifestContentHash(hashes));
  });

  it('REQ-VAULT-027: promotes only a matching staged manifest', () => {
    const stage = join(vault, 'graphify-out', 'vault-extract-manifest.request.pending.json');
    const hashes = collectVaultFileHashes(vault);
    const expectedHash = writeVaultManifest(stage, hashes);
    const stagedBytes = readFileSync(stage, 'utf8');

    expect(promoteVaultManifest(stage, manifest, expectedHash)).toBe('promoted');
    expect(existsSync(stage)).toBe(false);
    expect(readFileSync(manifest, 'utf8')).toBe(stagedBytes);
  });

  it('REQ-VAULT-027: rejects mismatched staged bytes without changing the committed manifest', () => {
    commitVaultManifestTo(vault, manifest);
    const committedBefore = readFileSync(manifest, 'utf8');
    const stage = join(vault, 'graphify-out', 'vault-extract-manifest.request.pending.json');
    writeVaultManifest(stage, { ...collectVaultFileHashes(vault), 'Notes/new.md': 'a'.repeat(64) });

    expect(promoteVaultManifest(stage, manifest, 'b'.repeat(64))).toBe('invalid');
    expect(readFileSync(manifest, 'utf8')).toBe(committedBefore);
    expect(existsSync(stage)).toBe(true);
  });

  it('REQ-VAULT-027: recovers rename-before-cleanup only when committed bytes match', () => {
    const stage = join(vault, 'graphify-out', 'vault-extract-manifest.request.pending.json');
    const expectedHash = writeVaultManifest(stage, collectVaultFileHashes(vault));
    expect(promoteVaultManifest(stage, manifest, expectedHash)).toBe('promoted');

    expect(promoteVaultManifest(stage, manifest, expectedHash)).toBe('already-promoted');
    expect(promoteVaultManifest(stage, manifest, 'c'.repeat(64))).toBe('invalid');
  });
});
