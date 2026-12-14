# Query, Path, Explain

Load this when the user asks a question against an existing graph, or runs `/graphify path` or `/graphify explain`. The core skill's "Query, Path, Explain" stub points here.

Use the MCP tools directly. Each call reads existing graph data only: `graphify-out/graph.json` in the selected checkout and the canonical `~/Vault/graphify-out/vault-graph.json`. If both exist, a temporary combined view is used for that call only. No other repository contributes. For a particular checkout pass its absolute `project_path`; for Vault alone pass `project_path: "/home/user/Vault"`. A graphless checkout contributes no code. Missing graph data is not permission to build it.

- `mcp__graphify__query_graph` - broad context / BFS-style "what is X connected to"
- `mcp__graphify__shortest_path` - trace a directed chain between two named concepts; Graphify 0.9.34+ respects edge direction by default, so set `undirected=true` only when the user explicitly wants an orientation-agnostic path
- `mcp__graphify__get_node`, `mcp__graphify__get_neighbors` - node details and immediate edges
- `mcp__graphify__get_community`, `mcp__graphify__god_nodes` - community membership and hubs

Answer using **only** what the tool output contains. Quote `source_location` when citing a specific fact. If the graph lacks enough information, say so - do not hallucinate edges.

Graphify 0.9.98+ preserves weaker evidence from collapsed same-relation edges in `also_seen`; do not treat the surviving edge's stronger tag as the only evidence or discard the alternatives. Path confidence uses the weakest evidence across each hop's parallel relations and `also_seen`, ordered by confidence tier then score, not an average or probability of correctness. From 0.9.99, equal-length routes select the one with the weakest such confidence; retain the reported tie count and weakest-hop qualification when explaining it. Missing/non-finite scores do not justify inventing a numeric confidence. Older stored graphs may lack these fields; absence is not proof of strong evidence.

For a path, explain each hop and why it matters. For an explanation, describe the node and its connections, citing source locations. Do not save questions, answers, feedback or lessons. Never trigger a refresh or install a watcher.

If MCP is unavailable, query an existing file explicitly, for example `GRAPHIFY_QUERY_LOG_DISABLE=1 nice -n 19 graphify query "<question>" --graph graphify-out/graph.json`. For Vault use `--graph /home/user/Vault/graphify-out/vault-graph.json`. Do not publish or combine files yourself.
