# Query, path, explain

Load this when the user asks a question against an existing graph, or runs `/graphify path` or `/graphify explain`. The core skill's "Query workflow" section points here.

Use native Pi tools for read-only graph queries. The unified view includes only the active checkout and the canonical Vault graph. If only one exists, the query uses that source. Set `scope: "vault"` for Vault only. Never persist query answers, touch other checkouts or refresh a graph on query.

- Broad context: `graphify_query({ question, mode: "bfs" })` - "what is X connected to"
- Deeper exploration: `graphify_query({ question, mode: "dfs" })`. Graphify 0.9.56+ BFS/DFS explores connections in both directions while preserving actual edge directions. Neighborhood membership does not prove a directed path.
- Directed trace/path: `graphify_path` - "how does X reach Y"; an absent reverse path remains meaningful.
- Node details: `graphify_explain({ concept })`

Treat graph output as navigation evidence, not proof against current source. Quote `source_location` when citing a graph fact and preserve every edge direction. Verify relevant source before explaining implementation; discard paths contradicted by current source, even after a graph refresh. If evidence is insufficient, say so—do not invent edges.

Graphify 0.9.98+ preserves weaker evidence from collapsed same-relation edges in `also_seen`; do not treat the surviving edge's stronger tag as the only evidence or discard the alternatives. Path confidence uses the weakest evidence across each hop's parallel relations and `also_seen`, ordered by confidence tier then score, not an average or probability of correctness. From 0.9.99, equal-length routes select the one with the weakest such confidence; retain the reported tie count and weakest-hop qualification when explaining it. Missing/non-finite scores do not justify inventing a numeric confidence. Older stored graphs may lack these fields; absence is not proof of strong evidence.

A “no path” result is not a tool failure. Do not substitute an undirected BFS/DFS neighborhood as proof of a directed path; label exploratory connectivity explicitly.

If a tool is hidden, activate its exact name through `capability`. If no graph is available, use current source and notes instead of building one.
