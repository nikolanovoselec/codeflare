import assert from 'node:assert/strict';
import test from 'node:test';
import { clientFragment } from '../__fixtures__/pi-web-patches.mjs';
import { workflowResultRenderer } from '../../image/pi-web/codeflare-chrome/browser/status-bars.js';

// Feed the embedded activity projection the rows selected by Pi Web. The
// Chromium fixture exercises the real grouper and native disclosure controls.
function project(rows, embedded = true) {
  const tools = workflowResultRenderer(String.raw);
  const view = { toolRendererSelection: part => ({ renderer: tools.resolve(part.toolName, () => undefined) }) };
  return clientFragment('function H7(e,{messages:t,startIndex:n},r=new Set){};codeflareActivity(view,rows)', {
    rows, view, location: { pathname: embedded ? '/api/pi-web/example/' : '/' },
    Jl: () => 'session', z9: class { reconcile() { return []; } }, aC: index => String(index),
  });
}
const tool = index => ({ kind: 'group', startIndex: index, endIndex: index,
  messages: [{ index, message: { role: 'tool', entryId: 'id-' + index, parts: [{ type: 'toolExecution', toolName: 'read' }] } }] });
const message = (role, part = { type: 'text', text: 'notice' }) => ({ kind: 'message', message: { role, parts: [part] } });
const workflow = resultText => message('tool', { type: 'toolExecution', toolName: 'goal_complete', status: 'success', resultText });

test('REQ-AGENT-325 AC6: hidden notices keep a single live tail and preserve saved tool order', () => {
  const notice = message('system');
  const rows = [tool(10), notice, notice, tool(13), workflow('not completed'), tool(15), notice];
  assert.equal(project(structuredClone(rows), false).length, rows.length);
  for (const tail of [[], [message('assistant')]]) {
    const visible = project([...structuredClone(rows), ...tail]);
    const groups = visible.filter(row => row.kind === 'group');
    assert.equal(groups.length, 1);
    assert.deepEqual(Array.from(groups[0].messages, row => row.message.entryId), ['id-10', 'id-13', 'id-15']);
    assert.equal(groups[0].startIndex, 10);
    assert.equal(groups[0].endIndex, 15);
    assert.equal(visible.at(-1), tail[0] ?? groups[0]);
  }
});

test('REQ-AGENT-325 AC6: visible messages, confirmed outcomes and history summaries remain boundaries', () => {
  for (const row of [message('user'), message('assistant'), workflow('Goal complete: Ready'),
    message('tool', { type: 'toolExecution', toolName: 'other' })]) {
    const visible = project([tool(1), row, tool(3)]);
    assert.equal(visible.length, 3);
    assert.equal(visible[1], row);
  }
  for (const source of ['compaction', 'branch_summary']) {
    const summary = tool(3);
    summary.messages[0].message = { role: 'system', source, parts: [{ type: 'text', text: 'summary' }] };
    const rows = project([tool(1), message('system'), summary, message('system'), tool(5)]);
    assert.equal(rows.filter(row => row.kind === 'group').length, 3);
  }
});
