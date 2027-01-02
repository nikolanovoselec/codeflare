import { createHash } from 'node:crypto';
import type { Env } from '../types';
import { resolveBucketName } from '../lib/access';
import { readBoundedResponse } from '../lib/bounded-stream';
import { SETUP_KEYS } from '../lib/kv-keys';
import { activePersonalAccount, operatorDeployment } from '../lib/operator-identity';
import { createR2Client, getR2Url } from '../lib/r2-client';
import { getRegimeState } from '../lib/r2-regime-state';
import { computeKeyMd5, getSseHeaders } from '../lib/r2-sse';
import type { OperatorRuntimePlan } from './activity';
import { operatorOwnerKey } from './browser-activity';
import { dispatcherCapacities } from './dispatcher-capacity-limits';
import { DispatcherRefusal } from './dispatcher-refusal';
import { decideOperatorStorage } from './interception-policy';
import { authorizeDispatcherPlan, dispatcherStorage, type DispatcherOperation } from './operator-runtime-capability';

function deny(): never { throw new DispatcherRefusal('authority-unverified', 'Dispatcher storage unavailable'); }

/** No account discovery or custom transport. Only the deployment's own R2 origin can receive signed headers. */
async function storageOrigin(env: Env) {
  const account = env.R2_ACCOUNT_ID || await env.KV.get(SETUP_KEYS.ACCOUNT_ID);
  if (!account || !/^[a-f0-9]{32}$/.test(account)) deny();
  const origin = `https://${account}.r2.cloudflarestorage.com`;
  if (env.R2_ENDPOINT && env.R2_ENDPOINT !== origin && env.R2_ENDPOINT !== `${origin}/`) deny();
  return origin;
}

/** Resolve before journal reservation, but never send until the Activity owns the operation.
 * The scope is stable across runs of this pin, not across owners, installations or releases. */
export async function prepareDispatcherStorage(plan: OperatorRuntimePlan, env: Env, operation: DispatcherOperation,
  current: () => Promise<boolean>) {
  const call = dispatcherStorage.parse(operation.body);
  if (!('selection' in plan.receipt)) deny();
  const { installation, operator, release } = plan.receipt.selection;
  const limits = dispatcherCapacities(operator.policy);
  const authorize = async () => {
    const { authority } = await authorizeDispatcherPlan(plan, env, 'storage');
    if (authority.sessionJwt === undefined && !await activePersonalAccount(env, authority.human.email)) deny();
    if (operation.signal?.aborted || !await current() || Date.now() >= plan.deadline) deny();
    return authority.human;
  };
  const owner = await authorize();
  const worker = env.CLOUDFLARE_WORKER_NAME;
  const origin = await storageOrigin(env);
  const bucket = await resolveBucketName(env, owner.email);
  const scope = createHash('sha256').update(JSON.stringify([origin, worker, operatorDeployment(env), bucket,
    await operatorOwnerKey(owner), operator.repositoryId, operator.id, installation.id, release.id,
    release.manifestDigest, release.bundleDigest])).digest('hex');
  const prefix = `.codeflare/dispatcher-storage/${scope}/`;
  const path = prefix + call.key;
  const storage = { readPrefixes: [prefix], writePrefixes: [prefix] };
  if (new TextEncoder().encode(path).byteLength > 1024 || !decideOperatorStorage({ storage }, call.operation, path).allowed) {
    throw new DispatcherRefusal('policy-denied');
  }
  const url = getR2Url(origin, bucket, path);
  const state = await getRegimeState(env, bucket);
  const key = env.ENCRYPTION_KEY;
  if (state.status !== 'ready' || !Number.isSafeInteger(state.generation) || state.generation < 0
    || !['sse-c', 'plain'].includes(state.regime)
    || state.regime === 'sse-c' && (!key || state.keyMd5 && computeKeyMd5(key) !== state.keyMd5)) deny();
  const headers = getSseHeaders(env, state.regime === 'plain');
  const { R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = env;
  const client = createR2Client({ R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY });
  const recheck = async () => {
    if (env.R2_ACCESS_KEY_ID !== R2_ACCESS_KEY_ID || env.R2_SECRET_ACCESS_KEY !== R2_SECRET_ACCESS_KEY
      || env.CLOUDFLARE_WORKER_NAME !== worker || env.ENCRYPTION_KEY !== key || await storageOrigin(env) !== origin
      || await resolveBucketName(env, owner.email) !== bucket
      || JSON.stringify(await getRegimeState(env, bucket)) !== JSON.stringify(state)) deny();
    await authorize();
  };
  const method = call.operation === 'write' ? 'PUT' : 'GET';
  const perform = async () => {
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(limits.sourceTimeoutMs, plan.deadline - Date.now())));
    const signal = operation.signal ? AbortSignal.any([operation.signal, timeout]) : timeout;
    try {
      // AwsClient.fetch retries 5xx responses. Sign separately so a lost PUT acknowledgement
      // can never purchase a second write outside the Activity journal.
      const signed = await client.sign(url, { method, headers, redirect: 'manual', signal,
        ...(call.operation === 'write' && { body: new TextEncoder().encode(call.body) }) });
      await recheck();
      signal.throwIfAborted();
      const response = await fetch(signed);
      if (!signal.aborted && !response.redirected && call.operation === 'read' && response.status === 200) {
        const bytes = await readBoundedResponse(response, limits.dispatcherRequestBytes, 'Dispatcher object', signal);
        return Response.json({ body: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) });
      }
      void response.body?.cancel().catch(() => undefined);
      if (signal.aborted || response.redirected) deny();
      if (call.operation === 'write' && response.status === 200) return Response.json({ written: true });
      if (call.operation === 'read' && response.status === 404) return Response.json({ body: null });
      deny();
    } catch {
      // Never retain signed requests, response metadata, or provider exceptions in diagnostics.
      throw new DispatcherRefusal('operation-failed');
    }
  };
  // Synthetic target binds cached replies to this namespace without exposing the R2 address
  // or allowing HTTP receipts/readbacks to authorize or resolve a storage operation.
  return { perform, recheck, request: { method, url: `https://operator.internal/storage/${scope}` } as const };
}
