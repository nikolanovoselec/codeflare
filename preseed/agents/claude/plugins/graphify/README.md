# graphify plugin (Codeflare-managed)

Bundles [graphify](https://github.com/safishamsi/graphify) (PyPI: `graphifyy`, Apache-2.0) as a preseed plugin so it behaves like a perfectly-configured user-installed Claude Code plugin. Turns any folder of code, SQL schemas, docs, and PDFs into a queryable knowledge graph; exposes the graph to the agent as an MCP server.

## Mode gating

Unlike `context-mode`, graphify uses a discipline-vs-capability split:

| Component | Deployed when |
|---|---|
| Plugin folder + `plugin.json` (MCP-server sentinel) | Default and advanced modes |
| `~/.claude/rules/graphify-routing.md` (conditional query routing) | Advanced session mode only |
| `~/.claude/skills/graphify/SKILL.md` (build and update workflow) | Advanced session mode only |
| Path-only checkout tracking | Advanced session mode only |

Query capability is ambient, but only requested graph calls read graph data. Advanced sessions also support explicit repository builds.

Mode gating is enforced via per-file entries in `preseed/agents/claude/manifest.json`. There is no `r2-seed.ts` filter for graphify (unlike `context-mode`, which gates the whole subtree on tier+mode); graphify ships at the manifest-mode granularity.

## How it works

The plugin folder ships a bare manifest (`name`, `description`, `version`), this README, and its hook scripts. The actual wiring is done by `entrypoint.sh` at session start, mirroring how `codeflare-memory`, `codeflare-hooks`, and `context-mode` are wired:

- MCP loads upstream Graphify through the lazy wrapper. Discovery never reads graph data.
- Advanced checkout tracking records a path only. There are no graph prompts on clone, startup, search, or ordinary tool use.
- Queries read the selected checkout and the canonical Vault graph. A private joined view exists only during the call. Neither source is updated.

graphify is installed globally during the Docker image build via `uv tool install graphifyy[mcp,sql,pdf]==<ver>`, version read from this plugin's `plugin.json`. The `graphify` CLI shim lands at `/root/.local/bin/graphify`; the MCP server entry-point is `python3 -m graphify.serve` from the same isolated venv. Provider/backend extras are intentionally omitted; interactive semantic extraction and community labels are produced by the active agent session, not Graphify provider backends.

Plugin updates ship as a Dependabot PR bumping the version in this `plugin.json`. The Dockerfile reads that file at build time, so the same PR rebuilds the image with the new version, keeping the runtime binary and the plugin manifest in lockstep.

## Release compatibility

The [reviewed release interval](https://github.com/Graphify-Labs/graphify/blob/86c57be8204673c2a1b9849a3292a7dd3ab373d8/CHANGELOG.md) changes stable IDs, AST cache namespaces and parallel-edge loading. Keep optional graph metadata and every relation intact; an explicitly authorized update may re-extract code or change graph counts. Resolve ambiguous endpoints with qualified paths. The pending-label sidecar is working data, not curated labels. Do not install upstream post-merge/post-rewrite rebuild hooks, an extra Pi guard or provider backends as part of this update: managed hooks, explicit refresh consent and local optional labels remain authoritative. The Claude wrapper must bind complete upstream query contexts; Pi's native tools continue using fresh CLI processes.

## Works with and without context-mode

context-mode is preseeded only for the Custom tier (effectiveTier `unlimited` + advanced session mode). The vast majority of users (Standard, Advanced, Max tiers) run graphify without context-mode. The integration is designed to function in both regimes:

- **Without context-mode**: `/graphify` extraction uses upstream graphify's own subagent-chunking model. Each subagent reads a chunk of files, returns a short summary, and writes a chunk file to disk. The main agent's context stays bounded.
- **With context-mode**: subagent `Read`/`Grep`/`Glob`/`Agent` calls during extraction can route through `ctx_execute` (bonus per-subagent token savings). Graphify runs unimpeded because the old context-mode Bash deny-gate was removed.

The MCP query tools (`query_graph`, `get_node`, `get_neighbors`, `shortest_path`) return bounded structured responses in both regimes; context-mode does not intercept MCP calls.

## Why preseed not runtime config

We deliver the plugin folder as a preseed asset (R2 bisync) rather than installing the plugin at runtime so:

- The folder presence is the gating sentinel - the entrypoint reads `~/.claude/plugins/graphify/.claude-plugin/plugin.json` to decide whether to register the MCP server and, in advanced mode, wire the hooks.
- The upstream `claude plugin install` path is never invoked.
- Adding/removing the plugin from a user's session is a R2 bisync operation; the wiring (MCP server + hook commands) is rebuilt on every session start and stays in sync with the deployed entrypoint.

## Persistence across sessions

Commit durable graph data and the report to the repository after an explicitly requested build. Keep regenerable HTML and caches out of Git. Do not install Git graph drivers, watchers or automatic rebuild hooks. Only semantic Vault extraction writes the Vault graph.

See `documentation/decisions/README.md` for the full architecture decision record (AD52).
