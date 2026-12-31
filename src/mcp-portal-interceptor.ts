import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Env } from './types';
import { getConfiguredMcpPortals, type McpPortal } from './lib/mcp-portals';
import { getValidMcpPortalToken, type McpPortalTokenFailure } from './lib/mcp-portal-token';

import { createLogger } from './lib/logger';

const logger = createLogger('mcp-portal-interceptor');

export interface McpPortalInterceptorProps { bucket: string; portals: McpPortal[]; strict?: boolean; operator?: boolean }
const denied = (status: number, code: string, error = 'MCP portal unavailable.') => Response.json({ code, error },
  { status, headers: { 'Cache-Control': 'no-store' } });

/** No JSON-RPC parsing/buffering/replay: preserve real upstream streams and statuses. */
export async function forwardMcpPortal(request: Request, env: Env, props: McpPortalInterceptorProps | undefined,
  send: typeof fetch = fetch): Promise<Response> {
  if (!props?.bucket || props.operator || !Array.isArray(props.portals)) return denied(403, 'MCP_OWNER_REQUIRED');
  const url = new URL(request.url);
  const matches = props.portals.filter(p => new URL(p.url).href === url.href);
  if (url.protocol !== 'https:' || matches.length !== 1) return denied(403, 'MCP_DESTINATION_DENIED');
  const portal = matches[0]!;
  if (!(await getConfiguredMcpPortals(env.KV)).some(p => p.name === portal.name && p.url === portal.url)) return denied(403, 'MCP_CONFIGURATION_CHANGED');
  if (props.strict && !env.EGRESS) return denied(503, 'MCP_EGRESS_UNAVAILABLE');
  let token: string | null;
  let failure: McpPortalTokenFailure | undefined;
  const temporarilyUnavailable = () => denied(503, 'MCP_CREDENTIAL_UNAVAILABLE', 'MCP portal credentials are temporarily unavailable. Try again.');
  try {
    token = await getValidMcpPortalToken(env, props.bucket, portal, send, outcome => {
      failure = outcome;
      logger.warn('MCP credential unavailable', { portalId: portal.name, ...outcome });
    });
  } catch { return temporarilyUnavailable(); }
  if (!token) {
    if (failure?.reason === 'lookup-unavailable' || failure?.reason === 'no-refresh-token'
        || (failure?.reason === 'refresh-error' && failure.detail === 'invalid_grant')) {
      return denied(401, 'MCP_RECONNECT_REQUIRED', `Connect or re-authorize MCP portal ${portal.name} in Settings → Model Context Protocol.`);
    }
    return temporarilyUnavailable();
  }
  return sendPortalRequest(request, env, token, !!props.strict, send);
}

/** Internal transport only. The caller has verified the owner, destination and grant.
 * Dispatcher constructs a new request and rechecks its step after credential renewal. */
export async function sendPortalRequest(request: Request, env: Env, token: string, strict: boolean,
  send: typeof fetch = fetch): Promise<Response> {
  if (strict && !env.EGRESS) return denied(503, 'MCP_EGRESS_UNAVAILABLE');
  const headers = new Headers();
  // Forward MCP transport context, never agent-asserted identity/credentials.
  for (const key of ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id']) {
    const value = request.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  headers.set('Authorization', `Bearer ${token}`);
  const upstream = strict ? env.EGRESS!.fetch.bind(env.EGRESS) : send;
  let response: Response;
  try {
    response = await upstream(new Request(request, { headers, redirect: 'manual' }));
  } catch { return denied(502, 'MCP_UPSTREAM_UNAVAILABLE'); }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    return denied(502, 'MCP_REDIRECT_DENIED');
  }
  const returned = new Headers(response.headers);
  for (const header of ['set-cookie', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']) returned.delete(header);
  // In particular, preserve portal-issued downstream authorization URLs and WWW-Authenticate context.
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: returned });
}
export class McpPortalInterceptor extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    return forwardMcpPortal(request, this.env, (this.ctx as unknown as { props?: McpPortalInterceptorProps }).props);
  }
}
