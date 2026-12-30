/**
 * Test navigation: Pure manifest/bundle parsing fixtures: malformed data, canonical paths, compatibility and exact-byte integrity.
 * Fixtures are local/CI evidence, not production deployment or live Access acceptance.
 * Requirement IDs in describe blocks link each behavior to sdd/spec/operators.md.
 */
import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../lib/error-types';
import { parseOperatorManifest, parsePinnedOperatorManifest, parseOperatorBundle, parseDispatcherApplication } from '../../operators/distribution';
import { normalDispatcherBundle } from './fixtures/normal-dispatcher';

const ENDPOINT = 'https://operator.example.test/discovery';
const manifest = () => ({
  schemaVersion: 1,
  interfaceVersion: 1,
  id: 'example-operator',
  name: 'Example operator',
  description: 'Platform acceptance fixture',
  coreVersion: '1.0.0',
  intentVersion: '1.0.0',
  inputSchema: { type: 'object', properties: { message: { type: 'string' } } },
  requiredCapabilities: ['inference', 'session', 'storage'],
  artifact: { path: '/bundles/example.json', sha256: 'a'.repeat(64) },
});
const bundle = () => ({
  schemaVersion: 1,
  interfaceVersion: 1,
  compatibilityDate: '2026-02-05',
  compatibilityFlags: ['nodejs_compat'],
  mainModule: 'index.js',
  modules: {
    'index.js': { js: 'export default { fetch() { return new Response("fixture"); } };' },
    'resources/intent.txt': { text: 'Create the requested test marker.' },
  },
});
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
async function digest(bytes: Uint8Array): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
}

describe('application recovery metadata is bounded package display data', () => {
  const recovery = { label: 'Reset Locks', description: 'Reset the selected fenced records.', prefix: 'renovate:head:' };
  it('preserves the optional package-owned descriptor', () => {
    const input = { ...manifest(), application: { controlVersion: 1, recovery } };
    expect(parseOperatorManifest(JSON.stringify(input), ENDPOINT).application?.recovery).toEqual(recovery);
    expect(parseOperatorManifest(JSON.stringify(manifest()), ENDPOINT).application).toBeUndefined();
  });
  it.each([{ label: ' ' }, { label: 'x'.repeat(81) }, { label: 'bad\nlabel' },
    { description: ' ' }, { description: 'x'.repeat(513) }, { description: 'bad\u007fdescription' },
    { prefix: ':' }, { prefix: 'bad/slash:' }, { prefix: 'no-colon' }, { prefix: `${'a'.repeat(128)}:` },
    { authority: true }])('rejects invalid descriptor %j', patch => {
    expect(() => parseOperatorManifest(JSON.stringify({ ...manifest(), application: {
      controlVersion: 1, recovery: { ...recovery, ...patch },
    } }), ENDPOINT)).toThrow(ValidationError);
  });
});

describe('REQ-OPERATOR-010: operator discovery boundary', () => {
  it('returns compatible metadata and resolves the artifact only within the registered origin', () => {
    const input = manifest();
    expect(parseOperatorManifest(JSON.stringify(input), ENDPOINT)).toEqual({
      ...input,
      artifact: { ...input.artifact, url: 'https://operator.example.test/bundles/example.json' },
    });
  });

  it.each([
    ['schema version', { schemaVersion: 2 }],
    ['interface version', { interfaceVersion: 2 }],
    ['missing ID', { id: undefined }],
    ['invalid ID', { id: '../other' }],
    ['empty name', { name: '' }],
    ['unknown capability', { requiredCapabilities: ['administrator'] }],
    ['duplicate capability', { requiredCapabilities: ['session', 'session'] }],
    ['caller identity', { principalId: 'other-user' }],
    ['caller bindings', { bindings: { BUCKET: 'other' } }],
    ['wire-supplied artifact URL', { artifact: { path: '/bundles/example.json', sha256: 'a'.repeat(64),
      url: 'https://operator.example.test/bundles/example.json' } }],
    ['invalid input metadata', { inputSchema: [] }],
    ['missing core version', { coreVersion: undefined }],
  ])('rejects %s', (_label, patch) => {
    expect(() => parseOperatorManifest(JSON.stringify({ ...manifest(), ...patch }), ENDPOINT))
      .toThrow(ValidationError);
  });

  it.each([
    'http://operator.example.test/discovery',
    'https://user:password@operator.example.test/discovery',
    'https://operator.example.test/discovery#fragment',
    'https://127.0.0.1/discovery',
    'https://[::1]/discovery',
    'https://localhost/discovery',
    'not-a-url',
  ])('rejects unsafe registration endpoint %s', endpoint => {
    expect(() => parseOperatorManifest(JSON.stringify(manifest()), endpoint)).toThrow(ValidationError);
  });

  it.each([
    '//other.example.test/bundle.json', 'https://other.example.test/bundle.json',
    '/bundles/../secret', '/bundles/./bundle.json', '/bundles/%2e%2e/secret',
    '/bundles\\secret', '/bundle.json?secret=value', '/bundle.json#fragment',
  ])('rejects noncanonical artifact path %s', path => {
    expect(() => parseOperatorManifest(JSON.stringify({
      ...manifest(), artifact: { path, sha256: 'a'.repeat(64) },
    }), ENDPOINT)).toThrow(ValidationError);
  });

  it('refuses malformed discovery without returning supplied credential or metadata values', () => {
    const credential = 'PRIVATE_DISCOVERY_CREDENTIAL_SENTINEL';
    const metadata = 'PRIVATE_DISCOVERY_METADATA_SENTINEL';
    try {
      parseOperatorManifest(JSON.stringify({ ...manifest(), description: metadata }),
        `https://user:${credential}@operator.example.test/discovery`);
      expect.fail('Unsafe endpoint accepted');
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect(String(error)).not.toContain(credential);
      expect(String(error)).not.toContain(metadata);
      expect(JSON.stringify(error)).not.toContain(credential);
      expect(JSON.stringify(error)).not.toContain(metadata);
    }
  });

  it('rejects malformed JSON, invalid digest and metadata over the UTF-8 byte bound', () => {
    expect(() => parseOperatorManifest('<html>Login</html>', ENDPOINT)).toThrow(ValidationError);
    expect(() => parseOperatorManifest(JSON.stringify({
      ...manifest(), artifact: { path: '/bundle.json', sha256: 'not-a-digest' },
    }), ENDPOINT)).toThrow(ValidationError);
    expect(() => parseOperatorManifest(JSON.stringify({
      ...manifest(), description: 'é'.repeat(33 * 1024),
    }), ENDPOINT)).toThrow(ValidationError);
  });
});

describe('REQ-OPERATOR-010/035: pinned normalized manifest boundary', () => {
  it.each([ENDPOINT, 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher'])(
    'revalidates acquisition-normalized metadata against the actual registered source %s without changing the pin', endpoint => {
      const approved = parseOperatorManifest(JSON.stringify(manifest()), endpoint);
      const stored = JSON.stringify(approved);
      expect(parsePinnedOperatorManifest(stored, endpoint)).toEqual(approved);
    });

  it.each([
    ['foreign origin', 'https://foreign.example.test/bundles/example.json'],
    ['same-origin different path', 'https://operator.example.test/bundles/other.json'],
    ['noncanonical same resource', 'https://operator.example.test/bundles/../bundles/example.json'],
    ['query', 'https://operator.example.test/bundles/example.json?private=value'],
    ['missing derived URL', undefined],
  ])('rejects %s instead of replacing the stored URL with a derived value', (_name, url) => {
    const approved = parseOperatorManifest(JSON.stringify(manifest()), ENDPOINT);
    expect(() => parsePinnedOperatorManifest(JSON.stringify({ ...approved, artifact: { ...approved.artifact, url } }), ENDPOINT))
      .toThrow(ValidationError);
  });

  it('retains strict artifact and top-level validation for stored metadata', () => {
    const approved = parseOperatorManifest(JSON.stringify(manifest()), ENDPOINT);
    for (const changed of [
      { ...approved, artifact: { ...approved.artifact, authority: 'PRIVATE_STORED_AUTHORITY' } },
      { ...approved, principalId: 'other-user' },
      { ...approved, artifact: { ...approved.artifact, path: '/../secret' } },
      { ...approved, artifact: { ...approved.artifact, sha256: 'invalid-digest' } },
    ]) {
      expect(() => parsePinnedOperatorManifest(JSON.stringify(changed), ENDPOINT)).toThrow(ValidationError);
    }
  });
});

describe('REQ-OPERATOR-048: production Dispatcher bundle boundary', () => {
  const generated = normalDispatcherBundle();
  const application = { schemaVersion: 3, sourceCommit: generated.sourceCommit,
    compatibilityDate: generated.compatibilityDate, compatibilityFlags: generated.compatibilityFlags,
    mainModule: 'entry.js', modules: { 'entry.js': { js: 'throw new Error("must not run at acquisition")' } } };
  it('binds exact bytes to the original source without evaluating the entry', async () => {
    const bytes = encode(application);
    expect(await parseDispatcherApplication(bytes, await digest(bytes), application.sourceCommit)).toEqual(application);
    await expect(parseDispatcherApplication(bytes, await digest(bytes), 'b'.repeat(40))).rejects.toThrow(ValidationError);
    await expect(parseDispatcherApplication(encode({ ...application, modules: {} }), await digest(bytes), application.sourceCommit)).rejects.toThrow(ValidationError);
  });
  it.each([
    ['facet', { schemaVersion: 1 }], ['dedicated deployment', generated], ['mixed hosting', { hosting: generated.hosting }],
    ['injected credentials', { env: { KEY: 'private' } }], ['class export', { className: generated.className }],
    ['SDK', { versions: generated.versions }], ['compatibility', { compatibilityDate: '2026-02-05' }],
    ['outbound', { globalOutbound: true }], ['noncanonical entry', { mainModule: '../entry.js' }],
    ['text entry', { modules: { 'entry.js': { text: 'not executable' } } }],
  ] as const)('rejects Dispatcher bytes with %s even with the correct digest', async (_label, patch) => {
    const bytes = encode({ ...application, ...patch });
    await expect(parseDispatcherApplication(bytes, await digest(bytes), application.sourceCommit)).rejects.toThrow(ValidationError);
  });
});

describe('REQ-OPERATOR-030: approved bundle boundary', () => {
  it('returns only validated approved bundle data without evaluating JavaScript', async () => {
    const input = bundle();
    input.modules['index.js'].js = 'throw new Error("Module must not execute during validation");';
    const bytes = encode(input);
    expect(await parseOperatorBundle(bytes, await digest(bytes))).toEqual(input);
  });

  it('rejects tampered bytes despite otherwise valid bundle shape', async () => {
    const original = encode(bundle());
    const changed = encode({ ...bundle(), modules: { 'index.js': { js: 'export default {};' } } });
    await expect(parseOperatorBundle(changed, await digest(original))).rejects.toThrow(ValidationError);
  });

  it.each([
    ['schema version', { schemaVersion: 2 }],
    ['interface version', { interfaceVersion: 2 }],
    ['undeclared main', { mainModule: 'missing.js' }],
    ['compatibility date', { compatibilityDate: '2099-01-01' }],
    ['compatibility flags', { compatibilityFlags: ['unknown_flag'] }],
    ['inherited environment', { env: { SECRET: 'never-inherit' } }],
    ['outbound override', { globalOutbound: null }],
    ['text main', { modules: { 'index.js': { text: 'not executable' } } }],
    ['unsupported module', { modules: { 'index.js': { py: 'print("no")' } } }],
    ['ambiguous module type', { modules: { 'index.js': { js: 'export default {};', text: 'ambiguous' } } }],
  ])('rejects approved bytes with %s', async (_label, patch) => {
    const bytes = encode({ ...bundle(), ...patch });
    await expect(parseOperatorBundle(bytes, await digest(bytes))).rejects.toThrow(ValidationError);
  });

  it.each(['../escape.js', '/absolute.js', 'a/../escape.js', 'a\\escape.js', 'a/%2e%2e/escape.js'])
    ('rejects unsafe module name %s', async name => {
      const input = bundle();
      const bytes = encode({ ...input, modules: { ...input.modules, [name]: { js: 'export default {};' } } });
      await expect(parseOperatorBundle(bytes, await digest(bytes))).rejects.toThrow(ValidationError);
    });

  it('rejects malformed JSON and excessive module count even with matching approved digest', async () => {
    const malformed = new TextEncoder().encode('not JSON');
    await expect(parseOperatorBundle(malformed, await digest(malformed))).rejects.toThrow(ValidationError);
    const modules = Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`module-${i}.js`, { js: '' }]));
    const bytes = encode({ ...bundle(), mainModule: 'module-0.js', modules });
    await expect(parseOperatorBundle(bytes, await digest(bytes))).rejects.toThrow(ValidationError);
  });

  it('refuses invalid approved bundle shapes without returning source or credential sentinels', async () => {
    const source = 'PRIVATE_BUNDLE_SOURCE_SENTINEL';
    const credential = 'PRIVATE_BUNDLE_CREDENTIAL_SENTINEL';
    const bytes = encode({ ...bundle(), mainModule: '../escape.js',
      modules: { 'index.js': { js: `throw new Error("${source} ${credential}")` } } });
    try {
      await parseOperatorBundle(bytes, await digest(bytes));
      expect.fail('Invalid bundle accepted');
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      for (const sentinel of [source, credential]) {
        expect(String(error)).not.toContain(sentinel);
        expect(JSON.stringify(error)).not.toContain(sentinel);
      }
    }
  });

  it('rejects oversized artifacts and malformed digest without disclosing source', async () => {
    await expect(parseOperatorBundle(new Uint8Array(8 * 1024 * 1024 + 1), 'a'.repeat(64)))
      .rejects.toThrow(ValidationError);
    const bytes = encode(bundle());
    await expect(parseOperatorBundle(bytes, 'not-a-digest')).rejects.toThrow(ValidationError);
  });
});
