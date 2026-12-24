---
name: graphify
description: Query the repository graph for architecture, dependencies and call flow. Build or refresh only on explicit request.
---

# Graphify in Pi / Codeflare

Use this skill for Graphify build, refresh, query, explain, path, and repository and Vault queries.

Hard rules:

- **Use only local or in-session Graphify workflows.** Do not run `graphify label`, do not pass `--backend`, and do not route extraction through an external provider.
- **Never use the `graphify_build` tool.** Its semantic backend is external. Use the local scripts and flows in this skill instead (`build-graphify-ast.sh`, `safe-graphify-update.sh`, `graphify cluster-only`).
- **Only semantic Vault extraction updates the Vault graph.** Never build a repository graph in the Vault, save query answers or publish a global graph.
- **Community labeling is optional.** When the user requests labels, the Pi main session writes `graphify-out/.graphify_labels.json` and Graphify regenerates report/html locally from the existing community assignments. When labels are skipped, keep the report without requiring labels. Safe AST refresh skips HTML unless explicitly requested (`--html`).
- **Use Pi `subagent` tool calls only for uncached Full-mode semantic extraction chunks.** Do not run headless semantic extraction for uncached docs/images.
- **Use official Graphify flows** for AST detection/extraction, graph build/merge, clustering, report generation, HTML generation, query/path/explain, and callflow export.
- **Do not hand-edit graph output JSON.** Do not add Codeflare-specific AST allowlists, import rewrites, or graph normalization.

## Graph paths

```text
Repo graph:   <repo>/graphify-out/graph.json
Vault graph:  /home/user/Vault/graphify-out/vault-graph.json
```

Queries read the cumulative Vault graph, never a derived visualization or legacy global file. Repository graphs belong to their own checkout.

For a failed Vault extraction, see [Pi extraction and recovery](../vault-operations/SKILL.md#pi-extraction-and-recovery). For attempt diagnostics, use the [recovery runbook](references/vault-extraction-runbook.md). Neither queries nor repository refreshes repair the Vault.

**Python runtime:** `python3 -IBS` works for the standard-library Vault audit and preview only. For Graphify or NetworkX imports, use uv’s installed tool interpreter `/root/.local/share/uv/tools/graphifyy/bin/python -IB`. Neither system `python3` nor a generic `uv run python` selects this environment. Never add `-S` to a merge: it hides site-packages even there.

**The on-disk edge key is `links`, not `edges`.** Every graph graphify writes uses NetworkX node-link JSON in this shape:

```json
{"directed": true, "multigraph": false, "graph": {},
 "nodes": [{"id": "...", "type": "...", "repo": "<tag>", "...": "..."}],
 "links": [{"source": "<node id>", "target": "<node id>", "type": "..."}]}
```

A script that reads `data["edges"]` gets nothing and reports an edgeless graph, which is a lookup bug and never a real finding. NetworkX 3.6 flipped the default key from `links` to `edges`, so anything calling `node_link_data` / `node_link_graph` directly must pass `edges="links"` to stay compatible with what is already on disk; graphify pins that explicitly.

## Query workflow

Use the first-party native Pi tools for every graphify query - repository, Vault or unified:

- Broad context: `graphify_query({ question, mode: "bfs" })`
- Trace/path: `graphify_query({ question, mode: "dfs" })` or `graphify_path`
- Node details: `graphify_explain({ concept })`

The native tools join Vault and the active checkout for this query when both exist. With one available source they use that source alone. See `references/query.md`. Queries never modify graph data.

## Route by explicit intent

- Questions, paths and explanations: [query only](references/query.md). Report available evidence, gaps and missing graphs without probing other repositories, rebuilding, writing, installing hooks or offering a refresh.
- Build, refresh, re-cluster or label only on explicit request: [repository maintenance](references/maintenance.md). Require the selected checkout, scope and applicable confirmations. Stop on no-graph choices. Never build in the Vault.
- For a version-specific question, consult [compatibility](references/compatibility.md). Verify the installed CLI independently. Signed curation owns updates; never run upstream skill refresh.
