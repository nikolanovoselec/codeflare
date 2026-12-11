---
name: graphify
description: Query the repository graph for architecture, dependencies and call flow. Build or refresh only on explicit request.
---

# Graphify in Pi / Codeflare

Use this skill for Graphify build, refresh, query, explain, path, and repo/Vault/global graph work.

Hard rules:

- **Use only local or in-session Graphify workflows.** Do not run `graphify label`, do not pass `--backend`, and do not route extraction through an external provider.
- **Never use the `graphify_build` tool.** Its semantic backend is external. Use the local scripts and flows in this skill instead (`build-graphify-ast.sh`, `safe-graphify-update.sh`, `graphify cluster-only`).
- **Vault graph rebuilds publish to `Raw/Graphs/`.** After a local `graphify cluster-only .` from `/home/user/Vault`, copy `graphify-out/graph.html` to `Raw/Graphs/vault-graph.html` so the seeded `Raw/Graphs/Vault Graph.md` index link resolves through the SilverBullet `.fs/` route. `graphify-out/` is excluded from R2 bisync and the `.fs/` route, so without the copy the link 404s.
- **The Vault graph uses the canonical graphify schema.** Vault nodes carry `file_type` + `source_file` (document/code) or `file_type: "concept"` with `source_file: null`; edges carry `relation` + `confidence` + `confidence_score`, identical to repo and global graphs. Never write the legacy `type`/`path`/`mentions` shape - `graphify global add` label-merges any node lacking `source_file`, collapsing document identity.
- **Community labeling is optional.** When the user requests labels, the Pi main session writes `graphify-out/.graphify_labels.json` and Graphify regenerates report/html locally from the existing community assignments. When labels are skipped, keep Graphify's official generated report/html and do not create or require a labels file.
- **Use Pi `subagent` tool calls only for uncached Full-mode semantic extraction chunks.** Do not run headless semantic extraction for uncached docs/images.
- **Use official Graphify flows** for AST detection/extraction, graph build/merge, clustering, report generation, HTML generation, query/path/explain, global merge, and callflow export.
- **Do not hand-edit graph output JSON.** Do not add Codeflare-specific AST allowlists, import rewrites, or graph normalization.

## Graphify 0.9.73/0.9.74 compatibility

The image and managed update wrappers set `GRAPHIFY_NO_AUTO_REFRESH=1`: signed curation, not an upstream CLI refresh, owns these skill files. Do not unset the guard to resolve a version warning.

The image pin comes from the managed Graphify plugin metadata; verify the installed CLI version separately before relying on newly added language extraction. Version 0.9.73 adds enum `case_of` edges and improves inherited Java calls and Astro parsing; these are additive graph semantics, not permission to rewrite stored graph schemas or refresh graphs automatically. A semantic extraction warning about the 20,000-character file cap means coverage is incomplete: read the remaining source in bounded chunks rather than claiming the tail was analyzed. `graphify hook status` can flag older generated hooks; do not overwrite Codeflare-managed hooks with an upstream installer without an explicitly requested source change.

Graphify 0.9.74 prefers authored workspace sources, filters Rust builtins and reclassifies Rust constructor edges as `references` with `context: "constructor"`. Callflow, hubs and counts can change on an explicitly authorized refresh; this is not permission to rebuild, normalize graphs or replace managed skills.

## Graphify 0.9.92–0.9.101 compatibility

The [reviewed release](https://github.com/Graphify-Labs/graphify/blob/86c57be8204673c2a1b9849a3292a7dd3ab373d8/CHANGELOG.md) changes stable IDs and grammar-versioned AST caches; an authorized update may re-extract code and change counts or callflow. Preserve optional `schema_version`/`graphify_version` metadata and parallel relations; do not normalize existing graphs. Qualify ambiguous path endpoints rather than guessing. `.graphify_labels.pending.json` is a regenerable worklist, not curated `.graphify_labels.json`. Upstream hook installation now adds post-merge/post-rewrite rebuilds: do not install these hooks or refresh graphs without explicit authorization. Retain the native Pi tools, `GRAPHIFY_NO_AUTO_REFRESH=1`, local optional labels and the external-provider prohibition; no extra upstream Pi guard or backend setting is needed.

The [0.9.101 release notes](https://github.com/Graphify-Labs/graphify/blob/v0.9.101/CHANGELOG.md) extend these changes: file/declaration collisions and case-distinct symbols can receive different IDs, and AST cache schema 36 plus case-preserving cache keys can cause re-extraction on the next explicitly authorized refresh. Old IDs, counts and callflow are not stable comparison baselines across that refresh; do not rewrite IDs or clear caches manually. Collapsed same-relation edges retain weaker provenance in `also_seen`; preserve it alongside parallel relations. Path confidence is conservative: it reflects the weakest evidence on the weakest hop, and among equal-length routes the route with the weakest such confidence is selected, not the strongest route. See `references/query.md` before interpreting those results. None of this authorizes a refresh or changes the public Pi `subagent` semantic-extraction workflow; never fall back to an external-provider API key.

## Graphify 0.9.103 compatibility

[0.9.103](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.103) advances the AST cache schema to 39; re-extraction still requires an explicitly authorized refresh. Do not clear caches or rewrite graphs to adopt the version. `export tree` shows at most 200 children per directory by default; `total_count` includes undisplayed children, so use explicit `--max-children` when exhaustive enumeration is needed. Unsupported-file warnings mean incomplete coverage.

Upstream Pi project installation uses `.pi/skills/graphify/`; user installation remains `~/.pi/agent/skills/graphify/`. Neither that path correction nor upstream compact hooks authorize reinstalling or replacing Codeflare-managed skills/hooks. Preserve `GRAPHIFY_NO_AUTO_REFRESH=1` and the external-provider prohibition.

## Graphify 0.9.123 compatibility

[Graphify 0.9.123](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.123) advances the AST cache schema from 58 to 59. The next explicitly authorized refresh may re-extract TypeScript, C++, and Bash sources and change graph edges or counts. The upgrade itself does not authorize a refresh, and `GRAPHIFY_NO_AUTO_REFRESH=1` and the managed tool surface remain unchanged.

Existing flat semantic cache entries remain readable; new entries are sharded by hash prefix. Keep using Graphify's cache helpers. Do not clear or manually migrate caches or rewrite stored graphs to adopt the pin.

## Graphify 0.9.124 compatibility

[Graphify 0.9.124](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.124) advances the AST cache schema from 59 to 60 and extracts script calls from supported GitHub Actions `run:` steps. A separately authorized refresh may re-extract affected sources and change edges or counts. Do not clear caches or regenerate stored graphs just to adopt the pin.

## Graphify 0.9.129 compatibility

[Graphify 0.9.128](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.128) and [0.9.129](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.129) advance the AST cache schema from 63 to 66. The next explicitly authorized refresh may re-extract affected sources and change edges or counts. Do not clear caches or refresh graphs just to adopt the pin; keep `GRAPHIFY_NO_AUTO_REFRESH=1` and the existing managed query tools.

## Graph paths

```text
Repo graph:   <repo>/graphify-out/graph.json
Vault graph:  /home/user/Vault/graphify-out/vault-graph.json
Global graph: /home/user/.graphify/global-graph.json
```

There is normally no `/home/user/workspace/graphify-out/graph.json`. The vault's `graphify-out/` also holds a `graph.json`, but that one is a copy each merge refreshes for the local visualization, and it is empty until the first extraction runs. `vault-graph.json` beside it is the cumulative store every capture and extraction reads back and merges into, and the only file to publish as `user_vault`.

**The on-disk edge key is `links`, not `edges`.** Every graph graphify writes uses NetworkX node-link JSON in this shape:

```json
{"directed": true, "multigraph": false, "graph": {},
 "nodes": [{"id": "...", "type": "...", "repo": "<tag>", "...": "..."}],
 "links": [{"source": "<node id>", "target": "<node id>", "type": "..."}]}
```

A script that reads `data["edges"]` gets nothing and reports an edgeless graph, which is a lookup bug and never a real finding. NetworkX 3.6 flipped the default key from `links` to `edges`, so anything calling `node_link_data` / `node_link_graph` directly must pass `edges="links"` to stay compatible with what is already on disk; graphify pins that explicitly. Nodes in the global graph carry a `repo` attribute holding the tag they were added under (`user_vault`, `codeflare`, ...), and that attribute is what `graphify global remove <tag>` prunes on. Prefer the `graphify_query` / `graphify_path` / `graphify_explain` tools over parsing these files by hand; they answer against the global graph and cannot get the key wrong.

## Query workflow

Use the first-party native Pi tools for every graphify query - repo, Vault, and cross-repo/global alike:

- Broad context: `graphify_query({ question, mode: "bfs" })`
- Trace/path: `graphify_query({ question, mode: "dfs" })` or `graphify_path`
- Node details: `graphify_explain({ concept })`

The native tool resolves the graph automatically: the active repo's graph when you are in a cloned repo, otherwise the merged global graph (`/home/user/.graphify/global-graph.json`, which holds the Vault plus every globally-added repo). You do not pass a graph path - this includes Vault/session/cross-repo memory questions, which resolve to the global graph.

After answering from a `graphify_query` / `graphify_path` / `graphify_explain` result, persist the Q&A back into the graph with `graphify save-result` so the next update extracts it as a node. For the CLI `--graph` fallback, the `save-result` feedback loop (`--type query` / `path_query` / `explain`), and the `/graphify path` and `/graphify explain` flows, see `references/query.md`.

## Clone-time triage

Clone-time prompts must never authorize an automatic graph update. When a cloned repo has no graph, ask the user which graph action they want before running any build:

- **Full repo AST-only build** — free/local code graph.
- **Full repo semantic build** — intent to run Pi `subagent` semantic extraction after detection shows the actual uncached file/subagent counts.
- **No graph action right now** — stop without creating `graphify-out`.

When a cloned repo has a stale/unknown existing graph, ask before any update and offer only:

- **Use the existing graph as-is** — no files are modified.
- **Full repo AST-only update** — refresh code structure via the bounded wrapper.
- **Full repo semantic refresh** — intent to run the agent-driven semantic flow after detection shows the actual uncached file/subagent counts.

If the user already chose clone-time AST-only, treat that as the graph refresh choice after detection and do not ask the same mode question again. If the user chose clone-time Full semantic, treat it as intent only: after detection, show the actual uncached file/subagent counts and get confirmation before dispatching semantic subagents. Only re-prompt for a different mode if the chosen option is unavailable (for example, Full semantic was chosen but detection finds zero docs/papers/images).

## Detect corpus

From the repo root:

```bash
/root/.local/share/uv/tools/graphifyy/bin/python - <<'PY'
import json
from pathlib import Path
from graphify.detect import detect
Path('.graphify_detect.json').write_text(json.dumps(detect(Path('.').resolve()), indent=2), encoding='utf-8')
PY
/root/.local/share/uv/tools/graphifyy/bin/python - <<'PY'
import json
from pathlib import Path
result = json.loads(Path('.graphify_detect.json').read_text())
print(f"Corpus: {result.get('total_files', 0)} files · ~{result.get('total_words', 0)} words")
for key in ['code', 'document', 'paper', 'image', 'video']:
    count = len(result.get('files', {}).get(key, []))
    if count:
        print(f"  {key}: {count}")
PY
```

If the user asks to ignore a file class (for example images), exclude that class from semantic extraction and/or pass matching `--exclude` flags to Graphify code-refresh commands. Do not alter code detection.

## Mandatory graph refresh choice

After detection, present these choices and wait for the user to choose one, unless the current clone-time triage already captured an explicit Full repo AST-only or no-graph choice. If clone-time triage captured Full repo semantic, present only a post-detection cost/count confirmation before any semantic subagents run:

1. **Architecture graph** — recommended for large/noisy repos and daily navigation. Builds a smaller runtime-source graph by excluding tests, fixtures, generated files, docs/spec bulk, and build artifacts. Free/local.
2. **Full repo AST-only** — official Graphify AST/code graph for every detected code file. Free/local, but can be noisy on large repos.
3. **Full repo semantic** — Pi `subagent` tool calls produce semantic chunks for docs/papers/images, then Graphify consumes local semantic fragments and rebuilds locally.
4. **No, I don't want to create/update a graph right now.** — stop without modifying `graphify-out`.

If there are zero docs/papers/images, hide only the semantic option; still offer Architecture graph, Full repo AST-only, and the no-graph option. For repos with more than ~200 files, recommend Architecture graph unless the user explicitly wants exhaustive coverage.

If the user chooses the no-graph option, do not build, update, label, delete, or regenerate any Graphify outputs. Acknowledge and stop.

## Architecture graph build

Use this when the user chooses Architecture graph:

```bash
bash /home/user/.pi/agent/scripts/build-graphify-architecture.sh .
```

The script uses Graphify’s own `detect`, `extract`, `build`, `cluster`, and `report` modules after applying generic architecture filters. It does not rewrite Graphify output.

If the user requests community labels, use **Optional local main-session community labels** below. Otherwise keep Graphify's official generated report/html, export `callflow.html`, and continue without `.graphify_labels.json`.

## Full repo AST-only initial build

Use this only when the user chooses Full repo AST-only and `graphify-out/graph.json` is missing:

```bash
bash /home/user/.pi/agent/scripts/build-graphify-ast.sh .
```

The script uses Graphify’s own `detect`, `extract`, `build`, `cluster`, and `report` modules only. It does not rewrite Graphify output.

If the user requests community labels, use **Optional local main-session community labels** below. Otherwise keep Graphify's official generated report/html, export `callflow.html`, and continue without `.graphify_labels.json`.

## Full repo AST-only refresh for an existing graph

Use this when the user chooses Full repo AST-only, `graphify-out/graph.json` exists, and source code changed:

```bash
bash /home/user/.pi/agent/scripts/safe-graphify-update.sh .
```

The safety wrapper bounds workers, virtual memory, and runtime before running upstream `graphify update`. AST build and refresh default to 600 seconds; `GRAPHIFY_BUILD_TIMEOUT` overrides that limit.

Do not add another timeout to the AST refresh: omit the shell tool timeout and do not wrap the command in `timeout`. The managed wrapper owns the runtime limit. If the refresh would hold up the main session, run it as a background task and wait for its completion notification.

If the user requests community labels, use **Optional local main-session community labels** below. Otherwise keep Graphify's official generated report/html, export `callflow.html`, and continue without `.graphify_labels.json`.

## Full build/update without provider LLMs

Use this when the user chooses Full repo semantic. Pi `subagent` tool calls produce semantic chunks for the uncached docs/papers/images, then Graphify consumes the local semantic fragments and rebuilds locally. **Do not pass a model override** when dispatching those subagents - they use the running session model. The full four-step flow (create semantic file list, dispatch subagents, merge chunks into the Graphify cache + local fragment, then rebuild from an AST baseline with `build-graphify-ast.sh`) lives in `references/build.md`. Load it only after the post-detection cost/count confirmation passes.

If the user requests community labels, use the **Optional local main-session community labels** flow below. Otherwise keep Graphify's official generated report/html, export `callflow.html`, and continue without `.graphify_labels.json`.

## Optional local main-session community labels

Community labels are an optional presentation layer, not a graph-completion gate. Never run `graphify label` or a provider backend. When the user requests labels, the Pi main session prepares a worklist (`local-graphify-labels.sh prepare .`), inspects each community's nodes/sources, writes unique 2–6 word names to `graphify-out/.graphify_labels.json`, then applies them (`local-graphify-labels.sh apply .`) to regenerate `GRAPH_REPORT.md`, `graph.html`, and `callflow.html` without reclustering. When the user declines labels, do not prepare or apply them: retain Graphify's official report/html and run `graphify export callflow-html --graph graphify-out/graph.json --output graphify-out/callflow.html`. See `references/labels.md` for both paths.

## Validation checklist

After build/refresh, verify:

- `graphify-out/graph.json` exists
- `graphify-out/GRAPH_REPORT.md` exists
- `graphify-out/graph.html` exists
- `graphify-out/callflow.html` exists
- node/edge counts are nonzero
- duplicate IDs = 0
- dangling edges = 0
- semantic cache was preserved for Full mode
- when labeling was requested, `graphify-out/.graphify_labels.json` exists and has complete, unique, non-placeholder, non-numbered labels for all communities; otherwise it is absent from the committed update

## Global merge and git persistence

Merge into the global graph:

```bash
flock -w 5 /run/codeflare/locks/graphify-global.lock graphify global add graphify-out/graph.json --as "$(basename "$PWD")"
```

Commit only durable outputs when the user can push:

- `graphify-out/graph.json`
- `graphify-out/GRAPH_REPORT.md`
- optional `graphify-out/.graphify_labels.json` when community labeling was requested
- optional `graphify-out/wiki/`

Keep regenerable `graphify-out/graph.html` and `graphify-out/callflow.html` local and ignored; never force-add them. This does not remove the HTML generation checks above. Do not commit caches, manifests, chunks, or `.graphify_*` intermediates other than `.graphify_labels.json` unless explicitly asked.

Ensure `.gitattributes` contains:

```gitattributes
graphify-out/graph.json merge=graphify
```
