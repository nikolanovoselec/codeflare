import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { recallActiveRepo } from "./active-repo-memory";

const FALLBACK_INTERVAL_MS = 15_000;

type ExtensionContext = {
  mode: string;
  cwd: string;
  hasUI: boolean;
  sessionManager: { getCwd(): string };
  ui: { setStatus(key: string, value: string | undefined): void };
};

type ExtensionAPI = {
  events: { on(channel: string, handler: (data: unknown) => void): void };
  on(event: string, handler: (event: unknown, ctx: ExtensionContext) => void): void;
};

function findGitRoot(startDir: string): string | undefined {
  let current = startDir;
  while (true) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function gitOutput(repo: string, args: string[], signal: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", args, {
      cwd: repo,
      encoding: "utf8",
      timeout: 1_000,
      signal,
    }, (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined));
  });
}

// Shared with codeflare-pi.ts (which owns the writes); read here only as the
// guarded display-only last resort in repositoryLabel.
const ACTIVE_REPO_SENTINEL = "/home/user/.cache/codeflare-hooks/graphify-active-cwd";

function sentinelRepoForDisplay(ctx: ExtensionContext): string | undefined {
  let content: string | undefined;
  try {
    content = readFileSync(ACTIVE_REPO_SENTINEL, "utf8");
  } catch {
    return undefined;
  }
  const value = content.trim();
  if (!value || !existsSync(join(value, ".git"))) return undefined;
  const insideSessionRoot = [ctx.sessionManager.getCwd(), ctx.cwd].some((root) =>
    Boolean(root) && (value === root || value.startsWith(root.endsWith("/") ? root : `${root}/`)),
  );
  return insideSessionRoot ? value : undefined;
}

// Reuse Git's own branch label, never parse a repository-supplied ref or
// follow a linked worktree's gitdir pointer. The idle probe always asks Git.
async function headStamp(repo: string): Promise<string | undefined> {
  try {
    const info = await lstat(join(repo, '.git', 'HEAD'), { bigint: true });
    if (info.isFile()) return `${info.dev}:${info.ino}:${info.ctimeNs}:${info.mtimeNs}:${info.size}`;
  } catch { /* Missing or nonstandard Git layout: use Git itself. */ }
}

async function repositoryLabel(session: StatusSession, force: boolean): Promise<string | undefined> {
  const { context: ctx, controller: { signal } } = session;
  // The cwd git roots miss whenever the session cwd is a non-repo parent
  // workspace and work happens in a nested repo via `git -C` / `cd repo &&`.
  // Fall back to the repo codeflare-pi last resolved in this process, then the
  // guarded display-only sentinel.
  const remembered = recallActiveRepo();
  const repo = findGitRoot(ctx.sessionManager.getCwd()) ?? findGitRoot(ctx.cwd)
    ?? (remembered && existsSync(join(remembered, ".git")) ? remembered : undefined)
    ?? sentinelRepoForDisplay(ctx);
  if (!repo) { session.branch = undefined; return undefined; }

  const stamp = await headStamp(repo);
  if (signal.aborted) return undefined;
  if (!force && stamp && session.branch?.repo === repo && session.branch.stamp === stamp) return session.branch.label;
  const branch = await gitOutput(repo, ["branch", "--show-current"], signal);
  if (signal.aborted) return undefined;
  session.branch = branch && stamp ? { repo, stamp, label: `${basename(repo)}:${branch}` } : undefined;
  const head = branch ?? await gitOutput(repo, ["rev-parse", "--short", "HEAD"], signal);
  return `${basename(repo)}:${head ?? "detached"}`;
}

type StatusSession = {
  context: ExtensionContext;
  controller: AbortController;
  interval?: ReturnType<typeof setInterval>;
  label?: string;
  branch?: { repo: string; stamp: string; label: string };
  force?: boolean;
  checking: boolean;
  pending: boolean;
};

export default function (pi: ExtensionAPI) {
  let current: StatusSession | undefined;

  // A workflow's session_start handler may run before the footer's.
  const workflows = new WeakMap<object, Map<string, string>>();
  for (const name of ["loop", "validator"]) {
    // Open TUI sorts by status key. Group these after Goal without changing the labels.
    const key = `goal-${name}`;
    pi.events.on(`codeflare:workflow:${name}`, (data) => {
      const { session, state } = (data ?? {}) as { session?: unknown; state?: string };
      if (!session || typeof session !== "object") return;
      const label = state === "enabled" ? `${name} - active` : state === "paused" ? `${name} - paused` : undefined;
      const labels = workflows.get(session) ?? new Map<string, string>();
      if (labels.get(key) === label) return;
      if (label) labels.set(key, label);
      else labels.delete(key);
      workflows.set(session, labels);
      if (current?.context.sessionManager === session) current.context.ui.setStatus(key, label);
    });
  }

  async function refreshStatus(session: StatusSession, force = false): Promise<void> {
    session.force ||= force;
    if (session.checking) {
      session.pending = true;
      return;
    }
    session.checking = true;
    try {
      do {
        session.pending = false;
        let label: string | undefined;
        const recheck = session.force;
        session.force = false;
        try {
          label = await repositoryLabel(session, recheck);
        } catch { /* Cosmetic metadata is optional. */ }
        if (current !== session) return;
        if (label !== session.label) {
          session.context.ui.setStatus("codeflare-session", label);
          session.label = label;
        }
      } while (session.pending);
    } finally {
      session.checking = false;
    }
  }

  function stop(): void {
    const session = current;
    if (!session) return;
    current = undefined;
    clearInterval(session.interval);
    session.controller.abort();
    if (session.label !== undefined) session.context.ui.setStatus("codeflare-session", undefined);
    const { sessionManager, ui } = session.context;
    workflows.get(sessionManager)?.forEach((_, key) => ui.setStatus(key, undefined));
    workflows.delete(sessionManager);
  }

  pi.on("session_start", (_event, ctx) => {
    stop();
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    const session: StatusSession = {
      context: ctx, controller: new AbortController(), checking: false, pending: false,
    };
    current = session;
    workflows.get(ctx.sessionManager)?.forEach((label, key) => ctx.ui.setStatus(key, label));
    void refreshStatus(session);
    session.interval = setInterval(() => void refreshStatus(session, true), FALLBACK_INTERVAL_MS);
    session.interval.unref?.();
  });
  pi.on("session_shutdown", stop);

  const refresh = (_event: unknown, ctx: ExtensionContext): void => {
    if (!current || ctx.mode !== "tui" || !ctx.hasUI) return;
    current.context = ctx;
    void refreshStatus(current);
  };
  pi.on("resources_discover", refresh);
  pi.on("tool_execution_end", refresh);
}
