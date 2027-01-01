/**
 * REQ-GITHUB-003 / REQ-ENTERPRISE-024: GitHubInterceptor — the security core of enterprise GitHub auth.
 *
 * A WorkerEntrypoint the container DO wires into container egress for the GitHub
 * hosts. It resolves the per-user token from the deploy-keys KV entry (keyed by the
 * BOUND per-session bucket, never by anything in the request), strips the container's
 * placeholder auth, and stamps the real credential at the github.com boundary:
 * Basic x-access-token:<token> for git over HTTPS, Bearer <token> for the REST API.
 *
 * These tests assert behaviour/contract, never copy strings:
 *  - API host  -> Authorization: Bearer <real token>, placeholder gone, API version set.
 *  - git host  -> Authorization: Basic base64("x-access-token:" + real token).
 *  - fail closed (401, NO upstream fetch) when not connected or no bound session.
 *  - unmapped host -> 400, no fetch.
 *  - NO cross-user spoofing: the injected token is the bound bucket's token,
 *    regardless of the placeholder value or any token/identity the request claims.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Env } from '../types';
import { createMockKV } from './helpers/mock-kv';
import { GitHubInterceptor, interceptedGithubHosts } from '../github-interceptor';
import { storeGithubConnection } from '../lib/github-token';
import { LlmInterceptor } from '../llm-interceptor';
import { wireContainerInterception, type InterceptionHost } from '../container/container-interception';
import { buildEnvVars, type ContainerEnvState } from '../container/container-env';
import type { OperatorContainerProfile } from '../container/operator-context';
import { ENTERPRISE_GH_TOKEN_PLACEHOLDER } from '../lib/constants';
import type { OperatorPolicy } from '../operators/policy';
import type { JwtStampingAuthority, JwtStampingPolicy } from '../operators/jwt-stamping';

const BUCKET = 'codeflare-enterprise-u-example-com';
const SESSION_USER = 'u@example.com';
const jwtAuthority: JwtStampingAuthority = { human: { subject: 'human', email: SESSION_USER,
  issuer: 'https://access.example.test', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
  expiresAt: Math.floor(Date.now() / 1000) + 300 }, accessJwt: 'verified.jwt' };
const operatorPolicy = (repositories: string[] = ['octo/allowed']): OperatorPolicy => ({ schemaVersion: 1,
  networkHosts: [], github: { repositories, methods: ['GET'] }, storage: { readPrefixes: [], writePrefixes: [] },
  inference: { routeIds: [], defaultRouteId: null, reasoningLevels: [], defaultReasoningLevel: null,
    inheritUserDefaults: false } });

let mockKV: ReturnType<typeof createMockKV>;

function makeEnv(over: Partial<Env> = {}): Env {
  // No ENCRYPTION_KEY -> kv-crypto plaintext round-trip (encryption-at-rest is
  // covered in github-token.test.ts; here we exercise injection + scoping).
  return { KV: mockKV, ...over } as unknown as Env;
}

function makeInterceptor(
  env: Env = makeEnv(),
  props: { user: string; bucket: string; strict?: boolean; operatorPolicy?: OperatorPolicy;
    jwtStamping?: JwtStampingPolicy; jwtAuthority?: JwtStampingAuthority;
    dispatcher?: { activityId: string; generation: number; operationId: string; responseBytes: number } } | undefined = { user: SESSION_USER, bucket: BUCKET },
): GitHubInterceptor {
  const ctx = { props } as unknown as ExecutionContext;
  return new GitHubInterceptor(ctx, env);
}

/** A captured record of the last upstream fetch the interceptor made. */
let lastFetch: { url: string; method: string; headers: Headers } | null;

it.each(['onboarding', 'other owner', 'revoked', 'cancelled', 'saas', 'default'])(
  'REQ-OPERATOR-100: Dispatcher only uses the current connected repository owner: %s', async kind => {
    const stop = new AbortController();
    const env = makeEnv({ ONBOARDING_LANDING_PAGE: kind === 'default' ? undefined : 'active',
      SAAS_MODE: kind === 'saas' ? 'active' : undefined, OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'fixture-only',
      OPERATOR_ACTIVITY: { getByName: () => ({ dispatcherSourceCurrent: async () => {
        if (kind === 'cancelled') stop.abort();
        return kind !== 'revoked';
      } }) } as never });
    await storeGithubConnection(env, kind === 'other owner' ? 'someone-else' : BUCKET, { source: 'pat', accessToken: 'bound-token' });
    const interceptor = makeInterceptor(env, { bucket: BUCKET, user: SESSION_USER,
      dispatcher: { activityId: 'a', generation: 1, operationId: 'read', responseBytes: 4096 } });
    const result = await interceptor.fetch(new Request('https://api.github.com/repos/octo/project', { signal: stop.signal }));
    expect(result.ok).toBe(kind === 'onboarding');
    if (kind === 'onboarding') expect(lastFetch?.headers.get('authorization')).toBe('Bearer bound-token');
    else expect(lastFetch).toBeNull();
    expect(await result.text()).not.toContain('bound-token');
  });

beforeEach(() => {
  mockKV = createMockKV();
  lastFetch = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const req = input as Request;
    lastFetch = { url: req.url, method: req.method, headers: req.headers };
    return new Response('upstream-ok', { status: 200, headers: { 'content-type': 'application/json' } });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Store a valid (non-expiring) connection for BUCKET. */
async function connect(token: string, env: Env = makeEnv()): Promise<void> {
  await storeGithubConnection(env, BUCKET, { accessToken: token, source: 'oauth', login: 'octo' });
}

it('fails closed on interrupted App renewal and retries on a later intercepted request', async () => {
  const env = makeEnv({ GITHUB_APP_CLIENT_ID: 'app-id', GITHUB_APP_CLIENT_SECRET: 'app-secret' });
  await storeGithubConnection(env, BUCKET, { source: 'app', accessToken: 'expired', refreshToken: 'one-use',
    expiresAt: Date.now() - 1000, login: 'octo' });
  const upstreamAuthorization: (string | null)[] = [];
  let interrupted = true;
  vi.mocked(globalThis.fetch).mockImplementation(async input => {
    const request = input instanceof Request ? input : new Request(input);
    if (new URL(request.url).pathname === '/login/oauth/access_token') {
      if (interrupted) throw new DOMException('Renewal transport interrupted before redemption', 'AbortError');
      return Response.json({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 });
    }
    upstreamAuthorization.push(request.headers.get('Authorization'));
    return new Response(null, { status: request.headers.get('Authorization') === 'Bearer fresh' ? 200 : 401 });
  });
  const interceptor = makeInterceptor(env, { user: SESSION_USER, bucket: BUCKET });
  const url = 'https://api.github.com/user';
  expect((await interceptor.fetch(new Request(url))).status).toBe(401);
  expect(upstreamAuthorization).toEqual([]);
  interrupted = false;
  expect((await interceptor.fetch(new Request(url))).status).toBe(200);
  expect(upstreamAuthorization).toEqual(['Bearer fresh']);
});

describe('REQ-OPERATOR-004: GitHub restrictions before credentials', () => {
  it('cancels the credentialed upstream request when the authorized caller deadline expires', async () => {
    await connect('gho_operator');
    const controller = new AbortController();
    vi.mocked(globalThis.fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const request = input as Request;
      controller.abort();
      if (request.signal.aborted) throw new DOMException('Operation aborted', 'AbortError');
      return new Response('should not be accepted', { status: 200 });
    });
    const response = await makeInterceptor(makeEnv(), { user: SESSION_USER, bucket: BUCKET,
      operatorPolicy: operatorPolicy() }).fetch(new Request('https://api.github.com/repos/octo/allowed/releases/tags/v1.0.0',
      { signal: controller.signal }));
    expect(response.status).toBe(502);
  });
  it('stops an upstream response body when the authorized caller deadline expires', async () => {
    await connect('gho_operator');
    const deadline = new AbortController();
    vi.mocked(globalThis.fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const forwarded = input as Request;
      return new Response(new ReadableStream({ start(stream) {
        forwarded.signal.addEventListener('abort', () => stream.error(new DOMException('Aborted', 'AbortError')));
      } }));
    });
    const response = await makeInterceptor(makeEnv(), { user: SESSION_USER, bucket: BUCKET,
      operatorPolicy: operatorPolicy() }).fetch(new Request('https://api.github.com/repos/octo/allowed/releases/tags/v1.0.0',
      { signal: deadline.signal }));
    deadline.abort();
    await expect(response.text()).rejects.toThrow();
  });
  it('denies an undeclared repository before token lookup or upstream forwarding', async () => {
    const res = await makeInterceptor(makeEnv(), { user: SESSION_USER, bucket: BUCKET, operatorPolicy: operatorPolicy() }).fetch(
      new Request('https://api.github.com/repos/octo/denied/issues'),
    );
    expect(res.status).toBe(403);
    expect((await res.json() as { code?: string }).code).toBe('OPERATOR_GITHUB_DENIED');
    expect(lastFetch).toBeNull();
  });

  it('stamps verified Access after repository authorization while preserving the GitHub credential', async () => {
    await connect('gho_operator');
    const res = await makeInterceptor(makeEnv(), { user: SESSION_USER, bucket: BUCKET, operatorPolicy: operatorPolicy(),
      jwtStamping: { mode: 'list', destinations: ['api.github.com'] }, jwtAuthority }).fetch(
      new Request('https://api.github.com/repos/octo/allowed/issues', {
        headers: { 'cf-access-jwt-assertion': 'spoof' },
      }),
    );
    expect(res.status).toBe(200);
    expect(lastFetch?.headers.get('cf-access-jwt-assertion')).toBe('verified.jwt');
    expect(lastFetch?.headers.get('authorization')).toBe('Bearer gho_operator');
  });

  it('continues through existing credential mediation for a declared repository and method', async () => {
    await connect('gho_operator');
    const res = await makeInterceptor(makeEnv(), { user: SESSION_USER, bucket: BUCKET, operatorPolicy: operatorPolicy() }).fetch(
      new Request('https://api.github.com/repos/octo/allowed/issues'),
    );
    expect(res.status).toBe(200);
    expect(lastFetch?.headers.get('authorization')).toBe('Bearer gho_operator');
  });
});

describe('REQ-GITHUB-003: REST API credential injection', () => {
  it('stamps Authorization: Bearer <real token> on api.github.com and removes the placeholder', async () => {
    await connect('gho_real_secret');
    const res = await makeInterceptor().fetch(
      new Request('https://api.github.com/user/repos?per_page=50', {
        headers: { Authorization: 'Basic codeflare-enterprise', 'x-api-key': 'codeflare-enterprise' },
      }),
    );
    expect(res.status).toBe(200);
    expect(lastFetch?.url).toBe('https://api.github.com/user/repos?per_page=50');
    expect(lastFetch?.headers.get('authorization')).toBe('Bearer gho_real_secret');
    expect(lastFetch?.headers.get('x-api-key')).toBeNull();
  });

  it('pins X-GitHub-Api-Version on the API host when the client did not set one', async () => {
    await connect('gho_x');
    await makeInterceptor().fetch(new Request('https://api.github.com/user'));
    expect(lastFetch?.headers.get('x-github-api-version')).toBe('2022-11-28');
  });

  it('honours a client-pinned X-GitHub-Api-Version (does not overwrite it)', async () => {
    await connect('gho_x');
    await makeInterceptor().fetch(
      new Request('https://api.github.com/user', { headers: { 'X-GitHub-Api-Version': '2099-01-01' } }),
    );
    expect(lastFetch?.headers.get('x-github-api-version')).toBe('2099-01-01');
  });

  it('preserves method, path, query and unrelated headers', async () => {
    await connect('gho_x');
    await makeInterceptor().fetch(
      new Request('https://api.github.com/repos/octo/repo/pulls?state=open', {
        method: 'POST',
        headers: { 'X-Custom': 'keepme' },
        body: '{"title":"x"}',
      }),
    );
    expect(lastFetch?.method).toBe('POST');
    expect(lastFetch?.url).toBe('https://api.github.com/repos/octo/repo/pulls?state=open');
    expect(lastFetch?.headers.get('x-custom')).toBe('keepme');
  });
});

describe('REQ-GITHUB-003: git Smart-HTTP credential injection', () => {
  it('stamps Authorization: Basic x-access-token:<token> on github.com (git), not Bearer', async () => {
    await connect('gho_real_secret');
    await makeInterceptor().fetch(
      new Request('https://github.com/octo/repo.git/info/refs?service=git-upload-pack', {
        headers: { Authorization: `Basic ${btoa('x-access-token:codeflare-enterprise')}` },
      }),
    );
    expect(lastFetch?.headers.get('authorization')).toBe(`Basic ${btoa('x-access-token:gho_real_secret')}`);
    // git host must NOT get a Bearer header (that is the API-host format).
    expect(lastFetch?.headers.get('authorization')?.startsWith('Bearer ')).toBe(false);
    // the API version header is not relevant to the git host.
    expect(lastFetch?.headers.get('x-github-api-version')).toBeNull();
  });
});

describe('REQ-GITHUB-003: Copilot remote GitHub MCP credential injection', () => {
  it('includes api.githubcopilot.com in the intercepted host set', () => {
    expect(interceptedGithubHosts(makeEnv())).toContain('api.githubcopilot.com');
  });

  it('stamps Authorization: Bearer <real token> on api.githubcopilot.com/mcp (not git Basic), strips the placeholder, sets no API-version header', async () => {
    await connect('gho_real_secret');
    const res = await makeInterceptor().fetch(
      new Request('https://api.githubcopilot.com/mcp', {
        method: 'POST',
        headers: { Authorization: 'token codeflare-enterprise', 'content-type': 'application/json' },
        body: '{"jsonrpc":"2.0","method":"initialize"}',
      }),
    );
    expect(res.status).toBe(200);
    expect(lastFetch?.url).toBe('https://api.githubcopilot.com/mcp');
    expect(lastFetch?.headers.get('authorization')).toBe('Bearer gho_real_secret');
    // MCP uses Bearer, never the git Basic format, and carries no REST API version.
    expect(lastFetch?.headers.get('authorization')?.startsWith('Basic ')).toBe(false);
    expect(lastFetch?.headers.has('x-github-api-version')).toBe(false);
  });

  it('relays the upstream response body (SSE / Streamable-HTTP transport)', async () => {
    await connect('gho_real_secret');
    const res = await makeInterceptor().fetch(new Request('https://api.githubcopilot.com/mcp'));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('upstream-ok');
  });
});

describe('REQ-GITHUB-003: fail closed', () => {
  it('returns 401 and makes NO upstream fetch when the user is not connected', async () => {
    const res = await makeInterceptor().fetch(new Request('https://api.github.com/user'));
    expect(res.status).toBe(401);
    expect((await res.json() as Record<string, unknown>).code).toBe('GITHUB_NOT_CONNECTED');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('returns 401 and makes NO upstream fetch when no per-session bucket is bound', async () => {
    await connect('gho_x'); // a token exists, but with no bound session it must NOT be reachable
    // No props at all -> ctx.props is undefined -> no bound bucket.
    const interceptor = new GitHubInterceptor({} as unknown as ExecutionContext, makeEnv());
    const res = await interceptor.fetch(new Request('https://api.github.com/user'));
    expect(res.status).toBe(401);
    expect((await res.json() as Record<string, unknown>).code).toBe('GITHUB_NO_SESSION');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('returns 400 and makes NO upstream fetch for an unmapped host', async () => {
    await connect('gho_x');
    const res = await makeInterceptor().fetch(new Request('https://evil.example.com/user'));
    expect(res.status).toBe(400);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('REQ-GITHUB-003: security property — no cross-user token spoofing', () => {
  it('injects the BOUND bucket token regardless of a real token the request tries to pass through', async () => {
    const env = makeEnv();
    // Two users, two stored tokens.
    await storeGithubConnection(env, BUCKET, { accessToken: 'TOKEN_A', source: 'oauth' });
    await storeGithubConnection(env, 'other-bucket', { accessToken: 'TOKEN_B', source: 'oauth' });

    // Interceptor is bound to user A's bucket. An attacker-controlled request tries
    // to smuggle user B's token through the placeholder slot.
    await makeInterceptor(env, { user: SESSION_USER, bucket: BUCKET }).fetch(
      new Request('https://api.github.com/user', { headers: { Authorization: 'Bearer TOKEN_B' } }),
    );

    // The injected credential is ALWAYS the bound bucket's token; the request's
    // token never survives.
    expect(lastFetch?.headers.get('authorization')).toBe('Bearer TOKEN_A');
    expect(lastFetch?.headers.get('authorization')).not.toContain('TOKEN_B');
  });
});

describe('REQ-GITHUB-003: response hygiene', () => {
  it('strips set-cookie from the upstream response and forwards the status', async () => {
    await connect('gho_x');
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('created', { status: 201, headers: { 'content-type': 'application/json', 'set-cookie': 'sid=abc' } }),
    );
    const res = await makeInterceptor().fetch(new Request('https://api.github.com/user'));
    expect(res.status).toBe(201);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.text()).toBe('created');
  });

  it('does not transparently follow upstream redirects (redirect: manual)', async () => {
    await connect('gho_x');
    let capturedRedirect: string | undefined;
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      capturedRedirect = (input as Request).redirect;
      return new Response('ok', { status: 200 });
    });
    await makeInterceptor().fetch(new Request('https://api.github.com/user'));
    expect(capturedRedirect).toBe('manual');
  });
});

describe('REQ-ENTERPRISE-016: strict gateway egress transport swap / REQ-ENTERPRISE-024', () => {
  /** A Fetcher mock recording each upstream call. */
  function makeEgress(upstream = new Response('upstream-ok', { status: 200, headers: { 'content-type': 'application/json' } })) {
    const calls: { url: string; method: string; headers: Headers; redirect: string }[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const req = input as Request;
      calls.push({ url: req.url, method: req.method, headers: req.headers, redirect: req.redirect });
      return upstream.clone();
    });
    return { calls, fetcher: { fetch: fetchFn } as unknown as Fetcher, fetchFn };
  }

  it('rides env.EGRESS.fetch carrying the injected Bearer credential + manual redirect when strict (global NOT called)', async () => {
    await connect('gho_real_secret');
    for (const status of [201, 429]) {
      const body = status === 201 ? 'created' : 'rate-limited';
      const egress = makeEgress(new Response(body, {
        status, headers: { 'content-type': 'application/json', 'set-cookie': 'sid=abc' },
      }));
      const env = makeEnv({ EGRESS: egress.fetcher } as Partial<Env>);
      const res = await makeInterceptor(env, { user: SESSION_USER, bucket: BUCKET, strict: true }).fetch(
        new Request('https://api.github.com/user', { headers: { Authorization: 'Basic codeflare-enterprise' } }),
      );
      expect(res.status).toBe(status);
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('content-type')).toBe('application/json');
      expect(await res.text()).toBe(body);
      expect(egress.calls[0].url).toBe('https://api.github.com/user');
      expect(egress.calls[0].headers.get('authorization')).toBe('Bearer gho_real_secret');
      expect(egress.calls[0].redirect).toBe('manual');
      expect(lastFetch).toBeNull();
    }
  });

  it('fails closed with 503 EGRESS_UNAVAILABLE when strict but the binding is unbound, and never fetches', async () => {
    await connect('gho_real_secret');
    const res = await makeInterceptor(makeEnv(), { user: SESSION_USER, bucket: BUCKET, strict: true }).fetch(
      new Request('https://api.github.com/user'),
    );
    expect(res.status).toBe(503);
    expect((await res.json() as Record<string, unknown>).code).toBe('EGRESS_UNAVAILABLE');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('preserves no-spoof scoping on the EGRESS leg: injects the bound bucket token, not the request token', async () => {
    const env = makeEnv();
    await storeGithubConnection(env, BUCKET, { accessToken: 'TOKEN_A', source: 'oauth' });
    await storeGithubConnection(env, 'other-bucket', { accessToken: 'TOKEN_B', source: 'oauth' });
    const egress = makeEgress();
    const strictEnv = makeEnv({ EGRESS: egress.fetcher } as Partial<Env>);
    await makeInterceptor(strictEnv, { user: SESSION_USER, bucket: BUCKET, strict: true }).fetch(
      new Request('https://api.github.com/user', { headers: { Authorization: 'Bearer TOKEN_B' } }),
    );
    expect(egress.calls[0].headers.get('authorization')).toBe('Bearer TOKEN_A');
    expect(egress.calls[0].headers.get('authorization')).not.toContain('TOKEN_B');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('uses global fetch (not EGRESS) when strict is off, even with the binding present', async () => {
    await connect('gho_real_secret');
    const egress = makeEgress(new Response('strict-only', { status: 502 }));
    const env = makeEnv({ EGRESS: egress.fetcher } as Partial<Env>);
    const res = await makeInterceptor(env, { user: SESSION_USER, bucket: BUCKET }).fetch(new Request('https://api.github.com/user'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.text()).toBe('upstream-ok');
    expect(lastFetch?.url).toBe('https://api.github.com/user');
    expect(egress.calls).toEqual([]);
  });
});

describe('REQ-GITHUB-003: host configuration', () => {
  it('defaults to github.com + api.github.com + api.githubcopilot.com', () => {
    expect(interceptedGithubHosts(makeEnv())).toEqual(['github.com', 'api.github.com', 'api.githubcopilot.com']);
  });

  it('honours GITHUB_HOST / GITHUB_API_HOST overrides and applies Bearer on the overridden API host', async () => {
    const env = makeEnv({ GITHUB_HOST: 'git.example.com', GITHUB_API_HOST: 'api.example.com' } as Partial<Env>);
    expect(interceptedGithubHosts(env)).toEqual(['git.example.com', 'api.example.com', 'api.githubcopilot.com']);
    await connect('gho_x', env);
    // The overridden API host gets the Bearer credential...
    await makeInterceptor(env).fetch(new Request('https://api.example.com/user'));
    expect(lastFetch?.headers.get('authorization')).toBe('Bearer gho_x');
    // ...and the now-unmapped default github.com fails closed before any fetch.
    lastFetch = null;
    const res = await makeInterceptor(env).fetch(new Request('https://github.com/user'));
    expect(res.status).toBe(400);
    expect(lastFetch).toBeNull();
  });
});

describe('REQ-GITHUB-003 AC3: unavailable credentials deny every GitHub protocol', () => {
  it.each(['missing', 'expired'] as const)('%s token denies git and MCP without upstream I/O', async state => {
    if (state === 'expired') await storeGithubConnection(makeEnv(), BUCKET, {
      accessToken: 'expired-private-canary', source: 'app', expiresAt: Date.now() - 1000,
    });
    for (const url of ['https://github.com/octo/repo.git/info/refs?service=git-upload-pack', 'https://api.githubcopilot.com/mcp']) {
      const response = await makeInterceptor().fetch(new Request(url, { headers: { Authorization: 'Bearer supplied-bypass-canary' } }));
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: 'GITHUB_NOT_CONNECTED' });
      expect(lastFetch).toBeNull();
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

it('REQ-GITHUB-003 AC1: registered GitHub destinations dispatch to GitHub while the AI destination reaches the LLM gateway', async () => {
  const env = makeEnv({ ENTERPRISE_MODE: 'active',
    AIG_GATEWAY_URL: 'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/gw', AIG_TOKEN: 'gateway-private-canary' });
  await connect('github-private-canary', env);
  const registered = new Map<string, { fetch(request: Request): Promise<Response> }>();
  const host = {
    env, _bucketName: BUCKET, _sessionId: null, _userEmail: SESSION_USER, _userGroups: [],
    _cloudflareApiToken: null, _r2AccountId: null, _r2AccessKeyId: null, _r2SecretAccessKey: null,
    logger: { info() {}, warn() {}, error() {} },
    ctx: { exports: {
      GitHubInterceptor: ({ props }: { props: unknown }) => new GitHubInterceptor({ props } as ExecutionContext, env),
      LlmInterceptor: ({ props }: { props: unknown }) => new LlmInterceptor({ props } as ExecutionContext, env),
      CloudflareBrowserInterceptor: () => ({ fetch: async () => new Response('not part of this test', { status: 418 }) }),
    }, container: { interceptOutboundHttps: (pattern: string, fetcher: { fetch(request: Request): Promise<Response> }) => { registered.set(pattern, fetcher); } } },
  } as unknown as InterceptionHost;
  await wireContainerInterception(host);
  for (const [url, authorization] of [
    ['https://github.com/octo/repo.git/info/refs?service=git-upload-pack', `Basic ${btoa('x-access-token:github-private-canary')}`],
    ['https://api.github.com/user/repos', 'Bearer github-private-canary'],
    ['https://api.githubcopilot.com/mcp', 'Bearer github-private-canary'],
    ['https://api.openai.com/v1/models', 'Bearer gateway-private-canary'],
  ]) {
    lastFetch = null;
    const response = await registered.get(new URL(url).hostname)!.fetch(new Request(url, {
      headers: { Authorization: 'Bearer codeflare-enterprise' },
    }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('upstream-ok');
    const capturedRequest = lastFetch as { url: string; method: string; headers: Headers } | null;
    expect(capturedRequest?.headers.get('authorization')).toBe(authorization);
    expect(capturedRequest?.url).toBe(url.includes('api.openai.com')
      ? 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1/models' : url);
  }
});

it.each([false, true])('REQ-GITHUB-317 AC3: restricted Operator keeps GitHub credentials mediated in enterprise=%s', enterprise => {
  const profile: OperatorContainerProfile = {
    schemaVersion: 1, activityId: 'activity', operatorId: 'operator', sessionId: 'session', ownerBucket: BUCKET,
    policyDigest: 'a'.repeat(64), deadline: Date.now() + 60_000, outputPrefix: 'operator/output/',
    human: { subject: 'human', email: SESSION_USER, issuer: 'https://access.example.test', audiences: ['audience'] },
    policy: operatorPolicy(), jwtPolicy: { mode: 'off', destinations: [] },
    piProfile: { provider: 'codeflare', model: 'codeflare-enterprise', thinkingLevel: 'off', systemPrompt: 'test', tools: [] },
  };
  const state = { _bucketName: BUCKET, _sessionId: 'session', _userEmail: SESSION_USER,
    _r2AccountId: 'account', _r2Endpoint: 'https://r2.test', _r2AccessKeyId: 'r2-key', _r2SecretAccessKey: 'r2-secret',
    _sessionMode: 'default', _sessionWorkspace: 'terminal', _terminalMode: 'classic',
    _routeCatalog: [], _routeContextWindows: {}, _routeReasoningLevels: {}, _githubToken: 'github-private-canary',
    _operatorContainerProfile: profile } as unknown as ContainerEnvState;
  const env = makeEnv(enterprise ? { ENTERPRISE_MODE: 'active' } : {});
  const restricted = buildEnvVars(state, env);
  expect(restricted.GH_TOKEN).toBe(ENTERPRISE_GH_TOKEN_PLACEHOLDER);
  expect(JSON.stringify(restricted)).not.toContain('github-private-canary');
  const human = buildEnvVars({ ...state, _operatorContainerProfile: undefined }, env);
  expect(human.GH_TOKEN).toBe(enterprise ? ENTERPRISE_GH_TOKEN_PLACEHOLDER : 'github-private-canary');
});
