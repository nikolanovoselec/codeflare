/**
 * Codeflare Pi native runtime adapter.
 *
 * Provides Pi-native equivalents for Codeflare's Claude Code commands and
 * hooks while keeping the canonical workflow prose in shared preseed skills.
 */

import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { clearCloneTargetState, cloneTargetHadGit, cloneTargetPath, isNewCloneCheckout, effectiveCwdForCommand, isFailedToolExecution, isVaultRepository, rememberCloneTargetHadGit } from "./graphify-helpers";
import { activateRegisteredTools, type ToolActivationPi } from "./capability-helpers";
import { sddCommandDecision, sddWorkflowExecutionText, sddWorkflowScopeText, type SddRepoState, SDD_HELP_TEXT } from "./sdd-helpers";
import { rememberActiveRepo, shellInvocations } from "./active-repo-memory";
import { MANAGED_PUSH } from "./review-helpers";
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

function readHandoverDecision(mode: string, readBlob: () => string): boolean | undefined {
  if (mode !== '100644') return undefined;
  try {
    const decision = JSON.parse(readBlob());
    if (typeof decision?.enabled === 'boolean' && Object.keys(decision).length === 1) return decision.enabled;
  } catch { /* Invalid or unreadable decisions cannot authorize handover. */ }
  return undefined;
}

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
  const dedicated = `${handoverWorkflow} Use a dedicated push of one branch to a named remote: git push origin HEAD:refs/heads/<branch>. No pipes, redirects, variables, or additional commands.`;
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
      // Admit only literal single-ref pushes.
      const exactLease = /^--force-with-lease=(refs\/heads\/[\w./-]+):([a-f0-9]{40}|[a-f0-9]{64})$/;
      if (!/^git(?:\s+-C\s+(?:"[\w ./-]+"|'[\w ./-]+'|[\w./-]+))?\s+push(?:[ \t]+(?:[\w./:-]+|--force-with-lease=refs\/heads\/[\w./-]+:[a-f0-9]+))+[ \t]*$/.test(invocation.command)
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
      const leases = args.slice(1).map(arg => exactLease.exec(arg)).filter(lease => lease !== null);
      if (leases.length > 1) return dedicated;
      const [lease] = leases;
      const forceOptions = ['--force', '-f'];
      const force = args.slice(1).some(arg => forceOptions.includes(arg));
      const positional = args.slice(1).filter(arg => !displayOptions.includes(arg) && !forceOptions.includes(arg) && !exactLease.test(arg));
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
        if (!gitOid.test(head) || (lease && (lease[1] !== target || lease[2]!.length !== head.length))) return dedicated;
        const [decisionMode = ''] = git('ls-tree', head, '--', 'transcript/config.json').split(' ', 1);
        const handoverEnabled = readHandoverDecision(decisionMode, () => git('show', `${head}:transcript/config.json`));
        if (handoverEnabled === undefined) {
          return `${handoverWorkflow} Use ask_user_question with No first and commit the repository's decision in transcript/config.json on the outgoing branch. Push consent does not include transcript consent.`;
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
        if (lease && lease[2] !== tip) return 'Managed push refused: the explicit lease does not match the destination ref.';
        if (tip && !force && !lease) git('merge-base', '--is-ancestor', tip, head);
        const history = git('log', '--root', '--full-history', '-m', '--raw', '--no-renames', '--no-abbrev',
          '--format=', '-z', head, ...(tip ? [`^${tip}`] : []), '--', 'transcript');
        // A rewind can expose a transcript at the new tip without adding commits.
        const tipChanges = (force || lease) && tip
          ? git('diff-tree', '-r', '--no-commit-id', '--raw', '--no-renames', '--no-abbrev', '-z', tip, head, '--', 'transcript')
          : '';
        const changes = (history + tipChanges).split('\0').filter(Boolean);
        const outgoing = new Map<string, string>();
        for (let index = 0; index < changes.length; index += 2) {
          const row = /^:\d{6} (\d{6}) [a-f0-9]+ ([a-f0-9]+) ([ADMT])$/.exec(changes[index]!.trim());
          const path = changes[index + 1];
          if (!row || !path?.startsWith('transcript/') || !gitOid.test(row[2]!)) return dedicated;
          if (row[3] === 'D') continue;
          if (path === 'transcript/config.json') {
            if (readHandoverDecision(row[1]!, () => git('cat-file', 'blob', row[2]!)) !== undefined) continue;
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
          const authorized = handoverEnabled || await ctx.ui.select?.(`Publish transcript ${name} (${blob.slice(0, 12)}) to ${url} ${target}?`,
            ['No', 'Yes'], { timeout: 300_000, signal: ctx.signal }) === 'Yes';
          if (!authorized || ctx.signal?.aborted || manager.getSessionFile?.() !== file || manager.getSessionId?.() !== id
              || !matchesPersistedTranscript(repo, file, blob, size)
              || endpoint() !== url
              || git('rev-parse', '--verify', `${source}^{commit}`).trim() !== head || readTarget() !== tip) {
            return 'Managed push refused: transcript publication was not authorized or the audited source or destination changed.';
          }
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
        if (tip !== head) Object.defineProperty(input, MANAGED_PUSH, {
          value: { id: event.toolCallId, command: input[field] },
        });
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
        await sendWorkflowMessage(pi, ctx, "/graphify refresh", `Refresh the graphify graph for ${repo}. Use upstream Graphify via /home/user/.pi/agent/scripts/safe-graphify-update.sh for AST refresh, and only run semantic refresh through Pi Agent subagents from this session if the user chooses Full mode in the graphify skill. Commit durable outputs only to that repository. Do not publish a global graph.`);
        return;
      }
      await sendWorkflowMessage(pi, ctx, `/graphify ${args}`.trim(), `${skillPrompt("graphify", "Use graphify to build/query the project graph.")}\n\nTarget repo: ${repo}\nUser command: /graphify ${args}`);
    },
  });

  pi.registerCommand("vault", {
    description: "Run Codeflare vault operations",
    handler: async (args, ctx) => {
      const action = args.trim() || "status";
      await sendWorkflowMessage(pi, ctx, `/vault ${action}`, `${skillPrompt("vault-operations", "Use Codeflare vault operations.")}\n\nOnly the semantic Vault extraction worker may update the Vault graph. Never build or publish it from this command.`);
    },
  });

  pi.registerCommand("note", {
    description: "Capture a note into the persistent Vault",
    handler: async (args, ctx) => {
      await sendWorkflowMessage(pi, ctx, `/note ${args}`.trim(), `${skillPrompt("vault-note-capture", "Capture the user's note into ~/Vault/Notes.")}\n\nNote text: ${args}`);
    },
  });

  pi.on("session_start", (_event, ctx) => {
    updateActiveRepoFromPath(ctx.sessionManager.getCwd());
  });

  pi.on("before_agent_start", (event, ctx) => {
    updateActiveRepoFromPath(ctx.sessionManager.getCwd());
    const parts = [String(event?.systemPrompt ?? "")];
    if (existsSync(VAULT_ROOT)) {
      parts.push(`<codeflare_vault>\nVault exists at ${VAULT_ROOT}. Use vault-note-capture for note requests.\n</codeflare_vault>`);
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
    // and `git -C ...` forms into the active-repo sentinel without loading a graph.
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
    const checkout = cloneTarget && !isFailedToolExecution(event) && shouldHandleClonePrompt(cloneCmd, hadGit === true, 0)
      ? findGitRoot(cloneTarget) : undefined;
    updateActiveRepoFromPath(checkout ?? (command ? effectivePathForCommand(command, cwd) : cwd));
    if (checkout && isNewCloneCheckout(cloneTarget, checkout, hadGit) && !completedClones.has(checkout)
      && currentHead(checkout)) {
      completedClones.add(checkout);
      pi.events?.emit("codeflare:repository-cloned", checkout);
    }
  };

  pi.on("tool_result", (event: any, ctx: any) => {
    const completed = withStartArgs(event);
    onToolEnd(completed, ctx);
  });
  pi.on("tool_execution_end", (event: any, ctx: any) => onToolEnd(withStartArgs(event), ctx));

  pi.on("agent_end", (_event, _ctx) => {
    gatedToolIds.clear();
    completedClones.clear();
    clearCloneTargetState();
  });
}
