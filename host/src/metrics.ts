/**
 * System metrics collection for the terminal server.
 *
 * Provides sync status, disk usage, and system metrics (CPU, memory)
 * for the /health endpoint.
 */

import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { piTranscriptId, resolveTranscriptBinding, type TranscriptSource } from './transcript-binding.js';
import type { Logger, SyncStatus, SystemMetrics, CachedDiskMetrics } from './types.js';
import { RESTORE_QUARANTINE_FILE, SYNC_STATUS_FILE } from './runtime-paths.js';
import { parseWorkspaceRepo, type WorkspaceRepo } from './git-clone.js';

const execFileAsync = promisify(execFile);

/**
 * Bound for a single inventory `git` call. /health is polled with `--max-time 1`
 * inside a 10s metrics budget, so a hung repository must not hold the tick.
 */
const WORKSPACE_REPO_GIT_TIMEOUT_MS = 2000;

/** Mirrors MAX_TRACKED_CLONES in src/lib/clone-targets.ts: the Worker keeps at most 20. */
const MAX_WORKSPACE_REPOS = 20;
const WORKSPACE_REPO_INVENTORY_BUDGET_MS = 8000;

/**
 * REQ-GITHUB-015 AC1: the inventory is only meaningful once the startup restore
 * has finished. Before that the workspace is legitimately incomplete, and
 * reporting it would prune every repository the restore has not yet recreated.
 * The entrypoint exports this flag path and touches the file after the restore
 * block. No-ops in tests and dev mode where the variable is unset.
 */
export function isWorkspaceInventoryReady(): boolean {
  const flagPath = process.env.CODEFLARE_CLONE_RESTORE_FLAG_FILE;
  if (!flagPath) return true;
  return fs.existsSync(flagPath);
}

export function getRepositoryRestoreStatus(): 'pending' | 'restoring' | 'complete' | 'issues' | undefined {
  const flag = process.env.CODEFLARE_CLONE_RESTORE_FLAG_FILE;
  if (!flag || process.env.CODEFLARE_OPERATOR_SESSION === 'true'
    || !(process.env.GIT_CLONE_TARGETS?.trim() || process.env.GIT_CLONE_REPO)) return undefined;
  try {
    const value = fs.readFileSync(flag, 'utf8').trim();
    if (value === 'complete' || value === 'issues') return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return fs.existsSync(`${flag}.running`) ? 'restoring' : 'pending';
    }
  }
  return undefined;
}

/** Display names from the launch directive, independent of refreshed inventory. */
export function getRepositoryRestoreRepos(): string[] | undefined {
  const targets = process.env.GIT_CLONE_TARGETS || process.env.GIT_CLONE_REPO;
  if (!targets) return undefined;
  const repos = new Set<string>();
  for (const target of targets.trim().split(/\s+/)) {
    const repo = target.split('#', 1)[0];
    if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo) && !/\/\.{1,2}$/.test(repo)) repos.add(repo);
    if (repos.size === 21) break;
  }
  return repos.size ? [...repos] : undefined;
}

/**
 * REQ-GITHUB-015 AC1: report the GitHub repositories checked out at the top of
 * the workspace, whichever way they arrived (session clone, repository panel, or
 * the agent running git itself). The Worker persists this on the session record
 * each metrics tick, so a repository the user deletes stops being reported and
 * therefore stops being restored.
 *
 * Only direct children are inspected (a nested repository is restored by its
 * parent, not on its own), one entry per repository, ordered by repository name
 * so the reported inventory is stable, and at most MAX_WORKSPACE_REPOS entries
 * are inspected. An incomplete scan has no authority to replace tracking;
 * an empty array means a successful scan found nothing eligible.
 */
export async function collectWorkspaceRepos(
  workspaceRoot: string,
  log: Logger,
  budgetMs = WORKSPACE_REPO_INVENTORY_BUDGET_MS,
): Promise<WorkspaceRepo[] | undefined> {
  const deadline = Date.now() + budgetMs;
  const readBeforeDeadline = async <T>(read: () => Promise<T>): Promise<T> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Workspace inventory deadline exceeded');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([read(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Workspace inventory deadline exceeded')), remaining);
      })]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  let entries: fs.Dirent[];
  try {
    entries = await readBeforeDeadline(() => fs.promises.readdir(workspaceRoot, { withFileTypes: true }));
  } catch (e: unknown) {
    log('debug', 'Workspace repo inventory skipped', {
      error: e instanceof Error ? e.message : String(e),
    });
    return undefined;
  }
  const githubHost = process.env.GITHUB_HOST || 'github.com';
  // Do not let Git discover a parent checkout when this child's metadata is broken.
  const gitEnv = { ...process.env, LC_ALL: 'C', GIT_CEILING_DIRECTORIES: workspaceRoot };
  const byRepo = new Map<string, WorkspaceRepo>();
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (dirs.length > MAX_WORKSPACE_REPOS) return undefined;
  for (const name of dirs) {
    const dir = `${workspaceRoot}/${name}`;
    try {
      await readBeforeDeadline(() => fs.promises.lstat(`${dir}/.git`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return undefined;
    }
    const git = ['-C', dir];
    const readRemote = async (...args: string[]) => {
      const timeout = Math.min(WORKSPACE_REPO_GIT_TIMEOUT_MS, deadline - Date.now());
      if (timeout <= 0) throw new Error('Workspace inventory deadline exceeded');
      const { stdout } = await execFileAsync('git', [...git, 'remote', ...args], { timeout, env: gitEnv });
      return stdout.trim();
    };
    let origin: string;
    try {
      origin = await readRemote('get-url', 'origin');
    } catch (error) {
      const failure = error as { code?: number; stderr?: string };
      if (failure.code !== 2 || failure.stderr?.trim() !== "error: No such remote 'origin'") return undefined;
      try {
        const remotes = (await readRemote()).split('\n').filter(Boolean);
        if (remotes.length !== 1) continue;
        origin = await readRemote('get-url', '--', remotes[0]);
      } catch {
        return undefined;
      }
    }
    let branch: string | undefined;
    const branchBudget = Math.min(WORKSPACE_REPO_GIT_TIMEOUT_MS, deadline - Date.now());
    if (branchBudget <= 0) return undefined;
    try {
      const { stdout } = await execFileAsync('git', [...git, 'symbolic-ref', '--quiet', '--short', 'HEAD'], {
        timeout: branchBudget, env: gitEnv,
      });
      branch = stdout.trim();
    } catch (error) {
      // A detached checkout has no branch, but is still eligible for tracking.
      const failure = error as { code?: number; stderr?: string };
      if (failure.code !== 1 || failure.stderr !== '') return undefined;
    }
    const repo = parseWorkspaceRepo(origin, branch, githubHost);
    if (repo && !byRepo.has(repo.repo)) byRepo.set(repo.repo, repo);
  }
  if (Date.now() >= deadline) return undefined;
  return [...byRepo.values()].sort((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0));
}

/**
 * Read sync status from the file written by the rclone daemon.
 */
export function getSyncStatus(): SyncStatus {
  try {
    const data = fs.readFileSync(SYNC_STATUS_FILE, 'utf8');
    return JSON.parse(data) as SyncStatus;
  } catch {
    return { status: 'pending', error: null, userPath: null };
  }
}

/** A restore omission is independent of whether the current save succeeded. */
export function getRestoreWarning(): string | undefined {
  try {
    const { unavailable } = JSON.parse(fs.readFileSync(RESTORE_QUARANTINE_FILE, 'utf8'));
    if (Number.isSafeInteger(unavailable) && unavailable > 0 && unavailable <= 16) {
      return `Workspace restored with ${unavailable} unavailable ${unavailable === 1 ? 'file' : 'files'}.`;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'Workspace restore status unavailable.';
  }
}

export type { TranscriptSource } from './transcript-binding.js';

/** Sample the exact resume binding, never the newest file in a shared store.
 * Only bounded binding metadata is read. An unavailable sample must not fail health. */
export async function transcriptSize(source: TranscriptSource): Promise<number | undefined> {
  // An optional disk sample must not consume the runtime liveness budget.
  const deadline = AbortSignal.timeout(250);
  return Promise.race([readTranscriptSize(source, deadline), new Promise<undefined>(resolve => {
    deadline.addEventListener('abort', () => resolve(undefined), { once: true });
  })]);
}

async function readBinding(path: string, limit: number) {
  // Only an absent binding can fall back to Herdr's native registration.
  const info = await fs.promises.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return;
  if (!info.isFile() || info.size > limit || await fs.promises.realpath(path) !== path) throw new Error('Invalid binding');
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const handle = await fs.promises.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev || opened.nlink !== 1) throw new Error('Invalid binding');
    const bytes = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== info.size) throw new Error('Binding changed');
    return bytes.toString('utf8', 0, bytesRead);
  } finally { await handle.close(); }
}

async function readTranscriptSize(source: TranscriptSource, deadline: AbortSignal) {
  try {
    const binding = await resolveTranscriptBinding(source, (key, limit) => readBinding(join(source.home, key), limit));
    if (!binding || deadline.aborted) return;
    const directory = join(source.home, binding.directory);
    if (await fs.promises.realpath(directory) !== directory) return;
    let file: string | undefined;
    if ('piId' in binding) {
      let scanned = 0;
      for await (const entry of await fs.promises.opendir(directory)) {
        if (deadline.aborted || ++scanned > 4096) return;
        if (piTranscriptId(entry.name) !== binding.piId) continue;
        if (file) return;
        file = entry.name;
      }
    } else {
      file = binding.file;
    }
    if (!file) return;
    const info = await fs.promises.lstat(join(directory, file));
    if (info.isFile() && info.nlink === 1) return info.size;
  } catch { /* Missing, redirected or retired binding. */ }
}

// Cached disk metrics to avoid shelling out on every health check
let cachedDiskMetrics: CachedDiskMetrics = { value: '...', lastUpdated: 0 };
const DISK_CACHE_TTL = 30000; // 30 seconds

/**
 * Get disk usage for /home/user (cached for 30s).
 */
export async function getDiskMetrics(log: Logger): Promise<string> {
  if (Date.now() - cachedDiskMetrics.lastUpdated < DISK_CACHE_TTL) {
    return cachedDiskMetrics.value;
  }
  try {
    const { stdout } = await execFileAsync('df', ['-h', '/home/user']);
    const lines = stdout.trim().split('\n');
    if (lines.length >= 2) {
      const fields = lines[1].split(/\s+/);
      cachedDiskMetrics = { value: `${fields[2]}/${fields[1]}`, lastUpdated: Date.now() };
    }
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    log('debug', 'Disk metrics fetch failed', { error: message });
  }
  return cachedDiskMetrics.value;
}

/**
 * Get system metrics: CPU load, memory usage, and disk usage.
 */
export async function getSystemMetrics(log: Logger): Promise<SystemMetrics> {
  const metrics = { cpu: '...', mem: '...', hdd: '...' };
  try {
    const loadAvg = os.loadavg()[0];
    const cpus = os.cpus().length;
    metrics.cpu = ((loadAvg / cpus) * 100).toFixed(0) + '%';
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    log('debug', 'CPU metrics fetch failed', { error: message });
  }
  try {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;
    const usedGB = (usedMem / 1024 / 1024 / 1024).toFixed(1);
    const totalGB = (totalMem / 1024 / 1024 / 1024).toFixed(1);
    metrics.mem = usedGB + '/' + totalGB + 'G';
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    log('debug', 'Memory metrics fetch failed', { error: message });
  }
  metrics.hdd = await getDiskMetrics(log);
  return metrics;
}
