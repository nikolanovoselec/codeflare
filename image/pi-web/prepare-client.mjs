// Apply Codeflare's narrow UI fixes to the locked stock client at build time.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('./node_modules/@jmfederico/pi-web/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
if (manifest.name !== '@jmfederico/pi-web' || manifest.version !== '1.202612.4') {
  throw new Error('Review the client patches against the new Pi Web artifact');
}
const assets = new URL('dist/client/assets/', root);
const assetNames = readdirSync(assets);
const mains = assetNames.filter(name => /^main-[\w-]+\.js$/.test(name));
if (mains.length !== 1) throw new Error('Expected one pinned Pi Web main asset');
const path = new URL(join(mains[0]), assets);
const label = 'codeflarePickerModelLabel';
const modelKey = 'function dw(e){return`${e.provider}/${e.id}`}';
const modelLabels = [
  [modelKey, `function ${label}(e){return e.provider===\`codeflare-gateway\`&&e.name||e.id||\`\`}${modelKey}`],
  ['model:e.id}):e.id}</span>', `model:${label}(e)}):${label}(e)}</span>`],
  ['this.renderDefaultPin(n,e.name??e.id,e.enabled)', `this.renderDefaultPin(n,e.provider===\`codeflare-gateway\`?${label}(e):e.name??e.id,e.enabled)`],
  ['model:r}):r},description:n', `model:${label}(e)}):${label}(e)},description:n`],
  ['let t=e.model?.id??pC.t(`noModel`),n=e.model?.provider', `let t=e.model?.provider===\`codeflare-gateway\`?${label}(e.model):e.model?.id??pC.t(\`noModel\`),n=e.model?.provider`],
];
// Some injected calls use stock helpers outside the replacement site. A
// minifier rename there must also fail preparation, not break the browser.
function requireReviewedBinding(source, binding) {
  if (source.split(binding).length !== 2) throw new Error(`Pinned Pi Web client source drift: ${binding}`);
}

function replaceReviewed(source, replacements) {
  if (replacements.every(([, changed]) => source.split(changed).length === 2)) return source;
  for (const [original, changed] of replacements) {
    if (source.includes(changed) || source.split(original).length !== 2) {
      throw new Error(`Pinned Pi Web client source drift: ${original}`);
    }
  }
  return replacements.reduce((result, [original, changed]) => result.replace(original, changed), source);
}

export function patchPiWebModelPicker(source) {
  return replaceReviewed(source, modelLabels);
}

export function patchPiWebUserText(source) {
  // On snapshot reconciliation a new entry ID changes intentKey. For already
  // rendered, unchanged user text, refresh sanitized Markdown before painting
  // rather than flashing the whitespace-preserving source. Preview work stays deferred.
  const boundary = 'this.preserveDeferredLayout=this.content===void 0||this.replacing||!e.has(`text`))}connectedCallback()';
  const next = 'this.preserveDeferredLayout=this.content===void 0||this.replacing||!e.has(`text`),'
    + 'e.has(`intentKey`)&&this.content!==void 0&&this.text===this.displayedText&&this.closest(`article.msg.user`)&&'
    + '(this.formatMarkdown(),this.phase===`preview`&&this.showMarkdown()))}connectedCallback()';
  return replaceReviewed(source, [[boundary, next]]);
}

export function patchPiWebReviewTriage(source) {
  // Stock projects custom messages as SYSTEM rows, which embedded Chat hides.
  // Stock already discards display:false and omits display on saved visible rows.
  const row = 'return[Gf({role:`system`,parts:[{type:`customMessage`,customType:a,content:r,';
  return replaceReviewed(source, [[row, row.replace('role:`system`',
    'role:a===`pr-boundary-triage-report`||a===`pr-boundary-triage-correction`?`assistant`:`system`')]]);
}

const isEmbeddedDialog = 'location.pathname.startsWith(`/api/pi-web/`)';
const isQuestionnaire = dialog => `(${dialog}.codeflareQuestionId&&(${dialog}.kind==='select'||${dialog}.kind==='input')||${dialog}.kind==='select'&&${dialog}.options?.at(-1)?.endsWith('. Type something.')||${dialog}.kind==='input'&&(${dialog}.title.endsWith('\\n\\nType your answer:')||${dialog}.placeholder==='1,3; custom answer'))`;

function patchPiWebQuestionnaire(source) {
  // Project the already-persisted result in Vibe; don't create another transcript entry.
  const embedded = 'location.pathname.startsWith(`/api/pi-web/`)';
  requireReviewedBinding(source, 'aria-label=${U9.t(`yourAnswer`)}');
  const projector = 'function Jf(e){if(L(e,`role`)===`custom`&&bp(e,`display`)===!1)return[];';
  const projection = 'let t=L(e,`role`),n=ip(t),r=yp(e,`content`),i=ap(r,e),a=L(e,`customType`);';
  const summary = String.raw`
    function codeflareReviewConsentParts(dialog) {
      if (dialog.kind !== 'select' || dialog.codeflareQuestionId) return null;
      const options = dialog.options ?? [];
      if (!(options.length === 1 && options[0] === 'Launch review' ||
            options.length === 2 && options[0] === 'Mark review complete' && options[1] === 'Launch review')) return null;
      const match = /^Review completion is missing for ([^\n]+)\.\n(Reason: [^\n]+)$/.exec(dialog.title);
      return match ? { question: 'How should Pi handle the missing review?', support: '\n' + match[1] + '\n' + match[2] } : null;
    }
    function codeflareQuestionnaireText(dialog, text, firstChoice = false) {
      if (!dialog.codeflareQuestionDisplay) return text;
      const [header, offset, length, suffix, previewOffset] = dialog.codeflareQuestionDisplay.split(',').map(Number);
      if (firstChoice) return text.slice(0, offset) + text.slice(offset + length);
      const marker = dialog.kind === 'select' ? previewOffset : offset;
      return marker && length
        ? text.slice(header, marker) + text.slice(marker + length, text.length - suffix)
        : text.slice(header, text.length - suffix);
    }
    function codeflareQuestionParts(dialog) {
      const title = dialog.title;
      if (!dialog.codeflareQuestionDisplay) return { question: title };
      const [header, offset, length, suffix, , questionEnd, ...referenceLengths] = dialog.codeflareQuestionDisplay.split(',').map(Number);
      const end = title.length - suffix;
      if (!(header < questionEnd && questionEnd <= end)) return { question: codeflareQuestionnaireText(dialog,title) };
      const question = title.slice(header, questionEnd);
      const support = codeflareQuestionnaireText(dialog,title).slice(question.length);
      if (dialog.kind !== 'input' || !suffix || !referenceLengths.length || !support.startsWith('\n\n')) return { question, support };
      const references = [];
      let start = questionEnd + 2;
      for (const [index, size] of referenceLengths.entries()) {
        const stop = start + size;
        if (!size || stop > end || (index < referenceLengths.length - 1 ? title[stop] !== '\n' : stop !== end)) return { question, support };
        const text = title.slice(start, stop);
        references.push(index === 0 && length && offset >= start && offset + length <= stop
          ? title.slice(start, offset) + title.slice(offset + length, stop) : text);
        start = stop + 1;
      }
      return { question, references };
    }
    function codeflareRetireCancelledQuestionnaire(outcome) {
      return ${embedded} && outcome.reason === 'cancelled' && outcome.codeflareBrowserCancelled === true
        && Boolean(outcome.dialog.codeflareQuestionId) && ['select', 'input'].includes(outcome.dialog.kind);
    }
    function codeflareRetireAnsweredChoice(outcome) {
      return ${embedded} && outcome.reason === 'answered' && outcome.dialog.kind === 'select' && Boolean(outcome.dialog.codeflareQuestionId);
    }
    function codeflareAcknowledgedOutcome(outcome, messages) {
      const token = ${embedded} && outcome.dialog.codeflareQuestionId;
      return token && outcome.reason === 'answered' && messages.some(row => row.codeflareDialogIds?.includes(token))
        ? {...outcome, codeflareAcknowledged:true} : outcome;
    }
    function codeflareQuestionnaireSummary(e) {
    const t=L(e,\`role\`),a=L(e,\`customType\`);
    if(${embedded}&&(t===\`toolResult\`&&L(e,\`toolName\`)===\`ask_user_question\`&&bp(e,\`isError\`)!==!0||t===\`custom\`&&a===\`codeflare-questionnaire-result\`)){
      const details=yp(e,\`details\`);
      if(details?.cancelled===false&&Array.isArray(details.answers)){
        const escape=text=>text.replace(/[\x00-\x1f]+/g,' ').replace(/[\\\x60*_{}\[\]()<>#+.!|~&$-]/g,char=>'\\'+char);
        const answers=details.answers.flatMap(row=>{
          if(typeof row?.question!=='string')return [];
          const selected=row.kind==='multi'&&Array.isArray(row.selected)?row.selected.filter(label=>typeof label==='string'):[];
          if(['option','custom','multi'].includes(row.kind)&&typeof row.answer==='string'&&row.answer.trim())selected.push(row.answer);
          const empty=row.kind==='multi'&&row.answer===null&&Array.isArray(row.selected)&&row.selected.length===0;
          if(!selected.length&&!empty)return [];
          return [escape(row.question).trimStart()+'  \n'+(row.automatic===true?'*Automatic answer:* ':'*Answer:* ')+(empty?'No options selected':selected.map(escape).join(', '))];
        });
        if(answers.length){
          const ids=Array.isArray(details.codeflareDialogIds)?details.codeflareDialogIds:[];
          const row=Gf({role:'assistant',codeflareDialogIds:ids,parts:[{type:'text',codeflareQuestionnaire:true,text:'### Questionnaire\n\n'+answers.join('\n\n')}]},e);
          const call=L(e,\`toolCallId\`);
          return t===\`toolResult\`&&call?{...row,entryId:'codeflare-questionnaire:'+call}:row;
        }
      }
    }
    }`.replaceAll('\\`', '`');
  const heading = '<h2 id="extension-dialog-heading" dir="auto">${e.title}</h2>';
  const questionnaire = isQuestionnaire('e');
  const managed = embedded + '&&e.codeflareQuestionId&&(e.kind===`select`||e.kind===`input`)';
  const styled = 'codeflareQuestion!==null';
  const namedHeading = '<h2 id="extension-dialog-heading" dir="auto">${' + styled
    + '?l`<span class="codeflare-question-text">${codeflareQuestion.question}</span>${codeflareQuestion.support?l`<span class="codeflare-question-support">${codeflareQuestion.support}</span>`:null}`:e.title}</h2>';
  const card = 'class="ui-transcript-surface card open-card" aria-labelledby="extension-dialog-heading"';
  const optionText = 'this.answerDialog(e,t)}}>${t}</button>';
  const countdown = '<span class="ui-transcript-card-status header-status countdown">${t}</span>';
  const body = 'renderOpenBody(e){return e.kind===`select`?this.renderSelectBody(e):e.kind===`input`?this.renderInputBody(e):this.renderConfirmBody(e)}';
  const selectFooter = '        `)}\n      </div>\n      <footer class="dialog-footer">';
  const inputFooter = '          @input=${e=>{this.changeInput(e)}}\n        />\n        <footer class="dialog-footer">';
  const footerCountdown = ' ${t===void 0?null:l`' + countdown + '`}';
  const openDialog = 'class="open-dialog-card"';
  const live = ['gm', 'Hm'].map(name => {
    const start = `function ${name}(e,t){let n=km(t);if(n!==void 0)return Cm(e,n,!0);let r=Jf(t)`;
    const summaryCheck = 'const summary=codeflareQuestionnaireSummary(t);if(summary)return summary.entryId&&e.some(row=>row.entryId===summary.entryId)?e:[...e,summary];';
    return [start, start.replace('{', '{' + summaryCheck)];
  });
  // Stock also renders ask-user context with this helper. Only the transcript
  // text branch has a part carrying the saved questionnaire marker.
  const part = 'function q7(e,t,n){return l`<formatted-text class="part"';
  const references = '\n          ${' + managed + '&&codeflareQuestion.references?l`<div class="codeflare-question-references">${codeflareQuestion.references.map(text=>l`<p dir="auto">${text}</p>`)}</div>`:null}';
  // Carry positive server acknowledgement through both the event and HTTP paths.
  const cancelProof = record => `...${record}.codeflareBrowserCancelled===!0?{codeflareBrowserCancelled:!0}:{},`;
  const cancelDecoders = [
    'type:`dialog.closed`,dialogId:na(t,`dialogId`,128),reason:n,',
    'dialogId:na(t,`dialogId`,128),reason:n,...r===void 0?{}:{answer:r},askedAt:',
  ];
  return replaceReviewed(source, [[projector, summary + projector],
    ...cancelDecoders.map(anchor => [anchor, anchor.replace('reason:n,', 'reason:n,' + cancelProof('t'))]),
    ...['r', 'n', 'a'].map(record => {
      const reason = `reason:${record}.reason,`;
      const anchor = `${reason}...${record}.answer`;
      return [anchor, anchor.replace(reason, reason + cancelProof(record))];
    }),
    ...['e', 't'].map(event => {
      const call = `this.applyClosedDialog(${event}.dialogId,${event}.reason,${event}.answer)`;
      return [call, call.slice(0, -1) + `,${event}.codeflareBrowserCancelled)`];
    }),
    ['applyClosedDialog(e,t,n){let r=', 'applyClosedDialog(e,t,n,codeflareBrowserCancelled){let r='],
    ['{dialog:r,reason:t,...n===void 0?{}:{answer:n}}',
      '{dialog:r,reason:t,...codeflareBrowserCancelled===!0?{codeflareBrowserCancelled:!0}:{},...n===void 0?{}:{answer:n}}'],
    [projection, projection + 'const questionnaire=codeflareQuestionnaireSummary(e);if(questionnaire)return [questionnaire];'],
    ...live, ['renderOpen(e){let t=', 'renderOpen(e){const codeflareQuestion=' + managed + '?codeflareQuestionParts(e):' + embedded + '?codeflareReviewConsentParts(e):null;let t='],
    [heading, namedHeading + references],
    [card, card + ' ?data-codeflare-questionnaire=${' + styled + '} ?data-codeflare-review-consent=${' + styled + '&&!(' + managed + ')}'],
    ['(e.options??[]).map(t=>l`', '(e.options??[]).map((t,index)=>l`'],
    [optionText, optionText.replace('>${t}', '>${' + managed + '&&index===0?codeflareQuestionnaireText(e,t,true):t}')],
    ['placeholder=${K5(e.placeholder)}', 'placeholder=${K5(' + managed + '&&!e.placeholder&&e.codeflareQuestionDisplay?.split(`,`)[3]>0?U9.t(`yourAnswer`):e.placeholder)}'],
    ['${t===void 0?null:l`' + countdown + '`}', '${t===void 0||' + styled + '?null:l`' + countdown + '`}'],
    ['${this.renderOpenBody(e)}', '${this.renderOpenBody(e,' + styled + '?t:void 0)}'],
    [body, body.replace('renderOpenBody(e)', 'renderOpenBody(e,t)').replace('renderSelectBody(e)', 'renderSelectBody(e,t)').replace('renderInputBody(e)', 'renderInputBody(e,t)')],
    ['renderSelectBody(e){', 'renderSelectBody(e,t){'], ['renderInputBody(e){', 'renderInputBody(e,t){'],
    [selectFooter, selectFooter + footerCountdown], [inputFooter, inputFooter + footerCountdown],
    ['c2(this.closedDialogs,e=>e.dialog.dialogId,e=>l`', 'c2(this.closedDialogs.filter(outcome=>!codeflareRetireAnsweredChoice(outcome)&&!codeflareRetireCancelledQuestionnaire(outcome)),e=>e.dialog.dialogId,e=>l`'],
    ['kind:n,title:na(t,`title`,On),...A(`message`,ra(t,`message`,On)),',
      'kind:n,title:na(t,`title`,On),...(typeof t.codeflareQuestionId===`string`&&/^[a-f0-9-]{36}$/.test(t.codeflareQuestionId)?{codeflareQuestionId:t.codeflareQuestionId,...(typeof t.codeflareQuestionDisplay===`string`&&/^(?:[0-9]{1,4},){4,9}[0-9]{1,4}$/.test(t.codeflareQuestionDisplay)?{codeflareQuestionDisplay:t.codeflareQuestionDisplay}:{})}:{}),...A(`message`,ra(t,`message`,On)),'],
    ['.outcome=${e}\n            .onDismiss=${this.onDismissClosedDialog}',
      '.outcome=${codeflareAcknowledgedOutcome(e,this.messages)}\n            .onDismiss=${this.onDismissClosedDialog}'],
    [openDialog, openDialog + '\n          ?data-codeflare-questionnaire-input=${' + embedded + '&&e.kind==="input"&&' + questionnaire + '}'],
    [part, 'function q7(e,t,n,codeflareQuestionnaire){return l`<formatted-text class=${codeflareQuestionnaire?`part codeflare-questionnaire`:`part`}'],
    [':q7(e,r,a)}if(t.type===`skillInvocation`)', ':q7(e,r,a,t.codeflareQuestionnaire)}if(t.type===`skillInvocation`)']]);
}

function patchPiWebNavigationDiagnostics(source) {
  const load = 'load:e=>v(mf(e),hf,{cache:`no-store`})';
  const save = 'return v(mf(e),hf,{method:`PUT`,body:JSON.stringify(r)})';
  const port = 'var _f={';
  const bridge = `const codeflareNavigationDiagnosticTimes = new Map();
function codeflareNavigationRequest(path, options, operation) {
  const base = location.pathname.match(/^\\/api\\/pi-web\\/[^/]+\\/g\\/[1-9][0-9]*\\/a\\/[a-f0-9-]{36}\\//)?.[0];
  let requestId;
  try { if (base) requestId = crypto.randomUUID(); } catch { /* Optional correlation. */ }
  if (!requestId) return v(path, hf, options);
  const headers = { 'x-codeflare-vibe-request-id': requestId };
  return v(path, hf, { ...options, headers }).catch(error => {
    // Never let diagnostic setup or delivery replace the stock rejection.
    void Promise.resolve().then(() => {
      const cause = error?.cause; // The pinned JSON client wraps fetch TypeErrors.
      if (!(cause instanceof TypeError) || !/^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\\.?)$/.test(cause.message)) return;
      const now = Date.now();
      if (now - (codeflareNavigationDiagnosticTimes.get(operation) ?? 0) < 60_000) return;
      const signal = AbortSignal.timeout(5000);
      codeflareNavigationDiagnosticTimes.set(operation, now);
      return fetch(base + '_diagnostic', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation, requestId }), signal });
    }).catch(() => {});
    throw error;
  });
}
`;
  return replaceReviewed(source, [[port, bridge + port],
    [load, 'load:e=>codeflareNavigationRequest(mf(e),{cache:`no-store`},"navigation-load")'],
    [save, 'return codeflareNavigationRequest(mf(e),{method:`PUT`,body:JSON.stringify(r)},"navigation-save")']]);
}

function patchPiWebActivityPresentation(source) {
  const embedded = 'location.pathname.startsWith(`/api/pi-web/`)';
  // Reuse the stock transition, error reveal, and per-context state. In Vibe
  // the set records exceptions to a collapsed default instead of an open one.
  const collapsed = 'get collapsed(){return this.collapsedContexts.has(this.contextKey)}';
  const setCollapsed = 'setCollapsed(e){let t=new Set(this.collapsedContexts);e?t.add(this.contextKey):t.delete(this.contextKey),this.collapsedContexts=t}';
  const count = 'P7(a.map(e=>e.message),S7)';
  return replaceReviewed(source, [
    [collapsed, collapsed.replace('return ', 'return (' + embedded + ')!==')],
    [setCollapsed, setCollapsed.replace(';e?', ';((' + embedded + ')!==e)?')],
    [count, `P7(a.map(e=>e.message),${embedded}&&!s?e=>e.kind===\`events\`?b.list(Object.entries(e.roles).map(([role,count])=>W.t(\`roleCount\`,{role,count}))):S7(e):S7)`],
  ]);
}

function patchPiWebMessageActions(source) {
  // Only conversation-row menus move above the trigger. Keep the existing
  // horizontal positioning paths, including the stock inward reply edge.
  const placement = 'options:{placement:`inline-start-end`,padding:8}';
  const conversationMenu = 'this.matches(`article:is([data-speaker="user"], [data-speaker="assistant"], :has(formatted-text.codeflare-questionnaire)) > .message-frame--corner > .message-frame-header > pi-message-actions-menu`)';
  const userSide = 'this.closest(`article:is([data-speaker="user"], :has(formatted-text.codeflare-questionnaire))`)';
  // Native top-layer popovers are not clipped by the transcript's scrollport.
  const refresh = 'if(!nx(e.anchor)||!e.panel.isConnected){this.close();return}';
  const show = 'ix.push(this),this.refresh();let c=';
  const sideHeight = 'g[`max-height`]=p(u-c),i?g.left';
  const sideTop = 'g.top=p(f(r.bottom-(n?.getBoundingClientRect().height??0),c,u-(n?.getBoundingClientRect().height??0))),g}';
  // Embedded Chat cannot create native forks under its bound writer.
  const cloneAction = '{...t,id:`message.fork`,get title()';
  return replaceReviewed(source, [
    [cloneAction, '{...t,id:`message.fork`,visible:e=>!location.pathname.startsWith(`/api/pi-web/`)&&t.visible(e),get title()'],
    [placement, 'options:document.documentElement.hasAttribute(`data-codeflare-vibe-events`)&&' + conversationMenu + '?'
      + '{placement:' + userSide + '?(getComputedStyle(this.trigger).direction===`rtl`?`below-end`:`below-start`):`inline-start-end`,'
      + 'codeflareAbove:!0,padding:8,keepOpen:()=>{const clip=this.closest(`.chat`)?.getBoundingClientRect();'
      + 'const button=this.trigger.getBoundingClientRect();return !!clip&&button.bottom>clip.top&&button.top<clip.bottom}}:'
      + placement.slice('options:'.length)],
    [refresh, 'if(!nx(e.anchor)||!e.panel.isConnected||e.options?.keepOpen?.()===!1){this.close();return}'],
    [show, 'ix.push(this),this.refresh();if(this.current!==e)return;let c='],
    [sideHeight, 'g[`max-height`]=p(t.codeflareAbove?Math.max(0,m-c-d):u-c),i?g.left'],
    [sideTop, 't.codeflareAbove?g.bottom=p(window.innerHeight-m+d):' + sideTop],
    ['oe=re||ne<ae&&_>ne;', 'oe=t.codeflareAbove||re||ne<ae&&_>ne;'],
  ]);
}

function patchPiWebTodoPopup(source) {
  requireReviewedBinding(source, ',ax=class{constructor(e,t){this.host=e,this.getPopup=t,');
  const editor = 'K=z([C(`prompt-editor`)],K);';
  const position = 'function sx(e,t={},n){let r=e.getBoundingClientRect()';
  const observe = 'o.observe(n),o.observe(t),this.cleanups.push(()=>{o.disconnect()})';
  return replaceReviewed(source, [
    [editor, editor + `K.prototype.codeflareTodoPopup=function(popup){
      if(!this.codeflareTodoController&&!popup)return;
      this.codeflareTodoController??=new ax(this,()=>this.codeflareTodo);
      this.codeflareTodo=popup;
      // Close synchronously before focusing the draft; opening uses the normal host lifecycle.
      if(!popup)this.codeflareTodoController.close();
      this.requestUpdate();
    };`],
    [position, 'function sx(e,t={},n){let r=(t.positionReference?.()??e).getBoundingClientRect()'],
    [observe, 'o.observe(n),o.observe(t),r?.referenceElement&&o.observe(r.referenceElement),this.cleanups.push(()=>{o.disconnect()})'],
  ]);
}

function patchPiWebFilesChevron(source) {
  // While the pane is closed, the derived split state stays false on resize.
  // The tabs still need the raw desktop breakpoint to render the expand button.
  const boundary = 'this.panelCollapse.workspacePanelCollapsed],()=>this.renderMobileMainTabs()';
  const next = 'this.panelCollapse.workspacePanelCollapsed,this.appShell.isDesktopSideBySideLayout],()=>this.renderMobileMainTabs()';
  return replaceReviewed(source, [[boundary, next]]);
}

export function patchPiWebDialogDismissal(source) {
  // Final, acknowledged questionnaire answers already have transcript history.
  // Ordinary dialogs and the intermediate Type something step keep stock controls.
  const acknowledged = 'codeflareQuestionnaireAnswered(e)';
  const start = 'syncDismissTimer(){let e=this.outcome;';
  const immediate = `
    ${acknowledged} {
      return ${isEmbeddedDialog} && e?.reason === 'answered' && e.codeflareAcknowledged === true;
    }
    ${start}
      if (this.${acknowledged}) {
        this.stopDismissTimer();
        if (this.isConnected && this.onDismiss && !this.autoDismissCancelled && !this.codeflareDialogCollapse) {
          queueMicrotask(() => {
            if (this.isConnected && this.outcome === e && this.onDismiss && !this.autoDismissCancelled && !this.codeflareDialogCollapse) {
              void this.codeflareCollapseAnsweredDialog(e);
            }
          });
        }
        return;
      }
  `;
  const countdown = '!this.autoDismissCancelled&&this.onDismiss!==void 0?l`';
  const boundary = 'dismissClosed(e){this.keepVisible(),this.onDismiss?.(e.dialog.dialogId)}';
  const keepVisible = 'this.autoDismissCancelled=!0,this.stopDismissTimer()}syncDismissTimer()';
  const cancelCollapse = 'this.autoDismissCancelled=!0,this.stopDismissTimer(),this.codeflareDialogCollapse?.cancel()}syncDismissTimer()';
  const closedActions = '.closed-actions { display: flex; flex: 0 1 auto; min-width: 0; }';
  const collapseStyles = `${closedActions}
    :host([data-codeflare-collapsing]) {
      position: relative; z-index: 1; overflow: clip; pointer-events: none;
    }
    :host([data-codeflare-collapsing]) .closed-card {
      position: absolute; inset-inline: 0; inset-block-end: 0;
    }
    :host([data-codeflare-collapsing]) :is(.closed-actions, .auto-dismiss) button {
      pointer-events: auto;
    }`;
  const withCollapse = `${boundary}
    async codeflareCollapseAnsweredDialog(outcome) {
      this.stopDismissTimer();
      if (outcome.reason !== 'answered' || document.hidden
          || matchMedia('(prefers-reduced-motion: reduce)').matches || !this.animate) {
        this.dismissClosed(outcome);
        return;
      }
      const height = this.getBoundingClientRect().height + 'px';
      const marginBottom = getComputedStyle(this).marginBottom;
      // Move the fading content with the receding bottom edge of the scrollable box.
      const animation = this.animate([
        { height, marginBottom, overflowClipMargin: height, opacity: 1 },
        { height: '0px', marginBottom: '0px', overflowClipMargin: height, opacity: 0 },
      ], { duration: 1000, easing: 'ease-out', fill: 'forwards' });
      this.setAttribute('data-codeflare-collapsing', '');
      this.codeflareDialogCollapse = animation;
      try {
        await animation.finished.catch(() => {});
        if (this.isConnected && this.outcome?.dialog.dialogId === outcome.dialog.dialogId
            && !this.autoDismissCancelled) this.dismissClosed(outcome);
      } finally {
        if (this.codeflareDialogCollapse === animation) {
          this.codeflareDialogCollapse = undefined;
          this.removeAttribute('data-codeflare-collapsing');
        }
        animation.cancel();
      }
    }`;
  return replaceReviewed(source, [[boundary, withCollapse], [keepVisible, cancelCollapse],
    [start, immediate], [countdown, `!this.${acknowledged}&&${countdown}`], [closedActions, collapseStyles]]);
}

export function patchPiWebManualAnswerHandoff(source) {
  const render = '${this.renderExtensionDialogs()}';
  const selector = 'getOpenForm:e=>{let t=`.chat .ask-user-request:has(> ask-user-card.open-question-card)`,n=`.chat > extension-dialog-card.open-dialog-card`;';
  const before = 'update(e){let t=e.get(`messageStart`),n=e.has(`sessionId`)';
  const after = 'super.update(e)}updated(e){e.has(`loadingMore`)';
  const follow = 'openedForm:e.has(`pendingDialogs`)&&this.isNewOpenDialog(e.get(`pendingDialogs`))';
  // Stock records the select outcome and the follow-up input in separate updates.
  // Animate their shared transcript space, not the transcript or its scroll policy.
  const methods = `codeflareMeasureDialogHandoff(changed) {
      if (changed.has('sessionId') || changed.has('machineId')
          || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.codeflareManualAnswer = undefined;
        this.codeflareDialogHandoff?.cancel();
        return;
      }
      if (!changed.has('pendingDialogs') && !changed.has('closedDialogs')) return;
      const prior = changed.get('pendingDialogs')?.[0];
      const next = this.pendingDialogs[0];
      const last = this.closedDialogs.at(-1);
      const options = prior?.options;
      const managed = last && codeflareRetireAnsweredChoice(last);
      const closing = last?.reason === 'answered' && prior?.kind === 'select' && options?.length > 1
        && prior.dialogId === last.dialog.dialogId && prior.dialogId !== next?.dialogId
        && (managed || options.at(-1) === options.length + '. Type something.') && last.answer === options.at(-1);
      if (closing) {
        // Keep the handoff even after the answered choice is removed from dialog state.
        this.codeflareManualAnswer = { id: prior.dialogId, managed, selectTitle: (managed && codeflareQuestionParts(prior).question) || prior.title,
          suffix: '\\n\\n' + options.slice(0, -1).join('\\n') + '\\n\\nType your answer:' };
      }
      let opening = false;
      const manual = this.codeflareManualAnswer;
      if (manual && next && changed.has('pendingDialogs') && next.dialogId !== prior?.dialogId) {
        const managedQuestion = manual.managed && next.codeflareQuestionId && codeflareQuestionParts(next);
        if (next.kind === 'input' && (managedQuestion?.references || next.title.endsWith(manual.suffix))) {
          const question = managedQuestion?.references ? managedQuestion.question : next.title.slice(0, -manual.suffix.length);
          opening = manual.selectTitle === question || (manual.selectTitle.startsWith(question)
            && /^\\n\\n--- \\d+\\. .+? preview ---\\n/s.test(manual.selectTitle.slice(question.length)));
        }
        this.codeflareManualAnswer = undefined;
      } else if (manual && !manual.managed && !this.closedDialogs.some(outcome => outcome.dialog.dialogId === manual.id)) {
        this.codeflareManualAnswer = undefined;
      }
      const removed = changed.get('closedDialogs')?.some(outcome =>
        !codeflareRetireAnsweredChoice(outcome) && !this.closedDialogs.some(current => current.dialog.dialogId === outcome.dialog.dialogId));
      const retarget = removed && this.codeflareDialogHandoff;
      const region = this.renderRoot.querySelector('.codeflare-dialog-region');
      if ((!closing && !opening && !retarget) || !region?.animate) return;
      return { region, height: region.getBoundingClientRect().height, opening };
    }
    async codeflareAnimateDialogHandoff(handoff) {
      const { region, height } = handoff;
      const children = [...region.querySelectorAll('extension-dialog-card')];
      const previous = this.codeflareDialogHandoff;
      await Promise.all(children.map(child => child.updateComplete));
      if (!region.isConnected || this.codeflarePendingHandoff !== handoff) return;
      previous?.cancel();
      const target = region.getBoundingClientRect().height;
      if (Math.abs(target - height) < 1) return;
      const animation = region.animate([
        { height: height + 'px', overflow: 'clip' },
        { height: target + 'px', overflow: 'clip' },
      ], { duration: 360, easing: 'ease-out', fill: 'backwards' });
      this.codeflareDialogHandoff = animation;
      // Follow only when the stock controller is still following the live tail.
      const resize = new ResizeObserver(() => this.scrollFlows.onContentLayoutChanged());
      resize.observe(region);
      try { await animation.finished; } catch { /* A newer handoff superseded this one. */ }
      finally {
        resize.disconnect();
        if (this.codeflareDialogHandoff === animation) this.codeflareDialogHandoff = undefined;
      }
    }
    `;
  return replaceReviewed(source, [
    [render, '<div class="codeflare-dialog-region" style="display: flow-root">${this.renderExtensionDialogs()}</div>'],
    [selector, selector.replace('.chat > extension-dialog-card', '.chat extension-dialog-card')],
    [before, `${methods}update(e){this.codeflarePendingHandoff=this.codeflareMeasureDialogHandoff(e);let t=e.get(\`messageStart\`),n=e.has(\`sessionId\`)`],
    [after, 'super.update(e)}updated(e){const handoff=this.codeflarePendingHandoff;if(handoff)void this.codeflareAnimateDialogHandoff(handoff);if(e.has(`closedDialogs`))for(const outcome of this.closedDialogs)if(codeflareRetireAnsweredChoice(outcome)||codeflareRetireCancelledQuestionnaire(outcome))this.onDismissClosedDialog?.(outcome.dialog.dialogId);e.has(`loadingMore`)'],
    [follow, follow.replace('openedForm:', 'openedForm:!handoff?.opening&&')],
  ]);
}

function patchPiWebStartupDiscovery(source) {
  // The scoped Chat URL already identifies its local project and workspace.
  // Read their metadata concurrently; stock still validates the selection and
  // opens the transcript with its normal subscription and event buffer.
  requireReviewedBinding(source, 'var fc={workspaceResolution:');
  const start = 'async loadProjectsAndRestoreRoute(){this.restoreSettingsRoute();let e=Pu();';
  const restore = 'this.withChatScrollTransition(()=>this.restoreRouteFor(n,!1))';
  const route = 'async restoreRouteFor(e,t,n=this.readWorkspaceRouteSurface(e),r,i=`current-url`){';
  const project = 'this.workspaces.selectProject(m,{workspaceId:a.workspaceId,sessionId:a.sessionId,updateUrl:!1,navigation:u})';
  const resolution = 'let o=await this.api.workspaceResolution(e.id,r),s=[...o.workspaces];';
  return replaceReviewed(source, [
    [start, `${start}
      const startupHref = location.href;
      const startupWorkspace = /^\\/api\\/pi-web\\/[^/]+\\/g\\/[1-9][0-9]*\\/a\\/[a-f0-9-]{36}\\/$/.test(location.pathname)
        && (e.machineId ?? 'local') === 'local'
        && e.view === 'chat' && e.projectId && e.workspaceId && e.sessionId && !e.tool
        ? fc.workspaceResolution(e.projectId, 'local').catch(() => undefined) : undefined;
    `],
    [restore, 'this.withChatScrollTransition(()=>this.restoreRouteFor(n,!1,void 0,void 0,void 0,location.href===startupHref?startupWorkspace:void 0))'],
    [route, route.replace('i=`current-url`)', 'i=`current-url`,startupWorkspace)')],
    [project, project.replace('navigation:u}', 'navigation:u,startupWorkspace}')],
    [resolution, 'let o=(t?.startupWorkspace?await t.startupWorkspace:void 0)??await this.api.workspaceResolution(e.id,r),s=[...o.workspaces];'],
  ]);
}

function patchPiWebStartupReads(source) {
  // In embedded Vibe, start inbox reads after the selected snapshot has
  // opened the exact native session. Leave standalone Pi Web unchanged.
  const embedded = 'location.pathname.startsWith(`/api/pi-web/`)';
  const inbox = 'Promise.resolve().then(()=>{if(this.isCurrentRefreshTarget(e))return this.refreshSessionNotifications(e.session,e.machineId)})';
  const earlyInbox = `${inbox},this.selectedSessionRefreshes.request(t,async()=>`;
  const endSnapshot = 'this.selectedSessionRecoveryTarget===e&&(this.selectedSessionRecoveryTarget=void 0)}}}).catch(t=>';
  // The Terminal panel's invalidation refreshes inventory independently of
  // its badge. Neither read is available on embedded Chat's scoped transport.
  const terminal = `(${embedded}&&t.id===\`workspace.terminal\`)`;
  const badge = 'badge:i=>this.isContributionActive(e,n,i.machine.id,r)?t.badge?.(s(i)):void 0';
  const invalidate = 'onInvalidate:i=>this.isContributionActive(e,n,i.machine.id,r)?t.onInvalidate?.(s(i)):void 0';
  // Workspace deletion is a standalone Terminal feature. Skip its shared
  // refresh entry point, including on browser resume, without widening Host access.
  const deletionRuns = 'async refreshWorkspaceDeletionRuns(){let e=M(this.state),t=this.state.selectedProject,n=nk(this.state);if(';
  return replaceReviewed(source, [
    [earlyInbox, `(${embedded}||${inbox}),this.selectedSessionRefreshes.request(t,async()=>`],
    [endSnapshot, `this.selectedSessionRecoveryTarget===e&&(this.selectedSessionRecoveryTarget=void 0)}}if(${embedded}&&this.isCurrentRefreshTarget(e))void this.refreshSessionNotifications(e.session,e.machineId)}).catch(t=>`],
    [badge, badge.replace('=>', `=>!${terminal}&&`)],
    [invalidate, invalidate.replace('=>', `=>!${terminal}&&`)],
    [deletionRuns, `${deletionRuns}${embedded}||`],
  ]);
}

function patchPiWebLiveHistory(source) {
  // The raw page cache intentionally omits live events. After the native
  // selection/revision guards, prepend only the new prefix to the current
  // projection. Let stock projection pair tools split at the page boundary.
  requireReviewedBinding(source, 'function Uf(e){let t=[];for(let n of e){let e=Jf(n);');
  const merge = 'let i=this.transcripts.mergeHistory(a,r);';
  const commit = 'this.setState(i)}catch(e){this.reportSessionError(t,n,e,r)}';
  return replaceReviewed(source, [[merge + commit, `${merge}
    if(location.pathname.startsWith(\`/api/pi-web/\`)){
      const current=this.getState();
      const added=current.messagePageStart-i.messagePageStart;
      if(i.messagePageEnd===current.messagePageEnd && added>=0 && added<=r.messages.length){
        i.messages=added ? Uf([...r.messages.slice(0,added),...current.messages]) : current.messages;
      }
    }
    ${commit}`]]);
}

function patchPiWebSnapshotRecovery(source) {
  // Reuse the stock bounded backoff and selection guard. Only the embedded
  // transcript GET gains HTTP retries; writes and standalone recovery do not.
  const embedded = 'location.pathname.startsWith(`/api/pi-web/`)';
  const snapshot = 'if(e.recoverNetwork!==!0)await n();else{this.selectedSessionRecoveryTarget=e;try{await eg(n,()=>this.isCurrentRefreshTarget(e))}';
  const retry = 'async function eg(e,t){';
  const eligible = 'if(!(e instanceof ie)||r===void 0)throw e;';
  const commit = 'this.transcripts.historyRevision(t)===o&&this.isCurrentRefreshTarget(e)&&(this.setState({conversationSync:this.sessionConnectionOpen?`checked`:`stale`,conversationRefreshedAt:Date.now()}),i?.(s),this.initialSnapshotReady?.selectionSeq===e.selectionSeq&&this.initialSnapshotReady.complete())';
  // Refresh messages reuses the snapshot reader, but no longer has the
  // initial join waiting to publish readiness after an interrupted first read.
  const recovered = commit.replace('&&(this.setState', `&&(()=>{
    const recoveredFirstSnapshot = ${embedded} && this.getState().conversationSync === \`interrupted\`
      && this.getState().conversationRefreshedAt === void 0;
    this.setState`).replace('this.initialSnapshotReady.complete())', `this.initialSnapshotReady.complete();
    if (recoveredFirstSnapshot) {
      this.refreshAvailableThinkingLevels();
      this.onSelectedSessionReady?.({ machineId: e.machineId, session: e.session });
    }
  })()`);
  return replaceReviewed(source, [
    [snapshot, `if(e.recoverNetwork!==!0&&!${embedded})await n();else{this.selectedSessionRecoveryTarget=e;try{await eg(n,()=>this.isCurrentRefreshTarget(e),${embedded})}`],
    [retry, 'async function eg(e,t,retrySnapshotHttp){'],
    [eligible, 'if(r===void 0||!(e instanceof ie||retrySnapshotHttp&&e?.name===`HttpRequestError`&&[408,500,502,503,504].includes(e.status)))throw e;'],
    [commit, recovered],
  ]);
}

function patchPiWebPrivateInputRenderer(source) {
  const rendererUpdate = 'let t=e.get(`request`),n=eC(t)!==eC(this.request);';
  const changedEntry = 't?.entry!==this.request?.entry';
  const changedSelection = 't.selection!==this.request.selection';
  const controls = 'this.hasCustomView?l`<div class="controls"><button';
  const tool = 'let r=l`<tool-execution-view class="part" .execution=${t}></tool-execution-view>`;';
  const privateEntry = 'location.pathname.startsWith(`/api/pi-web/`)';
  // Keep the original capability and abort signal for an equivalent transcript
  // entry. Identity, renderer selection, scope and disconnect still fence it.
  const samePrivateRequest = `(${privateEntry}&&t?.kind===\`tool\`&&this.request?.kind===\`tool\`
    &&t.entry.toolName===\`request_private_input\`&&this.request.entry.toolName===t.entry.toolName
    &&t.entry.toolCallId===this.request.entry.toolCallId&&t.entry.status===this.request.entry.status
    &&t.entry.details?.privateInput?.requestId
    &&[\`requestId\`,\`sessionId\`,\`destination\`,\`purpose\`,\`status\`,\`failure\`].every(key=>
      t.entry.details.privateInput[key]===this.request.entry.details?.privateInput?.[key])
    &&t.selection?.renderer&&t.selection.renderer===this.request.selection?.renderer
    &&!(\`error\` in t.selection)&&!(\`error\` in this.request.selection))`;
  const adapter = 'let n=e.resolve.bind(e),i=e.id;return Object.freeze({id:e.id,target:`tool`';
  const wrapRenderer = 'if(s===void 0||o.has(s))return s;let c=s.render.bind(s);return Object.freeze(';
  const endWrapper = 'return t})})}})}if(e.target!==`custom-message`)';
  return replaceReviewed(source, [
    [adapter, adapter.replace('return Object.freeze', 'const privateWrappers=new WeakMap;return Object.freeze')],
    [wrapRenderer, wrapRenderer.replace('let c=', `const cache=${privateEntry}&&i===\`private-input\`&&e===\`request_private_input\`;
      if(cache&&privateWrappers.has(s))return privateWrappers.get(s);let c=`).replace('return Object.freeze', 'const wrapped=Object.freeze')],
    [endWrapper, 'return t})});if(cache)privateWrappers.set(s,wrapped);return wrapped}})}if(e.target!==`custom-message`)'],
    [rendererUpdate, `${rendererUpdate}const samePrivateRequest=${samePrivateRequest};`],
    [changedEntry, `(${changedEntry}&&!samePrivateRequest)`],
    [changedSelection, `(${changedSelection}&&!samePrivateRequest)`],
    [controls, 'this.hasCustomView&&!(location.pathname.startsWith(`/api/pi-web/`)&&this.request?.entry.toolName===`request_private_input`)?l`<div class="controls"><button'],
    [tool, `if(${privateEntry}&&t.toolName===\`request_private_input\`&&t.details?.privateInput?.requestId
      &&e.messages?.some(row=>row.parts.some(part=>part.type===\`customMessage\`&&part.customType===\`private-input.outcome\`
        &&part.details?.requestId===t.details.privateInput.requestId
        &&[\`saved\`,\`cancelled\`,\`failed\`].includes(part.details.status))))return null;${tool}`],
  ]);
}

function patchPiWebPrivateInputForm(source) {
  return replaceReviewed(source, [
    ['f.unavailable === !0 || p.status === "writing"', `f.unavailable === !0 || p.status === "writing"
      || location.pathname.startsWith('/api/pi-web/') && p.status === "waiting" && f.active === !0`],
    ['let e = this.record, t = e?.status === "waiting",', `const embedded = location.pathname.startsWith('/api/pi-web/');
    // A replayed tool result starts as waiting even after Save. Do not paint
    // its shell until the backend confirms the current state or offers recovery.
    if (embedded && !this.ready && !this.notice && !this.needsStatus && !this.field()) return z;
    if (embedded && this.delivered && ["saved", "cancelled", "failed"].includes(this.record?.status)) return z;
    let e = this.record, t = e?.status === "waiting" && (!embedded || !this.needsStatus && (this.ready || this.busy && this.field())),`],
    ['i = e !== void 0 && !t && !this.delivered;', 'i = e !== void 0 && e.status !== "waiting" && !this.delivered;'],
    ['Se();\n\t\tlet n;', 'Se();\n\t\tlet n, codeflarePrivateRenderer;'],
    ['return i === "request_private_input" ? {', 'return i === "request_private_input" ? (codeflarePrivateRenderer ??= {'],
    ['} : a();', '}) : a();'],
    ['<h3>${e.purpose}</h3>', '<h3>${embedded && e.status !== "waiting" ? "Private input" : e.purpose}</h3>'],
  ]);
}

export function patchPiWebFilesImageOpen(source) {
  const header = 'renderViewerHeader(e,t,n){let r=';
  const viewer = 'download:!0});return S`\n      <div class="viewer-header">';
  const open = '${n?S`\n            <a\n              class="viewer-action"';
  const method = String.raw`codeflareOpenImage(url, name, failure) {
    // Keep the protected preview as an image subresource rather than handing
    // its API address off as a document navigation. Never load file markup.
    let opened;
    try {
      opened = window.open('', '_blank');
      if (opened) {
        opened.opener = null;
        const doc = opened.document;
        doc.title = name;
        const viewport = doc.head.appendChild(doc.createElement('meta'));
        viewport.name = 'viewport';
        viewport.content = 'width=device-width, initial-scale=1';
        const image = doc.createElement('img');
        image.alt = name;
        image.referrerPolicy = 'no-referrer';
        image.style.cssText = 'display:block;max-width:100%;height:auto;margin:auto';
        image.addEventListener('error', () => { doc.body.textContent = failure; }, { once: true });
        doc.body.style.colorScheme = 'dark';
        doc.body.replaceChildren(image);
        image.src = url;
        return;
      }
    } catch { opened?.close(); }
    // Browser pop-up policies (including installed mobile apps) may prevent
    // creating a usable tab. The stock gallery keeps the same scoped image in view.
    const gallery = this.codeflareImageGallery ??= document.createElement('pi-web-image-gallery-dialog');
    if (!gallery.isConnected) this.renderRoot.prepend(gallery);
    gallery.show([{ src: url, alt: name }]);
  }`;
  const scopedViewer = String.raw`download:!0});
    const scope = /^\/api\/pi-web\/[a-z0-9]+\/g\/[1-9][0-9]*\/a\/[a-f0-9-]{36}\//.exec(location.pathname)?.[0];
    const embeddedImage = Boolean(scope && e.mediaType === 'image');
    const preview = embeddedImage && URL.canParse(a, location.href) ? new URL(a, location.href) : null;
    const imageUrl = preview?.origin === location.origin && preview.pathname.startsWith(scope)
      && /^api\/machines\/local\/projects\/[^/]+\/workspaces\/[^/]+\/file\/preview$/.test(preview.pathname.slice(scope.length))
      && !preview.searchParams.has('download') ? preview.href : undefined;
    return S` + '`\n      <div class="viewer-header">';
  const imageOpen = '${n&&embeddedImage?(imageUrl&&S`\n'
    + '            <button type="button" class="viewer-action" title=${this.text.messages.t(`openTitle`)}\n'
    + '              @click=${()=>this.codeflareOpenImage(imageUrl,r,this.text.messages.t(`previewFailed`,{path:e.path}))}>${this.text.messages.t(`open`)}</button>\n'
    + '          `):n?S`\n            <a\n              class="viewer-action"';
  const actionStyle = '      .viewer-action { padding: 3px 8px; font-size: 12px; }';
  return replaceReviewed(source, [[header, method + header], [viewer, scopedViewer], [open, imageOpen],
    [actionStyle, actionStyle + '\n      button.viewer-action { cursor: pointer; font-family: inherit; }']]);
}

const source = readFileSync(path, 'utf8');
// Empty history can become ready without changing any rendered rows. Let the
// embedding layout observe the stock Lit property without polling indefinitely.
const readiness = 'w({type:Boolean})],G.prototype,`historyReady`,void 0)';
const reflectedReadiness = 'w({type:Boolean,reflect:!0,attribute:`data-codeflare-history-ready`})],G.prototype,`historyReady`,void 0)';
const updateHistory = 'updated(e){const handoff=this.codeflarePendingHandoff;';
const notifyHistory = updateHistory + 'if(e.has(`historyReady`)||e.has(`sessionId`))this.dispatchEvent(new Event(`codeflare-transcript-readiness`,{bubbles:!0,composed:!0}));';
const chromePatched = [patchPiWebModelPicker, patchPiWebUserText, patchPiWebDialogDismissal,
  patchPiWebManualAnswerHandoff, patchPiWebFilesChevron, patchPiWebStartupDiscovery, patchPiWebStartupReads,
  patchPiWebLiveHistory, patchPiWebSnapshotRecovery, patchPiWebReviewTriage, patchPiWebQuestionnaire, patchPiWebActivityPresentation, patchPiWebNavigationDiagnostics, patchPiWebMessageActions, patchPiWebTodoPopup, patchPiWebPrivateInputRenderer].reduce((asset, patch) => patch(asset), source);
const patched = replaceReviewed(chromePatched, [[readiness, reflectedReadiness], [updateHistory, notifyHistory]]);
function patchPiWebStartupDocument(documentSource) {
  const entrypoints = assetNames.filter(name => /^index-[\w-]+\.js$/.test(name));
  if (entrypoints.length !== 1) throw new Error('Expected one pinned Pi Web document entry');
  const [entrypoint] = entrypoints;
  const documentEntry = `<script type="module" crossorigin src="./assets/${entrypoint}"></script>`;
  const entrySource = readFileSync(new URL(entrypoint, assets), 'utf8');
  const startupChunks = ['main', 'styles', 'vendor-editor-core', 'vendor-editor-languages'].map(prefix => {
    const matches = assetNames.filter(name => new RegExp(`^${prefix}-[\\w-]+\\.js$`).test(name));
    if (matches.length !== 1 || !entrySource.includes(`"./${matches[0]}"`)) {
      throw new Error(`Pinned Pi Web startup chunk drift: ${prefix}`);
    }
    return matches[0];
  });
  // Start the stock entrypoint's own startup fetches with the document, not
  // after the entrypoint's network round trip. These are static scoped reads.
  const preloads = startupChunks.map(name => `<link rel="modulepreload" crossorigin href="./assets/${name}">`);
  return replaceReviewed(documentSource, [
    ['<html lang="en" data-pi-web-loading>', '<html lang="en" data-pi-web-loading data-codeflare-transcript-readiness>'],
    [documentEntry, [...preloads, documentEntry].join('\n    ')],
  ]);
}

const index = new URL('dist/client/index.html', root);
const documentSource = readFileSync(index, 'utf8');
const documentPatched = patchPiWebStartupDocument(documentSource);
const routes = new URL('dist/server/sessions/sessionRoutes.js', root);
const routesSource = readFileSync(routes, 'utf8');
const snapshotRoute = '    app.get(`${prefix}/sessions/:sessionId/transcript-snapshot`, async (request, reply) => {';
// Host consumes this private timing header; no ID, path, or transcript data.
const routesPatched = replaceReviewed(routesSource, [[snapshotRoute, snapshotRoute + `
        if (process.env.CODEFLARE_PI_WEB_DAEMON === '1') {
            reply.header('X-Codeflare-Stock-Transcript-Received', String(Math.round(performance.timeOrigin + performance.now())));
        }`]]);

const gateway = new URL('dist/server/sessiond/sessionProxyRoutes.js', root);
const gatewaySource = readFileSync(gateway, 'utf8');
const replyStatus = '            reply.code(upstream.statusCode);\n            if (cancellation !== undefined)';
const gatewayPatched = replaceReviewed(gatewaySource, [[replyStatus, `            reply.code(upstream.statusCode);
            const stockReceived = upstream.headers['x-codeflare-stock-transcript-received'];
            if (process.env.CODEFLARE_PI_WEB_DAEMON === '1' && typeof stockReceived === 'string' && /^\\d{13}$/.test(stockReceived)) {
                reply.header('X-Codeflare-Stock-Transcript-Received', stockReceived);
            }
            if (cancellation !== undefined)`]]);

// Live entry_appended and saved branch reads share this projector. Custom entries
// never enter model context; only the Vibe client renders this one as a summary.
const transcript = new URL('dist/server/sessions/transcriptMessages.js', root);
const transcriptSource = readFileSync(transcript, 'utf8');
const customMessage = '        else if (entry["type"] === "custom_message" && entry["display"] === true)';
const transcriptPatched = replaceReviewed(transcriptSource, [[customMessage, `        else if (process.env.CODEFLARE_PI_WEB_DAEMON === '1' && entry["type"] === 'custom' && entry["customType"] === 'codeflare-questionnaire-result')
            message = { role: 'custom', customType: 'codeflare-questionnaire-result', details: entry["data"] };
${customMessage}`]]);

// Carry the questionnaire correlation through the stock dialog record without
// changing its visible title or consuming its authored text length budget.
const dialogs = new URL('dist/server/sessions/pendingExtensionDialogStore.js', root);
const dialogsSource = readFileSync(dialogs, 'utf8');
const dialogOpen = '    open(input) {\n        const sessionId';
const dialogTitle = '            title: requireText(input.title, "dialog title"),';
const dialogsPatched = replaceReviewed(dialogsSource, [[dialogOpen, String.raw`    open(input) {
        const questionnaire = process.env.CODEFLARE_PI_WEB_DAEMON === '1' && /^\[cf-question:([a-f0-9-]{36})(?:;((?:[0-9]{1,4},){4,9}[0-9]{1,4}))?\]/.exec(input.title);
        const sessionId`], [dialogTitle, `            title: requireText(questionnaire ? input.title.slice(questionnaire[0].length) : input.title, "dialog title"),
            ...(questionnaire ? { codeflareQuestionId: questionnaire[1], ...(questionnaire[2] ? { codeflareQuestionDisplay: questionnaire[2] } : {}) } : {}),`]]);

// Distinguish the existing browser Cancel route from stock signal/timeout
// closures. The proof is server-owned and only emitted for managed Vibe forms.
const dialogService = new URL('dist/server/sessions/piSessionService.js', root);
const dialogServiceSource = readFileSync(dialogService, 'utf8');
const cancel = '        const result = this.pendingExtensionDialogStore.cancel(session.sessionId, dialogId, "cancelled");';
const cancelClosed = '        const { outcome } = result;\n        this.publishDialogClosed(session.sessionId, outcome);\n        this.dialogWaiters.settleWithCancelValue(dialogId);';
const closeEvent = '            reason: outcome.reason,\n            ...(outcome.answer';
// select() resolves undefined for every dismissal. Only the waiter that actually
// closed this dialog can distinguish the daemon deadline from Cancel or abort.
const triggerClose = `                if (this.closeExtensionDialogFromTrigger(session.sessionId, dialog.dialogId, reason))
                    this.publishStatusForSessionId(session.sessionId);`;
const dialogServicePatched = replaceReviewed(dialogServiceSource, [
  [triggerClose, `                if (this.closeExtensionDialogFromTrigger(session.sessionId, dialog.dialogId, reason)) {
                    if (reason === 'timeout' && request.kind === 'select') opts?.onCodeflareReviewTimeout?.();
                    this.publishStatusForSessionId(session.sessionId);
                }`],
  [cancel, `        const questionnaire = process.env.CODEFLARE_PI_WEB_DAEMON === '1' &&
            this.pendingExtensionDialogStore.pendingDialogs(session.sessionId).some(dialog =>
                dialog.dialogId === dialogId && dialog.codeflareQuestionId && (dialog.kind === 'select' || dialog.kind === 'input'));
${cancel}`],
  [cancelClosed, cancelClosed.replace('const { outcome } = result;', 'const outcome = questionnaire ? { ...result.outcome, codeflareBrowserCancelled: true } : result.outcome;')],
  [closeEvent, closeEvent.replace('\n', '\n            ...(outcome.codeflareBrowserCancelled === true ? { codeflareBrowserCancelled: true } : {}),\n')],
]);

const files = new URL('dist/pi-web-plugins/files/browser/pi-web-plugin.js', root);
const filesSource = readFileSync(files, 'utf8');
const filesPatched = patchPiWebFilesImageOpen(filesSource);

// Stock registers this package in the shared user profile. Scope its entry
// point, not the user's settings, so a restored Code profile stays isolated.
const naming = new URL('dist/pi-packages/session-naming/extensions/index.js', root);
const namingSource = readFileSync(naming, 'utf8');
const namingEntry = 'export default function sessionNaming(pi) {';
const namingPatched = replaceReviewed(namingSource, [[namingEntry,
  `${namingEntry}\n    if (process.env.CODEFLARE_PI_WEB_DAEMON !== "1" || process.env.CODEFLARE_PI_TERMINAL_PID) return;`]]);

const privateInput = new URL('dist/pi-packages/private-input/browser/pi-web-plugin.js', root);
const privateInputSource = readFileSync(privateInput, 'utf8');
const privateInputPatched = patchPiWebPrivateInputForm(privateInputSource);

for (const [file, original, updated] of [[naming, namingSource, namingPatched], [path, source, patched], [index, documentSource, documentPatched],
  [routes, routesSource, routesPatched], [gateway, gatewaySource, gatewayPatched], [transcript, transcriptSource, transcriptPatched], [dialogs, dialogsSource, dialogsPatched],
  [dialogService, dialogServiceSource, dialogServicePatched], [files, filesSource, filesPatched], [privateInput, privateInputSource, privateInputPatched]]) {
  if (updated !== original) writeFileSync(file, updated);
}
