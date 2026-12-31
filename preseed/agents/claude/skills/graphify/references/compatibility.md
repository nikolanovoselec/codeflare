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

## Graphify 0.9.130 compatibility

[Graphify 0.9.130](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.130) advances the AST cache schema from 66 to 67. The next explicitly authorized refresh may re-extract affected sources, including Markdown image references, and change edges or counts. Do not clear caches or refresh graphs just to adopt the pin; keep `GRAPHIFY_NO_AUTO_REFRESH=1` and the existing managed query tools.

## Graphify 0.9.131 compatibility

[Graphify 0.9.131](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.131) advances the AST cache schema from 67 to 68. The next explicitly authorized refresh may change Objective-C, Kotlin, Java and C++ edges. Do not clear caches or rebuild graphs just to adopt the pin.

## Graphify 0.9.132 compatibility

[Graphify 0.9.132](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.132) advances the AST cache schema from 68 to 70. The next authorized refresh may re-extract Go, Kotlin, PHP, Python and Markdown. Do not clear caches or rebuild just for the upgrade.

Compound names can rank differently in queries. `god_nodes` excludes documents, papers and images. If `def` or `outline` warns of partial extraction, check the source before concluding a symbol is absent.

## Graphify 0.9.136 compatibility

[0.9.133–0.9.136](https://github.com/Graphify-Labs/graphify/compare/v0.9.132...v0.9.136) advance the AST cache schema from 70 to 72 and add `.blood` extraction. The next authorized refresh can change call targets, OCaml symbol IDs and file labels after name collisions disappear. Do not clear caches or rebuild for the upgrade. Local label application keeps isolated external imports when rendering saved communities on 0.9.136.

`update --history` opts into a separate `graphify-out/history.json` that retains past facts. Ordinary updates and read-only queries do not request it. Do not create, ingest, export or publish history without explicit authorization. A successful update alone does not prove history was saved; check for a skipped-history warning.

## Graphify 0.9.137 compatibility

[0.9.137](https://github.com/Graphify-Labs/graphify/compare/v0.9.136...v0.9.137) can redirect construction calls in Python, JavaScript, TypeScript, PHP and Ruby from the class to its explicit constructor. When checking callers, inspect the constructor too. Without an explicit constructor, the class remains the target. Let the next authorized refresh update affected files; do not clear caches or rebuild for this bump.

## Graphify 0.9.138–0.9.139 compatibility

[0.9.138–0.9.139](https://github.com/Graphify-Labs/graphify/compare/v0.9.137...v0.9.139) advance the AST cache schema from 72 to 74. The next authorized refresh can change constructor targets, repeated call sites and Python alias resolution. Let Graphify invalidate its cache; do not clear it or start a refresh for the upgrade. When citing history, use the line at the requested commit, not the current file's line.
