import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { evaluateDocsOnly } from '../../scripts/ci/docs-only-ci.mjs';

const repository = 'owner/project';
const repo = { id: 33, full_name: repository };
const headRef = 'docs/example';
let cwd, base, previous, next, variants;

function git(...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function put(path, content = `${path}\n`) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
}

function commit(message) {
  git('add', '-A');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}

before(() => {
  cwd = mkdtempSync(join(tmpdir(), 'docs-only-ci-'));
  git('init', '-q');
  git('config', 'user.email', 'ci@example.invalid');
  git('config', 'user.name', 'CI');
  put('documentation/old.md');
  put('src/work.md');
  base = commit('base');
  put('src/feature.js');
  previous = commit('prior code on the PR');
  git('mv', 'documentation/old.md', 'documentation/new.md');
  put('sdd/spec/operations.md');
  next = commit('only prose after passing CI');
  variants = {};
  for (const [name, change] of Object.entries({
    mixed: () => { put('src/extra.js'); put('documentation/new.md'); },
    renamedFromCode: () => git('mv', 'src/work.md', 'documentation/new.md'),
    renamedToCode: () => git('mv', 'documentation/old.md', 'src/new.md'),
    config: () => put('sdd/spec/config.yml'),
    hidden: () => put('documentation/.github/notes.md'),
    policy: () => put('documentation/AGENTS.md'),
    prompt: () => put('documentation/prompts/system.md'),
    symlink: () => symlinkSync('old.md', join(cwd, 'documentation/link.md')),
    empty: () => git('commit', '-qm', 'empty', '--allow-empty'),
  })) {
    git('checkout', '--detach', '-q', previous);
    change();
    variants[name] = name === 'empty' ? git('rev-parse', 'HEAD') : commit(name);
  }
  git('checkout', '--detach', '-q', base);
  put('documentation/unrelated.md');
  variants.nonDescendant = commit('rewritten head');
  git('checkout', '--detach', '-q', base);
});

after(() => rmSync(cwd, { recursive: true, force: true }));

const passed = { status: 'completed', conclusion: 'success' };
const step = (name) => ({ name, ...passed });
const files = ['test.yml', 'fuzz.yml', 'codeql.yml'];
const testedCommit = 'a'.repeat(40);
const testedTree = 'b'.repeat(40);

function fixture(attempt = 1) {
  const event = {
    action: 'synchronize', number: 42, before: previous, after: next, repository: repo,
    pull_request: { number: 42, base: { ref: 'develop', sha: base, repo }, head: { ref: headRef, sha: next, repo } },
  };
  const marker = (id) => `codeflare-docs-ci/v1 normal pr=42 head=${previous} base=${base} before=- run=${id} attempt=${attempt}`;
  const runs = files.map((file, i) => ({
    id: 100 + i, path: `.github/workflows/${file}`, repository: repo, head_repository: repo,
    event: 'pull_request', head_branch: headRef, head_sha: previous, run_attempt: attempt,
    pull_requests: [], ...passed,
  }));
  const job = (id, name, ...steps) => ({
    name, run_id: id, run_attempt: attempt, head_sha: previous, ...passed, steps: steps.map(step),
  });
  const jobs = [
    [job(100, 'Detect changed areas', marker(100)),
      job(100, 'test', 'Aggregate lane results', 'Reconcile suite coverage against the tree',
        'Write exact tested-tree receipt', 'Upload exact tested-tree receipt')],
    [job(101, 'Docs-only CI decision', marker(101)), job(101, 'Property-based fuzzing',
      'Run backend fuzz tests (extended iterations)', 'Run frontend fuzz tests', 'Run host fuzz tests')],
    [job(102, 'Docs-only CI decision', marker(102)), job(102, 'Analyze', 'Require every CodeQL shard'),
      ...['actions', 'worker', 'container-ui'].map((shard) => job(102, `Analyze (${shard})`, 'Perform CodeQL Analysis'))],
  ];
  const receipt = {
    schema: 'codeflare.pr-checks-receipt.v3', repository, workflowPath: '.github/workflows/test.yml',
    runId: '100', runAttempt: attempt, testedCommit, testedTree,
  };
  const merge = { sha: testedCommit, tree: { sha: testedTree }, parents: [{ sha: base }, { sha: previous }] };
  const responses = new Map([[`git/commits/${testedCommit}`, merge]]);
  for (const [i, file] of files.entries()) {
    responses.set(`actions/workflows/${file}/runs?event=pull_request&head_sha=${previous}&per_page=100`,
      { total_count: 1, workflow_runs: [runs[i]] });
    responses.set(`actions/runs/${runs[i].id}/attempts/${attempt}/jobs?per_page=100`,
      { total_count: jobs[i].length, jobs: jobs[i] });
    responses.set(`actions/runs/${runs[i].id}`, { ...runs[i] });
  }
  return { event, runs, jobs, receipt, merge, responses, args: {
    cwd, eventName: 'pull_request', event, repository, repositoryId: repo.id,
    async api(endpoint) {
      if (!responses.has(endpoint)) throw new Error('Unverifiable evidence');
      return responses.get(endpoint);
    },
    async downloadReceipt() { return receipt; },
  } };
}

describe('REQ-OPS-003: exact previous normal CI and docs-only synchronize', () => {
  it('accepts a verified docs rename and spec addition after normal green, without a structured PR association', async () => {
    assert.equal(await evaluateDocsOnly(fixture().args), true);
    assert.equal(await evaluateDocsOnly(fixture(2).args), true);
  });

  it('rejects mixed, unallowlisted, non-regular, empty, rewritten and incomplete exact diffs', async () => {
    for (const [name, head] of Object.entries({ ...variants, missing: 'c'.repeat(40) })) {
      const { args, event } = fixture();
      event.after = event.pull_request.head.sha = head;
      assert.equal(await evaluateDocsOnly(args), false, name);
    }
  });

  it('keeps existing behavior for first runs, retargets, forks, promotions, and non-PR events', async () => {
    for (const mutate of [
      ({ event }) => { event.action = 'opened'; },
      ({ event }) => { event.action = 'reopened'; },
      ({ event }) => { event.action = 'edited'; },
      ({ event }) => { event.pull_request.head.repo = { ...repo, id: 34 }; },
      ({ event }) => { event.pull_request.base.ref = 'main'; },
      ({ event }) => { event.pull_request.head.ref = 'develop'; },
      ({ event }) => { event.pull_request.head.ref = 'main'; },
      ({ event }) => { event.after = previous; },
      ({ event }) => { event.before = '0'.repeat(40); },
      ({ event }) => { event.number = 43; },
      ({ args }) => { args.eventName = 'push'; },
      ({ args }) => { args.eventName = 'schedule'; },
      ({ args }) => { args.eventName = 'workflow_dispatch'; },
    ]) {
      const f = fixture();
      mutate(f);
      assert.equal(await evaluateDocsOnly(f.args), false);
    }
  });

  it('fails closed on missing, pending, failed, unrelated, incomplete, duplicate, or stale run evidence', async () => {
    for (const mutate of [
      ({ responses }) => responses.clear(),
      ({ runs }) => { runs[0].status = 'in_progress'; },
      ({ runs }) => { runs[1].conclusion = 'failure'; },
      ({ runs }) => { runs[1].head_sha = next; },
      ({ runs }) => { runs[2].head_repository = { ...repo, id: 34 }; },
      ({ runs }) => { runs[2].path = '.github/workflows/example.yml'; },
      ({ runs }) => { runs[0].pull_requests = [{ number: 45 }]; },
      ({ responses }) => { responses.get('actions/runs/101/attempts/1/jobs?per_page=100').total_count += 1; },
      ({ responses }) => { responses.get(`actions/workflows/fuzz.yml/runs?event=pull_request&head_sha=${previous}&per_page=100`).total_count += 1; },
      ({ responses, runs }) => {
        const list = responses.get(`actions/workflows/fuzz.yml/runs?event=pull_request&head_sha=${previous}&per_page=100`);
        list.workflow_runs.push({ ...runs[1], id: 999, status: 'queued' });
        list.total_count += 1;
      },
      ({ responses }) => { responses.get('actions/runs/102').run_attempt = 2; },
      ({ jobs }) => { jobs[1][1].run_attempt = 2; },
    ]) {
      const f = fixture();
      mutate(f);
      assert.equal(await evaluateDocsOnly(f.args), false);
    }
  });

  it('requires an exact completed normal marker for this PR and base and never permits a skip chain', async () => {
    for (const mutate of [
      (steps) => steps.splice(0, 1),
      (steps) => { steps[0].status = 'in_progress'; },
      (steps) => { steps[0].name = steps[0].name.replace('normal', 'skip'); },
      (steps) => { steps[0].name = steps[0].name.replace('pr=42', 'pr=7'); },
      (steps) => { steps[0].name = steps[0].name.replace(`base=${base}`, `base=${previous}`); },
      (steps) => { steps[0].name = steps[0].name.replace('attempt=1', 'attempt=2'); },
      (steps) => steps.push(step(steps[0].name.replace('normal', 'skip').replace('before=-', `before=${base}`))),
    ]) {
      const f = fixture();
      mutate(f.jobs[0][0].steps);
      assert.equal(await evaluateDocsOnly(f.args), false);
    }
  });

  it('requires successful real test, receipt, fuzz and all CodeQL work in the exact attempts', async () => {
    for (const mutate of [
      ({ jobs }) => { jobs[0][1].conclusion = 'skipped'; },
      ({ jobs }) => { jobs[0][1].steps.pop(); },
      ({ receipt }) => { receipt.runAttempt = 2; },
      ({ receipt }) => { receipt.testedTree = 'd'.repeat(40); },
      ({ merge }) => { merge.parents[0].sha = previous; },
      ({ jobs }) => { jobs[1][1].steps[0].conclusion = 'skipped'; },
      ({ jobs }) => { jobs[2][1].conclusion = 'skipped'; },
      ({ jobs }) => { jobs[2][4].name = 'Wrong CodeQL shard'; },
    ]) {
      const f = fixture();
      mutate(f);
      assert.equal(await evaluateDocsOnly(f.args), false);
    }
  });
});
