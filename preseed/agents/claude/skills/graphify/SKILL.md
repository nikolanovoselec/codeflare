---
name: graphify
description: Query existing graphs on request or explicitly build a repository graph. Never build or update the Vault graph.
trigger: /graphify
---

# /graphify (Codeflare-managed skill)

This skill drives `/graphify` knowledge-graph extraction inside the Codeflare container. The `graphifyy` Python tool is pre-installed at build time (`uv tool install graphifyy[mcp,sql,pdf]`); the `graphify` CLI is on PATH at `/root/.local/bin/graphify` and the MCP server is pre-registered in `~/.claude.json` through the on-demand `graphify-mcp-lazy.py` wrapper. You do not need to install or wire anything.

**Read-only by default.** Queries, paths and explanations use `references/query.md` only. Never run detection, extraction, publication, labeling, reflection or answer writeback for a query. Do not install hooks or start watchers.

**Build scope.** Only an explicit repository build or rebuild may change graph artifacts. Run the following build recipes only in that checkout and commit durable outputs to that repository alone when authorized. Never target the Vault with these recipes: only semantic extraction of new or changed Vault files updates `~/Vault/graphify-out/vault-graph.json`.

## Route by explicit intent

- For questions, paths and explanations read [query](references/query.md) only. Report available evidence and gaps. Do not probe other repositories, rebuild or save the answer.
- For an explicitly requested repository build, refresh, cluster or labeling operation, follow [maintenance](references/maintenance.md) in the selected checkout. Observe the detection, build-mode choice and confirmation gates before extraction. Resolve additional references relative to the installed skill, not the repository.
- For version-specific questions consult [compatibility](references/compatibility.md). Verify the installed CLI independently; signed curation owns updates. Do not refresh this skill from upstream.

## Honesty Rules

- Never invent an edge. If unsure, use AMBIGUOUS.
- Never skip the corpus check warning.
- Always show token cost in the report.
- Never hide cohesion scores behind symbols - show the raw number.
- Safe AST refresh skips HTML unless explicitly requested (`--html`). For initial repository builds, never skip HTML viz. Codeflare sets `GRAPHIFY_VIZ_NODE_LIMIT=100000` globally in entrypoint.sh; if a build ever logs `Skipped graph.html`, re-export the limit and rebuild before reporting done.
