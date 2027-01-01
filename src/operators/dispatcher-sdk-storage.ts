import { measuredStep, type StepObserver } from './dispatcher-diagnosis';
import { OperatorInferenceSelectionError } from './inference-selection';
import { createModels, ModelsError, getSupportedThinkingLevels, type ModelThinkingLevel, type AuthResult, type Credential, type CredentialStore, type OAuthAuth } from '@earendil-works/pi-ai';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import { registerBunOAuthFlows } from '@earendil-works/pi-ai/bun-oauth';
import { refresh } from './dispatcher-oauth.generated.mjs';
import { awaitModelResponse } from './dispatcher-model-stream';
import { personalTransportStrict } from '../lib/personal-pi-forwarding';
import { isPersonalPiDestination } from '../lib/personal-pi-destinations';
import { controllerFetch } from '../lib/controller-egress';
import type { Env } from '../types';
import { createR2Client, getR2Url } from '../lib/r2-client';
import { getRegimeState } from '../lib/r2-regime-state';
import { computeKeyMd5, getSseHeaders } from '../lib/r2-sse';
import { SETUP_KEYS } from '../lib/kv-keys';
import type { SafePiAuthFailure } from './pi-auth-failure';

// The SDK's opaque OAuth imports are not discovered by Worker bundling.
// Keep shared, side-effect-free toAuth derivation available. Refresh uses the scoped module below.
registerBunOAuthFlows();

export interface SdkStorageScope {
  bucket: string;
  email: string;
  activityId: string;
  generation: number;
  deadline: number;
  provider: string;
  model: string;
  reasoningLevel: string | null;
}
export class DispatcherSdkStorageError extends Error {
  declare authFailure?: SafePiAuthFailure;
  constructor(public readonly status: number, message = 'Private SDK storage unavailable', options?: ErrorOptions) { super(message, options); }
}
/** A missing saved selection is distinct from a denied or unavailable storage read. */
export class DispatcherSdkSettingsUnconfiguredError extends DispatcherSdkStorageError {
  constructor(readonly missing: 'model' | 'login' = 'model') { super(403, 'Saved Dispatcher selection is not configured'); }
}
export type DispatcherSdkCredentialResult = { ok: true; value: AuthResult }
  | { ok: false; status: 403 | 409 | 413; message: string; stack?: string; cause?: unknown; authFailure?: SafePiAuthFailure };
type JsonObject = Record<string, unknown>;
const LIMIT = 1024 * 1024;
const AUTH = '.pi/agent/auth.json';
const SETTINGS = '.pi/agent/settings.json';
function deny(status = 403): never { throw new DispatcherSdkStorageError(status); }
function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
type SavedSettingsScope = Pick<SdkStorageScope, 'bucket' | 'email' | 'deadline'>;
function settingsScopeValid(scope: SavedSettingsScope): void {
  if (!scope || !/^[a-z0-9][a-z0-9.-]{1,62}$/.test(scope.bucket)
    || typeof scope.email !== 'string' || !scope.email || scope.email !== scope.email.trim().toLowerCase()
    || !Number.isSafeInteger(scope.deadline)) deny();
}
function scopeValid(scope: SdkStorageScope): void {
  settingsScopeValid(scope);
  if (typeof scope.activityId !== 'string' || !scope.activityId || scope.activityId.length > 256
    || [scope.provider, scope.model].some(id => typeof id !== 'string' || !id || id.length > 512 || /[\x00-\x20\x7f]/.test(id))
    || !Number.isSafeInteger(scope.generation) || scope.generation < 0 || !Number.isSafeInteger(scope.deadline)) deny();
}
function active(scope: SavedSettingsScope): void { if (Date.now() >= scope.deadline) deny(); }
async function bounded(response: Response, signal: AbortSignal, check: () => void): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > LIMIT) {
    void response.body?.cancel().catch(() => undefined); deny(413);
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      check();
      const chunk = await reader.read();
      check();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > LIMIT) { abort(); deny(413); }
      chunks.push(chunk.value);
    }
  } catch (error) { abort(); check(); throw error; }
  finally { signal.removeEventListener('abort', abort); reader.releaseLock(); }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}
function text(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes); } catch { return deny(); }
}
function json(bytes: Uint8Array): JsonObject {
  try { const value: unknown = JSON.parse(text(bytes)); if (object(value)) return value; } catch { /* private failure */ }
  return deny();
}
async function privateOperation<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof DispatcherSdkStorageError) throw error;
    throw new DispatcherSdkStorageError(403, 'Private SDK storage unavailable', { cause: error });
  }
}
/** Snapshot the actual bucket regime and key; no setup discovery or repair. */
async function transport(env: Env, scope: SavedSettingsScope, authorize: () => Promise<void>, until: number,
  externalSignal?: AbortSignal) {
  const startedAt = Date.now();
  const timeoutMs = Math.max(1, Math.min(30_000, until - startedAt));
  const signal = AbortSignal.any([...(externalSignal ? [externalSignal] : []), AbortSignal.timeout(timeoutMs)]);
  type Boundary = 'before-r2' | 'response-body';
  type Category = 'incoming-abort' | 'local-timeout' | 'original-deadline';
  let abortedBy: Category | undefined;
  const classifyAbort = () => {
    // Snapshot the first composed abort, never its potentially private reason.
    abortedBy = externalSignal?.aborted ? 'incoming-abort'
      : until <= startedAt + timeoutMs ? 'original-deadline' : 'local-timeout';
  };
  if (signal.aborted) classifyAbort();
  else signal.addEventListener('abort', classifyAbort, { once: true });
  const check = (boundary: Boundary) => {
    if (signal.aborted || Date.now() >= until) {
      throw new DispatcherSdkStorageError(403, 'Private SDK storage unavailable', { cause: {
        category: abortedBy ?? 'original-deadline', boundary, elapsedMs: Math.max(0, Date.now() - startedAt),
      } });
    }
  };
  const live = async (boundary: Boundary = 'before-r2') => {
    check(boundary);
    try { await authorize(); } catch (error) { check(boundary); throw error; }
    check(boundary);
  };
  await live();
  const key = env.ENCRYPTION_KEY;
  const state = await getRegimeState(env, scope.bucket);
  if (state.status !== 'ready' || !['plain', 'sse-c'].includes(state.regime)) deny(409);
  if (state.regime === 'sse-c' && (!key || state.keyMd5 && computeKeyMd5(key) !== state.keyMd5)) deny();
  const snapshot = JSON.stringify(state);
  const headers = getSseHeaders({ ENCRYPTION_KEY: key }, state.regime === 'plain');
  const guard = async (boundary: Boundary = 'before-r2') => {
    await live(boundary);
    if (env.ENCRYPTION_KEY !== key || JSON.stringify(await getRegimeState(env, scope.bucket)) !== snapshot) deny(409);
    await live(boundary);
  };
  const accountId = env.R2_ACCOUNT_ID || await env.KV.get(SETUP_KEYS.ACCOUNT_ID);
  const endpoint = env.R2_ENDPOINT || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  const endpointUrl = new URL(endpoint);
  if (endpointUrl.protocol !== 'https:' || endpointUrl.username || endpointUrl.password || endpointUrl.search
    || endpointUrl.hash || endpointUrl.pathname !== '/') deny();
  const client = createR2Client(env);
  await guard();
  const request = async (url: string, init?: RequestInit) => {
    await guard();
    const pending = client.fetch(new Request(url, { ...init, headers: { ...headers, ...Object.fromEntries(new Headers(init?.headers)) }, redirect: 'manual', signal }));
    let response: Response;
    try { response = await awaitModelResponse(pending, signal); }
    catch (error) { check('response-body'); throw error; }
    // Only read/write consume this response; both revalidate after handling it,
    // before returning bytes or confirming persistence.
    try { if (response.redirected || response.status >= 300 && response.status < 400) deny(); }
    catch (error) { void response.body?.cancel().catch(() => undefined); throw error; }
    return response;
  };
  const read = async (path: string) => {
    const response = await request(getR2Url(endpoint, scope.bucket, path));
    if (response.status !== 200 && response.status !== 404) { void response.body?.cancel().catch(() => undefined); deny(); }
    const bytes = response.status === 200 ? await bounded(response, signal, () => check('response-body')) : null;
    if (!bytes) void response.body?.cancel().catch(() => undefined);
    await guard('response-body');
    return { bytes, etag: response.headers.get('etag') };
  };
  const write = async (path: string, value: JsonObject, etag: string) => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    if (bytes.byteLength > LIMIT) deny(413);
    let response: Response;
    try {
      response = await request(getR2Url(endpoint, scope.bucket, path), {
        method: 'PUT', headers: { 'if-match': etag, 'content-type': 'application/json' }, body: bytes,
      });
    } catch (error) {
      if (error instanceof DispatcherSdkStorageError) throw error;
      // This request carries the whole credential file. Transport exceptions
      // must not retain its body, unlike existing read-only R2 causal evidence.
      throw new DispatcherSdkStorageError(403, 'SDK credential persistence unavailable');
    }
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 412) deny(409);
    if (!response.ok) deny();
    await guard('response-body');
  };
  return { guard, read, write, signal };
}

/** One decoder for both profile selection and every credential release/refresh fence. */
function savedDefaults(bytes: Uint8Array | null) {
  const saved = bytes ? json(bytes) : {};
  const { defaultProvider, defaultModel, modelThinkingLevels } = saved;
  if (defaultProvider === undefined || defaultModel === undefined || defaultProvider === '' || defaultModel === '') throw new DispatcherSdkSettingsUnconfiguredError();
  const valid = (value: unknown): value is string => typeof value === 'string' && value.length > 0
    && value.length <= 512 && !/[\x00-\x20\x7f]/.test(value);
  if (!valid(defaultProvider) || !valid(defaultModel) || modelThinkingLevels !== undefined && !object(modelThinkingLevels)) deny();
  const reasoning = modelThinkingLevels?.[`${defaultProvider}/${defaultModel}`] ?? saved.defaultThinkingLevel ?? null;
  if (reasoning !== null && (typeof reasoning !== 'string'
    || !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(reasoning))) deny();
  return { settings: { defaultProvider, defaultModel }, reasoning };
}

/** Restrict inference to built-in HTTP adapters with a per-request fetch hook.
 * Do this before opening credentials, for initial selection and on every wake. */
export function dispatcherNativeModel(providerId: string, modelId: string, level: string | null) {
  const provider = builtinProviders().find(item => item.id === providerId);
  const model = provider?.getModels().find(item => item.id === modelId);
  if (!provider || !model || model.provider !== providerId
    || !['openai-responses', 'openai-completions', 'openai-codex-responses', 'anthropic-messages'].includes(model.api)) {
    throw new OperatorInferenceSelectionError('SOURCE_NOT_ELIGIBLE', 'Unsupported private Pi transport');
  }
  if (level !== null && !getSupportedThinkingLevels(model).includes(level as ModelThinkingLevel)) {
    throw new OperatorInferenceSelectionError('REASONING_NOT_ELIGIBLE', 'Unsupported private Pi reasoning');
  }
  return { provider, model };
}

/** Shared by the read-only setup check and the SDK credential store. Never
 * execute a credential command, probe a vendor, or rotate during setup. */
function selectedCredential(id: string, raw: JsonObject) {
  const provider = builtinProviders().find(item => item.id === id);
  if (!provider) deny();
  let credential: Credential;
  if (raw.type === 'api_key') {
    const { key, env } = raw;
    if (!provider.auth.apiKey || typeof key !== 'string' || !key.trim() || key.trimStart().startsWith('!') || /[\r\n\x00]/.test(key)) deny();
    if (env !== undefined && (!object(env) || Object.values(env).some(value => typeof value !== 'string'))) deny();
    credential = { type: 'api_key', key, ...(env === undefined ? {} : { env: env as Record<string, string> }) };
  } else {
    if (!provider.auth.oauth) deny();
    credential = oauthCredential(raw);
  }
  return { provider, credential };
}

/** Return only saved identifiers and reasoning. Enablement may validate the selected login locally. */
export async function readDispatcherSdkFiles(input: SavedSettingsScope & {
  env: Env; signal?: AbortSignal; current: () => Promise<boolean>; observeStep?: StepObserver; checkLogin?: boolean;
}): Promise<{ settings: { defaultProvider: string; defaultModel: string }; reasoningOverride?: string }> {
  return privateOperation(async () => {
    settingsScopeValid(input);
    const authorize = async () => {
      active(input);
      if (!await input.current()) deny();
      const owner = input.env.CONTAINER.get(input.env.CONTAINER.idFromName(`bucket-owner:${input.bucket}`)) as unknown as {
        claimBucketOwner(email: string, allowInitialClaim: boolean): Promise<string>;
      };
      if (await owner.claimBucketOwner(input.email, false) !== 'owned') deny();
      active(input);
    };
    const io = await transport(input.env, input, authorize, input.deadline, input.signal);
    const body = await measuredStep(input.observeStep, 'settings-read', () => io.read(SETTINGS));
    const { settings, reasoning } = await measuredStep(input.observeStep, 'settings-parse', () => savedDefaults(body.bytes));
    if (input.checkLogin) {
      try { dispatcherNativeModel(settings.defaultProvider, settings.defaultModel, reasoning); }
      catch (error) {
        if (error instanceof OperatorInferenceSelectionError) throw new DispatcherSdkSettingsUnconfiguredError('model');
        throw error;
      }
      const file = await io.read(AUTH);
      const auth = file.bytes ? json(file.bytes) : {};
      const raw = Object.hasOwn(auth, settings.defaultProvider) ? auth[settings.defaultProvider] : undefined;
      if (!object(raw)) throw new DispatcherSdkSettingsUnconfiguredError('login');
      try { selectedCredential(settings.defaultProvider, raw); }
      catch (error) {
        if (error instanceof DispatcherSdkStorageError) throw new DispatcherSdkSettingsUnconfiguredError('login');
        throw error;
      }
      const latest = savedDefaults((await io.read(SETTINGS)).bytes);
      if (latest.settings.defaultProvider !== settings.defaultProvider || latest.settings.defaultModel !== settings.defaultModel
        || latest.reasoning !== reasoning) deny(409);
    }
    await measuredStep(input.observeStep, 'settings-final-guard', () => io.guard());
    // Omission remains provider-default; no synthetic Medium/Off or installation fallback.
    return { settings, ...(reasoning === null ? {} : { reasoningOverride: reasoning }) };
  });
}

/** Only Root can supply this live, request-owned RPC authority. No App fields select it. */
export interface SdkCredentialAuthority { current(): Promise<boolean> }

function oauthCredential(value: unknown): Credential {
  if (!object(value) || value.type !== 'oauth' || typeof value.expires !== 'number'
    || !Number.isFinite(value.expires) || value.expires <= 0) deny();
  for (const field of ['access', 'refresh']) {
    const token = value[field];
    if (typeof token !== 'string' || !token.trim() || token.startsWith('!') || /[\r\n\x00]/.test(token)) deny();
  }
  // Public built-ins own token endpoints. Stored endpoint/env overrides cannot
  // turn private maintenance into caller-addressed credential-bearing I/O.
  if (Object.keys(value).some(key => /url|host|endpoint|^env$|^headers$/i.test(key))) deny();
  if (value.clientId !== undefined && (typeof value.clientId !== 'string' || !value.clientId.trim()
    || /[\r\n\x00]/.test(value.clientId))) deny();
  if (value.scopes !== undefined && (!Array.isArray(value.scopes)
    || value.scopes.some(scope => typeof scope !== 'string' || !scope || /[\r\n\x00]/.test(scope)))) deny();
  return value as unknown as Credential;
}

/** Closed private evidence from Pi AI 1.8; never retain SDK/vendor text. */
function sdkAuthFailure(error: unknown, providerId: string) {
  const own = (value: unknown, key: string): unknown => {
    try {
      if (value === null || typeof value !== 'object') return undefined;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    } catch { return undefined; }
  };
  let sdkCode: 'model_source' | 'model_validation' | 'provider' | 'stream' | 'auth' | 'oauth' | null = null;
  try {
    if (error instanceof ModelsError) {
      const code = own(error, 'code');
      if (code === 'model_source' || code === 'model_validation' || code === 'provider'
        || code === 'stream' || code === 'auth' || code === 'oauth') sdkCode = code;
    }
  } catch { /* Uninspectable exceptions remain unclassified. */ }
  let sdkStage: 'refresh' | 'derivation' | null = null;
  const message = own(error, 'message');
  if (sdkCode === 'oauth' && typeof message === 'string') {
    // ModelsError appends cause detail after the SDK-owned template.
    for (const stage of ['refresh', 'derivation'] as const) {
      const prefix = stage === 'refresh' ? `OAuth refresh failed for ${providerId}`
        : `OAuth auth derivation failed for ${providerId}`;
      if (message === prefix || message.startsWith(`${prefix}: `)) sdkStage = stage;
    }
  }
  const cause = own(error, 'cause');
  const exception = sdkStage ? cause : error;
  let exceptionCategory: 'unknown' | 'error' | 'timeout' | 'abort' = 'unknown';
  let nativeName: unknown;
  try {
    // DOMException.name is a native accessor, not an application getter.
    nativeName = Object.getOwnPropertyDescriptor(DOMException.prototype, 'name')?.get?.call(exception);
  } catch { /* Other causes do not pass the native DOMException brand check. */ }
  try {
    const name = nativeName ?? own(exception, 'name');
    if (name === 'TimeoutError') exceptionCategory = 'timeout';
    else if (name === 'AbortError') exceptionCategory = 'abort';
    else if (typeof nativeName === 'string' || exception instanceof Error) exceptionCategory = 'error';
  } catch { /* Proxies cannot replace the functional refusal. */ }
  let httpStatus: number | null = null;
  let oauthError: 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'unauthorized_client'
    | 'unsupported_grant_type' | 'invalid_scope' | null = null;
  const detail = own(cause, 'message');
  // Only the pinned SDK's HTTP formatter is recognized. Limit parsing, not I/O;
  // no body, arbitrary exception code, or provider-specific error is retained.
  if (sdkStage === 'refresh' && typeof detail === 'string') {
    const match = /^OpenAI (?:OAuth token request|Codex token refresh) failed \(([45][0-9]{2})\): /.exec(detail);
    if (match) {
      httpStatus = Number(match[1]);
      try {
        // A large HTML/JSON error body must not hide its safe HTTP status.
        // Only bounded suffixes are parsed for the optional standard code.
        const code = detail.length <= 8192 ? own(JSON.parse(detail.slice(match[0].length)), 'error') : undefined;
        if (code === 'invalid_request' || code === 'invalid_client' || code === 'invalid_grant'
          || code === 'unauthorized_client' || code === 'unsupported_grant_type' || code === 'invalid_scope') oauthError = code;
      } catch { /* Unknown/non-JSON bodies supply no OAuth classification. */ }
    }
  }
  return { sdkCode, sdkStage, exceptionCategory, httpStatus, oauthError };
}

// These are the reviewed immutable destinations of the pinned SDK, not a
// caller-configurable provider map. Pi still owns serialization and rotation.
const tokenEndpoints = new Map([
  ['openai', 'https://auth.openai.com/api/accounts/oauth/token'],
  ['openai-codex', 'https://auth.openai.com/oauth/token'],
  ['anthropic', 'https://platform.claude.com/v1/oauth/token'],
  ['kimi-coding', 'https://auth.kimi.com/api/oauth/token'],
  ['xai', 'https://auth.x.ai/oauth2/token'],
  ['meta', 'https://api.meta.ai/muse-code/key'],
  ['github-copilot', 'https://api.github.com/copilot_internal/v2/token'],
]);

/** A single locked SDK refresh. An SDK retry is not a second send grant. */
export function dispatcherOAuthRefresh(env: Env, provider: string, current: () => Promise<void>,
  lease: AbortSignal): OAuthAuth['refresh'] {
  return async (credential, timeout) => {
    const signal = AbortSignal.any([lease, timeout]);
    const check = async () => { signal.throwIfAborted(); await current(); signal.throwIfAborted(); };
    await check();
    let calls = 0;
    const result = await refresh(provider, credential, signal, async (input, init) => {
      const request = new Request(input, init);
      const copilot = provider === 'github-copilot';
      // Copilot's refresh additionally reads the new credential's model catalog.
      const target = calls === 0 ? request.url === tokenEndpoints.get(provider)
        : calls === 1 && copilot && /^https:\/\/api\.(?:individual|business|enterprise)\.githubcopilot\.com\/models$/.test(request.url);
      if (!target || request.method !== (copilot ? 'GET' : 'POST')
        || !isPersonalPiDestination(new URL(request.url), env)) deny();
      calls++;
      const transportSignal = AbortSignal.any([signal, request.signal]);
      const outbound = new Request(request, { redirect: 'manual', signal: transportSignal });
      const strict = await personalTransportStrict(env);
      if (strict && !env.EGRESS) deny();
      await check();
      if (!strict && await personalTransportStrict(env)) deny();
      transportSignal.throwIfAborted();
      const response = await awaitModelResponse(strict ? controllerFetch(env, outbound, undefined) : fetch(outbound), transportSignal);
      try {
        if (response.redirected || response.status >= 300 && response.status < 400) deny();
        const body = await bounded(response, transportSignal, () => transportSignal.throwIfAborted());
        await check();
        return new Response(body, { status: response.status });
      } catch (error) {
        void response.body?.cancel().catch(() => undefined);
        throw error;
      }
    });
    await check();
    if (!calls) deny();
    return result;
  };
}

/** Serialized by the existing bucket-owner metadata DO, never a user Host. */
export async function handleDispatcherSdkCredentials(storage: DurableObjectStorage, env: Env,
  scope: SdkStorageScope, authority: SdkCredentialAuthority,
  retainModification: (pending: Promise<unknown>) => void): Promise<AuthResult> {
  return privateOperation(async () => {
    scopeValid(scope);
    const authorize = async () => {
      active(scope);
      if (!authority || !await authority.current()
        || await storage.get<string>('bucketOwnerEmail') !== scope.email) deny();
      active(scope);
    };
    const io = await transport(env, scope, authorize, scope.deadline);
    const selectionCurrent = async () => {
      const { settings, reasoning } = savedDefaults((await io.read(SETTINGS)).bytes);
      if (settings.defaultProvider !== scope.provider || settings.defaultModel !== scope.model
        || reasoning !== scope.reasoningLevel) deny();
    };
    const snapshot = async () => {
      await selectionCurrent();
      const file = await io.read(AUTH);
      const auth = file.bytes ? json(file.bytes) : {};
      const raw = Object.hasOwn(auth, scope.provider) ? auth[scope.provider] : undefined;
      if (!object(raw)) {
        const error = new DispatcherSdkStorageError(403);
        error.authFailure = { code: 'PI_LOGIN_REQUIRED', reason: 'missing', provider: scope.provider };
        throw error;
      }
      return { ...file, auth, raw };
    };
    let saved = await snapshot();
    const { provider } = selectedCredential(scope.provider, saved.raw);
    let storageFailure: unknown;
    const storageOperation = async <T>(operation: () => Promise<T>): Promise<T> => {
      try { return await operation(); }
      catch (error) { storageFailure = error; throw error; }
    };
    const checkProvider = (id: string) => { if (id !== scope.provider) deny(); };
    const credentials: CredentialStore = {
      // The initial read is already validated within this request. Refresh
      // modification and final release still reread the original R2 files.
      read: id => storageOperation(async () => {
        checkProvider(id);
        if (io.signal.aborted) deny();
        return selectedCredential(scope.provider, saved.raw).credential;
      }),
      modify: (id, fn) => {
        const pending = (async () => {
          checkProvider(id);
          // Re-read under the metadata lock. No retry after CAS conflict: a
          // concurrent login/other-provider update wins the whole-file revision.
          saved = await storageOperation(snapshot);
          const current = oauthCredential(saved.raw);
          const original = JSON.stringify(current);
          const next = await fn(current);
          return storageOperation(async () => {
            await selectionCurrent();
            if (next !== undefined) {
              oauthCredential(next);
              // SDK freshness is rechecked under the lock; an already renewed
              // credential must not cause an unnecessary persistent mutation.
              if (JSON.stringify(next) === original) return next;
              if (!saved.etag || !/^"[^"\r\n]+"$/.test(saved.etag)) deny();
              await io.write(AUTH, { ...saved.auth, [id]: next }, saved.etag);
              const persisted = await snapshot();
              if (JSON.stringify(persisted.raw) !== JSON.stringify(next)) deny(409);
              saved = persisted;
              return next;
            }
            return current;
          });
        })();
        retainModification(pending);
        return pending;
      },
      list: async () => deny(), delete: async () => deny(),
    };
    const models = createModels({ credentials,
      authContext: { env: async () => undefined, fileExists: async () => false } });
    // Never let an expired credential reach the unscoped SDK transport. Before
    // redemption, require the same R2 revision the locked refresh can replace.
    const oauth = provider.auth.oauth;
    models.setProvider(oauth ? { ...provider, auth: { ...provider.auth, oauth: { ...oauth,
      refresh: dispatcherOAuthRefresh(env, provider.id, async () => {
        if (!saved.etag || !/^"[^"\r\n]+"$/.test(saved.etag)) deny();
        await selectionCurrent();
      }, io.signal),
    } } } : provider);
    let resolved;
    try { resolved = await models.getAuth(scope.provider, { signal: io.signal }); }
    catch (error) {
      // Preserve existing private R2 causal evidence, never SDK/vendor bodies,
      // raw causes or token echoes. Started SDK refresh has no late authority.
      if (storageFailure) throw storageFailure;
      const evidence = sdkAuthFailure(error, scope.provider);
      const category = evidence.sdkCode === 'oauth' ? 'oauth' : 'auth';
      // Own-signal state does not exclude the SDK's independent refresh timeout.
      const requestAborted = io.signal.aborted;
      const abortReason = requestAborted ? 'timeout' : null;
      throw new DispatcherSdkStorageError(403, `SDK authentication unavailable (${category})`, {
        cause: { ...evidence, requestAborted, abortReason },
      });
    }
    const latest = await snapshot();
    if (latest.etag !== saved.etag || JSON.stringify(latest.raw) !== JSON.stringify(saved.raw)) deny(409);
    if (!resolved) deny();
    const apiKey = resolved.auth.apiKey;
    if (apiKey !== undefined && (typeof apiKey !== 'string' || !apiKey.trim() || /[\r\n\x00]/.test(apiKey))) deny();
    // Only SDK-derived request auth crosses RPC, never stored OAuth state or
    // status metadata. Normalize records to ordinary JSON objects for RPC.
    return JSON.parse(JSON.stringify({ auth: resolved.auth, ...(resolved.env ? { env: resolved.env } : {}) }));
  });
}
