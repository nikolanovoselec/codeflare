import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { withQuestionnaireDeadline } from '../../scripts/rpiv-question-timeout.mjs';
import { clientFragment } from '../__fixtures__/pi-web-patches.mjs';

// Run the emitted live/reload, card selection and Lit update paths together.
// A tiny template sink returns the rendered rows. The mounted browser checks
// actual focus, keyboard geometry, countdowns and transcript position.
function fixture({ embedded = true, reduced = false } = {}) {
  const field = (row, key) => row[key];
  const dismissed = [], signals = [];
  const client = clientFragment([
    'function Kf(e){let t=[];for(let n of e){let e=Zf(n);t.push(...e)}return gp(t).filter(e=>e.parts.length>0)}',
    'function Zf(e){if(L(e,`role`)===`custom`&&Cp(e,`display`)===!1)return[];if(Array.isArray(e.parts))return [e];',
    'let t=L(e,`role`),n=sp(t),r=Sp(e,`content`),i=cp(r,e),a=L(e,`customType`);return []}',
    ...['ym', 'Gm'].map(name => 'function ' + name + '(e,t){let n=Mm(t);if(n!==void 0)return Em(e,n,!0);let r=Zf(t);return [...e,...r]}'),
    'class View extends Base {',
    '  update(e){let t=e.get(`messageStart`),n=e.has(`sessionId`);super.update(e)}updated(e){e.has(`loadingMore`)}',
    '  renderOpen(e){let t=0;return codeflareQuestion}',
    '  render(){return l2(this.closedDialogs,e=>e.dialog.dialogId,e=>l`${e.dialog.dialogId}`)}',
    '}',
    '({ replay:Zf, history:Kf, end:ym, append:Gm, view:new View() })',
  ].join('\n'), {
    location: { pathname: embedded ? '/api/pi-web/fixture/' : '/' }, matchMedia: () => ({ matches: reduced }),
    L: field, Cp: field, Sp: field, sp: x => x, cp: () => [], gp: rows => rows, Mm: () => undefined,
    Jf: (row, entry) => ({ ...row, entryId: entry.entryId }), l2: (rows, key, render) => rows.map(render), l: (_, id) => id,
    Event, Base: class {
      pendingDialogs = []; closedDialogs = []; messages = [];
      renderRoot = { querySelector: () => null };
      dispatchEvent(event) { signals.push(event.type); }
      onDismissClosedDialog(id) { dismissed.push(id); this.closedDialogs = this.closedDialogs.filter(item => item.dialog.dialogId !== id); }
      update() {}
    },
  });
  const { view } = client;
  const change = fields => {
    const changed = new Map(Object.keys(fields).map(key => [key, view[key]]));
    Object.assign(view, fields);
    view.update(changed);
    const cards = Array.from(view.render());
    view.updated(changed);
    return cards;
  };
  return { ...client, change, dismissed, signals };
}
const question = 'Which color?';
const input = { dialogId: 'type', kind: 'input', title: question, codeflareQuestionId: 'q' };
const choice = { ...input, dialogId: 'pick', kind: 'select', options: ['1. Red', '2. Type something.'] };
const closed = (dialog, reason = 'answered') => ({ dialog, reason, answer: 'Blue' });
const details = { cancelled: false, codeflareDialogIds: ['q'], answers: [
  { question, kind: 'custom', answer: 'Blue *sky*', automatic: true },
  { question: 'Extras?', kind: 'multi', selected: [], answer: null },
] };
const direct = { role: 'toolResult', toolName: 'ask_user_question', toolCallId: 'call', details };
const nested = { role: 'custom', entryId: 'nested', customType: 'codeflare-questionnaire-result', details };

for (const reduced of [false, true]) test(`REQ-AGENT-297 AC4: typed answer replaces choices and retires before transcript confirmation, reduced=${reduced}`, () => {
  const h = fixture({ reduced });
  const unrelated = closed({ dialogId: 'ordinary', kind: 'input' });
  h.change({ pendingDialogs: [choice] });
  assert.deepEqual(h.change({ pendingDialogs: [input], closedDialogs: [unrelated, { ...closed(choice), answer: choice.options[1] }] }), ['ordinary']);
  assert.equal(h.view.renderOpen(input).question, question);
  assert.deepEqual(h.change({ pendingDialogs: [], closedDialogs: [unrelated, closed(input)] }), ['ordinary']);
  assert.deepEqual(h.dismissed, ['pick', 'type']);
  assert.deepEqual(h.change({ messages: [{ codeflareDialogIds: ['unrelated'] }] }), ['ordinary']);
  const messages = h.end([], direct);
  assert.deepEqual(h.change({ messages }), ['ordinary'], 'no stale answer card on the first confirmed render');
  assert.deepEqual(h.change({ messages: h.append(messages, direct), pendingDialogs: [{ ...choice, dialogId: 'next' }] }), ['ordinary']);
  assert.deepEqual(h.dismissed, ['pick', 'type']);
  assert.equal(h.view.pendingDialogs[0].dialogId, 'next');
});

test('REQ-AGENT-297 AC6: direct and nested live and replayed results stay singular with provenance and no Events inside', () => {
  const h = fixture();
  for (const result of [direct, nested]) {
    const rows = h.append(h.end([], result), structuredClone(result));
    assert.equal(rows.length, 1);
    assert.deepEqual(rows, h.replay(structuredClone(result)));
    assert.equal(rows[0].parts.length, 1);
    assert.equal(rows[0].parts[0].type, 'text');
    assert.equal(rows[0].parts[0].text, '### Questionnaire\n\nWhich color?  \n*Automatic answer:* Blue \\*sky\\*\n\nExtras?  \n*Answer:* No options selected');
  }
  for (const result of [{ ...direct, isError: true }, { ...nested, display: false }, { ...direct, details: { ...details, cancelled: true } }]) {
    assert.equal(h.end([], result).length, 0);
    assert.equal(h.replay(result).length, 0);
  }
});

test('REQ-AGENT-297 AC4: a delayed closed card still recognizes the answer after a history prepend', () => {
  const h = fixture();
  // The pinned page projection retains the parts and known row identity,
  // but does not forward arbitrary fields on the message envelope.
  const messages = h.replay(nested).map(({ role, entryId, parts }) => ({ role, entryId, parts }));
  h.change({ messages });
  assert.deepEqual(h.change({ closedDialogs: [closed(input)] }), []);
  assert.deepEqual(h.dismissed, ['type']);
});

test('REQ-AGENT-297 AC7: only confirmed browser cancellation retires; review, timeout and standalone retain controls', () => {
  const h = fixture();
  const review = { kind: 'select', dialogId: 'review', title: 'Review completion is missing for example.\nReason: no completion.', options: ['Launch review'] };
  const cancel = { ...closed(input, 'cancelled'), codeflareBrowserCancelled: true };
  const outcomes = [cancel, closed(review), closed({ ...input, dialogId: 'expiry' }, 'timeout'), closed({ ...input, dialogId: 'abort' }, 'cancelled')];
  assert.deepEqual(h.change({ closedDialogs: outcomes }), ['review', 'expiry', 'abort']);
  assert.match(h.view.renderOpen(review).support, /example\nReason: no completion/);
  assert.deepEqual(h.dismissed, ['type']);
  const stock = fixture({ embedded: false });
  assert.deepEqual(stock.change({ closedDialogs: outcomes, messages: h.replay(direct) }), ['type', 'review', 'expiry', 'abort']);
  assert.equal(stock.replay(direct).length, 0);
});

test('REQ-AGENT-297 AC4: late acknowledgements cannot retire the next question or a non-questionnaire dialog', () => {
  const h = fixture();
  const next = { ...input, dialogId: 'other', codeflareQuestionId: 'q2' };
  const ordinary = { ...input, kind: 'confirm', dialogId: 'ordinary' };
  assert.deepEqual(h.change({ closedDialogs: [closed(input)], pendingDialogs: [next] }), []);
  assert.deepEqual(h.change({ messages: [{ codeflareDialogIds: ['q'], parts: [{ type: 'text', text: 'Not an answer' }] }] }), []);
  assert.deepEqual(h.change({ messages: h.end([], direct), closedDialogs: [closed(ordinary)] }), ['ordinary']);
  assert.equal(h.view.pendingDialogs[0], next);
  assert.deepEqual(h.change({ pendingDialogs: [], closedDialogs: [closed(ordinary), closed(next)] }), ['ordinary']);
  assert.deepEqual(h.dismissed, ['type', 'other']);
});

test('REQ-AGENT-324 AC1: direct and nested duplicates use correlation, not answer text', () => {
  const h = fixture();
  for (const result of [{ ...direct, toolCallId: undefined }, { ...nested, entryId: undefined }]) {
    const first = h.end([], result);
    const replay = h.append(first, structuredClone(result));
    assert.equal(replay.length, 1);
    const distinct = h.append(replay, { ...result, details: { ...details, codeflareDialogIds: ['different'] } });
    assert.equal(distinct.length, 2);
    assert.equal(distinct[0].parts[0].text, distinct[1].parts[0].text);
  }
});

test('REQ-AGENT-297 AC6: full replay and prepend show one answer per correlation, never per text', () => {
  const h = fixture();
  const independent = { ...nested, entryId: 'other', details: { ...details, codeflareDialogIds: ['other'] } };
  const prompt = { role: 'user', parts: [{ type: 'text', text: question }] };
  for (const [first, repeated] of [[direct, nested], [nested, { ...nested, entryId: 'copy' }],
    [direct, { ...direct, details: { ...details, codeflareDialogIds: [] } }]]) {
    const live = h.append(h.append(h.end([], first), repeated), independent);
    assert.equal(live.length, 2);
    const saved = h.history([first, prompt, repeated, independent]);
    assert.deepEqual(Array.from(saved), [live[0], prompt, live[1]]);
    const retained = h.history([repeated, independent]);
    const prepended = h.history([first, ...retained]);
    assert.equal(prepended.length, 2);
    assert.deepEqual(prepended[1], live[1]);
  }
  const plain = { ...nested, entryId: undefined, details: { ...details, codeflareDialogIds: [] } };
  assert.equal(h.history([plain, plain]).length, 2);
  const projected = h.history([direct]);
  assert.equal(fixture({ embedded: false }).history([...projected, ...projected]).length, 2);
});

test('REQ-AGENT-327: scrolling inside a long managed question keeps chat following; ordinary dialogs and short questions scroll normally', () => {
  const render = clientFragment([
    'function Zf(e){if(L(e,`role`)===`custom`&&Cp(e,`display`)===!1)return[];}',
    'e => l`<extension-dialog-card class="open-dialog-card"></extension-dialog-card>`',
  ].join('\n'), {
    location: { pathname: '/api/pi-web/fixture/' },
    l: (strings, ...values) => (type, target, delta = -40) => {
      let forwarded = true;
      const dispatch = (name, clientY) => {
        const listener = values[strings.findIndex(text => text.endsWith('@' + name + '='))];
        listener?.({ type: name, key: delta < 0 ? 'PageUp' : 'PageDown', deltaY: delta,
          touches: [{ clientY }], composedPath: () => [target], stopPropagation() { forwarded = false; } });
      };
      if (type === 'touchmove') dispatch('touchstart', 100);
      dispatch(type, 100 - delta);
      return forwarded;
    },
  });
  for (const type of ['wheel', 'touchmove', 'keydown']) {
    const area = { matches: () => true, clientHeight: 230, scrollHeight: 600, scrollTop: 140 };
    for (const dialog of [choice, input]) {
      const scroll = render(dialog);
      assert.equal(scroll(type, area), false);
      assert.equal(scroll(type, area, 40), false);
      assert.equal(scroll(type, { ...area, scrollTop: 0 }), true, type + ' reaches earlier history at the start');
      assert.equal(scroll(type, { ...area, scrollTop: 0 }, 40), false);
      assert.equal(scroll(type, { ...area, scrollTop: 370 }, 40), true, type + ' reaches later history at the end');
      assert.equal(scroll(type, { ...area, scrollTop: 370 }), false);
      assert.equal(scroll(type, { ...area, scrollHeight: 230, scrollTop: 0 }), true);
    }
    assert.equal(render({ ...choice, codeflareQuestionId: undefined })(type, area), true);
  }
});

test('REQ-AGENT-355: Goal replacement countdown describes acceptance instead of cancellation', () => {
  const render = clientFragment('function Zf(e){if(L(e,`role`)===`custom`&&Cp(e,`display`)===!1)return[];}\n' +
    '({renderOpen(e){let t="Auto-cancels in 4m 57s";return `${this.renderOpenBody(e)}`},renderOpenBody(e,t){return t}})',
    { location: { pathname: '/api/pi-web/session/' } });
  const goal = { ...choice, title: '[Goal] Replace the current goal?\n\nCurrent goal:\nOne\n\nNew goal:\nTwo',
    timeoutAt: '1970-01-01T00:04:58.000Z' };
  render.countdownNow = 1000;
  assert.equal(render.renderOpen(goal), 'Replaces goal in 4:57');
  assert.equal(render.renderOpen(choice), 'Auto-cancels in 4m 57s');
});

test('REQ-AGENT-327 AC4: custom input preserves the original question and authored multiline references', () => {
  const h = fixture();
  const references = ['1. A \nwith details', '2. B'];
  const suffix = '\n\nType your answer:';
  const title = [question, references.join('\n')].join('\n\n') + suffix;
  const codeflareQuestionDisplay = [0, 0, 0, suffix.length, 0, question.length, ...references.map(r => r.length)].join(',');
  const heading = h.view.renderOpen({ ...input, title, codeflareQuestionDisplay });
  assert.equal(heading.question, question);
  assert.deepEqual(Array.from(heading.references), references);
});

test('REQ-AGENT-287 AC1: empty history becoming ready and reopening signal the retained parent without a new message', () => {
  const h = fixture();
  const stock = fixture({ embedded: false });
  stock.change({ historyReady: true });
  assert.deepEqual(stock.signals, []);
  h.change({ historyReady: true });
  h.change({ closedDialogs: [] });
  h.change({ sessionId: 'reopened' });
  assert.deepEqual(h.signals, ['codeflare-transcript-readiness', 'codeflare-transcript-readiness']);
});

test('REQ-AGENT-297 AC7: interrupt Type something before the next field opens', async () => {
  const abort = new AbortController();
  const h = fixture();
  const result = await withQuestionnaireDeadline({ questions: [{ question }] }, abort.signal, async deadline => {
    const ui = deadline.dialogs({
      select() { h.change({ pendingDialogs: [choice] }); return choice.options.at(-1); },
      input() { throw Error('A cancelled handoff reopened the keyboard'); },
    });
    const answer = await ui.select(question, choice.options);
    assert.deepEqual(h.change({ pendingDialogs: [], closedDialogs: [{ ...closed(choice), answer }] }), []);
    abort.abort();
    assert.equal(await ui.input(question, ''), undefined);
    return { details: { cancelled: true, answers: [] } };
  });
  assert.deepEqual(h.dismissed, ['pick']);
  assert.equal(h.replay({ ...direct, ...result }).length, 0);
  assert.deepEqual(h.change({ pendingDialogs: [{ ...choice, dialogId: 'next' }] }), []);
  assert.equal(h.view.pendingDialogs[0].dialogId, 'next');
});

// Bare Host runners have the DOM but not Pi Web. In the image use the pinned
// scroll owner, projection, grouping and message fork as well. No app boot.
const dist = '/opt/codeflare/pi-web/node_modules/@jmfederico/pi-web/dist/';
const assets = dist + 'client/assets/';
const bundle = existsSync(assets) && readFileSync(assets + readdirSync(assets).find(name => /^main-.*\.js$/.test(name)), 'utf8');
function segment(start, end) {
  const i = bundle.indexOf(start), j = bundle.indexOf(end, i);
  if (i < 0 || j <= i) throw Error(`Review Pi Web fixture boundary ${start}`);
  return bundle.slice(i, j);
}

// Model the scrollport, not CSS. Mount the transformed Lit templates with a
// small DOM sink. The mounted browser fixture checks physical layout.
test('REQ-AGENT-327 AC4: paused choice → input → pending → confirmed; retained parent gets empty readiness', async t => {
  const local = new URL('../../preseed/agents/pi/node_modules/linkedom/esm/index.js', import.meta.url);
  const { parseHTML } = await import(existsSync(local) ? local.href : '/opt/codeflare/pi-agent/npm/node_modules/linkedom/esm/index.js');
  const { document, Event } = parseHTML('<html><body></body></html>');
  const viewport = document.body.appendChild(document.createElement('main'));
  // Linkedom exposes CSSOM and selector matching, but not computed layout.
  // Match the theme against each mounted card and the motion preference. The
  // browser smoke additionally measures frames, focus and scroll geometry.
  const sheet = document.createElement('style');
  sheet.textContent = readFileSync(new URL('../../image/pi-web/codeflare-chrome/browser/footer.css', import.meta.url), 'utf8');
  const motion = [];
  function checkPaint() {
    const card = viewport.querySelector('.open-card');
    const rules = Array.from(sheet.sheet.cssRules).flatMap(rule => rule.media ? Array.from(rule.cssRules) : [rule]);
    const paint = {};
    for (const rule of rules) {
      if (!rule.selectorText?.includes(':host(extension-dialog-card')) continue;
      const selector = rule.selectorText.split(/,\s*(?=:host\()/).filter(item => item.startsWith(':host(extension-dialog-card'))
        .map(item => item.slice(item.indexOf(')') + 1).trim()).join(',');
      if (!selector || /:focus|:hover/.test(selector) || !viewport.querySelector(selector)) continue;
      if (card.matches(selector)) Object.assign(paint, rule.style);
      if (rule.style.animation || rule.style.transition || Number(rule.style.opacity ?? 1) < 1) motion.push(selector);
    }
    assert.equal(paint['text-align'], 'right');
    assert.match(paint['border-right'], /var\(--codeflare-prompt-focus/);
    assert.deepEqual(motion, []);
  }
  const ready = [];
  document.addEventListener('codeflare-transcript-readiness', () => ready.push(view.sessionId));
  let inputListener, flow, top = 300, height = 1200;
  const frames = new Set();
  const scroller = {
    clientHeight: 400, get scrollHeight() { return height; }, get scrollTop() { return top; },
    set scrollTop(y) { top = Math.max(0, Math.min(height - 400, y)); },
    getBoundingClientRect: () => ({ top: 0, bottom: 400 }), querySelectorAll: () => [],
  };
  if (bundle) {
    const Native = runInNewContext(segment('var _9=`pi-web:chat-scroll:', ',B9=class{constructor(){this.previous=') + ';z9');
    flow = new Native({ getScroller: () => scroller, getScopeKey: () => 'fixture', getAnchors: () => [],
      getOpenForm: () => viewport.querySelector('form') ?? undefined, getBehaviors: () => ({ followTail: true }) },
    { request(fn) { frames.add(fn); return fn; }, cancel(fn) { frames.delete(fn); } });
  }
  const view = clientFragment([
    'function Zf(e){if(L(e,`role`)===`custom`&&Cp(e,`display`)===!1)return[];}',
    'new class extends Base {',
    'update(e){let t=e.get(`messageStart`),n=e.has(`sessionId`);super.update(e)}updated(e){e.has(`loadingMore`)}',
    'render(){return l`${l2(this.closedDialogs,e=>e.dialog.dialogId,e=>l`<button class="auto-dismiss">Dismiss</button>`)}',
    '${this.pendingDialogs.length?this.renderOpen(this.pendingDialogs[0]):null}`}',
    'renderOpen(e){let t=e.remaining;return l`<article class="ui-transcript-surface card open-card" aria-labelledby="extension-dialog-heading">',
    '<header class="card-header"><h2 id="extension-dialog-heading" dir="auto">${e.title}</h2></header>',
    '${t===void 0?null:l`<span class="ui-transcript-card-status header-status countdown">${t}</span>`}',
    '${this.renderOpenBody(e)}</article>`}',
    'renderOpenBody(e){return e.kind===`select`?this.renderSelectBody(e):e.kind===`input`?this.renderInputBody(e):this.renderConfirmBody(e)}',
    'renderSelectBody(e){return l`<div>${(e.options??[]).map(t=>l`<button>${t}</button>',
    '        `)}',
    '      </div>',
    '      <footer class="dialog-footer"></footer>`}',
    'renderInputBody(e){return l`<form class="dialog-input-form"><input class="dialog-input" type="text" name="dialog-answer"',
    '          @input=${e=>{this.changeInput(e)}}',
    '        />',
    '        <footer class="dialog-footer"><button>Send</button></footer></form>`}',
    'changeInput(e){this.draft=e.target.value}',
    '}',
  ].join('\n'), {
    Event, location: { pathname: '/api/pi-web/fixture/' }, l2: (rows, key, render) => rows.map(render),
    Base: class {
      pendingDialogs = []; closedDialogs = []; messages = []; sessionId = 'initial';
      renderRoot = viewport;
      animate(keyframes) { motion.push(keyframes); }
      dispatchEvent(event) { viewport.dispatchEvent(event); }
      update() { viewport.innerHTML = this.render(); }
      onDismissClosedDialog(id) { this.closedDialogs = this.closedDialogs.filter(item => item.dialog.dialogId !== id); }
    },
    l: (strings, ...values) => strings.reduce((html, piece, i) => {
      const value = values[i];
      if (typeof value === 'function') { inputListener = value; return html + piece + '""'; }
      return html + piece.replace('?data-codeflare-questionnaire=', 'data-codeflare-questionnaire=') + (Array.isArray(value) ? value.join('') : value ?? '');
    }, ''),
  });
  const change = fields => {
    const changed = new Map(Object.keys(fields).map(key => [key, view[key]]));
    const sessionChanged = changed.has('sessionId');
    flow?.beforeRender({ sessionChanged, prepend: false });
    Object.assign(view, fields);
    view.update(changed);
    height = 1200 + 80 * viewport.querySelectorAll('button, input, .countdown').length + 100 * view.messages.length;
    scroller.scrollTop = top;
    view.updated(changed);
    flow?.afterRender({ sessionChanged, contentChanged: true, openedForm: view.pendingDialogs.length ? 'dialog' : false });
    for (const fn of [...frames]) if (frames.delete(fn)) fn();
  };
  change({ historyReady: true });
  change({ sessionId: 'reopened' });
  assert.deepEqual(ready, ['initial', 'reopened']);
  if (flow) assert.equal(top, 800, 'following before the reader scrolls away');
  flow?.onUpIntent(); scroller.scrollTop = 300; flow?.onScroll();
  const paused = fields => { change(fields); assert.equal(top, 300, 'reading landmark'); };
  paused({ pendingDialogs: [{ ...choice, remaining: '3:22' }] });
  checkPaint();
  assert.equal(viewport.querySelector('footer .countdown').textContent, '3:22');
  assert.equal(viewport.querySelectorAll('button').length, 2);
  paused({ closedDialogs: [{ ...closed(choice), answer: choice.options[1] }], pendingDialogs: [] });
  assert.equal(viewport.children.length, 0);
  paused({ pendingDialogs: [{ ...input, remaining: '3:21' }] });
  checkPaint();
  const field = document.querySelector('input');
  assert.equal(document.querySelector('h2').textContent, question);
  assert.equal(document.querySelectorAll('.countdown').length, 1);
  assert.equal(document.querySelector('footer .countdown').textContent, '3:21');
  assert.equal(field.disabled, false);
  let focused = false;
  field.addEventListener('focus', () => { focused = true; });
  field.addEventListener('input', inputListener);
  field.focus();
  field.value = 'Custom draft';
  field.dispatchEvent(new Event('input'));
  assert.equal(focused, true);
  assert.equal(view.draft, 'Custom draft');
  paused({ pendingDialogs: [], closedDialogs: [closed(input)] });
  assert.equal(field.isConnected, false);
  assert.equal(viewport.querySelectorAll('.auto-dismiss').length, 0);
  assert.equal(view.closedDialogs.length, 0);
  paused({ messages: fixture().end([], direct) });
  assert.equal(viewport.children.length, 0);
  assert.equal(view.closedDialogs.length, 0);
  assert.equal(frames.size, 0);
  assert.deepEqual(motion, []);
  t.diagnostic(`Mounted CSSOM motion effects and view animations: ${motion.length}. Emitted lifecycle: ${view.update} ${view.updated}`.replace(/\s+/g, ' '));
  t.diagnostic(`Parent: ${ready.join(' → ')}; ${flow ? 'installed scroll controller' : 'modeled scrollport'}: 300 → ${top}; surviving controls ${viewport.children.length}`);
  // Label the measured sequence with its current manual and automated contract.
  const spec = readFileSync(new URL('../../sdd/spec/agents.md', import.meta.url), 'utf8').split('### REQ-AGENT-297:')[1]?.split('**Priority:**')[0];
  for (const line of spec?.split('\n') ?? []) if (/^[45]\. |^- Swap choices/.test(line)) t.diagnostic(line.split('<!--')[0].trim());
  const guide = readFileSync(new URL('../../documentation/lanes/terminal-and-ide.md', import.meta.url), 'utf8');
  for (const line of guide.split('\n')) if (line.startsWith('- Submit a typed answer.')) t.diagnostic(line.split('([')[0].trim());
});

if (bundle) test('REQ-AGENT-297 AC6: compare stock renderer inputs with grouped live, reopened and prepended answers', t => {
  // Reapply the working tree's projection rather than testing the image's
  // previous release. Keep stock matching, grouping, and part rendering.
  const stock = segment('function Gf(', 'var Ep={forkCancelled:')
    .replace('codeflareHistoryAnswers(gp(t).filter(e=>e.parts.length>0))', 'gp(t).filter(e=>e.parts.length>0)')
    .replace(/function codeflareReviewConsentParts[\s\S]*?(?=function Zf\()/, '')
    .replace('const questionnaire=codeflareQuestionnaireSummary(e);if(questionnaire)return [questionnaire];', '')
    + segment('function ym(', 'var eh=')
      .replace(/const summary=codeflareQuestionnaireSummary\(t\);[\s\S]*?(?=let n=Mm\(t\))/g, '')
    + segment('var D7=', 'function z7(')
    + segment('function J7(', 'function X7(')
      .replace(/function J7\(e,t,n,codeflareQuestionnaire\).*? \.imagesEnabled=/, 'function J7(e,t,n){return l`<formatted-text class="part" .imagesEnabled=')
      .replace(':J7(e,r,a,t.codeflareQuestionnaire)', ':J7(e,r,a)')
    + ';({ end:ym, append:Gm, replay:Kf, groups:M7, render:Y7 })';
  const context = { location: { pathname: '/api/pi-web/fixture/' }, l: (strings, ...values) => values };
  const original = runInNewContext(stock, context);
  // Bind the projection directly to the checkout, not the installed wrapper.
  // This partial executable omits unrelated markup; the packaged smoke
  // separately applies the complete fail-closed substitution guards.
  const source = readFileSync(new URL('../../image/pi-web/prepare-client.mjs', import.meta.url), 'utf8');
  const projection = source.slice(source.indexOf('const isQuestionnaire ='), source.indexOf('function patchPiWebNavigationDiagnostics'));
  const emit = runInNewContext(projection + ';patchPiWebQuestionnaire', {
    requireReviewedBinding() {},
    replaceReviewed: (text, changes) => changes.reduce((value, [from, to]) => value.replace(from, to), text),
  });
  const patched = runInNewContext(emit(stock), context);
  const server = readFileSync(dist + 'server/sessions/transcriptMessages.js', 'utf8').replaceAll('export function ', 'function ');
  const history = daemon => runInNewContext(server + '\nhistoryMessagesFromEntries', {
    process: { env: { CODEFLARE_PI_WEB_DAEMON: daemon ? '1' : '0' } },
  });
  const entries = [{ type: 'message', id: 'direct', message: direct },
    { type: 'custom', id: 'nested', customType: nested.customType, data: { ...details, codeflareDialogIds: ['second'] } },
    { type: 'custom_message', id: 'public', display: true, customType: 'example', content: 'visible' }];
  assert.deepEqual(Array.from(history(false)(entries), row => row.entryId), ['direct', 'public']);
  const [saved, recorded] = history(true)(entries);
  assert.equal(recorded.entryId, 'nested');
  const call = { role: 'assistant', parts: [{ type: 'toolCall', toolName: direct.toolName, toolCallId: direct.toolCallId }] };
  const initial = original.replay([call]);
  const stockTool = original.end(initial, saved);
  assert.equal(stockTool[0].parts[0].status, 'success');
  assert.equal(original.groups(stockTool, 0, () => true, () => true)[0].message.role, 'tool');
  const inspect = rows => {
    const groups = patched.groups(rows);
    const answers = groups.filter(row => row.kind === 'message' && row.message.role === 'assistant');
    assert.equal(answers.length, 2);
    assert.ok(groups.every(row => row.kind !== 'group' || row.messages.every(item => item.message.role === 'tool')));
    return answers.map(({ message }) => {
      assert.equal(message.parts.length, 1);
      const rendered = patched.render({ behaviors: {} }, message.parts[0], message, 0, 0);
      assert.equal(rendered[0], 'part codeflare-questionnaire');
      const body = rendered.at(-1);
      assert.match(body, /Which color\?[\s\S]+Automatic answer:[\s\S]+Blue[\s\S]+No options selected/);
      return [message.entryId, body];
    });
  };
  const live = patched.append(patched.append(patched.end(initial, direct), saved), recorded);
  const replay = patched.replay([call, saved, recorded]);
  const before = inspect(live);
  assert.deepEqual(inspect(replay), before);
  const duplicate = { ...recorded, entryId: 'correlated', details: saved.details };
  assert.deepEqual(inspect(patched.replay([call, saved, duplicate, recorded])), before);
  assert.deepEqual(inspect(patched.replay([call, saved, ...patched.replay([duplicate, recorded])])), before);
  assert.deepEqual(inspect(patched.replay([{ role: 'user', parts: [{ type: 'text', text: 'earlier' }] }, ...live])), before);
  const h = fixture();
  h.change({ messages: replay });
  assert.deepEqual(h.change({ closedDialogs: [closed(input)] }), []);
  t.diagnostic(`v5 standalone tool frame: ${stockTool[0].role}; nested entries without/with daemon: 0/1; grouped summaries live/reopened: ${before.length}/${inspect(replay).length}`);
});

test('REQ-AGENT-297 AC4: late answer receipts and live status gaps keep the successor question open', () => {
  const status = { sessionId: 'rain', isStreaming: true };
  const mount = (dialog, embedded = true) => clientFragment([
    'new class {',
    'state={selectedSession:{id:"rain"},pendingDialogs:[dialog]};getState(){return this.state}',
    'setState(patch){Object.assign(this.state,patch)}',
    'receipt(e){let n=e.outcome;this.applyStatus(e.sessionStatus)}',
    'live(status){this.pendingStatusBySession=new Map([[status.sessionId,status]]);let e=Array.from(this.pendingStatusBySession.values());this.pendingStatusBySession.clear();for(let t of e)this.applyStatus(t)}',
    'applyStatus(e){let t=this.getState(),n=t.selectedSession?.id===e.sessionId;this.setState({status:n?e:t.status,...n?{pendingDialogs:e.pendingDialogs??[]}:{}})}',
    '}',
  ].join('\n'), { dialog, location: { pathname: embedded ? '/api/pi-web/fixture/' : '/' } });
  for (const successor of [input, { ...choice, dialogId: 'next', codeflareQuestionId: 'second' }]) {
    const view = mount(successor);
    view.live(status);
    assert.equal(view.state.pendingDialogs[0], successor, 'an in-flight status must not remove the new control');
    view.receipt({ outcome: { dialogId: choice.dialogId }, sessionStatus: { ...status, messageCount: 9 } });
    assert.equal(view.state.pendingDialogs[0], successor, 'the previous HTTP answer must not erase the next question');
    assert.equal(view.state.status.messageCount, 9);
    view.applyStatus(status);
    assert.equal(view.state.pendingDialogs.length, 0, 'a full snapshot reconciles missing dialogs');
  }
  for (const view of [mount(input, false), mount({ ...input, codeflareQuestionId: undefined })]) {
    view.live(status);
    assert.equal(view.state.pendingDialogs.length, 0);
  }
  const view = mount(input);
  view.live({ ...status, sessionId: 'other' });
  assert.equal(view.state.pendingDialogs[0], input);
  view.live({ ...status, pendingDialogs: [choice] });
  assert.equal(view.state.pendingDialogs[0], choice);
  view.live({ ...status, isStreaming: false });
  assert.equal(view.state.pendingDialogs.length, 0, 'turn end clears the question');
  const closedView = mount(input);
  closedView.state.pendingDialogs = [];
  closedView.receipt({ outcome: { dialogId: input.dialogId }, sessionStatus: status });
  assert.equal(closedView.state.pendingDialogs.length, 0, 'a confirmed close stays closed');
});

test('REQ-AGENT-297 AC7: HTTP and live closure require boolean Cancel proof; expiry alone defaults', async t => {
  const decode = clientFragment([
    'new class {',
    'event(t){let n=t.reason,r=t.answer;return{type:`dialog.closed`,dialogId:ia(t,`dialogId`,128),reason:n,...r===void 0?{}:{answer:r}}}',
    'http(t){let n=t.reason,r=t.answer;return{dialogId:ia(t,`dialogId`,128),reason:n,...r===void 0?{}:{answer:r},askedAt:t.askedAt}}',
    'close(e){return this.applyClosedDialog(e.dialogId,e.reason,e.answer)}',
    'applyClosedDialog(e,t,n){let r=input;return{dialog:r,reason:t,...n===void 0?{}:{answer:n}}}',
    '}',
  ].join('\n'), { input, ia: (row, key) => row[key] });
  for (const channel of ['event', 'http']) {
    for (const proof of [true, false, undefined, 'true']) {
      const record = decode[channel]({ dialogId: input.dialogId, reason: 'cancelled', codeflareBrowserCancelled: proof });
      assert.deepEqual(fixture().change({ closedDialogs: [decode.close(record)] }), proof === true ? [] : ['type']);
    }
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answer = withQuestionnaireDeadline({ questions: [{ question, options: [{ label: 'Red' }] }] }, undefined,
    deadline => new Promise(resolve => deadline.start(() => resolve({ details: { cancelled: true, answers: [] } }))));
  t.mock.timers.tick(300_000);
  const result = await answer;
  assert.match(fixture().replay({ ...direct, ...result })[0].parts[0].text, /Automatic answer:\* Red/);
});
