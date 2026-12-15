import { it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTranscriptBinding, piTranscriptId, transcriptAgent } from '../src/transcript-binding.ts';

const source = { home: '/home/user', cwd: '/home/user/workspace', sessionId: 'session01', mode: 'herdr', agent: 'pi' };
const directory = '.pi/agent/sessions/--home-user-workspace--';
const file = '2026-12-13T23-37-23-111Z_native_01.jsonl';
const path = `/home/user/${directory}/${file}`;
const ref = { source: 'herdr:pi', agent: 'pi', kind: 'path', value: path };
const snapshot = (...refs) => JSON.stringify({ version: 3, workspaces: [{ tabs: refs.map(agent_session => ({ panes: { '11': { agent_session } } })) }] });
const binding = (data, agent = 'pi') => resolveTranscriptBinding({ ...source, agent }, async key =>
  key === '.codeflare/herdr/sessions/cf-session01/session.json' ? data : undefined);

it('REQ-SESSION-248: Herdr resolves the unique official workspace registration, not a focused or newest pane', async () => {
  assert.deepEqual(await binding(snapshot(ref)), { directory, file });
  const id = 'a1000000-0000-4000-8000-000000000001';
  assert.deepEqual(await binding(snapshot({ agent: 'claude', source: 'herdr:claude', kind: 'id', value: id }), 'claude'),
    { directory: '.claude/projects/-home-user-workspace', file: `${id}.jsonl` });
  for (const data of [snapshot(ref, ref), snapshot({ ...ref, source: 'custom' }), snapshot({ ...ref, kind: 'id' }),
    snapshot({ ...ref, value: path.replace(file, `tasks/${file}`) }), snapshot({ ...ref, value: path.replace('workspace', 'other') }),
    snapshot({ ...ref, value: `${path}.conflict` }), snapshot({ ...ref, value: path.replace(file, `../${file}`) }),
    snapshot({ ...ref, value: path.replace(file, 'a.conflict_native.jsonl') }), snapshot({ ...ref, agent: 'claude' })]) {
    assert.equal(await binding(data), undefined);
  }
});

it('REQ-SESSION-248: Classic and managed Herdr match the entire native Pi ID, never its suffix', async () => {
  for (const mode of ['classic', 'herdr']) {
    assert.deepEqual(await resolveTranscriptBinding({ ...source, mode }, async key =>
      key === `.codeflare/${mode}/sessions/cf-session01/agent-session-id` ? 'native_01\n' : undefined), { directory, piId: 'native_01' });
  }
  assert.equal(piTranscriptId(file), 'native_01');
  assert.equal(piTranscriptId(`tasks/${file}`), undefined);
  assert.equal(piTranscriptId(`${file}.conflict`), undefined);
});

it('REQ-SESSION-248: only a single configured launcher can own a transcript', () => {
  const pi = { id: '1', command: 'pi' };
  assert.equal(transcriptAgent([pi]), 'pi');
  assert.equal(transcriptAgent([{ id: '1', command: 'claude --dangerously-skip-permissions' }]), 'claude');
  assert.equal(transcriptAgent([{ ...pi, id: '2' }]), undefined);
  assert.equal(transcriptAgent([{ ...pi, command: 'pi --session other' }]), undefined);
  assert.equal(transcriptAgent([pi, pi]), undefined);
});
