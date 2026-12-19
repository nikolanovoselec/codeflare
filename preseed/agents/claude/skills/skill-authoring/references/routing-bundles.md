# Bundle and orchestrate

1. Group cases by the next decision and information required. Give each procedure one owner. Use the [router template](../templates/router.md) for the entry and [module template](../templates/module.md) for each distinct procedure.
2. Prefer private relative references. Use a hidden sibling skill only for a procedure reused across owners or with its own invocation contract. A new search result needs an independently valid user intent and complete entry checks. Preserve explicit-only roots. Do not add a second registry.
3. Route using observable facts, not broad keywords. Prefer a specific match; ask one discriminating question if ambiguity changes scope or safety. No match means stop or name the better owner. For mixed work, select only required branches in dependency order. Read shared guidance once.
4. For ordered phases the root owns prerequisites, required transitions, cancellation and completion. Each phase returns evidence, not permission to skip ahead. On resume validate the last receipt against the current target; reconcile uncertain effects before continuing. Never hide a mandatory check in an optional path. Recheck authority at each independently reachable action.
5. Walk each route from its effective entry per mode and agent. Resolve links from the containing file. Reject broken or out-of-scope targets, cycles, dead modules, duplicate ownership, missing prerequisites and helpers exposed by accident. Confirm a direct helper call without its required evidence stops safely.

Example: “Show review help” exits in the router. “Review this diff” first resolves scope, then dispatches only approved lanes. A deep-only phase needs the deep flag. Triage requires every required result, even if an earlier phase is already in context.
