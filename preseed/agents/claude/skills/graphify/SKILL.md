---
name: graphify
description: Query existing graphs on request or explicitly build a repository graph. Never build or update the Vault graph.
trigger: /graphify
---

# /graphify (Codeflare-managed skill)

This skill drives `/graphify` knowledge-graph extraction inside the Codeflare container. The `graphifyy` Python tool is pre-installed at build time (`uv tool install graphifyy[mcp,sql,pdf]`); the `graphify` CLI is on PATH at `/root/.local/bin/graphify` and the MCP server is pre-registered in `~/.claude.json` through the on-demand `graphify-mcp-lazy.py` wrapper. You do not need to install or wire anything.

**Read-only by default.** Queries, paths and explanations use `references/query.md` only. Never run detection, extraction, publication, labeling, reflection or answer writeback for a query. Do not install hooks or start watchers.

**Build scope.** Only an explicit repository build or rebuild may change graph artifacts. Run the following build recipes only in that checkout and commit durable outputs to that repository alone when authorized. Never target the Vault with these recipes: only semantic extraction of new or changed Vault files updates `~/Vault/graphify-out/vault-graph.json`.

## Graphify 0.9.73/0.9.74 compatibility

The image and managed update wrappers set `GRAPHIFY_NO_AUTO_REFRESH=1`: signed curation, not an upstream CLI refresh, owns these skill files. Do not unset the guard to resolve a version warning.

Verify the installed CLI version independently of plugin metadata. The 0.9.73 enum `case_of` edges, inherited Java-call resolution and improved Astro parsing are additive extraction changes; preserve the official graph schema and existing consent requirements. A warning about the 20,000-character semantic file cap means incomplete coverage: read the remaining source in bounded chunks rather than treating the warning as successful full-file analysis. If `graphify hook status` reports older hooks, do not overwrite Codeflare-managed hooks with an upstream installer without an explicitly requested source change.

Graphify 0.9.74 prefers authored workspace sources, filters Rust builtins and reclassifies Rust constructor edges as `references` with `context: "constructor"`. Callflow, hubs and counts can change on an explicitly authorized refresh; this is not permission to rebuild, normalize graphs or replace managed skills.

## Graphify 0.9.92–0.9.101 compatibility

The [reviewed release](https://github.com/Graphify-Labs/graphify/blob/86c57be8204673c2a1b9849a3292a7dd3ab373d8/CHANGELOG.md) changes stable IDs and grammar-versioned AST caches; an authorized update may re-extract code and change counts or callflow. Preserve optional `schema_version`/`graphify_version` metadata and parallel relations; do not normalize existing graphs. Qualify ambiguous path endpoints rather than guessing. `.graphify_labels.pending.json` is a regenerable worklist, not the curated labels file. Upstream hook installation now adds post-merge/post-rewrite rebuilds: do not install these hooks or refresh graphs without explicit authorization. Retain `GRAPHIFY_NO_AUTO_REFRESH=1`, local optional labels and the external-provider prohibition; no extra Pi guard or backend setting is required.

The [0.9.101 release notes](https://github.com/Graphify-Labs/graphify/blob/v0.9.101/CHANGELOG.md) extend these changes: file/declaration collisions and case-distinct symbols can receive different IDs, and AST cache schema 36 plus case-preserving cache keys can cause re-extraction on the next explicitly authorized refresh. Do not rewrite stored IDs or clear caches manually. Preserve weaker same-relation provenance in `also_seen` as well as parallel relations. Path confidence reflects the weakest evidence on the weakest hop; equal-length routes select the most conservative such confidence, not the strongest route. See `references/query.md` for interpretation. Retain `GRAPHIFY_NO_AUTO_REFRESH=1`, explicit refresh consent and the external-provider prohibition.

## Graphify 0.9.102 compatibility

The [0.9.102 release notes](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.102) bump the AST cache schema to 37 and make incremental AST extraction content-based. The next explicitly authorized update may re-extract affected files; do not clear caches or refresh a graph merely to adopt this version. Query answers now rank source files ahead of tests/docs without excluding either, and CLI query depth can come from `.graphifyrc`; do not treat ranking as completeness or silently change project query settings.

For semantic updates, a partly read document is incomplete: keep it queued until its remaining content has been read and extracted, and never stamp it complete in the incremental manifest. Preserve the existing refresh consent, selected input root, scan options, and provider prohibition. Forward `--force` through the managed update wrapper only when the user explicitly selected a forced refresh; a cache-version change alone does not authorize it. Keep Codeflare's managed hooks and `GRAPHIFY_NO_AUTO_REFRESH=1`; upstream skill/hook installation is not part of this package bump.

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

## Quick Reference

**Python interpreter:** For Graphify and NetworkX use uv’s installed tool interpreter `/root/.local/share/uv/tools/graphifyy/bin/python -IB`, not system `python3` or generic `uv run python`. The CLI is `/root/.local/bin/graphify`. A Vault audit or preview can use `python3 -IBS` because it needs only the standard library. Never merge with `-S`: it hides site-packages even in the tool environment.

### Recipe 1: AST-only update (free, no tokens)
```
bash /home/user/.claude/plugins/graphify/scripts/safe-graphify-update.sh .
```
Re-extracts code structure only. Use after source code changes. Memory-safe (OOM-guarded).

Do not add another timeout to the AST refresh: omit the shell tool timeout and do not wrap the command in `timeout`. The Claude wrapper limits workers and memory, not elapsed time. If the refresh would hold up the main session, run it as a background task and wait for its completion notification.

### Recipe 2: Full semantic update (existing repo)
1. Detect files (Step 1 below)
2. Check semantic cache (Step B0) - note cached vs uncached counts
3. Present AskUserQuestion: AST-only vs Full (Note 8). Include subagent count: `ceil(uncached_doc_paper_files / 22) + uncached_image_count` (images get own chunk)
4. If Full chosen: start AST (Part A) in background, dispatch first semantic wave in parallel
5. Split uncached non-code files into chunks of 22 (images get own chunk)
6. Dispatch waves of at most 10 Sonnet subagents (Note 9: `model: "sonnet"`). All agents in one wave go in a SINGLE message. Wait for wave completion before next wave.
7. Collect results, save to cache, merge cached + new (Step B3)
8. Merge AST + semantic (Part C)
9. Build, cluster, and optionally label communities (Steps 3-4)
10. Generate HTML + Obsidian vault (Step 5)
11. Benchmark + manifest + cleanup (Steps 6-7)
12. Commit `graphify-out/graph.json`, `GRAPH_REPORT.md`, and optional requested labels in this repository only (Note 3); keep regenerable HTML ignored

**If interrupted mid-wave:** re-run from step 2. Cache (Step B0) skips already-extracted files. Only uncached files get re-dispatched.

### Recipe 3: First-time build on new repo
Follow the full canonical protocol below (Steps 1-7). Note 8 fires to ask build mode. After build, set up `.gitignore` per Note 3.

### Recipe 4: Re-cluster existing graph
```
nice -n 19 graphify cluster-only .
```
Reruns community detection on existing `graph.json`. No extraction, no tokens.

### Recipe 5: Optionally name/relabel communities in-session (NO backend)
Community labels are optional and never block graph publication. **NEVER run `graphify label` and NEVER pass `--backend`.** That command calls an external LLM provider and re-clusters, which renumbers communities and wipes existing labels. When the user requests labels, community naming is done by THIS session reading the member nodes:

1. **Prepare** a worklist from the graph's existing community assignments (no recluster, no LLM):
   ```
   bash /home/user/.claude/plugins/graphify/scripts/local-graphify-labels.sh prepare .
   ```
   Writes `graphify-out/.graphify_community_label_worklist.json` and `graphify-out/.graphify_community_label_batches/batch_*.md` (40 communities/batch), each community listed with its top member node labels + source files.
2. **Name** every community in `graphify-out/.graphify_labels.json` as `{"<id>":"<Name>"}`. Infer each name from that community's top nodes/sources. For a large graph, fan out one subagent per `batch_*.md` (Agent tool, `run_in_background: true`) and merge their `{id:name}` maps. Rules: unique, specific, 2-6 words, Title Case; NO placeholders (`Community 12`), NO numeric suffixes (`Auth 2`) - qualify by source/domain instead (`Vault Crypto`, `Vault Proxy Routing`). Every current community id must be present.
3. **Apply** (validates uniqueness, regenerates `GRAPH_REPORT.md` + `graph.html` with `community_labels` + `callflow.html` from existing communities - no recluster, no backend):
   ```
   bash /home/user/.claude/plugins/graphify/scripts/local-graphify-labels.sh apply .
   ```
   The labeled `graph.html` is where names appear in the viz. If apply reports `duplicate_exact` / `numbered_duplicate` / `duplicate_base` / `placeholder`, fix those ids in `.graphify_labels.json` and re-run apply.
4. **Keep the result in this repository.** Commit `graph.json` and `GRAPH_REPORT.md` when authorized; include `.graphify_labels.json` only if requested. Keep regenerable HTML ignored.

When labeling is skipped, do not run prepare/apply. Keep Graphify's official report/html, remove `.graphify_labels.json` from the committed update, and generate `callflow.html` directly with `nice -n 19 graphify export callflow-html --graph graphify-out/graph.json --output graphify-out/callflow.html`.

## Codeflare-specific operational notes

1. **Queries never write to either source.** A Graphify MCP tool reads the active repository and the canonical Vault graph on demand. When both exist, the tool uses a temporary joined view and discards it. Missing graphs stay missing.

2. **Use only local or in-session Graphify workflows; never run `graphify label`.** Do not pass `--backend` to any command. Provider-backed labeling also re-clusters, which renumbers communities and discards existing labels. Semantic extraction uses in-session Claude subagents. Optional community naming uses the in-session `local-graphify-labels.sh` flow (Recipe 5); unlabeled graphs keep official Graphify report/html output.

3. **Persistence lives in git, not R2.** The graph travels with the repo. After your first `/graphify` build in a repo the user has push permission to:
   - Add to the repo's `.gitignore` (create if absent):
     ```
     graphify-out/graph.html
     graphify-out/callflow.html
     graphify-out/cache/
     graphify-out/.cache/
     graphify-out/.chunks/
     graphify-out/manifest.json
     graphify-out/obsidian/
     .graphify_ast.json
     .graphify_semantic.json
     .graphify_semantic_new.json
     .graphify_extract.json
     .graphify_detect.json
     .graphify_analysis.json
     .graphify_cached.json
     .graphify_uncached.txt
     .graphify_chunk_*.txt
     .graphify_old.json
     .graphify_labels.pending.json
     .graphify_community_label_worklist.json
     .graphify_community_label_batches/
     .graphify_root
     /.graphify_labels.json
     ```
     All patterns are regenerable; only `graph.json` and `GRAPH_REPORT.md` are always committed (plus optional `wiki/`). Keep HTML local and ignored; do not force-add it. `.graphify_labels.json` is committed only when optional community labeling was requested. The leading `/` on `/.graphify_labels.json` ignores only a stray root-level marker. The `local-graphify-labels.sh prepare` worklist + batches are working intermediates - never commit them.
   - Stage and commit `graphify-out/graph.json`, `GRAPH_REPORT.md`, optional `.graphify_labels.json` when labeling was requested, and optional `wiki/`. Generate HTML for local viewing, but keep `graph.html` and `callflow.html` ignored; never force-add them.
   - For repos the user does NOT have push permission to (cloned open-source projects, read-only forks): graphify-out/ stays in the working tree only, ephemeral, no R2 fallback. Do not try to persist via bisync.

4. **Bias toward `--update` and `cluster-only` for repeat runs.** Full LLM extraction is expensive. After the first build:
 - For source changes: `bash /home/user/.claude/plugins/graphify/scripts/safe-graphify-update.sh .` (AST-only, free, no token cost; wraps `graphify update` with `GRAPHIFY_MAX_WORKERS=1` + `ulimit -v 1500000` so a runaway rebuild on a large repo cannot OOM-kill the codeflare session).
 - For repos larger than 2000 files: `nice -n 19 graphify cluster-only . --no-viz` (AST-only first build).

5. **Context boundedness.** Graphify's own subagent-chunking model bounds the main session context, so extraction works without context-mode or `ctx_*` tools. No per-tier branching is needed in this skill.

6. **On demand only.** Never inspect a graph, ask about it, or start a build because of a clone or branch switch. An explicit query does not authorize extraction, a refresh or a watcher.

7. **Priority.** Run all Graphify CLI and Python commands at `nice -n 19`, including background extraction, labeling, and exports. The MCP wrapper and managed shell scripts already lower their priority.

8. **Mandatory build-mode choice before any extraction.** Before dispatching Part B subagents (Step B2), present an `AskUserQuestion` offering exactly two modes with the actual post-detection cost:
   - **AST-only** - free, no token cost; code structure + call/import/contains edges only; no semantic concepts from docs / papers / images.
   - **Full (AST + semantic)** - AST plus N parallel Sonnet subagents extracting concepts from docs / papers / images. Include the actual subagent count (`ceil(uncached_doc_paper_files / 22) + uncached_image_count`) and a wall-time estimate (~45s per parallel batch).

   Choose by intent, not size. **AST-only** when testing the pipeline, exploring for a one-off question, or cost-capping. **Full** when this is a long-term project and the user wants semantic concepts from docs/images in MCP queries.

   Skip the mode question only when (a) the corpus has zero docs / papers / images (code-only fast path makes the choice moot), or (b) the user explicitly requested AST-only or passed `--no-semantic`. If AST-only is chosen, skip Part B entirely and treat AST as the full extraction (same flow as the code-only fast path).

   This choice is separate from the "split by subfolder" question the upstream protocol asks on > 200 files - ask both in sequence (subfolder first, then build mode against the chosen scope).

9. **Spawn Part B semantic subagents with `model: "sonnet"`.** Graphify semantic extraction requires reliable schema compliance - each subagent must emit valid JSON with correct `id`, `source_file`, and `confidence_score` fields. Haiku produced 57% malformed nodes on the codeflare corpus (288/504 dropped during post-filter); Sonnet's structured-output fidelity eliminates this waste. The `Task` calls in Step B2 must include `model: "sonnet"`. Never escalate to Opus from this skill.

10. **The on-disk edge key is `links`, not `edges`.** Both `graphify-out/graph.json` and `~/Vault/graphify-out/vault-graph.json` use NetworkX node-link JSON in this shape:

    ```json
    {"directed": true, "multigraph": false, "graph": {},
     "nodes": [{"id": "...", "type": "...", "...": "..."}],
     "links": [{"source": "<node id>", "target": "<node id>", "type": "..."}]}
    ```

    A script that reads `data["edges"]` gets nothing and reports an edgeless graph, which is a lookup bug and never a real finding. NetworkX 3.6 flipped the default key from `links` to `edges`, so anything calling `node_link_data` / `node_link_graph` directly must pass `edges="links"` to stay compatible with what is already on disk; graphify pins that explicitly. Prefer the MCP query tools over parsing these files by hand.

---

The upstream graphify extraction pipeline is reproduced below in full. It is the canonical algorithm; do not improvise on it. The two operational notes above (#8 mandatory build-mode question, #9 Sonnet subagents) are codeflare-specific overrides that bind on top of the upstream Step 1 + Step B2 below - apply them even where the upstream text does not mention them.

---

graphify turns any folder of files into a navigable knowledge graph with community detection, an honest audit trail, and three outputs: interactive HTML, GraphRAG-ready JSON, and a plain-language GRAPH_REPORT.md.

## What You Must Do When Invoked

If no path was given, use `.` (current directory). Do not ask the user for a path.

Follow these steps in order. Do not skip steps.

### Step 1 - Detect files

```bash
nice -n 19 /root/.local/share/uv/tools/graphifyy/bin/python - '<scan-root>' > .graphify_detect.json <<'PY'
import json
import sys
from graphify.detect import detect
from pathlib import Path
result = detect(Path(sys.argv[1]).resolve())
print(json.dumps(result))
PY
```

Replace `'<scan-root>'` with the selected path as one shell-quoted literal argument (use POSIX shell quoting, including escaping embedded single quotes). Keep the quoted heredoc delimiter; never substitute paths into Python source or evaluate path text as shell code. Pass the same selected root to the build/update reference commands. Do NOT cat or print the JSON - read it silently and present a clean summary instead:

```
Corpus: X files ~ ~Y words
 code: N files (.py .ts .go ...)
 document: N files (.md .txt ...)
 paper: N files (.pdf ...)
 image: N files
```

Then act on it:
- If `total_files` is 0: stop with "No supported files found in [path]."
- If `skipped_sensitive` is non-empty: mention file count skipped, not the file names.
- If `total_words` > 2,000,000 OR `total_files` > 200: show the warning and the top 5 subdirectories by file count, then ask which subfolder to run on. Wait for the user's answer before proceeding.
- Otherwise: proceed directly to Step 2 - no need to ask anything.

### Step 2 - Extract entities and relationships

This step runs structural (AST, free) and semantic (Claude subagents, costs tokens) extraction in parallel, then merges them. The two codeflare overrides bind here: the mandatory build-mode question (operational note 8) before Part B, and `model: "sonnet"` subagents (operational note 9). For the full Part A / Part B / Part C pipeline, the wave structure, the exact subagent prompt, and the extraction JSON schema, see `references/extraction-spec.md`.

### Steps 3-7 - Build, cluster, label, visualize, report

After extraction produces `.graphify_extract.json`, build the graph, cluster it, optionally label communities, generate the Obsidian vault + HTML + callflow, benchmark (only if `total_words > 5000`), save the manifest, clean up, and report. See `references/build.md` for all five steps.

## Incremental Updates and --cluster-only

For repeat runs, bias toward `--update` (re-extracts only new/changed files) and `cluster-only` (reruns clustering on the existing graph) over a full LLM rebuild (operational note 4). The cheap AST-only refresh is `bash /home/user/.claude/plugins/graphify/scripts/safe-graphify-update.sh .` (wraps `graphify update`). For the full `--update` procedure (code-only fast path, merge, graph diff) and the `--cluster-only` flow, see `references/update.md`.

## Query, Path, Explain

Use `references/query.md` for read-only MCP questions, path tracing and explanations. Report the answer without saving it to the graph.

## Honesty Rules

- Never invent an edge. If unsure, use AMBIGUOUS.
- Never skip the corpus check warning.
- Always show token cost in the report.
- Never hide cohesion scores behind symbols - show the raw number.
- For an explicitly requested repository build, never skip HTML viz. Codeflare sets `GRAPHIFY_VIZ_NODE_LIMIT=100000` globally in entrypoint.sh; if a build ever logs `Skipped graph.html`, re-export the limit and rebuild before reporting done.
