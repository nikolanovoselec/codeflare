import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { validatePrChecksRun } from './validate-pr-checks-run.mjs';

const exec = promisify(execFile);
const workflows = ['test.yml', 'fuzz.yml', 'codeql.yml'];
const markerPrefix = 'codeflare-docs-ci/v1 ';
const isSha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
const isId = (value) => Number.isSafeInteger(value) && value > 0;
const passed = (entry) => entry?.status === 'completed' && entry.conclusion === 'success';
const isRepo = (entry, name, id) => entry?.id === id && entry?.full_name === name;

function exactUpdate({ eventName, event, repository, repositoryId }) {
  const pr = event?.pull_request;
  if (eventName !== 'pull_request' || event.action !== 'synchronize'
      || !isId(repositoryId) || !isRepo(event.repository, repository, repositoryId)
      || !isId(event.number) || pr?.number !== event.number || pr.base?.ref !== 'develop'
      || !isRepo(pr.base.repo, repository, repositoryId) || !isRepo(pr.head?.repo, repository, repositoryId)
      || typeof pr.head.ref !== 'string' || !pr.head.ref || ['main', 'develop'].includes(pr.head.ref)
      || !isSha(pr.base.sha) || !isSha(event.before) || !isSha(event.after)
      || event.after !== pr.head.sha || event.before === event.after) return null;
  return { repository, repositoryId, pr: event.number, base: pr.base.sha, branch: pr.head.ref,
    previous: event.before, head: event.after };
}

function prosePath(path) {
  const parts = path.split('/');
  if (!path.startsWith('documentation/') && !path.startsWith('sdd/spec/')) return false;
  if (!path.endsWith('.md') || !parts.every((part) => /^[a-z0-9][a-z0-9_.-]*$/i.test(part))) return false;
  // sdd/spec/agents.md is a product spec, not an AGENTS.md instruction file.
  const managed = /(?:^|[_.-])(?:agents|claude|gemini|copilot|instructions|skills?|prompts?|polic(?:y|ies)|config|settings|scripts?|workflows?)(?:[_.-]|$)/i;
  return path === 'sdd/spec/agents.md' || !parts.some((part) => managed.test(part));
}

function proseDiff(cwd, update) {
  const git = (...args) => execFileSync('git', args, { cwd, timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (git('rev-parse', 'HEAD').trim() !== update.base) return false;
  git('merge-base', '--is-ancestor', update.previous, update.head);
  // No rename detection: renames are a deletion plus an addition, so both paths must qualify.
  const raw = git('diff', '--raw', '-z', '--no-abbrev', '--no-ext-diff', '--no-renames', '--ignore-submodules=none',
    update.previous, update.head, '--');
  const fields = raw.split('\0');
  if (fields.pop() !== '' || !fields.length || fields.length % 2 !== 0) return false;
  for (let i = 0; i < fields.length; i += 2) {
    const record = /^:(000000|100644) (000000|100644) [a-f0-9]{40} [a-f0-9]{40} ([ADM])$/.exec(fields[i]);
    if (!record || !prosePath(fields[i + 1])) return false;
    const [, older, newer, change] = record;
    if (older !== (change === 'A' ? '000000' : '100644') || newer !== (change === 'D' ? '000000' : '100644')) return false;
  }
  return true;
}

function exactRun(run, workflow, update) {
  return passed(run) && isId(run.id) && isId(run.run_attempt)
    && run.path === `.github/workflows/${workflow}` && run.event === 'pull_request'
    && run.head_sha === update.previous && run.head_branch === update.branch
    && isRepo(run.repository, update.repository, update.repositoryId)
    && isRepo(run.head_repository, update.repository, update.repositoryId)
    && Array.isArray(run.pull_requests)
    && (run.pull_requests.length === 0 || run.pull_requests.some((pr) => pr?.number === update.pr));
}

function exactJob(jobs, name, run) {
  const matching = jobs.filter((job) => job?.name === name);
  const job = matching[0];
  if (matching.length !== 1 || !passed(job) || job.run_id !== run.id || job.run_attempt !== run.run_attempt
      || job.head_sha !== run.head_sha || !Array.isArray(job.steps)) throw new Error('Unverified normal job');
  return job;
}

function requireSteps(job, names) {
  for (const name of names) {
    const steps = job.steps.filter((step) => step?.name === name);
    if (steps.length !== 1 || !passed(steps[0])) throw new Error('Unverified normal step');
  }
}

function requireNormalMarker(job, run, update) {
  // Skipped marker steps can appear in the API too: only a successful marker is a decision.
  const markers = job.steps.filter((step) => passed(step) && step.name?.startsWith(markerPrefix));
  if (markers.length !== 1) throw new Error('Missing or ambiguous CI decision');
  const marker = /^codeflare-docs-ci\/v1 normal pr=([1-9][0-9]*) head=([a-f0-9]{40}) base=([a-f0-9]{40}) before=([a-f0-9]{40}|-) run=([1-9][0-9]*) attempt=([1-9][0-9]*)$/.exec(markers[0].name);
  if (!marker || marker[1] !== String(update.pr) || marker[2] !== update.previous || marker[3] !== update.base
      || marker[5] !== String(run.id) || marker[6] !== String(run.run_attempt)) throw new Error('CI identity mismatch');
}

async function previousNormalRun(api, workflow, update) {
  const list = await api(`actions/workflows/${workflow}/runs?event=pull_request&head_sha=${update.previous}&per_page=100`);
  if (!Array.isArray(list?.workflow_runs) || list.workflow_runs.length !== list.total_count) throw new Error('Incomplete run evidence');
  // Do not filter by success: a pending/failed run or ambiguous reuse of the same head is not green proof.
  const candidates = list.workflow_runs.filter((run) => run?.head_branch === update.branch);
  const run = candidates[0];
  if (candidates.length !== 1 || !exactRun(run, workflow, update)) throw new Error('Unverified prior run');
  const evidence = await api(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  const jobs = evidence?.jobs;
  if (!Array.isArray(jobs) || jobs.length !== evidence.total_count) throw new Error('Incomplete job evidence');
  requireNormalMarker(exactJob(jobs, workflow === 'test.yml' ? 'Detect changed areas' : 'Docs-only CI decision', run), run, update);
  let summary;
  if (workflow === 'test.yml') {
    summary = exactJob(jobs, 'test', run);
    requireSteps(summary, ['Aggregate lane results', 'Reconcile suite coverage against the tree',
      'Write exact tested-tree receipt', 'Upload exact tested-tree receipt']);
  } else if (workflow === 'fuzz.yml') {
    requireSteps(exactJob(jobs, 'Property-based fuzzing', run), ['Run backend fuzz tests (extended iterations)',
      'Run frontend fuzz tests', 'Run host fuzz tests']);
  } else {
    requireSteps(exactJob(jobs, 'Analyze', run), ['Require every CodeQL shard']);
    for (const shard of ['actions', 'worker', 'container-ui']) {
      requireSteps(exactJob(jobs, `Analyze (${shard})`, run), ['Perform CodeQL Analysis']);
    }
  }
  return { run, summary };
}

export async function evaluateDocsOnly(input) {
  try {
    const update = exactUpdate(input);
    if (!update) return false;
    const { api, cwd, downloadReceipt, fetchHeads } = input;
    await fetchHeads?.(update.previous, update.head);
    if (!proseDiff(cwd, update)) return false;
    const evidence = await Promise.all(workflows.map((file) => previousNormalRun(api, file, update)));
    const [{ run, summary }] = evidence;
    const receipt = await downloadReceipt(run.id);
    if (!isSha(receipt?.testedCommit)) return false;
    const tested = await api(`git/commits/${receipt.testedCommit}`);
    if (tested?.sha !== receipt.testedCommit || !isSha(tested.tree?.sha) || !Array.isArray(tested.parents)
        || tested.parents.length !== 2 || tested.parents[0]?.sha !== update.base
        || tested.parents[1]?.sha !== update.previous) return false;
    validatePrChecksRun(run, { summaryJob: summary }, receipt, {
      repo: update.repository, sha: update.previous, tree: tested.tree.sha, runId: String(run.id),
    });
    // Reject a re-run that started while reading the jobs or the artifact.
    const current = await Promise.all(evidence.map(({ run }) => api(`actions/runs/${run.id}`)));
    return current.every((run, i) => exactRun(run, workflows[i], update)
      && run.id === evidence[i].run.id && run.run_attempt === evidence[i].run.run_attempt);
  } catch {
    // Unavailable/ambiguous evidence never suppresses normal CI.
    return false;
  }
}

async function main(env) {
  const repository = env.GITHUB_REPOSITORY;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) return;
  const cwd = process.cwd();
  const deadline = Date.now() + 40000;
  const run = (command, args) => exec(command, args, {
    cwd, timeout: Math.max(1, deadline - Date.now()), maxBuffer: 8 * 1024 * 1024,
  });
  const skip = await evaluateDocsOnly({
    eventName: env.GITHUB_EVENT_NAME, event: JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')),
    repository, repositoryId: Number(env.GITHUB_REPOSITORY_ID), cwd,
    // Fetch only the exact commits; a short graph can prove ancestry but cannot make an incomplete diff pass.
    fetchHeads: (previous, head) => run('git', ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
      'fetch', '--no-tags', '--no-recurse-submodules', '--filter=blob:none', '--depth=50', 'origin', previous, head]),
    api: async (endpoint) => JSON.parse((await run('gh', ['api', `repos/${repository}/${endpoint}`])).stdout),
    downloadReceipt: async (id) => {
      const directory = mkdtempSync(join(tmpdir(), 'docs-only-ci-receipt-'));
      try {
        await run('gh', ['run', 'download', String(id), '--repo', repository,
          '--name', `pr-checks-receipt-${id}`, '--dir', directory]);
        const path = join(directory, 'pr-checks-receipt.json');
        const info = lstatSync(path);
        if (!info.isFile() || info.size > 4096) throw new Error('Invalid tested-tree receipt');
        return JSON.parse(readFileSync(path, 'utf8'));
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  });
  if (skip) appendFileSync(env.GITHUB_OUTPUT, 'skip=true\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.env);
}
