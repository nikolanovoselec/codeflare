import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {importPiExtension} from './fixtures/pi-extension-module.mjs';
const {registerMemoryVault}=await importPiExtension('memory-vault');
const jsonl=rows=>rows.map(e=>JSON.stringify(e)+'\n').join('');
test('REQ-AGENT-330: stock manual trim request at or below 25 MB is already compliant and leaves the file unchanged', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'trim-under-cap-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const header = { type: 'session', id: 'fixture', version: 3 };
  const file = join(root, 'session.jsonl');
  const message = { type: 'message', id: 'message', parentId: null, message: { role: 'user', content: '' } };
  const paths = { vaultRoot: join(root, 'Vault'), cacheDir: join(root, 'cache'), memoryCounterDir: join(root, 'counters'),
    memoryPromptFile: join(root, 'memory.md'), vaultPromptFile: join(root, 'vault.md'), vaultManifestFile: join(root, 'manifest.json'),
    vaultInitializationFile: join(root, 'initialized'), vaultMarkerFile: join(root, 'marker') };
  const tools = new Map();
  registerMemoryVault({ on() {}, registerTool(tool) { tools.set(tool.name, tool); }, getActiveTools: () => [], getAllTools: () => [], setActiveTools() {} }, { paths });
  const ctx = { sessionManager: { getSessionId: () => header.id, getSessionFile: () => file, getHeader: () => header, getBranch: () => [message] } };
  for (const size of [1000, 25_000_000]) {
    message.message.content = '';
    message.message.content = 'x'.repeat(size - Buffer.byteLength(jsonl([header, message])));
    const bytes = jsonl([header, message]);
    fs.writeFileSync(file, bytes);
    const result = await tools.get('transcript_trim').execute('manual', { operation: 'request' }, undefined, undefined, ctx);
    assert.equal(result.details.status, 'already-compliant');
    assert.equal(result.details.committed, false);
    assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  }
});

test('REQ-AGENT-330: automatic cadence does not supersede a pending manual trim', async t => {
  const { registerActiveSessionTranscriptTrimming } = await importPiExtension('active-session-transcript-trimming');
  const dir = fs.mkdtempSync(join(tmpdir(), 'trim-cadence-race-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.jsonl');
  const header = { type: 'session', id: 'fixture', version: 3 };
  const row = { type: 'message', id: 'message', parentId: null, message: { role: 'user', content: 'x'.repeat(25_000_001) } };
  fs.writeFileSync(file, jsonl([header, row]));
  const ctx = { sessionManager: { getSessionId: () => header.id, getSessionFile: () => file, getHeader: () => header, getLeafId: () => row.id, getBranch: () => [row] } };
  const tools = new Map();
  const trim = registerActiveSessionTranscriptTrimming({ registerTool(tool) { tools.set(tool.name, tool); }, on() {} });
  trim.markDue(ctx);
  assert.equal(trim.collect(ctx), undefined, 'automatic-only cadence skips a transcript below 50 MB');
  const asked = await tools.get('transcript_trim').execute('manual', { operation: 'request' }, undefined, undefined, ctx);
  assert.equal(asked.details.status, 'scheduled');
  trim.markDue(ctx);
  assert.equal(trim.collect(ctx)?.jobType, 'transcript-trim');
  trim.cancel();
});

for (const size of [25_000_001, 50_100_000]) test(`REQ-MEM-030 / REQ-AGENT-330: stock manual trim at ${size} bytes uses the shared worker and persists the retained suffix`,async t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'trim-request-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const file=join(root,'session.jsonl'),rows=[{type:'session',version:3,id:'fixture'}];fs.writeFileSync(file,jsonl(rows));
 const append=row=>{const entry={id:'e'+rows.length,parentId:rows.length===1?null:rows.at(-1).id,...row};rows.push(entry);fs.appendFileSync(file,jsonl([entry]));return entry;};
 const old=append({type:'message',message:{role:'assistant',content:[{type:'text',text:''}]}});const user=append({type:'message',message:{role:'user',content:'u'.repeat(19_000_000)}});append({type:'compaction',firstKeptEntryId:user.id,summary:'Current summary'});
 old.message.content[0].text='x'.repeat(size - fs.statSync(file).size);fs.writeFileSync(file,jsonl(rows));assert.equal(fs.statSync(file).size,size);
 const paths={vaultRoot:join(root,'Vault'),cacheDir:join(root,'cache'),memoryCounterDir:join(root,'counters'),memoryPromptFile:join(root,'memory.md'),vaultPromptFile:join(root,'vault.md'),vaultManifestFile:join(root,'Vault/graphify-out/manifest.json'),vaultInitializationFile:join(root,'Vault/graphify-out/initialized'),vaultMarkerFile:join(root,'marker')};fs.writeFileSync(paths.memoryPromptFile,'Memory');fs.writeFileSync(paths.vaultPromptFile,'Vault');
 const handlers=new Map(),tools=new Map(),sent=[],ctx={sessionManager:{getSessionId:()=> 'fixture',getSessionFile:()=>file,getHeader:()=>rows[0],getLeafId:()=>rows.at(-1).id,getBranch:()=>rows.slice(1)}};
 const pi={on(name,fn){handlers.set(name,fn);},registerTool(tool){tools.set(tool.name,tool);},getActiveTools:()=>[],getAllTools:()=>[{name:'subagent'}],setActiveTools(){},sendMessage(message){sent.push(message);}};
 registerMemoryVault(pi,{paths,now:()=>Date.now(),randomUUID:()=> '00000000-0000-4000-8000-000000000001'});const emit=(name,event={})=>handlers.get(name)?.(event,ctx);emit('session_start');emit('before_agent_start',{prompt:user.message.content});
 const before=fs.readFileSync(file),count=fs.readFileSync(join(paths.memoryCounterDir,'fixture.count'),'utf8'),tool=tools.get('transcript_trim');
 const child={sessionManager:{...ctx.sessionManager,getSessionId:()=> 'child',getHeader:()=>({id:'child',parentSession:file})}};await assert.rejects(()=>tool.execute('child',{operation:'request'},undefined,undefined,child),/parent-owner-required/);
 const requested=JSON.parse((await tool.execute('parent',{operation:'request'},undefined,undefined,ctx)).content[0].text);assert.equal(requested.status,'scheduled');assert.equal(requested.committed,false);assert.ok(fs.readFileSync(file).equals(before));assert.equal(fs.readFileSync(join(paths.memoryCounterDir,'fixture.count'),'utf8'),count);
 const duplicate=JSON.parse((await tool.execute('again',{operation:'request'},undefined,undefined,ctx)).content[0].text);assert.equal(duplicate.status,'already-pending');const stop={message:{role:'assistant',stopReason:'stop',content:[]}};emit('turn_end',stop);emit('agent_settled');const launches=sent.filter(m=>m.customType==='background-extraction-launch');assert.equal(launches.length,1);assert.match(launches[0].content,/Extraction jobs ready/);const item=launches[0].details.items.find(i=>i.jobType==='transcript-trim');assert.ok(item);
 const scopedChild={sessionManager:{getBranch:()=>[{type:'message',message:{role:'user',content:item.request.prompt}}]}};const operation=item.request.prompt.match(/^Call transcript_trim once with operation: (\w+)\.$/m)?.[1];assert.equal(operation,'trim','the worker delivery must specify the scoped tool action, not the parent-only request action');const staged=JSON.parse((await tool.execute('trim',{operation},undefined,undefined,scopedChild)).content[0].text);assert.equal(staged.withinTarget,true);assert.ok(staged.candidateBytes>=15_000_000&&staged.candidateBytes<=20_000_000);assert.equal(staged.committed,true);assert.ok(!fs.readFileSync(file).equals(before));
 assert.ok(fs.statSync(file).size>=15_000_000&&fs.statSync(file).size<=20_000_000);const persisted=fs.readFileSync(file,'utf8').trimEnd().split('\n').map(JSON.parse);assert.deepEqual(persisted.find(e=>e.id===user.id),user);assert.equal(fs.readFileSync(join(paths.memoryCounterDir,'fixture.count'),'utf8'),count);assert.equal(sent.filter(m=>m.customType==='transcript-trim-outcome'&&m.details.status==='trimmed').length,1);
});
