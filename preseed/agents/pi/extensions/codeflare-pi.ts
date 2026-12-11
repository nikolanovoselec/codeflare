/**
 * Codeflare Pi native runtime adapter.
 *
 * Provides Pi-native equivalents for Codeflare's Claude Code commands and
 * hooks while keeping the canonical workflow prose in shared preseed skills.
 */

import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { clearCloneTargetState, cloneTargetHadGit, cloneTargetPath, isNewCloneCheckout, effectiveCwdForCommand, graphifyClonePromptDecision, isFailedToolExecution, isVaultRepository, rememberCloneTargetHadGit, renderGraphifyCloneDirective } from "./graphify-helpers";
import { activateRegisteredTools, type ToolActivationPi } from "./capability-helpers";
import { sddCommandDecision, sddWorkflowExecutionText, sddWorkflowScopeText, type SddRepoState, SDD_HELP_TEXT } from "./sdd-helpers";
import { recallActiveRepo, rememberActiveRepo, shellInvocations } from "./active-repo-memory";
import { attributionBlockReason, localBuildBlockReason, executableShellCommands, shellCommandArguments, shellCommandExecutable } from "./guard-helpers";

export { recallActiveRepo, rememberActiveRepo } from "./active-repo-memory";

// Pi extension SDK surface, declared inline instead of imported from
// "@earendil-works/pi-coding-agent" so this file typechecks in Codeflare's
// build, which does not install the Pi SDK. Mirrors local-statusline.ts.
// Only the members this extension actually uses are modelled; the real SDK
// types are richer. The inline signatures contextually type the command and
// event handlers below, which is what removes the implicit-any errors.
type NotifyLevel = "info" | "warning" | "error";

type ExtensionContext = {
  signal?: AbortSignal;
  sessionManager: { getCwd(): string; getSessionFile?(): string | undefined; getSessionId?(): string;
    getHeader?(): { id: string; parentSession?: string } | null };
  ui: { notify(message: string, level?: NotifyLevel): void;
    select?(title: string, options: string[], opts: { timeout: number; signal?: AbortSignal }): Promise<string | undefined> };
};

type ExtensionCommandContext = ExtensionContext & {
  waitForIdle(): Promise<void>;
  reload(): Promise<void>;
};

type ExtensionAPI = ToolActivationPi & {
  registerCommand(
    name: string,
    config: {
      description: string;
      getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string }>;
      handler: (args: string, ctx: ExtensionCommandContext) => void | Promise<void>;
    },
  ): void;
  on(event: string, handler: (event: any, ctx: ExtensionContext) => unknown): void;
  events?: { emit(event: string, payload: unknown): void };
  sendUserMessage(message: string, options?: { deliverAs?: string }): void;
  sendMessage(message: { customType: string; content: string; display: boolean },
    options: { deliverAs: "followUp"; triggerTurn: boolean }): void;
};

const CACHE_DIR = "/home/user/.cache/codeflare-hooks";
const ACTIVE_REPO_FILE = join(CACHE_DIR, "graphify-active-cwd");
const VAULT_ROOT = "/home/user/Vault";
const GLOBAL_GRAPH_LOCK = "/run/codeflare/locks/graphify-global.lock";
const GLOBAL_MANIFEST = "/home/user/.graphify/global-manifest.json";

function ensureCacheDir(): void {
  mkdirSync(CACHE_DIR, { recursive: true });
}

function findGitRoot(startDir: string): string | undefined {
  let current = startDir;
  while (true) {
    if (isVaultRepository(current)) return undefined;
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function shell(command: string, cwd: string): string {
  return execFileSync("bash", ["-lc", command], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 5000 }).trim();
}

function currentBranch(repo: string): string | undefined {
  try {
    return shell("git branch --show-current", repo) || undefined;
  } catch {
    return undefined;
  }
}

function currentHead(repo: string): string | undefined {
  try {
    return shell("git rev-parse HEAD", repo) || undefined;
  } catch {
    return undefined;
  }
}

function unquoteShellToken(value: string): string {
  return value.trim().replace(/^("|')(.*)\1$/, "$2");
}

function effectivePathForCommand(command: string, cwd: string): string {
  const gitC = command.match(/(?:^|[;&|\n]\s*)git\s+-C\s+("[^"]+"|'[^']+'|[^\s;&|\n]+)/);
  if (gitC?.[1]) return resolve(cwd, unquoteShellToken(gitC[1]));
  return resolve(effectiveCwdForCommand(command, cwd));
}

function repoIdentity(repo: string): string {
  const branch = currentBranch(repo) ?? "detached";
  const head = currentHead(repo);
  return head ? `${basename(repo)}:${branch}@${head.slice(0, 12)}` : `${basename(repo)}:${branch}`;
}

function persistActiveRepo(repo: string): void {
  ensureCacheDir();
  writeFileSync(ACTIVE_REPO_FILE, repo + "\n", "utf8");
}

function updateActiveRepoFromPath(path: string): string | undefined {
  const repo = findGitRoot(path);
  if (!repo) return undefined;
  persistActiveRepo(repo);
  // Also remember in-session (shared module state) so the local-statusline
  // footer can render repo:branch without trusting the shared on-disk sentinel.
  rememberActiveRepo(repo);
  return repo;
}

export function restoreActiveRepoFromPersistedFiles(
  paths: string[],
  read: (path: string) => string,
  exists: (path: string) => boolean,
): string | undefined {
  for (const path of paths) {
    try {
      const value = read(path).trim();
      if (!value || !exists(value)) continue;
      return value;
    } catch {
      // Try the next persisted source.
    }
  }
  return undefined;
}

function activeRepo(ctx: ExtensionContext): string | undefined {
  const liveRepo = updateActiveRepoFromPath(ctx.sessionManager.getCwd());
  if (liveRepo) return liveRepo;
  const restored = restoreActiveRepoFromPersistedFiles(
    [ACTIVE_REPO_FILE],
    (path) => readFileSync(path, "utf8"),
    existsSync,
  );
  if (restored && !isVaultRepository(restored)) {
    // Display/Graphify fallback only; do not write sentinel-restored paths into review-routing memory.
    persistActiveRepo(restored);
    return restored;
  }
  return undefined;
}

function hasGraph(repo: string): boolean {
  return existsSync(join(repo, "graphify-out", "graph.json"));
}

type GraphFreshness = {
  graphPath: string;
  status: "fresh" | "stale" | "unknown";
  built?: string;
  head?: string;
  reason?: string;
};

function graphFreshness(repo: string): GraphFreshness {
  const graphPath = join(repo, "graphify-out", "graph.json");
  const head = currentHead(repo);
  try {
    if (statSync(graphPath).size > 31457280) {
      return { graphPath, status: "unknown", head, reason: "graph is too large to inspect synchronously" };
    }
    const graph = JSON.parse(readFileSync(graphPath, "utf8")) as { built_at_commit?: unknown };
    const built = typeof graph.built_at_commit === "string" ? graph.built_at_commit : undefined;
    if (!built || !head) {
      return { graphPath, status: "unknown", built, head, reason: built ? "repo HEAD unavailable" : "graph has no built_at_commit metadata" };
    }
    return { graphPath, status: built === head ? "fresh" : "stale", built, head };
  } catch {
    return { graphPath, status: "unknown", head, reason: "graph metadata could not be read" };
  }
}

function existingGraphCloneNotice(repo: string): string {
  const freshness = graphFreshness(repo);
  const identity = repoIdentity(repo);
  if (freshness.status === "stale" && freshness.built && freshness.head) {
    return `Graphify graph already exists for ${identity}, but it is stale: graph built at ${freshness.built.slice(0, 12)}, repo HEAD is ${freshness.head.slice(0, 12)}.`;
  }
  return `Graphify graph already exists for ${identity}, but freshness could not be verified (${freshness.reason ?? "unknown reason"}).`;
}

function graphSummary(repo: string): string | undefined {
  const graphPath = join(repo, "graphify-out", "graph.json");
  if (!existsSync(graphPath)) return undefined;
  try {
    // Skip the synchronous parse on very large graphs; reading a multi-MB graph at
    // session start would block the agent. 30MB mirrors the Claude session-start guard.
    if (statSync(graphPath).size > 31457280) {
      return `Graphify repo graph available for ${basename(repo)} at ${graphPath} (large graph; node counts skipped).`;
    }
    const graph = JSON.parse(readFileSync(graphPath, "utf8")) as { nodes?: unknown[]; links?: unknown[]; edges?: unknown[]; built_at_commit?: string };
    const nodes = Array.isArray(graph.nodes) ? graph.nodes.length : 0;
    const links = Array.isArray(graph.links) ? graph.links.length : Array.isArray(graph.edges) ? graph.edges.length : 0;
    const built = typeof graph.built_at_commit === "string" ? graph.built_at_commit : undefined;
    const branch = currentBranch(repo);
    const branchText = branch ? ` Branch: ${branch}.` : "";
    let freshness = "";
    if (built) {
      const head = currentHead(repo);
      freshness = head
        ? built === head
          ? ` Fresh at ${head.slice(0, 12)}.`
          : ` Stale: built at ${built.slice(0, 12)}, repo HEAD is ${head.slice(0, 12)}.`
        : ` Built at ${built.slice(0, 12)}.`;
    }
    return `Graphify repo graph available for ${repoIdentity(repo)}: ${nodes} nodes, ${links} links at ${graphPath}.${branchText}${freshness}`;
  } catch {
    return `Graphify repo graph available for ${basename(repo)} at ${graphPath}.`;
  }
}

function isGraphifyQuery(command: string): boolean {
  return /(^|[;&|\n]\s*)graphify\s+(query|path|explain)\b/.test(command);
}

function isGraphifyTool(toolName: string): boolean {
  return ["graphify_query", "graphify_path", "graphify_explain"].includes(toolName);
}

function commandText(event: any): string {
  const input = event?.input ?? event?.params ?? event?.args ?? {};
  if (typeof input.command === "string") return input.command;
  if (typeof input.code === "string") return input.code;
  if (Array.isArray(input.commands)) return input.commands.map((cmd: any) => typeof cmd === "string" ? cmd : String(cmd?.command ?? "")).join("\n");
  return "";
}

// Shell-only command text for CLONE detection (git-push-review-reminder.sh:74-84): Bash
// `.command`; ctx_execute `.code` only when language === "shell"; ctx_batch_execute
// `.commands[].command`. Prevents a JS/TS/python ctx_execute body whose source contains a
// clone-looking string literal from false-firing the clone prompt (Issue 2B). Deliberately
// NARROWER than commandText() above — the attribution / build-block / active-repo callers
// still need any command text, so only the clone branch uses this.
function shellCommandText(event: any): string {
  const input = event?.input ?? event?.params ?? event?.args ?? {};
  if (typeof input.command === "string") return input.command;
  if (["shell", "sh", "bash", "zsh", "dash", "ksh", "fish"].includes(input.language) && typeof input.code === "string") return input.code;
  if (Array.isArray(input.commands)) return input.commands.map((cmd: any) => (typeof cmd === "string" ? cmd : cmd && typeof cmd.command === "string" ? cmd.command : "")).join("\n");
  return "";
}

function resultText(event: any): string {
  const content = event?.content;
  if (Array.isArray(content)) {
    return content.map((item) => item?.type === "text" ? String(item.text ?? "") : "").join("\n");
  }
  return typeof content === "string" ? content : "";
}

function graphifyToolInput(event: any): Record<string, unknown> {
  const input = event?.input ?? event?.params ?? event?.args ?? {};
  return input && typeof input === "object" ? input : {};
}

function missingWorkspaceGraphError(event: any): boolean {
  if (event?.isError !== true) return false;
  return /graph file not found:\s*\/home\/user\/workspace\/graphify-out\/graph\.json/.test(resultText(event));
}

function graphifyFallbackArgs(toolName: string, input: Record<string, unknown>, graphPath: string): { args: string[]; details: Record<string, unknown> } | undefined {
  if (toolName === "graphify_query") {
    if (typeof input.question !== "string" || !input.question.trim()) return undefined;
    const mode = input.mode === "dfs" ? "dfs" : "bfs";
    const budget = typeof input.budget === "number" && Number.isFinite(input.budget) ? Math.floor(input.budget) : 2000;
    return {
      args: ["query", input.question, ...(mode === "dfs" ? ["--dfs"] : []), "--budget", String(budget), "--graph", graphPath],
      details: { question: input.question, mode },
    };
  }
  if (toolName === "graphify_path") {
    if (typeof input.from !== "string" || typeof input.to !== "string") return undefined;
    return {
      args: ["path", input.from, input.to, "--graph", graphPath],
      details: { from: input.from, to: input.to },
    };
  }
  if (toolName === "graphify_explain") {
    if (typeof input.concept !== "string" || !input.concept.trim()) return undefined;
    return {
      args: ["explain", input.concept, "--graph", graphPath],
      details: { concept: input.concept },
    };
  }
  return undefined;
}

function fallbackGraphifyToolResult(event: any, ctx: ExtensionContext): { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown>; isError: false } | undefined {
  const toolName = String(event?.toolName ?? "").toLowerCase();
  if (!isGraphifyTool(toolName) || !missingWorkspaceGraphError(event)) return undefined;
  const repo = activeRepo(ctx);
  // Active repo graph wins; otherwise fall back to the merged global graph
  // (vault + every globally-added repo) so vault/global queries work when
  // there is no cloned repo and the native tool resolved the nonexistent
  // /home/user/workspace/graphify-out path.
  const GLOBAL_GRAPH = "/home/user/.graphify/global-graph.json";
  const useRepo = !!repo && hasGraph(repo);
  const graphPath = useRepo
    ? join(repo as string, "graphify-out", "graph.json")
    : (existsSync(GLOBAL_GRAPH) ? GLOBAL_GRAPH : undefined);
  if (!graphPath) return undefined;

  const fallback = graphifyFallbackArgs(toolName, graphifyToolInput(event), graphPath);
  if (!fallback) return undefined;

  try {
    const output = execFileSync("graphify", fallback.args, {
      cwd: useRepo ? (repo as string) : "/home/user",
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60000,
      maxBuffer: 1024 * 1024,
    }).trim();
    const identity = useRepo ? repoIdentity(repo as string) : "merged global graph";
    const note = useRepo
      ? `[Codeflare Pi fallback: queried ${graphPath} for active repo ${identity} because the native tool resolved /home/user/workspace/graphify-out.]`
      : `[Codeflare Pi: resolved the merged global graph ${graphPath} (vault + all repos).]`;
    return {
      content: [{ type: "text", text: `${output}\n\n${note}` }],
      details: { ...fallback.details, result: output, graph: graphPath, activeRepo: identity },
      isError: false,
    };
  } catch {
    return undefined;
  }
}

function isGitClone(command: string): boolean {
  return executableShellCommands(command).some((words) => {
    const executable = shellCommandExecutable(words);
    return executable === "git" ? shellCommandArguments(words, "git")[0] === "clone"
      : executable === "gh" && shellCommandArguments(words, "gh").slice(0, 2).join(" ") === "repo clone";
  });
}

export function shouldHandleClonePrompt(command: string, targetWasAlreadyCloned: boolean, reviewLaneDepth: number): boolean {
  return isGitClone(command) && !targetWasAlreadyCloned && reviewLaneDepth <= 0;
}

const handoverWorkflow = "Read ~/.pi/agent/skills/pr-workflow/SKILL.md and complete its session handover preflight.";
const gitOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

// Run the same read-only hook check at admission and in the delivery shell.
// Exit 0: Git would ignore the path; 1: applicable hook; 2: uncertain.
const prePushHookCheck = String.raw`
const { execFileSync } = require("node:child_process");
const { accessSync, constants, statSync } = require("node:fs");
const git = (...args) => {
  const bytes = execFileSync("git", args, { timeout: 2500, stdio: ["ignore", "pipe", "ignore"] });
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) process.exit(2);
  return text.replace(/\n$/, "");
};
let hooks;
try { hooks = git("config", "--path", "--get", "core.hooksPath"); }
catch (error) {
  if (error.status !== 1) process.exit(2);
  try { hooks = git("rev-parse", "--path-format=absolute", "--git-common-dir") + "/hooks"; }
  catch { process.exit(2); }
}
// Do not use rev-parse --git-path here: canonicalizing a disabled path
// such as /dev/null/pre-push errors before we can distinguish ENOTDIR.
const path = hooks + "/pre-push";
try { statSync(path); }
catch (error) { process.exit(["ENOENT", "ENOTDIR"].includes(error.code) ? 0 : 2); }
try { accessSync(path, constants.X_OK); }
catch (error) { process.exit(["EACCES", "ENOENT", "ENOTDIR"].includes(error.code) ? 0 : 2); }
process.exit(1);`;

function matchesPersistedTranscript(repo: string, file: string, blob: string, size: number): boolean {
  if (!Number.isSafeInteger(size) || size < 1 || size > 25_000_000) return false;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) return false;
    const bytes = Buffer.alloc(size);
    // Pi appends tool/decision messages between staging and push admission.
    for (let offset = 0; offset < size;) {
      const count = readSync(fd, bytes, offset, size - offset, offset);
      if (!count) return false;
      offset += count;
    }
    return bytes[size - 1] === 10 && execFileSync('git', ['hash-object', '--stdin'], { cwd: repo, input: bytes,
      stdio: ['pipe', 'pipe', 'ignore'], encoding: 'utf8', timeout: 5000 }).trim() === blob;
  } finally { closeSync(fd); }
}

const createValueOptions = new Set([
  '--description', '-d', '--gitignore', '-g', '--homepage', '-h', '--license', '-l',
  '--remote', '-r', '--source', '-s', '--team', '-t', '--template', '-p',
]);
const createBooleanOptions = new Set([
  '--add-readme', '--clone', '-c', '--disable-issues', '--disable-wiki', '--include-all-branches',
  '--internal', '--private', '--public', '--help',
]);

function isLiteralNoPushCreate(command: string, words: string[], executable: string, args: string[]): boolean {
  // The shared tokenizer discards quoting. Admit only literal direct invocations
  // so its option boundaries cannot be changed by later shell expansion.
  const literalWords = /^[ \t]*(?:[\w.%+/@,:=\-]|'[^'\r\n]*'|"[^"$`\\\r\n]*")+(?:[ \t]+(?:[\w.%+/@,:=\-]|'[^'\r\n]*'|"[^"$`\\\r\n]*")+)*[ \t]*$/;
  if (words[0] !== executable || !literalWords.test(command)) return false;
  for (let i = 2; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--') return true;
    if (!arg.startsWith('-')) continue;
    const equal = arg.indexOf('=');
    const name = equal === -1 ? arg : arg.slice(0, equal);
    if (name === '--push') {
      if (!/^--push=(?:0|f|F|false|False|FALSE)$/.test(arg)) return false;
    } else if (createValueOptions.has(name)) {
      if (equal === -1 && ++i >= args.length) return false;
    } else if (!createBooleanOptions.has(name)) {
      return false;
    }
  }
  return true;
}

async function managedPushHandoverBlock(event: any, ctx: ExtensionContext): Promise<string | undefined> {
  const invocations = shellInvocations(event, ctx.sessionManager.getCwd());
  const dedicated = `${handoverWorkflow} Use a dedicated push of one branch to a named remote: git push origin HEAD:refs/heads/<branch>.`;
  for (const invocation of invocations) {
    for (const words of executableShellCommands(invocation.command, true)) {
      const token = shellCommandExecutable(words);
      if (!token) continue;
      const executable = basename(token);
      if (executable !== "git" && executable !== "gh") continue;
      const argv = [...words];
      argv[words.indexOf(token)] = executable;
      const args = shellCommandArguments(argv, executable);
      if (executable === "gh" && args[0] === "repo" && args[1] === "create"
          && !isLiteralNoPushCreate(invocation.command, words, token, args)) {
        return `Create the GitHub repository without --push. ${handoverWorkflow}`;
      }
      if (executable !== "git" || args[0] !== "push") continue;
      // Audit only an attributable, single-ref push. Do not evaluate shell
      // expressions, git overrides, implicit push refspecs, or forced updates.
      if (!/^git(?:\s+-C\s+(?:"[\w ./-]+"|'[\w ./-]+'|[\w./-]+))?\s+push(?:[ \t]+[\w./:-]+)+[ \t]*$/.test(invocation.command)
          || invocations.some(other => other !== invocation && !/^cd (?:-- )?(?:\/|\.\/)[\w./-]*$/.test(other.command))) return dedicated;
      const input = event.input ?? event.args;
      const field = /^(bash|Bash)$/.test(event.toolName) ? 'command' : event.toolName.endsWith('ctx_execute') ? 'code' : undefined;
      const original = field && input?.[field];
      const hasParentSegment = (path: string) => path.split('/').includes('..');
      if (!field || typeof original !== 'string' || hasParentSegment(input.cwd ?? '')
          || words.some(word => hasParentSegment(word))
          || invocations.some(other => other !== invocation && hasParentSegment(other.command.replace(/^cd (?:-- )?/, '')))
          || original.trim() !== invocations.map(item => item.command).join(' && ')) return dedicated;
      const displayOptions = ['-q', '--quiet', '-v', '--verbose', '--porcelain'];
      const positional = args.slice(1).filter(arg => !displayOptions.includes(arg));
      if (positional.includes('--dry-run') || positional.includes('-n')) continue;
      const [remote, refspec] = positional;
      if (positional.length !== 2 || !remote || !/^[\w][\w.-]*$/.test(remote) || !refspec) return dedicated;
      const match = /^(HEAD|(?:refs\/heads\/)?[\w][\w./-]*)(?::((?:refs\/heads\/)?[\w][\w./-]*))?$/.exec(refspec);
      if (!match || !invocation.certain || event.toolName.toLowerCase() !== 'bash') return dedicated;
      const gitEnv = { ...process.env };
      for (const key of Object.keys(gitEnv)) if (key.startsWith('GIT_')) delete gitEnv[key];
      Object.assign(gitEnv, { GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
        GIT_GRAFT_FILE: '/dev/null', GIT_TERMINAL_PROMPT: '0' });
      let repo: string;
      try {
        const gitDir = words[1] === '-C' ? words[2] : undefined;
        const directory = realpathSync(gitDir?.startsWith('/') ? gitDir : `${invocation.cwd}/${gitDir ?? '.'}`);
        repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: directory, encoding: 'utf8', env: gitEnv,
          stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).replace(/\n$/, '');
      } catch { return dedicated; }
      if (!/^\/[\w./ -]+$/.test(repo)) return dedicated;
      const git = (...argv: string[]) => execFileSync("git", argv, {
        cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000,
        maxBuffer: 2_000_000, env: gitEnv,
      });
      const ref = (name: string) => name.startsWith('refs/heads/') ? name : `refs/heads/${name}`;
      try {
        const source = match[1] === 'HEAD' ? 'HEAD' : ref(match[1]!);
        const target = ref(match[2] ?? (source === 'HEAD' ? git('symbolic-ref', 'HEAD').trim() : source));
        git('check-ref-format', target);
        const head = git('rev-parse', '--verify', `${source}^{commit}`).trim();
        if (!gitOid.test(head)) return dedicated;
        let handoverEnabled: boolean | undefined;
        try {
          const decision = JSON.parse(git('show', `${head}:transcript/config.json`));
          if (typeof decision?.enabled === 'boolean') handoverEnabled = decision.enabled;
        } catch { /* Missing or invalid decisions must be resolved before transfer. */ }
        if (handoverEnabled === undefined && !ctx.ui?.select) {
          return `${handoverWorkflow} A native session handover decision (No first) is required before committing transcript/config.json and pushing.`;
        }
        // A named remote can have a different push URL, several URLs or
        // mirror behavior. Inspect the sole effective push endpoint only.
        const config = (name: string) => {
          try { return git('config', '--type=bool', '--get', name).trim() === 'true'; }
          catch (error) { if ((error as { status?: number }).status === 1) return false; throw error; }
        };
        if (config(`remote.${remote}.mirror`) || config('push.followTags') || git('rev-parse', '--is-shallow-repository').trim() !== 'false') return dedicated;
        const endpoint = () => git('remote', 'get-url', '--push', '--all', remote).replace(/\n$/, '');
        const url = endpoint();
        // A filesystem pathname cannot bind the server's effective ref and
        // object stores through transfer. Do not admit managed local delivery.
        if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(url)) {
          return 'Managed push refused: the destination must be a github.com HTTPS endpoint; local Git delivery is not supported.';
        }
        // Local Git config is not copied with commits or cloned from the remote.
        const repository = url.toLowerCase().replace(/\.git$/, '');
        const consentKey = `codeflare-handover.${repository}.enabled`;
        const askHandover = () => ctx.ui?.select?.(
          `Enable session handover for ${url}? This automatically includes the eligible transcript on every authorized push.`,
          ['No', 'Yes'], { timeout: 300_000, signal: ctx.signal });
        if (handoverEnabled === undefined) {
          const choice = await askHandover();
          if ((choice !== 'Yes' && choice !== 'No') || ctx.signal?.aborted || endpoint() !== url) {
            return 'Managed push refused: the session handover decision was not saved.';
          }
          git('config', '--local', '--no-includes', '--replace-all', consentKey, String(choice === 'Yes'));
          return `${handoverWorkflow} Commit ${JSON.stringify({ enabled: choice === 'Yes' })} in transcript/config.json on the outgoing branch before retrying.`;
        }
        const transport = ['-c', 'http.followRedirects=false', '-c', 'credential.helper=!gh auth git-credential'];
        const transportEnv = { ...gitEnv, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
        const conflictingTag = match[2] && !match[2].startsWith('refs/heads/') ? `refs/tags/${match[2]}` : undefined;
        const readTarget = () => {
          const rows = execFileSync('git', [...transport, 'ls-remote', '--refs', '--', url, target,
            ...(conflictingTag ? [conflictingTag] : [])], { cwd: '/', env: transportEnv,
            encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
          if (!rows) return undefined;
          const [tip, remoteRef] = rows.split('\t');
          if (!tip || !gitOid.test(tip) || remoteRef !== target) throw new Error('ambiguous remote ref');
          return tip;
        };
        const hasPrePushHook = () => {
          try {
            execFileSync('node', ['-e', prePushHookCheck], { cwd: repo, env: gitEnv, timeout: 6000, stdio: 'ignore' });
            return false;
          } catch (error) {
            if ((error as { status?: number }).status === 1) return true;
            throw error;
          }
        };
        const hookRefusal = 'Managed push refused: isolated delivery would skip the repository pre-push hook.';
        if (hasPrePushHook()) return hookRefusal;
        const tip = readTarget();
        if (tip) git('merge-base', '--is-ancestor', tip, head);
        const changes = git('log', '--root', '--full-history', '-m', '--raw', '--no-renames', '--no-abbrev',
          '--format=', '-z', head, ...(tip ? [`^${tip}`] : []), '--', 'transcript').split('\0').filter(Boolean);
        const outgoing = new Map<string, string>();
        for (let index = 0; index < changes.length; index += 2) {
          const row = /^:\d{6} (\d{6}) [a-f0-9]+ ([a-f0-9]+) ([ADMT])$/.exec(changes[index]!.trim());
          const path = changes[index + 1];
          if (!row || !path?.startsWith('transcript/') || !gitOid.test(row[2]!)) return dedicated;
          if (row[3] === 'D') continue;
          if (path === 'transcript/config.json' && row[1] === '100644') {
            const decision = JSON.parse(git('cat-file', 'blob', row[2]!));
            if (typeof decision?.enabled === 'boolean' && Object.keys(decision).length === 1) continue;
            return 'Managed push refused: outgoing handover policy contains an invalid decision.';
          }
          if (row[1] !== '100644' || (outgoing.has(path) && outgoing.get(path) !== row[2])) {
            return 'Managed push refused: outgoing history contains unapproved transcript changes.';
          }
          outgoing.set(path, row[2]!);
        }
        if (outgoing.size) {
          const manager = ctx.sessionManager;
          const file = manager.getSessionFile?.();
          const session = manager.getHeader?.();
          const id = manager.getSessionId?.();
          const name = file && basename(file);
          const key = name && `transcript/${name}`;
          const blob = key && outgoing.get(key);
          const size = blob ? Number(git('cat-file', '-s', blob).trim()) : 0;
          if (!file || !name || !id || session?.id !== id || session.parentSession || !name.endsWith(`_${id}.jsonl`)
              || !key || outgoing.size !== 1 || !blob || git('rev-parse', `${head}:${key}`).trim() !== blob
              || !/^[\w.-]+\.jsonl$/.test(name) || !matchesPersistedTranscript(repo, file, blob, size)) {
            return 'Managed push refused: outgoing history does not contain only the current native transcript at its original name and within the size limit.';
          }
          let optedIn = false;
          if (handoverEnabled) {
            try {
              optedIn = git('config', '--local', '--no-includes', '--get', consentKey).trim() === 'true';
            } catch (error) { if ((error as { status?: number }).status !== 1) throw error; }
          }
          const choice = optedIn ? 'Yes' : handoverEnabled ? await askHandover()
            : await ctx.ui?.select?.(`Publish transcript ${name} (${blob.slice(0, 12)}) to ${url} ${target}?`,
              ['No', 'Yes'], { timeout: 300_000, signal: ctx.signal });
          if (choice !== 'Yes' || ctx.signal?.aborted || manager.getSessionFile?.() !== file || manager.getSessionId?.() !== id
              || !matchesPersistedTranscript(repo, file, blob, size)
              || endpoint() !== url
              || git('rev-parse', '--verify', `${source}^{commit}`).trim() !== head || readTarget() !== tip) {
            return 'Managed push refused: transcript publication was not authorized or the audited source or destination changed.';
          }
          if (handoverEnabled && !optedIn) git('config', '--local', '--no-includes', '--replace-all', consentKey, 'true');
        }
        // Rewrite the operation itself. The explicit lease protects the same
        // baseline used by the ancestry and history checks, including absence.
        const objects = realpathSync(resolve(repo, git('rev-parse', '--git-path', 'objects').replace(/\n$/, '')));
        if (!/^\/[\w./ -]+$/.test(objects)) return dedicated;
        const format = git('rev-parse', '--show-object-format').trim();
        if (!['sha1', 'sha256'].includes(format)) return dedicated;
        // Run with an empty Git config and the audited object database, not the
        // mutable checkout transport settings. Review still sees the pinned push.
        const isolatedConfig = 'GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null';
        const gitCommand = [isolatedConfig, `GIT_OBJECT_DIRECTORY='${objects}'`, 'git', '-C', `'${repo}'`, '--git-dir', '"$pushGitDir"',
          '-c', 'http.followRedirects=false', '-c', "'credential.helper=!gh auth git-credential'"].join(' ');
        const destination = `'${url}'`;
        if (hasPrePushHook()) return hookRefusal;
        input[field] = [
          'set -eo pipefail', 'unset "${!GIT_@}"',
          'export GIT_TERMINAL_PROMPT=0 GIT_GRAFT_FILE=/dev/null GIT_NO_REPLACE_OBJECTS=1 GIT_NO_LAZY_FETCH=1',
          'pushGitDir=$(mktemp -d /tmp/codeflare-push.XXXXXXXX)',
          `trap 'rm -rf -- "$pushGitDir"' EXIT`,
          `${isolatedConfig} git init --quiet --bare --template= --object-format=${format} "$pushGitDir"`,
          `pushBaseline=$(${gitCommand} ls-remote --refs -- ${destination} '${target}'${conflictingTag ? ` '${conflictingTag}'` : ''})`,
          `test "$pushBaseline" = ${tip ? `$'${tip}\\t${target}'` : "''"} || { echo 'Managed push refused: destination ref changed.' >&2; exit 1; }`,
          ...(tip === head ? ["printf '%s\\n' 'Destination already at audited commit; no push needed.'"] : [
            `if ! (cd -- '${repo}' && node -e '${prePushHookCheck}'); then echo 'Managed push refused: pre-push hook is applicable or could not be checked.' >&2; exit 1; fi`,
            `${gitCommand} push --porcelain --no-follow-tags --recurse-submodules=no --force-with-lease=${target}:${tip ?? ''}`
              + ` ${args.filter(arg => displayOptions.includes(arg) && arg !== '--porcelain').join(' ')} -- ${destination} '${head}:${target}' | tee "$pushGitDir/result"`,
            `if grep -q $'^=\\t' "$pushGitDir/result"; then echo 'Managed push refused: destination ref changed.' >&2; exit 1; fi`,
          ]),
        ].join('\n');
        return undefined;
      } catch {
        return `Managed push refused: could not audit the actual destination and outgoing history. ${dedicated}`;
      }
    }
  }
  return undefined;
}

function sddRepoState(repo: string): SddRepoState {
  return {
    dirty: isDirtyWorkingTree(repo),
    hasSdd: existsSync(join(repo, "sdd")),
    hasOpenInitTriage: hasOpenInitTriage(repo),
  };
}

function isDirtyWorkingTree(repo: string): boolean {
  try {
    return shell("git status --porcelain", repo).length > 0;
  } catch {
    return false;
  }
}

function hasOpenInitTriage(repo: string): boolean {
  const candidates = [join(repo, "sdd", "spec", ".init-triage.md"), join(repo, "sdd", ".init-triage.md")];
  for (const path of candidates) {
    try {
      if (existsSync(path) && /\*\*Status:\*\*\s*open\b/i.test(readFileSync(path, "utf8"))) return true;
    } catch {
      // Ignore unreadable transition files; the skill will surface a clearer finding.
    }
  }
  return false;
}

function skillPrompt(name: string, fallback: string): string {
  const candidates = [
    join(process.cwd(), ".pi", "agent", "skills", name, "SKILL.md"),
    join("/home/user/.pi/agent/skills", name, "SKILL.md"),
  ];
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  return fallback;
}

async function sendWorkflowMessage(pi: ExtensionAPI, ctx: ExtensionCommandContext, title: string, body: string): Promise<void> {
  await ctx.waitForIdle();
  const message = `${title}\n\n${body}`;
  const contextSender = (ctx as ExtensionCommandContext & { sendUserMessage?: (content: string) => void | Promise<void> }).sendUserMessage;
  if (typeof contextSender === "function") {
    await contextSender.call(ctx, message);
    return;
  }
  pi.sendUserMessage(message);
}

export type GlobalGraphPlan = {
  remove: string[];
  add?: { graph: string; tag: string };
};

/**
 * The same invariant graphify-active-repo.sh enforces on the Claude runtime
 * (REQ-VAULT-004 AC6, REQ-VAULT-014 AC5): the global manifest holds
 * `user_vault` plus the active checkout's tag when that checkout has a graph,
 * and nothing else. Pi previously only ever added, so every repo a session
 * touched accumulated in the global graph and queries answered from repos the
 * user had already left.
 *
 * Removals are enumerated from the manifest rather than derived from the
 * previous active repo, so a tag left behind by a crashed run is swept too.
 * An unreadable or malformed manifest yields no removals, which is the
 * conservative direction: adding is idempotent, removing is not.
 *
 * `currentGraphHash` carries the same source-hash dedup the shell hook applies
 * (graphify-active-repo.sh): when the manifest already records this graph there
 * is nothing to publish, so a repo transition stops paying a synchronous
 * `global add` under the lock for a no-op. The recorded path has to match as
 * well as the hash. Tags are keyed by basename, so two checkouts sharing one
 * basename and an identical graph compare equal on hash alone, and skipping the
 * add would leave the tag resolving to the checkout the user just left, which is
 * the drift this reconcile exists to remove. A non-hex or resized stored hash
 * refuses the optimisation rather than trusting it.
 */
export function planGlobalGraphReconcile(
  manifestRaw: string | undefined,
  repo: string,
  repoHasGraph: boolean,
  currentGraphHash?: string,
): GlobalGraphPlan {
  const keepTag = repoHasGraph ? basename(repo) : "";
  const graph = join(repo, "graphify-out", "graph.json");
  let tags: string[] = [];
  let storedHash: string | undefined;
  let storedPath: string | undefined;
  try {
    const parsed = manifestRaw
      ? (JSON.parse(manifestRaw) as {
          repos?: Record<string, { source_hash?: unknown; source_path?: unknown }>;
        })
      : undefined;
    const repos = parsed?.repos;
    if (repos && typeof repos === "object") {
      tags = Object.keys(repos);
      const entry = keepTag ? repos[keepTag] : undefined;
      if (typeof entry?.source_hash === "string" && /^[0-9a-f]{16}$/.test(entry.source_hash)) {
        storedHash = entry.source_hash;
      }
      if (typeof entry?.source_path === "string") storedPath = entry.source_path;
    }
  } catch {
    tags = [];
  }
  const remove = tags.filter((tag) => tag !== "user_vault" && tag !== keepTag);
  const alreadyPublished =
    !!currentGraphHash && currentGraphHash === storedHash && storedPath === graph;
  return keepTag && !alreadyPublished ? { remove, add: { graph, tag: keepTag } } : { remove };
}

/**
 * Returns false only for a genuine reconcile failure, which is what the
 * session_start handler surfaces. A missing CLI returns true (see the catch).
 */
export function reconcileGlobalGraph(repo: string): boolean {
  const graph = join(repo, "graphify-out", "graph.json");
  try {
    // The complete manifest/hash decision runs inside the existing writer lock,
    // not just a stale precomputed set of writes. Positional paths stay inert.
    execFileSync(
      "flock",
      [
        "-w", "5", GLOBAL_GRAPH_LOCK, "bash", "-c",
        `set -e
graph_json="$1"
repo_tag="$2"
manifest="$3"
command -v graphify >/dev/null 2>&1 || exit 127
keep_tag=""
need_add=0
current_hash=""
if [ -f "$graph_json" ]; then
    keep_tag="$repo_tag"
    need_add=1
    current_hash=$(sha256sum "$graph_json" | awk '{print substr($1,1,16)}')
    if [ -f "$manifest" ]; then
        stored_hash=$(jq -r --arg tag "$repo_tag" '.repos[$tag].source_hash // empty' "$manifest")
        stored_path=$(jq -r --arg tag "$repo_tag" '.repos[$tag].source_path // empty' "$manifest")
        if [ "$stored_hash" = "$current_hash" ] && [ "$stored_path" = "$graph_json" ]; then
            need_add=0
        fi
    fi
fi
# Decide from the manifest ONLY AFTER acquiring the shared writer lock.
STALE_TAGS=()
if [ -f "$manifest" ]; then
    stale=$(jq -r --arg keep "$keep_tag" '.repos // {} | keys[] | select(. != "user_vault" and . != $keep)' "$manifest")
    while IFS= read -r tag; do
        [ -z "$tag" ] || STALE_TAGS+=("$tag")
    done <<< "$stale"
fi
for tag in "\${STALE_TAGS[@]}"; do
    graphify global remove "$tag" >/dev/null 2>&1 || exit 1
done
if [ "$need_add" = "1" ]; then
    graphify global add "$graph_json" --as "$repo_tag" >/dev/null 2>&1 || exit 1
    # Upstream global_add returns on equal hash before updating source_path.
    # Compatibility repair: identical bytes need only atomic provenance rebinding,
    # never removal/re-addition or a graph rebuild. Preserve every other field.
    if [ -f "$manifest" ] && jq -e --arg tag "$repo_tag" --arg hash "$current_hash" --arg path "$graph_json" \\
        '.repos[$tag].source_hash == $hash and .repos[$tag].source_path != $path' "$manifest" >/dev/null; then
        temporary=$(mktemp "\${manifest}.tmp.XXXXXX")
        trap 'rm -f -- "$temporary"' EXIT
        jq --arg tag "$repo_tag" --arg path "$graph_json" '.repos[$tag].source_path = $path' "$manifest" > "$temporary"
        chmod --reference="$manifest" "$temporary"
        mv -f -- "$temporary" "$manifest"
    fi
fi`,
        "_", graph, basename(repo), GLOBAL_MANIFEST,
      ],
      { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return true;
  } catch (error) {
    // A missing flock or graphify binary is a supported configuration, named
    // as such by entrypoint.sh ("graphify plugin disabled"). Warning about it
    // on every session start would nag about something the user cannot act on,
    // so it stays the silent no-op it has always been. The two absences arrive
    // differently: flock is what execFileSync spawns, so its absence is ENOENT,
    // while graphify runs inside the locked script and reports itself through
    // the sentinel exit above.
    const failure = error as NodeJS.ErrnoException & { status?: number };
    if (failure?.code === "ENOENT" || failure?.status === 127) return true;
    // A genuine non-zero exit is different: a failed removal aborts the shared
    // script before the add, so the active repo can end up absent from the
    // global graph. Unlike the Claude hook there is no sentinel to withhold and
    // no next tool call that retries, so the caller surfaces this rather than
    // letting queries return nothing for a reason the user cannot see.
    return false;
  }
}

function newestVaultMtime(): number | undefined {
  if (!existsSync(VAULT_ROOT)) return undefined;
  let newest = 0;
  const stack = [VAULT_ROOT];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (path.includes("/graphify-out/") || path.includes("/.silverbullet/")) continue;
      if (entry.isDirectory()) stack.push(path);
      else if (entry.isFile() && /\.(md|txt|json|yaml|yml)$/i.test(entry.name)) newest = Math.max(newest, statSync(path).mtimeMs);
    }
  }
  return newest || undefined;
}

export default function registerCodeflarePi(pi: ExtensionAPI) {
  const toolStartArgs = new Map<string, any>();
  const gatedToolIds = new Set<string>();
  const completedClones = new Set<string>();


  function toolEventId(event: any): string | undefined {
    const id = event?.toolCallId ?? event?.toolUseId ?? event?.id;
    return typeof id === "string" ? id : undefined;
  }

  function withStartArgs(event: any): any {
    const id = toolEventId(event);
    const cached = id ? toolStartArgs.get(id) : undefined;
    if (id) toolStartArgs.delete(id);
    if (commandText(event) || !cached) return event;
    const current = event?.args ?? event?.input ?? event?.params ?? {};
    return { ...event, args: { ...cached, ...current } };
  }

  pi.registerCommand("sdd", {
    description: "Run Codeflare specification-driven development workflow",
    getArgumentCompletions: (prefix) => {
      const commands = ["init", "edit", "add", "clean", "mode"];
      return commands.filter((command) => command.startsWith(prefix)).map((value) => ({ value, label: value }));
    },
    handler: async (args, ctx) => {
      const repo = activeRepo(ctx) ?? ctx.sessionManager.getCwd();
      const decision = sddCommandDecision(args, sddRepoState(repo));
      if (decision.kind === "help") {
        ctx.ui.notify(decision.message || SDD_HELP_TEXT, "info");
        return;
      }
      if (decision.kind === "error") {
        ctx.ui.notify(decision.message, "warning");
        return;
      }
      const scopeText = sddWorkflowScopeText(decision);
      const executionText = sddWorkflowExecutionText(decision);
      activateRegisteredTools(pi, ["subagent"]);
      await sendWorkflowMessage(
        pi,
        ctx,
        decision.normalizedCommand,
        `${skillPrompt(decision.skill, "Use the Codeflare SDD workflow.")}\n\nUser command: ${decision.normalizedCommand}${scopeText ? `\n${scopeText}` : ""}\n${executionText}`,
      );
    },
  });

  pi.registerCommand("codeflare-graphify", {
    description: "Run Codeflare graphify workflow without shadowing the Pi graphify package command",
    handler: async (args, ctx) => {
      const repo = activeRepo(ctx) ?? ctx.sessionManager.getCwd();
      activateRegisteredTools(pi, ["subagent"]);
      if (args.trim() === "refresh") {
        await sendWorkflowMessage(pi, ctx, "/graphify refresh", `Refresh the graphify graph for ${repo}. Use upstream Graphify via /home/user/.pi/agent/scripts/safe-graphify-update.sh for AST refresh, and only run semantic refresh through Pi Agent subagents from this session if the user chooses Full mode in the graphify skill. Merge ${repo}/graphify-out/graph.json into the global graph if present.`);
        return;
      }
      await sendWorkflowMessage(pi, ctx, `/graphify ${args}`.trim(), `${skillPrompt("graphify", "Use graphify to build/query the project graph.")}\n\nTarget repo: ${repo}\nUser command: /graphify ${args}`);
    },
  });

  pi.registerCommand("vault", {
    description: "Run Codeflare vault operations",
    handler: async (args, ctx) => {
      const action = args.trim() || "status";
      await sendWorkflowMessage(pi, ctx, `/vault ${action}`, `${skillPrompt("vault-operations", "Use Codeflare vault operations.")}\n\nIf action is index, update the cumulative Vault graph at ~/Vault/graphify-out/vault-graph.json and merge it into the global graph.`);
    },
  });

  pi.registerCommand("note", {
    description: "Capture a note into the persistent Vault",
    handler: async (args, ctx) => {
      await sendWorkflowMessage(pi, ctx, `/note ${args}`.trim(), `${skillPrompt("vault-note-capture", "Capture the user's note into ~/Vault/Notes.")}\n\nNote text: ${args}`);
    },
  });

  pi.on("session_start", (_event, ctx) => {
    const repo = activeRepo(ctx);
    if (repo && process.env.CODEFLARE_GRAPH_PUBLICATION_ON_READY !== "1" && !reconcileGlobalGraph(repo)) {
      ctx.ui.notify(
        `Graphify global graph not reconciled for ${basename(repo)}; queries may miss this repo. Re-run /graphify or check the graphify CLI.`,
        "warning",
      );
    }
    if (repo && existsSync(join(repo, "graphify-out", "graph.json"))) {
      ctx.ui.notify("Graphify · repository graph available", "info");
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    const repo = activeRepo(ctx);
    const parts = [String(event?.systemPrompt ?? "")];
    if (repo) {
      const summary = graphSummary(repo);
      if (summary) parts.push(`<codeflare_graphify>\n${summary}\n</codeflare_graphify>`);
    }
    const vaultMtime = newestVaultMtime();
    if (vaultMtime) {
      parts.push(`<codeflare_vault>\nVault exists at ${VAULT_ROOT}. Use vault-note-capture for note requests. If vault files changed and graph context matters, run /vault index.\n</codeflare_vault>`);
    }
    return { systemPrompt: parts.filter(Boolean).join("\n\n") };
  });

  const onToolStart = (event: any, ctx: any) => {
    const toolName = String(event?.toolName ?? "").toLowerCase();
    const command = commandText(event);

    if (isGraphifyTool(toolName)) {
      return;
    }

    // A shell command ran if the tool carried one (bash input.command, or the ctx_* tools'
    // code/commands when context-mode is on). Detect by command content, not tool name, so
    // this works whether or not context-mode is active. Also resolve command-local `cd ... &&`
    // and `git -C ...` forms into the active-repo sentinel before graph-first gating fires.
    if (command) {
      const attributionReason = attributionBlockReason(command);
      if (attributionReason) return { block: true, reason: attributionReason };
      const buildReason = localBuildBlockReason(command, { existsSync, unlinkSync, realpathSync,
        repositoryRoot: (cwd) => {
          try {
            return execFileSync("git", ["rev-parse", "--show-toplevel"], {
              cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000,
            }).trim();
          } catch { return undefined; }
        },
      }, ctx.sessionManager.getCwd());
      if (buildReason) return { block: true, reason: buildReason };
      if (isGraphifyQuery(command)) return;
      const id = toolEventId(event);
      const cloneCmd = shellCommandText(event);
      if (id && isGitClone(cloneCmd)) {
        const target = cloneTargetPath(cloneCmd, ctx.sessionManager.getCwd());
        if (target && cloneTargetHadGit(id, target) === undefined) {
          rememberCloneTargetHadGit(id, target, existsSync(join(target, ".git")));
        }
      }
      try {
        updateActiveRepoFromPath(effectivePathForCommand(command, ctx.sessionManager.getCwd()));
      } catch { /* active-repo tracking must never block the tool */ }
    }
  };

  // onToolStart is the pre-execution gate. Pi can surface one tool invocation as both
  // `tool_call` and `tool_execution_start`; running the build-block and attribution-block
  // checks on both passes would evaluate them twice for a single invocation. Gate exactly
  // once per invocation, keyed by tool id, while still gating tools that surface only one of
  // the two events. Monotonic: this only suppresses a redundant second pass, it never skips
  // gating an invocation.
  pi.on("tool_call", async (event: any, ctx: ExtensionContext) => {
    // This extension is installed only in Advanced Pi. `user_bash`/raw Git
    // is not intercepted; the skill still owns consent and the outgoing audit.
    const handoverReason = await managedPushHandoverBlock(event, ctx);
    if (handoverReason) return { block: true, reason: handoverReason };
    const id = toolEventId(event);
    if (id) gatedToolIds.add(id);
    return onToolStart(event, ctx);
  });
  pi.on("tool_execution_start", (event: any, ctx: any) => {
    const id = toolEventId(event);
    if (id) toolStartArgs.set(id, event?.args ?? event?.input ?? event?.params ?? {});
    if (id && gatedToolIds.has(id)) return;
    if (id) gatedToolIds.add(id);
    return onToolStart(event, ctx);
  });

  const onToolEnd = (event: any, ctx: any) => {
    const command = commandText(event);
    const cloneCmd = shellCommandText(event);
    const cwd = ctx.sessionManager.getCwd();
    const id = toolEventId(event);
    const cloneTarget = cloneTargetPath(cloneCmd, cwd, resultText(event));
    const hadGit = id && cloneTarget ? cloneTargetHadGit(id, cloneTarget) : undefined;
    const targetWasAlreadyCloned = hadGit === true;
    // The interactive runtime is never a review lane, so clone prompts use lane depth 0.
    // The depth parameter remains part of the pure decision helper contract.
    const shouldHandleClone = shouldHandleClonePrompt(cloneCmd, targetWasAlreadyCloned, 0);
    const decision = shouldHandleClone
      ? graphifyClonePromptDecision({
        command: cloneCmd,
        cwd,
        sessionId: String(ctx.sessionManager?.getSessionId?.() ?? process.ppid),
        failed: isFailedToolExecution(event),
        output: resultText(event),
        findGitRoot,
        hasGraph,
        exists: existsSync,
        freshness: (repo: string) => graphFreshness(repo).status,
      })
      : undefined;
    const repo = updateActiveRepoFromPath(decision?.repo ?? (command ? effectivePathForCommand(command, cwd) : cwd));

    // No hasGraph guard: a checkout without a graph is exactly the case that
    // must remove the previous repo's tag rather than leave it published.
    // Failure is not surfaced here, unlike session_start: a repo transition
    // can happen many times per session and the next one reconciles anyway,
    // so warning on each would be noise. `void` marks the discard as deliberate.
    if (repo) void reconcileGlobalGraph(repo);

    if (decision && isNewCloneCheckout(cloneTarget, decision.repo, hadGit) && !completedClones.has(decision.repo)
      && currentHead(decision.repo)) {
      completedClones.add(decision.repo);
      pi.events?.emit("codeflare:repository-cloned", decision.repo);
    }

    if (decision && !existsSync(decision.marker)) {
      writeFileSync(decision.marker, "1", "utf8");
      if (decision.action.freshness === "fresh") {
        ctx.ui.notify("Graphify · existing graph is up to date", "info");
      } else {
        const notice = decision.action.hasGraph ? existingGraphCloneNotice(decision.repo) : undefined;
        const directive = renderGraphifyCloneDirective(decision.action);
        pi.sendMessage({
          customType: "graphify-clone-triage",
          content: notice ? `${notice}\n\n${directive}` : directive,
          display: false,
        }, { deliverAs: "followUp", triggerTurn: true });
        const stale = decision.action.freshness === "stale";
        ctx.ui.notify(stale ? "Graphify: STALE graph. Refresh?" : "Graphify · graph choice requested", stale ? "warning" : "info");
      }
    }

  };

  pi.on("tool_result", (event: any, ctx: any) => {
    const completed = withStartArgs(event);
    const fallback = fallbackGraphifyToolResult(completed, ctx);
    onToolEnd(completed, ctx);
    return fallback;
  });
  pi.on("tool_execution_end", (event: any, ctx: any) => onToolEnd(withStartArgs(event), ctx));

  pi.on("agent_end", (_event, _ctx) => {
    gatedToolIds.clear();
    completedClones.clear();
    clearCloneTargetState();
  });
}
