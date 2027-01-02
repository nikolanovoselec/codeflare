// Apply Codeflare's narrow UI fixes to the locked stock client at build time.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('./node_modules/@jmfederico/pi-web/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
if (manifest.name !== '@jmfederico/pi-web' || manifest.version !== '1.202612.6') {
  throw new Error('Review the client patches against the new Pi Web artifact');
}
const assets = new URL('dist/client/assets/', root);
const assetNames = readdirSync(assets);
const mains = assetNames.filter(name => /^main-[\w-]+\.js$/.test(name));
if (mains.length !== 1) throw new Error('Expected one pinned Pi Web main asset');
const path = new URL(join(mains[0]), assets);
const label = 'codeflarePickerModelLabel';
const modelKey = 'function mw(e){return`${e.provider}/${e.id}`}';
const modelLabels = [
  [modelKey, `function ${label}(e){return e.provider===\`codeflare-gateway\`&&e.name||e.id||\`\`}${modelKey}`],
  ['model:e.id}):e.id}</span>', `model:${label}(e)}):${label}(e)}</span>`],
  ['this.renderDefaultPin(n,e.name??e.id,e.enabled)', `this.renderDefaultPin(n,e.provider===\`codeflare-gateway\`?${label}(e):e.name??e.id,e.enabled)`],
  ['model:r}):r},description:n', `model:${label}(e)}):${label}(e)},description:n`],
  ['let t=e.model?.id??mC.t(`noModel`),n=e.model?.provider', `let t=e.model?.provider===\`codeflare-gateway\`?${label}(e.model):e.model?.id??mC.t(\`noModel\`),n=e.model?.provider`],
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
  // The split composer now derives its accessible name and tooltip separately
  // from its visible markup. Both must still use the same safe display text.
  requireReviewedBinding(source, ',n=e.model?.provider??``,r=n===``?t:`${n}/${t}`;');
  requireReviewedBinding(source, 'data-composer-action="model" aria-label=${r} title=${`${mC.t(`selectModel`)}: ${r}`}');
  return replaceReviewed(source, modelLabels);
}

export function patchPiWebUserText(source) {
  // The pending-source fallback is visible on first mount and on intent
  // replacement, including a final delta saved with its new ID. Use the
  // stock sanitized first pass for conversation rows; keep previews lazy.
  const boundary = 'this.preserveDeferredLayout=this.content===void 0||this.replacing||!e.has(`text`))}connectedCallback()';
  const embedded = 'location.pathname.startsWith(`/api/pi-web/`)&&this.closest(`article.msg.user, article.msg.assistant, .codeflare-workflow-result`)';
  const next = 'this.preserveDeferredLayout=this.content===void 0||this.replacing||!e.has(`text`),'
    + '(e.has(`intentKey`)&&this.content!==void 0&&this.text===this.displayedText&&this.closest(`article.msg.user`)||'
    + '(this.replacing||this.content===void 0)&&' + embedded + ')&&'
    + '(this.formatMarkdown(),this.phase===`preview`&&this.replacing&&this.showMarkdown()))}connectedCallback()';
  // The pinned preview pass only enhances fenced code. Rebuilding an already
  // formatted table without code would discard the reader's horizontal scroll.
  const preview = 'this.codeBlocks.previews&&this.contentRendering!==void 0?(this.phase=`preview`';
  // Mixed replies still need enhancement. Transfer each horizontal offset
  // only across that same text's preview pass, never to a corrected reply.
  const enhance = 'enhanceMarkdown(){this.notifyDeferredLayoutChanging()';
  const updated = 'updated(){this.phase!==`done`';
  return replaceReviewed(source, [
    [boundary, next],
    [preview, 'this.codeBlocks.previews&&this.contentRendering!==void 0&&!(this.parsed.codeBlocks?.length===0&&'
      + embedded + ')?(this.phase=`preview`'],
    [enhance, `enhanceMarkdown(){
      if(this.displayedText===this.text&&${embedded}){
        const offsets=Array.from(this.renderRoot.querySelectorAll('.table-scroll'),table=>table.scrollLeft);
        if(offsets.some(Boolean))this.codeflareTables={text:this.text,offsets};
      }
      this.notifyDeferredLayoutChanging()`],
    [updated, `updated(){
      const saved=this.codeflareTables;
      if(saved){
        this.codeflareTables=void 0;
        if(saved.text===this.text)this.renderRoot.querySelectorAll('.table-scroll').forEach((table,i)=>{
          if(saved.offsets[i])table.scrollLeft=saved.offsets[i];
        });
      }
      this.phase!==\`done\``],
  ]);
}

// Keep the stock tool-image projection (names, indices, gallery and Sources),
// but put it in the current activity group instead of closing that group.
function patchPiWebToolImages(source) {
  requireReviewedBinding(source, 'if(I7(t)){let e=L7(u);');
  requireReviewedBinding(source, 'function j7(e){let t=[];for(let n of e){if(n.kind!==`tool-image`)');
  requireReviewedBinding(source, 'function B7(e,t,n){let{outputs:r}=t');
  requireReviewedBinding(source, 'this.toolRendererSelection(e).renderer?.placement===`standalone`');
  requireReviewedBinding(source, 'l2(n,(e,t)=>i[t],(e,r)=>e.kind===`group`');
  requireReviewedBinding(source, 'function oC(e,t){return sC(t)??String(e)}');
  requireReviewedBinding(source, 'this.renderKeys=new B9,');
  requireReviewedBinding(source, 'r=Zl(this.machineId,this.sessionId),i=this.renderKeys.reconcile');
  requireReviewedBinding(source, 'i=this.groupDisclosureKey(e,t),a=this.isDisclosureOpen(i,r)');
  requireReviewedBinding(source, 'this.disclosures.applyToggle(e,r.open,n):this.transientDisclosures.set(e,r.open)');
  const sourcesKey = '`image-sources:${JSON.stringify([e.machineId,e.sessionId,i.message.entryId??i.index])}`';
  const project = 'if(l.length){s();let t={role:e.role,parts:l,...f};if(I7(t))';
  const render = 't.map(({message:t,index:i},a)=>l`';
  // The leading activity group and even its first gallery can grow in
  // either direction. Reuse a surviving member as the render origin. Keep
  // actual indices, gallery ordering and transcript anchors untouched.
  // Ordinary event rows use projected indices because parallel calls can
  // share an entry ID. Galleries use a separate key space and per-part keys.
  const groups = `function codeflareSourcesKey(e,i){return ${sourcesKey}}
  // The newest saved inspection survives both a prepend and a return to
  // the latest page. A pending output must not take its remembered choice.
  function codeflareInspectionBoundary(outputs,groupStart){
    const saved=outputs.findLast(row=>row.message.entryId);
    if(groupStart?.message.entryId&&(!saved||saved.index<groupStart.index))return groupStart;
    return saved??outputs.at(-1);
  }
  function codeflareActivity(view,rows){
    if(!location.pathname.startsWith('/api/pi-web/'))return rows;
    // Only fold the fresh display projection. A hidden separator must not
    // end a live group, inflate its count or reset its disclosure key.
    const groups=[];
    const summary=({message})=>message.source==='compaction'||message.source==='branch_summary';
    const hidden=item=>item.message.role==='system'&&!summary(item);
    let activity;
    for(const row of rows){
      if(activity&&row.kind==='message'){
        const {role,parts}=row.message;
        if(role==='system'||(role==='tool'&&parts.every(part=>part.type==='toolExecution'&&
          view.toolRendererSelection(part).renderer?.codeflareSilent?.(part))))continue;
      }
      // Pi Web puts SYSTEM thinking inside groups and counts every member.
      if(row.kind==='group'&&row.messages.some(hidden)){
        row.messages=row.messages.filter(item=>!hidden(item));
        if(!row.messages.length)continue;
        row.startIndex=row.messages[0].index;
        row.endIndex=row.messages.at(-1).index;
      }
      const ordinary=row.kind==='group'&&!row.messages.some(summary);
      if(ordinary&&activity){
        for(const item of row.messages)activity.messages.push(item);
        activity.endIndex=row.endIndex;
        continue;
      }
      groups.push(row);
      activity=ordinary?row:undefined;
    }
    const session=Zl(view.machineId,view.sessionId);
    const previous=view.codeflareActivity?.session===session?view.codeflareActivity:void 0;
    const imageKeys=previous?.imageKeys??new B9();
    const images=groups.flatMap(group=>group.kind==='group'?group.messages.filter(row=>row.kind==='tool-image'):[]);
    const keys=imageKeys.reconcile(session,images.map(row=>({
      slot:row.index+(view.codeflareSlotOffset??0),identity:sC(row.message)
    })));
    images.forEach((row,i)=>{row.mediaKey=keys[i]});
    const disclosures=new Map();
    const remember=(id,key,defaultOpen=false,initial)=>{
      disclosures.set(id,key);
      const old=previous?.disclosures.get(id)??initial;
      if(old===void 0||old===key)return;
      if(view.behaviors.rememberDisclosures){
        const open=view.isDisclosureOpen(old,defaultOpen);
        if(open===defaultOpen)return;
        view.disclosures.applyToggle(key,open,defaultOpen);
        view.disclosures.applyToggle(old,defaultOpen,defaultOpen);
      }else if(view.transientDisclosures.has(old)){
        view.transientDisclosures.set(key,view.transientDisclosures.get(old));
        view.transientDisclosures.delete(old);
      }
    };
    const origins=new Set();
    const origin=(type,rows)=>{
      const row=rows.find(item=>previous?.origins.has(type+item.mediaKey))??rows[0];
      origins.add(type+row.mediaKey);
      return row;
    };
    for(const group of groups){
      if(group.kind!=='group')continue;
      const hasImages=group.messages.some(row=>row.kind==='tool-image');
      if(!hasImages&&group!==groups.at(-1))continue;
      for(const row of group.messages)row.mediaKey??=oC(row.index+(view.codeflareSlotOffset??0),row.message);
      const start=origin('group:',group.messages);
      if(!hasImages){
        // A prepend can extend the live group before its first inspection.
        // Keep the surviving disclosure without changing tool-only rendering.
        group.liveImage=start;
        continue;
      }
      group.renderOrigin=start;
      group.activity=j7(group.messages);
      const last=group.messages.at(-1);
      if(last.kind==='tool-image')remember('end:'+last.mediaKey,view.groupDisclosureKey(group,false));
      if(group===groups.at(-1)){
        const outputs=group.messages.filter(row=>row.kind==='tool-image');
        const live=origin('live:',outputs);
        // Neither a pending inspection nor prepended history should take
        // the saved tool's key before its first inspection is saved.
        const initial=view.groupDisclosureKey({...group,liveImage:group.renderOrigin},true);
        group.liveImage=codeflareInspectionBoundary(outputs,group.renderOrigin);
        remember('live:'+live.mediaKey,view.groupDisclosureKey(group,true),!view.quietMode,initial);
      }
      for(const row of group.activity){
        if(row.kind!=='tool-images')continue;
        const first=origin('image:',row.outputs);
        row.mediaKey='gallery:'+first.mediaKey;
        remember(row.mediaKey,codeflareSourcesKey(view,codeflareInspectionBoundary(row.outputs)));
      }
    }
    view.codeflareActivity={session,origins,imageKeys,disclosures};
    return groups;
  }`;
  return replaceReviewed(source, [
    ['o=(e,t)=>{a.push({message:e,index:t})}', 'o=(e,t,n)=>{a.push({message:e,index:t,...n})}'],
    [project, 'if(l.length){let t={role:e.role,parts:l,...f};'
      + 'if(location.pathname.startsWith(`/api/pi-web/`)&&I7(t))return o(t,d,{kind:`tool-image`,toolName:L7(u)});'
      + 's();if(I7(t))'],
    ['this.groupedMessagesCache=M7(this.messages,', 'this.groupedMessagesCache=codeflareActivity(this,M7(this.messages,'],
    ['===`standalone`)),this.groupedMessagesCache}', '===`standalone`))),this.groupedMessagesCache}'],
    ['t.kind===`group`?t.startIndex:t.index,r=t.kind===`group`?t.messages[0]?.message:t.message',
      't.kind===`group`?t.renderOrigin?.index??t.startIndex:t.index,r=t.kind===`group`?(t.renderOrigin??t.messages[0])?.message:t.message'],
    ['function U7(e,{messages:t,startIndex:n},r=new Set){', groups + `
      function U7(e,{messages:t,startIndex:n,activity},r=new Set){
        const renderRows=render=>activity?l2(activity,row=>row.kind==='tool-images'?row.mediaKey:row.index,render):t.map(render);`],
    [render, 'renderRows(({message:t,index:i,kind,outputs},a)=>kind===`tool-images`?'
      + '(document.documentElement.matches(`html[data-codeflare-vibe-events]:not([data-codeflare-events-hidden])`)?B7(e,{outputs},r):c):l`'],
    ['oC(e.startIndex,e.messages[0]?.message)', 'oC(e.liveImage?.index??e.startIndex,(e.liveImage??e.messages[0])?.message)'],
    ['a=' + sourcesKey, 'a=codeflareSourcesKey(e,i.mediaKey===void 0?i:codeflareInspectionBoundary(r))'],
    ['[{part:r,output:t,anchor:n>0', '[{part:r,output:t,partIndex:i,anchor:n>0'],
    ['d.map((t,n)=>l`\n            <pi-web-transcript-image',
      '(i.mediaKey===void 0?d.map.bind(d):render=>l2(d,item=>JSON.stringify([item.output.mediaKey,item.partIndex]),render))((t,n)=>l`\n            <pi-web-transcript-image'],
  ]);
}

export function patchPiWebReviewTriage(source) {
  // Stock projects custom messages as SYSTEM rows, which embedded Chat hides.
  // Stock already discards display:false and omits display on saved visible rows.
  const row = 'return[Jf({role:`system`,parts:[{type:`customMessage`,customType:a,content:r,';
  return replaceReviewed(source, [[row, row.replace('role:`system`',
    'role:a===`pr-boundary-triage-report`||a===`pr-boundary-triage-correction`?`assistant`:`system`')]]);
}

const isQuestionnaire = dialog => `(${dialog}.codeflareQuestionId&&(${dialog}.kind==='select'||${dialog}.kind==='input')||${dialog}.kind==='select'&&${dialog}.options?.at(-1)?.endsWith('. Type something.')||${dialog}.kind==='input'&&(${dialog}.title.endsWith('\\n\\nType your answer:')||${dialog}.placeholder==='1,3; custom answer'))`;

function patchPiWebQuestionnaire(source) {
  // v5 renderers receive tool bodies and displayed custom messages, not
  // nested appendEntry records or the host's speaker frame. Project both
  // result sources once, without submitting or writing a transcript entry.
  const embedded = 'location.pathname.startsWith(`/api/pi-web/`)';
  requireReviewedBinding(source, 'aria-label=${W9.t(`yourAnswer`)}');
  const projector = 'function Zf(e){if(L(e,`role`)===`custom`&&Cp(e,`display`)===!1)return[];';
  requireReviewedBinding(source, 'let t=L(e,`role`),n=sp(t),r=Sp(e,`content`),i=cp(r,e),a=L(e,`customType`);');
  const history = 'return gp(t).filter(e=>e.parts.length>0)';
  const summary = String.raw`
    function codeflareReviewConsentParts(dialog) {
      if (dialog.kind !== 'select' || dialog.codeflareQuestionId) return null;
      const options = dialog.options ?? [];
      if (!(options.length === 1 && options[0] === 'Launch review' ||
            options.length === 2 && options[0] === 'Mark review complete' && options[1] === 'Launch review')) return null;
      const match = /^Review completion is missing for ([^\n]+)\.\n(Reason: [^\n]+)$/.exec(dialog.title);
      return match ? { question: 'How should Pi handle the missing review?', support: '\n' + match[1] + '\n' + match[2] } : null;
    }
    const codeflareQuestionTouches = new WeakMap();
    function codeflareQuestionScroll(event) {
      // Let the browser chain the gesture into Chat at either edge. Only
      // suppress Chat's pause-on-up intent while the question can consume it.
      const area = event.composedPath().find(node => node.matches?.('.open-card, .card-header') && node.scrollHeight > node.clientHeight);
      if (!area) return;
      let delta = event.deltaY;
      if (event.type === 'touchstart' || event.type === 'touchmove') {
        if (event.touches.length !== 1) return;
        const y = event.touches[0].clientY;
        const previous = codeflareQuestionTouches.get(area);
        codeflareQuestionTouches.set(area, y);
        if (event.type === 'touchstart' || previous === undefined) return;
        delta = previous - y;
      } else if (event.type === 'keydown') {
        if (['ArrowUp','PageUp','Home'].includes(event.key)) delta = -1;
        else if (['ArrowDown','PageDown','End'].includes(event.key)) delta = 1;
        else if (event.key === ' ') delta = event.shiftKey ? -1 : 1;
        else return;
      }
      if ((delta < 0 && area.scrollTop > 0) || (delta > 0 && area.scrollTop + area.clientHeight < area.scrollHeight - 0.5)) {
        event.stopPropagation();
      }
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
    function codeflareQuestionTimer(dialog, now, countdown) {
      if (!dialog.codeflareQuestionId || !dialog.title.startsWith('[Goal] Replace the current goal?\n\nCurrent goal:\n')) return countdown;
      const remaining = Math.ceil((Date.parse(dialog.timeoutAt) - (now || Date.now())) / 1000);
      if (!Number.isFinite(remaining)) return countdown;
      return remaining <= 0 ? 'Replacing goal…' : 'Replaces goal in ' + Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');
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
    function codeflareHasAnswer(messages, id) {
      return messages.some(row => row.parts?.some(part => part.codeflareQuestionnaire === true && part.codeflareDialogIds?.includes(id)));
    }
    function codeflareHistoryAnswers(rows) {
      if (!${embedded}) return rows;
      // A prepend mixes raw records with already projected live answers.
      // Match the live identities, never the displayed question or answer.
      const entries = new Set(), dialogs = new Set();
      return rows.filter(row => {
        const part = row.parts[0];
        if (row.role !== 'assistant' || row.parts.length !== 1 || part.codeflareQuestionnaire !== true) return true;
        const ids = Array.isArray(part.codeflareDialogIds) ? part.codeflareDialogIds : [];
        if (entries.has(row.entryId) || ids.some(id => dialogs.has(id))) return false;
        if (row.entryId) entries.add(row.entryId);
        for (const id of ids) if (typeof id === 'string' && id) dialogs.add(id);
        return true;
      });
    }
    function codeflareRetired(outcome) {
      const {kind, codeflareQuestionId:id} = outcome.dialog;
      if (!${embedded} || !id || (kind !== 'select' && kind !== 'input')) return false;
      if (outcome.reason === 'cancelled') return outcome.codeflareBrowserCancelled === true;
      return outcome.reason === 'answered';
    }
    function codeflareQuestionnaireSummary(e) {
    const t=L(e,\`role\`),a=L(e,\`customType\`);
    if(${embedded}&&Cp(e,\`display\`)!==!1&&(t===\`toolResult\`&&L(e,\`toolName\`)===\`ask_user_question\`&&Cp(e,\`isError\`)!==!0||t===\`custom\`&&a===\`codeflare-questionnaire-result\`)){
      const details=Sp(e,\`details\`);
      if(details?.cancelled===false&&Array.isArray(details.answers)){
        const escape=text=>text.replace(/[\x00-\x1f]+/g,' ').replace(/[\\\x60*_{}\[\]()<>#+.!|~&$-]/g,char=>'\\'+char);
        const answers=details.answers.flatMap(row=>{
          if(typeof row?.question!=='string')return [];
          const selected=row.kind==='multi'&&Array.isArray(row.selected)?row.selected.filter(label=>typeof label==='string'&&label.trim()):[];
          if(['option','custom','multi'].includes(row.kind)&&typeof row.answer==='string'&&row.answer.trim())selected.push(row.answer);
          const empty=row.kind==='multi'&&row.answer===null&&Array.isArray(row.selected)&&row.selected.length===0;
          if(!selected.length&&!empty)return [];
          return [escape(row.question).trimStart()+'  \n'+(row.automatic===true?'*Automatic answer:* ':'*Answer:* ')+(empty?'No options selected':selected.map(escape).join(', '))];
        });
        if(answers.length){
          const ids=Array.isArray(details.codeflareDialogIds)?details.codeflareDialogIds.filter(id=>typeof id==='string'&&id):[];
          const row=Jf({role:'assistant',parts:[{type:'text',codeflareQuestionnaire:true,codeflareDialogIds:ids,text:'### Questionnaire\n\n'+answers.join('\n\n')}]},e);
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
  const live = ['ym', 'Gm'].map(name => {
    const start = `function ${name}(e,t){let n=Mm(t);if(n!==void 0)return Em(e,n,!0);let r=Zf(t)`;
    const summaryCheck = `const summary=codeflareQuestionnaireSummary(t);
      if(summary){
        const duplicate=summary.entryId&&e.some(row=>row.entryId===summary.entryId)
          ||summary.parts[0].codeflareDialogIds.some(id=>codeflareHasAnswer(e,id));
        return duplicate?e:[...e,summary];
      }`;
    return [start, start.replace('{', '{' + summaryCheck)];
  });
  // Stock also renders ask-user context with this helper. Only the transcript
  // text branch has a part carrying the saved questionnaire marker.
  const part = 'function J7(e,t,n){return l`<formatted-text class="part"';
  const references = '\n          ${' + managed + '&&codeflareQuestion.references?l`<div class="codeflare-question-references">${codeflareQuestion.references.map(text=>l`<p dir="auto">${text}</p>`)}</div>`:null}';
  // Carry positive server acknowledgement through both the event and HTTP paths.
  const cancelProof = record => `...${record}.codeflareBrowserCancelled===!0?{codeflareBrowserCancelled:!0}:{},`;
  const cancelDecoders = [
    'type:`dialog.closed`,dialogId:ia(t,`dialogId`,128),reason:n,',
    'dialogId:ia(t,`dialogId`,128),reason:n,...r===void 0?{}:{answer:r},askedAt:',
  ];
  // A queued status or the previous answer's HTTP receipt can arrive after
  // dialog.opened. An omitted list in those updates is not a dialog.closed.
  // Leave snapshots, explicit lists and turn completion authoritative.
  const flush = 'this.pendingStatusBySession.clear();for(let t of e)this.applyStatus(t)';
  const status = 'applyStatus(e){let t=this.getState(),n=t.selectedSession?.id===e.sessionId';
  requireReviewedBinding(source, 'let n=e.outcome;if(n!==void 0){let e=this.getState().pendingDialogs.find(');
  return replaceReviewed(source, [
    [flush, flush.replace('applyStatus(t)', 'applyStatus(t,true)')],
    ['this.applyStatus(e.sessionStatus)', 'this.applyStatus(e.sessionStatus,n!==void 0)'],
    [status, `applyStatus(e,transient=false){
      const current=this.getState();
      if(transient && ${embedded} && e.isStreaming && e.pendingDialogs===undefined
          && current.selectedSession?.id===e.sessionId && current.pendingDialogs.length===1){
        const dialog=current.pendingDialogs[0];
        if(dialog.codeflareQuestionId && (dialog.kind==='input'||dialog.kind==='select'))
          e={...e,pendingDialogs:current.pendingDialogs};
      }
      let t=current,n=t.selectedSession?.id===e.sessionId`],
    [projector, summary + projector + 'const questionnaire=codeflareQuestionnaireSummary(e);if(questionnaire)return [questionnaire];'],
    [history, 'return codeflareHistoryAnswers(gp(t).filter(e=>e.parts.length>0))'],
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
    ...live, ['renderOpen(e){let t=', 'renderOpen(e){const codeflareQuestion=' + managed + '?codeflareQuestionParts(e):' + embedded + '?codeflareReviewConsentParts(e):null;let t='],
    [heading, namedHeading + references],
    [card, card + ' ?data-codeflare-questionnaire=${' + styled + '} ?data-codeflare-review-consent=${' + styled + '&&!(' + managed + ')}'],
    ['(e.options??[]).map(t=>l`', '(e.options??[]).map((t,index)=>l`'],
    [optionText, optionText.replace('>${t}', '>${' + managed + '&&index===0?codeflareQuestionnaireText(e,t,true):t}')],
    ['placeholder=${q5(e.placeholder)}', 'placeholder=${q5(' + managed + '&&!e.placeholder&&e.codeflareQuestionDisplay?.split(`,`)[3]>0?W9.t(`yourAnswer`):e.placeholder)}'],
    ['${t===void 0?null:l`' + countdown + '`}', '${t===void 0||' + styled + '?null:l`' + countdown + '`}'],
    ['${this.renderOpenBody(e)}', '${this.renderOpenBody(e,' + styled + '?codeflareQuestionTimer(e,this.countdownNow,t):void 0)}'],
    [body, body.replace('renderOpenBody(e)', 'renderOpenBody(e,t)').replace('renderSelectBody(e)', 'renderSelectBody(e,t)').replace('renderInputBody(e)', 'renderInputBody(e,t)')],
    ['renderSelectBody(e){', 'renderSelectBody(e,t){'], ['renderInputBody(e){', 'renderInputBody(e,t){'],
    [selectFooter, selectFooter + footerCountdown], [inputFooter, inputFooter + footerCountdown],
    ['l2(this.closedDialogs,e=>e.dialog.dialogId,e=>l`', 'l2(this.closedDialogs.filter(outcome=>!codeflareRetired(outcome)),e=>e.dialog.dialogId,e=>l`'],
    ['kind:n,title:ia(t,`title`,An),...A(`message`,aa(t,`message`,An)),',
      'kind:n,title:ia(t,`title`,An),...(typeof t.codeflareQuestionId===`string`&&/^[a-f0-9-]{36}$/.test(t.codeflareQuestionId)?{codeflareQuestionId:t.codeflareQuestionId,...(typeof t.codeflareQuestionDisplay===`string`&&/^(?:[0-9]{1,4},){4,9}[0-9]{1,4}$/.test(t.codeflareQuestionDisplay)?{codeflareQuestionDisplay:t.codeflareQuestionDisplay}:{})}:{}),...A(`message`,aa(t,`message`,An)),'],
    [openDialog, openDialog + ['wheel', 'touchstart', 'touchmove', 'keydown'].map(type =>
      ' @' + type + '=${' + managed + '?codeflareQuestionScroll:null}').join('')
      + '\n          ?data-codeflare-questionnaire-choices=${' + embedded + '&&e.kind==="select"&&e.codeflareQuestionId}'
      + '\n          ?data-codeflare-questionnaire-input=${' + embedded + '&&e.kind==="input"&&' + questionnaire + '}'],
    [part, 'function J7(e,t,n,codeflareQuestionnaire){return l`<formatted-text class=${codeflareQuestionnaire?`part codeflare-questionnaire`:`part`}'],
    [':J7(e,r,a)}if(t.type===`skillInvocation`)', ':J7(e,r,a,t.codeflareQuestionnaire)}if(t.type===`skillInvocation`)']]);
}

function patchPiWebNavigationDiagnostics(source) {
  const load = 'load:e=>v(_f(e),vf,{cache:`no-store`})';
  const save = 'return v(_f(e),vf,{method:`PUT`,body:JSON.stringify(r)})';
  const port = 'var bf={';
  const bridge = `const codeflareNavigationDiagnosticTimes = new Map();
function codeflareNavigationRequest(path, options, operation) {
  const base = location.pathname.match(/^\\/api\\/pi-web\\/[^/]+\\/g\\/[1-9][0-9]*\\/a\\/[a-f0-9-]{36}\\//)?.[0];
  let requestId;
  try { if (base) requestId = crypto.randomUUID(); } catch { /* Optional correlation. */ }
  if (!requestId) return v(path, vf, options);
  const headers = { 'x-codeflare-vibe-request-id': requestId };
  return v(path, vf, { ...options, headers }).catch(error => {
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
    [load, 'load:e=>codeflareNavigationRequest(_f(e),{cache:`no-store`},"navigation-load")'],
    [save, 'return codeflareNavigationRequest(_f(e),{method:`PUT`,body:JSON.stringify(r)},"navigation-save")']]);
}

function patchPiWebActivityPresentation(source) {
  const embedded = 'location.pathname.startsWith(`/api/pi-web/`)';
  // Reuse the stock transition, error reveal, and per-context state. In Vibe
  // the set records exceptions to a collapsed default instead of an open one.
  const collapsed = 'get collapsed(){return this.collapsedContexts.has(this.contextKey)}';
  const setCollapsed = 'setCollapsed(e){let t=new Set(this.collapsedContexts);e?t.add(this.contextKey):t.delete(this.contextKey),this.collapsedContexts=t}';
  const count = 'F7(a.map(e=>e.message),C7)';
  return replaceReviewed(source, [
    [collapsed, collapsed.replace('return ', 'return (' + embedded + ')!==')],
    [setCollapsed, setCollapsed.replace(';e?', ';((' + embedded + ')!==e)?')],
    [count, `F7(a.map(e=>e.message),${embedded}&&!s?e=>e.kind===\`events\`?b.list(Object.entries(e.roles).map(([role,count])=>W.t(\`roleCount\`,{role,count}))):C7(e):C7)`],
  ]);
}

function patchPiWebMessageActions(source) {
  // Only conversation-row menus move above the trigger. Keep the existing
  // horizontal positioning paths, including the stock inward reply edge.
  const placement = 'options:{placement:`inline-start-end`,padding:8}';
  const conversationMenu = 'this.matches(`article:is([data-speaker="user"], [data-speaker="assistant"], :has(formatted-text.codeflare-questionnaire)) > .message-frame--corner > .message-frame-header > pi-message-actions-menu`)';
  const userSide = 'this.closest(`article:is([data-speaker="user"], :has(formatted-text.codeflare-questionnaire))`)';
  // Native top-layer popovers are not clipped by the transcript's scrollport.
  const refresh = 'if(!rx(e.anchor)||!e.panel.isConnected){this.close();return}';
  const show = 'ax.push(this),this.refresh();let c=';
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
    [refresh, 'if(!rx(e.anchor)||!e.panel.isConnected||e.options?.keepOpen?.()===!1){this.close();return}'],
    [show, 'ax.push(this),this.refresh();if(this.current!==e)return;let c='],
    [sideHeight, 'g[`max-height`]=p(t.codeflareAbove?Math.max(0,m-c-d):u-c),i?g.left'],
    [sideTop, 't.codeflareAbove?g.bottom=p(window.innerHeight-m+d):' + sideTop],
    ['oe=re||ne<ae&&_>ne;', 'oe=t.codeflareAbove||re||ne<ae&&_>ne;'],
  ]);
}

function patchPiWebTodoPopup(source) {
  requireReviewedBinding(source, ',ox=class{constructor(e,t){this.host=e,this.getPopup=t,');
  const editor = 'WC=z([C(`prompt-editor`)],WC);';
  const position = 'function cx(e,t={},n){let r=e.getBoundingClientRect()';
  const observe = 'o.observe(n),o.observe(t),this.cleanups.push(()=>{o.disconnect()})';
  return replaceReviewed(source, [
    [editor, editor + `WC.prototype.codeflareTodoPopup=function(popup){
      if(!this.codeflareTodoController&&!popup)return;
      this.codeflareTodoController??=new ox(this,()=>this.codeflareTodo);
      this.codeflareTodo=popup;
      // Close synchronously before focusing the draft; opening uses the normal host lifecycle.
      if(!popup)this.codeflareTodoController.close();
      this.requestUpdate();
    };`],
    [position, 'function cx(e,t={},n){let r=(t.positionReference?.()??e).getBoundingClientRect()'],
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

function patchPiWebStartupDiscovery(source) {
  // Host binds one saved root under this cwd before publishing the attachment.
  // Race only passive stock catalog reads with loadMachines. Keep selection,
  // subscriptions, transcript loading and readiness in the stock controllers.
  requireReviewedBinding(source, 'pc={projects:');
  requireReviewedBinding(source, 'var hc={workspaceResolution:');
  requireReviewedBinding(source, 'gc={sessions:');
  requireReviewedBinding(source, 'Ec={...rc,...ic,...fc,...sc,...cc,...uc,...pc,...hc,...gc,');
  requireReviewedBinding(source, 'd=++this.routeRestoreSeq;this.routeRestoreDepth+=1;');
  const start = 'async loadProjectsAndRestoreRoute(){this.restoreSettingsRoute();let e=Lu();';
  const restore = 'this.withChatScrollTransition(()=>this.restoreRouteFor(n,!1))';
  const route = 'async restoreRouteFor(e,t,n=this.readWorkspaceRouteSurface(e),r,i=`current-url`){';
  const project = 'this.workspaces.selectProject(m,{workspaceId:a.workspaceId,sessionId:a.sessionId,updateUrl:!1,navigation:u})';
  const resolution = 'let o=await this.api.workspaceResolution(e.id,r),s=[...o.workspaces];';
  const workspace = 'this.selectWorkspace(c,{sessionId:t?.sessionId,updateUrl:t?.updateUrl,navigation:n})';
  const sessions = 't?.signal===void 0?await this.api.sessions(e.path,r):await this.api.sessions(e.path,r,{signal:t.signal})';
  return replaceReviewed(source, [
    [start, String.raw`${start}
      const startupUrl = new URL(location.href), query = startupUrl.searchParams;
      const startupSeq = this.routeRestoreSeq, cwd = '/home/user/workspace';
      const validId = id => !!id && /^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,126}[a-zA-Z0-9])?$/.test(id);
      let startup;
      if (/^\/api\/pi-web\/[a-z0-9]{8,24}\/g\/[1-9][0-9]*\/a\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/$/.test(startupUrl.pathname)
          && !startupUrl.hash && [...query.keys()].every(key =>
            ['machine','project','workspace','session','view','cfWorkflow'].includes(key) && query.getAll(key).length === 1)
          && (query.get('machine') ?? 'local') === 'local' && (query.get('cfWorkflow') ?? '2') === '2'
          && e.view === 'chat'
          && validId(e.projectId) && validId(e.workspaceId) && validId(e.sessionId)) {
        const projects = Ec.projects('local').catch(() => undefined);
        const workspaces = Ec.workspaceResolution(e.projectId, 'local').catch(() => undefined);
        const sessions = Ec.sessions(cwd, 'local').catch(() => undefined);
        const current = seq => location.href === startupUrl.href && this.routeRestoreSeq === seq;
        const read = async (pending, seq) => {
          if (!current(seq)) return;
          const value = await pending;
          if (current(seq)) return value;
        };
        startup = {
          projects: machine => machine === 'local' ? read(projects, startupSeq) : undefined,
          workspaces: (machine, project) => machine === 'local' && project === e.projectId
            ? read(workspaces, startupSeq + 1) : undefined,
          sessions: (machine, workspace) => machine === 'local' && workspace.projectId === e.projectId
            && workspace.id === e.workspaceId && workspace.path === cwd && workspace.isMain
            ? read(sessions, startupSeq + 1) : undefined,
        };
      }
    `],
    ['this.projects.loadProjects(),this.routeLocationMatchesUrl(n)', 'this.projects.loadProjects(startup),this.routeLocationMatchesUrl(n)'],
    ['async loadProjects(){let e=M(this.getState());', 'async loadProjects(startup){let e=M(this.getState());'],
    ['let t=await this.api.projects(e);', 'let t=(startup?await startup.projects(e):void 0)??await this.api.projects(e);'],
    [restore, 'this.withChatScrollTransition(()=>this.restoreRouteFor(n,!1,void 0,void 0,void 0,startup))'],
    [route, route.replace('i=`current-url`)', 'i=`current-url`,startup)')],
    [project, project.replace('navigation:u}', 'navigation:u,startup}')],
    [resolution, 'let o=(t?.startup?await t.startup.workspaces(r,e.id):void 0)??await this.api.workspaceResolution(e.id,r),s=[...o.workspaces];'],
    [workspace, workspace.replace('navigation:n}', 'navigation:n,startup:t?.startup}')],
    [sessions, sessions.replace('?await this.api.sessions(e.path,r)', '?(t?.startup?await t.startup.sessions(r,e):void 0)??await this.api.sessions(e.path,r)')],
  ]);
}

function patchPiWebStartupReads(source) {
  // In embedded Vibe, start inbox reads after the selected snapshot has
  // opened the exact native session. Leave standalone Pi Web unchanged.
  const embedded = 'location.pathname.startsWith(`/api/pi-web/`)';
  const inbox = 'Promise.resolve().then(()=>{if(this.isCurrentRefreshTarget(e))return this.refreshSessionNotifications(e.session,e.machineId)})';
  // Machine status changes can independently trigger an inbox refresh while
  // the selected snapshot is pending. Admit them only after the snapshot path
  // opens this selection, not a previous selection of the same session.
  const notify = 'await this.notifications?.refreshSelectedSession(e,t)';
  const refresh = 'refreshSelectedSession(e,t){let n=this.selectedTarget;if(this.disposed||n?.machineId!==t||n.sessionId!==e.id||n.cwd!==e.cwd';
  const reachable = '||!this.machineIsReachable(t))return Promise.resolve();let r=this.selectedGeneration,i=this.selectedRefresh;';
  const earlyInbox = `${inbox},this.selectedSessionRefreshes.request(t,async()=>`;
  const endSnapshot = 'this.selectedSessionRecoveryTarget===e&&(this.selectedSessionRecoveryTarget=void 0)}}}).catch(t=>';
  // The Terminal panel's invalidation refreshes inventory independently of
  // its badge. Neither read is available on embedded Chat's scoped transport.
  const terminal = `(${embedded}&&t.id===\`workspace.terminal\`)`;
  const badge = 'badge:i=>this.isContributionActive(e,n,i.machine.id,r)?t.badge?.(s(i)):void 0';
  const invalidate = 'onInvalidate:i=>this.isContributionActive(e,n,i.machine.id,r)?t.onInvalidate?.(s(i)):void 0';
  // Workspace deletion is a standalone Terminal feature. Skip its shared
  // refresh entry point, including on browser resume, without widening Host access.
  const deletionRuns = 'async refreshWorkspaceDeletionRuns(){let e=M(this.state),t=this.state.selectedProject,n=mk(this.state);if(';
  return replaceReviewed(source, [
    [notify, `await this.notifications?.refreshSelectedSession(e,t,${embedded})`],
    [refresh + reachable, refresh.replace('(e,t)', '(e,t,afterSnapshot)') + `)return Promise.resolve();
      if(${embedded}){
        if(afterSnapshot)this.codeflareInboxGeneration=this.selectedGeneration;
        else if(this.codeflareInboxGeneration!==this.selectedGeneration)return Promise.resolve();
      }
      if(${reachable.slice(2)}`],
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
  requireReviewedBinding(source, 'function Kf(e){let t=[];for(let n of e){let e=Zf(n);');
  const merge = 'let i=this.transcripts.mergeHistory(a,r);';
  const commit = 'this.setState(i)}catch(e){this.reportSessionError(t,n,e,r)}';
  const request = 'this.loadMoreRequested=!0,this.onLoadMore()';
  // Lit can batch both loading transitions into one update. In that case
  // updated(loadingMore) never clears the non-reactive native request latch.
  const settled = `this.loadMoreRequested=!0,(()=>{
    if(!location.pathname.startsWith('/api/pi-web/'))return this.onLoadMore();
    const session=this.sessionId,machine=this.machineId;
    const pending=this.onLoadMore();
    if(!pending?.then)return;
    this.codeflareEarlierPage=pending;
    const release=()=>{
      if(this.codeflareEarlierPage!==pending)return;
      this.codeflareEarlierPage=undefined;
      if(this.sessionId!==session||this.machineId!==machine||this.loadingMore)return;
      this.loadMoreRequested=false;
      this.requestUpdate();
      this.dispatchEvent(new Event('codeflare-transcript-readiness',{bubbles:true,composed:true}));
    };
    pending.then(release,release);
  })()`;
  // Only the unsaved render fallback uses a projected slot. Keep stock
  // entry identities, transcript indices, page cursors and anchors intact.
  const slot = 'slot:JSON.stringify([e.kind,n,r?.role])';
  return replaceReviewed(source, [
    [request, settled],
    [slot, 'slot:JSON.stringify([e.kind,n+(this.codeflareSlotOffset??0),r?.role])'],
    [merge + commit, `${merge}
    if(location.pathname.startsWith(\`/api/pi-web/\`)){
      const current=this.getState();
      const added=current.messagePageStart-i.messagePageStart;
      if(i.messagePageEnd===current.messagePageEnd && added>=0 && added<=r.messages.length){
        i.messages=added ? Kf([...r.messages.slice(0,added),...current.messages]) : current.messages;
      }
    }
    ${commit}`]]);
}

function patchPiWebSnapshotRecovery(source) {
  // Reuse the stock bounded backoff and selection guard. Only the embedded
  // transcript GET gains HTTP retries; writes and standalone recovery do not.
  const embedded = 'location.pathname.startsWith(`/api/pi-web/`)';
  const snapshot = 'if(e.recoverNetwork!==!0)await n();else{this.selectedSessionRecoveryTarget=e;try{await rg(n,()=>this.isCurrentRefreshTarget(e))}';
  const retry = 'async function rg(e,t){';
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
    [snapshot, `if(e.recoverNetwork!==!0&&!${embedded})await n();else{this.selectedSessionRecoveryTarget=e;try{await rg(n,()=>this.isCurrentRefreshTarget(e),${embedded})}`],
    [retry, 'async function rg(e,t,retrySnapshotHttp){'],
    [eligible, 'if(r===void 0||!(e instanceof ie||retrySnapshotHttp&&e?.name===`HttpRequestError`&&[408,500,502,503,504].includes(e.status)))throw e;'],
    [commit, recovered],
  ]);
}

function patchPiWebPrivateInputRenderer(source) {
  const rendererUpdate = 'let t=e.get(`request`),n=tC(t)!==tC(this.request);';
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
  return replaceReviewed(source, [[header, method + header], [viewer, scopedViewer], [open, imageOpen]]);
}

const source = readFileSync(path, 'utf8');
// A managed answer closes on dialog confirmation, not on transcript delivery.
// Release filtered outcomes through the same callback as ordinary dismissal.
const updateHistory = 'super.update(e)}updated(e){e.has(`loadingMore`)';
const notifyHistory = `super.update(e)}updated(e){
  if(location.pathname.startsWith(\`/api/pi-web/\`)){
    if(e.has('historyReady')||e.has('sessionId')||e.has('onLoadMore')||e.has('messageStart')||e.has('loadingMore'))this.dispatchEvent(new Event('codeflare-transcript-readiness',{bubbles:true,composed:true}));
    if(e.has('closedDialogs'))for(const outcome of this.closedDialogs){
      if(codeflareRetired(outcome))this.onDismissClosedDialog?.(outcome.dialog.dialogId);
    }
  }
  e.has(\`loadingMore\`)`;
const chromePatched = [patchPiWebModelPicker, patchPiWebUserText, patchPiWebFilesChevron, patchPiWebStartupDiscovery, patchPiWebStartupReads,
  patchPiWebLiveHistory, patchPiWebSnapshotRecovery, patchPiWebReviewTriage, patchPiWebQuestionnaire, patchPiWebToolImages, patchPiWebActivityPresentation, patchPiWebNavigationDiagnostics, patchPiWebMessageActions, patchPiWebTodoPopup, patchPiWebPrivateInputRenderer].reduce((asset, patch) => patch(asset), source);
const patched = replaceReviewed(chromePatched, [[updateHistory, notifyHistory]]);
function patchPiWebStartupDocument(documentSource) {
  const entrypoints = assetNames.filter(name => /^index-[\w-]+\.js$/.test(name));
  if (entrypoints.length !== 1) throw new Error('Expected one pinned Pi Web document entry');
  const [entrypoint] = entrypoints;
  const documentEntry = `<script type="module" crossorigin src="./assets/${entrypoint}"></script>`;
  const entryPath = new URL(entrypoint, assets);
  const entrySource = readFileSync(entryPath, 'utf8');
  // The client can reveal before iframe load. Signal the embedding frame at
  // the actual marker removal, without sending session data across origins.
  const clear = 'delete document.documentElement.dataset.piWebLoading';
  const entryPatched = replaceReviewed(entrySource, [[clear,
    clear + ",window.frameElement?.dispatchEvent(new Event('codeflare-loader-cleared'))"]]);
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
  const html = replaceReviewed(documentSource, [
    ['<html lang="en" data-pi-web-loading>', '<html lang="en" data-pi-web-loading data-codeflare-transcript-readiness>'],
    [documentEntry, [...preloads, documentEntry].join('\n    ')],
  ]);
  return { html, entry: [entryPath, entrySource, entryPatched], styles: patchStartupStyles(startupChunks.find(name => name.startsWith('styles-'))) };
}

// Serve the image-owned rules with the pinned styles chunk. Stock registers
// document and shadow roots here long before remote plugins finish loading.
function patchStartupStyles(name) {
  const file = new URL(name, assets);
  const source = readFileSync(file, 'utf8');
  const footer = readFileSync(new URL('./codeflare-chrome/browser/footer.css', import.meta.url), 'utf8');
  const register = 'registerRoot(e,t={}){let n=t.sharedUi===!0;';
  const adopt = 'e.adoptedStyleSheets=[...e.adoptedStyleSheets.filter(e=>!i.has(e)),...a,...n]';
  const prepare = `if(location.pathname.startsWith('/api/pi-web/') && document.documentElement.hasAttribute('data-codeflare-transcript-readiness')){
    if(!this.codeflareSheet){
      this.codeflareSheet=new CSSStyleSheet();
      this.codeflareSheet.replaceSync(${JSON.stringify(footer)});
      const root=document.documentElement;
      root.setAttribute('data-codeflare-vibe-events','');
      root.setAttribute('data-codeflare-events-hidden','');
      root.setAttribute('data-codeflare-startup-styles','');
      // Fetch independently of window load: neither slow images nor a stalled
      // font response should hold up the other startup milestones.
      fetch('/fonts/mono.css',{mode:'same-origin',redirect:'error'}).then(async response=>{
        if(!response.ok)return;
        const fonts=new CSSStyleSheet();
        fonts.replaceSync((await response.text()).replaceAll("url('./", "url('/fonts/"));
        document.adoptedStyleSheets=[...document.adoptedStyleSheets,fonts];
      }).catch(()=>{});
    }
    if(e.host?.matches('chat-view,prompt-editor'))e.host.setAttribute('data-codeflare-embedded-vibe','');
  }`;
  const updated = replaceReviewed(source, [
    [register, register + prepare],
    [adopt, `if(this.codeflareSheet){
      i.add(this.codeflareSheet);
      if(this.roots.has(e))a.push(this.codeflareSheet);
    }${adopt}`],
  ]);
  return [file, source, updated];
}

// Both managed Web processes import the SDK. Use the selected Pi release's
// own bundle, not a second installation or a traversal of its loose modules.
const runtime = new URL('dist/piRuntime.js', root);
const runtimeSource = readFileSync(runtime, 'utf8');
const runtimePatched = replaceReviewed(runtimeSource, [['const sdk = await import(entry);',
  `const managed = process.env.CODEFLARE_PI_WEB_DAEMON === "1";
        if (managed && !entry.endsWith("/dist/index.js")) throw new Error("Unexpected managed Pi SDK entry");
        const sdk = await import(managed ? new URL("./bundle/index.js", entry).href : entry);`]]);

const index = new URL('dist/client/index.html', root);
const documentSource = readFileSync(index, 'utf8');
const { html: documentPatched, entry, styles } = patchPiWebStartupDocument(documentSource);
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

for (const [file, original, updated] of [entry, styles, [runtime, runtimeSource, runtimePatched], [naming, namingSource, namingPatched], [path, source, patched], [index, documentSource, documentPatched],
  [routes, routesSource, routesPatched], [gateway, gatewaySource, gatewayPatched], [transcript, transcriptSource, transcriptPatched], [dialogs, dialogsSource, dialogsPatched],
  [dialogService, dialogServiceSource, dialogServicePatched], [files, filesSource, filesPatched], [privateInput, privateInputSource, privateInputPatched]]) {
  if (updated !== original) writeFileSync(file, updated);
}
