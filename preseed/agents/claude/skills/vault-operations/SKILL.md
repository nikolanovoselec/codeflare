---
name: vault-operations
description: Operational knowledge for working with /home/user/Vault/ - the persistent user-curated note store. Layout, who-writes-where, wikilink convention, hard rules. Invoked when the agent touches vault files or the user references vault contents.
version: 1.0.0
---

# Vault Operations

`/home/user/Vault/` is the persistent, user-curatable note store, synced session-to-session via rclone bisync to R2. Only semantic extraction of new or changed Vault files updates `graphify-out/vault-graph.json`. Queries are read-only.

## Layout

```
Vault/
├── Index.md          <- PRESEED: codeflare dashboard (overwrite each boot)
├── README.md         <- PRESEED: vault user guide (overwrite each boot)
├── CONFIG.md         <- PRESEED: SilverBullet #meta config page (overwrite each boot)
├── STYLES.md         <- PRESEED: codeflare editor theme (overwrite each boot)
├── Raw/
│   ├── Sessions/     <- MACHINE-OWNED: hot capture files plus deterministic Archive.md
│   └── Pasted/       <- USER-OWNED, OPTIONAL: manual archive only; NOT the SB drag-drop target
├── Notes/            <- USER-OWNED: curated prose; SB attachments land next to the note
├── Inbox/            <- USER-OWNED: SB Quick Note lands under Inbox/YYYY-MM-DD/
├── Journal/          <- USER-OWNED: SB "Journal: Today" lands here
├── Library/Codeflare <- PRESEED: bundled SB plugs (pdf, treeview, github, graph)
├── graphify-out/     <- DERIVED: Vault semantic extraction only; never hand-edit
└── .silverbullet/    <- EDITOR CONFIG: SilverBullet maintains it
```

## Reading

Read the relevant notes directly. Only when the user requests Graphify, use `query_graph` for free text or `get_node` for a known concept. For session-memory lookup, search current `Raw/Sessions/*.md` capture files first (excluding `Archive.md`), then search `Raw/Sessions/Archive.md` only when the hot files do not answer the question.

## Writing (who writes where)

| Path | Who writes | When |
|---|---|---|
| `Raw/Sessions/<capture>.md` | Capture agent only | Triggered every 20 real user prompts and for an uncaptured tail on session resume. Never hand-edit or delete. |
| `Raw/Sessions/Archive.md` | Image-owned compactor only | Deterministic cold-capture archive. Agents may read it after hot files, but never edit or replace it. |
| `Inbox/<YYYY-MM-DD>/*` | User via SilverBullet | Quick Note + attachments land in same date folder. |
| `Journal/*` | User via SilverBullet | Journal: Today lands here. |
| `Notes/**/*.md` | User (primarily) | If user asks to file a note, write here. Use `[[wikilinks]]` for concepts. |
| `Raw/Pasted/*` | Optional manual user archive | NOT the SB drag-drop target. Don't generate files here from agent code. |
| `graphify-out/` | Vault semantic extraction only | Never write directly. |
| `.silverbullet/` | The editor only | Touch only when debugging SB itself. |

## Wikilink convention

- Wrap **concepts** in `[[wikilinks]]` (e.g. `[[VaultMonitorDaemon]]`) to identify relationships across notes.
- Use consistent, case-sensitive concept names across notes.
- Keep **file paths**, **code symbols**, and **issue/PR refs** as prose — they namespace per-project.

## Hard rules (NEVER)

- **Never `rm` from the vault.** User-curated content and capture history are sacred; if you think a file is wrong, ask.
- **Never edit or delete individual `Raw/Sessions/` captures.** Only the capture pipeline creates them; only the verified image compactor removes exact archived sources.
- **Never edit, replace, or regenerate `Raw/Sessions/Archive.md`.** It is deterministic image-owned output.
- **Never write into `graphify-out/`.** Do not run repository graph builds against the Vault.
- **Never `cd` into the vault and `git init`.** Vault syncs via rclone bisync, not git. Adding `.git/` confuses the graphify-active-repo hook + bisync filters.

## Vault-monitor hook

`memory-capture.sh` content-hash checks Vault on every resumed-tail capture and each crossed 20-real-user-prompt epoch. It writes a marker only when content changed. `vault-monitor-hook.sh` exits silently without that marker; when it emits `additionalContext`, spawn the background vault-extract agent per the directive. The agent's first step deletes the marker (dedup gate).

## Worker proxy boundary

SilverBullet inside the container is reachable from the codeflare UI via `/api/vault/:sid/`. Auth + rate-limit happens at the Worker; SB itself binds to localhost only. Do not try to expose port 3030 directly — the auth boundary is the Worker route.
