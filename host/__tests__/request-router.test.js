// Behavioral tests of the extracted HTTP request router (the server.ts
// decomposition seam). createRequestHandler is importable without booting a
// listening server — exactly what the extraction exists for — so these drive
// it through a real http.Server on an ephemeral port and assert observable
// responses. Route-specific behavior that needs the real daemon/PTY stays in
// its own suites; this file pins the router's seam contract: auth-gate
// invocation, live readiness reads, and the 404 fall-through.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequestHandler } from '../dist/request-router.js';
import { VSCODE_WARMING_GIVE_UP_MS } from '../dist/vscode-proxy.js';

const UPSTREAM_BODY = '<!doctype html><title>editor</title>';

/** The rendered wait, read as the number it is rather than the sentence around it. */
function elapsedSeconds(html) {
  const match = /(\d+)s<\/p>/.exec(html);
  return match ? Number(match[1]) : undefined;
}

function hasMetaRefresh(html) {
  return /http-equiv="refresh"/.test(html);
}

function makeDeps(overrides = {}) {
  const readiness = { prewarmReady: false, initFlagObserved: false, terminalServiceReady: false, editorReady: false, editorReadyTimedOut: false };
  return {
    readinessState: readiness,
    deps: {
      sessionManager: { size: 3, list: () => [], getOrCreate: () => null, delete: () => false },
      wsEventLog: [],
      activityTracker: {
        recordHeartbeat: () => {},
        recordInput: () => {},
        getActivityInfo: () => ({ ok: true }),
      },
      log: () => {},
      serverStartTime: Date.now(),
      readiness: () => ({ ...readiness }),
      silverbullet: { host: '127.0.0.1', port: 1 },
      openvscode: { host: '127.0.0.1', port: 1 },
      ...overrides,
    },
  };
}

function getJson(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: body ? JSON.parse(body) : null }));
    });
    req.on('error', reject);
    req.end();
  });
}

function getText(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function postJson(port, path, value, headers = {}) {
  const body = typeof value === 'string' ? value : JSON.stringify(value);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        ...headers,
      },
    }, (res) => {
      let responseBody = '';
      res.on('data', (chunk) => { responseBody += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode,
        body: responseBody ? JSON.parse(responseBody) : null,
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('request router seam (server.ts decomposition)', () => {
  let server;
  let port;
  let readinessState;
  let workspace;
  const savedToken = process.env.CONTAINER_AUTH_TOKEN;
  const savedWorkspace = process.env.USER_WORKSPACE;

  before(async () => {
    workspace = mkdtempSync(join(tmpdir(), 'router-workspace-'));
    process.env.USER_WORKSPACE = workspace;
    process.env.CONTAINER_AUTH_TOKEN = 'seam-test-token';
    const made = makeDeps();
    readinessState = made.readinessState;
    server = http.createServer(createRequestHandler(made.deps));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    port = server.address().port;
  });

  after(async () => {
    if (savedToken === undefined) delete process.env.CONTAINER_AUTH_TOKEN;
    else process.env.CONTAINER_AUTH_TOKEN = savedToken;
    if (savedWorkspace === undefined) delete process.env.USER_WORKSPACE;
    else process.env.USER_WORKSPACE = savedWorkspace;
    server.close();
    await once(server, 'close');
    rmSync(workspace, { recursive: true, force: true });
  });

  it('admits one background graph job and recovers from rejected setup without another readiness event', { timeout: 5000 }, async () => {
    const jobs = [];
    const retried = Promise.withResolvers();
    const { deps, readinessState: live } = makeDeps({ workspaceReady: () => {
      const attempt = Promise.withResolvers();
      jobs.push(attempt);
      if (jobs.length === 2) retried.resolve();
      return attempt.promise;
    } });
    const router = http.createServer(createRequestHandler(deps));
    router.listen(0, '127.0.0.1');
    await once(router, 'listening');
    try {
      const address = `http://127.0.0.1:${router.address().port}/internal/workspace-ready`;
      const auth = { Authorization: 'Bearer seam-test-token' };
      const notify = () => fetch(address, { method: 'POST', headers: auth });
      assert.equal((await fetch(address, { method: 'POST' })).status, 401);
      assert.equal((await notify()).status, 409);
      assert.equal(jobs.length, 0);
      live.initFlagObserved = live.terminalServiceReady = true;
      assert.equal((await notify()).status, 204, 'does not await the held job');
      assert.equal((await notify()).status, 204);
      assert.equal(jobs.length, 1, 'coalesces while running');
      jobs[0].reject(new Error('ready marker unavailable on first attempt'));
      await retried.promise;
      assert.equal(jobs.length, 2, 'retries the accepted job without another readiness event');
      jobs[1].resolve(true);
      assert.equal((await notify()).status, 204);
      assert.equal(jobs.length, 2, 'does not duplicate a completed job');
    } finally { router.close(); }
  });

  for (const expiresOn of ['first attempt', 'retry']) {
    it(`does not restart an expired clone-restore wait after redelivery (${expiresOn})`, { timeout: 5000 }, async () => {
      let launches = 0;
      const expired = Promise.withResolvers();
      const { deps, readinessState: live } = makeDeps({ workspaceReady: async () => {
        launches++;
        if (launches === 1 && expiresOn === 'retry') return false;
        expired.resolve();
        return 'restore-timeout';
      } });
      live.initFlagObserved = live.terminalServiceReady = true;
      const router = http.createServer(createRequestHandler(deps));
      router.listen(0, '127.0.0.1');
      await once(router, 'listening');
      try {
        const address = `http://127.0.0.1:${router.address().port}/internal/workspace-ready`;
        const notify = () => fetch(address, { method: 'POST', headers: { Authorization: 'Bearer seam-test-token' } });
        assert.equal((await notify()).status, 204);
        await expired.promise;
        assert.equal((await notify()).status, 204);
        assert.equal(launches, expiresOn === 'retry' ? 2 : 1, 'a new readiness notice must not start another wait');
      } finally { router.close(); }
    });
  }

  it('routes protected paths through the REQ-SEC-022 auth gate (401 without the bearer token)', async () => {
    const { status, body } = await getJson(port, '/sessions');
    assert.equal(status, 401);
    assert.equal(body.error, 'Unauthorized');
  });

  it('REQ-OPS-048 AC2 / REQ-SEC-022: authenticated health retains inventory and live readiness', async () => {
    const headers = { authorization: 'Bearer seam-test-token' };
    assert.deepEqual(await getJson(port, '/health'), { status: 200, body: { status: 'healthy' } });
    const first = await getJson(port, '/health', headers);
    assert.equal(first.status, 200);
    assert.equal(first.body.status, 'healthy');
    assert.equal(first.body.sessions, 3);
    assert.ok(Array.isArray(first.body.workspaceRepos));
    assert.equal(typeof first.body.syncStatus, 'string');
    assert.ok(Object.hasOwn(first.body, 'cpu'));
    assert.equal(first.body.terminalServiceReady, false);
    assert.equal(first.body.editorReady, false);
    assert.equal(first.body.editorReadyTimedOut, false);

    // Flip the flags the composition root owns; the router must observe the
    // new values without being re-created (the readiness() closure contract).
    readinessState.initFlagObserved = true;
    readinessState.editorReadyTimedOut = true;

    const timedOut = await getJson(port, '/health', headers);
    assert.equal(timedOut.body.editorReady, false);
    assert.equal(timedOut.body.editorReadyTimedOut, true);

    readinessState.prewarmReady = true;
    readinessState.terminalServiceReady = true;
    readinessState.editorReady = true;
    readinessState.editorReadyTimedOut = false;

    const recovered = await getJson(port, '/health', headers);
    assert.equal(recovered.body.prewarmReady, true);
    assert.equal(recovered.body.initFlagObserved, true);
    assert.equal(recovered.body.terminalServiceReady, true);
    assert.equal(recovered.body.editorReady, true);
    assert.equal(recovered.body.editorReadyTimedOut, false);
  });

  it('REQ-SESSION-017: startup health reports readiness without scanning repository inventory', async () => {
    const path = '/health?inventory=defer';
    const { status, body } = await getJson(port, path, { authorization: 'Bearer seam-test-token' });
    assert.equal(status, 200);
    assert.equal(body.prewarmReady, readinessState.prewarmReady);
    assert.equal(body.terminalServiceReady, readinessState.terminalServiceReady);
    assert.equal(typeof body.syncStatus, 'string');
    assert.equal(Object.hasOwn(body, 'workspaceRepos'), false);
    assert.deepEqual(await getJson(port, path), { status: 200, body: { status: 'healthy' } });
  });

  it('REQ-SESSION-020: returns one authenticated consolidated runtime observation', async () => {
    const unauthenticated = await getJson(port, '/internal/runtime-observation');
    assert.equal(unauthenticated.status, 401);

    const observed = await getJson(port, '/internal/runtime-observation', {
      authorization: 'Bearer seam-test-token',
    });
    assert.equal(observed.status, 200);
    assert.deepEqual(Object.keys(observed.body).sort(), [
      'cpu',
      'disk',
      'editorReady',
      'editorReadyError',
      'lastInputAt',
      'memory',
      'observedAt',
      'syncStatus',
      'terminalReady',
      'workspaceRepos',
    ]);
    assert.equal(observed.body.editorReady, readinessState.editorReady);
    assert.equal(observed.body.editorReadyError, readinessState.editorReadyTimedOut);
    assert.equal(observed.body.terminalReady, readinessState.terminalServiceReady);
    assert.equal(typeof observed.body.observedAt, 'string');
  });

  for (const [mode, agent] of [['classic', 'pi'], ['herdr', 'pi'], ['classic', 'claude'], ['herdr', 'claude']]) {
    it(`REQ-SESSION-243: reports only bytes of the bound ${mode} ${agent} transcript`, async t => {
      const home = mkdtempSync(join(realpathSync(tmpdir()), 'session-card-'));
      const cwd = join(home, 'workspace');
      const sessionId = 'testsession01';
      const binding = join(home, '.codeflare', mode, 'sessions', `cf-${sessionId}`);
      const directory = agent === 'pi'
        ? join(home, '.pi/agent/sessions', `--${cwd.slice(1).replaceAll('/', '-')}--`)
        : join(home, '.claude/projects', cwd.replaceAll('/', '-'));
      const id = 'a1000000-0000-4000-8000-000000000001';
      const file = join(directory, agent === 'pi' ? `stamp_${id}.jsonl` : `${id}.jsonl`);
      mkdirSync(binding, { recursive: true });
      mkdirSync(directory, { recursive: true });
      const saved = mode === 'herdr' ? 'session.json' : 'agent-session-id';
      const agent_session = { agent, source: `herdr:${agent}`, kind: agent === 'pi' ? 'path' : 'id', value: agent === 'pi' ? file : id };
      writeFileSync(join(binding, saved), mode === 'classic' ? `${id}\n` : JSON.stringify({
        version: 3, workspaces: [{ tabs: [{ panes: { 1: { agent_session } } }] }],
      }));
      writeFileSync(file, 'private Ω');
      writeFileSync(join(directory, 'other.jsonl'), 'unrelated');
      const { deps } = makeDeps({ transcript: { home, cwd, mode, sessionId, agent } });
      const router = http.createServer(createRequestHandler(deps));
      router.listen(0, '127.0.0.1');
      await once(router, 'listening');
      t.after(() => { router.close(); rmSync(home, { recursive: true, force: true }); });
      const read = async () => (await getJson(router.address().port, '/internal/runtime-observation?inventory=defer',
        { authorization: 'Bearer seam-test-token' })).body;
      const observed = await read();
      assert.equal(observed.transcriptBytes, Buffer.byteLength('private Ω'));
      assert.ok(!JSON.stringify(observed).includes(id) && !JSON.stringify(observed).includes('private'));
      writeFileSync(file, '');
      assert.equal((await read()).transcriptBytes, 0);
      rmSync(file);
      symlinkSync(join(directory, 'other.jsonl'), file);
      assert.equal((await read()).transcriptBytes, undefined);
      rmSync(file);
      writeFileSync(file, 'restored');
      writeFileSync(join(binding, saved), '../other');
      assert.equal((await read()).transcriptBytes, undefined);
      if (mode === 'herdr' && agent === 'pi') {
        // A managed writer parks its pane while retaining the explicit binding.
        writeFileSync(join(binding, 'agent-session-id'), `${id}\n`);
        assert.equal((await read()).transcriptBytes, Buffer.byteLength('restored'));
        writeFileSync(file, '');
        assert.equal((await read()).transcriptBytes, 0);
        rmSync(file);
        symlinkSync(join(directory, 'other.jsonl'), file);
        assert.equal((await read()).transcriptBytes, undefined);
        writeFileSync(join(binding, 'agent-session-id'), '../other');
        assert.equal((await read()).transcriptBytes, undefined);
      }
    });
  }

  it('REQ-SESSION-020: deferred inventory negotiation keeps health and inventory separately authenticated', async () => {
    const route = '/internal/runtime-observation';
    const auth = { authorization: 'Bearer seam-test-token' };
    assert.equal((await getJson(port, `${route}?inventory=only`)).status, 401);
    const { status, body } = await getJson(port, `${route}?inventory=defer`, auth);
    assert.equal(status, 200);
    assert.equal(body.workspaceInventoryReady, true);
    assert.equal(body.workspaceRepos, undefined);
    assert.equal(typeof body.observedAt, 'string');
    const inventory = await getJson(port, `${route}?inventory=only`, auth);
    assert.equal(inventory.status, 200);
    assert.ok(Array.isArray(inventory.body.workspaceRepos));
    assert.equal(inventory.body.observedAt, undefined);
  });

  it('falls through to 404 for unknown paths (with a valid bearer token)', async () => {
    const { status, body } = await getJson(port, '/no-such-route', { authorization: 'Bearer seam-test-token' });
    assert.equal(status, 404);
    assert.equal(body.error, 'Not found');
  });
});

describe('REQ-TERM-023 AC4 / REQ-SEC-022 AC5: authenticated agent-event drain', () => {
  const auth = { authorization: 'Bearer agent-event-test-token' };
  const savedToken = process.env.CONTAINER_AUTH_TOKEN;
  const calls = [];
  let server;
  let port;

  before(async () => {
    process.env.CONTAINER_AUTH_TOKEN = 'agent-event-test-token';
    const sessionManager = {
      size: 1,
      list: () => [],
      getOrCreate: () => null,
      delete: () => false,
      drainAgentEvents(request) {
        calls.push(request);
        return {
          hostNow: 1_700_000_000_000,
          events: [{
            schemaVersion: 1,
            eventId: 'event-1',
            kind: 'input-required',
            createdAt: 1_699_999_999_000,
          }],
        };
      },
    };
    server = http.createServer(createRequestHandler(makeDeps({ sessionManager }).deps));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    port = server.address().port;
  });

  after(async () => {
    if (savedToken === undefined) delete process.env.CONTAINER_AUTH_TOKEN;
    else process.env.CONTAINER_AUTH_TOKEN = savedToken;
    server.close();
    await once(server, 'close');
  });

  it('returns 401 before parsing a headerless drain body', async () => {
    const before = calls.length;
    const response = await postJson(port, '/internal/agent-events/drain', '{not-json');
    assert.equal(response.status, 401);
    assert.equal(calls.length, before);
  });

  it('passes the exact bounded clear request and returns hostNow plus four-field events', async () => {
    const response = await postJson(port, '/internal/agent-events/drain', {
      ackEventIds: ['already-sent'],
      final: true,
    }, auth);
    assert.equal(response.status, 200);
    assert.deepEqual(calls.at(-1), { ackEventIds: ['already-sent'], final: true });
    assert.deepEqual(response.body, {
      hostNow: 1_700_000_000_000,
      events: [{
        schemaVersion: 1,
        eventId: 'event-1',
        kind: 'input-required',
        createdAt: 1_699_999_999_000,
      }],
    });
  });

  it('rejects malformed, duplicate, oversized, false-final, and extra-field requests', async () => {
    for (const body of [
      {},
      { ackEventIds: 'event-1' },
      { ackEventIds: ['event-1', 'event-1'] },
      { ackEventIds: ['x'.repeat(257)] },
      { ackEventIds: [], final: false },
      { ackEventIds: [], recipient: 'attacker@example.com' },
    ]) {
      const before = calls.length;
      const response = await postJson(port, '/internal/agent-events/drain', body, auth);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.equal(calls.length, before, JSON.stringify(body));
    }
  });
});

describe('REQ-IDE-001 AC3: code-server HTTP caller routing and proxy identity', () => {
  const auth = { authorization: 'Bearer seam-test-token' };
  const savedToken = process.env.CONTAINER_AUTH_TOKEN;
  const savedMode = process.env.SESSION_MODE;
  const savedSessionId = process.env.SESSION_ID;
  const servers = [];
  const SID = 'expected-session';
  let proxyPort;
  let upstreamRequests;

  const listen = async (handler) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  };

  before(async () => {
    process.env.CONTAINER_AUTH_TOKEN = 'seam-test-token';
    process.env.SESSION_MODE = 'advanced';
    process.env.SESSION_ID = SID;
    upstreamRequests = [];
    const upstreamPort = await listen((req, res) => {
      upstreamRequests.push({ url: req.url, headers: { ...req.headers } });
      res.writeHead(302, {
        Location: '/login?next=%2Fstable%2Fout%2Fmain.js',
        'Set-Cookie': [
          'code-server-session=abc; Path=/; HttpOnly',
          'code-server-scope=xyz; Path=/stable/out; HttpOnly',
        ],
        'Service-Worker-Allowed': '/',
      });
      res.end();
    });
    proxyPort = await listen(createRequestHandler(
      makeDeps({ openvscode: { host: '127.0.0.1', port: upstreamPort } }).deps,
    ));
  });

  after(async () => {
    if (savedToken === undefined) delete process.env.CONTAINER_AUTH_TOKEN;
    else process.env.CONTAINER_AUTH_TOKEN = savedToken;
    if (savedMode === undefined) delete process.env.SESSION_MODE;
    else process.env.SESSION_MODE = savedMode;
    if (savedSessionId === undefined) delete process.env.SESSION_ID;
    else process.env.SESSION_ID = savedSessionId;
    for (const server of servers) {
      server.close();
      await once(server, 'close');
    }
  });

  it('strips only the expected session prefix, preserves query bytes, and sends canonical headers', async () => {
    const query = '?resource=a%2Fb&resource=two+words&empty=&bare';
    const response = await getText(proxyPort, `/api/vscode/${SID}/stable/out/main.js${query}`, {
      ...auth,
      origin: 'https://codeflare.ch',
      forwarded: 'for=203.0.113.9;host=evil.example;proto=http',
      'x-forwarded-host': 'codeflare.ch',
      'x-forwarded-proto': 'https',
    });

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, `/api/vscode/${SID}/login?next=%2Fstable%2Fout%2Fmain.js`);
    assert.deepEqual(response.headers['set-cookie'], [
      `code-server-session=abc; Path=/api/vscode/${SID}/; HttpOnly`,
      `code-server-scope=xyz; Path=/api/vscode/${SID}/stable/out; HttpOnly`,
    ]);
    assert.equal(response.headers['service-worker-allowed'], `/api/vscode/${SID}/`);
    assert.equal(upstreamRequests.length, 1);
    assert.equal(upstreamRequests[0].url, `/stable/out/main.js${query}`);
    assert.deepEqual(
      { ...upstreamRequests[0].headers, connection: undefined },
      {
        origin: 'https://codeflare.ch',
        'x-forwarded-host': 'codeflare.ch',
        'x-forwarded-proto': 'https',
        host: 'codeflare.ch',
        connection: undefined,
      },
    );
  });

  it('REQ-IDE-015 AC1+AC2: keeps the browser URL clean while selecting the fixed loopback workspace', async () => {
    const beforeCount = upstreamRequests.length;
    const response = await getText(proxyPort, `/api/vscode/${SID}/`, {
      ...auth,
      origin: 'https://codeflare.ch',
      'x-forwarded-host': 'codeflare.ch',
      'x-forwarded-proto': 'https',
    });

    assert.equal(response.status, 302);
    assert.equal(upstreamRequests.length, beforeCount + 1);
    assert.equal(upstreamRequests.at(-1).url, '/?folder=%2Fhome%2Fuser%2Fworkspace');
    assert.equal(response.headers.location, `/api/vscode/${SID}/login?next=%2Fstable%2Fout%2Fmain.js`);
  });

  it('REQ-IDE-012: rejects public workspace selectors before contacting code-server', async () => {
    for (const query of ['?folder=/etc', '?workspace=/tmp/x.code-workspace', '?ew=true', '?%66older=/etc']) {
      const beforeCount = upstreamRequests.length;
      const response = await getText(proxyPort, `/api/vscode/${SID}/${query}`, {
        ...auth,
        origin: 'https://codeflare.ch',
        'x-forwarded-host': 'codeflare.ch',
        'x-forwarded-proto': 'https',
      });
      assert.equal(response.status, 400);
      assert.equal(upstreamRequests.length, beforeCount);
    }
  });

  it('REQ-IDE-001 AC7: rejects a mismatched session prefix without contacting code-server', async () => {
    const beforeCount = upstreamRequests.length;
    const response = await getText(proxyPort, '/api/vscode/other-session/stable/out/main.js', {
      ...auth,
      origin: 'https://codeflare.ch',
      'x-forwarded-host': 'codeflare.ch',
      'x-forwarded-proto': 'https',
    });

    assert.equal(response.status, 400);
    assert.equal(upstreamRequests.length, beforeCount);
  });
});

describe('REQ-IDE-035 AC1+AC2+AC3+AC4: root workbench configuration projection', () => {
  const auth = { authorization: 'Bearer seam-test-token' };
  const savedToken = process.env.CONTAINER_AUTH_TOKEN;
  const savedMode = process.env.SESSION_MODE;
  const savedSessionId = process.env.SESSION_ID;
  const servers = [];
  const SID = 'workspace-session';
  const upstreamRequests = [];
  const logEvents = [];
  let proxyPort;

  const listen = async (handler) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  };

  before(async () => {
    process.env.CONTAINER_AUTH_TOKEN = 'seam-test-token';
    process.env.SESSION_MODE = 'advanced';
    process.env.SESSION_ID = SID;
    const upstreamPort = await listen((req, res) => {
      upstreamRequests.push({ url: req.url, acceptEncoding: req.headers['accept-encoding'] });
      const body = req.headers['x-test-malformed']
        ? '<!doctype html><title>missing configuration</title>'
        : '<!doctype html><meta id="vscode-workbench-web-configuration" data-settings="{&quot;remoteAuthority&quot;:&quot;remote&quot;,&quot;productConfiguration&quot;:{&quot;nameShort&quot;:&quot;Code&quot;},&quot;opaqueServerSetting&quot;:{&quot;nested&quot;:[&quot;preserve&quot;,{&quot;value&quot;:7}]}}"><title>Code</title>';
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        ETag: 'stale-upstream-etag',
        ...(req.headers['x-test-compressed'] ? { 'Content-Encoding': 'gzip' } : {}),
      });
      res.end(body);
    });
    proxyPort = await listen(createRequestHandler(makeDeps({
      openvscode: { host: '127.0.0.1', port: upstreamPort },
      log: (level, message) => logEvents.push({ level, message }),
    }).deps));
  });

  after(async () => {
    if (savedToken === undefined) delete process.env.CONTAINER_AUTH_TOKEN;
    else process.env.CONTAINER_AUTH_TOKEN = savedToken;
    if (savedMode === undefined) delete process.env.SESSION_MODE;
    else process.env.SESSION_MODE = savedMode;
    if (savedSessionId === undefined) delete process.env.SESSION_ID;
    else process.env.SESSION_ID = savedSessionId;
    for (const server of servers) {
      server.close();
      await once(server, 'close');
    }
  });

  it('injects the private selector and projects its fixed folder into the clean browser workbench', async () => {
    const response = await getText(proxyPort, `/api/vscode/${SID}/`, {
      ...auth,
      'accept-encoding': 'gzip, br',
      'x-forwarded-host': 'codeflare.ch',
      'x-forwarded-proto': 'https',
    });

    assert.equal(response.status, 200);
    assert.deepEqual(upstreamRequests.at(-1), {
      url: '/?folder=%2Fhome%2Fuser%2Fworkspace',
      acceptEncoding: undefined,
    });
    const encoded = response.body.match(/id="vscode-workbench-web-configuration" data-settings="([^"]+)"/)?.[1];
    const config = JSON.parse(encoded.replaceAll('&quot;', '"'));
    assert.equal(config.remoteAuthority, 'remote');
    assert.deepEqual(config.folderUri, {
      scheme: 'vscode-remote',
      authority: 'codeflare.ch',
      path: '/home/user/workspace',
    });
    assert.deepEqual(config.productConfiguration, { nameShort: 'Code' });
    assert.deepEqual(config.opaqueServerSetting, { nested: ['preserve', { value: 7 }] });
    assert.equal(Number(response.headers['content-length']), Buffer.byteLength(response.body));
    assert.equal(response.headers.etag, undefined);
    assert.equal(response.headers['content-encoding'], undefined);
    assert.equal(response.headers['transfer-encoding'], undefined);
  });

  it('fails closed on an unexpectedly compressed root document', async () => {
    const response = await getText(proxyPort, `/api/vscode/${SID}/`, {
      ...auth,
      'x-test-compressed': '1',
      'x-forwarded-host': 'codeflare.ch',
      'x-forwarded-proto': 'https',
    });

    assert.equal(response.status, 502);
    assert.equal(JSON.parse(response.body).code, 'VSCODE_WORKBENCH_CONFIGURATION_INVALID');
  });

  it('fails closed instead of serving an empty workbench when the pinned HTML shape drifts', async () => {
    const response = await getText(proxyPort, `/api/vscode/${SID}/`, {
      ...auth,
      'x-test-malformed': '1',
      'x-forwarded-host': 'codeflare.ch',
      'x-forwarded-proto': 'https',
    });

    assert.equal(response.status, 502);
    assert.deepEqual(JSON.parse(response.body), {
      error: 'Browser IDE workbench configuration unavailable',
      code: 'VSCODE_WORKBENCH_CONFIGURATION_INVALID',
    });
    assert.equal(logEvents.at(-1)?.level, 'warn');
    assert.equal(logEvents.at(-1)?.message, 'Vscode workbench configuration projection failed');
    assert.doesNotMatch(JSON.stringify(logEvents), /missing configuration|data-settings/);
  });
});

// The host-side half of REQ-IDE-003 AC3. `vscodeWarmingResponse` is unit-tested
// against a given elapsed number in openvscode-proxy.test.js; what only the
// router can prove is where that number comes from. A meta refresh cannot count
// its own attempts -- each reload is a fresh document -- so the bound only
// exists if the router keeps ONE clock across an episode and drops it once the
// editor answers. Date.now is faked so crossing a 120s bound costs no wall time.
describe('REQ-IDE-003 AC3: the browser-IDE warming clock spans reloads and resets on success', () => {
  const auth = { authorization: 'Bearer seam-test-token' };
  const savedToken = process.env.CONTAINER_AUTH_TOKEN;
  const savedMode = process.env.SESSION_MODE;
  const savedSessionId = process.env.SESSION_ID;
  const realNow = Date.now;
  const servers = [];
  const workbenchBody = [
    '<!doctype html>',
    '<meta id="vscode-workbench-web-configuration"',
    ' data-settings="{&quot;remoteAuthority&quot;:&quot;codeflare.ch&quot;}">',
    '<title>Code</title>',
  ].join('');
  let now = 1_700_000_000_000;
  let refusingPort;
  let servingPort;

  const listen = async (handler) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  };

  before(async () => {
    process.env.CONTAINER_AUTH_TOKEN = 'seam-test-token';
    process.env.SESSION_MODE = 'advanced';
    process.env.SESSION_ID = 'warming-session';
    Date.now = () => now;

    const upstreamPort = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(workbenchBody);
    });
    // makeDeps points OpenVSCode at port 1, which nothing ever binds, so every
    // proxied connect is refused -- the warming path, without stubbing it.
    refusingPort = await listen(createRequestHandler(makeDeps().deps));
    servingPort = await listen(createRequestHandler(
      makeDeps({ openvscode: { host: '127.0.0.1', port: upstreamPort } }).deps,
    ));
  });

  after(async () => {
    Date.now = realNow;
    if (savedToken === undefined) delete process.env.CONTAINER_AUTH_TOKEN;
    else process.env.CONTAINER_AUTH_TOKEN = savedToken;
    if (savedMode === undefined) delete process.env.SESSION_MODE;
    else process.env.SESSION_MODE = savedMode;
    if (savedSessionId === undefined) delete process.env.SESSION_ID;
    else process.env.SESSION_ID = savedSessionId;
    for (const server of servers) {
      server.close();
      await once(server, 'close');
    }
  });

  it('carries one elapsed clock across warming reloads and stops refreshing past the bound', async () => {
    const first = await getText(refusingPort, '/api/vscode/warming-session/', auth);
    assert.equal(first.status, 503);
    assert.equal(elapsedSeconds(first.body), 0);
    assert.ok(hasMetaRefresh(first.body), 'a warming page must reload itself');

    // A second reload of the same episode reports the accumulated wait, not a
    // fresh zero: the clock outlives the request that started it.
    now += 5_000;
    const later = await getText(refusingPort, '/api/vscode/warming-session/', auth);
    assert.equal(later.status, 503);
    assert.equal(elapsedSeconds(later.body), 5);

    now += VSCODE_WARMING_GIVE_UP_MS;
    const gaveUp = await getText(refusingPort, '/api/vscode/warming-session/', auth);
    assert.equal(gaveUp.status, 504);
    assert.ok(!hasMetaRefresh(gaveUp.body), 'past the bound the page must stop reloading');
  });

  it('starts a fresh clock after the editor answers, so a later cold start is not born expired', async () => {
    // Reaching the editor ends the episode whatever state the clock was in.
    const reached = await getText(servingPort, '/api/vscode/warming-session/', auth);
    assert.equal(reached.status, 200);
    assert.match(reached.body, /<title>Code<\/title>/);

    // Long enough after that success to have blown any inherited budget: the
    // next cold start must still get the full warming window, not an instant 504.
    now += 10 * VSCODE_WARMING_GIVE_UP_MS;
    const restarted = await getText(refusingPort, '/api/vscode/warming-session/', auth);
    assert.equal(restarted.status, 503);
    assert.equal(elapsedSeconds(restarted.body), 0);
    assert.ok(hasMetaRefresh(restarted.body), 'a restarted episode must reload itself again');
  });
});

describe('Herdr fixed agent-event ingress', () => {
  const savedToken = process.env.CONTAINER_AUTH_TOKEN;
  const calls = [];
  const activityCalls = [];
  let server;
  let port;

  before(async () => {
    process.env.CONTAINER_AUTH_TOKEN = 'herdr-event-token';
    const made = makeDeps({
      enqueueAgentEvent(kind) {
        calls.push(kind);
        return true;
      },
      activityTracker: {
        recordHeartbeat: () => activityCalls.push('heartbeat'),
        recordInput: () => activityCalls.push('input'),
        getActivityInfo: () => ({ ok: true }),
      },
    });
    server = http.createServer(createRequestHandler(made.deps));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    port = server.address().port;
  });

  after(async () => {
    if (savedToken === undefined) delete process.env.CONTAINER_AUTH_TOKEN;
    else process.env.CONTAINER_AUTH_TOKEN = savedToken;
    server.close();
    await once(server, 'close');
  });

  it('accepts one fixed primary-runtime kind without recording arbitrary prose', async () => {
    const response = await postJson(port, '/internal/agent-events/enqueue', {
      kind: 'input-required', terminalId: '1',
    }, { authorization: 'Bearer herdr-event-token' });
    assert.equal(response.status, 202);
    assert.deepEqual(calls, ['input-required']);
    assert.deepEqual(activityCalls, []);
  });

  it('rejects missing auth, unknown kinds, non-primary identity, extra and duplicate keys', async () => {
    assert.equal((await postJson(port, '/internal/agent-events/enqueue', {
      kind: 'task-completed', terminalId: '1',
    })).status, 401);
    for (const body of [
      { kind: 'custom-prose', terminalId: '1' },
      { kind: 'task-completed', terminalId: '1' },
      { kind: 'task-completed', terminalId: '2' },
      { kind: 'task-completed', terminalId: '1', body: 'untrusted' },
      '{"kind":"task-completed","kind":"task-failed","terminalId":"1"}',
    ]) {
      const response = await postJson(port, '/internal/agent-events/enqueue', body, {
        authorization: 'Bearer herdr-event-token',
      });
      assert.equal(response.status, 400);
    }
    assert.deepEqual(calls, ['input-required']);
  });

  it('rejects oversized bodies before enqueue', async () => {
    const response = await postJson(port, '/internal/agent-events/enqueue', {
      kind: 'task-failed', terminalId: '1', padding: 'x'.repeat(300),
    }, { authorization: 'Bearer herdr-event-token' });
    assert.equal(response.status, 413);
    assert.deepEqual(calls, ['input-required']);
  });
});
