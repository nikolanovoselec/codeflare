## Graphify 0.9.73/0.9.74 compatibility

The image and managed update wrappers set `GRAPHIFY_NO_AUTO_REFRESH=1`: signed curation, not an upstream CLI refresh, owns these skill files. Do not unset the guard to resolve a version warning.

The image pin comes from the managed Graphify plugin metadata; verify the installed CLI version separately before relying on newly added language extraction. Version 0.9.73 adds enum `case_of` edges and improves inherited Java calls and Astro parsing; these are additive graph semantics, not permission to rewrite stored graph schemas or refresh graphs automatically. A semantic extraction warning about the 20,000-character file cap means coverage is incomplete: read the remaining source in bounded chunks rather than claiming the tail was analyzed. `graphify hook status` can flag older generated hooks; do not overwrite Codeflare-managed hooks with an upstream installer without an explicitly requested source change.

Graphify 0.9.74 prefers authored workspace sources, filters Rust builtins and reclassifies Rust constructor edges as `references` with `context: "constructor"`. Callflow, hubs and counts can change on an explicitly authorized refresh; this is not permission to rebuild, normalize graphs or replace managed skills.

## Graphify 0.9.92–0.9.101 compatibility

The [reviewed release](https://github.com/Graphify-Labs/graphify/blob/86c57be8204673c2a1b9849a3292a7dd3ab373d8/CHANGELOG.md) changes stable IDs and grammar-versioned AST caches; an authorized update may re-extract code and change counts or callflow. Preserve optional `schema_version`/`graphify_version` metadata and parallel relations; do not normalize existing graphs. Qualify ambiguous path endpoints rather than guessing. `.graphify_labels.pending.json` is a regenerable worklist, not curated `.graphify_labels.json`. Upstream hook installation now adds post-merge/post-rewrite rebuilds: do not install these hooks or refresh graphs without explicit authorization. Retain the native Pi tools, `GRAPHIFY_NO_AUTO_REFRESH=1`, local optional labels and the external-provider prohibition; no extra upstream Pi guard or backend setting is needed.

The [0.9.101 release notes](https://github.com/Graphify-Labs/graphify/blob/v0.9.101/CHANGELOG.md) extend these changes: file/declaration collisions and case-distinct symbols can receive different IDs, and AST cache schema 36 plus case-preserving cache keys can cause re-extraction on the next explicitly authorized refresh. Old IDs, counts and callflow are not stable comparison baselines across that refresh; do not rewrite IDs or clear caches manually. Collapsed same-relation edges retain weaker provenance in `also_seen`; preserve it alongside parallel relations. Path confidence is conservative: it reflects the weakest evidence on the weakest hop, and among equal-length routes the route with the weakest such confidence is selected, not the strongest route. See [query guidance](query.md) before interpreting those results. None of this authorizes a refresh or changes the public Pi `subagent` semantic-extraction workflow; never fall back to an external-provider API key.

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
