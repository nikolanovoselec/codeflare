# Graphify routing

Use Graphify only when the user explicitly requests it or invokes `/graphify`. Otherwise use source, tests, and decision records directly. Do not probe for graphs, prompt after a clone, or install watchers or rebuild hooks.

For requested queries, use the available Graphify tools. Pi can activate `graphify_query`, `graphify_path`, or `graphify_explain` through `capability`. Queries are read-only and use only the selected repo and Vault. Current source outranks stale graph evidence. Load `graphify` for explicitly requested repository builds; commit results only to that repo. Only semantic extraction of new or changed Vault files updates the Vault graph.
