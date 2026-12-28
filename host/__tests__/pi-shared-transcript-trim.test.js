import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {importPiExtension} from './fixtures/pi-extension-module.mjs';
const {registerMemoryVault}=await importPiExtension('memory-vault');
const jsonl=rows=>rows.map(e=>JSON.stringify(e)+'\n').join('');
function fixture(t,{protectedFloor=false,extra=0}={}){
 const root=fs.mkdtempSync(join(tmpdir(),'shared-trim-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const file=join(root,'session.jsonl'),rows=[{type:'session',version:3,id:'fixture'}];fs.writeFileSync(file,jsonl(rows));
 const append=row=>{const entry={id:'e'+rows.length,parentId:rows.length===1?null:rows.at(-1).id,...row};rows.push(entry);fs.appendFileSync(file,jsonl([entry]));return entry;};
 if(protectedFloor)append({type:'message',message:{role:'user',content:[{type:'text',text:'x'.repeat(50_100_000)}]}});
 else for(let n=0;n<25;n++)append({type:'message',message:{role:'assistant',content:[{type:'text',text:'x'.repeat(2_004_000)}]}});
 for(let i=0;i<extra;i++)append({type:'custom',customType:'opaque',data:{keep:i}});
 const kept=append({type:'message',message:{role:'user',content:'Current user 1'}});append({type:'compaction',firstKeptEntryId:kept.id,summary:'Current authoritative summary'});append({type:'custom',customType:'rpiv-todo-state',data:{tasks:[{id:1,subject:'Current task',status:'in_progress'}],nextId:2}});
 const paths={vaultRoot:join(root,'Vault'),cacheDir:join(root,'cache'),memoryCounterDir:join(root,'counters'),memoryPromptFile:join(root,'memory.md'),vaultPromptFile:join(root,'vault.md'),vaultManifestFile:join(root,'Vault/graphify-out/manifest.json'),vaultInitializationFile:join(root,'Vault/graphify-out/initialized'),vaultMarkerFile:join(root,'marker')};fs.writeFileSync(paths.memoryPromptFile,'Frozen capture');fs.writeFileSync(paths.vaultPromptFile,'Vault capture');
 const handlers=new Map(),tools=new Map(),sent=[];let id=0;
 const ctx={sessionManager:{getSessionId:()=> 'fixture',getSessionFile:()=>file,getHeader:()=>rows[0],getBranch:()=>rows.slice(1),getLeafId:()=>rows.at(-1).id}};
 const pi={on(name,fn){const list=handlers.get(name)||[];list.push(fn);handlers.set(name,list);},registerTool(tool){tools.set(tool.name,tool);},getActiveTools:()=>[],getAllTools:()=>[{name:'subagent'}],setActiveTools(){},sendMessage(message){sent.push(message);}};
 registerMemoryVault(pi,{paths,now:()=>Date.parse('2026-11-04T00:00:00Z'),randomUUID:()=>`00000000-0000-4000-8000-${String(++id).padStart(12,'0')}`});
 const emit=(name,event={})=>{for(const fn of handlers.get(name)||[])fn(event,ctx);};emit('session_start');emit('before_agent_start',{prompt:'Current user 1'});
 fs.mkdirSync(join(paths.vaultRoot,'Notes'),{recursive:true});fs.writeFileSync(join(paths.vaultRoot,'Notes/new.md'),'New Vault decision');
 for(let n=2;n<=21;n++)append({type:'message',message:{role:'user',content:'Current user '+n}});
 emit('before_agent_start',{prompt:'Current user 21'});const stop={message:{role:'assistant',stopReason:'stop',content:[]}};
 const shared=()=>sent.filter(m=>m.customType==='background-extraction-launch');
 const trimItem=()=>shared().flatMap(m=>m.details.items).find(i=>i.jobType==='transcript-trim');
 const child=(item=trimItem())=>({sessionManager:{getHeader:()=>({id:'child',parentSession:file}),getBranch:()=>[{type:'message',message:{role:'user',content:item.request.prompt}}]}});
 return{root,file,rows,paths,ctx,append,emit,sent,tools,stop,shared,trimItem,child};
}
test('REQ-MEM-015 AC3: memory Vault and trim share one extraction launch and queued-boundary deduplication',t=>{
 const f=fixture(t);f.emit('turn_end',f.stop);const launches=f.shared();assert.equal(launches.length,1);assert.deepEqual(launches[0].details.items.map(i=>i.jobType).sort(),['memory-capture','transcript-trim','vault-extract']);assert.match(launches[0].content,/Extraction jobs ready/);
 f.emit('turn_end',f.stop);f.emit('agent_settled');assert.deepEqual(f.shared(),launches);assert.equal(f.sent.some(m=>['transcript-trim-start','transcript-trim-retry'].includes(m.customType)),false);
});
test('REQ-MEM-030 AC2: one scoped local trim call reaches budget and verifies parent before return',async t=>{
 const f=fixture(t);f.emit('turn_end',f.stop);const item=f.trimItem(),request=JSON.parse(fs.readFileSync(item.request.prompt.match(/^VARS_FILE=(.+)$/m)[1]));const before=fs.readFileSync(f.file),ids=f.ctx.sessionManager.getBranch().map(e=>e.id);
 const result=await f.tools.get('transcript_trim').execute('trim',{operation:'trim'},undefined,undefined,f.child());const outcome=JSON.parse(result.content[0].text);assert.equal(outcome.withinTarget,true);assert.equal(outcome.committed,true);assert.ok(outcome.candidateBytes>=15_000_000&&outcome.candidateBytes<=25_000_000);assert.ok(outcome.candidateBytes<=outcome.budgetBytes&&outcome.budgetBytes<=request.candidateBudget);assert.ok(!fs.readFileSync(f.file).equals(before));assert.equal(fs.existsSync(request.directory),false);
 assert.ok(fs.statSync(f.file).size>=15_000_000&&fs.statSync(f.file).size<=25_000_000);const persisted=fs.readFileSync(f.file,'utf8').trimEnd().split('\n').map(JSON.parse);for(const row of persisted)assert.deepEqual(row,f.rows.find(original=>original.id===row.id));assert.deepEqual(f.ctx.sessionManager.getBranch().map(e=>e.id).slice(0,ids.length),ids);assert.equal(fs.existsSync(request.directory),false);
});
test('REQ-MEM-030 AC7: a whole-line cut below minimum refuses without replacing history',async t=>{
 const f=fixture(t,{protectedFloor:true});f.emit('turn_end',f.stop);const before=fs.readFileSync(f.file),item=f.trimItem(),request=JSON.parse(fs.readFileSync(item.request.prompt.match(/^VARS_FILE=(.+)$/m)[1]));
 await assert.rejects(f.tools.get('transcript_trim').execute('trim',{operation:'trim'},undefined,undefined,f.child()),/retained-output-below-minimum/);
 assert.equal(fs.existsSync(request.candidateFile),false);assert.ok(fs.readFileSync(f.file).equals(before));
});
test('REQ-MEM-030 AC1: abort cancels uncommitted trim without fresh launches or counter advancement',t=>{
 const f=fixture(t);f.emit('turn_end',f.stop);const launch=f.shared()[0],count=fs.readFileSync(join(f.paths.memoryCounterDir,'fixture.count'),'utf8');f.append({type:'custom_message',...launch});f.emit('agent_settled',{aborted:true});f.emit('turn_end',f.stop);f.emit('agent_settled');assert.deepEqual(f.shared(),[launch]);assert.equal(fs.readFileSync(join(f.paths.memoryCounterDir,'fixture.count'),'utf8'),count);
});
test('REQ-MEM-030 AC6: resumed work recovers an aborted delivery after the stale worker reports Done', async t => {
  const f = fixture(t);
  const trims = () => f.shared().flatMap(m => m.details.items).filter(i => i.jobType === 'transcript-trim');
  const run = item => f.tools.get('transcript_trim').execute('trim', { operation: 'trim' }, undefined, undefined, f.child(item));
  f.emit('turn_end', f.stop);
  const original = f.trimItem();
  f.append({ type: 'custom_message', ...f.shared()[0] });
  f.append({ type: 'message', message: { role: 'assistant', stopReason: 'aborted', content: [] } });
  f.emit('turn_end', { outcome: 'aborted' });
  f.emit('agent_settled', { aborted: true });
  f.append({ type: 'message', message: { role: 'user', content: '<task-notification>background only' } });
  f.emit('agent_settled');
  assert.deepEqual(trims(), [original]);

  const prompt = 'Continue the interrupted work';
  f.append({ type: 'message', message: { role: 'user', content: prompt } });
  f.emit('before_agent_start', { prompt });
  f.emit('agent_settled');
  assert.deepEqual(trims(), [original], 'a pending launch alone is not a failed call');
  f.append({ type: 'message', message: { role: 'assistant', content: [
    { type: 'toolCall', id: 'late', name: 'subagent', arguments: original.request },
  ] } });
  f.append({ type: 'message', message: { role: 'toolResult', toolName: 'subagent', toolCallId: 'late',
    details: { status: 'background', subagentType: 'transcript-trim', agentId: 'old-worker' } } });
  await assert.rejects(run(original), { code: 'ENOENT' });
  f.emit('turn_end', f.stop);
  assert.deepEqual(trims(), [original], 'a running stale worker must settle first');
  f.append({ type: 'custom', customType: 'subagents:record', data: {
    type: 'transcript-trim', id: 'old-worker', status: 'completed', completedAt: Date.now(),
  } });
  f.emit('agent_settled');
  const [, fresh] = trims();
  assert.ok(fresh, 'the next owner boundary must recover without twenty more prompts');
  assert.notEqual(fresh.requestId, original.requestId);
  assert.equal(fresh.reminder, 1);
  assert.ok(fs.statSync(f.file).size > 50_000_000);
  f.append({ type: 'custom_message', ...f.shared().at(-1) });
  f.emit('agent_settled');
  assert.deepEqual(trims(), [original, fresh]);
  await assert.rejects(run(original), { code: 'ENOENT' });
  const result = await run(fresh);
  assert.equal(result.details.status, 'trimmed');
  assert.equal(result.details.committed, true);
  assert.equal(fs.statSync(f.file).size, result.details.after);
  assert.ok(result.details.after >= 15_000_000 && result.details.after <= 25_000_000);
  f.emit('agent_settled');
  assert.deepEqual(trims(), [original, fresh]);
});

test('REQ-MEM-030 AC2: model-facing contract omits large internal branch ownership arrays',async t=>{
 const f=fixture(t,{extra:20_001});f.emit('turn_end',f.stop);const item=f.trimItem(),path=item.request.prompt.match(/^VARS_FILE=(.+)$/m)[1],before=fs.readFileSync(path);
 const result=await f.tools.get('transcript_trim').execute('contract',{operation:'contract'},undefined,undefined,f.child());const text=result.content[0].text,v=JSON.parse(text);assert.ok(Buffer.byteLength(text)<12_000);assert.equal(v.request.branchIds,undefined);assert.ok(v.request.branchEntryCount>20_000);assert.ok(fs.readFileSync(path).equals(before));assert.ok(JSON.parse(before).branchIds.length>20_000);
});

test('REQ-MEM-030: an abort before dispatch keeps the automatic size check for resumed user work', t => {
  const f = fixture(t);
  f.append({ type: 'message', message: { role: 'assistant', stopReason: 'aborted', content: [] } });
  f.emit('turn_end', { outcome: 'aborted' });
  f.emit('agent_settled', { aborted: true });
  assert.equal(f.shared().length, 0);

  // Advance the same branch without crossing another capture boundary.
  const retry = 'Continue the interrupted turn';
  f.append({ type: 'message', message: { role: 'user', content: retry } });
  f.emit('before_agent_start', { prompt: retry });
  f.append({ type: 'message', message: { role: 'assistant', stopReason: 'aborted', content: [] } });
  f.emit('turn_end', { outcome: 'aborted' });
  f.emit('agent_settled', { aborted: true });
  assert.equal(f.shared().length, 0);

  f.append({ type: 'message', message: { role: 'user', content: '<task-notification>background only' } });
  f.emit('agent_settled');
  assert.equal(f.trimItem(), undefined);
  const prompt = 'Resume the interrupted turn';
  f.append({ type: 'message', message: { role: 'user', content: prompt } });
  f.emit('before_agent_start', { prompt });
  f.emit('turn_end', f.stop);
  f.emit('agent_settled');
  const jobs = f.shared().flatMap(message => message.details.items);
  assert.deepEqual(jobs.map(item => item.jobType).sort(), ['memory-capture', 'transcript-trim', 'vault-extract']);
  assert.equal(f.trimItem().reminder, 0, 'an undispatched check spends no attempt');
});

test('REQ-MEM-030: a second abort on a sibling branch cannot inherit an undispatched trim check', t => {
  const f = fixture(t);
  const parentId = f.ctx.sessionManager.getLeafId();
  const aborted = { role: 'assistant', stopReason: 'aborted', content: [] };
  const first = f.append({ type: 'message', message: aborted });
  f.emit('turn_end', { outcome: 'aborted' });
  f.emit('agent_settled', { aborted: true });

  // Keep the first leaf in the same session file, outside the selected branch.
  f.append({ type: 'message', parentId, message: { role: 'user', content: 'Take a different path' } });
  f.ctx.sessionManager.getBranch = () => f.rows.slice(1).filter(entry => entry.id !== first.id);
  f.emit('before_agent_start', { prompt: 'Take a different path' });
  f.append({ type: 'message', message: aborted });
  f.emit('turn_end', { outcome: 'aborted' });
  f.emit('agent_settled', { aborted: true });

  const prompt = 'Continue on the sibling branch';
  f.append({ type: 'message', message: { role: 'user', content: prompt } });
  f.emit('before_agent_start', { prompt });
  f.emit('turn_end', f.stop);
  f.emit('agent_settled');
  assert.deepEqual(f.shared().flatMap(message => message.details.items.map(item => item.jobType)).sort(),
    ['memory-capture', 'vault-extract']);
});

test('REQ-MEM-015 AC6: all three jobs retry terminal spawn errors once per failure through give-up', async () => {
  const { extractionTranscriptFacts, extractionDue, buildPublicExtractionRequest, buildPublicTranscriptTrimRequest } = await importPiExtension('memory-vault-helpers');
  for (const job of ['memory-capture', 'vault-extract', 'transcript-trim']) {
    const requestId = '00000000-0000-4000-8000-000000000001';
    const entries = [];
    const next = () => extractionDue(extractionTranscriptFacts({ entries, requestId, job, now: Date.now(), successQualifies: () => false }));
    for (let reminder = 0; reminder < 6; reminder++) {
      assert.deepEqual(next(), { kind: 'launch', reminder }, job);
      const spec = { requestId, job, reminder, promptFile: '/prompt', varsFile: '/vars' };
      const request = job === 'transcript-trim' ? buildPublicTranscriptTrimRequest(spec) : buildPublicExtractionRequest(spec);
      entries.push({ type: 'custom_message', customType: 'background-extraction-launch', details: { items: [{ jobType: job, requestId, reminder, request }] } });
      assert.equal(next().kind, 'none');
      const id = `attempt-${reminder}`;
      entries.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id, name: 'subagent', arguments: request }] } });
      assert.equal(next().kind, 'none');
      const failure = { type: 'message', message: { role: 'toolResult', toolName: 'subagent', toolCallId: id, isError: true, details: {},
        content: [{ type: 'text', text: 'Worker failed to start' }] } };
      entries.push(failure, failure);
      if (!reminder) {
        entries.push({ type: 'custom_message', customType: 'subagent-notification', content: `<tool-use-id>${id}</tool-use-id><status>Stopped (user request)</status>` });
        assert.equal(next().kind, 'none');
        entries.pop();
      }
    }
    assert.deepEqual(next(), { kind: 'giveup' });
    entries.push({ type: 'custom_message', customType: 'background-extraction-giveup', details: { items: [{ jobType: job, requestId }] } });
    assert.equal(next().kind, 'none');
  }
});
