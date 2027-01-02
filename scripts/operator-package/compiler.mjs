import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const encoder = new TextEncoder();
const COMMIT = /^[0-9a-f]{40}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const PATH_CHARS = /^[A-Za-z0-9_@./~-]+$/;
const CAPABILITIES = new Set(['session', 'pi', 'storage', 'inference', 'fetch']);
const portalTool = value => typeof value === 'string' && value.length <= 128
  && /^mcp:[a-z][a-z0-9_-]{0,63}:[A-Za-z0-9_.-]+$/.test(value);
function fail(message) { throw new Error(`Invalid operator package: ${message}`); }
function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name} must be an object`);
  return value;
}
function exactKeys(value, allowed, name) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${name} contains unsupported field ${key}`);
}
function string(value, name, min, max) {
  if (typeof value !== 'string' || value.length < min || value.length > max) fail(`${name} is invalid`);
}
function canonicalPath(value, absolute = false) {
  return typeof value === 'string' && value.length <= 512 && value.startsWith('/') === absolute
    && PATH_CHARS.test(value) && (absolute ? value.slice(1) : value).split('/').every(segment =>
      segment && segment !== '.' && segment !== '..' && segment !== '__proto__'
      && segment !== 'constructor' && segment !== 'prototype');
}
function sha(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
function jsonBytes(value) { return encoder.encode(`${JSON.stringify(stable(value))}\n`); }
function validateModules(modules, mainModule) {
  object(modules, 'bundle.modules');
  const names = Object.keys(modules);
  if (!names.length || names.length > 128) fail('bundle.modules count is invalid');
  for (const name of names) {
    if (!canonicalPath(name)) fail(`module path ${name} is not canonical`);
    const module = object(modules[name], `module ${name}`);
    const keys = Object.keys(module);
    if (keys.length !== 1 || !['js', 'text'].includes(keys[0]) || typeof module[keys[0]] !== 'string') fail(`module ${name} is invalid`);
  }
  if (!canonicalPath(mainModule) || !modules[mainModule] || !Object.hasOwn(modules[mainModule], 'js')) fail('mainModule must name a JavaScript module');
}

async function normalizeResources(resources, modules) {
  if (resources === undefined) return undefined;
  const input = object(resources, 'bundle.resources');
  exactKeys(input, ['schemaVersion', 'files'], 'bundle.resources');
  if (input.schemaVersion !== 1 || !Array.isArray(input.files) || input.files.length > 64) fail('bundle.resources is invalid');
  const destinations = new Set();
  const files = [];
  for (const raw of input.files) {
    const file = object(raw, 'resource');
    exactKeys(file, ['source', 'destination', 'sha256', 'size'], 'resource');
    if (!canonicalPath(file.source) || !canonicalPath(file.destination)) fail('resource path is not canonical');
    if (destinations.has(file.destination)) fail('resource destinations must be unique');
    destinations.add(file.destination);
    const module = modules[file.source];
    if (!module || !Object.hasOwn(module, 'text')) fail('resource source must name a text module');
    const bytes = encoder.encode(module.text);
    if (bytes.byteLength > 1024 * 1024) fail('resource exceeds the size limit');
    const digest = sha(bytes);
    if (file.sha256 !== undefined && file.sha256 !== digest) fail('resource digest does not match exact bytes');
    if (file.size !== undefined && file.size !== bytes.byteLength) fail('resource size does not match exact bytes');
    files.push({ source: file.source, destination: file.destination, sha256: digest, size: bytes.byteLength });
  }
  return { schemaVersion: 1, files };
}

async function buildBundle(raw) {
  const bundle = { ...object(raw, 'bundle') };
  if (bundle.schemaVersion === 3) {
    exactKeys(bundle, ['schemaVersion', 'sourceCommit', 'compatibilityDate', 'compatibilityFlags', 'mainModule', 'modules'], 'Dispatcher application');
    if (typeof bundle.sourceCommit !== 'string' || !COMMIT.test(bundle.sourceCommit)
      || bundle.compatibilityDate !== '2026-09-10' || JSON.stringify(bundle.compatibilityFlags) !== '["nodejs_compat"]') fail('Dispatcher application metadata is incompatible');
    validateModules(bundle.modules, bundle.mainModule);
    if (Object.hasOwn(bundle.modules, 'codeflare-dispatcher-v1.js')) fail('Dispatcher client module is reserved');
    return { bundle, dispatcher: true };
  }
  exactKeys(bundle, ['schemaVersion', 'interfaceVersion', 'compatibilityDate', 'compatibilityFlags', 'mainModule', 'modules', 'resources'], 'Operator bundle');
  if (bundle.schemaVersion !== 1 || bundle.interfaceVersion !== 1 || bundle.compatibilityDate !== '2026-02-05'
    || JSON.stringify(bundle.compatibilityFlags) !== '["nodejs_compat"]') fail('Operator bundle metadata is incompatible');
  validateModules(bundle.modules, bundle.mainModule);
  const resources = await normalizeResources(bundle.resources, bundle.modules);
  if (resources === undefined) delete bundle.resources; else bundle.resources = resources;
  return { bundle, dispatcher: false };
}

function applicationMetadata(value) {
  const application = object(value, 'manifest.application');
  exactKeys(application, ['controlVersion', 'configurationSchema', 'githubWriteRepositoriesPath', 'schedule', 'recovery'], 'manifest.application');
  if (application.controlVersion !== 1) fail('application control version is incompatible');
  if (application.configurationSchema !== undefined) object(application.configurationSchema, 'application configuration schema');
  const validPointer = path => typeof path === 'string' && path.length >= 2 && path.length <= 512 && path.startsWith('/')
    && path.slice(1).split('/').every(part => part && !/~(?![01])/u.test(part)
      && !['__proto__', 'constructor', 'prototype'].includes(part.replace(/~1/g, '/').replace(/~0/g, '~')));
  if (application.githubWriteRepositoriesPath !== undefined && !validPointer(application.githubWriteRepositoriesPath)) {
    fail('application repository path is invalid');
  }
  if (application.schedule !== undefined) {
    const schedule = object(application.schedule, 'application schedule');
    exactKeys(schedule, ['enabledPath', 'intervalSecondsPath'], 'application schedule');
    if (schedule.enabledPath === schedule.intervalSecondsPath) fail('application schedule fields must be distinct');
    for (const name of ['enabledPath', 'intervalSecondsPath']) {
      const path = schedule[name];
      if (!validPointer(path)) {
        fail('application schedule path is invalid');
      }
    }
  }
  if (application.recovery !== undefined) {
    const recovery = object(application.recovery, 'application recovery');
    exactKeys(recovery, ['label', 'description', 'prefix'], 'application recovery');
    const text = (value, max) => typeof value === 'string' && value.trim().length > 0
      && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
    if (!text(recovery.label, 80) || !text(recovery.description, 512)
      || typeof recovery.prefix !== 'string' || recovery.prefix.length > 128
      || !/^[A-Za-z0-9][A-Za-z0-9:_-]*:$/u.test(recovery.prefix)) fail('application recovery metadata is invalid');
  }
  return application;
}

function buildManifest(raw, bundleDigest, dispatcher) {
  const manifest = { ...object(raw, 'manifest'), artifact: { path: '/operator-bundle.json', sha256: bundleDigest } };
  exactKeys(manifest, ['schemaVersion', 'interfaceVersion', 'id', 'name', 'description', 'coreVersion', 'intentVersion', 'profile', 'inputSchema', 'outputSchema', 'application', 'requiredCapabilities', 'artifact'], 'manifest');
  if (manifest.schemaVersion !== 1 || manifest.interfaceVersion !== 1 || !ID.test(manifest.id || '')) fail('manifest identity is invalid');
  string(manifest.name, 'manifest.name', 1, 256); string(manifest.description, 'manifest.description', 0, 4096);
  string(manifest.coreVersion, 'manifest.coreVersion', 1, 128); string(manifest.intentVersion, 'manifest.intentVersion', 1, 128);
  if (manifest.name.trim() !== manifest.name || !['conductor', 'dispatcher', undefined].includes(manifest.profile)) fail('manifest metadata is invalid');
  if (dispatcher !== (manifest.profile === 'dispatcher')) fail('bundle does not match registered profile');
  object(manifest.inputSchema, 'manifest.inputSchema');
  if (manifest.outputSchema !== undefined) object(manifest.outputSchema, 'manifest.outputSchema');
  if (manifest.application !== undefined) applicationMetadata(manifest.application);
  if (!Array.isArray(manifest.requiredCapabilities) || manifest.requiredCapabilities.length > 5
    || new Set(manifest.requiredCapabilities).size !== manifest.requiredCapabilities.length
    || manifest.requiredCapabilities.some(value => !CAPABILITIES.has(value) && !(dispatcher && (portalTool(value)
      || value === 'catalog-review' && manifest.application?.schedule && manifest.requiredCapabilities.includes('inference'))))) {
    fail('manifest capabilities are invalid');
  }
  if (dispatcher) {
    if (!manifest.application || !manifest.outputSchema || manifest.requiredCapabilities.some(value =>
      !['fetch', 'inference', 'storage', 'catalog-review'].includes(value) && !(portalTool(value) && manifest.requiredCapabilities.includes('fetch')))) {
      fail('Dispatcher requires an application, output schema and only private application capabilities');
    }
    for (const schema of [manifest.inputSchema, manifest.outputSchema, manifest.application.configurationSchema]) {
      if (schema?.type !== undefined && !['object', 'array', 'string', 'integer', 'number', 'null', 'boolean'].includes(schema.type)) {
        fail('unsupported application schema type');
      }
    }
  }
  return manifest;
}

function buildProvenance(raw, manifestDigest, bundleDigest, sourceCommit) {
  if (raw === undefined) return undefined;
  const provenance = { ...object(raw, 'provenance'), manifestDigest, bundleDigest };
  if (provenance.origin === 'local') {
    exactKeys(provenance, ['origin', 'sourceCommit', 'compilerCommit', 'manifestDigest', 'bundleDigest'], 'local provenance');
    if (!sourceCommit || provenance.sourceCommit !== sourceCommit || typeof provenance.compilerCommit !== 'string'
      || !COMMIT.test(provenance.compilerCommit)) fail('local source or compiler is invalid');
    return provenance;
  }
  exactKeys(provenance, ['repositoryId', 'sourceCommit', 'compilerCommit', 'manifestDigest', 'bundleDigest', 'workflow'], 'provenance');
  if (!Number.isSafeInteger(provenance.repositoryId) || provenance.repositoryId <= 0 || typeof provenance.sourceCommit !== 'string' || !COMMIT.test(provenance.sourceCommit)
    || typeof provenance.compilerCommit !== 'string' || !COMMIT.test(provenance.compilerCommit)
    || provenance.sourceCommit !== sourceCommit && sourceCommit !== undefined) fail('provenance source is invalid');
  const workflow = object(provenance.workflow, 'provenance.workflow');
  exactKeys(workflow, ['id', 'ref', 'runId', 'runAttempt'], 'provenance.workflow');
  for (const key of ['id', 'runId', 'runAttempt']) if (!Number.isSafeInteger(workflow[key]) || workflow[key] <= 0) fail('provenance workflow is invalid');
  string(workflow.ref, 'provenance.workflow.ref', 1, 512);
  return provenance;
}

export async function compileOperatorPackage(input) {
  const config = object(input, 'configuration');
  exactKeys(config, ['manifest', 'bundle', 'provenance'], 'configuration');
  const { bundle, dispatcher } = await buildBundle(config.bundle);
  const bundleBytes = jsonBytes(bundle);
  if (bundleBytes.byteLength > 8 * 1024 * 1024) fail('bundle exceeds the size limit');
  const manifest = buildManifest(config.manifest, sha(bundleBytes), dispatcher);
  const manifestBytes = jsonBytes(manifest);
  if (manifestBytes.byteLength > 64 * 1024) fail('manifest exceeds the size limit');
  const provenance = buildProvenance(config.provenance, sha(manifestBytes), sha(bundleBytes), dispatcher ? bundle.sourceCommit : undefined);
  if (dispatcher && !provenance) fail('Dispatcher provenance is required');
  const files = new Map([['operator-manifest.json', manifestBytes], ['operator-bundle.json', bundleBytes]]);
  if (provenance) files.set('operator-provenance.json', jsonBytes(provenance));
  return { files, manifest, bundle, provenance, manifestDigest: sha(manifestBytes), bundleDigest: sha(bundleBytes) };
}

export async function writeOperatorPackage(input, outputDirectory) {
  const compiled = await compileOperatorPackage(input);
  await mkdir(outputDirectory, { recursive: true });
  for (const [name, bytes] of compiled.files) await writeFile(join(outputDirectory, name), bytes, { flag: 'wx' });
  return compiled;
}
