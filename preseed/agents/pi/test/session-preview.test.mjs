import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Run against the prepared SDK and the actual CLI bundle, not an extracted algorithm.
const root = process.env.CODEFLARE_PI_PACKAGE_ROOT || dirname(dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))));
const stamp = '2026-12-31T12:00:00Z';
function history(pi, trimmed) {
  const header = { type: 'session', id: 'preview', version: pi.CURRENT_SESSION_VERSION, timestamp: stamp, cwd: '/tmp' };
  const rows = [header];
  function add(id, entry) {
    const parentId = rows.length > 1 ? rows.at(-1).id : trimmed ? 'missing-prefix' : null;
    rows.push({ id, parentId, timestamp: stamp, ...entry });
  }
  add('model', { type: 'model_change', provider: 'offline', modelId: 'original' });
  add('thinking', { type: 'thinking_level_change', thinkingLevel: 'high' });
  for (let i = 0; i < 2048; i++) add(`old-${i}`, { type: 'custom', customType: 'old', data: i });
  add('keep', { type: 'message', message: { role: 'user', content: 'retained', timestamp: 1 } });
  add('system', { type: 'message', message: { role: 'system', content: 'old instructions', timestamp: 2 } });
  add('first', { type: 'compaction', firstKeptEntryId: 'keep', summary: 'old', tokensBefore: 40 });
  add('last', { type: 'compaction', firstKeptEntryId: 'keep', summary: 'current', tokensBefore: 50 });
  return rows;
}

for (const entry of ['dist/index.js', 'dist/bundle/index.js']) {
  const pi = await import(pathToFileURL(join(root, entry)));
  test(`REQ-AGENT-361 AC6: active history stays exact across branch and session changes (${entry})`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-projection-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const sm = pi.SessionManager.inMemory(dir, undefined, history(pi, true));
    const check = () => {
      const entries = sm.getEntries();
      const leaf = sm.getLeafId();
      const expected = pi.buildSessionProjection(entries, leaf);
      assert.deepEqual(sm.buildSessionProjection(), expected);
      assert.deepEqual(sm.buildContextEntries(), pi.buildContextEntries(entries, leaf));
      const branch = sm.getBranch();
      assert.deepEqual(branch, leaf ? sm.getBranch(leaf) : []);
      branch.length = 0;
      sm.buildContextEntries().pop();
      const scratch = sm.buildSessionProjection();
      scratch.entries.pop();
      scratch.messages.length = 0;
      if (scratch.model) scratch.model.provider = 'caller';
      assert.deepEqual(sm.buildSessionProjection(), expected);
    };
    check();
    const edit = sm.appendContextEdit('keep', { content: 'corrected' });
    check();
    sm.appendThinkingLevelChange('low');
    sm.appendModelChange('offline', 'replacement');
    check();
    sm.branch('keep');
    sm.appendCustomEntry('goal-state', { active: true });
    check();
    sm.branch(edit);
    sm.appendCompaction('discard all', null, 100);
    check();
    sm.resetLeaf();
    check();
    sm.newSession();
    check();
    // Two files with identical ids and sizes must not share a projection.
    for (const value of ['one', 'two']) {
      const rows = history(pi, false);
      rows.at(-1).summary = value;
      const file = join(dir, `${value}.jsonl`);
      writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
      sm.setSessionFile(file);
      check();
      assert.equal(sm.buildContextEntries()[0].summary, value);
    }
  });

  for (const trimmed of [false, true]) {
    test(`REQ-AGENT-361 AC6: tool completion leaves summarized history cold (${entry}, trimmed=${trimmed})`, async t => {
      const cwd = mkdtempSync(join(tmpdir(), 'pi-boundary-'));
      t.after(() => rmSync(cwd, { recursive: true, force: true }));
      const rows = history(pi, trimmed);
      const sm = pi.SessionManager.inMemory(cwd, undefined, rows);
      const observed = [];
      let action = 'observe';
      const settingsManager = pi.SettingsManager.inMemory();
      const resourceLoader = new pi.DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager,
        noPromptTemplates: true, noSkills: true, noContextFiles: true, noThemes: true,
        extensionFactories: [api => {
          api.on('turn_end', event => {
            observed.push(event.context.contextMessages.at(-1).role);
            event.context.contextMessages.length = 0;
            if (action === 'append') sm.appendMessage({ role: 'user', content: 'during dispatch', timestamp: 5 });
            if (action === 'invalid') return { entries: [{ type: 'context_edit', targetId: 'absent', replacement: null }], continue: true };
            if (action === 'propose') return { entries: [{ type: 'custom_message', customType: 'followup', content: 'continue', display: false }], continue: true };
          });
          api.on('turn_end', event => { observed.push(event.context.contextMessages.at(-1)?.role); });
        }],
      });
      await resourceLoader.reload();
      const modelRuntime = await pi.ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: join(cwd, 'models.json'),
        modelsStorePath: join(cwd, 'models-store.json'), allowModelNetwork: false });
      const { session } = await pi.createAgentSession({ cwd, agentDir: cwd, settingsManager, resourceLoader,
        sessionManager: sm, modelRuntime, tools: [] });
      t.after(() => session.dispose());
      await session.bindExtensions({});
      const message = { role: 'assistant', content: [{ type: 'toolCall', id: 'a', name: 'read', arguments: {} }],
        api: 'openai-responses', provider: 'offline', model: 'test', stopReason: 'toolUse', timestamp: 3 };
      const result = { role: 'toolResult', toolCallId: 'a', toolName: 'read', isError: false, content: [{ type: 'text', text: 'ok' }], timestamp: 4 };
      sm.appendMessage(message);
      sm.appendMessage(result);
      const turn = { message, toolResults: [result] };
      const warm = sm.buildSessionProjection();
      // Make an already summarized entry cold. A second walk, copy/filter or
      // reindex of that prefix now fails deterministically, without a clock.
      const cold = rows[10];
      const original = Object.getOwnPropertyDescriptors(cold);
      for (const key of ['id', 'type', 'parentId']) Object.defineProperty(cold, key, {
        configurable: true, get() { throw new Error('summarized history reread during tool completion'); },
      });
      try {
        assert.equal(await session.agent.finishTurn(turn), undefined);
        assert.deepEqual(sm.buildSessionProjection(), warm);
      } finally { Object.defineProperties(cold, original); }
      assert.deepEqual(observed, ['toolResult', 'toolResult']);
      action = 'append';
      await session.agent.finishTurn(turn);
      assert.deepEqual(observed.slice(-2), ['toolResult', 'user']);
      action = 'invalid';
      const before = sm.getEntries();
      assert.equal(await session.agent.finishTurn(turn), undefined);
      assert.deepEqual(sm.getEntries(), before);
      action = 'propose';
      assert.deepEqual(await session.agent.finishTurn(turn), { action: 'continue' });
      assert.deepEqual(observed.slice(-2), ['user', 'custom']);
      assert.equal(sm.getEntries().filter(e => e.customType === 'followup').length, 1);
    });
  }
}
