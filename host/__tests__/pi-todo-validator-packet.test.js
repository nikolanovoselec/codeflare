import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const api = () => import('../../preseed/agents/pi/extensions/todo-validator/packet.ts');

function input(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'validator-packet-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const put = (file, contents) => writeFileSync(join(cwd, file), contents);
  put('report.md', 'phone acceptance: 360px, keyboard reachable');
  const criteria = [
    { id: 'A', requirement: 'Keep Send reachable', edges: ['360px'], check: 'verify phone' },
    { id: 'B', requirement: 'Do not change keyboard behavior', edges: ['pending draft'], check: 'verify keys' },
  ];
  const original = { id: 8, subject: 'Phone fit', description: 'Preserve keyboard access', status: 'pending',
    blockedBy: [2], metadata: { validation: { criteria, files: ['report.md'] } } };
  const before = { ...original, status: 'in_progress' };
  const after = { ...before, description: 'Checked layout', status: 'completed', owner: 'operator' };
  const receipts = criteria.map((c, i) => ({ id: `run/${i}`, command: c.check, ok: true, output: `${c.id} verified` }));
  const args = { cwd, attempt: 'attempt-8', original, candidate: { toolCallId: 'outer/3', before, after },
    instructions: ['Keep both buttons on phones', 'Correction: only hide the next-turn button, never Send.'],
    dependencies: [{ id: 2, subject: 'Inspect controls', status: 'completed' }], acceptedDependencyIds: [2],
    previous: 'Missing keyboard check', receipts };
  return { args, put, cwd, contract: original.metadata.validation };
}

// Capture proof only once the test has prepared its files and selected passages.
async function recordChecks(args) {
  const { proofIdentity, declaredTask } = await api();
  const source = declaredTask(args.original, args.amendments?.[args.repair]);
  const artifacts = proofIdentity(args.cwd, source);
  for (const receipt of args.receipts) receipt.artifacts = artifacts;
}

function reply(packet) {
  return { attempt: packet.attempt, findings: packet.criteria.map(({ id }) => ({ id, verdict: 'SATISFIED',
    evidence: packet.evidence.map(e => e.id), reason: 'Geometry and keyboard receipt agree' })) };
}

test('REQ-AGENT-341 AC3: preserve the original contract, corrections and exact named passages with the real deliverable', async t => {
  const { args, put, contract } = input(t);
  put('plan.md', '# Release\n## Phone\nVisible controls\n### Boundary\nNo 320px clipping\n## Unrelated\nOther client\n');
  put('requirements.md', '### R-1: accessibility\nPreserve tab order.\n### R-2\nOther feature\n');
  contract.sections = [{ path: 'plan.md', heading: 'Phone' }, { path: 'requirements.md', heading: 'R-1: accessibility' }];
  args.candidate.after.metadata = { validation: { criteria: [], files: [] }, accepted: true };
  const { buildPacket, evidenceCurrent } = await api();
  await recordChecks(args);
  const packet = buildPacket(args);
  assert.deepEqual(packet.criteria, contract.criteria);
  assert.deepEqual(packet.instructions, args.instructions);
  assert.deepEqual(packet.dependencies, args.dependencies);
  assert.deepEqual(packet.candidate, args.candidate);
  assert.deepEqual(packet.original, args.original);
  assert.equal(packet.previous, args.previous);
  const text = JSON.stringify(packet.evidence);
  for (const exact of ['Visible controls', 'No 320px clipping', 'Preserve tab order.', 'phone acceptance: 360px', 'A verified', 'B verified']) {
    assert.ok(text.includes(exact), `packet is missing ${exact}`);
  }
  assert.doesNotMatch(text, /Other client|Other feature/);
  args.instructions.length = 0;
  args.receipts[0].output = 'changed after commit';
  assert.equal(packet.instructions.length, 2);
  assert.ok(JSON.stringify(packet.evidence).includes('A verified'));
  assert.equal(evidenceCurrent(packet), true);
  put('plan.md', '# Release\n## Phone\nChanged requirement');
  assert.equal(evidenceCurrent(packet), false);
});

test('REQ-AGENT-341 AC3: freeze baseline, HEAD, index, worktree, new and removed files without unrelated edits', async t => {
  const { args, cwd, put, contract } = input(t);
  const git = (...argv) => execFileSync('git', argv, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  put('report.md', 'committed report');
  put('gone.ts', 'removed fallback');
  git('add', '--', 'report.md', 'gone.ts');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture');
  contract.files.push('gone.ts', 'new.ts');
  const { buildPacket, evidenceCurrent, captureBaseline } = await api();
  args.baseline = captureBaseline(cwd, args.original);
  put('report.md', 'staged correction');
  git('add', 'report.md');
  put('report.md', 'unstaged correction');
  rmSync(join(cwd, 'gone.ts'));
  put('new.ts', 'new untracked implementation');
  put('unrelated.txt', 'never include this');
  const packet = buildPacket(args);
  const data = JSON.stringify(packet);
  for (const material of [git('rev-parse', 'HEAD'), 'committed report', 'staged correction', 'unstaged correction',
    'removed fallback', 'new untracked implementation']) assert.ok(data.includes(material), `missing ${material}`);
  assert.doesNotMatch(data, /never include this/);
  put('unrelated.txt', 'now modified by task B');
  git('add', '--', 'unrelated.txt');
  assert.equal(evidenceCurrent(packet), true);
  put('new.ts', 'different implementation');
  assert.equal(evidenceCurrent(packet), false);
  assert.equal(JSON.stringify(packet), data);
});

test('REQ-AGENT-341 AC3: unsafe or incomplete sources never become silently truncated evidence', async t => {
  const { args, cwd, put, contract } = input(t);
  const { buildPacket } = await api();
  const bad = () => assert.throws(() => buildPacket(args), err => !/SECRET_SENTINEL/.test(err.message));
  mkdirSync(join(cwd, 'nested'));
  symlinkSync(join(cwd, 'report.md'), join(cwd, 'link.txt'));
  symlinkSync(cwd, join(cwd, 'nested', 'escape'));
  linkSync(join(cwd, 'report.md'), join(cwd, 'linked.txt'));
  for (const path of ['link.txt', 'linked.txt', 'nested/escape/report.md', '/etc/hosts', '../other', 'missing', '.git/config',
    'transcript/session.jsonl', '.env.local', 'private.key', ':(glob)**', '--output=x', '.pi/agent/auth.json']) {
    contract.files = [path];
    bad();
  }
  contract.files = ['probe.md'];
  for (const value of ['x'.repeat(2_000_000), 'Authorization: Bearer SECRET_SENTINEL', 'a\0b']) {
    put('probe.md', value);
    bad();
  }
  put('probe.md', 'ok');
  contract.sections = [{ path: 'probe.md', heading: 'Task' }];
  bad();
  put('probe.md', '## Task\none\n## Task\ntwo');
  bad();
  contract.sections = [];
  args.instructions = [];
  bad();
  args.instructions = ['token=SECRET_SENTINEL'];
  bad();
  args.instructions = ['Check the layout'];
  args.receipts[0].output = 'Authorization: Bearer SECRET_SENTINEL';
  bad();
});

test('REQ-AGENT-341 AC5: require complete, unique, attributed and supported verdicts', async t => {
  const { args } = input(t);
  const { buildPacket, assess } = await api();
  await recordChecks(args);
  const packet = buildPacket(args);
  const decide = data => assess(packet, JSON.stringify(data));
  assert.equal(decide(reply(packet)).accepted, true);
  for (const alter of [r => { r.attempt = 'other'; }, r => r.findings.pop(), r => r.findings.push(r.findings[0]),
    r => { r.findings[0].id = 'fake'; }, r => { r.findings[0].evidence = []; },
    r => { r.findings[0].evidence = ['imagined']; }, r => { r.findings[0].reason = ''; },
    r => { r.findings[0].evidence = packet.evidence.filter(e => e.command !== 'verify phone').map(e => e.id); },
    r => { r.findings[0].verdict = 'PASS'; }]) {
    const data = reply(packet);
    alter(data);
    assert.equal(decide(data).accepted, false);
  }
  for (const bad of ['yes', '{}', 'null', '[]', '```json\n{}\n```']) assert.equal(assess(packet, bad).accepted, false);
  for (const verdict of ['UNCLEAR', 'PARTIAL', 'UNSATISFIED']) {
    const data = reply(packet);
    Object.assign(data.findings[1], { verdict, reason: 'Tab loses focus.\n\x1b[31mCheck the keyboard.' });
    const result = decide(data);
    assert.equal(result.accepted, false);
    assert.match(result.reason, /B.*Tab loses focus/);
    assert.doesNotMatch(result.reason, /[\n\x1b]/u);
    assert.ok(result.reason.length <= 240);
  }
});

test('REQ-AGENT-341 AC5: an agent cannot claim away missing or unsuccessful checks', async t => {
  const { args } = input(t);
  const { buildPacket, assess } = await api();
  await recordChecks(args);
  for (const receipts of [[], args.receipts.slice(1), [{ ...args.receipts[0], ok: false }, args.receipts[1]],
    [{ ...args.receipts[0], output: '' }, args.receipts[1]]]) {
    const packet = buildPacket({ ...args, receipts });
    assert.equal(assess(packet, JSON.stringify(reply(packet))).accepted, false);
    assert.ok(JSON.stringify(packet).includes('verify phone'));
  }
});

async function correctedLayout(t) {
  const { args, contract, put } = input(t);
  contract.criteria[0].requirement = 'Show both buttons on phones';
  const replacement = { id: 'C', requirement: 'Hide only next-turn, keep Send visible', edges: ['360px'], check: 'verify Send only' };
  const metadata = { validation: { ...contract, criteria: [...contract.criteria, replacement] } };
  args.candidate.before.metadata = args.candidate.after.metadata = metadata;
  args.contextual = [1];
  put('report.md', '360px: Send visible, next-turn hidden, keyboard reachable');
  Object.assign(args.receipts[0], { ok: false, output: 'Next-turn hidden' });
  args.receipts.push({ id: 'run/2', command: replacement.check, ok: true, output: 'Only Send visible at 360px' });
  await recordChecks(args);
  const { buildPacket, assess } = await api();
  const packet = buildPacket(args);
  const result = reply(packet);
  result.findings[0] = { id: 'A', verdict: 'SUPERSEDED', correction: 'instruction/1', replacement: 'C',
    reason: 'The user changed both buttons to Send only. C preserves 360px coverage.' };
  result.findings[1].evidence = ['file/0', 'result/1'];
  result.findings[2].evidence = ['file/0', 'result/2'];
  const decide = (data = result) => assess(buildPacket(args), JSON.stringify(data));
  return { args, packet, result, decide };
}

test('REQ-AGENT-341 AC3/5: a proven replacement supersedes a failed check after a user correction', async t => {
  const { args, packet, result, decide } = await correctedLayout(t);
  assert.deepEqual(packet.criteria[0], args.original.metadata.validation.criteria[0]);
  assert.ok(packet.evidence.some(e => e.command === 'verify phone' && !e.ok));
  assert.equal(decide().accepted, true);
  args.receipts.shift(); // The obsolete command need not be run again.
  assert.equal(decide().accepted, false); // The old citations do not describe this packet.
  result.findings[1].evidence = ['file/0', 'result/0'];
  result.findings[2].evidence = ['file/0', 'result/1'];
  result.findings.reverse();
  assert.equal(decide().accepted, true);
  args.instructions.pop();
  args.contextual = [];
  args.decisions = [{ question: 'Which buttons should stay visible?', answer: 'Send only', automatic: true, after: 1 }];
  result.findings[2].correction = 'decision/0';
  assert.equal(decide().accepted, true);
});

test('REQ-AGENT-341 AC5: task edits and unsupported substitutions cannot waive a check', async t => {
  const { args, packet, result, decide } = await correctedLayout(t);
  args.candidate.after.metadata.validation.criteria[2].supersedes = 'A';
  assert.equal(decide(reply(packet)).accepted, false);
  for (const change of [{ correction: 'instruction/0' }, { correction: 'instruction/2' }, { correction: 'decision/0' },
    { correction: 'task' }, { correction: undefined }, { replacement: 'A' }, { replacement: 'B' }, { replacement: 'unknown' },
    { replacement: undefined }, { verdict: 'SATISFIED' }, { reason: '' }]) {
    const data = structuredClone(result);
    Object.assign(data.findings[0], change);
    assert.equal(decide(data).accepted, false, JSON.stringify(change));
  }
  const { assess } = await api();
  const duplicate = JSON.stringify(result).replace('"replacement":', '"replacement":"B","replacement":');
  assert.equal(assess(packet, duplicate).accepted, false);
  args.instructions.pop();
  args.contextual = [];
  assert.equal(decide().accepted, false);
  result.findings[0].correction = 'decision/0';
  args.decisions = [{ question: 'Which buttons?', answer: 'Send only', automatic: false, after: 2 }];
  assert.equal(decide().accepted, false);
});

test('REQ-AGENT-341 AC5: replacement and unaffected criteria still require fresh successful proof', async t => {
  const { args, result, decide } = await correctedLayout(t);
  for (const i of [1, 2]) {
    const receipt = args.receipts[i];
    for (const change of [{ ok: false }, { output: '' }, { artifacts: 'stale' }]) {
      args.receipts[i] = { ...receipt, ...change };
      assert.equal(decide().accepted, false);
    }
    args.receipts[i] = receipt;
    for (const change of [{ verdict: 'UNCLEAR' }, { evidence: ['file/0'] }, { evidence: [`result/${i}`] }]) {
      const data = structuredClone(result);
      Object.assign(data.findings[i], change);
      assert.equal(decide(data).accepted, false);
    }
  }
  const chained = structuredClone(result);
  chained.findings[2] = { ...result.findings[0], id: 'C', replacement: 'A' };
  assert.equal(decide(chained).accepted, false);
  args.receipts.push({ ...args.receipts[2], id: 'later', ok: false });
  assert.equal(decide().accepted, false);
});

test('REQ-AGENT-341 AC3: bind each nested checkout and materialize only the requested baseline and revisions', async t => {
  const { args, cwd, put, contract } = input(t);
  const { buildPacket, captureBaseline, evidenceCurrent } = await api();
  contract.files = ['one/a.md', 'two/b.md'];
  const commit = path => {
    const git = (...argv) => execFileSync('git', argv, { cwd: join(cwd, path.split('/')[0]) });
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture');
  };
  for (const path of contract.files) {
    mkdirSync(join(cwd, path.split('/')[0]));
    put(path, `before ${path}`);
    commit(path);
  }
  args.baseline = captureBaseline(cwd, args.original);
  put('one/a.md', 'new acceptance');
  commit('one/a.md');
  const packet = buildPacket(args);
  assert.match(JSON.stringify(packet), /before one\/a.md/);
  assert.match(JSON.stringify(packet), /new acceptance/);
  put('two/irrelevant.txt', 'task B');
  commit('two/b.md');
  assert.equal(evidenceCurrent(packet), true);
  put('two/b.md', 'new change');
  assert.equal(evidenceCurrent(packet), false);
});

test('REQ-AGENT-341 AC3: restrict Vault access to an exact READ FIRST plan, owner and related sections', async t => {
  const { args, cwd, put, contract } = input(t);
  const { buildPacket } = await api();
  const previous = process.env.HOME;
  process.env.HOME = cwd;
  t.after(() => { if (previous === undefined) delete process.env.HOME; else process.env.HOME = previous; });
  mkdirSync(join(cwd, 'Vault/Notes/Plans'), { recursive: true });
  const file = 'Vault/Notes/Plans/fit.md';
  const path = join(cwd, file);
  put(file, '# Plan\n## Phone\nKeep Send\n## Scope\nNo desktop\n## Other\nUnrelated task');
  args.original.description = `READ FIRST at task start/resume: ${path}\nOwn section: Phone\nRelated sections: Scope`;
  contract.sections = [{ path, heading: 'Phone' }];
  assert.throws(() => buildPacket(args));
  contract.sections.push({ path, heading: 'Scope' });
  const data = JSON.stringify(buildPacket(args));
  assert.match(data, /No desktop/);
  assert.doesNotMatch(data, /Unrelated task/);
  contract.sections.push({ path, heading: 'Other' });
  assert.throws(() => buildPacket(args));
});

test('REQ-AGENT-341 AC3/5: screen before retention and reject stale successes, duplicate verdict keys and receipt-only claims', async t => {
  const { args } = input(t);
  const { buildPacket, assess, captureBaseline } = await api();
  assert.throws(() => captureBaseline(args.cwd, { ...args.original, subject: 'Authorization: Bearer SECRET_SENTINEL' }));
  await recordChecks(args);
  const packet = buildPacket(args);
  const claim = reply(packet);
  const duplicate = JSON.stringify(claim).replace('{', '{"attempt":"wrong",');
  assert.equal(assess(packet, duplicate).accepted, false);
  claim.findings[0].evidence = ['result/0'];
  assert.equal(assess(packet, JSON.stringify(claim)).accepted, false);
  args.receipts.push({ ...args.receipts[0], id: 'later', ok: false, output: 'Geometry failed' });
  const changed = buildPacket(args);
  assert.equal(assess(changed, JSON.stringify(reply(changed))).accepted, false);
});

test('REQ-AGENT-341 AC3/5: include only the named section of a long spec and require proof of mid-task corrections', async t => {
  const { args, contract, put } = input(t);
  const { buildPacket, assess } = await api();
  put('spec.md', `# Large\n${'not relevant'.repeat(20_000)}\n## Layout\nPortrait and landscape.`);
  contract.sections = [{ path: 'spec.md', heading: 'Layout' }];
  const extra = { id: 'C', requirement: 'Fit portrait', edges: ['rotation'], check: 'verify rotation' };
  args.amendments = [{ ...args.original, metadata: { validation: { criteria: [extra] } } }];
  await recordChecks(args);
  const packet = buildPacket(args);
  assert.doesNotMatch(JSON.stringify(packet), /not relevant/);
  assert.match(JSON.stringify(packet), /Portrait and landscape/);
  assert.equal(assess(packet, JSON.stringify(reply(packet))).accepted, false);
  args.receipts.push({ id: 'rotation', command: extra.check, ok: true, output: 'Portrait passed' });
  await recordChecks(args);
  const corrected = buildPacket(args);
  assert.equal(assess(corrected, JSON.stringify(reply(corrected))).accepted, true);
  put('spec.md', '## Layout\nPortrait, landscape and split screen.');
  const stale = buildPacket(args);
  assert.equal(assess(stale, JSON.stringify(reply(stale))).accepted, false);
  assert.ok(!stale.evidence.some(e => e.kind === 'receipt'));
});

for (const omission of ['file', 'section', 'heading', 'none']) {
  test(`REQ-AGENT-341 AC3: partial declaration repair preserves named evidence (omitted=${omission})`, async t => {
    const { args, contract, put } = input(t);
    const { buildPacket, assess, evidenceCurrent } = await api();
    put('keyboard.md', 'Tab order unchanged');
    put('spec.md', '# Keys\nKeep Tab accessible.\n# Touch\nNo clipping.');
    contract.files.push('keyboard.md');
    contract.sections = [{ path: 'spec.md', heading: 'Keys' }];
    const repair = structuredClone(args.original);
    contract.criteria = [];
    const fixed = repair.metadata.validation;
    if (omission === 'file') fixed.files.pop();
    if (omission === 'section') delete fixed.sections;
    if (omission === 'heading') fixed.sections[0].heading = 'Touch';
    args.amendments = [repair];
    args.repair = 0;
    args.candidate.before.metadata = args.candidate.after.metadata = repair.metadata;
    if (omission !== 'none') {
      assert.throws(() => buildPacket(args), /declar|contract|preserve|evidence/i);
      return;
    }
    await recordChecks(args);
    const packet = buildPacket(args);
    assert.match(JSON.stringify(packet.evidence), /Tab order unchanged/);
    assert.match(JSON.stringify(packet.evidence), /Keep Tab accessible/);
    assert.equal(evidenceCurrent(packet), true);
    assert.equal(assess(packet, JSON.stringify(reply(packet))).accepted, true);
  });
}

test('REQ-AGENT-347: a withheld-input repair is not user authority to waive an obligation', async t => {
  const { args, result, decide } = await correctedLayout(t);
  args.instructions = [];
  args.contextual = [];
  args.amendments = [args.candidate.before];
  assert.throws(() => decide(), /Missing task-specific user instructions/);
  args.withheldRepair = 0;
  assert.equal(decide().accepted, false);
  result.findings[0].correction = 'amendment/0';
  assert.equal(decide().accepted, false);
});

test('REQ-AGENT-347 AC4: packet admission compares repairs against all earlier obligations', async t => {
  const { args, contract } = input(t);
  const { buildPacket } = await api();
  const [phone, keys] = contract.criteria;
  const row = criteria => ({ ...args.original, metadata: { validation: { ...contract, criteria } } });
  const removed = row([{ ...phone, edges: [] }]);
  args.instructions = [];
  args.withheldRepair = 1;
  await recordChecks(args);
  for (const edit of [row([phone]), row([keys]), row([{ ...keys, id: 'new' }]),
    row([{ ...keys, id: 'new', requirement: 'Do not\nchange  keyboard behavior' }]),
    row([{ ...keys, edges: ['pending\n  draft'] }]), { ...removed, description: 'Preserve  keyboard\naccess' }]) {
    args.amendments = [removed, edit];
    assert.throws(() => buildPacket(args), /Invalid or incomplete validation contract/);
  }
  const copied = { ...phone, id: 'copy', requirement: 'Preserve  keyboard\naccess', edges: [] };
  for (const edit of [{ ...removed, description: 'Keep  Send\nreachable' }, row([copied])]) {
    args.amendments = [removed, edit];
    assert.throws(() => buildPacket(args), /Invalid or incomplete validation contract/);
  }
  const withEdge = { ...copied, edges: ['hardware keyboard'] };
  args.amendments = [removed, row([withEdge])];
  assert.deepEqual(buildPacket(args).criteria.at(-1), withEdge);
  const addition = { ...keys, id: 'C', requirement: 'Keep focus\n  on Send', check: 'verify  focus' };
  // A non-original obligation is still part of the history after removal.
  args.amendments = [row([addition]), removed, row([{ ...addition, id: 'D' }])];
  args.withheldRepair = 2;
  assert.throws(() => buildPacket(args), /Invalid or incomplete validation contract/);
  args.withheldRepair = 1;
  args.amendments = [removed, row([addition]), row([phone, keys, addition])];
  const packet = buildPacket(args);
  assert.deepEqual(packet.criteria, [phone, keys, addition]);
  assert.deepEqual(packet.amendments, args.amendments);
});

test('REQ-AGENT-347 AC3: documentation about key formats is ordinary evidence', async t => {
  const { args, put } = input(t);
  const { buildPacket } = await api();
  const example = 'A PEM header looks like -----BEGIN PRIVATE KEY-----. Never publish key material.';
  put('report.md', example);
  await recordChecks(args);
  assert.ok(JSON.stringify(buildPacket(args).evidence).includes(example));
});

test('REQ-AGENT-344 AC3: missing proof cannot hide another gap or validate unsupported findings', async t => {
  const { args } = input(t);
  const { buildPacket, assess } = await api();
  await recordChecks(args);
  args.receipts.pop();
  const packet = buildPacket(args);
  const data = reply(packet);
  const [gap, missing] = data.findings;
  Object.assign(gap, { verdict: 'PARTIAL', reason: 'Fix clipping' });
  const decide = () => assess(packet, JSON.stringify(data));
  for (const order of [[gap, missing], [missing, gap]]) {
    data.findings = order;
    assert.equal(decide().gap, true);
    assert.match(decide().reason, /Fix clipping.*B.*verify keys/);
  }
  gap.evidence = ['file/0'];
  assert.equal(decide().gap, false);
  gap.evidence = packet.evidence.map(e => e.id);
  missing.evidence = ['invented'];
  assert.equal(decide().gap, false);
});
