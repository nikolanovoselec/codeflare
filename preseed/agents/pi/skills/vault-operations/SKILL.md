---
name: vault-operations
description: "Operate the persistent /home/user/Vault layout, sync, and graph safely."
version: 1.0.0
disable-model-invocation: true
---

# Vault Operations

`/home/user/Vault/` is the persistent, user-curatable note store, synced session-to-session via rclone bisync to R2.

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
├── graphify-out/     <- DERIVED: updated by semantic Vault extraction; never hand-edit
└── .silverbullet/    <- EDITOR CONFIG: SilverBullet maintains it
```

## Reading

Use Pi's native Graphify tools only for requested graph queries. Only semantic Vault extraction updates the Vault graph; query results never do. Otherwise read the Vault directly. For session-memory lookup, search current `Raw/Sessions/*.md` capture files first (excluding `Archive.md`), then search `Raw/Sessions/Archive.md` only when the hot files do not answer the question.

## Writing (who writes where)

| Path | Who writes | When |
|---|---|---|
| `Raw/Sessions/<capture>.md` | Capture agent only | Triggered every 20 real user prompts and for an uncaptured tail on session resume. Never hand-edit or delete. |
| `Raw/Sessions/Archive.md` | Image-owned compactor only | Deterministic cold-capture archive. Agents may read it after hot files, but never edit or replace it. |
| `Inbox/<YYYY-MM-DD>/*` | User via SilverBullet | Quick Note + attachments land in same date folder. |
| `Journal/*` | User via SilverBullet | Journal: Today lands here. |
| `Notes/**/*.md` | User (primarily) | If user asks to file a note, write here. Use `[[wikilinks]]` for concepts. |
| `Raw/Pasted/*` | Optional manual user archive | NOT the SB drag-drop target. Don't generate files here from agent code. |
| `graphify-out/` | semantic Vault extraction only | Derived data. Never write directly. |
| `.silverbullet/` | The editor only | Touch only when debugging SB itself. |

## Wikilink convention

- Wrap **concepts** in `[[wikilinks]]` (e.g. `[[VaultMonitorDaemon]]`). The vault-extract agent emits each as a concept node with `source_file: null`.
- Dedup is **exact-string label match** (case-sensitive). `[[VaultMonitorDaemon]]` does NOT auto-link to snake_case `vault_monitor_daemon`. Fuzzy matching would create cross-repo noise; choose PascalCase concept names you actively want unified.
- Keep **file paths**, **code symbols**, and **issue/PR refs** as prose — they namespace per-project.

## Hard rules (NEVER)

- **Never `rm` from the vault.** User-curated content and capture history are sacred; if you think a file is wrong, ask.
- **Never edit or delete individual `Raw/Sessions/` captures.** Only the capture pipeline creates them; only the verified image compactor removes exact archived sources.
- **Never edit, replace, or regenerate `Raw/Sessions/Archive.md`.** It is deterministic image-owned output.
- **Never write into `graphify-out/`.** Semantic Vault extraction owns it.
- **Never `cd` into the vault and `git init`.** Vault syncs via rclone bisync, not git. Adding `.git/` confuses the graphify-active-repo hook + bisync filters.

## Pi extraction and recovery

The Pi root checks content hashes at the memory cadence, freezes the changed paths and stages the manifest. Follow its exact `vault-extract` request. Do not start a shell monitor, delete a marker or launch a second worker yourself.

The first evidence call checks the saved graph before reading nonempty inputs. To diagnose missing attribution without merging, run only the read-only audit:

```bash
nice -n 19 python3 -IBS /home/user/.pi/agent/scripts/merge-vault-graph.py --audit /home/user/Vault/graphify-out/vault-graph.json
```

`python3 -IBS` is for standard-library audit and preview only. The **merge** requires uv’s installed `/root/.local/share/uv/tools/graphifyy/bin/python -IB` for NetworkX and Graphify. System `python3` and generic `uv run python` do not select this tool environment. `-S` hides its site-packages. Use the absolute, symlink-free path above: the writer treats the graph's grandparent as the Vault. Only the semantic worker merges, at nice 19 under `/run/codeflare/locks/graphify-global.lock`.

A failed audit reports counts and sample IDs, not a repair authorization. Only concepts can lack a source. Even an edge between two concepts needs evidence. Never hand-edit the graph or infer a source from an ID. The verifier filters stale citations; only the locked merger can retire unsupported legacy records. If a review question lacks support, report it without publishing. See the [recovery runbook](../graphify/references/vault-extraction-runbook.md).

A consumed page receipt and a `.work` file do not prove a merge. After failure or turn exhaustion, only the root can request another attempt. Use its exact `VAULT_ATTEMPT_ID` for fresh evidence, work and receipt. Retry cleanup removes abandoned pages before the audit. Never rename abandoned work or promote a pending manifest. Respect stops and cancellations. After six failed calls, uncommitted changes remain eligible at the next normal hash check.

## Worker proxy boundary

SilverBullet inside the container is reachable from the codeflare UI via `/api/vault/:sid/`. Auth + rate-limit happens at the Worker; SB itself binds to localhost only. Do not try to expose port 3030 directly — the auth boundary is the Worker route.
