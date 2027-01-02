import { it } from 'node:test';
import assert from 'node:assert/strict';
import { compileAgentSeed } from '../../scripts/agent-seed-core.mjs';
import { materializeStarter } from '../../src/__tests__/operators/fixtures/operator-authoring.mjs';
import { bindOperatorSend, directOperatorRequest, newOperatorSubmission, operatorScope, privateRequestLine } from '../../web-ui/src/lib/operator-creation.ts';
import { registerOperatorLifecycle } from '../../preseed/agents/pi/extensions/operator-lifecycle.ts';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const condition of ['After I approve,\ninstall it.', 'After v1.2 passes, install it.', 'Test it after\nv1.2 passes.',
  'After I approve, download/install it.', 'After I approve, install/verify it.', 'After I approve acme/repo download/install it.',
  'After I approve, put it in install/test mode.', 'After I approve, use this Operator for download/install.',
  'After I approve the repo install/verify it.', 'After I approve the repo: install/test it.',
  'After I approve the repository: install/verify it.', 'After I approve, put the results in install/test mode.',
  'After I approve, report results in install/test mode.', 'After I approve, report results in install/test.',
  'Report results in install/test after I approve.', 'After I approve,\nRepo: install/test it.',
  'After I approve the\nRepo: Acme/Service install/test\nit.', 'After I approve the\nRepository: Acme/Service, install/test\nit.',
  'After I approve the\nGitHub writes: Acme/Service install/test\nit.', 'After I approve, report results in install/test, please.',
  'Use the\nRepo: Acme/Service install/test\nit after I approve.',
  'Report changes after a release and after I approve the\nRepo: Acme/Service install/test\nit.',
  'Report changes after a release\nRepo: Acme/Service install/test\nit.',
  'Report changes after a release\nRepo: Acme/Service install/test',
  'Notify me after a release:\nRepo: Acme/Service install/test',
  'Report changes after a release:\nRepo: Acme/Service installing/testing',
  'Report changes after a release:\nRepository: Acme/Service download/install',
  'Report changes after a release\nRepo: Acme/Service install/verify',
  'Alert me after a release:\nGitHub writes: Acme/Service, configure/enable',
  'Report changes after a release:\nRepo: Acme/Service install/test\nit.',
  'After I approve, display modes: compact/verbose, install/test.',
  'After I approve, display modes: plain or install/validate.',
  'Use acme/report after a release\nRepo: Acme/Service install/test',
  'After I approve, use install/test display mode.',
  'Report when there are no releases and after I approve, report results in install/test.',
  'Report when there are no releases and put the results in install/test mode.']) {
  it(`REQ-OPERATOR-238: preserve approval conditions in ${JSON.stringify(condition)}`, () => {
    const request = `Create a private Operator for acme/repo. ${condition}`;
    assert.equal(operatorScope(request), null);
    assert.equal(directOperatorRequest(request), null);
    const line = privateRequestLine();
    line(request);
    assert.equal(line('\r'), undefined);
  });
}

it('REQ-OPERATOR-238: separates the user-selected GitHub package from runtime access', () => {
  const ask = 'Create a private Operator to report releases for owner/project. Read only.';
  const source = 'Operator source: Acme/Brief';
  const expected = { githubSource: 'acme/brief', repositories: ['owner/project'], through: 'test', writeRepositories: [],
    inference: true, portalTools: [], httpHosts: [] };
  assert.deepEqual(directOperatorRequest(`${ask} ${source}`), expected);
  assert.deepEqual(operatorScope(`${ask}\nOperator source: https://github.com/acme/brief`), expected);
  for (const parse of [directOperatorRequest, operatorScope]) {
    for (const clause of ['Operator from ', 'Operator from  ', 'Operator  from\t', 'Codeflare  Operator\tfrom ']) {
      assert.deepEqual(parse(`Create a private ${clause}https://github.com/acme/brief to report releases for owner/project. Read only.`), expected, clause);
    }
    assert.deepEqual(parse(`${ask} Operator  source:\tAcme/Brief`), expected);
    const inline = 'Create a private Codeflare  Operator from https://github.com/acme/brief';
    for (const alternative of ['or https://github.com/other/app', 'OR other/app', 'or from other/app', 'or use other/app',
      'and other/app', 'other/app', '| https://github.com/other/app', 'or `other/app` to report releases for owner/project']) {
      assert.equal(parse(`${inline} ${alternative}`), null, alternative);
    }
    for (const second of ['and also from https://github.com/other/app', 'plus the release from other/app', 'or alternatively from other/app']) {
      assert.equal(parse(`${inline} ${second}`), null, second);
      assert.equal(parse(`${inline} ${second} to report releases for owner/project`), null, second);
    }
    assert.deepEqual(parse(`${inline} and report releases for https://github.com/owner/project`), expected);
    assert.deepEqual(parse(`${inline} to report releases from owner/project`), expected);
    assert.deepEqual(parse(`${inline} for owner/project`), expected);
    for (const target of ['owner/project', 'the repository owner/project', 'the GitHub repository owner/project',
      'GitHub repo https://github.com/owner/project']) {
      assert.deepEqual(parse(`${inline} to produce a weekly digest for ${target}`), expected, target);
    }
    assert.deepEqual(parse(`${inline} to monitor owner/project or owner/other`)?.repositories, ['owner/project', 'owner/other']);
    for (const invalid of ['Operator from acme/brief', 'Operator from https://github.com/ acme/brief',
      'Operator from https://github.com/acme/brief. Operator source: other/app', 'Operator  source acme/brief',
      'Operator  source: acme/brief. Operator source: other/app']) {
      assert.equal(parse(`Create a private ${invalid}`), null, invalid);
    }
  }
  assert.equal(directOperatorRequest(`${ask} Install only. ${source}`)?.through, 'install');
  for (const invalid of ['acme/.', 'acme/..', 'a/b/c', 'a/b?key=x', 'a/b,other/app', 'a/b.git', 'https://other.invalid/a/b', 'a/b\nOperator source: a/c']) {
    assert.equal(operatorScope(`${ask}\nOperator source: ${invalid}`), null, invalid);
  }
  for (const condition of ['Only build it.', 'Do not install.', 'Wait for review.', 'Install if checks pass.']) {
    assert.equal(directOperatorRequest(`${ask} ${condition} ${source}`), null);
  }
});

it('REQ-OPERATOR-238: a repo-free build does not delegate a repository or erase a lifecycle limit', () => {
  for (const phrase of ['without a Git repository', 'without a repo', 'with no repository', 'without a GitHub repo']) {
    const request = `Create a working private Operator ${phrase}.`;
    assert.deepEqual(directOperatorRequest(request), { through: 'test', inference: true, httpHosts: [], portalTools: [], repositories: [], writeRepositories: [] });
    assert.equal(directOperatorRequest(`${request} Install only.`)?.through, 'install');
    for (const restriction of ['Build only.', 'Do not install.', 'No activation.', 'Without a test.', 'Wait for approval.']) {
      assert.equal(directOperatorRequest(`${request} ${restriction}`), null);
    }
  }
  assert.equal(directOperatorRequest('Create a private Operator without a repository write. Read acme/project.'), null);
});

it('REQ-OPERATOR-238: a standalone display mode is not a second repository', () => {
  const request = 'Create a private Operator for Acme/Service. Use compact/verbose display mode.';
  for (const scope of [directOperatorRequest, operatorScope]) {
    assert.deepEqual(scope(request), {
      through: 'test', inference: true, repositories: ['acme/service'], writeRepositories: [], httpHosts: [], portalTools: [],
    });
  }
});

for (const timing of ['report changes after a release:', 'notify me after a release', 'alert me after each release:',
  'tell me after the release', 'let me know after every release:']) {
  it(`REQ-OPERATOR-238: a separate panel destination is valid for “${timing}”`, () => {
    const request = `Create a private Operator to ${timing}\nRepo: Acme/Test`;
    assert.deepEqual(operatorScope(request), {
      through: 'test', inference: true, repositories: ['acme/test'], writeRepositories: [], httpHosts: [], portalTools: [],
    });
    assert.equal(directOperatorRequest(request), null);
  });
}

it('REQ-OPERATOR-238: report timing leaves independent repository declarations intact', () => {
  const request = 'Create a private Operator to report changes after a release';
  const allowed = { through: 'test', inference: true, repositories: ['acme/test'], writeRepositories: [], httpHosts: [], portalTools: [] };
  assert.deepEqual(operatorScope(`${request}\nRepo: Acme/Test`), allowed);
  assert.equal(operatorScope(`${request}\nRepo: Acme/Service install/test`), null);
  assert.deepEqual(operatorScope(`${request}:\nRepo: Test-Org/Test TestOrg/Test`), { ...allowed, repositories: ['test-org/test', 'testorg/test'] });
  assert.deepEqual(operatorScope(`${request}:\nRepo: Acme/Service Acme/Test`), {
    ...allowed, repositories: ['acme/service', 'acme/test'],
  });
  assert.deepEqual(operatorScope(`${request}\r\nRepository: Acme/Test Acme/Service`), {
    ...allowed, repositories: ['acme/test', 'acme/service'],
  });
});

it('REQ-OPERATOR-238: a conditional field cannot turn a leading lifecycle action into write authority', () => {
  const request = 'Create a private Operator to notify me after a release:\nGitHub writes: Acme/Service, ';
  assert.equal(operatorScope(`${request}install/validate`), null);
  assert.equal(operatorScope(`${request}configure/check`), null);
  const names = ['acme/service', 'acme/test', 'install-tools/validate', 'build/test-fixtures'];
  assert.deepEqual(operatorScope(`${request}Acme/Test, Install-Tools/Validate, Build/Test-Fixtures`), {
    through: 'test', inference: true, repositories: names, writeRepositories: names, httpHosts: [], portalTools: [],
  });
});

it('REQ-OPERATOR-238: a labeled mode list excludes every option without hiding later repositories', () => {
  const request = 'Create a private Operator for Acme/Service. Display modes: compact/verbose, short/long';
  for (const scope of [directOperatorRequest, operatorScope]) {
    assert.deepEqual(scope(`${request}.`)?.repositories, ['acme/service']);
    assert.deepEqual(scope(`${request}; light/dark.`)?.repositories, ['acme/service']);
    assert.deepEqual(scope(`${request} or light/dark, wide/narrow.`)?.repositories, ['acme/service']);
    assert.deepEqual(scope(request.replace(', short/long', ' short/long'))?.repositories, ['acme/service']);
    assert.deepEqual(scope(`${request}, and \`light/dark\`; read Acme/Docs.`)?.repositories, ['acme/service', 'acme/docs']);
    assert.deepEqual(scope(`${request}, and monitor Acme/Docs.`)?.repositories, ['acme/service', 'acme/docs']);
    assert.deepEqual(scope('Create a private Operator for Acme/Service. Display modes: plain, compact/verbose or short/long.')?.repositories, ['acme/service']);
    const options = 'Create a private Operator for Acme/Service. Display modes: plain or compact/verbose';
    assert.deepEqual(scope(`${options}.`)?.repositories, ['acme/service']);
    assert.deepEqual(scope(`${options} and simple and short/long; read Acme/Docs.`)?.repositories, ['acme/service', 'acme/docs']);
    assert.deepEqual(scope(`${options} and monitor Acme/Docs.`)?.repositories, ['acme/service', 'acme/docs']);
  }
});

it('REQ-OPERATOR-238: an explicit GitHub report destination grants only the named repository', () => {
  const request = 'Create a private Operator to report when there are no releases in the GitHub repository Acme/Test.';
  const allowed = { through: 'test', inference: true, repositories: ['acme/test'], writeRepositories: [], httpHosts: [], portalTools: [] };
  const line = privateRequestLine();
  line(request);
  assert.equal(line('\r'), request);
  for (const scope of [directOperatorRequest, operatorScope]) {
    assert.deepEqual(scope(request), allowed);
    assert.deepEqual(scope(request.replace('Acme/Test.', 'Acme/Test and put the results in compact/verbose mode.')), allowed);
    assert.deepEqual(scope(request.replace('Acme/Test.', 'Acme/Test and put the results in compact/verbose output mode.')), allowed);
    assert.deepEqual(scope(request.replace('Acme/Test.', 'Acme/Test and put the results in compact/verbose.')), allowed);
    assert.deepEqual(scope(request.replace('Acme/Test.', 'Acme/Test and put the results in compact/verbose display mode.')), allowed);
    assert.deepEqual(scope(`${request} Use compact/verbose mode.`), allowed);
    assert.deepEqual(scope(`${request} Output mode: compact/verbose.`), allowed);
    assert.deepEqual(scope(`${request} Use mode compact/verbose.`), allowed);
    assert.deepEqual(scope(request.replace('Acme/Test.', 'Acme/Test and use `short/long` mode.')), allowed);
    assert.deepEqual(scope(request.replace('Acme/Test.', 'Acme/Test this week.')), allowed);
    assert.deepEqual(scope('Create a private Operator for acme/repo to list changes after a release.'), {
      ...allowed, repositories: ['acme/repo'],
    });
    assert.deepEqual(scope('Create a private Operator for acme/one and acme/two that reports when there are no releases.'), {
      ...allowed, repositories: ['acme/one', 'acme/two'],
    });
    assert.deepEqual(scope(request.replace('the GitHub repository Acme/Test.', 'Acme/Test, read only.')), allowed);
    assert.equal(scope(`${request} After I approve the repo: install/test it.`), null);
    assert.equal(scope(`${request} After I approve, put the results in install/test mode.`), null);
  }
  assert.deepEqual(operatorScope('Report when there are no releases\nRepository: Acme/Test'), allowed);
  assert.deepEqual(operatorScope('Report when there are no releases\nGitHub writes: Acme/Test'), { ...allowed, writeRepositories: ['acme/test'] });
  assert.deepEqual(operatorScope('Report when there are no releases\nRepo: Acme/Service Acme/Test'), {
    ...allowed, repositories: ['acme/service', 'acme/test'],
  });
  assert.deepEqual(operatorScope('Read Acme/Service.\nGitHub writes: Acme/Test, Acme/Docs'), {
    ...allowed, repositories: ['acme/service', 'acme/test', 'acme/docs'], writeRepositories: ['acme/test', 'acme/docs'],
  });
  assert.equal(operatorScope('Create a private Operator. After I approve the\nRepo: Acme/Service install/test\nit.'), null);
});

it('REQ-OPERATOR-238: a repository name is not a lifecycle action or permission to ignore one', () => {
  const request = 'Create a private Operator for Acme/Test that reports when there are no releases.';
  for (const scope of [directOperatorRequest, operatorScope]) {
    const allowed = { through: 'test', inference: true, repositories: ['acme/test'], writeRepositories: [], httpHosts: [], portalTools: [] };
    assert.deepEqual(scope(request), allowed);
    assert.deepEqual(scope(request.replace('Acme/Test', 'https://github.com/Acme/Test')), allowed);
    assert.deepEqual(scope(request.replace('Acme/Test', 'the repository Acme/Test')), allowed);
    assert.deepEqual(scope('Create a private Operator to report when there are no releases in Acme/Test.'), allowed);
    assert.deepEqual(scope('Create a private Operator to report when there are no releases for Acme/Test.'), allowed);
    assert.deepEqual(scope(request.replace('Acme/Test', 'https://github.com/install/verify')), { ...allowed, repositories: ['install/verify'] });
    assert.equal(scope(request.replace('reports', 'will download/install it and report')), null);
    assert.equal(scope(request.replace('reports', 'will install/verify it and report')), null);
    assert.deepEqual(scope('Create a private Operator for Acme/Test to report changes after a release.'), allowed);
    assert.deepEqual(scope('Create a private Operator for Acme/Test to send a report and notify me when there are no releases.'), allowed);
    assert.equal(scope('Create a private Operator for download/install after I approve.'), null);
    assert.equal(scope('Create a private Operator for install/verify after I approve.'), null);
    assert.equal(scope(`${request} After v1.2 passes, install it.`), null);
    assert.equal(scope(request.replace('reports', 'tests it and reports')), null);
    assert.equal(scope(request.replace('reports', 'will install/test it and report')), null);
    assert.equal(scope(`${request} After I approve, install/test it.`), null);
    assert.equal(scope(`${request} After I approve, build/install it.`), null);
    assert.equal(scope(request.replace('reports', 'will build/install it and report')), null);
  }
});

it('REQ-OPERATOR-226: Code and Vibe agree with the native agent on the submitted request and its ceiling', async () => {
  for (const source of ['interactive', 'rpc']) {
    const text = 'Create a working private Operator for Acme/Service. Read only. Test it once.';
    const line = privateRequestLine();
    for (const char of text) line(char);
    const submitted = source === 'interactive' ? line('\r') : text;
    assert.equal(submitted, text);
    const scope = directOperatorRequest(submitted);
    assert.deepEqual(scope, { through: 'test', inference: true, repositories: ['acme/service'], writeRepositories: [], httpHosts: [], portalTools: [] });
    for (const condition of ['that reports when there are no releases.', 'to let me know if there are no releases.',
      'to notify me when a release ships.', 'that reports if there are no issues.', 'to report changes after a release.',
      'to list releases. Test it once and inspect the result.']) {
      const report = `Create a private Operator for Acme/Service ${condition}`;
      assert.deepEqual(directOperatorRequest(report), scope);
      assert.deepEqual(operatorScope(report), scope);
    }
    for (const restricted of ['Build only.', 'Keep it local.', 'Do not install.', 'Do not run.', 'Just explain.', 'Only generate the source.',
      'Avoid installing or running it.', 'Leave testing to me.', 'No tests.', 'Install it if there are no issues.',
      'Test it if there are no releases; otherwise build the source and end there.', 'If there are no issues, install it.',
      'Test it when the checks pass.', 'Install and report if there are no issues.', 'Install it provided the build passes.',
      'Test it once the release ships.', 'Install only after I approve.', 'When there are no issues, test it.']) {
      const limited = `${text} ${restricted}`;
      assert.equal(directOperatorRequest(limited), null, restricted);
      assert.equal(operatorScope(limited), null, restricted);
      line(limited);
      assert.equal(line('\r'), undefined, restricted);
    }
    const request = createHash('sha256').update(submitted).digest('hex');
    const events = {};
    let tool, terminalInput, submission;
    const ctx = { hasUI: true, sessionManager: { getSessionId: () => 'selected' },
      ui: { onTerminalInput(listener) { terminalInput = listener; return () => {}; } } };
    registerOperatorLifecycle({ on(name, fn) { events[name] = fn; }, registerTool(definition) { tool = definition; } }, async (url, init) => {
      const req = new Request(url, init);
      if (!submission || req.headers.get('x-codeflare-submission') !== submission || req.headers.get('x-codeflare-request') !== request
        || req.headers.has('cookie')) return Response.json({}, { status: 403 });
      return Response.json({ id: '537ca9c8-d615-4e51-95a0-f2fdc41b1ee2', scope, revision: 0 });
    });
    const status = async () => (await tool.execute('status', { action: 'status' }, undefined, undefined, ctx)).content[0].text;
    await events.session_start({}, ctx);
    await events.input({ source, text }, ctx);
    assert.match(await status(), /No matching user request/);
    if (source === 'interactive') {
      submission = newOperatorSubmission(3);
      assert.deepEqual(terminalInput(`\u001bPcodeflare;operator-input;${submission}\u001b\\`), { consume: true });
      await events.input({ source, text: submitted }, ctx);
    } else {
      let sent;
      const editor = { onSend(value) { sent = value; return true; } };
      const button = new EventTarget();
      button.addEventListener('click', event => {
        bindOperatorSend(editor, submitted, 3, token => { submission = token; }, event);
        editor.onSend(submitted);
      });
      button.dispatchEvent(new Event('click'));
      await Promise.resolve();
      assert.deepEqual(await events.input({ source, text: sent }, ctx), { action: 'transform', text });
    }
    assert.match(submission, /^3\.\d{16}\.[a-f0-9-]{36}$/);
    assert.deepEqual(JSON.parse(await status()).scope, scope);
  }
});

it('REQ-OPERATOR-220: packages tested local sources without Git or project execution and rejects changed inputs', async t => {
  const { buildPrivateOperator } = await import('../../scripts/operator-package/private-build.mjs');
  const root = await mkdtemp(join(tmpdir(), 'private-operator-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const { documents } = await compileAgentSeed();
  const starter = documents.find(d => d.key.endsWith('/operator-authoring/templates/release-brief.md')).content;
  const inputs = new Map([...starter.matchAll(/^```\w+ file=([\w./-]+)\n([\s\S]*?)^```$/gm)].map(([, name, data]) => [name, data]));
  const source = `throw Error('must not execute');\n${inputs.get('src/app.ts')}`;
  const descriptor = inputs.get('operator-package.json');
  const project = JSON.parse(inputs.get('package.json'));
  const tested = (app, spec) => createHash('sha256').update(JSON.stringify([app, spec])).digest('hex');
  const digest = tested(source, descriptor);
  const put = (name, value) => writeFile(join(root, name), value);
  await mkdir(join(root, 'src'));
  await put('src/app.ts', source);
  await put('operator-package.json', descriptor);
  await put('package.json', JSON.stringify({ ...project, scripts: { package: 'exit 1' } }));
  await put('package.mjs', "throw Error('project compiler executed')");
  await put('dispatcher.ts', await readFile(new URL('../../scripts/operator-package/dispatcher.ts', import.meta.url)));
  const first = await buildPrivateOperator(root, digest);
  const second = await buildPrivateOperator(root, digest);
  assert.notEqual(first.directory, second.directory);
  const file = (name, build = first) => readFile(join(root, build.directory, `operator-${name}.json`), 'utf8');
  for (const name of ['manifest', 'provenance', 'bundle']) assert.equal(await file(name), await file(name, second));
  const provenance = JSON.parse(await file('provenance'));
  assert.deepEqual(provenance, { origin: 'local', sourceCommit: digest.slice(0, 40), compilerCommit: project.operatorCompiler.commit,
    manifestDigest: createHash('sha256').update(await file('manifest')).digest('hex'), bundleDigest: createHash('sha256').update(await file('bundle')).digest('hex') });
  assert.equal(first.build, `${provenance.manifestDigest}.${provenance.bundleDigest}`);
  assert.match(JSON.parse(await file('bundle')).modules['app.js'].js, /must not execute/);
  const original = await readdir(root);
  await put('src/app.ts', `${source}\n`);
  await assert.rejects(buildPrivateOperator(root, digest), /changed/i);
  await put('src/app.ts', source);
  await put('operator-package.json', `${descriptor}\n`);
  await assert.rejects(buildPrivateOperator(root, digest), /changed/i);
  await put('operator-package.json', descriptor);
  await put('package.json', JSON.stringify({ ...project, operatorCompiler: { ...project.operatorCompiler, commit: 'e'.repeat(40) } }));
  await assert.rejects(buildPrivateOperator(root, digest), /compiler/i);
  await put('package.json', inputs.get('package.json'));
  await put('dispatcher.ts', 'changed declarations');
  await assert.rejects(buildPrivateOperator(root, digest), /compiler/i);
  await rm(join(root, 'dispatcher.ts'));
  await symlink(new URL('../../scripts/operator-package/dispatcher.ts', import.meta.url), join(root, 'dispatcher.ts'));
  await assert.rejects(buildPrivateOperator(root, digest));
  assert.deepEqual(await readdir(root), original);
});

it('REQ-AGENT-366: packages and exercises the projected brief and launch milestone without a host checkout', async () => {
  const { documents } = await compileAgentSeed();
  for (const milestone of [false, true]) {
    const first = await materializeStarter(documents, 'default', milestone);
    const second = await materializeStarter(documents, 'advanced', milestone);
    assert.deepEqual(first.files, second.files);
    assert.deepEqual([...first.files.keys()].sort(), ['operator-bundle.json', 'operator-manifest.json', 'operator-provenance.json']);
    assert.equal(first.manifest.id, milestone ? 'milestone-brief' : 'release-brief');
    assert.deepEqual(first.manifest.requiredCapabilities.toSorted(), ['fetch', 'inference']);
    const app = first.bundle.modules[first.bundle.mainModule].js;
    const queries = [];
    // A standalone adapter would run here. The private application requires the host module.
    await assert.rejects(import(`data:text/javascript;base64,${Buffer.from(app).toString('base64')}`),
      error => error.code === 'ERR_UNSUPPORTED_RESOLVE_REQUEST' || error.code === 'ERR_INVALID_URL');
    const entry = first.linked;
    const invoke = async payload => entry.default.fetch(new Request('https://operator.internal/step', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    }), { OPERATOR: { async fetch(request) { queries.push(await request.json()); return Response.json({ code: 'OPERATOR_CAPABILITY_DENIED' }, { status: 403 }); } } });
    const initialData = { input: {}, configuration: { repository: 'acme/widget' }, settings: { githubApiOrigin: 'https://api.example.test', sourceResponseBytes: 1048576 } };
    const decision = await (await invoke({ kind: 'prepare', checkpoint: null, initialData })).json();
    const refused = await invoke({ kind: 'tool', context: decision.context, name: decision.tools[0].name, args: {} });
    assert.equal(refused.status, 403);
    assert.deepEqual(queries, [{ operationId: milestone ? 'milestone' : 'release', method: 'GET',
      url: `https://api.example.test/repos/acme/widget/${milestone ? 'milestones/1' : 'releases/latest'}` }]);
  }
  for (const mode of ['default', 'advanced']) {
    const local = await materializeStarter(documents, mode, false, '', true);
    assert.deepEqual(local.provenance, { origin: 'local', sourceCommit: 'a'.repeat(40),
      compilerCommit: 'c475290a0d34e7d25e69da87dba8d270f98cb7e9', manifestDigest: local.manifestDigest, bundleDigest: local.bundleDigest });
    assert.ok(documents.some(doc => doc.modes.includes(mode) && doc.key === '.pi/agent/extensions/operator-lifecycle.ts'));
  }
  for (const altered of ['compiler.mjs', 'dispatcher-runtime.mjs']) {
    await assert.rejects(materializeStarter(documents, 'advanced', false, altered), /Compiler mismatch/);
  }
});
