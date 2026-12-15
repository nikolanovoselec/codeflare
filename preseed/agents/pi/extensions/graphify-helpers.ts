import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { executableShellCommands, shellCommandArguments, shellCommandExecutable } from "./guard-helpers";

/** Match the Vault exclusion before accepting a Git repository, including aliases. */
export function isVaultRepository(path: string): boolean {
  if (basename(path) === "Vault") return true;
  let canonical: string;
  try { canonical = realpathSync(path); } catch { return false; }
  if (basename(canonical) === "Vault") return true;
  try { return canonical === realpathSync("/home/user/Vault"); } catch { return false; }
}

type CloneTargetState = typeof globalThis & { __codeflareCloneTargetHadGit?: Map<string, boolean> };
const cloneTargetState = globalThis as CloneTargetState;

function cloneTargetMap(): Map<string, boolean> {
  return cloneTargetState.__codeflareCloneTargetHadGit ??= new Map<string, boolean>();
}

function cloneTargetKey(toolUseId: string, target: string): string {
  return `${toolUseId}\0${target}`;
}

export function rememberCloneTargetHadGit(toolUseId: string, target: string, hadGit: boolean): void {
  cloneTargetMap().set(cloneTargetKey(toolUseId, target), hadGit);
}

export function cloneTargetHadGit(toolUseId: string, target: string): boolean | undefined {
  return cloneTargetMap().get(cloneTargetKey(toolUseId, target));
}

export function clearCloneTargetState(): void {
  cloneTargetMap().clear();
}

export function isFailedToolExecution(event: any): boolean {
  return event?.isError === true || event?.error === true || String(event?.status ?? "").toLowerCase() === "error";
}

// Retained for managed import compatibility; executable argv parsing owns clones.
export const ENV_PREFIX = String.raw`(?:env[ \t]+)?(?:[A-Za-z_]\w*=(?:'[^']*'|"[^"]*"|\S*)[ \t]+)*`;

export function effectiveCwdForCommand(command: string, cwd: string): string {
  for (const words of executableShellCommands(command)) {
    const executable = shellCommandExecutable(words);
    if ((executable === "git" && shellCommandArguments(words, "git")[0] === "clone")
      || (executable === "gh" && shellCommandArguments(words, "gh").slice(0, 2).join(" ") === "repo clone")) break;
    if (executable !== "cd" || words.length !== 2) continue;
    const dir = words[1]!;
    cwd = dir.startsWith("/") ? dir : `${cwd.replace(/\/$/, "")}/${dir}`;
  }
  return cwd;
}


function resolveMaybeRelative(path: string, cwd: string): string | undefined {
  const trimmed = path.trim();
  if (!trimmed || /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[^}]+\})/.test(trimmed)) return undefined;
  return trimmed.startsWith("/") ? trimmed : `${cwd.replace(/\/$/, "")}/${trimmed}`;
}

function cloneTargetPathFromOutput(output: string | undefined, cwd: string): string | undefined {
  if (!output) return undefined;
  const match = output.match(/Cloning into ['"]([^'"]+)['"]\.\.\./);
  return match?.[1] ? resolveMaybeRelative(match[1], cwd) : undefined;
}

// Required arguments from git clone -h. Optional submodule pathspecs use =.
const OPTIONS_WITH_VALUE = new Set([
  "-b", "--branch", "--depth", "--shallow-since", "--shallow-exclude", "--filter", "--origin", "-o",
  "--template", "--reference", "--reference-if-able", "--separate-git-dir", "--jobs", "-j", "--config", "-c",
  "-u", "--upload-pack", "--server-option", "--bundle-uri",
]);

export function cloneTargetPath(command: string, cwd: string, output?: string): string | undefined {
  const outputTarget = cloneTargetPathFromOutput(output, cwd);
  if (outputTarget) return outputTarget;
  const effectiveCwd = effectiveCwdForCommand(command, cwd);
  const commands = executableShellCommands(command);
  const clone = commands.find((words) => {
    const executable = shellCommandExecutable(words);
    return executable === "git" ? shellCommandArguments(words, "git")[0] === "clone"
      : executable === "gh" && shellCommandArguments(words, "gh").slice(0, 2).join(" ") === "repo clone";
  });
  if (!clone) return undefined;
  const executable = shellCommandExecutable(clone) as "git" | "gh";
  const tokens = shellCommandArguments(clone, executable).slice(executable === "git" ? 1 : 2);
  const positional: string[] = [];
  let passthrough = false;
  let forwarded = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!passthrough && token === "--") {
      if (executable === "gh" && !forwarded) forwarded = true;
      else passthrough = true;
      continue;
    }
    if (!passthrough && token.startsWith("--") && token.includes("=")) continue;
    if (!passthrough && OPTIONS_WITH_VALUE.has(token)) {
      index += 1;
      continue;
    }
    if (!passthrough && token.startsWith("-")) continue;
    positional.push(token);
  }
  if (positional.length === 0) return undefined;
  const explicitDest = positional[1];
  const source = positional[0];
  const dest = explicitDest ?? source.split("/").pop()?.replace(/\.git$/, "");
  if (!dest) return undefined;
  return resolveMaybeRelative(dest, effectiveCwd);
}

/** Never offer a parent checkout for handover after a failed nested clone. */
export function isNewCloneCheckout(target: string | undefined, root: string, hadGit: boolean | undefined): boolean {
  // Require a pre-tool observation of this exact destination; output alone cannot prove it was new.
  return target !== undefined && hadGit === false && target === root;
}

// Never run graph parsing on the interactive Pi thread.
export function runGraphCommand(command: string, args: string[], cwd: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("nice", ["-n", "19", command, ...args], {
      cwd, encoding: "utf8", signal, timeout: 60_000, maxBuffer: 1024 * 1024,
      env: { ...process.env, GRAPHIFY_NO_AUTO_REFRESH: "1", GRAPHIFY_QUERY_LOG_DISABLE: "1", GRAPHIFY_NO_TIPS: "1" },
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout.trim());
    });
  });
}

export type ResolvedGraph = { graphPath: string; cwd: string; scope: string; vaultGraph?: string };

// A known checkout excludes another checkout, never the canonical Vault.
export function pickGraphSource(candidates: {
  cwdGraph?: ResolvedGraph;
  sentinelGraph?: ResolvedGraph;
  vaultGraph?: ResolvedGraph;
  vaultOnly?: boolean;
}): ResolvedGraph | undefined {
  const repo = candidates.cwdGraph ?? candidates.sentinelGraph;
  if (candidates.vaultOnly || !repo) return candidates.vaultGraph;
  return candidates.vaultGraph ? { ...repo, vaultGraph: candidates.vaultGraph.graphPath } : repo;
}

export default function () {
  // Pure helper module for codeflare-pi.ts; no extension registration needed.
}
