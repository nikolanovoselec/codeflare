import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { executableShellCommands, shellCommandArguments, shellCommandExecutable } from "./guard-helpers.js";

export const ALL_REVIEW_LANES = ["code-reviewer", "spec-reviewer", "doc-updater"] as const;
export const REVIEW_TRIAGE_HEADER = "| FINDING | VALIDITY | PROPOSED FIX | PROPORTIONALITY | MINIMAL DECISION |";
export const REVIEW_TRIAGE_DIVIDER = "|---|---|---|---|---|";
export type ReviewLane = (typeof ALL_REVIEW_LANES)[number];

export type ReviewBoundaryEvent = "push" | "pr-create";
export type ReviewExposureKind = "clone" | "switch" | "checkout" | "pr-checkout" | "pull" | "push" | "pr-create" | "pr-reopen";
type BoundarySurfaces = {
  reminder: boolean;
  settled: boolean;
  event?: ReviewBoundaryEvent;
  clone?: boolean;
  kind?: ReviewExposureKind;
};
type LaneFact = { state: "missing" | "in-flight" | "terminal"; toolUseId?: string };
export type ReviewLaunchIssue = {
  toolUseId: string;
  target: ReviewLane | "ci-monitor";
  problems: string[];
};
type TranscriptBoundary = {
  toolUseId: string;
  command: string;
  toolName: string;
  toolArguments: Record<string, unknown>;
};
export type TranscriptFacts = {
  boundary?: TranscriptBoundary;
  latestBoundary?: TranscriptBoundary;
  reviewHead?: string;
  reviewRange?: string;
  reviewRepo?: string;
  reviewBranch?: string;
  reviewPrNumber?: number;
  reviewBase?: "main" | "master" | "develop";
  reviewBoundaryToolUseId?: string;
  reviewCiEvent?: ReviewBoundaryEvent;
  reviewRequiredLanes?: ReviewLane[];
  bypassed: boolean;
  ciLaunched: boolean;
  ciRequired: boolean;
  ciTerminal: boolean;
  ciResult?: "success" | "failure" | "timeout";
  triagePresent: boolean;
  earlyTriagePresent: boolean;
  triageComplete: boolean;
  fixDelivered: boolean;
  closedNotified: boolean;
  lanes: Record<ReviewLane, LaneFact>;
  launchIssues: ReviewLaunchIssue[];
};

type Heredoc = { delimiter: string; stripTabs: boolean };

function heredocRedirections(line: string): Heredoc[] {
  const found: Heredoc[] = [];
  let quote = "";
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] ?? "";
    if (quote) {
      if (char === "\\" && quote === '"') index += 1;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char !== "<" || line[index + 1] !== "<" || line[index + 2] === "<") continue;

    let cursor = index + 2;
    const stripTabs = line[cursor] === "-";
    if (stripTabs) cursor += 1;
    while (line[cursor] === " " || line[cursor] === "\t") cursor += 1;

    let delimiter = "";
    let delimiterQuote = "";
    while (cursor < line.length) {
      const token = line[cursor] ?? "";
      if (delimiterQuote) {
        if (token === delimiterQuote) delimiterQuote = "";
        else if (token === "\\" && delimiterQuote === '"' && cursor + 1 < line.length) {
          cursor += 1;
          delimiter += line[cursor] ?? "";
        } else delimiter += token;
      } else if (token === "'" || token === '"') delimiterQuote = token;
      else if (token === "\\" && cursor + 1 < line.length) {
        cursor += 1;
        delimiter += line[cursor] ?? "";
      } else if (/\s/.test(token) || ";&|<>".includes(token)) break;
      else delimiter += token;
      cursor += 1;
    }
    if (delimiter) found.push({ delimiter, stripTabs });
    index = cursor - 1;
  }
  return found;
}

function stripHeredocBodies(command: string): string {
  const executable: string[] = [];
  const pending: Heredoc[] = [];
  for (const line of command.split(/\r?\n/)) {
    const heredoc = pending[0];
    if (heredoc) {
      const candidate = heredoc.stripTabs ? line.replace(/^\t+/, "") : line;
      if (candidate === heredoc.delimiter) pending.shift();
      continue;
    }
    executable.push(line);
    pending.push(...heredocRedirections(line));
  }
  return executable.join("\n");
}

export function hasExecutableShellLineContinuation(command: string): boolean {
  return /\\\n/.test(stripHeredocBodies(command));
}

export type ShellSeparator = "&&" | "||" | "|" | "&" | ";" | "\n";
export type ExecutableShellSegment = {
  command: string;
  separatorBefore?: ShellSeparator;
  separatorAfter?: ShellSeparator;
};

export function executableShellSegments(command: string): ExecutableShellSegment[] {
  const segments: ExecutableShellSegment[] = [];
  const source = stripHeredocBodies(command);
  let current = "";
  let quote = "";
  let escaped = false;
  let separatorBefore: ShellSeparator | undefined;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? "";
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      current += char;
      escaped = true;
      continue;
    }
    if ((char === "'" || char === '"') && !quote) {
      current += char;
      quote = char;
      continue;
    }
    if (char === quote) {
      current += char;
      quote = "";
      continue;
    }
    // In descriptor duplication (`2>&1`, `0<&3`) the ampersand belongs to the
    // redirection operator. Treating it as a background-job separator truncates
    // the executable segment and can make a valid push look as though it targets
    // an unrelated refspec.
    const redirectionAmpersand = char === "&" && (source[index - 1] === ">" || source[index - 1] === "<");
    if (!quote && !redirectionAmpersand && ";&|\n\r".includes(char)) {
      let separator: ShellSeparator;
      if ((char === "&" || char === "|") && source[index + 1] === char) {
        separator = char === "&" ? "&&" : "||";
        index += 1;
      } else if (char === "\n" || char === "\r") {
        separator = "\n";
        if (char === "\r" && source[index + 1] === "\n") index += 1;
      } else {
        separator = char as ShellSeparator;
      }
      if (current.trim()) {
        segments.push({ command: current.trim(), separatorBefore, separatorAfter: separator });
        current = "";
        separatorBefore = separator;
      }
      continue;
    }
    current += char;
  }
  if (current.trim()) segments.push({ command: current.trim(), separatorBefore });
  return segments;
}

export function shellSegments(command: string): string[] {
  return executableShellSegments(command).map((segment) => segment.command);
}

export function isReviewMergeCommand(command: string): boolean {
  return executableShellCommands(command).some((words) => {
    const executable = shellCommandExecutable(words);
    if (executable !== "git" && executable !== "gh") return false;
    const args = shellCommandArguments(words, executable);
    return (executable === "git" && args[0] === "merge")
      || (executable === "gh" && args[0] === "pr" && args[1] === "merge");
  });
}

function apiPrCreationRepository(args: string[], requireSingleResponse = false): string | undefined {
  if (args[0] !== "api") return undefined;
  // Recognize a literal collection endpoint with an explicit POST. Reads,
  // inferred methods, GraphQL, and mutations of a numbered PR are not creation.
  const valueOptions = new Set(["--hostname", "--input", "--header", "-H", "--field", "-F",
    "--raw-field", "-f", "--jq", "-q", "--template", "-t", "--cache", "--preview"]);
  const switches = new Set(["--paginate", "--slurp", "--include", "-i", "--silent", "--verbose"]);
  let endpoint: string | undefined;
  let method: string | undefined;
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index]!;
    if (/^\d*[<>]&\d+$/.test(arg)) continue;
    const equal = arg.indexOf("=");
    const name = equal === -1 ? arg : arg.slice(0, equal);
    if (requireSingleResponse && (["--jq", "-q", "--template", "-t", "--cache"].includes(name)
      || /^-[qt].+/.test(name))) return undefined;
    if (name === "-X" || name === "--method" || /^-X[^=]+$/.test(name)) {
      if (method !== undefined) return undefined;
      method = name.length > 2 && name.startsWith("-X") ? name.slice(2)
        : equal === -1 ? args[++index] : arg.slice(equal + 1);
      if (!method) return undefined;
    } else if (valueOptions.has(name)) {
      if (equal === -1 && args[++index] === undefined) return undefined;
    } else if (switches.has(name) || /^-[HFfqt].+/.test(arg)) {
      if (requireSingleResponse && (name === "--paginate" || name === "--slurp")) return undefined;
      continue;
    } else if (arg.startsWith("-") || endpoint !== undefined) {
      return undefined;
    } else {
      endpoint = arg;
    }
  }
  return method === "POST"
    ? /^\/?repos\/([a-z0-9_.-]+\/[a-z0-9_.-]+)\/pulls$/i.exec(endpoint ?? "")?.[1]?.toLowerCase()
    : undefined;
}

export function reviewApiPrCreationRepository(command: string): string | undefined {
  for (const words of executableShellCommands(command).reverse()) {
    if (shellCommandExecutable(words) !== "gh") continue;
    const repository = apiPrCreationRepository(shellCommandArguments(words, "gh"));
    if (repository) return repository;
  }
  return undefined;
}

export type CreatedPrTarget = {
  url: string;
  gitHost: string;
  repository: string;
  number: number;
  revision?: { head: string; base: string };
};

export const REVIEW_HEAD_RETRY_DELAYS_MS = [0, 1_000, 3_000, 5_000, 10_000, 15_000] as const;

export function matchesCreatedPr(target: CreatedPrTarget, pr: { number: number; headRefOid: string; baseRefName: string }): boolean {
  return target.number === pr.number && (!target.revision
    || (target.revision.head === pr.headRefOid && target.revision.base === pr.baseRefName));
}

export function createdPrRevision(head: unknown, base: unknown): NonNullable<CreatedPrTarget['revision']> | undefined {
  return typeof head === 'string' && /^[0-9a-f]{40}$/.test(head)
    && typeof base === 'string' && ['main', 'master', 'develop'].includes(base) ? { head, base } : undefined;
}

export function resultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(resultText).join("\n");
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  return ["text", "content", "message", "stdout", "stderr", "error", "result"]
    .map((key) => resultText(record[key])).filter(Boolean).join("\n");
}

const prWebUrl = /^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/[1-9]\d*\/?$/;

export function createdPrTarget(event: unknown): CreatedPrTarget | undefined {
  const urls = [...new Set(resultText(event).split(/\r?\n/).map(line => line.trim()).filter(line => prWebUrl.test(line)))];
  if (urls.length !== 1) return undefined;

  try {
    const url = new URL(urls[0]!);
    if (url.username || url.password || url.port || url.search || url.hash) return undefined;
    const [, owner, repository, , number] = url.pathname.split("/");
    return {
      url: url.href,
      gitHost: url.hostname.toLowerCase(),
      repository: `${owner}/${repository}`.toLowerCase(),
      number: Number(number),
    };
  } catch {
    return undefined;
  }
}

function successfulShellResult(event: any): boolean {
  return event?.isError !== true && event?.result?.isError !== true
    && (event?.exitCode == null || event.exitCode === 0)
    && (event?.result?.exitCode == null || event.result.exitCode === 0);
}

function standaloneShellSource(event: any): string | undefined {
  const input = event?.input ?? event?.args;
  const name = String(event?.toolName ?? "");
  return name === "bash" || name === "Bash" ? input?.command
    : name.endsWith("ctx_execute") ? input?.code : undefined;
}

const creationProjection = '{number,html_url,head:.head.sha,base:.base.ref}';

/** Recognize jq feeding only the request body to a final, identity-preserving POST. */
export function reviewRestBodyPipeline(command: string): { index: number; command: string } | undefined {
  if (!command.includes('--rawfile') || !command.includes("<<'")) return undefined;
  const segments = executableShellSegments(command);
  const body = segments.at(-2);
  const post = segments.at(-1);
  if (!body || !post || body.separatorAfter !== '|' || (post.separatorAfter && post.separatorAfter !== '\n')) return undefined;
  const producer = /^jq[ \t]+-n[ \t]+--rawfile[ \t]+body[ \t]+\/dev\/stdin[ \t]+'[^'\r\n]+'[ \t]+<<'([A-Za-z_][A-Za-z0-9_]*)'$/.exec(body.command);
  if (!producer || command.trimEnd().split(/\r?\n/).at(-1) !== producer[1]) return undefined;
  const request = /^gh[ \t]+api[ \t]+-X[ \t]+POST[ \t]+(?:((?:repos\/)[\w.-]+\/[\w.-]+)\/pulls|"\$([a-z][a-z0-9_]*)\/pulls")[ \t]+--input[ \t]+-[ \t]+--jq[ \t]+'([^'\r\n]+)'$/.exec(post.command);
  if (!request || request[3]!.replace(/[ \t]/g, '') !== creationProjection) return undefined;

  const assignments = new Map<string, string>();
  const prefix = segments.slice(0, -2);
  for (const [index, segment] of prefix.entries()) {
    if (segment.separatorAfter !== ';' && segment.separatorAfter !== '\n') return undefined;
    if (index === 0 && segment.command === 'set -euo pipefail') continue;
    const literal = /^([a-z][a-z0-9_]*)=(repos\/[\w.-]+\/[\w.-]+|[0-9a-f]{40})$/.exec(segment.command);
    if (literal && !assignments.has(literal[1]!)) {
      assignments.set(literal[1]!, literal[2]!);
      continue;
    }
    const guard = /^test "\$\(gh api "\$([a-z][a-z0-9_]*)\/git\/ref\/heads\/(?:main|develop)" --jq \.object\.sha\)" = "\$([a-z][a-z0-9_]*)"$/.exec(segment.command);
    if (!guard || prefix[0]?.command !== 'set -euo pipefail'
      || !assignments.get(guard[1]!)?.startsWith('repos/')
      || !/^[0-9a-f]{40}$/.test(assignments.get(guard[2]!) ?? '')) return undefined;
  }
  const endpoint = request[1] ?? assignments.get(request[2]!);
  if (!endpoint?.startsWith('repos/')) return undefined;
  return { index: segments.length - 1, command: `gh api -X POST ${endpoint}/pulls --input -` };
}

function hasExecutableShellRedirectOrSubstitution(command: string): boolean {
  let quote = '';
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (char === '\\' && quote !== "'") { index += 1; continue; }
    if (quote && char === quote) { quote = ''; continue; }
    if (!quote && (char === '"' || char === "'")) { quote = char; continue; }
    if ((!quote && (char === '<' || char === '>'))
      || (quote !== "'" && (char === '`' || (char === '$' && command[index + 1] === '(')))) return true;
  }
  return false;
}

// Only the final command can supply the receipt. Admit the known silent
// temporary body preparation, not arbitrary scripts or shell output.
export function compoundRestPrCommand(segments: ExecutableShellSegment[]): string | undefined {
  const post = segments.at(-1);
  if (!post || (post.separatorAfter && post.separatorAfter !== '\n' && post.separatorAfter !== ';')) return undefined;
  const prefix = segments.slice(0, -1);
  if (/^cd\s+(?:--\s+)?[\w./-]+$/.test(prefix[0]?.command ?? '')) prefix.shift();
  if (prefix.length !== 4
    || !segments.slice(0, -1).every(segment => segment.separatorAfter === ';' || segment.separatorAfter === '\n')) return undefined;
  const [setup, temp, cleanup, body] = prefix;
  if (setup?.command !== 'set -e' || temp?.command !== 'body=$(mktemp)'
    || cleanup?.command !== `trap 'rm -f "$body"' EXIT`
    || !/^cat > "\$body" <<'[A-Za-z_][A-Za-z0-9_]*'$/.test(body?.command ?? '')) return undefined;
  const command = post.command.replace('repos/{owner}/{repo}/pulls', 'repos/placeholder/placeholder/pulls');
  const [words, ...more] = executableShellCommands(command);
  if (!/^gh\s+api\s/.test(command) || hasExecutableShellRedirectOrSubstitution(command) || !words || more.length) return undefined;
  const args = shellCommandArguments(words, 'gh');
  const projection = args.indexOf('--jq');
  if (projection !== -1 && args[projection + 1]?.replace(/[ \t]/g, '') !== creationProjection) return undefined;
  const unprojected = projection === -1 ? args : args.filter((_, index) => index !== projection && index !== projection + 1);
  return apiPrCreationRepository(unprojected, true) ? post.command : undefined;
}

/** Admit one REST response, never aggregate output from multiple commands. */
export function createdRestPrTarget(event: any, repository: string, localRestPipeline = false): CreatedPrTarget | undefined {
  if (!successfulShellResult(event)) return undefined;
  const command = standaloneShellSource(event);
  if (typeof command !== "string") return undefined; // Batches have no per-invocation receipt.
  const pipeline = localRestPipeline && (event?.toolName === 'bash' || event?.toolName === 'Bash')
    ? reviewRestBodyPipeline(command) : undefined;
  const receiptCommand = pipeline?.command ?? command;
  const [segment, ...rest] = executableShellSegments(receiptCommand);
  if (!segment || rest.length || (segment.separatorAfter && ![";", "\n"].includes(segment.separatorAfter))
    || !/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+[ \t]+)*(?:(?:command|exec)[ \t]+|env[ \t]+(?:[A-Za-z_][A-Za-z0-9_]*=\S+[ \t]+)*)?gh[ \t]+/.test(segment.command)) return undefined;
  const commands = executableShellCommands(receiptCommand);
  const words = commands[0];
  if (commands.length !== 1 || !words || shellCommandExecutable(words) !== "gh"
    || apiPrCreationRepository(shellCommandArguments(words, "gh"), true) !== repository) return undefined;

  return restPrReceipt(event, repository, pipeline ? 'projected' : undefined);
}

export function restPrReceipt(event: any, repository?: string, requireRevision?: 'projected' | 'compound'): CreatedPrTarget | undefined {
  if (!successfulShellResult(event)) return undefined;
  const result = event?.result;
  // Do not stitch diagnostics, multiple content blocks or multiple records into a receipt.
  const output = [event.content, event.stdout, event.text, result?.content, result?.stdout, result?.text,
    typeof result === "string" ? result : undefined]
    .filter(value => value != null && value !== "");
  if (output.length !== 1) return undefined;
  const source = output[0];
  const text = typeof source === "string" ? source
    : Array.isArray(source) && source.length === 1 && source[0]?.type === "text" ? source[0].text : undefined;
  if (typeof text !== "string") return undefined;
  const body = text.trim().replace(/\r\n/g, "\n").replace(/^HTTP\/(?:1\.[01]|2(?:\.0)?|3(?:\.0)?) 201(?:[ \t][^\n]*)?\n(?:[\w-]+:[^\n]*\n)*\n/, "").trim();
  let receipt: unknown = body;
  if (!prWebUrl.test(body)) {
    try { receipt = JSON.parse(body); } catch { return undefined; }
  }
  const record = receipt && typeof receipt === "object" && !Array.isArray(receipt)
    ? receipt as Record<string, unknown> : undefined;
  const nested = (value: unknown, key: string) => value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  const revision = createdPrRevision(record?.head, record?.base)
    ?? (requireRevision !== 'projected' ? createdPrRevision(nested(record?.head, 'sha'), nested(record?.base, 'ref')) : undefined);
  if ((typeof record?.head === 'string' || typeof record?.base === 'string') && !revision) return undefined;
  if (requireRevision && (!record || !Number.isSafeInteger(record.number) || typeof record.html_url !== 'string' || !revision
    || (requireRevision === 'projected' && Object.keys(record).length !== 4))) return undefined;
  const url = typeof receipt === "string" ? receipt : record?.html_url ?? record?.url;
  if (typeof url !== "string" || !prWebUrl.test(url)) return undefined;
  const target = createdPrTarget(url);
  return target && (!repository || target.repository === repository) && (record?.number === undefined || record.number === target.number)
    ? (revision ? { ...target, revision } : target) : undefined;
}

/** Drop unattributed REST candidates without swallowing a proven earlier push. */
export function attributableReviewInvocation<T extends { command: string; certain: boolean }>(
  event: unknown, candidates: T[], isResult = true, localRestPipeline = false,
): T | undefined {
  const last = candidates.at(-1);
  if (!last) return undefined;
  const repository = reviewApiPrCreationRepository(last.command);
  if (!repository) return last;
  if (!isResult || !successfulShellResult(event)) return undefined;
  if (createdRestPrTarget(event, repository, localRestPipeline)) return last;
  const command = standaloneShellSource(event);
  if (typeof command !== "string") return undefined;
  const [push, rest, ...more] = executableShellSegments(command);
  // Only a straight-line, successful push && POST proves the push completed.
  if (!push || !rest || more.length || push.separatorAfter !== "&&"
    || (rest.separatorAfter && ![";", "\n"].includes(rest.separatorAfter))
    || rest.command !== last.command || !/^git[ \t]+push(?:[ \t]|$)/.test(push.command)
    || executableShellCommands(push.command).length !== 1) return undefined;
  return candidates.find(item => item.certain && item.command === push.command);
}

export function classifyReviewBoundaryCommand(command: string): BoundarySurfaces {
  let exposure: BoundarySurfaces = { reminder: false, settled: false };
  for (const words of executableShellCommands(command)) {
    const executable = shellCommandExecutable(words);
    if (executable !== "git" && executable !== "gh") continue;
    const args = shellCommandArguments(words, executable);
    if ((executable === "git" && args[0] === "clone")
      || (executable === "gh" && args[0] === "repo" && args[1] === "clone")) {
      exposure = { reminder: true, settled: true, clone: true, kind: "clone" };
    } else if (executable === "git" && args[0] === "switch"
      && !args.includes("--detach") && !args.includes("-d")) {
      exposure = { reminder: true, settled: true, kind: "switch" };
    } else if (executable === "git" && args[0] === "checkout"
      && !args.includes("--") && !args.includes("--detach")) {
      exposure = { reminder: true, settled: true, kind: "checkout" };
    } else if (executable === "gh" && args[0] === "pr" && args[1] === "checkout") {
      exposure = { reminder: true, settled: true, kind: "pr-checkout" };
    } else if (executable === "git" && args[0] === "pull") {
      exposure = { reminder: true, settled: true, kind: "pull" };
    } else if (executable === "git" && args[0] === "push") {
      exposure = { reminder: true, settled: true, event: "push", kind: "push" };
    } else if (executable === "gh" && ((args[0] === "pr" && args[1] === "create") || apiPrCreationRepository(args))) {
      exposure = { reminder: true, settled: true, event: "pr-create", kind: "pr-create" };
    } else if (executable === "gh" && args[0] === "pr" && args[1] === "reopen") {
      exposure = { reminder: true, settled: true, event: "pr-create", kind: "pr-reopen" };
    }
  }
  return exposure;
}

function reopenTarget(args: string[]): string | undefined {
  for (let index = 2; index < args.length; index += 1) {
    const value = args[index] ?? "";
    if (value === "-c" || value === "--comment") {
      index += 1;
      continue;
    }
    if (value.startsWith("--comment=") || value.startsWith("-")) continue;
    return value;
  }
  return undefined;
}

function ghRepository(words: string[]): string | undefined {
  const ghIndex = words.findIndex((word, index) => word === "gh"
    && shellCommandExecutable(words.slice(0, index + 1)) === "gh");
  for (let index = ghIndex + 1; ghIndex >= 0 && index < words.length; index += 1) {
    const value = words[index] ?? "";
    if (value === "-R" || value === "--repo") return words[index + 1]?.toLowerCase();
    if (value.startsWith("--repo=")) return value.slice("--repo=".length).toLowerCase();
    if (!value.startsWith("-")) break;
  }
  return undefined;
}

export function exposureTargetsCheckedOutBranch(
  command: string,
  identity: { branch: string; pr?: number; repository?: string },
): boolean {
  const relevant = executableShellCommands(command)
    .flatMap((words) => {
      const executable = shellCommandExecutable(words);
      return executable === "git" || executable === "gh"
        ? [{ executable, args: shellCommandArguments(words, executable), words }]
        : [];
    })
    .filter(({ executable, args }) => (executable === "git" && args[0] === "push")
      || (executable === "gh" && args[0] === "pr" && (args[1] === "create" || args[1] === "reopen")))
    .at(-1);
  if (!relevant) return true;
  const branch = identity.branch;
  if (relevant.executable === "gh") {
    const repository = ghRepository(relevant.words);
    if (repository && identity.repository && repository !== identity.repository.toLowerCase()) return false;
    if (relevant.args[1] === "reopen") {
      const target = reopenTarget(relevant.args);
      if (!target) return true;
      const url = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)(?:\/|$)/i.exec(target);
      if (url) return (!identity.repository || url[1]?.toLowerCase() === identity.repository.toLowerCase())
        && (identity.pr === undefined || Number(url[2]) === identity.pr);
      if (/^[0-9]+$/.test(target)) return identity.pr === undefined || Number(target) === identity.pr;
      return target === branch || target.endsWith(`:${branch}`);
    }
    const headIndex = relevant.args.findIndex((arg) => arg === "--head" || arg === "-H");
    const inline = relevant.args.find((arg) => arg.startsWith("--head="))?.slice("--head=".length);
    const head = inline ?? (headIndex >= 0 ? relevant.args[headIndex + 1] : undefined);
    return !head || head === branch || head.endsWith(`:${branch}`);
  }
  const takesValue = new Set(["--repo", "--receive-pack", "--exec", "--push-option", "-o"]);
  const positional: string[] = [];
  for (let index = 1; index < relevant.args.length; index += 1) {
    const value = relevant.args[index] ?? "";
    // executableShellCommands preserves compact descriptor redirections as a
    // single argv-shaped token. They are shell syntax, never push refspecs.
    if (/^\d*[<>]&\d+$/.test(value)) continue;
    if (value === "--") {
      positional.push(...relevant.args.slice(index + 1));
      break;
    }
    if (takesValue.has(value)) {
      index += 1;
      continue;
    }
    if (value.startsWith("-")) continue;
    positional.push(value);
  }
  const refspecs = positional.slice(1);
  if (refspecs.length === 0) return true;
  return refspecs.every((refspec) => {
    const [source, destination] = refspec.replace(/^\+/, "").split(":", 2);
    const sourceMatches = source === branch || source === `refs/heads/${branch}` || source === "HEAD";
    const destinationMatches = !destination || destination === branch || destination === `refs/heads/${branch}`;
    return sourceMatches && destinationMatches;
  });
}

export function isReviewTransitionSuspended(repo: string): boolean {
  const nested = existsSync(join(repo, "sdd/spec/config.yml"));
  const config = nested ? join(repo, "sdd/spec/config.yml") : join(repo, "sdd/config.yml");
  const triage = nested ? join(repo, "sdd/spec/.init-triage.md") : join(repo, "sdd/.init-triage.md");
  if (!existsSync(config) || !existsSync(triage)) return false;
  const transition = /^transition:\s*true\s*$/mi.test(readFileSync(config, "utf8"));
  const open = /^\*\*Status:\*\*\s*open\b/mi.test(readFileSync(triage, "utf8"));
  return transition && open;
}

function fullSha(value: string | undefined): value is string {
  return Boolean(value && /^[0-9a-f]{40}$/.test(value));
}

/**
 * The comment/whitespace prover, seeded from the canonical Claude tree and
 * reaching Pi byte-identically through the standard transform. Both runtimes
 * shell out to this one program rather than carrying a scanner each, because
 * two hand-kept copies of a JavaScript lexer cannot stay in agreement.
 */
const INERT_SOURCE_PROVER = join(homedir(), ".pi", "agent", "skills", "review-scope", "scripts", "inert-source-delta.mjs");

/**
 * True only when every behavioural path in the range provably differs by
 * comments and whitespace alone. Every failure is a false: a missing prover, a
 * missing runtime, an added or deleted or renamed file, an ineligible
 * extension, an unparseable construct. The reduction is one-directional, so
 * doubt always costs a lane rather than saving one.
 */
export function inertSourceDelta(input: {
  repo: string;
  base: string;
  head: string;
  files: string[];
  prover?: string;
}): boolean {
  const prover = input.prover ?? INERT_SOURCE_PROVER;
  if (input.files.length === 0 || !existsSync(prover)) return false;
  try {
    // The prover must SAY it proved something; a zero exit alone is not a
    // proof, because a run that decided nothing also exits zero.
    const proof = execFileSync("node", [prover, input.base, input.head], {
      cwd: input.repo,
      input: input.files.join("\0"),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
    });
    // PROOF_TOKEN in skills/review-scope/scripts/inert-source-delta.mjs is the
    // source of truth for this literal; review-helpers.test.ts spawns the real
    // prover, so a rename there fails here rather than silently reading false.
    return proof.trim() === "INERT";
  } catch {
    return false;
  }
}

const isGeneratedPath = (file: string) => file.startsWith("graphify-out/");
const isSpecPath = (file: string) => file.startsWith("sdd/");
const isDocPath = (file: string) =>
  file.startsWith("documentation/") || /^(README|CHANGELOG|CONTRIBUTING|SECURITY)\.md$|^LICENSE$/.test(file);

/** The paths whose content decides the code lane -- the prover's input set. */
function behaviouralPaths(files: string[]): string[] {
  return files.filter((file) => !isGeneratedPath(file) && !isSpecPath(file) && !isDocPath(file));
}

// Does any `@impl` anchor under `tree` cite one of these changed files? That is
// the only route by which a source-only change can invalidate something in the
// spec or documentation tree, and it is the first check those lanes run. Answer
// it with grep and the lane costs nothing when the answer is no; answer it by
// spawning the agent and it costs a full startup to be told the same thing.
// Mirrors anchor_cites_changed in the Claude lane classifier; REQ-AGENT-040 AC7
// requires both runtimes to decide a range identically.
export function anchorCitesChanged(repo: string, tree: string, files: string[]): boolean {
  if (files.length === 0 || !existsSync(join(repo, tree))) return false;
  for (const file of files) {
    if (!file) continue;
    try {
      execFileSync("grep", ["-rqlF", "--", `@impl: ${file}`, tree], {
        cwd: repo,
        stdio: ["ignore", "ignore", "ignore"],
      });
      return true;
    } catch {
      // grep exits non-zero for "no match"; keep scanning the remaining files.
    }
  }
  return false;
}

function reviewLanesForFiles(
  files: string[],
  inertSource = false,
  anchors: { spec: boolean; docs: boolean } = { spec: false, docs: false },
): ReviewLane[] {
  let source = false;
  let spec = false;
  let docs = false;
  for (const file of files) {
    if (isGeneratedPath(file)) continue;
    if (isSpecPath(file)) spec = true;
    else if (isDocPath(file)) docs = true;
    else source = true;
  }
  // A proven-inert source delta contributes the code lane alone -- whether the
  // new comment is TRUE is still a code-review question, and a directive
  // comment still changes behaviour -- while the spec and documentation
  // surfaces provably cannot have drifted. Any lane the same diff independently
  // earns is still added, in canonical order.
  if (source && !inertSource) {
    // A behavioural change always owes the code lane, and owes the other two
    // only where they have something to check: their own surface changed, or
    // one of their anchors cites a file in this diff. Demanding all three
    // unconditionally bought two agent startups that found no lane-owned file
    // and exited.
    const lanes: ReviewLane[] = ["code-reviewer"];
    let wantsDocs = docs;
    if (spec || anchors.spec) {
      lanes.push("spec-reviewer");
      if (spec) wantsDocs = true;
    }
    if (wantsDocs || anchors.docs) lanes.push("doc-updater");
    return lanes;
  }
  const lanes: ReviewLane[] = source ? ["code-reviewer"] : [];
  if (spec) lanes.push("spec-reviewer", "doc-updater");
  else if (docs) lanes.push("doc-updater");
  return lanes;
}

export function reviewRange(input: { repo: string; ackHead?: string; head: string }): string | undefined {
  if (!fullSha(input.ackHead) || !fullSha(input.head) || input.ackHead === input.head) return undefined;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", input.ackHead, input.head], {
      cwd: input.repo,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return `${input.ackHead}..${input.head}`;
  } catch {
    return undefined;
  }
}

type RoundLimitEvidence = { counted: number; gate: "stop" | "continue" };

// One executable owns both runtimes' count, prefix/reset/merge window and verdict.
// Missing or unreadable gate evidence costs a review, never suppression.
export function roundLimitReached(repo: string, lane: ReviewLane, autonomyOverride = false,
  onDecision?: (lane: ReviewLane, evidence: RoundLimitEvidence) => void): boolean {
  const tree = lane === "spec-reviewer" ? "sdd" : lane === "doc-updater" ? "documentation" : undefined;
  if (!tree) return false;
  try {
    const gate = join(homedir(), ".pi/agent/skills/spec-enforce/scripts/round-limit.mjs");
    const raw = execFileSync(process.execPath, [gate, "--repo", repo, "--lane", tree,
      ...(autonomyOverride ? ["fully-autonomous"] : [])], {
      cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000,
    }).trim();
    const match = /^counted=(\d+) gate=(stop|continue)$/.exec(raw);
    if (!match) return false;
    const evidence: RoundLimitEvidence = { counted: Number(match[1]), gate: match[2] as "stop" | "continue" };
    onDecision?.(lane, evidence);
    return evidence.gate === "stop";
  } catch {
    return false;
  }
}

export function requiredReviewLanes(
  // `prover` overrides the seeded prover path; production passes nothing.
  input: { repo: string; ackHead?: string; head: string; prover?: string; autonomyOverride?: boolean;
    onRoundLimit?: (lane: ReviewLane, evidence: RoundLimitEvidence) => void },
): ReviewLane[] {
  if (input.ackHead === input.head && fullSha(input.head)) return [];
  const range = reviewRange(input);
  if (!range) return [...ALL_REVIEW_LANES];
  try {
    const output = execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", range],
      { cwd: input.repo, encoding: "buffer", stdio: ["ignore", "pipe", "ignore"] },
    );
    const files = output.toString("utf8").split("\0").filter(Boolean);
    if (files.length === 0) return [...ALL_REVIEW_LANES];
    const [base, head] = range.split("..");
    const behavioural = behaviouralPaths(files);
    const inertSource = inertSourceDelta({ repo: input.repo, base, head, files: behavioural, prover: input.prover });
    const lanes = reviewLanesForFiles(files, inertSource, {
      spec: anchorCitesChanged(input.repo, "sdd", behavioural),
      docs: anchorCitesChanged(input.repo, "documentation", behavioural),
    });
    return lanes.filter((lane) => !roundLimitReached(input.repo, lane, input.autonomyOverride, input.onRoundLimit));
  } catch {
    return [...ALL_REVIEW_LANES];
  }
}

function readEntries(sessionFile: string): Record<string, any>[] {
  try {
    return readFileSync(sessionFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function toolCalls(entry: Record<string, any>): Array<Record<string, any>> {
  if (entry.type !== "message" || entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) return [];
  return entry.message.content.filter((part: Record<string, any>) => part?.type === "toolCall");
}

function shellCommands(call: Record<string, any>): string[] {
  const name = String(call.name ?? "");
  const args = call.arguments ?? {};
  if ((name === "bash" || name === "Bash") && typeof args.command === "string") return [args.command];
  if (name.endsWith("ctx_execute") && ["shell", "sh", "bash", "zsh", "dash", "ksh", "fish"].includes(args.language) && typeof args.code === "string") return [args.code];
  if ((name.endsWith("ctx_batch") || name.endsWith("ctx_batch_execute")) && Array.isArray(args.commands)) {
    return args.commands.map((item: string | Record<string, any>) => typeof item === "string" ? item : item?.command).filter((value: unknown): value is string => typeof value === "string");
  }
  return [];
}

function messageContentText(entry: Record<string, any>): string {
  const content = entry.message?.content;
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.filter((part) => part?.type === "text").map((part) => part.text).join("\n") : "";
}

function messageText(entry: Record<string, any>, role: "assistant" | "user"): string {
  return entry.type === "message" && entry.message?.role === role ? messageContentText(entry) : "";
}

function userText(entry: Record<string, any>): string {
  return messageText(entry, "user");
}

function nativeNotification(entry: Record<string, any>): { toolUseId: string; succeeded: boolean; text: string } | undefined {
  if (entry.type !== "custom_message" || entry.customType !== "subagent-notification" || typeof entry.content !== "string") return undefined;
  const toolUseId = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(entry.content)?.[1];
  if (!toolUseId) return undefined;
  const status = /<status>([^<]+)<\/status>/.exec(entry.content)?.[1]?.trim() ?? "";
  return { toolUseId, succeeded: /^(?:Done|Completed)$/i.test(status), text: entry.content };
}

type CiTerminalResult = "success" | "failure" | "timeout";

function ciTerminalResult(
  text: string,
  expected: { repository: string; prNumber: number; head: string },
): CiTerminalResult | undefined {
  const result = /(?:^|>)CI_RESULT\s+(success|failure|timeout)\b/mi.exec(text)?.[1] as CiTerminalResult | undefined;
  const identity = /^pr=(\d+)\s+head=([0-9a-f]{40})\s+repo=([^\s<]+)(?:\s+[^<]*)?(?:<|$)/mi.exec(text);
  return result
    && Number(identity?.[1]) === expected.prNumber
    && identity?.[2] === expected.head
    && identity?.[3] === expected.repository
    ? result
    : undefined;
}

function triageTablePresent(text: string): boolean {
  const lines = text.split("\n").map((line) => line.trim());
  return lines.some((line, index) => line === REVIEW_TRIAGE_HEADER
    && lines[index + 1] === REVIEW_TRIAGE_DIVIDER);
}

function triageTableIncludesRequiredCiResult(text: string, result: CiTerminalResult | undefined): boolean {
  const lines = text.split("\n").map((line) => line.trim());
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index] !== REVIEW_TRIAGE_HEADER || lines[index + 1] !== REVIEW_TRIAGE_DIVIDER) continue;
    if (result !== "failure" && result !== "timeout") return true;
    for (let row = index + 2; row < lines.length && lines[row].startsWith("|"); row += 1) {
      if (!lines[row].endsWith("|")) continue;
      const cells = lines[row].slice(1, -1).split("|").map((cell) => cell.trim());
      const proposedFix = /^`([^`]*)`$/.exec(cells[2] ?? "")?.[1] ?? cells[2];
      if (cells.length === 5
        && cells[0] === "Exact-head CI"
        && proposedFix === `CI_RESULT ${result}`) return true;
    }
  }
  return false;
}

function completedPublicCiResult(
  text: string,
  expected: { repository: string; prNumber: number; head: string },
): CiTerminalResult | undefined {
  return /^Type:\s*ci-monitor\s*\|\s*Status:\s*(?:completed|done)\b/mi.test(text)
    ? ciTerminalResult(text, expected)
    : undefined;
}

type ReviewWindow = {
  head?: string;
  range?: string;
  repo?: string;
  branch?: string;
  prNumber?: number;
  base?: "main" | "master" | "develop";
  boundaryToolUseId?: string;
  ciEvent?: ReviewBoundaryEvent;
  requiredLanes?: ReviewLane[];
};

function reviewWindow(entry: Record<string, any>): ReviewWindow | undefined {
  if (entry.type !== "custom_message" || ![
    "pr-boundary-launch-plan",
    "pr-boundary-launch-follow-up",
    "pr-boundary-review-reminder",
    "pr-boundary-review-follow-up",
  ].includes(entry.customType)) return undefined;
  const head = typeof entry.details?.head === "string" ? entry.details.head : undefined;
  const range = typeof entry.details?.reviewRange === "string" ? entry.details.reviewRange : undefined;
  const repo = typeof entry.details?.repo === "string" ? entry.details.repo : undefined;
  const branch = typeof entry.details?.branch === "string" ? entry.details.branch : undefined;
  const prNumber = Number.isInteger(entry.details?.prNumber) ? entry.details.prNumber : undefined;
  const base = entry.details?.base === "main"
    || entry.details?.base === "master"
    || entry.details?.base === "develop"
    ? entry.details.base
    : undefined;
  const boundaryToolUseId = typeof entry.details?.boundaryToolUseId === "string"
    ? entry.details.boundaryToolUseId
    : undefined;
  const ciEvent = entry.details?.ciEvent === "push" || entry.details?.ciEvent === "pr-create"
    ? entry.details.ciEvent
    : undefined;
  const requiredLanes = Array.isArray(entry.details?.requiredLanes)
    ? entry.details.requiredLanes.filter((lane: unknown): lane is ReviewLane => (
      typeof lane === "string" && ALL_REVIEW_LANES.includes(lane as ReviewLane)
    ))
    : undefined;
  return { head, range, repo, branch, prNumber, base, boundaryToolUseId, ciEvent, requiredLanes };
}

export function reviewTranscriptFacts(input: {
  sessionFile: string;
  entries?: Record<string, any>[];
  activeBranchKnown?: boolean;
  requiredLanes: ReviewLane[];
  ci?: { repository: string; repo: string; prNumber: number; head: string };
  reviewHead?: string;
  activeBoundaryToolUseId?: string;
}): TranscriptFacts {
  const entries = input.entries ?? readEntries(input.sessionFile);
  const successfulToolIds = new Set(entries
    .filter((entry) => entry.type === "message" && entry.message?.role === "toolResult" && entry.message?.isError !== true)
    .map((entry) => entry.message.toolCallId));
  const reconciledBoundaryIds = new Set(entries
    .filter((entry) => entry.type === "custom"
      && entry.customType === "pr-boundary-evaluated"
      && entry.data?.disposition === "launch"
      && typeof entry.data?.toolUseId === "string")
    .map((entry) => entry.data.toolUseId));
  const successfulSubagentToolIds = new Set(entries
    .filter((entry) => entry.type === "message"
      && entry.message?.role === "toolResult"
      && entry.message?.toolName === "subagent"
      && entry.message?.isError !== true)
    .map((entry) => entry.message.toolCallId));
  const referencedBoundaryIds = new Set(entries
    .map(reviewWindow)
    .map((window) => window?.boundaryToolUseId)
    .filter((toolUseId): toolUseId is string => typeof toolUseId === "string"));
  const boundaries = new Map<string, { index: number; value: NonNullable<TranscriptFacts["boundary"]> }>();
  let boundaryIndex = -1;
  let boundary: TranscriptFacts["boundary"];
  entries.forEach((entry, index) => {
    for (const call of toolCalls(entry)) {
      for (const command of shellCommands(call)) {
        if ((successfulToolIds.has(call.id) || reconciledBoundaryIds.has(call.id))
          && (classifyReviewBoundaryCommand(command).settled || referencedBoundaryIds.has(call.id))) {
          const value = {
            toolUseId: call.id,
            command,
            toolName: String(call.name ?? ""),
            toolArguments: call.arguments && typeof call.arguments === "object" ? call.arguments : {},
          };
          boundaries.set(call.id, { index, value });
          boundaryIndex = index;
          boundary = value;
        }
      }
    }
  });
  const latestBoundary = boundary;
  const windows = entries
    .map((entry, index) => ({ value: reviewWindow(entry), index }))
    .filter(({ value }) => value?.boundaryToolUseId
      && (boundaries.has(value.boundaryToolUseId)
        || value.boundaryToolUseId === input.activeBoundaryToolUseId));
  const reviewHead = input.reviewHead ?? windows.at(-1)?.value?.head;
  const selected = reviewHead
    ? windows.filter(({ value }) => value?.head === reviewHead).at(-1)
    : undefined;
  const selectedWindow = selected?.value;
  const selectedBoundary = selectedWindow?.boundaryToolUseId
    ? boundaries.get(selectedWindow.boundaryToolUseId)
      ?? (selectedWindow.boundaryToolUseId === input.activeBoundaryToolUseId && selected
        ? {
            index: selected.index,
            value: {
              toolUseId: selectedWindow.boundaryToolUseId,
              command: "",
              toolName: "",
              toolArguments: {},
            },
          }
        : undefined)
    : undefined;
  if (selectedBoundary) {
    boundaryIndex = selectedBoundary.index;
    boundary = selectedBoundary.value;
  }

  const lanes = Object.fromEntries(ALL_REVIEW_LANES.map((lane) => [lane, { state: "missing" }])) as Record<ReviewLane, LaneFact>;
  if (boundaryIndex < 0) return {
    latestBoundary,
    bypassed: false,
    ciLaunched: false,
    ciRequired: false,
    ciTerminal: false,
    triagePresent: false,
    earlyTriagePresent: false,
    triageComplete: false,
    fixDelivered: false,
    closedNotified: false,
    lanes,
    launchIssues: [],
  };
  const later = entries.slice(boundaryIndex + 1);
  const launchIssues: ReviewLaunchIssue[] = [];
  const terminalIndexes = new Map<ReviewLane, number>();
  const resultRequests = new Map<string, string>();
  for (const entry of later) {
    for (const call of toolCalls(entry)) {
      if (call.name === "get_subagent_result" && typeof call.arguments?.agent_id === "string") {
        resultRequests.set(call.id, call.arguments.agent_id);
      }
    }
  }
  const completedAgents = new Map<string, { lane: ReviewLane; index: number }>();
  later.forEach((entry, index) => {
    if (entry.type !== "message"
      || entry.message?.role !== "toolResult"
      || entry.message?.toolName !== "get_subagent_result"
      || entry.message?.isError === true) return;
    const requestedAgent = resultRequests.get(entry.message.toolCallId);
    const text = messageContentText(entry);
    const returnedAgent = /^Agent:\s*([^\r\n]+)$/mi.exec(text)?.[1]?.trim();
    const result = /^Type:\s*([^|\r\n]+)\s*\|\s*Status:\s*(completed|done)\b/mi.exec(text);
    const lane = result?.[1]?.trim() as ReviewLane | undefined;
    if (requestedAgent
      && returnedAgent === requestedAgent
      && lane
      && ALL_REVIEW_LANES.includes(lane)
      && !completedAgents.has(requestedAgent)) {
      completedAgents.set(requestedAgent, { lane, index });
    }
  });
  const window = later.reduce<ReviewWindow | undefined>((current, entry) => {
    const candidate = reviewWindow(entry);
    if (!candidate) return current;
    if (candidate.boundaryToolUseId && candidate.boundaryToolUseId !== boundary?.toolUseId) return current;
    return {
      ...candidate,
      ciEvent: candidate.ciEvent ?? current?.ciEvent,
      requiredLanes: candidate.requiredLanes ?? current?.requiredLanes,
    };
  }, selectedWindow);
  later.forEach((entry, entryIndex) => {
    for (const call of toolCalls(entry)) {
      const lane = call.arguments?.subagent_type as ReviewLane;
      const prompt = typeof call.arguments?.prompt === "string" ? call.arguments.prompt : "";
      const expectedScope = window?.range
        ? `review_range=${window.range}`
        : window?.base ? `review_base=origin/${window.base}` : undefined;
      const expectedOutput = window?.prNumber && window.head
        ? `output_file=/tmp/codeflare-pr-${window.prNumber}-${window.head.slice(0, 12)}-${lane}.md`
        : undefined;
      const assignmentLines = new Set(prompt.split(/\r?\n/).map((line: string) => line.trim()).filter(Boolean));
      if (call.name !== "subagent" || !input.requiredLanes.includes(lane)) continue;
      if (!window || !expectedScope || !expectedOutput) {
        if (successfulSubagentToolIds.has(call.id)) {
          launchIssues.push({
            toolUseId: call.id,
            target: lane,
            problems: ["authoritative review window is unavailable"],
          });
        }
        continue;
      }
      const problems = [
        ...(call.arguments?.run_in_background === true ? [] : ["run_in_background must be true"]),
        ...(call.arguments?.inherit_context === false ? [] : ["inherit_context must be false"]),
        ...(call.arguments?.max_turns === undefined ? [] : ["max_turns must be omitted"]),
        ...(assignmentLines.has("scope=diff") ? [] : ["prompt must include exact scope=diff"]),
        ...(assignmentLines.has(expectedScope) ? [] : [`prompt must include exact ${expectedScope}`]),
        ...(assignmentLines.has(expectedOutput) ? [] : [`prompt must include exact ${expectedOutput}`]),
      ];
      if (problems.length > 0) {
        if (successfulSubagentToolIds.has(call.id)) launchIssues.push({ toolUseId: call.id, target: lane, problems });
        continue;
      }
      const notifications = later.slice(entryIndex + 1)
        .map((candidate, offset) => ({ value: nativeNotification(candidate), index: entryIndex + offset + 1 }))
        .filter((candidate) => candidate.value?.toolUseId === call.id);
      const nativeTerminal = notifications.find((candidate) => candidate.value?.succeeded === true);
      const launchResult = later.find((candidate) => candidate.type === "message"
        && candidate.message?.role === "toolResult"
        && candidate.message?.toolCallId === call.id
        && candidate.message?.toolName === "subagent"
        && candidate.message?.isError !== true
        && candidate.message?.details?.subagentType === lane);
      const launchedAgent = typeof launchResult?.message?.details?.agentId === "string"
        ? launchResult.message.details.agentId
        : undefined;
      const publicTerminal = launchedAgent && completedAgents.get(launchedAgent)?.lane === lane
        ? completedAgents.get(launchedAgent)
        : undefined;
      // The subagent runtime persists completion even when no notification arrives.
      // Credit only the agent ID issued by this exact successful public launch.
      const recordedIndex = input.activeBranchKnown && input.entries && launchedAgent ? later.findIndex((entry, index) => index > entryIndex
        && entry.type === "custom" && entry.customType === "subagents:record"
        && entry.data?.id === launchedAgent && entry.data.type === lane
        && entry.data.status === "completed" && Number.isFinite(entry.data.completedAt)) : -1;
      const terminalIndex = Math.min(nativeTerminal?.index ?? Infinity, publicTerminal?.index ?? Infinity,
        recordedIndex >= 0 ? recordedIndex : Infinity);
      const failed = notifications.some((candidate) => candidate.value?.succeeded === false);
      if (Number.isFinite(terminalIndex)) {
        lanes[lane] = { state: "terminal", toolUseId: call.id };
        const previousTerminal = terminalIndexes.get(lane);
        terminalIndexes.set(lane, previousTerminal === undefined
          ? terminalIndex
          : Math.min(previousTerminal, terminalIndex));
      } else if (failed && lanes[lane].state !== "terminal") lanes[lane] = { state: "missing" };
      else if (lanes[lane].state !== "terminal") lanes[lane] = { state: "in-flight", toolUseId: call.id };
    }
  });
  const ci = input.ci;
  const ciRequired = Boolean(window?.ciEvent);
  let ciLaunched = false;
  let ciTerminalIndex: number | undefined;
  let ciResult: CiTerminalResult | undefined;
  if (ci) {
    later.forEach((entry, entryIndex) => {
      for (const call of toolCalls(entry)) {
        if (call.name !== "subagent" || call.arguments?.subagent_type !== "ci-monitor") continue;
        let request: Record<string, unknown> | undefined;
        if (typeof call.arguments?.prompt === "string") {
          try {
            request = JSON.parse(call.arguments.prompt);
          } catch {
            // Report the malformed resolver payload below.
          }
        }
        const problems = [
          ...(call.arguments?.run_in_background === true ? [] : ["run_in_background must be true"]),
          ...(call.arguments?.inherit_context === false ? [] : ["inherit_context must be false"]),
          ...(request ? [] : ["prompt must be exact resolver JSON"]),
          ...(!request || request.repo === ci.repository ? [] : [`prompt repo must equal ${ci.repository}`]),
          ...(!request || request.pr === ci.prNumber ? [] : [`prompt pr must equal ${ci.prNumber}`]),
          ...(!request || request.head === ci.head ? [] : [`prompt head must equal ${ci.head}`]),
          ...(!request || request.cwd === ci.repo ? [] : [`prompt cwd must equal ${ci.repo}`]),
        ];
        if (problems.length > 0) {
          if (ciRequired && successfulSubagentToolIds.has(call.id)) {
            launchIssues.push({ toolUseId: call.id, target: "ci-monitor", problems });
          }
          continue;
        }
        if (!successfulSubagentToolIds.has(call.id)) continue;
        ciLaunched = true;

        const nativeResults = later.slice(entryIndex + 1)
          .map((candidate, offset) => ({ value: nativeNotification(candidate), index: entryIndex + offset + 1 }))
          .filter((candidate) => candidate.value?.toolUseId === call.id && candidate.value?.succeeded === true);
        const nativeTerminal = nativeResults.find((candidate) => {
          const notification = candidate.value!;
          return ciTerminalResult(notification.text, ci) !== undefined
            || /\bCommand timed out after \d+ seconds\b/i.test(notification.text);
        });
        const launchResult = later.find((candidate) => candidate.type === "message"
          && candidate.message?.role === "toolResult"
          && candidate.message?.toolCallId === call.id
          && candidate.message?.toolName === "subagent"
          && candidate.message?.isError !== true);
        const launchedAgent = typeof launchResult?.message?.details?.agentId === "string"
          ? launchResult.message.details.agentId
          : undefined;
        const publicResults = launchedAgent ? later
          .map((candidate, index) => ({ candidate, index }))
          .filter(({ candidate }) => candidate.type === "message"
            && candidate.message?.role === "toolResult"
            && candidate.message?.toolName === "get_subagent_result"
            && candidate.message?.isError !== true
            && resultRequests.get(candidate.message.toolCallId) === launchedAgent)
          : [];
        const publicTerminal = publicResults.find(({ candidate }) =>
          completedPublicCiResult(messageContentText(candidate), ci) !== undefined);
        const publicCompletion = publicResults.find(({ candidate }) =>
          /^Type:\s*ci-monitor\s*\|\s*Status:\s*(?:completed|done)\b/mi.test(messageContentText(candidate)));
        const terminal = nativeTerminal && publicTerminal
          ? nativeTerminal.index <= publicTerminal.index
            ? { index: nativeTerminal.index, result: ciTerminalResult(nativeTerminal.value!.text, ci)
              ?? "timeout" }
            : { index: publicTerminal.index, result: completedPublicCiResult(messageContentText(publicTerminal.candidate), ci)! }
          : nativeTerminal
            ? { index: nativeTerminal.index, result: ciTerminalResult(nativeTerminal.value!.text, ci)
              ?? "timeout" }
            : publicTerminal
              ? { index: publicTerminal.index, result: completedPublicCiResult(messageContentText(publicTerminal.candidate), ci)! }
              : nativeResults[0]
                ? { index: nativeResults[0].index, result: "timeout" as CiTerminalResult }
                : publicCompletion
                  ? { index: publicCompletion.index, result: "timeout" as CiTerminalResult }
                  : undefined;
        if (terminal && (ciTerminalIndex === undefined || terminal.index < ciTerminalIndex)) {
          ciTerminalIndex = terminal.index;
          ciResult = terminal.result;
        }
      }
    });
  }
  const allRequiredTerminal = input.requiredLanes.length > 0
    && input.requiredLanes.every((lane) => terminalIndexes.has(lane));
  const latestRequiredTerminalIndex = allRequiredTerminal
    ? Math.max(...input.requiredLanes.map((lane) => terminalIndexes.get(lane)!))
    : undefined;
  const completionIndex = latestRequiredTerminalIndex === undefined
    || (ciRequired && ciTerminalIndex === undefined)
    ? undefined
    : Math.max(latestRequiredTerminalIndex, ciTerminalIndex ?? -1);
  const earlyTriagePresent = completionIndex !== undefined && later.some((entry, index) =>
    index < completionIndex
    && toolCalls(entry).length === 0
    && triageTablePresent(messageText(entry, "assistant")),
  );
  const triagePresent = completionIndex !== undefined && later.some((entry, index) =>
    index > completionIndex
    && toolCalls(entry).length === 0
    && triageTablePresent(messageText(entry, "assistant")),
  );
  const triageComplete = completionIndex !== undefined && later.some((entry, index) =>
    index > completionIndex
    && toolCalls(entry).length === 0
    && triageTableIncludesRequiredCiResult(messageText(entry, "assistant"), ciResult),
  );
  const bypassed = later.some((entry) => /\bskip (?:the )?(?:review|verification)\b/i.test(userText(entry)));
  const fixDelivered = later.some((entry) => entry.type === "custom_message"
    && entry.customType === "pr-boundary-fix-follow-up"
    && entry.details?.head === window?.head
    && entry.details?.boundaryToolUseId === window?.boundaryToolUseId);
  const closedNotified = later.some((entry) =>
    entry.type === "custom_message" && entry.customType === "pr-boundary-review-closed-unacknowledged",
  );
  return {
    boundary,
    latestBoundary,
    reviewHead: window?.head,
    reviewRange: window?.range,
    reviewRepo: window?.repo,
    reviewBranch: window?.branch,
    reviewPrNumber: window?.prNumber,
    reviewBase: window?.base,
    reviewBoundaryToolUseId: window?.boundaryToolUseId,
    reviewCiEvent: window?.ciEvent,
    reviewRequiredLanes: window?.requiredLanes,
    bypassed,
    ciLaunched,
    ciRequired,
    ciTerminal: ciTerminalIndex !== undefined,
    ciResult,
    triagePresent,
    earlyTriagePresent,
    triageComplete,
    fixDelivered,
    closedNotified,
    lanes,
    launchIssues,
  };
}

export default function () {}
