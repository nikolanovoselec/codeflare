/**
 * Codeflare Pi first-party graphify tools (REQ-AGENT-023).
 *
 * Graphify is exposed as native Pi tools via
 * pi.registerTool (mirroring browser-run.ts). This is the first-party replacement
 * for the third-party @gaodes/pi-graphify wrapper: it shells the SAME `graphify`
 * CLI that Claude's MCP server runs (graphify.serve and the CLI both call
 * graphify.serve._query_graph_text), so Pi and Claude query through ONE engine
 * with identical ranking and output — no divergent third-party reimplementation.
 *
 * A query uses Vault evidence plus the active checkout if both exist, or
 * either alone. A combined view exists only for the lifetime of that query.
 *
 * Gating: the tool surface is ambient in every session mode (REQ-AGENT-023 AC2);
 * each tool fails soft (a clear "build a graph first" message) when no graph
 * exists yet, so a graphless session is harmless.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Type } from "typebox";
import { isVaultRepository, pickGraphSource, runGraphCommand, type ResolvedGraph } from "./graphify-helpers";

// Pi extension SDK surface, declared inline (mirrors browser-run.ts /
// codeflare-pi.ts) so this file needs no Pi SDK installed in Codeflare's repo.
type ToolContent = { type: "text"; text: string };
type AgentToolResult = { content: ToolContent[]; details?: unknown; isError?: boolean };
type ExtensionContext = { cwd?: string; sessionManager?: { getCwd?: () => string } };
type ExtensionAPI = { registerTool(tool: unknown): void };

const VAULT_ROOT = "/home/user/Vault";
const VAULT_GRAPH = join(VAULT_ROOT, "graphify-out", "vault-graph.json");
const scope = Type.Optional(Type.Literal("vault", { description: "Restrict to the Vault instead of including the active checkout." }));
const ACTIVE_REPO_SENTINEL = "/home/user/.cache/codeflare-hooks/graphify-active-cwd";
// graphify can emit very large subgraphs; cap tool output so one query cannot
// blow up the agent's context window. Truncation is flagged in the text.
const MAX_OUTPUT_CHARS = 120_000;

function readTrimmed(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

function repoGraphCandidate(repo: string): ResolvedGraph | undefined {
  const graphPath = join(repo, "graphify-out", "graph.json");
  if (existsSync(graphPath) && realpathSync(graphPath) === graphPath) {
    return { graphPath, cwd: repo, scope: `repo ${basename(repo)}` };
  }
  return undefined;
}

function repoRootFromPath(start: string): string | undefined {
  let current = start;
  while (current) {
    if (isVaultRepository(current)) return undefined;
    // .git only, matching findGitRoot in codeflare-pi.ts. Accepting a bare
    // graphify-out/ here scoped queries to any directory holding graph output,
    // so a stray one beside the clones answered in place of the real repo.
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
  return undefined;
}

function safeCwd(): string {
  try {
    return process.cwd();
  } catch {
    return "";
  }
}

function sessionCwd(ctx?: ExtensionContext): string {
  try {
    return ctx?.sessionManager?.getCwd?.() || ctx?.cwd || "";
  } catch {
    return ctx?.cwd || "";
  }
}

// A Vault session is not an unresolved checkout. Resolve aliases to nested
// directories before considering the process cwd or another checkout's hint.
function inVault(cwd: string): boolean {
  if (cwd === VAULT_ROOT || cwd.startsWith(`${VAULT_ROOT}/`)) return true;
  if (!cwd || !existsSync(cwd) || !existsSync(VAULT_ROOT)) return false;
  const vault = realpathSync(VAULT_ROOT);
  const directory = realpathSync(cwd);
  return directory === vault || directory.startsWith(`${vault}/`);
}

function resolveGraph(ctx?: ExtensionContext, requestedVault = false): ResolvedGraph | undefined {
  const cwd = sessionCwd(ctx) || safeCwd();
  const vaultOnly = requestedVault || inVault(cwd);
  const cwdRoot = !vaultOnly && (repoRootFromPath(cwd) || repoRootFromPath(safeCwd()));
  const hint = !vaultOnly && !cwdRoot && repoRootFromPath(readTrimmed(ACTIVE_REPO_SENTINEL));
  return pickGraphSource({
    cwdGraph: cwdRoot ? repoGraphCandidate(cwdRoot) : undefined,
    sentinelGraph: hint ? repoGraphCandidate(hint) : undefined,
    vaultGraph: existsSync(VAULT_GRAPH) ? { graphPath: VAULT_GRAPH, cwd: VAULT_ROOT, scope: "vault" } : undefined,
    vaultOnly,
  });
}

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  const chars = Array.from(text);
  if (chars.length <= MAX_OUTPUT_CHARS) return text;
  return `${chars.slice(0, MAX_OUTPUT_CHARS).join("")}\n\n[... truncated ${
    chars.length - MAX_OUTPUT_CHARS
  } chars; narrow the question or lower --budget ...]`;
}

function errorResult(message: string): AgentToolResult {
  return { content: [{ type: "text", text: message }], isError: true, details: {} };
}

// Resolve the graph, run the graphify subcommand against it, and shape the result.
async function runResolved(args: string[], details: Record<string, unknown>, ctx?: ExtensionContext, signal?: AbortSignal, vaultOnly = false): Promise<AgentToolResult> {
  let resolved: ResolvedGraph | undefined;
  let output: string;
  try {
    resolved = resolveGraph(ctx, vaultOnly);
    if (!resolved) {
      return errorResult("No graph available for this query. Repository builds require an explicit request.");
    }
    if (args.includes("--graph")) return errorResult("Graph paths are resolved by the tool.");
    output = resolved.vaultGraph
      ? await runGraphCommand("/root/.local/share/uv/tools/graphifyy/bin/python", ["-I", "/opt/codeflare/scripts/query_graph.py", resolved.cwd, ...args], resolved.cwd, signal)
      : await runGraphCommand("graphify", [...args, "--graph", resolved.graphPath], resolved.cwd, signal);
  } catch (error) {
    return errorResult(`graphify failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return {
    content: [{ type: "text", text: truncate(output) }],
    details: { ...details, graph: resolved.graphPath, scope: resolved.vaultGraph ? `vault + ${resolved.scope}` : resolved.scope,
      ...(resolved.vaultGraph && { vaultGraph: resolved.vaultGraph }), repoCwd: resolved.cwd },
  };
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "graphify_query",
    label: "Graphify: Query",
    description:
      "Run an explicitly requested knowledge graph query. BFS for broad context, DFS to trace a specific path. Queries the active checkout and Vault together when both exist.",
    parameters: Type.Object({
      scope,
      question: Type.String({ description: "Natural-language question about the codebase or corpus." }),
      mode: Type.Optional(
        Type.Union([Type.Literal("bfs"), Type.Literal("dfs")], {
          description: "bfs = broad context (default); dfs = trace a specific dependency/call path.",
        }),
      ),
      budget: Type.Optional(Type.Number({ description: "Max answer tokens (default 2000)." })),
    }),
    promptGuidelines: [
      "Only run graph queries when requested. Do not probe, build or refresh graphs before ordinary searches.",
    ],
    async execute(_id: string, params: { scope?: "vault"; question: string; mode?: string; budget?: number }, signal?: AbortSignal, _onUpdate?: unknown, ctx?: ExtensionContext): Promise<AgentToolResult> {
      if (!params.question?.trim()) return errorResult("graphify_query needs a question.");
      const mode = params.mode === "dfs" ? "dfs" : "bfs";
      const budget = typeof params.budget === "number" && Number.isFinite(params.budget) ? Math.floor(params.budget) : 2000;
      return runResolved(["query", params.question, ...(mode === "dfs" ? ["--dfs"] : []), "--budget", String(budget)], {
        question: params.question,
        mode,
      }, ctx, signal, params.scope === "vault");
    },
  });

  pi.registerTool({
    name: "graphify_path",
    label: "Graphify: Path",
    description: "Find the shortest path between two named concepts/nodes in the codebase knowledge graph, with the relation on each hop.",
    parameters: Type.Object({
      scope,
      from: Type.String({ description: "Source concept/node label." }),
      to: Type.String({ description: "Target concept/node label." }),
    }),
    async execute(_id: string, params: { scope?: "vault"; from: string; to: string }, signal?: AbortSignal, _onUpdate?: unknown, ctx?: ExtensionContext): Promise<AgentToolResult> {
      if (!params.from?.trim() || !params.to?.trim()) return errorResult("graphify_path needs both `from` and `to`.");
      return runResolved(["path", params.from, params.to], { from: params.from, to: params.to }, ctx, signal, params.scope === "vault");
    },
  });

  pi.registerTool({
    name: "graphify_explain",
    label: "Graphify: Explain",
    description: "Plain-language explanation of a single node in the codebase knowledge graph and everything it connects to.",
    parameters: Type.Object({
      scope,
      concept: Type.String({ description: "The concept/node to explain." }),
    }),
    async execute(_id: string, params: { scope?: "vault"; concept: string }, signal?: AbortSignal, _onUpdate?: unknown, ctx?: ExtensionContext): Promise<AgentToolResult> {
      if (!params.concept?.trim()) return errorResult("graphify_explain needs a `concept`.");
      return runResolved(["explain", params.concept], { concept: params.concept }, ctx, signal, params.scope === "vault");
    },
  });
}
