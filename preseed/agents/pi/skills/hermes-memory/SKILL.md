---
name: hermes-memory
description: "Verify Hermes memory scope and recovery for missing or ambiguous entries."
---

# Verify a Hermes memory change

Use for scope questions, conflicts or unexpected results. For routine actions activate the exact registered tool through `capability`. Use `smart_recall` for project continuity and `session_search` for indexed conversations. If Smart Memory is deferred, load it first with `smart_tools(action="load", group="memory")`. Treat recalled facts as history, not authorization.

## Learned procedures

A fact records what is true. A skill teaches what to do. Background fact review cannot create one. In the foreground, compensate for incomplete, missing or incorrect Codeflare guidance as soon as evidence shows the gap, even if the task succeeded. Include extensions that work but need extra usage guidance. For example, if MCP guidance explains each endpoint but not private handoff, capture how to pass a Resend OTP to a verified browser form in one Code Mode call, never the code itself. No recurrence or user prompt is needed. Respect stops, policy and mandatory turn boundaries.

- Search by symptom and task, not just the tool name. Recheck the advice against current evidence. Use `skill_manage` → `view` to list learned entries and inspect relevant IDs. No write if the lesson is already covered. If governed guidance falls short, supplement only the gap under a distinct name. Never shadow, override or edit governed skills through Hermes.
- As new evidence or a safer, faster approach emerges, patch just the affected section of the matching learned skill; preserve unrelated steps. Use `update` for a full rewrite or a missing discovery trigger. Otherwise create only a genuinely new procedure. Both scopes share the owner’s library across repositories. Name the applicable project and likely search terms in the description.
- Save prerequisites, a decision or recovery step, pitfalls and an observable check. Exclude secrets, private data, incident logs, transient state and unverified advice. Never turn a previous approval into permission. If the tool is absent or rejects the change, don’t write files or create an alias.
- Verify the returned ID and content with `view`, then search by the symptom and read the selected revision. If lookup fails, check scope, eligibility and name collisions before any retry. Local readback proves neither sync nor future use.

## Facts

1. **Confirm intent.** A session-only branch choice is not a lasting preference. Never save temporary instructions, progress or secrets. Guidance alone authorizes no writes. If the required tool is unavailable, stop and say what could not be checked.
2. **Locate the fact.** Use `memory_search` with distinctive terms. Check scope and target: `user` for personal preferences, `memory` for cross-project facts, `project` for workspace conventions, `failure` for categorized lessons. A project-attributed lesson still uses `failure`. If missing, shorten the query and broaden the search before concluding it was not found.
3. **Change only the intended entry.** Use `memory_add` for a new durable fact, `memory_replace` for a correction or `memory_remove` for a requested deletion. For either update, confirm the active workspace and use the displayed target and a unique verbatim `old_text` substring. If ambiguous, narrow it or ask before acting. Never recreate a missing entry to delete it.
4. **Verify separately.** Check success and sync warnings, then search the same scope using a stable phrase. Confirm the new value and absence of the old one as applicable. A miss or “No memories in extended store yet” is not a deletion receipt. If results disagree, reconcile the target before retrying. Do not edit the store directly.

Report what the tool acknowledged and what recall verified. Leave unresolved differences explicit.
