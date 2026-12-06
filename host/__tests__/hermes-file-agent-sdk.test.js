import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const sdkRoot = process.env.OPERATOR_INFERENCE_TEST_SDK_ROOT
  ?? '/opt/codeflare/npm-tools/node_modules/@earendil-works/pi-coding-agent';

function gatewayResponse(model, delta, reason = 'stop') {
  const chunk = (value, finish_reason) => ({ id: 'hermes-sdk-fixture', object: 'chat.completion.chunk',
    created: 0, model, choices: [{ index: 0, delta: value, finish_reason }] });
  return new Response([chunk({ role: 'assistant', ...delta }, null), chunk({}, reason)]
    .map(value => `data: ${JSON.stringify(value)}\n\n`).join('') + 'data: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } });
}

function nativeResponse(model) {
  const item = { id: 'msg_fixture', type: 'message', status: 'completed', role: 'assistant',
    content: [{ type: 'output_text', text: 'fixture reply', annotations: [] }] };
  const events = [
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', model, output: [item] } },
  ];
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
}

for (const native of [false, true]) {
  test(`pinned Pi SDK can retain one isolated file agent on the exact ${native ? 'native' : 'Gateway'} route`, { timeout: 5000 }, async t => {
    const sdk = await import(pathToFileURL(join(sdkRoot, 'dist/index.js')).href);
    const cwd = await mkdtemp(join(tmpdir(), 'hermes-file-sdk-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const authPath = join(cwd, 'auth.json');
    await writeFile(authPath, JSON.stringify({ openai: { type: 'api_key', key: 'synthetic-user-key' } }));
    const deadline = AbortSignal.timeout(4000);
    const stop = new AbortController();
    const signal = AbortSignal.any([deadline, stop.signal]);
    const runtime = await sdk.ModelRuntime.create({ authPath, modelsPath: null, allowModelNetwork: false, refreshOnCreate: false, signal });
    const provider = native ? 'openai' : 'codeflare-gateway';
    const id = native ? 'gpt-5.4' : 'cf-native-12345678-1234-4321-8432-123456789abc';
    if (!native) runtime.registerProvider(provider, { baseUrl: 'https://api.openai.com/v1', api: 'openai-completions',
      apiKey: 'codeflare-enterprise', models: [{ id, name: id, input: ['text'], reasoning: false,
        contextWindow: 128000, maxTokens: 16384, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
    const model = runtime.getModel(provider, id);
    assert.ok(model);
    const resourceLoader = {
      getExtensions: () => ({ extensions: [], errors: [], runtime: sdk.createExtensionRuntime() }),
      getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }),
      getThemes: () => ({ themes: [] }), getAgentsFiles: () => ({ agentsFiles: [] }),
      getSystemPrompt: () => 'Edit only the staged memory file.', getSystemPromptSource: () => undefined,
      getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {},
    };
    let staged = 'prior entry';
    const { session } = await sdk.createAgentSession({ cwd, agentDir: cwd, model, modelRuntime: runtime,
      thinkingLevel: 'off', resourceLoader, sessionManager: sdk.SessionManager.inMemory(cwd),
      settingsManager: sdk.SettingsManager.inMemory({ cacheWarming: 'off', retry: { enabled: false },
        compaction: { enabled: false, keepRecentTokens: 100 } }),
      tools: ['stage_edit'], customTools: [{ name: 'stage_edit', label: 'Stage edit', description: 'Append one fixture entry.',
        parameters: { type: 'object', properties: { entry: { type: 'string' } }, required: ['entry'], additionalProperties: false },
        async execute(_id, { entry }) {
          signal.throwIfAborted();
          staged += `\n§\n${entry}`;
          return { content: [{ type: 'text', text: 'staged' }] };
        } }],
    });
    const abort = () => { void session.abort(); };
    signal.addEventListener('abort', abort, { once: true });
    t.after(() => { signal.removeEventListener('abort', abort); session.dispose(); });
    const wires = [];
    let onWaiting;
    const waiting = new Promise(resolve => { onWaiting = resolve; });
    let cancelObserved = false;
    let cancelDuringCompaction = false;
    session.agent.streamFunction = (selected, context, options) => {
      assert.equal(selected.provider, provider);
      assert.equal(selected.id, id);
      return runtime.streamSimple(model, context, { ...options, signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal,
        transport: 'sse', maxRetries: 0,
        ...(!native && { apiKey: 'codeflare-enterprise', headers: { 'x-codeflare-exact-model': '1' } }),
        async fetch(input, init) {
          const request = new Request(input, { ...init, redirect: 'error' });
          const body = await request.json();
          assert.equal(request.url, native ? 'https://api.openai.com/v1/responses' : 'https://api.openai.com/v1/chat/completions');
          assert.equal(request.headers.get('authorization'), `Bearer ${native ? 'synthetic-user-key' : 'codeflare-enterprise'}`);
          assert.equal(request.headers.get('x-codeflare-exact-model'), native ? null : '1');
          assert.equal(body.model, id);
          const wire = JSON.stringify(body);
          wires.push(wire);
          assert.doesNotMatch(wire, /synthetic-user-key|codeflare-enterprise/);
          if (cancelDuringCompaction) {
            onWaiting();
            await new Promise((_, reject) => {
              const cancel = () => { cancelObserved = true; reject(request.signal.reason); };
              if (request.signal.aborted) cancel();
              else request.signal.addEventListener('abort', cancel, { once: true });
            });
          }
          if (wires.length === 1) {
            assert.deepEqual(body.tools.map(tool => tool.function?.name ?? tool.name), ['stage_edit']);
          }
          if (!native && wires.length === 1) {
            return gatewayResponse(id, { tool_calls: [{ index: 0, id: 'call_stage_fixture', type: 'function',
              function: { name: 'stage_edit', arguments: JSON.stringify({ entry: 'new entry' }) } }] }, 'tool_calls');
          }
          return native ? nativeResponse(id) : gatewayResponse(id, { content: 'fixture reply' });
        },
      });
    };
    await session.prompt(`original evidence ${'durable detail '.repeat(400)}`);
    if (!native) assert.equal(staged, 'prior entry\n§\nnew entry');
    await session.prompt(`repair instruction ${'durable detail '.repeat(400)}`);
    assert.ok(wires.some(wire => wire.includes('original evidence') && wire.includes('repair instruction')),
      'the same session presents the original inputs and follow-up together');
    const before = wires.length;
    assert.equal((await session.compact()).summary, 'fixture reply');
    assert.ok(wires.length > before, 'compaction used the same guarded inference transport');
    await session.prompt(`additional evidence ${'durable detail '.repeat(400)}`);
    await session.prompt(`another repair ${'durable detail '.repeat(400)}`);
    cancelDuringCompaction = true;
    const saved = session.sessionManager.getLeafId();
    const current = assert.rejects(session.compact());
    await Promise.race([waiting, current.then(() => assert.fail('compaction settled before cancellation test'))]);
    stop.abort();
    await current;
    assert.equal(cancelObserved, true);
    assert.equal(session.sessionManager.getLeafId(), saved, 'cancellation cannot commit a fallback summary');
  });
}

test('the shutdown file agent edits the assigned stage and resumes on the same guarded Gateway route', async t => {
  const { openHermesFileAgent } = await import('../src/hermes-shutdown-inference.ts');
  const directory = await mkdtemp(join(tmpdir(), 'hermes-file-agent-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const model = 'cf-native-12345678-1234-4321-8432-123456789abc';
  const edits = [];
  let requested = false;
  let sawRepair = false;
  const agent = await openHermesFileAgent({ sdkRoot, directory, agentDir: directory, file: 'global/USER.md',
    master: 'Keep existing preferences.', changes: ['Prefer kilometres.'], edit: (...args) => edits.push(args),
    allowPersonalPiProviders: false, gateway: { model, contextWindow: 128000 }, signal: AbortSignal.timeout(3000),
    async send(input, init) {
      const request = new Request(input, init);
      assert.equal(request.headers.get('x-codeflare-exact-model'), '1');
      assert.equal(request.headers.get('authorization'), 'Bearer codeflare-enterprise');
      const body = await request.json();
      assert.equal(body.model, model);
      assert.deepEqual(body.tools.map(tool => tool.function.name), ['stage_edit']);
      const messages = JSON.stringify(body.messages);
      if (messages.includes('Repair the staged file')) {
        assert.match(messages, /Keep existing preferences/);
        assert.match(messages, /Use the exact new preference/);
        sawRepair = true;
      }
      if (requested) return gatewayResponse(model, { content: 'changed' });
      requested = true;
      return gatewayResponse(model, { tool_calls: [{ index: 0, id: 'call_stage_fixture', type: 'function',
        function: { name: 'stage_edit', arguments: JSON.stringify({ before: null, after: 'Prefer kilometres.' }) } }] }, 'tool_calls');
    },
  });
  try {
    await agent.run();
    assert.deepEqual(edits, [[null, 'Prefer kilometres.']]);
    await agent.run('Use the exact new preference');
    assert.equal(sawRepair, true);
  } finally { agent.close(); }
});
