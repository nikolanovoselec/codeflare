// CI only: use the locked stock services and managed CLI in the isolated Node image.
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http, { createServer } from 'node:http';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import { createActivityTracker } from '../../host/dist/activity-tracker.js';
import { createPiWebProxy } from '../../host/dist/pi-web-proxy.js';
import { createPiWebRuntime } from '../../host/dist/pi-web-runtime.js';
import { listenForPiWebAttention } from '../../host/dist/pi-web-attention-ingress.js';
import { createPiWebTranscriptHandover, prepareNativeHandover } from '../../host/dist/pi-web-transcript-handover.js';
import { PI_WEB_PORT } from '../../host/dist/pi-web-services.js';

const [, , mode, phase, ...extraArgs] = process.argv;
assert.ok(extraArgs.length === 0 && (mode === undefined || mode === 'handoff' || mode === 'handoff-retry')
  && (phase === undefined || (mode === 'handoff' && ['primary', 'secondary', 'startup'].includes(phase))),
  'Usage: node smoke-pi-web-host-handoff.mjs [handoff [primary|secondary|startup] | handoff-retry]');
const retryOnly = mode === 'handoff-retry';

const WebSocket = createRequire(new URL('../../host/dist/pi-web-proxy.js', import.meta.url))('ws');
const stock = `http://127.0.0.1:${PI_WEB_PORT}`;
const nativeFetch = globalThis.fetch;
const nativeHttpRequest = http.request;
const generation = 7;
const sessionId = 'handoffsmoke';
const prefix = `/api/pi-web/${sessionId}`;
const appPrefix = `${prefix}/g/${generation}`;
const provider = 'handoff-fixture';
const model = 'handoff-text';
const seed = 'Keep this exact saved question.';
const reply = 'Keep this exact saved reply.';
// A synthetic 2x2 JPEG with legal comment segments, so its encoded prompt
// crosses the old 1 MiB envelope without using a personal upload.
function inlineImageFixture() {
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAACAAIDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAHCf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ADoDFU3/2Q==', 'base64');
  const comment = Buffer.alloc(60_004, 0x41);
  comment.writeUInt16BE(0xfffe, 0);
  comment.writeUInt16BE(comment.length - 2, 2);
  const data = Buffer.concat([jpeg.subarray(0, 2), ...Array(20).fill(comment), jpeg.subarray(2)]).toString('base64');
  return { kind: 'image', mimeType: 'image/jpeg', data };
}
const held = 'Do not wait for a normal reply to this input.';
const nativePrompt = 'Park this Terminal turn until it is interrupted.';
const liveTriage = '## PR boundary — joint triage\n\n| Finding | Decision |\n|---|---|\n| Fixture | Defer |';
const handled = 'Hold and consume this native input.';
const text = (content) => typeof content === 'string' ? content : content?.map(({ text }) => text).join('');
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const identity = ({ id, cwd, path }) => ({ id, cwd, path });
const messages = (transcript) => transcript.trimEnd().split('\n').map(line => JSON.parse(line))
  .filter(({ type }) => type === 'message').map(({ message }) => message);

async function until(label, probe, timeout = 12_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await probe();
    if (value) return value;
    await delay(50);
  }
  throw new Error(`Timed out: ${label}`);
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  if (!server.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function request(origin, path, expected = 200, body, headers = {}, timeoutMs = 8000) {
  const response = await nativeFetch(origin + path, {
    signal: AbortSignal.timeout(timeoutMs), redirect: 'error', headers: { ...headers,
      ...(body !== undefined && { 'Content-Type': 'application/json', Origin: origin }) },
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
  });
  const result = await response.text();
  assert.equal(response.status, expected, `${path}: ${result.slice(0, 400)}`);
  if (headers['x-forwarded-host'] && path.includes('/transcript-snapshot?')) {
    assert.equal(response.headers.has('x-codeflare-stock-transcript-received'), false, 'the browser must not receive internal timing stamps');
  }
  return expected === 204 ? undefined : JSON.parse(result);
}

async function verifyInitialCodePrompt(restored) {
  const home = mkdtempSync('/tmp/pi-code-startup-');
  const cwd = join(home, 'workspace');
  const agentDir = join(home, '.pi/agent');
  const sessionDir = join(agentDir, 'sessions', `--${cwd.slice(1).replaceAll('/', '-')}--`);
  const runtimeRoot = join(home, 'run');
  const runtimeDir = join(runtimeRoot, 'pi-web');
  const environment = { HOME: home, PI_CODING_AGENT_DIR: agentDir, CODEFLARE_RUNTIME_ROOT: runtimeRoot,
    CODEFLARE_PI_GENERATION: String(generation), CODEFLARE_PI_SURFACE: 'terminal', SESSION_ID: sessionId };
  const runtime = createPiWebRuntime({ sessionId, generation, initialSurface: 'terminal', terminalMode: 'classic',
    cwd, home, runtimeDir, profileRestored: () => true, cloneRestored: () => false });
  const draft = 'unsubmitted-code-readiness-draft';
  const draftReceipt = join(home, 'draft');
  const restoredText = 'restored transcript must be visible at Open';
  let cli;
  try {
    mkdirSync(cwd);
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: provider, defaultModel: model }));
    writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'offline-fixture', models: [{ id: model }],
    } } }));
    const questionFixture = join(home, 'readiness-fixture.ts');
    writeFileSync(questionFixture, `
import { writeFileSync } from 'node:fs';
export default pi => {
  pi.on('resources_discover', async (_, ctx) => {
    if (!ctx.ui.getEditorComponent()) throw Error('expected the handoff editor to be installed first');
    if (!await ctx.ui.confirm('Code startup question', 'Confirm before the prompt is ready.')) throw Error('not confirmed');
  });
  pi.on('session_start', (_, ctx) => {
    ctx.ui.onTerminalInput(() => {
      setImmediate(() => {
        if (ctx.ui.getEditorText() === ${JSON.stringify(draft)}) writeFileSync(${JSON.stringify(draftReceipt)}, 'received');
      });
    });
  });
};
`);
    const stamp = new Date().toISOString();
    let transcript;
    if (restored) {
      const id = randomUUID();
      mkdirSync(sessionDir, { recursive: true });
      transcript = join(sessionDir, `restored_${id}.jsonl`);
      writeFileSync(transcript, [
        { type: 'session', id, cwd, version: 3, timestamp: stamp },
        { type: 'message', id: 'a11', parentId: null, timestamp: stamp, message: { role: 'user', content: restoredText, timestamp: Date.now() } },
      ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    }
    await runtime.initialize();
    const startupStartedAt = Date.now();
    const startup = () => runtime.initialTerminalStartup(startupStartedAt, 120_000);
    cli = spawn('/usr/bin/script', ['-q', '-e', '-c',
      'export CODEFLARE_PI_TERMINAL_PID=$$; set --; if [ -n "$CODEFLARE_PI_TERMINAL_SESSION_PATH" ]; then set -- --session "$CODEFLARE_PI_TERMINAL_SESSION_PATH"; fi; exec node --import /opt/codeflare/pi-web/native-preflight.mjs /usr/local/bin/pi --extension /opt/codeflare/pi-web/handoff-extension.ts --extension "$FIXTURE_EXTENSION" "$@"', '/dev/null'], {
      cwd, env: { ...process.env, ...environment, TERM: 'xterm-256color', SHELL: '/bin/sh', FIXTURE_EXTENSION: questionFixture,
        CODEFLARE_PI_TERMINAL_TICKET: 'initial', CODEFLARE_PI_TERMINAL_SESSION_PATH: transcript ?? '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const done = once(cli, 'close');
    void done.catch(() => {});
    let output = '';
    for (const stream of [cli.stdout, cli.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-32768); });
    cli.stdin.on('error', () => {});
    await until('native Code startup question is rendered', () => startup() === 'question' && output.includes('Code startup question'));
    assert.equal(startup(), 'question', 'the question does not release Open');
    cli.stdin.write('\r');
    await until('native Code prompt is ready', () => startup() === 'ready');
    if (!restored) {
      const transcripts = existsSync(sessionDir) ? readdirSync(sessionDir).filter(name => name.endsWith('.jsonl')) : [];
      assert.deepEqual(transcripts, [], 'fresh Host Ready must not create a placeholder transcript');
    }
    cli.stdin.write(draft);
    await until('ready Code prompt receives a draft without inference', () => existsSync(draftReceipt));
    if (restored) assert.ok(output.includes(restoredText));
    cli.stdin.write('\x15\x04');
    assert.deepEqual(await Promise.race([done, delay(5000, undefined, { ref: false })]), [0, null]);
    await runtime.close();
  } finally {
    if (cli?.exitCode === null && cli.signalCode === null) cli.kill();
    cli?.stdin.end();
    rmSync(home, { recursive: true, force: true });
  }
}

async function reopenTerminal(cwd, owner, released, readSwitch, exercise, expectedOutput = reply, withWrapper = false) {
  // Consume the exact issued ticket in a real PTY, without depending on the
  // full Classic launcher or Herdr pane setup in this minimal image.
  assert.ok(existsSync('/usr/bin/script'), 'isolated image must provide the script PTY driver');
  const terminalPath = join(process.env.CODEFLARE_RUNTIME_ROOT, 'pi-web/terminal.json');
  const launch = 'export CODEFLARE_PI_TERMINAL_PID=$$; exec node --import /opt/codeflare/pi-web/native-preflight.mjs /usr/local/bin/pi --extension /opt/codeflare/pi-web/handoff-extension.ts --session "$CODEFLARE_PI_TERMINAL_SESSION_PATH"';
  // The private mailbox verifies Pi's parent against the PTY session leader.
  const cli = spawn('/usr/bin/script', ['-q', '-e', '-c',
    withWrapper ? `sh -c '${launch}'; exit $?` : launch,
    '/dev/null'], { cwd, env: { ...process.env, TERM: 'xterm-256color', SHELL: '/bin/sh',
    CODEFLARE_PI_TERMINAL_TICKET: owner.terminalTicket, CODEFLARE_PI_TERMINAL_SESSION_PATH: owner.binding.path,
  }, stdio: ['pipe', 'pipe', 'pipe'] });
  const done = once(cli, 'close');
  void done.catch(() => {});
  let output = '';
  for (const stream of [cli.stdout, cli.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-16_384); });
  cli.stdin.on('error', () => {}); // An early CLI exit is reported with its TTY output.
  try {
    await until('native TUI opens the exact saved branch', async () => {
      if (cli.exitCode !== null) throw new Error('native Pi exited before opening');
      return ['active', 'complete'].includes((await readSwitch()).phase) && existsSync(terminalPath) && (!expectedOutput || output.includes(expectedOutput));
    });
    const terminal = json(terminalPath);
    assert.deepEqual(identity(terminal), owner.binding);
    assert.equal(terminal.ticket, owner.terminalTicket);
    if (released.messageId) {
      const rows = new Map(readFileSync(terminal.path, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line))
        .filter(row => row.type !== 'session').map(row => [row.id, row]));
      let leaf = terminal.leaf;
      for (let count = 0; leaf && leaf !== released.messageId && count < rows.size; count++) leaf = rows.get(leaf)?.parentId;
      assert.equal(leaf, released.messageId, 'the received message belongs to the active native branch');
    } else assert.equal(terminal.leaf, released.leaf);
    const result = await exercise(cli.stdin, terminal, () => output);
    assert.deepEqual(await Promise.race([done, delay(5000, undefined, { ref: false })]), [0, null], 'native TUI must quit normally');
    return result;
  } catch (error) {
    cli.kill(); // Failure cleanup only; the successful switch must quit Pi itself.
    throw new Error(`Native Terminal handoff failed: ${output.slice(-4000)}`, { cause: error });
  } finally { cli.stdin.end(); }
}

async function qualify(ambiguous, triageOnly = false) {
  const exerciseStartupWaits = !ambiguous && !retryOnly && !triageOnly;
  const home = mkdtempSync('/tmp/pi-web-host-handoff-');
  const cwd = join(home, 'workspace');
  const agentDir = join(home, '.pi/agent');
  const runtimeRoot = join(home, 'run');
  const runtimeDir = join(runtimeRoot, 'pi-web');
  const extensions = join(agentDir, 'extensions');
  const parked = join(home, 'parked');
  const resume = join(home, 'resume');
  const nativeParked = join(home, 'native-parked');
  const nativeResume = join(home, 'native-resume');
  const holdWriterStartup = join(home, 'hold-writer-startup');
  const heldWriterStartup = join(home, 'held-writer-startup');
  const startupQuestionSeen = join(home, 'startup-question');
  const startupAnswer = join(home, 'startup-answer');
  const startupQuestion = 'Continue the original startup?';
  const privatePrompt = 'Request a private input fixture.';
  const privateFollowUp = 'The value was not included in the conversation.';
  const collisionPrompt = 'Request a Private input collision fixture.';
  const collisionFollowUp = 'The destination already exists; it was not overwritten.';
  const collisionDestination = join(cwd, 'private-input-collision.txt');
  const privateOutcomeMarker = 'Private input outcome received.';
  const privateDestination = join(cwd, 'private-input-fixture.txt');
  const secret = 'synthetic-private-input-' + randomUUID();
  let secretReachedModel = false;
  const owner = () => json(join(runtimeDir, 'owner.json'));
  const chat = () => json(join(runtimeDir, 'chat.json'));
  const terminal = () => json(join(runtimeDir, 'terminal.json'));
  Object.assign(process.env, { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), PI_CODING_AGENT_DIR: agentDir, CODEFLARE_RUNTIME_ROOT: runtimeRoot,
    CODEFLARE_PI_GENERATION: String(generation), CODEFLARE_PI_SURFACE: 'chat', SESSION_ID: sessionId,
    SESSION_MODE: mode === 'handoff' ? 'advanced' : 'standard' });

  const calls = [];
  let seedHadImage = false;
  let nativeStream;
  const modelServer = createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      if (raw.includes(secret)) secretReachedModel = true;
      const input = JSON.parse(raw);
      const content = input.messages.findLast(({ role }) => role === 'user')?.content;
      const prompt = text(content);
      if (prompt === seed) seedHadImage = Array.isArray(content) && content.some(part =>
        part.type === 'image_url' && part.image_url?.url?.startsWith('data:image/jpeg;base64,'));
      const followUp = [privateFollowUp, collisionFollowUp].find(marker => text(content)?.includes(marker));
      calls.push(followUp ?? prompt);
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(input.model, model);
      const chunk = (delta, finish_reason) => `data: ${JSON.stringify({ id: 'handoff-completion',
        object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (prompt === seed) res.end(chunk({ role: 'assistant', content: reply }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
      else if (followUp) {
        res.end(chunk({ role: 'assistant', content: privateOutcomeMarker }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
      } else if (prompt === privatePrompt || prompt === collisionPrompt) {
        assert.ok(input.tools?.some(tool => tool.function?.name === 'request_private_input'));
        const call = { index: 0, id: prompt === privatePrompt ? 'private-input-fixture' : 'private-input-collision', type: 'function', function: {
          name: 'request_private_input', arguments: JSON.stringify({ destination: prompt === privatePrompt ? privateDestination : collisionDestination, purpose: 'Qualification fixture only' }),
        } };
        res.end(chunk({ role: 'assistant', tool_calls: [call] }, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
      }
      else if (prompt === held) res.write(chunk({ role: 'assistant' }, null)); // Only native Abort can end this turn.
      else if (prompt === nativePrompt) {
        nativeStream = 'parked';
        res.once('close', () => { nativeStream = 'closed'; });
        res.write(chunk({ role: 'assistant' }, null));
      } else res.destroy();
    } catch { res.destroy(); }
  });
  let profileRestored = false;
  const runtime = createPiWebRuntime({ sessionId, generation, initialSurface: 'chat', terminalMode: 'classic',
    cwd, home, runtimeDir, profileRestored: () => profileRestored, cloneRestored: () => false });
  const activity = createActivityTracker();
  const lastInput = () => activity.getActivityInfo(null).lastInputAt;
  let onAttentionSettlement;
  let onSettlementBrowserClose;
  const proxy = createPiWebProxy({ sessionId, runtime, recordInput: activity.recordInput,
    attentionSession: () => ({ attachAttentionClient() {}, captureAgentEventCancellation: kind => () => onAttentionSettlement?.(kind) }) });
  let activeApp = appPrefix;
  let refuseFirstFrame = exerciseStartupWaits;
  const server = createServer((req, res) => {
    if (req.headers.prefer === 'wait=2') subscribed.resolve();
    if (refuseFirstFrame && req.method === 'GET' && req.url?.startsWith(`${activeApp}/?`)) {
      refuseFirstFrame = false;
      res.writeHead(503).end();
      return;
    }
    if (onSettlementBrowserClose && req.url === `${activeApp}${onSettlementBrowserClose.path}`) {
      const { closed, finished } = onSettlementBrowserClose;
      res.once('close', closed);
      void proxy.handle(req, res).finally(finished);
      return;
    }
    void proxy.handle(req, res);
  });
  let refuseSessionEvents = false;
  server.on('upgrade', (req, socket, head) => {
    if (refuseSessionEvents && req.url?.startsWith(`${activeApp}/api/machines/local/sessions/`)) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    proxy.upgrade(req, socket, head);
  });
  let startupEvents;
  let qualificationFailure;
  let handoverSocket;
  let handover;
  let nativeBaseline;
  const occupiedGateway = createServer((_req, res) => res.writeHead(503).end());
  const startupLogs = [];
  const info = console.info;
  let packageListHoldMs;
  let startedStockSessionLookup = false;
  let checkedMetadataOverlap = false;
  let listenForAttachment, announcement;
  const subscribed = Promise.withResolvers();
  console.info = (...args) => { startupLogs.push(args.join(' ')); info(...args); };
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === stock && url.pathname === '/api/sessions' && !init?.method) startedStockSessionLookup = true;
    const response = await nativeFetch(input, init);
    if (String(input) === `${stock}/api/projects` && !init?.method && !checkedMetadataOverlap && response.ok) {
      checkedMetadataOverlap = true;
      announcement = listenForAttachment();
      await Promise.race([subscribed.promise, delay(3000).then(() => { throw new Error('Missing attachment observer'); })]);
      await until('transcript lookup starts before the project response is released', () => startedStockSessionLookup, 3000);
    }
    if (String(input) === `${stock}/api/pi-packages` && response.ok && packageListHoldMs === undefined) {
      const holdStartedAt = performance.now();
      await delay(300);
      packageListHoldMs = performance.now() - holdStartedAt;
    }
    return response;
  };
  const nativeSpawn = childProcess.spawn;
  function restoreSpawn() {
    if (!ambiguous) return;
    childProcess.spawn = nativeSpawn;
    syncBuiltinESMExports();
  }
  try {
    if (ambiguous) {
      // Keep the real listener and private HTTP path; discard only gateway stdout.
      childProcess.spawn = (command, args, options) => nativeSpawn(command, args,
        args?.at(-1)?.endsWith('/@jmfederico/pi-web/dist/bin/pi-web-server.sh') && Array.isArray(options?.stdio)
          ? { ...options, stdio: [options.stdio[0], 'ignore', options.stdio[2]] } : options);
      syncBuiltinESMExports();
    }
    mkdirSync(cwd);
    mkdirSync(extensions, { recursive: true });
    if (mode === 'handoff') {
      mkdirSync(runtimeRoot, { recursive: true, mode: 0o700 });
      const modulePath = '/opt/codeflare/pi-agent/extensions/session-handover.ts';
      const sessionDir = join(agentDir, 'sessions', `--${cwd.slice(1).replace(/[/:]/g, '-')}--`);
      handover = createPiWebTranscriptHandover(runtime, prepareNativeHandover(sessionDir, cwd, modulePath),
        () => assert.fail('the fixture declines all handover offers'));
      handoverSocket = listenForPiWebAttention(join(runtimeRoot, 'pi-web-attention.sock'), () => undefined, () => {},
        async (request, peer) => {
          const response = await handover.request(request, peer);
          if (peer && request.op === 'next-clone' && response) nativeBaseline = { instance: request.writer.instance, oldest: response.oldest };
          return response;
        });
      await once(handoverSocket, 'listening');
    }
    const modelOrigin = await listen(modelServer);
    const advisorPackage = '/opt/codeflare/npm-tools/node_modules/@juicesharp/rpiv-advisor';
    const advisorModels = Array.from({ length: 26 }, (_, index) => ({ id: `advisor-fixture-${index}`, name: 'Shared display name', reasoning: true }));
    writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: provider, defaultModel: model,
      ...(exerciseStartupWaits && { packages: [advisorPackage] }),
    }));
    writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: {
      api: 'openai-completions', baseUrl: `${modelOrigin}/v1`, apiKey: 'local-fixture-not-a-secret', models: [
        { id: model, input: ['text', 'image'] }, ...(exerciseStartupWaits ? advisorModels : []),
      ],
    } } }));
    // Only public Pi hooks are added; the image-owned handoff extension
    // still registers and writes all native ownership evidence itself.
    const commandReceipt = join(home, 'slash-command-receipt');
    writeFileSync(join(extensions, 'held-input.ts'), `
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
export default function (pi) {
  pi.registerCommand('codeflare-fixture', {
    description: 'Record a harmless fixture argument',
    handler: async (args, ctx) => {
      const receipt = ${JSON.stringify(commandReceipt)};
      writeFileSync(receipt + '.tmp', JSON.stringify({ args, id: ctx.sessionManager.getSessionId(), cwd: ctx.cwd }));
      renameSync(receipt + '.tmp', receipt);
    },
  });
  let triageEmitted = false;
  pi.on('turn_end', (event, ctx) => {
    if (${!triageOnly} || ctx.mode !== 'rpc' || triageEmitted || event.outcome !== 'completed'
      || event.message?.role !== 'assistant' || !event.message.content.some(part => part.type === 'text' && part.text === ${JSON.stringify(reply)})) return;
    triageEmitted = true;
    return { entries: [...event.entries, { type: 'custom_message', customType: 'pr-boundary-triage-report',
      content: ${JSON.stringify(liveTriage)}, display: true }] };
  });
  pi.registerCommand('validator', {
    description: 'Change only the fixture Validator',
    handler: async (arg, ctx) => pi.events.emit('codeflare:workflow:validator', {
      session: ctx.sessionManager, state: arg === 'resume' ? 'enabled' : 'paused', running: 0, queued: 0, tasks: [],
    }),
  });
  pi.registerCommand('codeflare-workflow-fixture', {
    description: 'Report a fixed native fixture state',
    handler: async (_args, ctx) => pi.events.emit('codeflare:workflow:goal', { session: ctx.sessionManager, state: 'active' }),
  });
  pi.on('session_start', async (_event, ctx) => {
    if (ctx.mode === 'rpc') {
      pi.events.emit('codeflare:workflow:validator', { session: ctx.sessionManager, state: 'paused', running: 0, queued: 0, tasks: [] });
      pi.events.emit('codeflare:workflow:loop', { session: ctx.sessionManager, state: 'paused' });
      pi.events.emit('codeflare:workflow:goal', { session: ctx.sessionManager, state: 'none' });
      if (!ctx.sessionManager.getBranch().some(entry => entry.type === 'custom' && entry.customType === 'rpiv-todo-state')) {
        pi.appendEntry('rpiv-todo-state', { tasks: [{ id: 1, subject: 'private fixture task', status: 'pending' }], nextId: 2 });
      }
    }
    if (ctx.mode === 'rpc' && existsSync(${JSON.stringify(holdWriterStartup)})) {
      writeFileSync(${JSON.stringify(heldWriterStartup)}, 'held');
      while (existsSync(${JSON.stringify(holdWriterStartup)})) await delay(25);
    }
    if (${!exerciseStartupWaits} || ctx.mode !== 'rpc' || existsSync(${JSON.stringify(startupQuestionSeen)})) return;
    writeFileSync(${JSON.stringify(startupQuestionSeen)}, 'waiting');
    const answer = await ctx.ui.confirm(${JSON.stringify(startupQuestion)}, 'Packaged startup fixture');
    writeFileSync(${JSON.stringify(startupAnswer)}, answer ? 'yes' : 'no');
  });
  pi.on('input', async (event, ctx) => {
    if (ctx.mode === 'tui' && event.text === ${JSON.stringify(handled)}) {
      writeFileSync(${JSON.stringify(nativeParked)}, 'held');
      while (!existsSync(${JSON.stringify(nativeResume)})) await delay(25);
      return { action: 'handled' };
    }
    if (ctx.mode !== 'rpc' || event.text !== ${JSON.stringify(held)}) return;
    writeFileSync(${JSON.stringify(parked)}, ctx.sessionManager.getSessionId());
    while (!existsSync(${JSON.stringify(resume)})) await delay(25);
    return { action: '${ambiguous ? 'handled' : 'continue'}' };
  });
}
`);
    const origin = await listen(server);
    const api = (path, expected, body, timeoutMs) => request(origin, (path.startsWith('/_switch') || path.startsWith('/_cancel') ? prefix : activeApp) + path, expected, body, {
      'x-forwarded-host': new URL(origin).host, 'x-forwarded-proto': 'http', 'x-codeflare-pi-generation': String(generation),
    }, timeoutMs);
    listenForAttachment = () => request(origin, `${prefix}/_switch?generation=${generation}`, 200, undefined, {
      'x-forwarded-host': new URL(origin).host, 'x-forwarded-proto': 'http', 'x-codeflare-pi-generation': String(generation),
      Prefer: 'wait=2',
    });
    const boot = runtime.initialize();
    void boot.catch(() => {});
    const readSwitch = async () => {
      const state = await api(`/_switch?generation=${generation}`);
      if (state.chatUrl) activeApp = new URL(state.chatUrl, origin).pathname.slice(0, -1);
      return state;
    };
    assert.equal((await readSwitch()).chatUrl, undefined, 'do not expose Chat before profile restore');
    assert.equal(runtime.binding, undefined, 'do not bind a transcript before profile restore');
    const preRestoreHealth = await nativeFetch(`${stock}/api/sessiond/health`, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    assert.ok(!preRestoreHealth?.ok, 'stock services must not become ready before profile restore');
    await preRestoreHealth?.body?.cancel();
    const readProfile = () => ({
      settings: readFileSync(join(agentDir, 'settings.json'), 'utf8'),
      models: readFileSync(join(agentDir, 'models.json'), 'utf8'),
      extensions: readdirSync(extensions).sort(),
      fixtureExtension: readFileSync(join(extensions, 'held-input.ts'), 'utf8'),
    });
    const restoredProfile = ambiguous ? readProfile() : undefined;
    if (ambiguous) {
      occupiedGateway.listen(PI_WEB_PORT, '127.0.0.1');
      await once(occupiedGateway, 'listening');
    }
    const restoreTime = performance.now();
    let failedBinding;
    async function verifyOccupiedGatewayPreservesProfile() {
      const failed = await until('failed initial service boot', async () => {
        const state = await readSwitch();
        return state.phase === 'failed' ? state : undefined;
      }, 35_000);
      assert.ok(failed.requestId, 'failed startup must have a retryable handoff identity');
      assert.equal(existsSync(join(runtimeDir, 'defaults.json')), false,
        'a known gateway port conflict must fail before preparing the stock services');
      assert.deepEqual(readProfile(), restoredProfile, 'an occupied gateway must not change restored Pi settings, models or extensions');
      return failed.requestId;
    }
    if (ambiguous) {
      const warnings = [];
      const warn = console.warn;
      let requestId;
      console.warn = (...args) => warnings.push(args.join(' '));
      try {
        profileRestored = true;
        requestId = await verifyOccupiedGatewayPreservesProfile();
      } finally {
        console.warn = warn;
      }
      const prefix = '[pi-web] service boot failed ';
      const records = warnings.filter(line => line.startsWith(prefix));
      assert.equal(records.length, 1);
      const { elapsedMs, ...record } = JSON.parse(records[0].slice(prefix.length));
      assert.ok(Number.isFinite(elapsedMs) && elapsedMs >= 0);
      assert.deepEqual(record, { operation: 'port-probe', errno: 'EADDRINUSE' });
      failedBinding = identity(runtime.binding);
      await close(occupiedGateway);
      await api('/_switch', 202, { generation, requestId, target: 'chat' });
    } else {
      profileRestored = true;
    }
    let beforeUrl = restoreTime;
    const chatUrl = await until('Chat deep link', async () => {
      const requestedAt = performance.now();
      const state = await readSwitch();
      if (!state.chatUrl) beforeUrl = requestedAt;
      if (state.phase === 'failed' || state.phase === 'uncertain') {
        await boot;
        throw new Error(`Chat failed to publish its deep link (${state.phase})`);
      }
      return state.chatUrl;
    }, 35_000);
    const afterUrl = performance.now();
    assert.equal((await announcement).chatUrl, chatUrl, 'pending observer receives the exact attachment without polling again');
    assert.ok(checkedMetadataOverlap, 'qualify parallel stock metadata reads before publishing the attachment');
    const { id, path } = runtime.binding;
    assert.equal((await request(stock, '/api/sessiond/health')).activeSessions, 0, 'service preparation must not acquire a writer');
    if (failedBinding) assert.deepEqual(identity(runtime.binding), failedBinding, 'retry preserves the original transcript');
    else console.log(`Chat-first profile release to deep link: ${Math.round(performance.now() - restoreTime)} ms`);
    const deepLink = new URL(chatUrl, origin);
    assert.match(deepLink.pathname.slice(appPrefix.length), /^\/a\/[a-f0-9-]{36}\/$/);
    const params = deepLink.searchParams;
    assert.equal(params.get('session'), id);
    const browserHeaders = {
      'x-forwarded-host': new URL(origin).host, 'x-forwarded-proto': 'http', 'x-codeflare-pi-generation': String(generation),
    };
    // REQ-TERM-028 AC7 and REQ-AGENT-274: use the real stock dialog close once
    // per endpoint, then vary only the response transport on harmless stale calls.
    async function verifyDialogSettlementTransport(action, body) {
      const path = `/api/sessions/${encodeURIComponent(id)}/dialogs/${action}`;
      const oversized = Buffer.from(`{ "result": "closed", "padding": "${'x'.repeat(1024 * 1024)}" }`);
      const settledKinds = [];
      const attachment = Object.getOwnPropertyDescriptor(runtime, 'attachment');
      const previousRequest = http.request;
      const markUnconfirmed = runtime.markWebRequestUnconfirmed;
      const admit = runtime.handoff.admit;
      runtime.handoff.admit = (surface, kind) => {
        const finish = admit(surface, kind);
        const observing = fixture;
        if (!finish || kind !== 'settle' || !observing) return finish;
        return () => { finish(); observing.onRelease(); };
      };
      const unconfirmed = [];
      let fixture;
      onAttentionSettlement = kind => settledKinds.push(kind);
      // Observe uncertainty without poisoning the later, real handoff. That
      // handoff also fails if any of these admitted requests are left pending.
      runtime.markWebRequestUnconfirmed = () => { unconfirmed.push(fixture?.variant); };
      http.request = (options, receive) => {
        if (!fixture || options.hostname !== '127.0.0.1' || options.port !== PI_WEB_PORT ||
            options.path !== path || options.method !== 'POST') return previousRequest(options, receive);
        const { variant, browserClosed, dispatched, onAbort, onReceiptEnd } = fixture;
        options.signal?.addEventListener('abort', onAbort, { once: true });
        if (variant === 'no-headers') {
          const upstream = new PassThrough();
          options.signal?.addEventListener('abort', () => {
            // Hold cleanup briefly so admission must be released by the deadline itself.
            setTimeout(() => upstream.destroy(new Error('Fixture upstream aborted')), 200);
          }, { once: true });
          dispatched.resolve();
          return upstream;
        }
        const upstream = previousRequest(options, response => {
          void (async () => {
            const chunks = [];
            for await (const chunk of response) chunks.push(chunk);
            const receipt = Buffer.concat(chunks);
            assert.equal(JSON.parse(receipt).result, variant === 'committed' ? 'closed' : 'stale');
            let stream;
            if (variant === 'stalled') {
              stream = new PassThrough();
              stream.write(Buffer.from('{'));
            } else if (variant === 'replaced') {
              const replacement = randomUUID();
              Object.defineProperty(runtime, 'attachment', { ...attachment, get: () => replacement });
              stream = Readable.from([Buffer.from('{"result":"closed"}')]);
            } else {
              const bytes = variant.startsWith('oversized') ? oversized
                : variant === 'malformed' ? Buffer.from('{"result":"closed"') : receipt;
              stream = Readable.from((async function* () {
                yield bytes.subarray(0, 1);
                if (variant !== 'oversized-attached') await browserClosed.promise;
                yield bytes.subarray(1);
              })());
            }
            stream.once('end', onReceiptEnd);
            receive(Object.assign(stream, { statusCode: response.statusCode, headers: response.headers }));
          })().catch(error => upstream.destroy(error));
        });
        return upstream;
      };
      try {
        for (const variant of ['committed', 'oversized-attached', 'oversized-detached', 'malformed', 'stalled', 'no-headers', 'replaced']) {
          const label = `${action}: ${variant}`;
          const browser = new AbortController();
          const browserClosed = Promise.withResolvers();
          const dispatched = Promise.withResolvers();
          let disconnectedAt, abortedAt, releasedAt, releasedBeforeCleanup, finished = false, receiptEnded = false;
          fixture = { variant, browserClosed, dispatched, onAbort: () => { abortedAt = performance.now(); },
            onReceiptEnd: () => { receiptEnded = true; }, onRelease: () => {
              releasedAt ??= performance.now();
              if (releasedBeforeCleanup === undefined) releasedBeforeCleanup = !finished;
            } };
          onSettlementBrowserClose = { path, closed: () => {
            disconnectedAt = performance.now();
            browserClosed.resolve();
          }, finished: () => { finished = true; } };
          const result = nativeFetch(`${origin}${activeApp}${path}`, {
            method: 'POST', signal: AbortSignal.any([browser.signal, AbortSignal.timeout(8000)]),
            headers: { ...browserHeaders, Origin: origin, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          void result.catch(() => {});
          try {
            if (variant === 'no-headers') {
              assert.equal(await Promise.race([dispatched.promise, result]), undefined, `${label}: dispatch before disconnect`);
            } else {
              const response = await result;
              assert.equal(response.status, 200, label);
              if (variant === 'oversized-attached') {
                assert.ok(Buffer.from(await response.arrayBuffer()).equals(oversized), `${label}: forward all stock bytes`);
              } else if (variant === 'replaced') {
                assert.equal((await response.json()).result, 'closed', label);
              } else {
                assert.deepEqual(settledKinds, variant === 'committed' ? [] : ['input-required'], `${label}: a partial receipt clears nothing`);
              }
            }
            const detached = variant !== 'oversized-attached' && variant !== 'replaced';
            if (detached) {
              assert.equal(finished, false, `${label}: receipt must still be in flight when the browser leaves`);
              browser.abort();
            }
            const stalled = variant === 'stalled' || variant === 'no-headers';
            if (stalled) {
              await until(`${label}: abort upstream`, () => abortedAt !== undefined, 6000);
              const elapsed = abortedAt - disconnectedAt;
              assert.ok(elapsed >= 4900 && elapsed <= 5600, `${label}: expected a five-second upstream abort deadline, got ${elapsed} ms`);
            }
            if (stalled) {
              await until(`${label}: Host releases admission`, () => releasedAt !== undefined, 6000);
              assert.ok(Math.abs(releasedAt - abortedAt) < 100, `${label}: release admission at the deadline`);
              if (variant === 'no-headers') assert.equal(releasedBeforeCleanup, true, label);
            }
            await until(`${label}: Host finishes admitted request`, () => finished, 2000);
            if (detached) assert.notEqual(disconnectedAt, undefined, `${label}: Host observes browser disconnect`);
            assert.equal(receiptEnded, !stalled, `${label}: the proxy drains complete receipts to EOF`);
            if (!stalled) assert.equal(abortedAt, undefined, `${label}: browser disconnect must not abort a complete receipt`);
            assert.deepEqual(settledKinds, ['input-required'], `${label}: only a confirmed current close clears captured input alerts`);
          } finally {
            browser.abort();
            browserClosed.resolve();
            Object.defineProperty(runtime, 'attachment', attachment);
          }
        }
        fixture = undefined;
        onSettlementBrowserClose = undefined;
        assert.equal((await api(path, 200, body)).result, 'stale');
        assert.deepEqual(settledKinds, ['input-required'], `${action}: a stale receipt clears no attention`);
        assert.deepEqual(unconfirmed, ['no-headers'], `${action}: pre-headers timeout marks the mutation unconfirmed`);
      } finally {
        onSettlementBrowserClose = undefined;
        onAttentionSettlement = undefined;
        http.request = previousRequest;
        runtime.markWebRequestUnconfirmed = markUnconfirmed;
        runtime.handoff.admit = admit;
      }
    }
    if (exerciseStartupWaits) {
      // A failed initial document navigation must keep the attachment available.
      const firstFrame = await nativeFetch(deepLink, { headers: browserHeaders });
      assert.equal(firstFrame.status, 503, 'first navigation fails before reaching the Host proxy');
      await firstFrame.arrayBuffer();
      const stillWaiting = await readSwitch();
      assert.equal(stillWaiting.chatUrl, chatUrl, 'reload can use the same deep link');
      assert.equal((await request(stock, '/api/sessiond/health')).activeSessions, 0);
    }
    const app = await nativeFetch(deepLink, { headers: browserHeaders });
    assert.equal(app.status, 200);
    const html = await app.text();
    assert.match(html, /<html\b[^>]*\bdata-codeflare-transcript-readiness\b/,
      'the packaged iframe opts into exact transcript readiness');
    const entry = html.match(/<script[^>]+src="(\.\/assets\/[^"]+\.js)"/);
    assert.ok(entry, 'stock HTML must retain its relative client entry');
    const asset = await nativeFetch(new URL(entry[1], deepLink), { headers: browserHeaders });
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('Content-Type') ?? '', /javascript/);
    await asset.arrayBuffer();
    async function verifyScopedStartupHints() {
      assert.equal(asset.headers.has('Link'), false, 'asset responses must not start another preload');
      const hints = (app.headers.get('Link') ?? '').split(',').map(value => value.trim());
      const paths = hints.map(hint => {
        const link = /^<([^>]+)>; rel=preload; as=script; crossorigin$/.exec(hint);
        assert.ok(link, 'the Chat document must preload its static dependencies with module credentials');
        return new URL(link[1], deepLink).href;
      });
      const dependencies = ['icu/intl-messageformat.js', 'icu/@formatjs/icu-messageformat-parser.js',
        'icu/@formatjs/fast-memoize.js', 'icu/@formatjs/icu-skeleton-parser.js', 'marked.esm.js', 'csstree.esm.js'];
      assert.deepEqual(paths.sort(), dependencies.map(path => `${origin}${activeApp}/pi-web-dependencies/${path}`).sort());
      await Promise.all(paths.map(async path => {
        const module = await nativeFetch(path, { headers: browserHeaders });
        assert.equal(module.status, 200);
        assert.match(module.headers.get('Content-Type') ?? '', /javascript/);
        assert.equal(module.headers.get('Cache-Control'), 'no-store');
        await module.arrayBuffer();
      }));
      assert.equal((await request(stock, '/api/sessiond/health')).activeSessions, 0, 'preloading cannot open a writer');
    }
    await verifyScopedStartupHints();
    const manifest = await api('/pi-web-plugins/manifest.json');
    const chromePlugin = manifest.plugins.find(({ id }) => id === 'codeflare-chrome');
    assert.ok(chromePlugin, 'scoped Chat exposes the presentation plugin');
    const pluginUrl = new URL(`${activeApp}${chromePlugin.module}`, origin);
    const pluginModule = await nativeFetch(pluginUrl, { headers: browserHeaders });
    assert.equal(pluginModule.status, 200);
    await pluginModule.arrayBuffer();
    const intentModule = await nativeFetch(new URL('./transcript-intent.js', pluginUrl), { headers: browserHeaders });
    assert.equal(intentModule.status, 200, 'the scoped frame can load its attachment intent adapter');
    await intentModule.arrayBuffer();
    const footerSheet = await nativeFetch(new URL('./footer.css', pluginUrl), { headers: browserHeaders });
    assert.equal(footerSheet.status, 200, 'module-relative stylesheet is served through the generation scope');
    assert.match(footerSheet.headers.get('Content-Type') ?? '', /text\/css/);
    await footerSheet.arrayBuffer();
    const catalog = `/api/plugin-catalog/projects/${encodeURIComponent(params.get('project'))}/workspaces/${encodeURIComponent(params.get('workspace'))}/sessions/${encodeURIComponent(id)}`;
    const ref = `/api/sessions/${encodeURIComponent(id)}`;
    const query = new URLSearchParams({ cwd });
    const snapshot = (timeoutMs) => api(`${ref}/transcript-snapshot?${query}`, 200, undefined, timeoutMs);
    const health = () => request(stock, '/api/sessiond/health');
    const writer = async () => {
      const row = await request(stock, catalog);
      assert.deepEqual({ id: row.id, cwd: row.cwd, archived: row.archived }, { id, cwd, archived: false });
      return row.runtime;
    };
    // The pinned naming namespace has no disable flag. Dismiss only its bundled
    // package from the disposable profile before the first writer can load it.
    const naming = '/opt/codeflare/pi-web/node_modules/@jmfederico/pi-web/dist/pi-packages/session-naming';
    assert.equal((await request(stock, '/api/pi-packages/remove', 200, { scope: 'user', source: naming })).removed, true);
    const connectEvents = () => {
      const eventsUrl = new URL(`${activeApp}/api/machines/local/sessions/${encodeURIComponent(id)}/events?${query}`, origin);
      eventsUrl.protocol = 'ws:';
      return new WebSocket(eventsUrl, { headers: browserHeaders, handshakeTimeout: 5000 });
    };
    if (exerciseStartupWaits) {
      // HTML and assets may load before a hidden browser runs its Chat bootstrap.
      assert.equal((await api(`${ref}/abort`, 200, { cwd })).aborted, true);
      // A cold Abort is a no-op, not a writer-opening request.
      if (phase !== 'primary') await delay(26_000);
      const waitingForBrowser = await readSwitch();
      assert.equal(waitingForBrowser.phase, 'opening');
      assert.equal(waitingForBrowser.chatUrl, chatUrl);
      assert.equal((await health()).activeSessions, 0);
    }
    const startupDialogIds = new Set();
    if (exerciseStartupWaits) {
      startupEvents = connectEvents();
      startupEvents.on('message', data => {
        const event = JSON.parse(data.toString());
        if (event.type === 'dialog.opened' && event.dialog.title === startupQuestion) {
          startupDialogIds.add(event.dialog.dialogId);
        }
      });
      await once(startupEvents, 'open', { signal: AbortSignal.timeout(5000) });
    }
    const beforeAdmission = performance.now();
    if (ambiguous) {
      http.request = (options, receive) => {
        if (!options.path?.startsWith(`${ref}/transcript-snapshot?`)) return nativeHttpRequest(options, receive);
        return nativeHttpRequest(options, response => {
          delete response.headers['x-codeflare-stock-transcript-received'];
          receive(response);
        });
      };
    }
    const firstSnapshot = snapshot(60_000);
    void firstSnapshot.catch(() => {});
    let afterAdmission, beforeWriter;
    if (exerciseStartupWaits) {
      await until('original Pi startup question entered', () => existsSync(startupQuestionSeen));
      afterAdmission = performance.now();
      const question = await until('stock startup status exposes the original question', async () => {
        const status = await api(`${ref}/status?${query}`);
        assert.equal(status.sessionId, id);
        return status.pendingDialogs?.find(dialog => dialog.title === startupQuestion);
      });
      await until('scoped Chat stream delivers the original startup question', () => startupDialogIds.has(question.dialogId));
      const waiting = await until('Host exposes the native startup question to the browser', async () => {
        const state = await readSwitch();
        return state.startupQuestion === true && state;
      });
      assert.equal(waiting.phase, 'opening', 'a live startup question is not composer readiness');
      // Exceed the ordinary attachment deadline. A human answer is not a stalled launch.
      if (phase !== 'primary') await delay(26_000);
      const stillWaiting = await readSwitch();
      assert.equal(stillWaiting.phase, 'opening');
      assert.equal(stillWaiting.requestId, waiting.requestId);
      assert.equal(stillWaiting.chatUrl, chatUrl);
      assert.equal(runtime.ready, false);
      await api(`${ref}/prompt`, 409, { cwd, text: 'Do not admit new work during the startup question.' });
      assert.deepEqual(calls, [], 'waiting for a startup answer must not admit a turn');
      assert.equal(owner().terminalTicket, undefined, 'settling a startup question cannot grant a Terminal writer');
      beforeWriter = performance.now();
      await verifyDialogSettlementTransport('answer', { cwd, dialogId: question.dialogId, value: true });
      await until('original Pi extension receives the answer', () => existsSync(startupAnswer));
      assert.equal(readFileSync(startupAnswer, 'utf8'), 'yes');
      startupEvents.close();
    }
    assert.equal((await firstSnapshot).status.sessionId, id);
    await until('image-managed Chat writer ready', () => runtime.ready);
    const afterWriter = performance.now();
    await boot;
    assert.equal((await snapshot(8000)).status.sessionId, id);
    http.request = nativeHttpRequest;
    restoreSpawn();
    if (triageOnly) {
      const events = connectEvents();
      const liveReports = [];
      try {
        events.on('message', data => {
          const event = JSON.parse(data.toString());
          if (event.type === 'message.append' && event.message?.customType === 'pr-boundary-triage-report') liveReports.push(event.message);
        });
        await once(events, 'open', { signal: AbortSignal.timeout(5000) });
        assert.equal((await api(`${ref}/prompt`, 200, { cwd, text: seed })).accepted, true);
        await until('Chat receives the committed triage report live', () => liveReports.length);
        await until('Chat settles the triage turn', async () => await writer() === 'idle');
        const committed = (await snapshot()).page.messages.filter(message => message.customType === 'pr-boundary-triage-report');
        assert.equal(committed.length, 1);
        assert.deepEqual(liveReports.map(({ entryId, content }) => ({ entryId, content })),
          [{ entryId: committed[0].entryId, content: liveTriage }]);
        assert.deepEqual(calls, [seed]);
      } finally { events.terminate(); }
      return;
    }
    const connectAttention = (path = activeApp, headers = {}, query = '') => {
      const client = new WebSocket(`${origin.replace('http:', 'ws:')}${path}/_attention${query}`, { handshakeTimeout: 2000,
        headers: { ...browserHeaders, origin, ...headers } });
      client.on('error', () => {});
      return client;
    };
    const workflowFrame = async client => {
      const [raw] = await once(client, 'message', { signal: AbortSignal.timeout(3000) });
      return JSON.parse(raw);
    };
    async function verifyWorkflowState() {
      const sockets = [];
      const connect = (...args) => {
        const client = connectAttention(...args);
        sockets.push(client);
        return client;
      };
      const file = join(runtimeDir, 'chat-workflow.json');
      const activeSessions = (await request(stock, '/api/sessiond/health')).activeSessions;
      try {
        await assert.rejects(once(connect(activeApp, { origin: 'https://foreign.example' }), 'open'), /409/);
        await assert.rejects(once(connect(activeApp, { 'x-codeflare-pi-generation': String(generation - 1) }), 'open'), /409/);
        await assert.rejects(once(connect(activeApp.replace(/[^/]+$/, randomUUID())), 'open'), /409/);
        const client = connect();
        assert.deepEqual(await workflowFrame(client), { type: 'workflow-state', loop: 'paused', goal: 'none', todo: 'active' });
        const inactive = connect();
        const peerFrames = [];
        inactive.on('message', raw => peerFrames.push(JSON.parse(raw)));
        const initialFlags = { type: 'workflow-state', loop: 'paused', goal: 'none', todo: 'active' };
        assert.deepEqual(await workflowFrame(inactive), initialFlags);
        assert.deepEqual(params.getAll('cfWorkflow'), ['2']);
        const modern = connect(activeApp, {}, '?cfWorkflow=2');
        assert.deepEqual(await workflowFrame(modern), { ...initialFlags, validator: 'paused' });
        const run = `${ref}/commands/run`;
        await api(run, 400, { cwd, text: '/validator resume extra' });
        await api(run, 400, { cwd, text: '/validator resume', packet: {} });
        await api(run, 409, { cwd, text: '/validator pause' });
        for (const [command, validator] of [['resume', 'enabled'], ['pause', 'paused']]) {
          const flags = workflowFrame(modern);
          await api(run, 200, { cwd, text: `/validator ${command}` });
          assert.deepEqual(await flags, { ...initialFlags, validator });
          await api(run, 409, { cwd, text: `/validator ${command}` });
        }
        const original = json(file);
        const writeReport = report => {
          writeFileSync(`${file}.tmp`, JSON.stringify(report), { mode: 0o600 });
          renameSync(`${file}.tmp`, file);
        };
        const task = original.todoView.tasks[0];
        const readTasks = async (requestId, fields, expected) => {
          const ack = workflowFrame(modern);
          const validator = requestId === 'legacy' ? undefined : 'enabled';
          writeReport({ ...original, validator, todoView: { ...original.todoView, revision: randomUUID(), tasks: [{ ...task, ...fields }] } });
          assert.deepEqual(await ack, { ...initialFlags, validator: validator ?? 'unavailable' });
          const read = workflowFrame(modern);
          modern.send(JSON.stringify({ type: 'todo-open', requestId }));
          assert.deepEqual((await read).tasks, expected);
          modern.send(JSON.stringify({ type: 'todo-close', requestId }));
          const barrier = once(modern, 'pong', { signal: AbortSignal.timeout(3000) });
          modern.ping();
          await barrier;
          const restored = workflowFrame(modern);
          writeReport(original);
          assert.deepEqual(await restored, { ...initialFlags, validator: 'paused' });
        };
        await readTasks('legacy', {}, [task]);
        const correction = { validation: 'reopened', reason: 'Missing receipt' };
        await readTasks('valid', correction, [{ ...task, ...correction }]);
        await readTasks('private', { ...correction, packet: 'never publish' }, null);
        await readTasks('multiline', { ...correction, reason: 'line\nbreak' }, null);
        await readTasks('malformed', { validation: 'accepted', reason: 'not allowed' }, null);
        modern.terminate();
        const baseline = json(file);
        for (const [activity, expected] of [
          [{ running: 2, queued: 1, description: 'private' }, { running: 2, queued: 1 }],
          [{ running: -1, queued: 1 }, {}],
        ]) {
          const frames = Promise.all([workflowFrame(client), workflowFrame(inactive)]);
          writeFileSync(`${file}.tmp`, JSON.stringify({ ...baseline, ...activity }), { mode: 0o600 });
          renameSync(`${file}.tmp`, file);
          for (const frame of await frames) assert.deepEqual(frame, { ...initialFlags, ...expected });
        }
        const response = workflowFrame(client);
        client.send(JSON.stringify({ type: 'todo-open', requestId: 'fixture-open' }));
        const view = await response;
        assert.equal(view.type, 'todo-list');
        assert.equal(view.requestId, 'fixture-open');
        assert.ok(view.revision);
        assert.deepEqual(view.tasks, [{ id: 1, subject: 'private fixture task', status: 'pending', blockedBy: [] }]);
        // A flags change in the same receipt is a delivery barrier: any invalidation
        // for its unchanged task projection would reach the requester first.
        const before = json(file);
        assert.match(before.todoView.branchEpoch, /^[a-f0-9-]{36}$/);
        assert.deepEqual(Object.keys(view).sort(), ['requestId', 'revision', 'tasks', 'type']);
        const refreshed = workflowFrame(client);
        const peerRefreshed = workflowFrame(inactive);
        const refreshedFlags = { ...initialFlags, goal: 'resumable' };
        writeFileSync(`${file}.tmp`, JSON.stringify({ ...before, goal: 'resumable',
          todoView: { ...before.todoView, revision: randomUUID(), tasks: view.tasks } }), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
        assert.deepEqual(await refreshed, refreshedFlags, 'an identical confirmed projection does not invalidate the open list');
        assert.deepEqual(await peerRefreshed, refreshedFlags);
        const branchInvalidated = workflowFrame(client);
        const branchView = { ...before.todoView, branchEpoch: randomUUID(), revision: randomUUID() };
        writeFileSync(`${file}.tmp`, JSON.stringify({ ...before, goal: 'resumable', todoView: branchView }), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
        assert.deepEqual(await branchInvalidated, { type: 'todo-invalidated', requestId: 'fixture-open' },
          'a branch switch invalidates even with identical rows');
        const branchReply = workflowFrame(client);
        client.send(JSON.stringify({ type: 'todo-open', requestId: 'fixture-new-branch' }));
        assert.deepEqual(await branchReply, { ...view, requestId: 'fixture-new-branch', revision: branchView.revision });
        const updated = workflowFrame(client);
        const nextTasks = [{ id: 2, subject: 'Updated branch task', status: 'pending', blockedBy: [] }];
        const changedView = { ...branchView, revision: randomUUID(), tasks: nextTasks };
        writeFileSync(`${file}.tmp`, JSON.stringify({ ...before, goal: 'resumable', todoView: changedView }), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
        assert.deepEqual(await updated, { ...view, requestId: 'fixture-new-branch', revision: changedView.revision, tasks: nextTasks },
          'a changed list on the same branch arrives directly without a loading or renewal round trip');
        const reconfirmed = workflowFrame(client);
        client.send(JSON.stringify({ type: 'todo-close', requestId: 'fixture-new-branch', refreshWorkflow: true }));
        assert.deepEqual(await reconfirmed, refreshedFlags, 'closing an exhausted read reconfirms unchanged flags on the same socket');
        const changed = workflowFrame(client);
        const inactiveChanged = workflowFrame(inactive);
        await api(`${ref}/commands/run`, 200, { cwd, text: '/codeflare-workflow-fixture' });
        const flags = { type: 'workflow-state', loop: 'paused', goal: 'active', todo: 'active' };
        assert.deepEqual(await changed, flags);
        assert.deepEqual(await inactiveChanged, flags);
        assert.deepEqual(peerFrames, [initialFlags, { ...initialFlags, running: 2, queued: 1 }, initialFlags, refreshedFlags, flags], 'the unopened socket receives only workflow flags and counts');
        const report = json(file);
        for (const spoof of [{ instance: randomUUID() }, { id: 'foreign-transcript' }, { generation: generation - 1 }]) {
          const staleClient = connect();
          assert.deepEqual(await workflowFrame(staleClient), { type: 'workflow-state', loop: 'paused', goal: 'active', todo: 'active' });
          const revoked = once(staleClient, 'close', { signal: AbortSignal.timeout(3000) });
          writeFileSync(`${file}.tmp`, JSON.stringify({ ...report, ...spoof }), { mode: 0o600 });
          renameSync(`${file}.tmp`, file);
          await revoked;
          writeFileSync(`${file}.tmp`, JSON.stringify(report), { mode: 0o600 });
          renameSync(`${file}.tmp`, file);
        }
        const receiptClient = connect();
        assert.deepEqual(await workflowFrame(receiptClient), { type: 'workflow-state', loop: 'paused', goal: 'active', todo: 'active' });
        const receipt = join(runtimeDir, 'chat.json');
        const revoked = once(receiptClient, 'close', { signal: AbortSignal.timeout(3000) });
        // Keep the receipt unavailable across the native writer's next sample.
        const savedReceipt = `${receipt}.saved`;
        renameSync(receipt, savedReceipt);
        mkdirSync(receipt);
        try { await revoked; }
        finally {
          rmSync(receipt, { recursive: true });
          renameSync(savedReceipt, receipt);
        }
        assert.equal((await request(stock, '/api/sessiond/health')).activeSessions, activeSessions);
        assert.deepEqual(calls, [], 'observing workflow state must not start a turn');
      } finally {
        for (const client of sockets) client.terminate();
      }
    }
    await verifyWorkflowState();
    console.info = info;
    globalThis.fetch = nativeFetch;
    const timings = (name, fields, missingField, extraFields = []) => {
      const prefix = `[pi-web] ${name} `;
      const rows = startupLogs.filter(line => line.startsWith(prefix));
      assert.equal(rows.length >= 1, true, `record ${name}`);
      const record = JSON.parse(rows.at(-1).slice(prefix.length));
      assert.deepEqual(Object.keys(record).sort(), [...fields, ...extraFields].sort(), 'timing record contains only bounded milestones');
      for (const key of fields) {
        if (key === missingField) assert.equal(record[key], null, 'discarding the gateway marker must not block startup');
        else assert.ok(Number.isSafeInteger(record[key]) && record[key] >= 0, key);
      }
      return record;
    };
    function verifyStockListenTimings() {
      const services = timings('service boot timing', ['launchMs', 'gatewayListenMs', 'sessiondListenMs', 'healthyMs', 'listedMs', 'readyMs'],
        ambiguous ? 'gatewayListenMs' : undefined, ['sessiondConfigMs', 'sessiondProvidersMs', 'firstHealth', 'lastHealth']);
      assert.ok(services.sessiondConfigMs > 0 && services.sessiondConfigMs <= services.sessiondListenMs);
      if (services.sessiondProvidersMs !== null) assert.ok(services.sessiondConfigMs <= services.sessiondProvidersMs
        && services.sessiondProvidersMs <= services.sessiondListenMs);
      assert.equal(services.lastHealth.outcome, 'healthy');
      assert.ok(services.firstHealth.elapsedMs <= services.lastHealth.elapsedMs && services.lastHealth.elapsedMs <= services.healthyMs);
      assert.ok(services.launchMs <= services.healthyMs && services.healthyMs <= services.listedMs && services.listedMs <= services.readyMs);
      if (!ambiguous) assert.ok(services.gatewayListenMs > 0 && services.gatewayListenMs <= services.readyMs, 'observe the stock gateway listen marker');
      assert.ok(services.sessiondListenMs > 0 && services.sessiondListenMs <= services.readyMs, 'observe the stock daemon listen marker');
      assert.ok(packageListHoldMs > 0, 'hold the stock package-list response during service boot');
      assert.ok(services.listedMs - services.healthyMs >= Math.floor(packageListHoldMs),
        'the package-list milestone, not pair health, must include the controlled response wait');
    }
    verifyStockListenTimings();
    const chatTiming = timings('Chat open timing', ['serviceWaitMs', 'projectWorkspaceMs', 'frameAdmissionMs', 'writerReceiptMs',
      'writerSessionStartMs', 'writerResourcesReadyMs']);
    assert.ok(chatTiming.writerSessionStartMs <= chatTiming.writerResourcesReadyMs
      && chatTiming.writerResourcesReadyMs <= chatTiming.writerReceiptMs);
    assert.equal(startupLogs.filter(line => line.startsWith('[pi-web] initial transcript timing ')).length, 1);
    const snapshotTiming = timings('initial transcript timing', ['dispatchMs', 'stockReceivedMs', 'headersMs', 'finishedMs'],
      ambiguous ? 'stockReceivedMs' : undefined);
    if (!ambiguous) assert.ok(snapshotTiming.dispatchMs <= snapshotTiming.stockReceivedMs && snapshotTiming.stockReceivedMs <= snapshotTiming.headersMs);
    assert.ok(snapshotTiming.dispatchMs <= snapshotTiming.headersMs && snapshotTiming.headersMs <= snapshotTiming.finishedMs);
    if (exerciseStartupWaits) {
      const within = (elapsedMs, lower, upper, phase) => {
        assert.ok(elapsedMs >= Math.floor(lower) && elapsedMs <= Math.ceil(upper),
          `${phase}: ${elapsedMs}ms outside observed interval [${lower}, ${upper}]ms`);
      };
      within(chatTiming.frameAdmissionMs, beforeAdmission - afterUrl, afterAdmission - beforeUrl, 'URL to admission');
      within(chatTiming.writerReceiptMs, beforeWriter - afterAdmission, afterWriter - beforeAdmission, 'admission to writer confirmation');
    }
    assert.notEqual((await readSwitch()).startupQuestion, true);
    const source = chat();
    assert.deepEqual(identity(source), { id, cwd, path });
    assert.equal(owner().terminalTicket, undefined, 'Chat-first startup must not grant a native Terminal ticket');
    // The full journey answers promptly. Its independent startup twin keeps
    // both 26s holds on the same attachment through confirmed writer receipt.
    if (phase === 'startup') {
      console.log('PI_WEB_HOST_STARTUP_WAITS_OK');
      return;
    }

    let busyChecks = 0;
    let stop;
    let nativePid, processAtChatOpen;
    const aborts = [];
    let loseAbortAcknowledgment = !ambiguous;
    // Observe the real private control HTTP calls used by the coordinator.
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (nativePid && processAtChatOpen === undefined && url.origin === stock && url.pathname === '/api/projects') {
        // Sample before the Host's first target-open request, not after the deep link appears.
        try { processAtChatOpen = readFileSync(`/proc/${nativePid}/stat`, 'utf8'); }
        catch (error) { if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error; processAtChatOpen = ''; }
      }
      const closing = url.origin === stock && url.pathname === `${ref}/stop`;
      if (closing) stop = { beforeStop: owner() };
      const response = await nativeFetch(input, init);
      if (url.origin !== stock || !response.ok) return response;
      if (url.pathname === `${ref}/abort`) {
        if (loseAbortAcknowledgment) {
          loseAbortAcknowledgment = false;
          await response.body?.cancel();
          return new Response(null, { status: 503 });
        }
        aborts.push({ ...await response.clone().json(), body: JSON.parse(init.body), parked: !existsSync(resume) });
      }
      if (url.pathname === catalog && (await response.clone().json()).runtime === 'busy') busyChecks++;
      if (closing) stop.stopped = (await response.clone().json()).stopped;
      return response;
    };
    let failedLoginRequest;
    let losePromptAcknowledgment = false;
    let failProjectRead = false;
    let failMetadataWrites = false;
    {
      // Decorate a real response at the local transport boundary, as the
      // fixture must not change the pinned stock artifact or its policies.
      http.request = (options, receive) => {
        if (failedLoginRequest && options.hostname === '127.0.0.1' && options.port === PI_WEB_PORT &&
            options.path === failedLoginRequest.path && options.method === failedLoginRequest.method) {
          failedLoginRequest = undefined;
          const upstream = nativeHttpRequest(options, receive);
          queueMicrotask(() => upstream.destroy(new Error('Fixture provider connection reset')));
          return upstream;
        }
        if (options.hostname === '127.0.0.1' && options.port === PI_WEB_PORT && options.path === '/api/projects') {
          if (failProjectRead) {
            const request = new PassThrough();
            request.once('finish', () => request.emit('error', Object.assign(new Error('fixture reset'), { code: 'ECONNRESET' })));
            return request;
          }
          return nativeHttpRequest(options, response => {
            response.headers['content-security-policy'] = ["default-src 'none'", 'sandbox'];
            response.headers['x-frame-options'] = ['SAMEORIGIN', 'DENY'];
            receive(response);
          });
        }
        if (failMetadataWrites && options.port === PI_WEB_PORT && options.method === 'POST'
            && (options.path === `${ref}/unread/acknowledge` || options.path === `${ref}/notifications/dismiss`)) {
          const request = new PassThrough();
          request.once('finish', () => {
            if (options.path.endsWith('/acknowledge')) {
              receive(Object.assign(Readable.from(['{"error":"fixture temporarily unavailable"}']), { statusCode: 503, headers: {} }));
            } else {
              request.emit('error', Object.assign(new Error('fixture lost response'), { code: 'ECONNRESET' }));
            }
          });
          return request;
        }
        if (!losePromptAcknowledgment || options.path !== `${ref}/prompt` || options.method !== 'POST') {
          return nativeHttpRequest(options, receive);
        }
        // Lose only the browser proxy's prompt acknowledgment, after the genuine stock call accepts it.
        const upstream = nativeHttpRequest(options, response => {
          void (async () => {
            const chunks = [];
            for await (const chunk of response) chunks.push(chunk);
            assert.equal(response.statusCode, 200);
            assert.equal(JSON.parse(Buffer.concat(chunks)).accepted, true);
            receive(Object.assign(Readable.from(['{']), { statusCode: response.statusCode, headers: response.headers }));
          })().catch(error => upstream.destroy(error));
        });
        return upstream;
      };
    }
    const preview = await nativeFetch(`${origin}${activeApp}/api/projects`, { headers: browserHeaders });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.headers.get('Content-Security-Policy')?.split(',').map(policy => policy.trim()),
      ["default-src 'none'", 'sandbox']);
    assert.equal(preview.headers.get('X-Frame-Options'), 'DENY');
    await preview.arrayBuffer();
    const prompt = (message, status = 200) => api(`${ref}/prompt`, status, { cwd, text: message });
    const attachment = bytes => ({ kind: 'file', mimeType: 'application/octet-stream', name: 'fixture.bin', data: bytes.toString('base64') });
    const uploadFolder = 'attachment-smoke';
    const upload = (status, attachments, overrides = {}, route = ref) => api(`${route}/attachments`, status,
      { cwd, folder: uploadFolder, attachments, ...overrides }, 30_000);
    const command = (status, text, bodyCwd = cwd, route = ref) =>
      api(`${route}/commands/run`, status, { cwd: bodyCwd, text });
    async function verifyProviderLogin() {
      const auth = `${origin}${activeApp}/api/machines/local/auth`;
      const call = (path, method = 'GET', body, requestOrigin = origin) => nativeFetch(auth + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { ...browserHeaders, ...(method === 'POST' && { Origin: requestOrigin }),
          ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const listed = await call('/providers?mode=login&authType=oauth');
      assert.equal(listed.status, 200);
      const providerId = 'anthropic'; // Publishes a PKCE URL before any provider network request.
      const { providers } = await listed.json();
      assert.ok(providers.some(item => item.id === providerId && item.status.configured === false));
      assert.equal((await call('/oauth', 'POST', { providerId }, 'https://other.example')).status, 403);
      assert.equal((await call('/oauth', 'POST', { providerId, cwd })).status, 400);
      assert.equal((await call('/logout', 'POST', { providerId })).status, 409);
      const unknownKeyProvider = await call('/api-key/interactive', 'POST', { providerId: 'unknown-login-fixture' });
      assert.equal(unknownKeyProvider.status, 400);
      assert.deepEqual(await unknownKeyProvider.json(), { error: 'API key provider not found: unknown-login-fixture' });

      const openPrompt = async () => {
        const started = await call('/oauth', 'POST', { providerId });
        assert.equal(started.status, 200, 'selecting an unconfigured provider starts its stock login flow');
        const { flowId } = await started.json();
        assert.match(flowId, /^[\da-f-]{36}$/);
        const progress = async () => {
          const poll = await call(`/oauth/${flowId}`);
          assert.equal(poll.status, 200);
          const status = await poll.json();
          assert.equal(status.status, 'running');
          return status;
        };
        const select = await until('stock login method selection', async () => (await progress()).select);
        const headless = select.options.find(option => option.value === 'copy_code');
        assert.ok(headless, 'stock offers the headless flow without a loopback callback');
        const chosen = await call(`/oauth/${flowId}/respond`, 'POST', { requestId: select.requestId, value: headless.value });
        assert.equal(chosen.status, 200);
        const requestId = await until('stock login instructions', async () => {
          const status = await progress();
          return status.auth?.url && status.prompt?.requestId;
        });
        return { flowId, requestId };
      };
      const { flowId, requestId } = await openPrompt();
      assert.equal((await call(`/oauth/${flowId}/respond`, 'POST', { requestId: randomUUID(), value: 'fixture' })).status, 400);
      // Stock consumes the actual prompt response, then rejects this synthetic input locally before any token request.
      const answer = await call(`/oauth/${flowId}/respond`, 'POST', { requestId, value: 'fixture-code#fixture-invalid-state' });
      assert.equal(answer.status, 200, 'stock accepts a response to its pending prompt');
      assert.equal((await answer.json()).prompt, undefined);
      await until('stock handles the submitted response without exchanging tokens', async () => {
        const status = await (await call(`/oauth/${flowId}`)).json();
        if (status.status === 'running') return false;
        assert.equal(status.status, 'error');
        assert.equal(status.error, 'OAuth state mismatch');
        return true;
      });

      const pending = await openPrompt();
      const cancelled = await call(`/oauth/${pending.flowId}/cancel`, 'POST');
      assert.equal(cancelled.status, 200);
      assert.equal((await cancelled.json()).status, 'cancelled');

      const expectTransportFailure = async (path, method, body) => {
        failedLoginRequest = { path: `/api/machines/local/auth${path}`, method };
        const response = await call(path, method, body);
        assert.equal(response.status, 503);
        assert.equal(failedLoginRequest, undefined, `the private login dispatch for ${method} ${path} encountered the injected reset`);
      };
      await expectTransportFailure('/providers?mode=login&authType=oauth', 'GET');
      await expectTransportFailure(`/oauth/${pending.flowId}`, 'GET');
      await expectTransportFailure('/oauth', 'POST', { providerId });
      // The existing Chat-to-Terminal transfer below must still succeed after all three failures.
    }
    if (!ambiguous && !retryOnly) {
      await verifyProviderLogin();
      const beforeCommand = lastInput();
      await until('clock advances past prior input', () => Date.now() > (beforeCommand ?? 0));
      await command(409, '/codeflare-fixture wrong-session', cwd, `${ref}-wrong`);
      await command(400, '/codeflare-fixture wrong-workspace', `${cwd}/other`);
      await command(409, ' /clone ');
      await command(409, '/fork');
      assert.equal((await command(200, '/codeflare-unknown-fixture-command')).type, 'unsupported');
      assert.equal(lastInput(), beforeCommand, 'rejected and unsupported commands are not user input');
      assert.equal(existsSync(commandReceipt), false);
      assert.equal((await command(200, '/codeflare-fixture hello there')).type, 'done');
      assert.ok((lastInput() ?? 0) > (beforeCommand ?? 0), 'accepted command advances the idle input clock');
      await until('Pi extension processes scoped slash command', () => existsSync(commandReceipt));
      assert.deepEqual(JSON.parse(readFileSync(commandReceipt, 'utf8')), { args: 'hello there', id, cwd });
      // REQ-AGENT-285 AC4–5: stock command, status, dialog and notification APIs.
      const configPath = join(home, '.config/rpiv-advisor/advisor.json');
      const transcriptBefore = readFileSync(runtime.binding.path, 'utf8');
      const inbox = async () => (await api(`${ref}/notifications?${query}`)).notifications;
      const inboxBefore = (await inbox()).length;
      const dialog = (title, previous) => until(`Advisor ${title} dialog`, async () =>
        (await api(`${ref}/status?${query}`)).pendingDialogs?.find(d => d.title.startsWith(title) && d.dialogId !== previous));
      const answer = (d, value) => api(`${ref}/dialogs/answer`, 200, { cwd, dialogId: d.dialogId, value });
      const cancel = d => api(`${ref}/dialogs/cancel`, 200, { cwd, dialogId: d.dialogId });
      const openPicker = async () => {
        assert.equal((await command(200, '/advisor')).type, 'done');
        return dialog('Advisor Tool');
      };
      const modelOption = (d, id) => d.options.find(option => option.includes(`${provider}/${id} —`));
      const findAdvisor = async id => {
        let d = await openPicker();
        for (let i = 0; i < 3; i++) {
          assert.ok(d.options.length <= 24);
          const option = modelOption(d, id);
          if (option) return { d, option };
          const next = d.options.find(option => option.includes('Next page'));
          assert.ok(next, `missing model ${id}`);
          await answer(d, next);
          d = await dialog('Advisor Tool', d.dialogId);
        }
        assert.fail(`could not find Advisor model ${id}`);
      };
      const firstPage = await openPicker();
      await answer(firstPage, firstPage.options.find(option => option.includes('Next page')));
      const nextPage = await dialog('Advisor Tool', firstPage.dialogId);
      assert.ok(nextPage.options.some(option => option.includes('Previous page')));
      await verifyDialogSettlementTransport('cancel', { cwd, dialogId: nextPage.dialogId });
      assert.equal(existsSync(configPath), false);
      const savedId = 'advisor-fixture-25';
      const selected = await findAdvisor(savedId);
      await answer(selected.d, selected.option);
      const effort = await dialog('Reasoning Level');
      const off = effort.options.find(option => option.includes('off (no reasoning sent)'));
      assert.ok(off);
      await answer(effort, off);
      await until('Advisor saves selected model', () => existsSync(configPath) && json(configPath).modelKey === `${provider}/${savedId}`);
      await until('one confirmation for the saved Advisor', async () => (await inbox()).length === inboxBefore + 1);
      const previous = readFileSync(configPath, 'utf8');
      await cancel(await openPicker());
      const changed = await findAdvisor('advisor-fixture-0');
      await answer(changed.d, changed.option);
      await cancel(await dialog('Reasoning Level'));
      const current = await findAdvisor(savedId);
      assert.match(current.option, /✓/, 'cancelled effort for a different model leaves the live selection intact');
      await cancel(current.d);
      assert.equal(readFileSync(configPath, 'utf8'), previous);
      assert.equal((await inbox()).length, inboxBefore + 1);
      assert.equal(readFileSync(runtime.binding.path, 'utf8'), transcriptBefore);
      const first = Buffer.alloc(30_000_000, 0x31);
      const second = Buffer.alloc(20_000_000, 0x32);
      const batch = [attachment(first), attachment(second)];
      const oversized = [...batch, attachment(Buffer.from('!'))];
      await upload(413, oversized);
      await upload(400, Array.from({ length: 17 }, () => attachment(Buffer.from('small'))));
      // Stay below the decoded limit but exceed the bounded JSON envelope.
      await upload(413, [attachment(Buffer.from('small'))], { padding: 'a'.repeat(65 * 1024 * 1024) });
      assert.equal(existsSync(join(cwd, uploadFolder)), false, 'oversized request body leaves the requested folder untouched');
      await upload(400, [batch[0], { ...batch[1], data: '!' }]);
      await upload(400, [batch[0]], { cwd: dirname(cwd) });
      await upload(409, [batch[0]], {}, '/api/sessions/another-conversation');
      assert.equal(existsSync(join(cwd, uploadFolder)), false, 'rejected batches do not write even the first file');
      const { attachments } = await upload(200, batch);
      assert.deepEqual(attachments.map(({ size }) => size), [first.length, second.length]);
      for (const [index, { path: file }] of attachments.entries()) {
        assert.equal(dirname(file), uploadFolder);
        assert.deepEqual(readFileSync(join(cwd, file)), [first, second][index]);
      }
      await api(`${ref}/prompt`, 413, { cwd, text: 'x'.repeat(1024 * 1024) });
      await api(`${ref}/prompt`, 400, { cwd, text: 'invalid image', attachments: [{ ...inlineImageFixture(), data: '!' }] });
      await api(`${ref}/prompt`, 413, { cwd, text: 'too much image data', attachments: [
        { ...inlineImageFixture(), data: Buffer.alloc(50_000_001).toString('base64') },
      ] }, 30_000);
    }
    if (!ambiguous) {
      const seedResult = retryOnly ? await prompt(seed) : await api(`${ref}/prompt`, 200, {
        cwd, text: seed, attachments: [inlineImageFixture()],
      });
      assert.equal(seedResult.accepted, true);
      await until('normal saved Chat reply', async () => await writer() === 'idle' &&
        text(messages(readFileSync(path, 'utf8')).at(-1)?.content) === reply);
      assert.deepEqual(calls, [seed]);
      if (!retryOnly) assert.equal(seedHadImage, true, 'the above-1 MiB JPEG reaches the model inline');
      if (!retryOnly) {
        const beforeTree = lastInput();
        await until('clock advances past Tree baseline', () => Date.now() > (beforeTree ?? 0));
        assert.equal((await command(200, '/tree')).type, 'tree');
        assert.equal(lastInput(), beforeTree, 'read-only Tree does not advance the idle input clock');
      }
    }
    if (ambiguous) {
      for (let turn = 0; turn < 2; turn++) {
        assert.equal((await prompt(seed)).accepted, true);
        await until('two saved branches can be distinguished', async () => await writer() === 'idle' &&
          messages(readFileSync(path, 'utf8')).filter(message => message.role === 'assistant').length === turn + 1);
      }
      const entries = readFileSync(path, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
      const firstReply = entries.find(entry => entry.type === 'message' && entry.message.role === 'assistant');
      const diskTail = entries.at(-1).id;
      await until('Chat reports the latest branch before navigation', () => chat().leaf === diskTail);
      await api(`${ref}/tree/navigate`, 200, { cwd, targetId: firstReply.id, expectedLeafId: diskTail, summary: { mode: 'none' } });
      await until('Chat selects an older branch without changing the disk tail', () => chat().leaf === firstReply.id);
      assert.equal(JSON.parse(readFileSync(path, 'utf8').trimEnd().split('\n').at(-1)).id, diskTail);
      losePromptAcknowledgment = true;
    } else {
      failProjectRead = true;
      await api('/api/projects', 503);
      failProjectRead = false;
      failMetadataWrites = true;
      await api(`${ref}/unread/acknowledge`, 503, { cwd, catalogId: 'fixture', throughCompletionOrder: 1 });
      await api(`${ref}/notifications/dismiss`, 503, { cwd, daemonInstanceId: 'fixture', notificationId: 'fixture' });
      failMetadataWrites = false;
    }
    const saved = readFileSync(path, 'utf8');
    const requestId = randomUUID();
    assert.equal((await prompt(held, ambiguous ? 503 : 200)).accepted, ambiguous ? undefined : true);
    await until('accepted native input hook is parked', () => existsSync(parked));
    assert.equal(readFileSync(parked, 'utf8'), id);
    const status = await api(`${ref}/status?${query}`);
    assert.equal(status.sessionId, id);
    assert.equal(status.persisted, true);
    assert.deepEqual([status.isStreaming, status.isCompacting, status.isBashRunning, status.pendingMessageCount,
      status.pendingDialogs?.length ?? 0], [false, false, false, 0, 0], 'ordinary status looks idle during a real input hook');
    assert.equal(await writer(), 'busy');

    // Only the real switch may stop and transfer the writer.
    await api('/_switch', 202, { generation, requestId, target: 'terminal' });
    if (ambiguous) {
      // Leave the input hook parked. An unacknowledged prompt must not force
      // the user to finish it before switching, or be replayed in Code.
      const ticket = await until('Code opens after the owned Chat services exit', () => {
        const current = owner();
        return current.phase === 'opening' && current.target === 'terminal' && current.terminalTicket && current;
      }, 35_000);
      assert.equal(ticket.requestId, requestId);
      assert.deepEqual(ticket.binding, identity(source));
      await assert.rejects(nativeFetch(`${stock}/api/sessiond/health`, { signal: AbortSignal.timeout(2000) }));
      assert.equal(readFileSync(path, 'utf8'), saved);
      assert.deepEqual(calls, [seed, seed]);
      const savedLeaf = JSON.parse(saved.trimEnd().split('\n').at(-1)).id;
      assert.notEqual(chat().leaf, savedLeaf);
      await reopenTerminal(cwd, ticket, { leaf: savedLeaf }, readSwitch, async (stdin, native) => {
        const state = await readSwitch();
        assert.equal(state.surface, 'terminal');
        assert.equal(state.resumedFromSavedBranch, true);
        stdin.write('\x04');
        await until('Code quits normally after forced Chat termination', () => terminal().instance === native.instance && terminal().quit === true);
      }, null);
      console.log('PI_WEB_HOST_AMBIGUOUS_DISPATCH_TERMINATED');
      return;
    }

    await until('automatic stock Abort and repeated held-work checks', () => aborts.length > 0 && busyChecks >= 2);
    assert.deepEqual(aborts[0], { aborted: true, body: { cwd }, parked: true });
    assert.equal((await readSwitch()).phase, 'stopping');
    assert.equal(owner().terminalTicket, undefined, 'never grant Terminal a ticket while Chat still owns work');
    assert.equal(stop, undefined);
    assert.notEqual(chat().released, true);
    assert.equal((await health()).activeSessions, 1);
    assert.deepEqual(calls, [seed], 'the parked request has not reached the model');
    await prompt('New prompt after the switch fence', 409);
    const beforeFencedCommand = lastInput();
    await command(409, '/codeflare-fixture fenced');
    assert.equal(lastInput(), beforeFencedCommand);
    await upload(409, [attachment(Buffer.from('fenced'))], { folder: 'fenced-attachment' });
    assert.equal(existsSync(join(cwd, 'fenced-attachment')), false);

    writeFileSync(resume, '');
    const ticket = await until('Terminal ticket after native Chat release', () => {
      const current = owner();
      return current.terminalTicket && current;
    }, 20_000);
    assert.equal(ticket.phase, 'opening');
    assert.equal(ticket.requestId, requestId);
    assert.equal(ticket.target, 'terminal');
    assert.equal(stop?.stopped, true, 'stock itself must acknowledge writer close');
    assert.equal(stop.beforeStop.terminalTicket, undefined);
    assert.ok(aborts.some(attempt => !attempt.parked && attempt.aborted), 'native Abort must stop the turn as it becomes cancellable');
    const released = chat();
    assert.equal(released.released, true);
    assert.equal(released.releaseReady, requestId);
    for (const key of ['pid', 'startTime', 'instance']) assert.equal(released[key], source[key]);
    assert.deepEqual(identity(released), identity(source));
    assert.deepEqual(ticket.binding, identity(released));
    assert.equal((await health()).activeSessions, 0);
    assert.equal(await writer(), 'not-hosted', 'read-only catalog must not reacquire the writer');
    assert.equal(readFileSync(join(home, '.codeflare/classic/sessions', `cf-${sessionId}`, 'agent-session-id'), 'utf8'), `${id}\n`);
    const transcript = readFileSync(path, 'utf8');
    const inode = statSync(path).ino;
    assert.ok(transcript.startsWith(saved), 'release preserves the previous transcript bytes');

    const { leaf, expectedCalls } = await reopenTerminal(cwd, ticket, released, readSwitch, async (stdin, native) => {
      const state = await readSwitch();
      assert.equal(state.surface, 'terminal');
      assert.equal(state.resumedFromSavedBranch, undefined, 'metadata failures must not force Chat termination');
      const settled = await nativeFetch(`${origin}${prefix}/_switch?generation=${generation}`, { headers: {
        'x-forwarded-host': new URL(origin).host, 'x-forwarded-proto': 'http', 'x-codeflare-pi-generation': String(generation),
      }, signal: AbortSignal.timeout(8000) });
      assert.equal(settled.status, 200);
      assert.match(settled.headers.get('x-codeflare-pi-mode-receipt') ?? '', /"surface":"terminal"/);
      const receipt = JSON.parse(settled.headers.get('x-codeflare-pi-mode-receipt'));
      assert.equal(receipt.generation, generation);
      assert.ok(Number.isSafeInteger(receipt.sequence) && receipt.sequence > 0);
      assert.equal((await settled.json()).phase, 'complete');
      assert.equal(statSync(path).ino, inode);
      assert.ok(readFileSync(path, 'utf8').startsWith(transcript));
      assert.deepEqual(readdirSync(dirname(path)).filter(file => file.endsWith('.jsonl')), [basename(path)]);
      assert.ok(calls.length === 1 || calls.length === 2 && calls[1] === held, 'no new prompt or replay on Terminal');
      await api(`${ref}/transcript-snapshot?${query}`, 409);
      assert.equal((await health()).activeSessions, 0, 'stale Chat cannot reopen the transcript');

      // REQ-AGENT-272 AC2/AC3/AC6: drive the same live TUI, with no manual Abort or quit.
      const expectedCalls = [...calls, nativePrompt];
      stdin.write(`\x1b[200~${nativePrompt}\x1b[201~\r`);
      await until('native Terminal turn is parked at the model', () => nativeStream === 'parked' && terminal().idle === false);
      nativePid = native.pid;
      const returnId = randomUUID();
      await api('/_switch', 202, { generation, requestId: returnId, target: 'chat' });
      const opening = await until('Chat target opens after Terminal release', async () => {
        const state = await readSwitch();
        assert.ok(!['failed', 'uncertain'].includes(state.phase), `Terminal → Chat switch: ${state.phase}`);
        return state.chatUrl && state;
      }, 20_000);
      assert.deepEqual([opening.phase, opening.requestId], ['opening', returnId]);
      assert.notEqual(opening.chatUrl, chatUrl);
      assert.equal(new URL(opening.chatUrl, origin).searchParams.get('session'), id);
      assert.notEqual(processAtChatOpen, undefined, 'observe the first Host Chat open request');
      const fields = processAtChatOpen.slice(processAtChatOpen.lastIndexOf(')') + 2).split(' ');
      assert.ok(fields[0] === 'Z' || fields[19] !== native.startTime, 'the exact CLI must exit before Host opens Chat');
      await until('native Abort disconnects the parked stream', () => nativeStream === 'closed');
      const ended = terminal();
      for (const key of ['pid', 'startTime', 'instance', 'ticket']) assert.equal(ended[key], native[key]);
      assert.deepEqual([ended.released, ended.releaseReady, ended.idle], [true, returnId, true]);
      assert.deepEqual(identity(ended), { id, cwd, path });
      assert.ok(ended.leaf, 'the interrupted turn has a saved branch');
      assert.equal(messages(readFileSync(path, 'utf8')).at(-1)?.stopReason, 'aborted');
      return { leaf: ended.leaf, expectedCalls };
    });
    assert.equal((await health()).activeSessions, 0, 'Chat has not acquired a writer before the snapshot');
    const returned = await snapshot();
    assert.equal(returned.status.sessionId, id);
    assert.equal(returned.partial, null);
    const history = returned.page.messages.map(message => text(message.content));
    assert.ok(history.includes(reply) && history.includes(nativePrompt), 'Chat shows the saved Terminal branch');
    await until('return to Chat completes', async () => {
      const state = await readSwitch();
      return state.phase === 'complete' && state.surface === 'chat';
    });
    const reopened = chat();
    assert.deepEqual({ ...identity(reopened), leaf: reopened.leaf }, { id, cwd, path, leaf });
    assert.equal(statSync(path).ino, inode);
    assert.ok(readFileSync(path, 'utf8').startsWith(transcript));
    assert.deepEqual(calls, expectedCalls, 'Chat must not replay the interrupted Terminal turn');
    console.log('PI_WEB_HOST_HANDOFF_OK');
    if (mode !== 'handoff') await qualifyRetry(expectedCalls, ticket.terminalTicket, reopened);
    else await qualifyHistory();

    async function verifyPrivateInputAndPaging(retiredApp) {
      const plugin = manifest.plugins.find(({ id }) => id === 'private-input');
      assert.ok(plugin?.backendRevision, 'Private input must be available to the stock browser');
      const { project: projectId, workspace: workspaceId } = Object.fromEntries(params);
      const workspaceBackend = `/api/paired-plugin-backends/private-input/projects/${projectId}/workspaces/${workspaceId}`;
      const startCalls = calls.length;
      assert.equal((await api(`${ref}/prompt`, 200, { cwd, text: privatePrompt })).accepted, true);
      const privateInput = await until('stock private input tool persists a request', async () => {
        if (await writer() !== 'idle') return;
        return (await snapshot()).page.messages.find(message => message.toolName === 'request_private_input' && message.details?.privateInput)?.details.privateInput;
      });
      assert.equal(privateInput.destination, privateDestination);
      const latest = (await api(`${ref}/transcript-snapshot?${query}&limit=1`)).page;
      assert.equal(latest.messages.length, 1);
      const [toolResult] = latest.messages;
      assert.equal(toolResult.details?.privateInput?.requestId, privateInput.requestId);
      const previous = await api(`${ref}/messages?${query}&before=${latest.start}&limit=1`);
      assert.equal(previous.messages.length, 1);
      assert.equal(previous.total, latest.total);
      assert.equal(previous.start + previous.messages.length, latest.start, 'adjacent pages meet without overlap or gap');
      assert.ok(previous.messages[0].content.some(part => part.type === 'toolCall' && part.id === toolResult.toolCallId),
        'the two pages split the tool call and result from the same turn');
      assert.deepEqual((await api(`${ref}/transcript-snapshot?${query}&limit=1`)).page, latest,
        'same-conversation refresh restores the same bounded tail');
      const envelope = { revision: plugin.backendRevision, scope: 'workspace', projectId, workspaceId,
        input: { sessionId: id, requestId: privateInput.requestId } };
      const submission = { ...envelope, input: { ...envelope.input, confirmedDestination: privateDestination, secret } };
      const activityBeforeSave = lastInput();
      assert.equal((await api(`${workspaceBackend}/status`, 200, envelope)).record.status, 'waiting');
      const crossOrigin = await nativeFetch(`${origin}${activeApp}${workspaceBackend}/submit`, {
        method: 'POST', headers: { ...browserHeaders, 'Content-Type': 'application/json', Origin: 'https://other.invalid' },
        body: JSON.stringify(submission), signal: AbortSignal.timeout(8000),
      });
      assert.equal(crossOrigin.status, 409);
      await crossOrigin.body?.cancel();
      await request(origin, `${retiredApp}${workspaceBackend}/submit`, 409, submission, browserHeaders);
      await api(`${workspaceBackend}/submit`, 409, { ...submission, input: { ...submission.input, sessionId: randomUUID() } });
      await api(`${workspaceBackend}/submit?unexpected=1`, 409, submission);
      await api(`${workspaceBackend.replace(workspaceId, 'other')}/submit`, 409, submission);
      await api(`${workspaceBackend.replace('private-input', 'other')}/submit`, 409, submission);
      for (const invalid of ['', 'é'.repeat(32769)]) {
        const rejected = await api(`${workspaceBackend}/submit`, 400, { ...submission, input: { ...submission.input, secret: invalid } });
        assert.deepEqual(rejected, { error: 'Invalid Private input request' });
      }
      assert.equal(existsSync(privateDestination), false);
      assert.equal(lastInput(), activityBeforeSave, 'status and rejected requests do not refresh idle activity');
      const submitted = await api(`${workspaceBackend}/submit`, 200, submission);
      assert.equal(submitted.record.status, 'saved');
      assert.ok(lastInput() > activityBeforeSave, 'confirmed Save refreshes idle activity');
      assert.ok(!JSON.stringify(submitted).includes(secret), 'the reply must not expose the value');
      assert.ok(readFileSync(privateDestination, 'utf8') === secret, 'only the confirmed file contains the synthetic value');
      assert.equal(statSync(privateDestination).mode & 0o777, 0o600);
      await until('private input follow-up settles', async () => await writer() === 'idle' && calls.length >= startCalls + 2);
      const activityAfterSave = lastInput();
      const dispatch = http.request;
      let forwardedSubmit = false;
      http.request = (options, receive) => {
        if (options.port === PI_WEB_PORT && options.path === `${workspaceBackend}/submit`) forwardedSubmit = true;
        return dispatch(options, receive);
      };
      try {
        const historical = await api(`${workspaceBackend}/submit`, 200, submission);
        assert.equal(historical.record.status, 'saved');
      } finally { http.request = dispatch; }
      assert.equal(forwardedSubmit, false, 'a historical Save does not forward the value again');
      assert.equal(lastInput(), activityAfterSave, 'a historical saved result does not refresh idle activity');

      const originalBytes = 'synthetic file must survive';
      writeFileSync(collisionDestination, originalBytes, { flag: 'wx' });
      assert.equal((await api(`${ref}/prompt`, 200, { cwd, text: collisionPrompt })).accepted, true);
      const collision = await until('Private input request resolves an existing destination', async () => {
        if (await writer() !== 'idle') return;
        return (await snapshot()).page.messages.find(message => message.details?.privateInput?.destination === collisionDestination)?.details.privateInput;
      });
      const activityBeforeCollision = lastInput();
      const collided = await api(`${workspaceBackend}/submit`, 200, { ...envelope, input: {
        sessionId: id, requestId: collision.requestId, confirmedDestination: collisionDestination, secret,
      } });
      assert.equal(collided.record.status, 'failed');
      assert.equal(collided.record.failure, 'exists');
      assert.equal(readFileSync(collisionDestination, 'utf8'), originalBytes);
      assert.equal(lastInput(), activityBeforeCollision, 'a failed Save does not refresh idle activity');
      await until('collision follow-up settles', async () => await writer() === 'idle' && calls.length >= startCalls + 4);
      assert.deepEqual(calls.slice(startCalls), [privatePrompt, privateFollowUp, collisionPrompt, collisionFollowUp]);
      assert.equal(secretReachedModel, false, 'neither model request contains the value');
      assert.ok(!readFileSync(path, 'utf8').includes(secret), 'the transcript must not contain the value');
    }

    async function qualifySelectedChatHandover() {
      const { instance: selectedInstance, leaf } = chat();
      const saved = readFileSync(path, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
      const entries = new Map(saved.slice(1).map(row => [row.id, row]));
      let opening = Infinity;
      for (let row = entries.get(leaf); row; row = entries.get(row.parentId)) {
        if (row.type === 'message' && ['user', 'assistant'].includes(row.message.role)) {
          opening = Math.min(opening, Date.parse(row.timestamp));
        }
      }
      assert.ok(Number.isFinite(opening));
      const observed = await until('selected native Chat writer checks the handover mailbox before input', () =>
        nativeBaseline?.instance === selectedInstance ? nativeBaseline : undefined);
      assert.equal(observed.oldest, new Date(opening).toISOString());
      const addClone = (label, timestamp) => {
        const repo = join(cwd, label);
        mkdirSync(join(repo, 'transcript'), { recursive: true });
        const iso = new Date(timestamp).toISOString();
        const remote = [{ ...saved[0], timestamp: iso }, { type: 'message', timestamp: iso, id: randomUUID(), parentId: null,
          message: { role: 'user', content: 'Synthetic Git handover candidate', timestamp } }];
        writeFileSync(join(repo, 'transcript', basename(path)), remote.map(row => JSON.stringify(row)).join('\n') + '\n');
        const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', timeout: 5000 });
        git('init', '--template=');
        git('add', '--', 'transcript');
        git('-c', 'user.name=Handover Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture');
        handover.enqueue(repo);
        return repo;
      };
      // Neither committed candidate shares a message ID. The older one must
      // not open a dialog; the newer control proves that the mailbox was read.
      addClone('older-handover', opening - 60_000);
      const newer = addClone('newer-handover', opening + 60_000);
      const dialog = await until('selected Chat only offers the newer shared history', async () =>
        (await api(`${ref}/status?${query}`)).pendingDialogs?.find(item => item.title.startsWith('Replace the local transcript')));
      assert.equal(dialog.title, `Replace the local transcript with the version from ${newer} and resume it?`);
      assert.deepEqual(dialog.options, ['No', 'Yes']);
      assert.equal((await api(`${ref}/dialogs/answer`, 200, { cwd, dialogId: dialog.dialogId, value: 'No' })).result, 'closed');
    }

    async function qualifyHistory() {
      const original = activeApp;
      const staleEvents = connectEvents();
      await once(staleEvents, 'open', { signal: AbortSignal.timeout(6000) });
      const revoked = once(staleEvents, 'close', { signal: AbortSignal.timeout(20_000) });
      const newIntent = { action: 'new', generation, cwd };
      const selectIntent = targetId => ({ action: 'select', generation, cwd, id: targetId });
      const stale = (app, suffix, body) => request(origin, app + suffix, 409, body, browserHeaders);
      // A same-cwd native transcript from another Codeflare session is not a member.
      const foreignId = randomUUID();
      const foreign = join(dirname(path), `${basename(path).slice(0, -id.length - '.jsonl'.length)}${foreignId}.jsonl`);
      const header = JSON.parse(readFileSync(path, 'utf8').split('\n')[0]);
      writeFileSync(foreign, `${JSON.stringify({ ...header, id: foreignId })}\n`, { flag: 'wx' });
      assert.ok((await request(stock, `/api/sessions?${query}`)).some(row => row.id === foreignId));
      assert.ok(!(await api(`/api/sessions?${query}`)).some(row => row.id === foreignId));
      // The stock unread snapshot is machine-wide. Embedded Chat may see only its current row.
      for (const sessionId of [id, foreignId]) {
        await request(stock, `/api/sessions/${sessionId}/unread`, 200, { cwd });
      }
      // Simulate a populated stock catalog without creating unrelated transcripts.
      const previousRequest = http.request;
      http.request = (options, receive) => previousRequest(options, response => {
        if (options.port !== PI_WEB_PORT || options.path !== '/api/machines/local/sessions/unread') {
          receive(response);
          return;
        }
        void (async () => {
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          const catalog = JSON.parse(Buffer.concat(chunks));
          for (let i = 0; i < 40; i++) {
            catalog.sessions.push({ sessionId: randomUUID(), cwd: '/' + 'x'.repeat(30_000),
              completionOrder: 100 + i, completedAt: new Date().toISOString() });
          }
          const payload = JSON.stringify(catalog);
          assert.ok(Buffer.byteLength(payload) > 1024 * 1024);
          receive(Object.assign(Readable.from([payload]), { statusCode: response.statusCode, headers: response.headers }));
        })().catch(error => receive(Readable.from((async function* () { throw error; })())));
      });
      const unread = await api('/api/machines/local/sessions/unread').finally(() => { http.request = previousRequest; });
      assert.deepEqual(unread.sessions.map(row => ({ id: row.sessionId, cwd: row.cwd })), [{ id, cwd }]);
      const acknowledged = await api(`/api/machines/local/sessions/${id}/unread/acknowledge`, 200, {
        cwd, catalogId: unread.catalogId, throughCompletionOrder: unread.sessions[0].completionOrder,
      });
      assert.deepEqual(acknowledged.sessions, [], 'acknowledging the active row must not expose the foreign unread row');
      await api('/api/machines/local/sessions/unread?cwd=%2Fwrong', 409);
      // Unknown history and raw stock creation must not retire the source.
      await api('/_intent', 409, selectIntent(foreignId));
      await api('/_intent', 409, { ...newIntent, cwd: '/wrong' });
      await api('/api/machines/local/sessions', 409, { cwd, startupToken: randomUUID() });
      assert.equal((await readSwitch()).surface, 'chat');
      assert.equal((await health()).activeSessions, 1);
      rmSync(startupQuestionSeen, { force: true });
      rmSync(startupAnswer, { force: true });
      await api('/_intent', 204, selectIntent(id));
      const outgoingAttention = connectAttention(original);
      assert.deepEqual(await workflowFrame(outgoingAttention), { type: 'workflow-state', loop: 'paused', goal: 'none', todo: 'active' });
      const attentionRevoked = once(outgoingAttention, 'close', { signal: AbortSignal.timeout(20_000) });
      await api('/_intent', 202, newIntent);
      await Promise.all([revoked, attentionRevoked]);
      const opening = await until('explicit new Chat offers a different attachment', async () => {
        const state = await readSwitch();
        return state.phase === 'opening' && state.chatUrl && state;
      });
      assert.equal((await health()).activeSessions, 0, 'release precedes new writer attachment');
      const newId = new URL(opening.chatUrl, origin).searchParams.get('session');
      assert.notEqual(newId, id);
      const next = `/api/sessions/${newId}`;
      await stale(original, `${ref}/prompt`, { cwd, text: 'stale prompt' });
      await stale(original, '/api/machines/local/sessions/unread');
      await stale(original, '/_intent', newIntent);
      await api(`${ref}/transcript-snapshot?${query}`, 409);
      const fresh = api(`${next}/transcript-snapshot?${query}`, 200, undefined, 20_000);
      void fresh.catch(() => {});
      // If /status arrives before stock registers the startup session, it
      // joins the pending open and waits for the dialog this fixture must answer.
      await until('Host identifies the new native startup question', async () => (await readSwitch()).startupQuestion === true);
      const newQuestion = await until('new transcript keeps native startup question', async () => {
        const status = await api(`${next}/status?${query}`);
        return status.pendingDialogs?.find(dialog => dialog.title === startupQuestion);
      });
      await api(`${next}/prompt`, 409, { cwd, text: 'Do not pass the unsettled startup fence' });
      assert.equal((await api(`${next}/dialogs/answer`, 200, { cwd, dialogId: newQuestion.dialogId, value: true })).result, 'closed');
      const empty = await fresh;
      assert.equal(empty.status.sessionId, newId);
      assert.deepEqual(empty.page.messages, []);
      await until('new Chat commit', async () => (await readSwitch()).surface === 'chat' && runtime.ready);
      await assert.rejects(once(connectAttention(original), 'open'), /409/);
      const incomingAttention = connectAttention();
      try {
        assert.deepEqual(await workflowFrame(incomingAttention), { type: 'workflow-state', loop: 'paused', goal: 'none', todo: 'active' });
      } finally { incomingAttention.terminate(); }
      const bindingFile = join(home, '.codeflare/classic/sessions', `cf-${sessionId}`, 'agent-session-id');
      assert.equal(readFileSync(bindingFile, 'utf8'), `${newId}\n`);
      const rows = await api(`/api/sessions?${query}`);
      assert.deepEqual(rows.map(row => row.id).sort(), [id, newId].sort());
      const second = activeApp;
      await api('/_intent', 202, selectIntent(id));
      await until('saved Chat offers a third attachment', async () => {
        const state = await readSwitch();
        return state.phase === 'opening' && state.chatUrl;
      });
      assert.notEqual(activeApp, original);
      assert.notEqual(activeApp, second);
      assert.equal((await health()).activeSessions, 0);
      await stale(original, `${ref}/transcript-snapshot?${query}`);
      const retiredUrl = new URL(`${original}${ref}/events?${query}`, origin);
      retiredUrl.protocol = 'ws:';
      const rejectedEvents = new WebSocket(retiredUrl, { headers: browserHeaders, handshakeTimeout: 5000 });
      await assert.rejects(once(rejectedEvents, 'open', { signal: AbortSignal.timeout(6000) }), /409/);
      await stale(second, `${ref}/prompt`, { cwd, text: 'stale queued prompt' });
      const historical = await snapshot();
      assert.equal(historical.status.sessionId, id);
      assert.ok(historical.page.messages.some(message => text(message.content) === reply));
      await until('selected history commits', () => runtime.ready);
      await qualifySelectedChatHandover();
      assert.equal((await health()).activeSessions, 1);
      assert.equal(readFileSync(bindingFile, 'utf8'), `${id}\n`);
      assert.deepEqual(calls, expectedCalls, 'neither passive reads nor stale work replay a prompt');
      const forkPoint = (await command(200, '/tree')).tree.activeLeafId;
      assert.ok(forkPoint);
      let secretReachedLogs = false;
      const logMethods = ['log', 'info', 'warn', 'error'];
      const previousLogMethods = logMethods.map(method => console[method]);
      for (const [index, method] of logMethods.entries()) console[method] = (...args) => {
        if (args.some(arg => inspect(arg).includes(secret))) { secretReachedLogs = true; return; }
        previousLogMethods[index](...args);
      };
      try { await verifyPrivateInputAndPaging(original); }
      finally {
        for (const [index, method] of logMethods.entries()) console[method] = previousLogMethods[index];
        assert.equal(secretReachedLogs, false, 'the captured Host console output must not contain the value');
      }
      expectedCalls.push(privatePrompt, privateFollowUp, collisionPrompt, collisionFollowUp);
      const selectedBranchLeaf = (await command(200, '/tree')).tree.activeLeafId;
      assert.ok(selectedBranchLeaf && selectedBranchLeaf !== forkPoint);
      await api(`${ref}/tree/navigate`, 200, { cwd, targetId: forkPoint, expectedLeafId: selectedBranchLeaf, summary: { mode: 'none' } });
      await until('Chat returns to the shared branch point', () => chat().leaf === forkPoint);
      assert.equal((await prompt(seed)).accepted, true);
      const alternateLeaf = await until('alternate branch has a persisted reply', async () => {
        if (await writer() !== 'idle') return;
        const last = JSON.parse(readFileSync(path, 'utf8').trimEnd().split('\n').at(-1));
        if (last.id !== forkPoint && last.type === 'message' && text(last.message.content) === reply) return last.id;
      });
      await api(`${ref}/tree/navigate`, 200, { cwd, targetId: selectedBranchLeaf, expectedLeafId: alternateLeaf, summary: { mode: 'none' } });
      const activeWriter = await until('Chat selects the off-tail branch before Stop', () => {
        const report = chat();
        return report.leaf === selectedBranchLeaf && report.idle && report;
      });
      assert.equal(JSON.parse(readFileSync(path, 'utf8').trimEnd().split('\n').at(-1)).id, alternateLeaf,
        'the selected leaf is not the physical tail before release');
      expectedCalls.push(seed);
      await proxy.close();
      const selected = chat();
      assert.deepEqual(identity(selected), identity(activeWriter));
      assert.equal(selected.instance, activeWriter.instance);
      assert.equal(selected.released, true, 'graceful Stop proves retirement of the committed writer');
      const savedEntries = readFileSync(path, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(selected.leaf, savedEntries.at(-1).id, 'release receipt agrees with the persisted transcript tail');
      assert.equal(savedEntries.at(-1).parentId, selectedBranchLeaf, 'release persists a leaf on the chosen off-tail branch');
      assert.ok(savedEntries.some(entry => entry.type === 'message' && text(entry.message.content) === privateOutcomeMarker),
        'the persisted transcript contains the non-secret outcome marker');
      assert.equal(readFileSync(bindingFile, 'utf8'), `${id}\n`);
      let terminalPtyPid;
      async function restoredRuntime(surface, nextGeneration, exercise, expectedCloseError, recordInput = () => {}) {
        const nextRoot = join(home, `run-${nextGeneration}`);
        const nextRuntimeDir = join(nextRoot, 'pi-web');
        Object.assign(process.env, { CODEFLARE_RUNTIME_ROOT: nextRoot, CODEFLARE_PI_GENERATION: String(nextGeneration), CODEFLARE_PI_SURFACE: surface });
        const resumed = createPiWebRuntime({ sessionId, generation: nextGeneration, initialSurface: surface,
          terminalMode: 'classic', home, cwd, runtimeDir: nextRuntimeDir, terminalPtyPid: () => terminalPtyPid, profileRestored: () => true, cloneRestored: () => false });
        const resumedProxy = createPiWebProxy({ sessionId, runtime: resumed, recordInput });
        const server = createServer((req, res) => void resumedProxy.handle(req, res));
        const resumedOrigin = await listen(server);
        const boot = resumed.initialize();
        void boot.catch(() => {});
        const get = (url, expected = 200, body) => request(resumedOrigin, url, expected, body, {
          'x-forwarded-host': new URL(resumedOrigin).host, 'x-forwarded-proto': 'http', 'x-codeflare-pi-generation': String(nextGeneration),
        });
        try { await exercise(resumed, get, boot, nextRuntimeDir, resumedProxy); }
        finally {
          try {
            const retirement = resumedProxy.close();
            if (expectedCloseError) await assert.rejects(retirement, { message: expectedCloseError });
            else await retirement;
          } finally {
            await close(server);
            Object.assign(process.env, { CODEFLARE_RUNTIME_ROOT: runtimeRoot, CODEFLARE_PI_GENERATION: String(generation), CODEFLARE_PI_SURFACE: 'chat' });
          }
        }
      }
      await restoredRuntime('chat', generation + 1, async (resumed, get, boot, dir, resumedProxy) => {
        const url = await until('fresh generation restores exact Chat deep link', async () => {
          const state = resumed.status();
          if (state.phase === 'failed') await boot;
          return state.chatUrl;
        });
        const dest = new URL(url, origin);
        assert.equal(dest.searchParams.get('session'), id);
        await get(original + `${ref}/transcript-snapshot?${query}`, 409);
        const restored = await get(`${dest.pathname.slice(0, -1)}${ref}/transcript-snapshot?${query}`);
        assert.ok(restored.page.messages.some(message => text(message.content) === reply));
        await boot;
        // REQ-AGENT-311 AC5: this restored Host has no primary PTY. The same
        // attachment must still service native commands after a refused switch.
        const requestId = randomUUID();
        await get(`${prefix}/_switch`, 202, { generation: generation + 1, requestId, target: 'terminal' });
        const refused = await get(`${prefix}/_switch?generation=${generation + 1}`);
        assert.deepEqual(refused, { phase: 'failed', surface: 'chat', target: 'terminal', requestId, chatUrl: url });
        assert.equal(json(join(dir, 'owner.json')).terminalTicket, undefined);
        const restoredTree = await get(`${dest.pathname.slice(0, -1)}${ref}/commands/run`, 200, { cwd, text: '/tree' });
        assert.equal(restoredTree.type, 'tree');
        assert.equal(restoredTree.tree.activeLeafId, selected.leaf, 'fresh Chat restores the exact released leaf');
        assert.ok(restoredTree.tree.nodes.some(node => node.id === alternateLeaf), 'the sibling leaf remains in the same transcript');
        assert.ok(restoredTree.tree.activePathIds.includes(selectedBranchLeaf), 'the restored leaf descends from the chosen branch');
        assert.ok(!restoredTree.tree.activePathIds.includes(alternateLeaf), 'fresh Chat did not select the sibling branch');
        assert.equal(resumed.ready, true);
        const rows = await get(`${dest.pathname.slice(0, -1)}/api/sessions?${query}`);
        assert.deepEqual(rows.map(row => row.id).sort(), [id, newId].sort(), 'restored membership is session-scoped');
        await resumedProxy.close();
      });
      await restoredRuntime('terminal', generation + 2, async (resumed, _get, boot, dir, resumedProxy) => {
        await boot;
        const ticket = json(join(dir, 'owner.json'));
        assert.deepEqual(ticket.binding, identity(selected));
        await reopenTerminal(cwd, ticket, selected, async () => resumed.status(), async () => {
          await resumedProxy.close();
          const stopped = json(join(dir, 'terminal.json'));
          assert.equal(stopped.released, true);
          assert.deepEqual(identity(stopped), identity(selected));
        }, privateOutcomeMarker);
      });
      assert.deepEqual(calls, expectedCalls, 'Stop and exact Resume on either surface replay no work');
      const invalidReceiptActivity = createActivityTracker();
      async function verifyPrivateInputReceipts(resumed, call, boot, unexpectedStatus = false) {
        const chatUrl = await until('isolated Chat for invalid Save receipt', () => resumed.status().chatUrl);
        const { pathname, searchParams } = new URL(chatUrl, origin);
        await call(`${pathname.slice(0, -1)}${ref}/transcript-snapshot?${query}`);
        await boot;
        const projectId = searchParams.get('project'), workspaceId = searchParams.get('workspace');
        const backend = `/api/paired-plugin-backends/private-input/projects/${projectId}/workspaces/${workspaceId}`;
        const record = { sessionId: id, destination: privateDestination, purpose: 'Malformed receipt fixture' };
        let submits = 0;
        let replyFields;
        const dispatch = http.request;
        http.request = (options, receive) => {
          if (options.port !== PI_WEB_PORT || ![`${backend}/status`, `${backend}/submit`].includes(options.path)) {
            return dispatch(options, receive);
          }
          const submit = options.path.endsWith('/submit');
          if (submit) submits++;
          const req = new PassThrough();
          req.once('finish', () => receive(Object.assign(Readable.from([JSON.stringify(submit ? replyFields : {
            record: { ...record, requestId: replyFields.record.requestId, status: 'waiting' }, active: false,
          })]), { statusCode: submit && unexpectedStatus ? 409 : 200, headers: {} })));
          return req;
        };
        try {
          for (const [result, flags, expected, refreshesActivity] of unexpectedStatus ? [[{ status: 'saved' }, { delivered: false }, 503, false]] : [
            [{ status: 'saved' }, { delivered: false }, 200, true],
            [{ status: 'waiting' }, { unavailable: true }, 200, false],
            [{ status: 'saved' }, { active: true }, 200, false],
            [{ status: 'saved', failure: 'write_uncertain' }, { delivered: false }, 503, false],
            [{ status: 'waiting' }, {}, 503, false],
            [{}, {}, 503, false],
          ]) {
            const requestId = randomUUID();
            const before = submits;
            const activityBefore = invalidReceiptActivity.getActivityInfo(null).lastInputAt;
            if (refreshesActivity) await delay(2);
            replyFields = { record: { ...record, requestId, ...result }, ...flags };
            const base = `${pathname.slice(0, -1)}${backend}`;
            const envelope = { revision: 'synthetic-receipt', scope: 'workspace', projectId, workspaceId };
            const submitBody = { ...envelope, input: { sessionId: id, requestId, confirmedDestination: record.destination, secret } };
            const response = await call(`${base}/submit`, expected, submitBody);
            assert.deepEqual(response, expected === 200 ? replyFields : { error: 'Chat service unavailable' });
            assert.equal(submits, before + 1, 'each case dispatches exactly one Submit');
            if (unexpectedStatus) {
              const status = await call(`${base}/status`, 200, { ...envelope, input: { sessionId: id, requestId } });
              assert.deepEqual(status, { record: { ...record, requestId, status: 'waiting' }, active: false });
              await call(`${base}/submit`, 409, submitBody);
              assert.equal(submits, before + 1, 'an inactive waiting status cannot authorize a second upstream Submit');
            }
            const activityAfter = invalidReceiptActivity.getActivityInfo(null).lastInputAt;
            if (refreshesActivity) {
              assert.ok(activityAfter > activityBefore, 'a confirmed Save refreshes idle activity even without notification');
            } else assert.equal(activityAfter, activityBefore, 'a non-confirming receipt does not refresh idle activity');
          }
        } finally { http.request = dispatch; }
        // The helper now tries graceful Stop, which must not transfer an unconfirmed writer.
      }
      await restoredRuntime('chat', generation + 3, (resumed, call, boot) => verifyPrivateInputReceipts(resumed, call, boot),
        'Could not retire the Pi writer', invalidReceiptActivity.recordInput);
      // Isolate this case so malformed 2xx receipts cannot supply its fence.
      await restoredRuntime('chat', generation + 4, (resumed, call, boot) => verifyPrivateInputReceipts(resumed, call, boot, true),
        'Could not retire the Pi writer', invalidReceiptActivity.recordInput);
      const originalTranscript = readFileSync(path, 'utf8');
      const receivedMessage = 'Resume the transcript received from Git.';
      const receivedLeaf = 'a0b1c2d3';
      const makeReplacement = () => {
        assert.equal(messages(readFileSync(path, 'utf8')).at(-1)?.stopReason, 'aborted',
          'the native writer must finish persisting the interrupted turn before replacement');
        const stamp = new Date().toISOString();
        const stage = path + '.handover-fixture';
        writeFileSync(stage, [JSON.parse(originalTranscript.split('\n')[0]), {
          type: 'message', id: receivedLeaf, parentId: null, timestamp: stamp,
          message: { role: 'user', content: receivedMessage, timestamp: Date.now() },
        }].map(row => JSON.stringify(row)).join('\n') + '\n', { flag: 'wx' });
        renameSync(stage, path);
        return identity(selected);
      };
      try {
        await restoredRuntime('chat', generation + 5, async (resumed, call, boot, dir) => {
          const chatApp = () => new URL(resumed.status().chatUrl, origin).pathname.slice(0, -1);
          const suffix = `${ref}/transcript-snapshot?${query}`;
          await until('initial Chat attachment is available for Git handover', () => resumed.status().chatUrl);
          const oldApp = chatApp();
          await call(oldApp + suffix);
          await boot;
          assert.equal((await call(oldApp + `${ref}/prompt`, 200, { cwd, text: held })).accepted, true);
          await until('Git handover has a held Chat turn to interrupt', async () => {
            const status = await call(oldApp + `${ref}/status?${query}`);
            return status.isStreaming && calls.at(-1) === held;
          });
          const source = json(join(dir, 'chat.json'));
          assert.throws(() => resumed.rebindNativeTranscript({ ...source, instance: 'stale' }, makeReplacement), /writer changed/);
          const done = resumed.rebindNativeTranscript(source, async () => makeReplacement());
          await until('same-ID Git handover publishes the new Chat attachment', () => {
            return resumed.status().phase === 'opening' && resumed.status().chatUrl && chatApp() !== oldApp;
          });
          await call(oldApp + suffix, 409);
          const snapshot = await call(chatApp() + suffix);
          assert.equal(snapshot.status.sessionId, id);
          assert.ok(snapshot.page.messages.some(message => text(message.content) === receivedMessage));
          assert.equal((await done).phase, 'complete');
          assert.deepEqual(resumed.binding, identity(selected));
          assert.equal(calls.at(-1), held, 'imported history did not submit another model prompt');
        });
        writeFileSync(path, originalTranscript);
        await restoredRuntime('terminal', generation + 6, async (resumed, _get, boot, dir, resumedProxy) => {
          await boot;
          const ticket = json(join(dir, 'owner.json'));
          let done;
          await reopenTerminal(cwd, ticket, selected, async () => resumed.status(), async (stdin, native) => {
            nativeStream = undefined;
            stdin.write(`${nativePrompt}\r`);
            await until('Git handover has a held Terminal turn to interrupt', () => nativeStream === 'parked');
            done = resumed.rebindNativeTranscript(native, async () => makeReplacement());
            await until('approved Terminal Git handover retired its writer', () => {
              const next = json(join(dir, 'owner.json'));
              return next.phase === 'opening' && next.terminalTicket !== ticket.terminalTicket;
            });
          }, privateOutcomeMarker);
          assert.equal(nativeStream, 'closed');
          const next = json(join(dir, 'owner.json'));
          await reopenTerminal(cwd, next, { messageId: receivedLeaf }, async () => resumed.status(), async (_stdin, native) => {
            assert.deepEqual(identity(native), identity(selected));
            assert.equal((await done).phase, 'complete');
            await resumedProxy.close();
          }, receivedMessage);
          assert.equal(calls.at(-1), nativePrompt, 'Terminal import did not trigger a replay');
        });
      } finally { writeFileSync(path, originalTranscript); }
      console.log('PI_WEB_HOST_GIT_HANDOVER_WRITER_FENCE_OK');
      // Missing, ambiguous and mismatched exact bindings are unavailable on
      // either surface, even while the other history member is still on disk.
      const committed = readFileSync(path, 'utf8');
      const duplicate = join(dirname(path), `duplicate_${id}.jsonl`);
      let failedGeneration = generation + 7;
      async function verifyUnavailable() {
        const before = readdirSync(dirname(path));
        for (const surface of ['chat', 'terminal']) {
          await restoredRuntime(surface, failedGeneration++, async (resumed, _get, boot) => {
            await assert.rejects(boot, /Saved Pi transcript/);
            assert.equal(resumed.status().chatUrl, undefined);
            assert.equal(resumed.binding, undefined);
          }, 'Classic Pi ownership was not confirmed at shutdown');
        }
        assert.deepEqual(readdirSync(dirname(path)), before, 'Resume cannot seed a replacement');
      }
      writeFileSync(duplicate, committed, { flag: 'wx' });
      await verifyUnavailable();
      rmSync(duplicate);
      writeFileSync(path, `${JSON.stringify({ ...JSON.parse(committed.split('\n')[0]), cwd: '/different-workspace' })}\n`);
      await verifyUnavailable();
      rmSync(path);
      await verifyUnavailable();
      assert.equal(readFileSync(bindingFile, 'utf8'), `${id}\n`);
      writeFileSync(path, committed, { flag: 'wx' });
      await restoredRuntime('terminal', failedGeneration, async (resumed, _get, boot, dir, resumedProxy) => {
        await boot;
        const localId = randomUUID();
        const now = Date.now();
        const stamp = new Date(now).toISOString();
        const name = `${stamp.replace(/[:.]/g, '-')}_${localId}.jsonl`;
        const localPath = join(dirname(path), name);
        const localOnly = 'Later local work';
        const shared = [{ type: 'session', id: localId, cwd, version: 3, timestamp: stamp },
          { type: 'message', timestamp: stamp, id: 'df2be7b0', parentId: null,
            message: { role: 'user', content: 'Shared work', timestamp: now } }];
        const tracked = shared.map(row => JSON.stringify(row)).join('\n') + '\n';
        const bytes = tracked + JSON.stringify({ type: 'thinking_level_change', id: 'aa001122', parentId: 'df2be7b0',
          timestamp: stamp, thinkingLevel: 'off' }) + '\n' + JSON.stringify({ type: 'message', timestamp: new Date(now + 1).toISOString(),
          id: 'bca02111', parentId: 'aa001122', message: { role: 'user', content: localOnly, timestamp: now + 1 } }) + '\n';
        writeFileSync(localPath, bytes, { flag: 'wx' });
        const repo = join(cwd, 'local-winner');
        mkdirSync(join(repo, 'transcript'), { recursive: true });
        writeFileSync(join(repo, 'transcript', name), tracked);
        const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', timeout: 5000 });
        git('init', '--template=');
        git('add', '--', 'transcript');
        git('-c', 'user.name=Handover Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture');
        const before = [...calls];
        const files = readdirSync(dirname(path)).sort();
        const prepare = prepareNativeHandover(dirname(path), cwd, '/opt/codeflare/pi-agent/extensions/session-handover.ts');
        const mailbox = createPiWebTranscriptHandover(resumed, async (clone, active) => {
          await delay(1200); // Keep the offer pending past the ingress timeout.
          return prepare(clone, active);
        }, () => assert.fail('local resume failed'));
        let dropFirstReply = true;
        let dropReadyReply = true;
        const socket = listenForPiWebAttention(join(dirname(dir), 'pi-web-attention.sock'), () => undefined, () => {},
          async (request, peer) => {
            const result = await mailbox.request(request, peer);
            if (request.op === 'offer-clone' && dropFirstReply) { dropFirstReply = false; return; }
            if (request.op === 'offer-clone' && typeof result === 'string' && dropReadyReply) { dropReadyReply = false; return; }
            return result;
          });
        try {
          await once(socket, 'listening');
          const ticket = json(join(dir, 'owner.json'));
          await reopenTerminal(cwd, ticket, selected, async () => resumed.status(), async (stdin, native, output) => {
            assert.notEqual(native.id, localId);
            const fields = pid => readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
            const pid = Number(fields(native.pid)[1]);
            terminalPtyPid = Number(fields(pid)[3]);
            writeFileSync(join(dir, 'wrapper.json'), JSON.stringify({ generation: failedGeneration, pid, startTime: fields(pid)[19] }));
            const tickets = join(dir, 'terminal-tickets', String(failedGeneration));
            mkdirSync(tickets, { recursive: true });
            writeFileSync(join(tickets, ticket.terminalTicket), String(native.pid));
            mailbox.enqueue(repo);
            mailbox.terminalOpened();
            await until('Classic offers the saved local transcript', () => output().includes('Resume the saved local transcript'));
            stdin.write('\x1b[B');
            await delay(100);
            stdin.write('\r');
            await until('Yes releases the source for the local winner', () => resumed.status().phase === 'opening');
          }, privateOutcomeMarker, true);
          const next = json(join(dir, 'owner.json'));
          assert.deepEqual(next.binding, { id: localId, cwd, path: localPath });
          await reopenTerminal(cwd, next, { messageId: 'bca02111' }, async () => resumed.status(), async (_stdin, native) => {
            assert.equal(resumed.status().phase, 'complete');
            assert.equal(native.id, localId);
            assert.equal(readFileSync(bindingFile, 'utf8').trim(), localId);
            await resumedProxy.close();
          }, localOnly);
          assert.equal(readFileSync(localPath, 'utf8'), bytes);
          assert.deepEqual(readdirSync(dirname(path)).sort(), files);
          assert.deepEqual(calls, before, 'local resume must not replay a model request');
        } finally { await new Promise(resolve => socket.close(resolve)); }
      });
      console.log('PI_WEB_HOST_TRANSCRIPT_HISTORY_OK');
    }

    async function qualifyRetry(expectedCalls, previousTicket, reopened) {
      await api('/_switch', 202, { generation, requestId: randomUUID(), target: 'terminal' });
      const nextTicket = await until('native opening before Chat startup retry', () => {
        const current = owner();
        return current.phase === 'opening' && current.target === 'terminal' && current.terminalTicket &&
          current.terminalTicket !== previousTicket && current;
      });
      const retryId = randomUUID();
      await reopenTerminal(cwd, nextTicket, reopened, readSwitch, async stdin => {
        stdin.write(`\x1b[200~${handled}\x1b[201~\r`);
        await until('native input hook entered', () => existsSync(nativeParked));
        await api('/_switch', 202, { generation, requestId: retryId, target: 'chat' });
        await until('native preflight is fenced', async () => (await readSwitch()).phase === 'stopping');
        await delay(600);
        assert.equal((await readSwitch()).phase, 'stopping', 'a held native input cannot pass for idle');
        assert.notEqual(terminal().released, true);
        writeFileSync(nativeResume, '');
        await until('handled input allows the original switch to open Chat', async () => (await readSwitch()).chatUrl);
      });
      // Exercise a writer-opening read without a preceding transcript snapshot.
      const retryFrame = await nativeFetch(new URL((await readSwitch()).chatUrl, origin), { headers: browserHeaders });
      assert.equal(retryFrame.status, 200);
      await retryFrame.arrayBuffer();
      writeFileSync(holdWriterStartup, 'hold');
      const firstWriterRead = nativeFetch(`${origin}${activeApp}${ref}/messages?${query}`, {
        headers: browserHeaders, signal: AbortSignal.timeout(45_000),
      }).then(response => response.arrayBuffer()).catch(() => undefined);
      await until('messages request reached the held writer', () => existsSync(heldWriterStartup));
      await until('missing startup receipt reaches a retry-safe outcome', async () => {
        const state = await readSwitch();
        return state.phase === 'failed' && state.requestId === retryId && state.surface === null;
      }, 40_000);
      await assert.rejects(() => nativeFetch(`${stock}/api/sessiond/health`, { signal: AbortSignal.timeout(2000) }),
        'the previous stock service must be gone before retry');
      await firstWriterRead;
      rmSync(holdWriterStartup);
      await api('/_switch', 202, { generation, requestId: retryId, target: 'chat' });
      await until('same attempt offers Chat again', async () => (await readSwitch()).chatUrl);
      // An HTTP snapshot does not imply live delivery. Fail just the event
      // upgrade, then verify that a new snapshot can follow a successful join.
      refuseSessionEvents = true;
      const rejectedEvents = connectEvents();
      await assert.rejects(once(rejectedEvents, 'open', { signal: AbortSignal.timeout(6000) }), /503/);
      const readBrowserSnapshot = () => api(`/api/machines/local/sessions/${encodeURIComponent(id)}/transcript-snapshot?${query}`);
      const offlineSnapshot = await readBrowserSnapshot();
      assert.equal(offlineSnapshot.status.sessionId, id);
      refuseSessionEvents = false;
      const liveEvents = connectEvents();
      try {
        await once(liveEvents, 'open', { signal: AbortSignal.timeout(6000) });
        const catchUp = await readBrowserSnapshot();
        assert.equal(catchUp.status.sessionId, id);
        assert.ok(catchUp.seq >= offlineSnapshot.seq, 'catch-up must not regress the transcript watermark');
      } finally { liveEvents.terminate(); }
      await until('same attempt confirms a single recovered Chat writer', async () => {
        const state = await readSwitch();
        return state.phase === 'complete' && state.requestId === retryId && state.surface === 'chat';
      });
      assert.equal((await health()).activeSessions, 1);
      assert.deepEqual(calls, expectedCalls, 'handled input and startup retry never reach the model');
      console.log('PI_WEB_HOST_CHAT_STARTUP_RETRY_OK');

      const resumeReceipt = chat();
      // Model the retiring Herdr wrapper independently of its Pi child. The
      // qualification process keeps this registration live across the rapid return.
      const wrapperPath = join(runtimeDir, 'wrapper.json');
      const wrapperStat = readFileSync(`/proc/${process.pid}/stat`, 'utf8');
      writeFileSync(wrapperPath, JSON.stringify({ generation, pid: process.pid,
        startTime: wrapperStat.slice(wrapperStat.lastIndexOf(')') + 2).split(' ')[19], pane: 'classic' }));
      await api('/_switch', 202, { generation, requestId: randomUUID(), target: 'terminal' });
      const quitTicket = await until('native ticket before ordinary quit', () => {
        const current = owner();
        return current.phase === 'opening' && current.target === 'terminal' && current.terminalTicket !== nextTicket.terminalTicket && current;
      });
      await reopenTerminal(cwd, quitTicket, resumeReceipt, readSwitch, async (stdin, native) => {
        stdin.write('\x04');
        await until('ordinary quit carries exact native evidence', () => {
          const ended = terminal();
          return ended.instance === native.instance && ended.ticket === native.ticket && ended.quit === true;
        });
      });
      assert.equal((await readSwitch()).surface, 'terminal', 'ordinary quit does not open Chat by itself');
      await api('/_switch', 202, { generation, requestId: randomUUID(), target: 'chat' });
      await until('verified ordinary quit permits Chat to open the exact transcript', async () => (await readSwitch()).chatUrl);
      assert.equal((await snapshot()).status.sessionId, id);
      await until('post-quit Chat is the confirmed writer', async () => (await readSwitch()).surface === 'chat');
      assert.deepEqual(calls, expectedCalls);
      const rapidReturn = randomUUID();
      await api('/_switch', 202, { generation, requestId: rapidReturn, target: 'terminal' });
      await until('rapid return stays retryable while the old wrapper is retiring', async () => {
        const state = await readSwitch();
        assert.equal(owner().terminalTicket, quitTicket.terminalTicket, 'retiring wrapper must never receive a grant');
        return state.phase === 'failed' && state.requestId === rapidReturn;
      });
      assert.equal((await health()).activeSessions, 0);
      const postQuitRelease = chat();
      // Emulate rerunning the command printed in the original pane; the new
      // launcher registers the old quit ticket without another browser POST.
      writeFileSync(wrapperPath, JSON.stringify({ generation, pid: process.pid,
        startTime: wrapperStat.slice(wrapperStat.lastIndexOf(')') + 2).split(' ')[19], pane: 'classic',
        rearmTicket: quitTicket.terminalTicket }));
      const reopenedTicket = await until('post-quit registration resumes the original Code switch', () => {
        const state = owner();
        return state.phase === 'opening' && state.requestId === rapidReturn
          && state.terminalTicket !== quitTicket.terminalTicket && state;
      });
      await reopenTerminal(cwd, reopenedTicket, postQuitRelease, readSwitch, async (stdin, native) => {
        assert.equal((await readSwitch()).surface, 'terminal');
        stdin.write('\x04');
        await until('rearmed Code quits with its own receipt', () => terminal().instance === native.instance && terminal().quit === true);
      });
      await proxy.close();
      console.log('PI_WEB_HOST_NATIVE_QUIT_OK');
    }
  } catch (error) {
    qualificationFailure = error;
    throw error;
  } finally {
    restoreSpawn();
    startupEvents?.terminate();
    globalThis.fetch = nativeFetch;
    http.request = nativeHttpRequest;
    console.info = info;
    writeFileSync(resume, '');
    writeFileSync(nativeResume, '');
    const retire = proxy.close();
    try {
      await Promise.all([retire, close(server), close(modelServer), close(occupiedGateway),
        handoverSocket && new Promise(resolve => handoverSocket.close(resolve))]).catch(error => {
        if (qualificationFailure && qualificationFailure !== error) {
          throw new AggregateError([qualificationFailure, error], 'Host handoff and cleanup both failed');
        }
        throw error;
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

if (!retryOnly && (!phase || phase === 'secondary')) {
  await verifyInitialCodePrompt(false);
  await verifyInitialCodePrompt(true);
}
if (phase !== 'secondary') await qualify(false);
if (!retryOnly && (!phase || phase === 'secondary')) {
  await qualify(true);
  await qualify(false, true);
}
