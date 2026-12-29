<a id="vault"></a>
# Vault & Memory

Persistent user notes, advanced-mode conversation memory, semantic Vault extraction, and the SilverBullet editor. Conversation lifecycle remains specified in [Memory](../../sdd/spec/memory.md); path ownership, user-edit extraction, graph lifecycle, and editor behavior remain specified in [Vault](../../sdd/spec/vault.md).

**Audience:** Developers

**Owns:** Vault path ownership, capture, semantic extraction, graph query scope, SilverBullet user/runtime behavior, and initialization tiers. **Does not own:** HTTP envelopes, authentication controls, bisync algorithms, or agent-manifest delivery.

---

## Contents

- [Data Model and Boundaries](#data-model-and-boundaries)
- [Capture and Edit Flows](#capture-and-edit-flows)
- [Graph Sources and Read-Only Queries](#graph-publication-and-merge-req-vault-004)
- [Editor and Proxy Contract](#editor-and-proxy-contract-req-vault-005)
- [Encryption and IDB Lifecycle](#encryption-and-idb-lifecycle-req-vault-008-req-vault-024-req-vault-015-req-vault-021-req-vault-023)
- [Persistence and Finalization](#persistence-and-finalization-req-vault-006)
- [Bootstrap and Seed Integration](#bootstrap-and-seed-integration-req-vault-007)
- [Attachments and Ingestion](#attachments-and-ingestion)
- [Memory Capture System](#memory-capture-system)
- [Failure Diagnosis and Recovery](#failure-diagnosis-and-recovery)
- [Requirement and Source Map](#requirement-and-source-map)
- [Vault manual qualification](#vault-manual-qualification)
- [Related Documentation](#related-documentation)

---

## Data Model and Boundaries

<a id="overview-req-vault-001"></a>
### Overview (REQ-VAULT-001)

The vault lives at `/home/user/Vault/` inside every advanced-mode session container. It is rclone-bisynced to R2 alongside the rest of `/home/user/`, so admitted, nonexcluded files become available on a later session after successful sync. Derived output is excluded, and Stop is not unconditional persistence proof; see the [failed/timed-out drain warning](#persistence-and-finalization-req-vault-006).

Vault content and graph ownership are separate:

- **Stock Pi Hermes** maintains user facts, global knowledge/lessons and one shared workspace under `Memory/`; its searchable SQLite state is disposable and excluded from sync. It does not replace the historical capture/graph owners below.
- The **capture agent** appends a markdown file to `Raw/Sessions/` every 20 real user prompts and captures any durable uncaptured tail on the first prompt after resume.
- The **image-owned compactor** folds cold capture files into deterministic `Raw/Sessions/Archive.md`; it is not an agent ([REQ-MEM-023](../../sdd/spec/memory.md#req-mem-023-cold-session-captures-compact-without-losing-memory)). <!-- @impl: scripts/compact-session-captures.mjs::buildSessionArchive -->
- **The user** edits notes via SilverBullet or any tool that writes under `Notes/`, `References/`, `Inbox/`, or `Journal/`. Attachments land next to the referencing note; `Raw/Pasted/` remains an optional hand-organised archive.
- **Semantic extraction** alone writes the cumulative Vault graph from new or changed files, including individual session captures. It never writes the repository graph.

Pi checks Vault content hashes at the existing memory-counter trigger, including resumed or rebased history; the same batch arms size-eligible trimming. Claude retains resumed-tail and crossed twenty-prompt epoch checks. Changed content signals one bounded background extraction; unchanged content is a no-op, and no polling extraction daemon runs. Explicit Graphify queries read the available [graph sources](#graph-publication-and-merge-req-vault-004); current source outranks stale graph evidence.

### Uploads and Temporary folders

Two persistent sibling directories are created alongside the vault on every boot by `init_user_vault()`:

- **`/home/user/Uploads/`** -- drop zone for files that need to survive session restart and be visible from every device.
- **`/home/user/Temporary/`** -- persistent scratch space with the same bisync and panel treatment.

Uploads and Temporary admission (`+ Uploads/**`, `+ Temporary/**`) follows common transient and `graphify-out` exclusions in first-match order. Only Vault’s specific durable graph/manifest exceptions precede its graph-output exclusion; the trays do not override those exclusions. Admitted files appear in the R2 storage panel.

### Storage panel special folders (REQ-VAULT-001)

The R2 storage browser surfaces four directories as "special folders" at the bucket root. Vault, Uploads, and Temporary appear unconditionally; Workspace appears only when the workspace-sync preference is enabled. Each entry shows an info icon that reveals a tooltip:

| Folder | Display path | Gated? |
|---|---|---|
| Workspace | `~/Workspace` | Only when workspace-sync preference is enabled |
| Vault | `~/Vault` | Always shown |
| Uploads | `~/Uploads` | Always shown |
| Temporary | `~/Temporary` | Always shown |

The table shows [Storage panel paths](../../web-ui/src/lib/special-folders.ts), not proof that a local directory exists. The actual workspace is `/home/user/workspace` ([container setup](../../entrypoint.sh#L142)).

“Workspace” is a UI label; the Linux directory is case-sensitive `/home/user/workspace`. Existing special-folder prefix/alias mappings are display mappings, not filesystem aliases. The tooltip shows the folder's purpose and mapped path.

### Directory Layout

Inside the container, three sibling directories live under `/home/user/` alongside the workspace:

<!-- doc-allow-element: AD54 vault tree needs the full directory map -->
```
/home/user/
|-- workspace/         <- active project (workspace-sync gated)
|-- Vault/             <- vault (always bisynced in advanced mode)
|   |-- Index.md           <- SEED-IF-MISSING: Codeflare dashboard (seeded once; editor normalizes + owns it)
|   |-- README.md          <- PRESEED-MANAGED: vault user guide (overwritten each boot)
|   |-- CONFIG.md          <- PRESEED-MANAGED: SilverBullet #meta config page (overwritten each boot)
|   |-- STYLES.md          <- PRESEED-MANAGED: Codeflare editor theme (overwritten each boot)
|   |-- Memory/            <- PI FACTS: canonical user/global/lesson and shared-workspace Markdown
|   |-- Raw/
|   |   |-- Sessions/      <- AGENT-OWNED: one .md per 20-prompt or resumed-tail capture
|   |   |-- Pasted/        <- USER-OWNED: image/PDF drops from SilverBullet
|   |   `-- Graphs/        <- USER-EDITABLE: Vault Graph.md (seeded once, never overwritten); describes graph queries and optional HTML export
|   |-- Notes/             <- USER-OWNED: durable notes saved by note-capture flows
|   |-- References/        <- USER-OWNED: reference material and source notes
|   |-- Inbox/             <- USER-OWNED: SB "Quick Note" target
|   |-- Journal/           <- USER-OWNED: SB "Journal: Today" target
|   |-- graphify-out/      <- MACHINE-OWNED: cumulative graph + committed manifest; other output is derived
|   |-- Library/
|   |   `-- Codeflare/     <- CODEFLARE-MANAGED: preseeded SilverBullet plugs
|   `-- .silverbullet/     <- EDITOR CONFIG: SilverBullet config + plug cache
|-- Uploads/           <- persistent drop zone for files (always bisynced)
`-- Temporary/         <- persistent scratch space (always bisynced)
```

`Memory/`, `Raw/`, `Notes/`, `References/`, and `graphify-out/` are where content lives. `Notes/` and `References/` are the user-facing priority areas promoted on the SilverBullet dashboard; `graphify-out/` is updated by the vault-extract agent after an eligible resumed-session or crossed 20-prompt hash check finds changed content. `.silverbullet/` is owned by the editor. `Library/Codeflare/` holds the plug files managed by Codeflare (pdf, treeview, github, graph) -- see [Preseed Integration](#preseed-integration-req-vault-007).

Generated and machine-owned paths are hidden from the SilverBullet client listing/sync ([REQ-VAULT-015](../../sdd/spec/vault.md#req-vault-015-vault-idb-lifecycle-and-listing-filters) AC1). Generated `Raw/Graphs/*.html` visualisations stay fetchable by direct link but are removed from the listing so the object index does not try to treat multi-MB HTML graph artifacts as documents. Machine-owned session-capture memory under `Raw/Sessions/` (written by the capture pipeline every 20 real user prompts and on resumed tails) is likewise hidden so IndexedDB does not churn on logs the user never opens, and client mutations to those hidden paths are rejected so a transitioning client cannot delete the on-disk memory.

The root `Memory/` tree is private to the agent runtime: both listings and direct browser file requests exclude it, including stale requests for SQLite sidecars. After the updated service worker activates, encrypted copies synced by an older worker are not listed, served, or reconciled. This does not clear the browser database. Agent recall still uses the on-disk files. Workspace backup retains eligible durable Markdown, not the live SQLite database or its sidecars. See [REQ-VAULT-015 AC4–AC5](../../sdd/spec/vault.md#req-vault-015-vault-idb-lifecycle-and-listing-filters).

**Codeflare-authoritative vs user-editable.** Three root pages (`README.md`, `CONFIG.md`, `STYLES.md`) are codeflare-authoritative: `init_user_vault()` overwrites them on every boot from `/opt/silverbullet-preseed/`, gated so identical files are not rewritten. Hand-editing them inside SilverBullet is futile - changes are silently reverted on the next session start.

`Index.md` also ships from preseed but is seeded create-if-missing, not force-overwritten: the SilverBullet editor normalizes and autosaves the dashboard on open, so a boot-time revert fought the client save into a perpetual `Index.conflicted:*.md` sync conflict (see [Vault initialization tiers](#vault-initialization-tiers-req-vault-001-ac3--req-vault-010-ac1ac4ac5)); once seeded it is editor-owned. User content lives in `Notes/`, `References/`, `Inbox/`, `Journal/`, and `Raw/Pasted/`, which boot-time initialization never overwrites. `Raw/Sessions/` is machine-owned conversation memory: capture workers create individual notes and only the image-owned compactor may archive unchanged cold captures. SilverBullet hides that subtree and rejects client mutations to it.

**Hidden-root constraint (see [AD54](../decisions/README.md#ad54-vault-directory-must-use-a-non-hidden-basename)):** The vault directory must use a non-hidden basename. SilverBullet's disk walker (`server/disk_space_primitives.go` `FetchFileList`) aborts the directory walk when the root basename begins with `.`, returning an empty file listing even when notes are present on disk. This is why the path is `/home/user/Vault/`, not `/home/user/.user_vault/`.

## Capture and Edit Flows

<a id="capture-path-req-vault-002"></a>
### Capture Path (REQ-VAULT-002)

For [REQ-MEM-001](../../sdd/spec/memory.md#req-mem-001-conversation-context-automatically-captured-to-vault) AC1, Claude's user-visible capture notice is the hook's `systemMessage`. The hook does not ask the main model to spawn capture. Launch alone does not advance the successful capture counter (AC6).

On Claude, the `memory-capture.sh` UserPromptSubmit hook fires every 20 real user messages and immediately on the first prompt with an uncaptured resumed-session tail. It writes a `.vars` carrier naming only the uncaptured window and capture file, then launches `run-memory-capture.sh` detached. The main session spends nothing: it does not dispatch a subagent, wait, or read the result. The runner prefilters the transcript slice, builds one self-contained request, and runs the capture as a headless `claude -p` bounded to six turns, with fidelity selected by `CODEFLARE_MEMORY_MODEL` (default `sonnet`) per [AD58](../decisions/README.md#ad58-sonnet-for-memory-capture-with-prefilter-and-scratchpad) and [AD124](../decisions/README.md#ad124-bounded-re-delivery-replaces-the-memory-capture-hard-block). That capture runs `memory-agent-prompt.md` end to end:

1. Receives the marker-framed transcript inline in `CAPTURE_REQUEST`; no carrier, transcript path, or chunk directory must be opened. This avoids truncated persistent tool results and repeated input paging.
2. Processes that inline transcript once.
3. Identifies decisions, observations, references, and a short topic phrase.
4. Writes `/home/user/Vault/Raw/Sessions/{ISO_TS}-{SID_SHORT}.md` using the YAML-frontmatter template (session id, captured-at, captured-from-range, then Context / Decisions / Observations / References sections).
5. Returns to the runner. `publish-memory-capture.sh` verifies the named Markdown file before advancing the capture counter and removing the `.vars` retry state. Its per-session commit lock is independent of the graph writer lock.

Pi also writes just the request-owned Markdown note. The root requires the matching native completion and a nonempty regular file at the requested path. Neither runtime reads a graph or creates a graph chunk during capture. A later eligible content-hash scan picks up the new note for semantic extraction, independently of capture progress ([REQ-MEM-017](../../sdd/spec/memory.md#req-mem-017-session-memory-graph-identity-is-deterministic)).

#### Daily session capture compaction (REQ-MEM-023, REQ-VAULT-032)

Once the workspace is ready to open and a natural bisync cycle succeeds, the image-owned compactor is eligible once per UTC day per container-local completion stamp. An unsuccessful archive transfer remains unstamped and can retry after a later qualifying sync. A successful archive transfer can still stamp the day when Hermes memory persistence is incomplete. <!-- @impl: entrypoint.sh::run_vault_session_compaction_after_sync --> <!-- @impl: entrypoint.sh::run_daily_vault_session_compaction -->

The daily compactor archives recognized captures strictly older than 48 hours at preparation. Filename offsets are honored; unzoned timestamps use UTC. File modification times do not affect retention. Exact-boundary, newer and unrecognized names stay separate. `Raw/Sessions/Archive.md` retains stable filename date and name ordering. Repeating the same inputs produces the same archive without duplicate source records. <!-- @impl: scripts/compact-session-captures.mjs::selectColdCaptures --> <!-- @impl: scripts/compact-session-captures.mjs::buildSessionArchive --> <!-- @impl: scripts/compact-session-captures.mjs::prepareArchive -->

The archive is machine-owned and read-only to agents. Retrieval searches current individual files first and uses `Archive.md` only as fallback; capture workers never target it, and interactive agents never edit it or delete source captures. The compactor changes storage shape, not meaning: semantic summarization, relevance pruning, and graph evidence deletion remain out of scope.

After preparing the archive, the compactor deletes only recorded sources whose bytes still match its manifest. One bisync transfers the archive and source deletions. Archiving never inspects a graph, relocates provenance or queues graph work. <!-- @impl: entrypoint.sh::run_daily_vault_session_compaction -->

Pi freezes removed capture names and hashes when the archive exists. Under the writer lock, the merger uses the compactor’s parser to verify entries without summarizing the archive. Only a matching frozen name and hash redirect evidence to `Archive.md` at `archive:<original filename>`. If the source and archive entry are both absent, Pi removes stale evidence. A conflicting hash blocks publication and manifest promotion. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::nextVaultBatch --> <!-- @impl: preseed/agents/pi/scripts/merge-vault-graph.py::relocate_captures -->

In capture notes, use `[[wikilinks]]` for reusable concepts. Keep file paths, code symbols and PR references as prose.

### User-edit Path (REQ-VAULT-003)

Implements [REQ-MEM-009](../../sdd/spec/memory.md#req-mem-009-vault-graph-accumulates-monotonically-across-extractions) (preservation of supported graph evidence).

Vault extraction is prompt-cadenced rather than polled. Pi shares memory’s successful-progress counter and prefix rebase handling for capture, Vault checks and size-eligible trimming; pending jobs keep their independent delivery guards. Claude retains resumed-tail and crossed twenty-prompt epoch checks. A successful scan (including no changes) advances Claude's cadence counter. So does a skipped scan when the scanner or Vault is absent or an extraction marker is pending. A scanner error leaves the counter unchanged so the next real prompt can retry. A skipped scan is not evidence of unchanged content. <!-- @impl: preseed/agents/claude/plugins/codeflare-memory/scripts/memory-capture.sh::arm_vault_check --> Change detection remains a **content-hash manifest**, not a file mtime ([AD94](../decisions/README.md#ad94-content-hash-manifest-for-vault-extract-change-detection-mtime-is-reset-by-the-r2-restore)): the boot R2 restore rewrites every vault file's mtime to download-time, so mtime detection would re-extract unchanged content. The state:

| File | Written by | Used by |
|---|---|---|
| `graphify-out/vault-extract-manifest.json` | Claude vault-extract agent or Pi root finalizer, ONLY on exact success | Durable `{path→sha256}` high-water mark (R2-synced, survives restart) |
| `vault-extract.last` | Claude agent or Pi root finalizer, ONLY on success | Ephemeral dedup timestamp (NOT detection) |
| `vault-extract.vars` | Claude memory hook, when an eligible hash check finds changes | Trigger for `vault-monitor-hook.sh` |

If extraction fails mid-flight on the Claude path, the manifest is not committed; bounded delivery or a later eligible prompt-cadenced hash check rediscovers the same files. Pi preserves the same success-only high-water invariant through staged root-owned promotion (see Pi transactional delivery below). `vault-monitor-hook.sh` retains its stale-marker and in-flight guards so an interrupted or overlapping prompt cannot dispatch duplicate work.

The in-flight sentinel's TTL is 30 minutes. While a fresh sentinel exists, another prompt does not dispatch overlapping work. A genuinely interrupted run becomes retryable at a later eligible prompt-cadenced check after the bound; failed work never advances committed high-water state.

Both runtimes skip file and directory symlinks, including contained, outside and dangling links; outside targets never acquire Vault provenance through a link.

Both runtimes prune the root `Memory/` tree before hashing, including Hermes recovery files and any hand-written notes stored there. This extraction filter does not change Hermes recall, eligible Markdown backup, or existing graph entries. The separate [editor boundary](#directory-layout) excludes root `Memory/` from browser sync. Nested `Notes/Memory/` and sibling `Memory-*` paths stay eligible, subject to the other exclusions. Literal Linux backslashes are preserved, not treated as path separators. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::VAULT_GENERATED_PREFIXES --> <!-- @impl: preseed/agents/claude/plugins/codeflare-vault/scripts/vault-manifest.py::_excluded -->

Both scanners include individual, non-hidden `Raw/Sessions/*.md` captures. They exclude `Raw/Sessions/Archive.md`, nested paths and temporary files there, plus `Raw/Graphs/`, `graphify-out/`, `Library/Codeflare/` and `.silverbullet/`. A generated graph or archive cannot trigger extraction of itself. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::VAULT_GENERATED_PREFIXES --> <!-- @impl: preseed/agents/claude/plugins/codeflare-vault/scripts/vault-manifest.py::_excluded -->

Both scanners also exclude the three always-managed root pages (`CONFIG.md`, `README.md`, `STYLES.md`) and the create-if-missing dashboard `Index.md`. `init_user_vault()` overwrites only the managed three; `Index.md` becomes editor-owned after first seed. The by-name exclusion keeps these product-supplied roots from counting as user-edit extraction input ([REQ-VAULT-010](../../sdd/spec/vault.md#req-vault-010-codeflare-authoritative-files-preseeded-into-the-vault-on-every-boot) AC1).

On the first durable initialization of a newly created vault, `init_user_vault()` baselines the manifest from current content, then writes `graphify-out/vault-extract-initialized`; the first prompt-cadenced check therefore finds nothing. An existing or restored vault without that marker is a migration, not a first initialization: init writes the marker but never baselines current content. If its manifest is absent, or later goes missing after initialization, all eligible files remain full-delta candidates. On ordinary later boots the manifest is restored from R2 and never re-baselined, so prior-session unextracted edits are still detected.

`vault-monitor-hook.sh` is the UserPromptSubmit hook for the user-edit path. It exits 0 immediately when `vault-extract.vars` is absent (~99% of prompts), keeping token cost at zero on idle. When the marker is present it emits `additionalContext` instructing the main agent to dispatch the **vault-extract** named subagent (Task tool with `subagent_type="vault-extract"`). The subagent's frontmatter (`preseed/agents/claude/agents/vault-extract.md`) pins `model: sonnet` per [AD58](../decisions/README.md#ad58-sonnet-for-memory-capture-with-prefilter-and-scratchpad); the hook directive instructs the main agent not to pass a model override.

**Claude semantic extraction** ([REQ-MEM-009](../../sdd/spec/memory.md#req-mem-009-vault-graph-accumulates-monotonically-across-extractions)):

1. Claim the trigger by removing `vault-extract.vars`. Run `vault-manifest.py snapshot` to freeze hashes and list only new or changed files.
2. Read those files as untrusted evidence. Produce canonical nodes, edges and hyperedges, including a document node for every changed path. A successful empty scan needs only cleanup, not a graph operation.
3. For complete nonempty work, run `vault-manifest.py accept` under the [bounded writer lock](#graph-publication-and-merge-req-vault-004). It checks coverage and provenance, merges into `vault-graph.json`, then commits the frozen hashes. Edits made during extraction remain eligible next time. <!-- @impl: preseed/agents/claude/plugins/codeflare-vault/scripts/vault-manifest.py::accept_extraction -->
4. Refresh `vault-extract.last` only after a successful commit. Remove the snapshot and in-flight sentinel on exit. A scan, extraction, lock or merge failure leaves the prior manifest in place for retry.

**Pi transactional delivery ([REQ-VAULT-027](../../sdd/spec/vault.md#req-vault-027-pi-vault-extraction-delivery-is-visible-and-transactional)).** The root writes the staged manifest and request snapshot before atomically publishing the active request ID. Detection alone never advances the manifest. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::stageVaultRequest --> <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::replaceVaultRequest -->

Only the detecting root can deliver the request. After 30 minutes, another root can replace a stale claim only if delivery is unambiguous. A delivered retry supersedes the prior attempt even if saving its reminder fails. The owner reconciles it from the durable launch; missing history does not authorize a replay ([REQ-VAULT-030](../../sdd/spec/vault.md#req-vault-030-pi-vault-request-delivery-has-one-root-owner)). <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::detectNewVaultRequestWhenNoneExists -->

The owner records one public background request with medium reasoning and seven turns, not a private spawn. It reconstructs attempts from root-session JSONL and sends at most five reminders. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::sendDueExtractionMessages --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::buildPublicExtractionRequest --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionTranscriptFacts -->

On the sixth retryable Vault failure or third consecutive watchdog timeout, the root starts retirement and reports GIVEUP in the same settlement. It does not advance the manifest or immediately launch a replacement. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::sendDueExtractionMessages -->

Only an eligible hash check at resume, transcript rebase or a 20-prompt window can rediscover those changes. Despite the notice, a new edit is neither required nor sufficient ([REQ-VAULT-031](../../sdd/spec/vault.md#req-vault-031-vault-hash-checks-follow-successful-prompt-cadence), [AD148](../decisions/README.md#ad148-memory-and-vault-capture-follow-successful-prompt-cadence)).

Before the first exact public tool call, edits join the same request, even after the initial launch message appears. If delivery is unresolved or the owner’s history lacks the recorded launch, Pi keeps the execution snapshot and staged manifest unchanged until reconciliation. After the first exact call, both stay frozen; edits made during extraction remain outside the promoted manifest and are discovered by the next eligible hash check ([REQ-VAULT-028](../../sdd/spec/vault.md#req-vault-028-vault-edits-remain-isolated-after-extraction-starts)). <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::refreshPendingVaultRequest -->
<!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::finalizeVaultSuccess -->

A Pi request with no edits, deletions or archive candidates is a no-op. Deletions alone require a locked merge and receipt. Even for archive-only work, the latest attempt’s post-merge receipt must match the full frozen map of candidate names and hashes before promotion. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::vaultSuccessQualifies -->

Pi reconciles archive moves before extracting changed notes so graph relocation does not depend on a long semantic response. Note batches target 32,000 bytes and at most four inputs. Regular extraction keeps its original prompt and canonical JSON. Only notes over 32,000 bytes receive compact row instructions; the evidence helper expands them before the usual provenance, schema and document coverage checks. Once fitting changes drain, Pi sends the smallest remaining large file alone. The five-page limit remains authoritative. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::nextVaultBatch -->

Each staged manifest retains old hashes for deferred files and omits new deferred paths. Verified promotion triggers an immediate rescan only if the batch deferred inputs. For nonempty work, exact success requires the latest attempt’s canonical chunk after the locked Vault merge. Failed, timed-out, or incomplete work leaves the committed manifest byte-identical; successful promotion also requires the staged SHA to match. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::finalizeVaultSuccess -->

A crash after rename but before cleanup is accepted idempotently from matching committed bytes. Otherwise, invalid staging after a qualifying completion triggers an immediate full-delta rescan, separate from cadence-gated exhaustion. A new request is created only if a delta remains; an older result cannot promote or clear it. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::finalizeVaultSuccess --> <!-- @impl: preseed/agents/pi/extensions/vault-manifest-fs.ts::promoteVaultManifest -->

Following the [merge contract](../../preseed/agents/pi/prompts/vault-extract-prompt.md#one-bash-call-prepare-and-commit), the Pi worker merges the validated chunk under the bounded lock, then atomically renames it as the attempt’s receipt. The attempt fails if the lock times out or either operation fails ([REQ-VAULT-027 AC4](../../sdd/spec/vault.md#req-vault-027-pi-vault-extraction-delivery-is-visible-and-transactional)).

The root owns the snapshot, active pointer, manifests and marker. Before sweeping private pages or transferring ownership, it removes the snapshot or atomically invalidates it. A delayed worker rechecks the frozen bytes before publishing. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::cleanupVaultRequest --> <!-- @impl: preseed/agents/pi/scripts/vault-extraction-evidence.mjs::runVaultEvidence -->

If both removal and invalidation fail, the root warns and retains ownership for another cleanup attempt. A stopped or exhausted request cannot launch another worker. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::cleanupVaultRequest --> <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::refreshPendingVaultRequest --> <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::sendDueExtractionMessages -->

**Markdown only.** Both scanners include `.md` files anywhere in the eligible Vault tree. There is no folder allowlist. [Attachments](#attachment-cost-caveat-req-vault-011-ac1) are not automatic extraction inputs.

<a id="unified-global-graph-req-vault-004"></a>
<a id="graph-publication-and-merge-req-vault-004"></a>
## Graph Sources and Read-Only Queries (REQ-VAULT-004)

There are exactly two possible sources for a query:

| Source | Writer | Persistence |
|---|---|---|
| `/home/user/Vault/graphify-out/vault-graph.json` | Semantic extraction of new or changed Vault files, including individual captures but not `Archive.md` | Advanced-mode Vault sync |
| `<checkout>/graphify-out/graph.json` | A repository build or refresh explicitly requested by the user | Commit the output to that repository, not to the Vault or a shared store |

Both extraction runtimes use `flock -w 300 /run/codeflare/locks/graphify-global.lock` for the Vault read–merge–replace operation ([REQ-VAULT-014](../../sdd/spec/vault.md#req-vault-014-graphify-active-repo-invariant-and-lock-serialisation)). The filename is historical. The extractor stages the cumulative result privately and atomically replaces the canonical file. There is no global publication, deferred graph queue or second Vault graph. <!-- @impl: preseed/agents/pi/scripts/merge-vault-graph.py::merge_semantic --> <!-- @impl: preseed/agents/claude/plugins/codeflare-vault/scripts/merge-vault-graph.py::merge_semantic -->

Startup, workspace readiness, tool discovery, ordinary tools, prompts, Markdown capture, archiving, clones and repository or branch switches neither probe nor publish graphs. A prompt can trigger a content-hash check and dispatch separate extraction work. A checkout change can update a path hint. Neither operation checks whether a graph exists.

Different captures can reuse a heading ID such as `context`. When the incoming file explicitly contains that heading, the merger gives the conflicting heading a stable ID based on its Vault-relative path and local ID. It updates that file’s incoming links and group members, not the older capture. A link or group from a third file that uses the shared ID without resolving its owner stops publication. The saved graph and manifest remain unchanged. <!-- @impl: preseed/agents/pi/scripts/merge-vault-graph.py::_document_sources --> <!-- @impl: preseed/agents/claude/plugins/codeflare-vault/scripts/vault-manifest.py::accept_extraction -->

### Diagnose missing Vault sources

For [REQ-VAULT-042](../../sdd/spec/vault.md#req-vault-042-recovery-evidence) AC2, start each run from the same disposable graph. Two Markdown documents each directly cite both concepts. The inferred `conceptually_related_to` link between those concepts lacks a source.

Trigger extraction with a changed note in each run. Require a recovery question offering both documents. Page receipts are expected in both runs.

- Give only one document a passage supporting the link. Verify the merged link cites that document.
- Reset the graph and remove the supporting passage. Verify the worker reports unsupported evidence, leaves the graph unchanged and produces no post-merge receipt.

This isolated exercise does not verify Enterprise Integration.

For [REQ-VAULT-038](../../sdd/spec/vault.md#req-vault-038-bounded-pi-vault-extraction-evidence), Pi checks saved provenance in the first evidence call, not on startup or query. A missing graph permits initial extraction.

After validation, retries discard abandoned pages even if missing sources prevent reading new evidence ([REQ-VAULT-038 AC3](../../sdd/spec/vault.md#req-vault-038-bounded-pi-vault-extraction-evidence)). To repeat only the check:

```bash
nice -n 19 python3 -IBS /home/user/.pi/agent/scripts/merge-vault-graph.py --audit /home/user/Vault/graphify-out/vault-graph.json
```

The standard-library audit reports counts and up to four sanitized ID samples per record type. Edges show endpoints. It detects missing attribution, not whether a supplied source is correct.

Only concept nodes may lack a source. Relationships between concepts still require one.

Follow the [Python runtime guidance](../../preseed/agents/pi/skills/graphify/references/vault-extraction-runbook.md#which-python). Use `python3 -IBS` only for standard-library audit and preview. Publish with uv’s installed `/root/.local/share/uv/tools/graphifyy/bin/python -IB`. System Python and generic `uv run python` do not select the tool environment. `-S` hides Graphify and NetworkX even there. The canonical absolute path must be free of symlinks. The merger takes the Vault root from the graph’s grandparent and rechecks provenance after acquiring the writer lock.

### Recover a failed extraction

Recovery belongs to the verifier and locked merger. Record the attempt ID and failure before retrying. Never patch the live graph. See the [worker runbook](../../preseed/agents/pi/skills/graphify/references/vault-extraction-runbook.md) for the page and receipt sequence.

For [REQ-VAULT-042](../../sdd/spec/vault.md#req-vault-042-recovery-evidence), only Markdown mentioning the label can repair a node. Prefer extracted citations. Fall back to inferred citations without changing confidence. Shared witnesses must place both labels within 1,200 characters in either order. The verifier supplies the matching ranges before paging.

The [paged regression](../../host/__tests__/vault-extraction-evidence.test.js) covers 154 node gaps, ten relationship gaps and 18 changed notes. Verify the final audit and refusal to publish if a rejected witness changes. Run only on a fresh disposable fixture.

1. Distinguish the page receipt from the post-merge chunk. Preparation consumes the spool. A `.work` file is never proof of publication. Do not rename it, manufacture a receipt or promote a pending manifest.
2. Pi requests a read-only [recovery preview](../../sdd/spec/vault.md#req-vault-038-bounded-pi-vault-extraction-evidence). A unique direct citation can restore a missing source even on an untyped node. It never changes the node type. <!-- @impl: preseed/agents/pi/scripts/vault-extraction-evidence.mjs::runVaultEvidence -->
3. The worker reads candidate Markdown in the same packet as the changed files. Unchanged candidates are for review only. Excerpts are labeled. Choose a passage supporting the actual relationship, not merely both names. <!-- @impl: preseed/agents/pi/scripts/vault-extraction-evidence.mjs::reviewInputs -->
4. Under lock, recheck the graph and automatic and reviewed witnesses. Newly compacted captures await fresh archive verification. After relocation, prune confirmed deletions and preserve independent observations. Read errors do not prove deletion. <!-- @impl: preseed/agents/pi/scripts/merge-vault-graph.py::read_prior --> <!-- @impl: preseed/agents/pi/scripts/merge-vault-graph.py::prune_missing -->
5. The merger assigns an isolated legacy dotfile document with an empty ID a deterministic path-based ID. It verifies exported evidence before replacement. <!-- @impl: preseed/agents/pi/scripts/merge-vault-graph.py::merge_semantic -->
6. Check `--audit` again after publication. Only the latest exact completed attempt with its post-merge chunk permits manifest promotion. Do not edit the live graph, change node types or drop unrelated history.

The root sets `VAULT_ATTEMPT_ID` to the request UUID, adding `.1` through `.5` on retries. Each attempt has its own pages, work and receipt. Only the first exact call per launch counts, even after reload. Neither a replay nor a late receipt can qualify a retry. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::vaultAttemptId --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionTranscriptFacts -->

If the verifier cannot establish supported options, Pi displays **Vault indexing blocked** with counts and a read-only audit command. Correct the source or verifier without editing graph records. Pi retires the attempt without advancing the manifest. Memory capture continues independently. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::retireBlockedVault -->

After upgrade, earlier missing-source and context pauses receive one fresh check ([REQ-VAULT-040 AC6](../../sdd/spec/vault.md#req-vault-040-unresolved-vault-provenance)). Other pauses, including unsupported worker judgments, remain in force.

The [provenance blocker](../../sdd/spec/vault.md#req-vault-040-unresolved-vault-provenance) survives reloads. If no passage supports a question, the worker reports that separately for human review. Changing the graph or a reviewed candidate reopens delivery. For an unsupported fallback, correcting a tracked higher-priority Markdown source also triggers a retry, even though it was not a review choice. Unrelated edits do not.

If a preview includes private fallback sources and the combined set exceeds 64 distinct paths, only a graph change or explicit recheck reopens delivery. To request another check, run `node ~/.pi/agent/scripts/vault-extraction-evidence.mjs recheck`. The next root check still requires verified evidence. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::registerMemoryVault -->

A retry starts with fresh evidence, never an abandoned receipt. A stop or cancellation retires the request. After six retryable failures the next eligible hash check can rediscover uncommitted edits. See [Pi delivery](../../sdd/spec/vault.md#req-vault-027-pi-vault-extraction-delivery-is-visible-and-transactional).

### Single-active-repo invariant

1. On an explicit query, locate the checkout by its `.git` directory or worktree file. Neither the Vault nor a bare `graphify-out/` establishes checkout identity.
2. Claude MCP honors a request-local `project_path`, otherwise a valid checkout hint or working directory. Pi prefers its checkout over the hint. Inside the Vault, including directory aliases, Pi uses only the Vault.
3. Pi (`graphify_query`, `graphify_path`, `graphify_explain`) and Claude (`mcp__graphify__*`) use the [shared helper](../../scripts/query_graph.py) to join both available sources in a private directory. Queries never lock writers, alter inputs, consult a global graph or manifest, or persist a third graph. <!-- @impl: scripts/query_graph.py::query_graph -->
4. Pi shares one deadline across merge and query, handling cancellation via SIGTERM. Claude MCP checks request cancellation while waiting for its merge worker. Both reap cancelled workers and remove temporary views without interrupting other requests. <!-- @impl: scripts/query_graph.py::_run_merge --> <!-- @impl: preseed/agents/claude/plugins/graphify/scripts/graphify-mcp-lazy.py::_call_tool -->
5. Query a sole source directly. With neither, report no graph or no results. A graphless checkout never selects another repository. Each request sees replacements and deletions; a failed join never reuses a previous view.

<a id="silverbullet-editor-req-vault-005"></a>
## Editor and Proxy Contract (REQ-VAULT-005)

The Dockerfile installs the `silverbullet-server-linux-x86_64` binary at `/usr/local/bin/silverbullet`, pinned by version + SHA256. `start_silverbullet_supervisor` in entrypoint.sh runs the server on `127.0.0.1:3030` against the vault, supervised with a 5s restart loop so an editor crash never requires a container restart. <!-- @impl: Dockerfile::SILVERBULLET_VERSION -->

Binary-identity acceptance requires the successful image build's archive-checksum evidence and the matching selected deployment image. Route-validation tests do not establish that identity or the shared terminal/Vault WebSocket limiter threshold; the latter requires exercising both upgrade paths under the same user budget.

The editor is reached from the codeflare UI through the Worker proxy. The SilverBullet app is served under a **bucket-stable URL** `/api/vault/<token>/`, where `<token>` is a deterministic, opaque 32-hex SHA-256 of the user's R2 bucket name (no session id, no PII). The session-keyed path `/api/vault/<sid>/` is an entry only: it sets the HttpOnly `cf_vault_sid` cookie so the Worker resolves the session on bucket-stable requests, then 302-redirects to the token URL.

Because the served `location.href` is identical across sessions, the SilverBullet IndexedDB stores (`sb_data_*` for the index, `sb_files_*` for the SW sync store) and the service-worker scope are bucket-scoped and persist across sessions. A returning user opens against the same IndexedDB and does not re-index from scratch ([REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key)). Auth, tier check, and rate-limiting are enforced at the Worker -- see [security.md](./security.md). The in-container HTTP server (`host/src/server.ts`) has a `/vault/*` HTTP branch and a WS upgrade passthrough that proxies to `127.0.0.1:3030`.

Vault opens in a new tab from the workspace header or its Profile menu. In Advanced mode, [VS Code Dashboard cards](../../sdd/spec/vault.md#req-vault-037-vault-on-vs-code-dashboard-cards) also offer Vault without selecting the card. See [workspace header acceptance](terminal-and-ide.md#workspace-header-acceptance) for overflow order. An unavailable control explains the wait without opening the editor. The header renders it only when a session is selected and the effective mode preference is `advanced`. The readiness probe also requires a running session; a visible control is not by itself ready to open ([REQ-VAULT-033](../../sdd/spec/vault.md#req-vault-033-vault-button-availability-and-opening) AC1, CF-060/CF-075).

Readiness has two layers. First, `Layout.tsx` calls `probeVaultReady()`, which issues `GET /api/vault/:sid/status`; the Worker runs the SilverBullet-reachability check server-side and returns `{ vaultReady: true }` only when SB is actually serving — the same ground-truth signal the old `HEAD /api/vault/:sid/` proxy probe carried, but without the 502/timeout-abort console noise it produced during warm-up. The per-session server latch flips on the first ready response, retrying every 5s until success and then steady-probing every 60s ([REQ-VAULT-018](../../sdd/spec/vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger) AC1-AC2). That tests the real vault path and catches SB-crashed scenarios a startup-stage flag would miss.

Second, the first click on an available control requests preparation. On the Dashboard it waits if another card is preparing because the Vault route shares a routing cookie ([REQ-VAULT-037](../../sdd/spec/vault.md#req-vault-037-vault-on-vs-code-dashboard-cards)). <!-- @impl: web-ui/src/components/Layout.tsx::vaultWorkSid --> When its turn starts, `startVaultPrewarm()` mounts a hidden same-origin iframe at `/api/vault/:sid/.codeflare-bootstrap?codeflarePrewarm=1&prewarmId=...`. A fresh Dashboard does not mount the iframe until the user requests preparation. Returning to a running session can remount it for an existing request, as described below. The bootstrap hop registers/configures the native service worker, explicitly asks the browser to update that registration, and preserves the prewarm query through the redirect.

`injectVaultPrewarmFocusGuard()` runs before SilverBullet app scripts in that hidden prewarm document. With a valid prewarm token it no-ops script focus/select/window-focus calls and blurs any focus target, while the generic shell stays normal when opened without prewarm parameters. The parent iframe is also inert and reclaims focus to the previously focused terminal/input whenever the iframe holds parent focus.

The reclaim is driven by `focusout`, the guaranteed signal, plus a lifetime poll; the window-`blur` listener remains as a secondary catch. That split is necessary because a focus move into a same-origin child iframe fires no `focusin` on any outer element, and window `blur` varies by browser/platform. Cleanup cancels the active-prewarm listeners, poll and tracked timers on ready/error. After removing the iframe it still repairs orphaned focus immediately and schedules new repairs at 0, 50 and 200 ms; reclaim does not cease at that instant.

Removing the prewarm iframe orphans the top-level document: `document.hasFocus()` goes false and keyboard input dies until a reload, even when the terminal textarea is still active and no focus moved into the iframe. No click recovers it because xterm preventDefaults its mousedown. The orphan is caused by removal itself, so it cannot be prevented, only repaired. After `iframe.remove()`, prewarm re-asserts `window.focus()` and re-focuses the live terminal target, else `.xterm-helper-textarea`, retried across a few frames and gated on the window actually lacking focus so a still-focused terminal is never disturbed.

The on-demand prewarm therefore does not steal focus while the user types or has the mobile keyboard open; it is not paused on focus. `injectVaultPrewarmBridge()` marks the runtime as headless without using SilverBullet's upstream `?headless` URL flag because that flag disables service worker registration. The bridge is injected into the generic shell because the service worker may serve the precached shell instead of a fresh Worker response.

The first click enters the bootstrap hop. For the v3 clean cutover, that page enumerates same-origin service-worker registrations, unregisters every older same-origin worker whose scope path starts with `/api/vault/`, except the exact new canonical scope, re-enumerates to verify none remains, and only then registers the native worker at the canonical scope. Unrelated workers are untouched. Historical IndexedDB databases are not migrated or deleted; the new scope derives fresh current stores and R2 remains authoritative ([REQ-VAULT-029](../../sdd/spec/vault.md#req-vault-029-canonical-browser-state-cutover-and-future-worker-safety) AC1-AC3, AC7).

The button remains guarded until the mounted same-origin/current-attempt iframe bridge emits a content proof whose scope exactly matches that iframe document's canonical base: SilverBullet runtime ready, completed space sync, current object index with an empty queue, and a local `/.fs/` listing containing `CONFIG.md`, `Index.md`, and `STYLES.md`. The bridge holds this proof across `requiredReadyStreak` (2) consecutive polls before arming, and a single not-ready poll resets the streak. It does not use session-specific metadata embedded in the shell because SilverBullet precaches that shell and can serve it in later sessions ([REQ-VAULT-018](../../sdd/spec/vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger) AC5-AC6).

Sync completion is accepted only from the currently controlling canonical worker. Other workers' broadcasts and SilverBullet's unscoped `fullSyncCompleted` flag cannot certify readiness. A controller change clears sync evidence and the two-poll streak; asynchronous proof reads begun under the previous controller cannot arm the control. See [`VAULT_PREWARM_BRIDGE_SOURCE`](../../src/lib/vault-browser-scripts.ts) and [REQ-VAULT-018](../../sdd/spec/vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger) AC6.

While the active view stays open, a timeout or error stays visible until the next click starts a new bounded attempt. Returning to a running session can also resume or retry preparation if the earlier request and server-ready latch remain. A fresh Dashboard load mounts no prewarm iframe automatically, even when the canonical worker and databases already exist. This preserves explicit user control and prevents a stale browser marker from bypassing full current content proof ([REQ-VAULT-022](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence) AC2-AC3).

The button surfaces the flow as a breathing affordance (`VaultButton.tsx`, the same breathing the "Return to Dashboard" icon uses). Server-ready is `available`: neutral at rest, clickable, no breathing. The first click breathes the codeflare accent while preparation runs. When the proof and key-recoverability check complete, the icon breathes green. The open-session control shows a five-second ready tooltip; Dashboard cards show no tooltip. An armed click opens immediately unless another Dashboard card owns preparation. `prefers-reduced-motion` keeps the state colours without animation.

Once ready in the current dashboard lifetime (`pw === 'ready'`), the button stays green across dashboard departure/return while the session remains running, and admitted clicks open directly with no re-verification. A Dashboard card waiting on another preparation needs a fresh click after the wait. Reload clears the armed state. Once the server-readiness probe succeeds, the control is neutral and available, but preparation still requires an explicit click ([REQ-VAULT-022 AC2 and AC4](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence)). SilverBullet can still reuse the permanent v3 scope and local stores.

The open itself (`openVaultTab`) targets the bootstrap-hop `/api/vault/<sid>/.codeflare-bootstrap`, never the bare shell. The hop waits for the canonical worker's activation, exact control and native key-import acknowledgement before redirecting, rather than relying on `__cfRecover` to finish during editor boot ([REQ-VAULT-024](../../sdd/spec/vault.md#req-vault-024-vault-bootstrap-hop-key-arming-and-service-worker-retention) AC1-AC2).

After the open click, `openVaultTab` clears the per-session open intent. The control remains green and opens directly when not waiting because the per-session prewarm proof is still ready ([REQ-VAULT-022](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence) AC1, AC6).

On the real top-level open, never the headless prewarm iframe, `rewriteVaultHtmlResponse` injects the authored one-time controlled-reload browser source through `injectVaultControlledReload` only when the request carries no prewarm id. A present valid prewarm ID positively identifies the hidden preparation path and remains inert; absence identifies the real top-level open. When an already-warmed vault is opened before its vault-scoped service worker controls the page (`navigator.serviceWorker.controller` null on first paint), SilverBullet would otherwise boot without the SW-backed local space and render an empty/partial editor until a manual reload (the old "reload one or two times to see your files").

The safety net guards access to `sessionStorage` and uses a one-shot (`cf-vault-sw-controlled-reload`) to bound reloads. Automatic reload requires a successful marker read, write and readback; missing storage, throwing access/read/write or a silently failed write leaves the page stable without reload. It is inert in the prewarm iframe, on a genuine first boot with no vault SW yet, for a non-vault service-worker scope, and without service-worker support. It clears the one-shot once the worker already controls the page so a later in-tab navigation can self-heal again ([REQ-VAULT-022](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence) AC5).

Codeflare also calls `navigator.storage.persisted()` / `persist()` / `estimate()` before prewarm as a best-effort mobile-hardening step. This reduces eviction risk on browsers that grant persistent storage, but it is not part of readiness and denial is not fatal. If a mobile browser clears origin storage under pressure, the next explicit prepare rebuilds the current browser cache from R2.

The landing page on every Vault button click is `Index.md` (the Codeflare dashboard), set by exporting `SB_INDEX_PAGE=Index` in the supervisor before launching the binary ([REQ-VAULT-012](../../sdd/spec/vault.md#req-vault-012-vault-button-render-and-dashboard-landing) AC1). The SilverBullet Go server hardcodes the default to lowercase `"index"` (`server/cmd/server.go` in SilverBullet's source) and ignores any `indexPage` key in `.silverbullet/config.yaml` -- the env var is the only override. The dashboard leads with `Notes/` and `References/` because those are the durable user-curated areas used by note-capture and reference workflows; broader recent-content widgets remain below. The README is one click away via a link at the top of the dashboard.

### Per-session `<base href>` rewrite (REQ-VAULT-013 AC1)

SilverBullet 2.x emits `<base href="/" />` in its index HTML, so under the `/api/vault/<token>/` subpath proxy every relative asset reference (e.g. `.client/client.js`) would otherwise resolve against the Worker root and 404 -- producing a white screen.

`handleVaultRequest` in `src/routes/vault/index.ts` is the proxy adapter. On every response with Content-Type `text/html`, it rewrites `<base href="/" />` to `<base href="/api/vault/<token>/" />`, where `<token>` is the bucket-stable token for this user. The token is identical on every request for a given user, which keeps the SilverBullet IndexedDB names and service-worker scope stable across sessions ([REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key)).

Shell rewriting injects no session-specific readiness metadata. The prewarm bridge derives the canonical scope from `document.baseURI`, so a shell served from SilverBullet's service-worker cache cannot freeze a former session id into the current readiness decision. The path rewrite is not root-gated because SilverBullet 2.x serves its SPA shell as a catch-all on every non-API URL; a deep-page reload must receive the same base-href adaptation.

Without the rewrite, every relative fetch from `client.js` resolves to the Worker root, the tab goes blank, and any in-flight PUT to `.fs/<page>.md` misses the `/api/vault/<token>` prefix entirely, silently losing the write. The text/html guard alone is sufficient because SilverBullet's API endpoints (`.fs/`, `index.json`, `.attachment/`) return non-HTML content types (text/markdown, application/json, image MIMEs) and never reach the rewriter.

When the body is rewritten, both `Content-Length` (body length changed) and `Content-Encoding` (Workers `Response.text()` auto-decompresses gzip/br upstream, so the body is now plain text) are dropped from the response headers. A `vault base-href rewrite no-op` warning is logged when the rewrite runs but matches nothing -- gated to status 200 and either a shell path (`/`, `/index.html`) OR a body containing an HTML head element. Deep HTML can therefore warn too; a warning alone is not proof of a root-shell regression, so a future SilverBullet template change (single-quoted href, added attribute, etc.) still surfaces as a logged signal on the load-bearing paths.

Rewrite contract (regex, header hygiene, selectors): see `handleVaultRequest` in `src/routes/vault/index.ts`.

<a id="service-worker-registration-noop-bypass"></a>
### Native Service Worker registration

SilverBullet's client registers a Service Worker for offline caching. Browsers may omit credentials on `navigator.serviceWorker.register()` script fetches (Chrome 76+ per spec, Samsung Internet and other Chromium forks may not), so the cookie-auth chain at `/api/vault/<sid>/service_worker.js` would return 401 and registration would fail permanently.

`handleVaultRequest` short-circuits these requests and serves SilverBullet's native service worker with Codeflare's required runtime graft (`VAULT_NATIVE_SERVICE_WORKER_JS` in `src/routes/vault/native-sw.ts`) directly from the Worker. The upstream worker bytes are separately retained as `VAULT_NATIVE_SW_VERBATIM` and SHA-256 drift-guarded. The selector requires three conditions: method `GET`, exact path `/service_worker.js`, and request header `Service-Worker: script` (a Fetch-spec forbidden header name - page JavaScript cannot set it via `fetch()`). Cookie presence is intentionally not checked because Samsung Internet and other Chromium forks may send cookies on SW registration fetches; serving the same native worker for both the cookied and cookieless cases is what keeps registration browser-agnostic.

Serving the native worker (not the former key-shim) is the AD69 fix for codeflare#445: the native worker carries SilverBullet's sync engine and its persistent `sb_files_*` local-sync store, so the editor indexes incrementally and keeps a resumable local copy instead of re-indexing the whole vault over HTTP on every cold load. The worker bytes are identical across sessions and contain zero user data (the bucket-stable vault encryption key is posted in via `postMessage` from the auth-gated bootstrap-hop page to the worker's native `set-encryption-key` handler, never baked into the JS source), so bypassing auth on this exact request is safe.

Under enterprise Cloudflare Access the host-wide Access app would 302 this credential-less registration fetch to the IdP login before the Worker runs; the setup wizard attempts to provision a higher-precedence bypass app scoped to the SW path so the request reaches this short-circuit. Its saved-app-ID lookup precedes the best-effort error boundary, so a rejected lookup can abort Setup; new-app rollback on policy failure is also best effort ([REQ-ENTERPRISE-313](../../sdd/spec/setup.md#req-enterprise-313-enterprise-access-application-scope) AC2).

The native worker precaches the shell `/` plus its `/.client/*` static assets via `cache.addAll(...)` during `install`. That precache of `/` runs BEFORE the bootstrap-hop sets the `codeflare_vault_bootstrap` cookie, so the shell-path 302-to-hop would otherwise make `cache.addAll` reject atomically and hang the SW install. `handleVaultRequest` suppresses that redirect for Service-Worker-context fetches, identified by `isServiceWorkerContextFetch` (`Sec-Fetch-Mode` header present and != `navigate` - the browser only sets `navigate` on top-level document loads).

The same exact shell/client, cache-versioned, non-navigation signature skips per-asset session-activity refreshes, preventing the complete precache from becoming a same-key write burst while unrelated GETs still count as activity ([REQ-STOR-001](../../sdd/spec/storage.md#req-stor-001-dedicated-per-user-r2-bucket) AC4). Top-level navigations and clients with no `Sec-Fetch-Mode` still get the hop (fail-safe), so a real first navigation never boots without the encryption key wired.

The served worker is not the verbatim upstream bytes. `graftVaultKeyRecovery` (`src/routes/vault/native-sw.ts`) injects a `__cfRecover()` helper and calls it at the worker's two key-empty checkpoints to re-fetch the key from `/.vault-key` when its in-memory key is empty (see the encryption section below). This graft is mandatory, not optional: the upstream worker flushes its key 5s after the last client disconnects, so Codeflare's served graft neuters that proactive flush. The browser can still idle-terminate the worker at any time, which clears module memory and requires recovery.

Without recovery, the key is gone before the shell boots and SB bounces to `.auth`. The first integration deploy reproduced exactly that on cold boot, and a graft on `get-encryption-key` alone did not fix it because the actual trigger is the `config`-message auth-gate, which reads the key directly. The same graft also removes no-client info spam and demotes expected auth/sync startup retries while leaving client messages and unexpected proxy errors intact.

The verbatim upstream bytes are stored separately (`VAULT_NATIVE_SW_VERBATIM`) and SHA-256 drift-guarded. For [compatible releases](ci-cd.md#shadow-pin-ownership-and-mutation-boundaries), the SilverBullet shadow-pin job updates the server version, authoritative GitHub release-asset digest, and this worker atomically ([REQ-OPS-032](../../sdd/spec/operations.md#req-ops-032-silverbullet-coupled-release-automation)); graft-anchor and syntax tests fail closed when upstream minification or behavior moves. The upstream worker's `cache: "reload"` precache prevents a stale browser HTTP-cache entry from being installed into the service-worker cache and repeatedly triggering the client/server version-mismatch notification. AD69's historical `/.client/*` precache-auth observation gate is retained in the [immutable baseline](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/vault.md#service-worker-registration-noop-bypass); it does not authorize a broader current authentication exemption. [REQ-VAULT-017](../../sdd/spec/vault.md#req-vault-017-silverbullet-native-service-worker) remains the native-SW contract.

For repeated worker installs or activations, compare `X-Codeflare-Vault-Worker` on the `service_worker.js` registration responses. It hashes the actual served script: different values mean different script bytes; the same value does not prove which worker currently controls a tab. Check DevTools **Application → Service Workers** for the active registration and any **Update on reload** setting. <!-- @impl: src/routes/vault/index.ts::getVaultWorkerDigest -->

Under [REQ-VAULT-025](../../sdd/spec/vault.md#req-vault-025-silverbullet-native-service-worker-runtime-graft), unconfigured connectivity ticks make no requests and idle key-retention checks are silent. Real activation and sync failures remain visible. <!-- @impl: src/routes/vault/native-sw.ts::graftVaultKeyRecovery -->

<a id="vault-not-ready-sync-guard"></a>
#### Not-ready sync guard ([REQ-VAULT-025](../../sdd/spec/vault.md#req-vault-025-silverbullet-native-service-worker-runtime-graft) AC2/AC5-AC7, [REQ-VAULT-035](../../sdd/spec/vault.md#req-vault-035-bucket-stable-vault-runtime-preservation) AC2)

`graftVaultKeyRecovery` also guards the sync engine against a not-yet-ready SilverBullet server. The sync engine treats the remote (`secondary` -- the in-container SB server) as authoritative for deletions: a file present in the persistent local `sb_files_*` store and the sync snapshot but absent from the remote `fetchFileList()` is deleted from the local store. The console line is `File deleted on secondary, deleting from primary`.

A warming server or unresolved session route can return an empty list or JSON error object instead of real metadata. Upstream rejects 5xx, authentication failures and JSON parse errors, but JSON 404/409 errors can reach the graft. Because [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key) makes the local store persistent, blindly reconciling an empty remote list could delete existing local files. Coercing an error object to `[]` could also falsely complete a fresh store's sync with no notes.

The graft wraps the remote `s=` initializer of the full-sync cycle. Non-arrays always throw, even with empty local store and snapshot. Valid empty arrays also throw before reconciliation when the already-bound primary file list (`r`) or snapshot (`t.files`) contains browser-sync files; excluded agent memory does not count. `syncSpace` reports the error and rethrows; `run()` warns and retries later, resuming when real metadata arrives. Only a valid empty array with no browser-sync files in the local store or snapshot remains a safe no-op. See [`graftVaultKeyRecovery`](../../src/routes/vault/native-sw.ts).

#### Deterministic preseed mtime stops the 2nd-session 'preparing' loop

Distinct from the not-ready *deletion* guard above, this addresses a spurious *change* loop ([REQ-VAULT-023](../../sdd/spec/vault.md#req-vault-023-bucket-stable-vault-store-persistence-and-content-bootstrap) AC1). REQ-VAULT-021's persistent client sync snapshot records each force-overwritten config page's `lastModified` from the session that built it, but bisync/cp give a byte-identical `CONFIG.md` a fresh mtime on every container boot. On a 2nd session that fresh mtime diverges from the snapshot, so SilverBullet's sync engine reports the page "changed on secondary" on every ~3s editor watch-poll, copies it, reloads, and re-enqueues one index op per cycle.

The prewarm readiness gate (`injectVaultPrewarmBridge`: index queue empty for `requiredReadyStreak` consecutive polls, [REQ-VAULT-018](../../sdd/spec/vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger) AC6) therefore never settles and the Vault button breathes 'preparing' indefinitely; a cold start is unaffected because its snapshot is built fresh in-session.

`init_user_vault()` fixes this for the force-overwritten config pages by stamping `CONFIG.md`, `README.md`, and `STYLES.md` (the `PRESEED_PAGES` set) with the immutable preseed source mtime (`touch -r "$PRESEED_DIR/$PAGE" "$VAULT/$PAGE"`) on every boot, even when the `cmp`-based content skip leaves the page untouched. The image's preseed mtime is constant for a release, so the in-container SB server reports an identical `lastModified` for these pages every session. The snapshot agrees, and "changed on secondary" never fires.

**`Index.md` is exempt** — it is no longer in `PRESEED_PAGES` and is not stamped. The deterministic mtime equalizes only the secondary-side mtime, and `Index.md`'s 2nd-start conflict was primary-side: the SilverBullet editor normalizes/re-serializes the dashboard on open and autosaves it. Force-overwriting `Index.md` from preseed at boot fought that client save, producing a "changed on BOTH ends" conflict (`Index.conflicted:*.md`) that no secondary-side mtime stamp could stop. That conflict kept the prewarm index queue from ever draining, so the Vault button never went green on a 2nd start.

The actual 2nd-start fix is moving `Index.md` into the create-if-missing tier (below): once seeded, the client's normalized copy persists via R2 to a no-conflict fixed point. `syncIgnore`-ing the config pages was rejected because it trips the worker's "shouldn't sync" branch that `deleteFile()`s them from local IDB and drops them from the `.fs/` readiness listing, breaking both cold and warm start.

When a server mtime changes but the file bytes do not, the native worker bypasses the HTTP cache for the sync pull so it records the current mtime. This prevents a stale 304 response from causing the same file to be processed again on every full sync. <!-- @impl: src/routes/vault/native-sw.ts::graftVaultKeyRecovery -->

The stock connectivity ping is separate from full sync.

Native-worker adoption and integration verification are recorded in [AD69](../decisions/README.md#ad69-silverbullet-vault-runs-its-native-service-worker-for-persistent-encrypted-client-indexing); proactive-flush suppression is recorded in [AD84](../decisions/README.md#ad84-retain-the-vault-sw-encryption-key-in-memory-neuter-the-proactive-flush-and-open-a-green-vault-button-directly). Bucket-stable store persistence under [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key) supersedes the historical conclusion in [AD83](../decisions/README.md#ad83-vault-indexeddb-cannot-be-persisted-across-sessions-by-keying-the-encryption-key-to-the-r2-bucket).

### Report-only CSP diagnostics

Under [REQ-SEC-008](../../sdd/spec/security.md#req-sec-008-security-headers-on-every-response), when the Vault console reports a CSP violation, inspect the affected document or worker response in DevTools Network. Successful Vault document and worker-script responses can include `Server-Timing: vault-csp`. Compare that marker with the final `Content-Security-Policy-Report-Only` header. A missing marker is inconclusive. A final report-only policy with `worker-exit-report-only-absent` was added after the Worker. Record the directive, collector hostname and `cf-ray`, not the complete URL, report query, nonces, or a full HAR. <!-- @impl: src/index.ts::dispatch -->

Cloudflare [Continuous script monitoring](https://developers.cloudflare.com/client-side-security/reference/csp-header/) injects its report-only header on sampled responses; `/cdn-cgi/script_monitor/report` identifies the collector. Report-only messages do not enforce a block. Correct a confirmed zone rule at that rule’s owner; do not broaden enforced CSP or turn off zone-wide monitoring to silence Vault warnings without a separate decision.

### PUT body forwarding contract (REQ-VAULT-009)

`maybeSynthesizeCsrfHeader` adds `X-Requested-With: XMLHttpRequest` to state-changing requests (PUT/POST/PATCH/DELETE) so `authenticateRequest`'s CSRF guard does not reject vault writes. When a request carries no `Origin` header (SilverBullet's same-origin fetch path, service-worker-controlled fetches, and CLI-style clients), the synthesis now treats the request as same-origin and proceeds rather than skipping it. A request with an Origin header that fails the allowlist still returns 403; the no-Origin fallback does not widen the allowlist. SilverBullet drag-drop attachment uploads (`PUT /api/vault/<sid>/Inbox/<file>`) were the primary trigger: the SB Inbox plug's fetch path omitted Origin, causing the prior code to skip synthesis, reach `authenticateRequest` without `X-Requested-With`, and return 401 to the user.

[REQ-VAULT-009 AC1–4](../../sdd/spec/vault.md#req-vault-009-vault-writes-succeed-end-to-end-for-silverbullet-attachment-uploads) owns CSRF synthesis, allowlist preservation and body-byte forwarding. The Worker route forwards the auth-validated clone: constructing its rewritten Request consumes the original body, so forwarding that original raises a disturbed-stream error. Header-only authentication preserves this body ownership; an added auth body read would break the same contract.

<a id="vault-encryption-and-idb-lifecycle-req-vault-008-req-vault-024-req-vault-015-req-vault-021-req-vault-023"></a>
## Encryption and IDB Lifecycle (REQ-VAULT-008, REQ-VAULT-024, REQ-VAULT-015, REQ-VAULT-021, REQ-VAULT-023)

SilverBullet supports client-side IDB encryption via `EncryptedKvPrimitives` (`client/data/encrypted_kv_primitives.ts`). Activation requires three independent conditions checked in `client/boot.ts`:

1. `localStorage["enableEncryption"]` is truthy - set by the bootstrap-hop page (below).
2. `bootConfig.enableClientEncryption === true` - set by the Worker's `injectVaultEncryptionConfig` (`src/routes/vault/index.ts`), which rewrites the upstream `/.config` JSON before it reaches the SB client.
3. A `CryptoKey` is held in the per-origin service worker's `encryptionKeyMemoryStore`, postMessage'd in via `{type: "set-encryption-key"}` - done by the bootstrap-hop page (below).

The `.config` rewrite also supplies the bucket-derived key in `bootConfig.vaultEncryptionKey`. The bootstrap hop separately sets the local flag and hands the key to the service worker; config alone cannot satisfy the in-memory key handoff. The [key-delivery contract](../../sdd/spec/vault.md#req-vault-024-vault-bootstrap-hop-key-arming-and-service-worker-retention) is separate from unsupported master-key rotation.

With all three conditions satisfied, SB derives an AES-GCM key from the AES-CTR raw bytes via `deriveGCMKeyFromCTR` (`plug-api/lib/crypto.ts`) and wraps the `sb_data_<hash>` IDB through `EncryptedKvPrimitives`, so values are AES-GCM ciphertext at rest (random IV per write, AES-256). The Worker delivers the raw key material as AES-CTR base64; the wire/transport format is AES-CTR-shaped, the at-rest format is AES-GCM.

The Worker bridges Codeflare's auth model (no SB passphrase; a bucket-stable key derived Worker-side from the server master secret) and SB's runtime contract via a one-time bootstrap-hop page:

- `GET /api/vault/<token>/.codeflare-bootstrap` renders the auth-gated bootstrap page through `injectVaultBootstrapHopHtml` in `src/routes/vault/index.ts`.
- `GET /api/vault/<token>/.vault-key` is an auth-gated endpoint that returns `{key}` JSON via `getVaultEncryptionKey` with `Cache-Control: no-store`.
- The dashboard's pre-open recoverability check fetches the session-keyed `/api/vault/<sid>/.vault-key`, which 302-redirects here.
- The service worker is SilverBullet's native worker (`VAULT_NATIVE_SERVICE_WORKER_JS`) with the codeflare `graftVaultKeyRecovery` patch applied.

The bootstrap page first unregisters every stale same-origin Vault worker and verifies none remains, then registers SilverBullet's native worker at the exact canonical scope. During an update it awaits the installing/waiting replacement instead of arming the old active worker. Once that exact worker controls the page, the hop posts the bucket-derived AES-CTR key with a private MessagePort and awaits the native `encryption-key-set` acknowledgement. Only then does it persist `localStorage["enableEncryption"]`, set the bootstrap cookie and redirect. See [`injectVaultBootstrapHopHtml`](../../src/lib/vault-view.ts) and [REQ-VAULT-024](../../sdd/spec/vault.md#req-vault-024-vault-bootstrap-hop-key-arming-and-service-worker-retention) AC1-AC2.

If browser storage rejects the flag write, the page shows the bootstrap error and emits neither the completion cookie nor the redirect. The key comes from `getVaultEncryptionKey`: HKDF-SHA256 over `ENCRYPTION_KEY` + the bucket name, see [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key). The SB shell handler 302-redirects to this hop on any shell-path request without the bootstrap cookie, so first visits always traverse it. After the hop completes, the cookie suppresses redirects and the shell handler proxies the SB binary normally.

The hop fails visibly when `navigator.serviceWorker` is absent. Activation, exact controller acquisition and native key acknowledgement each use the existing 10-second bound (`VAULT_SW_ACTIVATION_TIMEOUT_MS`), rather than indefinite `.ready`. A redundant worker, missing acknowledgement or controller replacement before completion aborts with the existing retry guidance, leaving the completion cookie and encryption flag uncommitted.

The `.vault-key` endpoint is used by the grafted native worker to recover the encryption key whenever its in-memory key is gone ([REQ-VAULT-024](../../sdd/spec/vault.md#req-vault-024-vault-bootstrap-hop-key-arming-and-service-worker-retention) AC5). It uses the same auth chain as `.codeflare-bootstrap`.

The native worker is the full SB sync engine plus its native `set-encryption-key` / `get-encryption-key` message handlers. Upstream stores the posted key in a module-local variable, proactively flushes it 5s after the last client disconnects, and has no recovery after idle termination. Codeflare's served graft neuters the proactive flush and adds recovery when genuine worker termination clears module memory.

Two upstream paths read the key and fail hard when it is empty. The **`config`** message handler, gate `if(t.enableClientEncryption&&!y)`, posts an auth-error and the client navigates to `.auth`; before Codeflare neutered the proactive transition flush, this fired on cold boot when the client posted `config` after the bootstrap-hop -> shell transition. The `get-encryption-key` reply is the other path. The served graft now retains the key across that no-client gap and recovers it after genuine worker termination.

The graft injects a shared `__cfRecover()` helper. When the key is empty, it fetches `/api/vault/<token>/.vault-key` with `{credentials:'same-origin'}`, scope-relative to the bucket-stable SW, so the fetch carries the `cf_vault_sid` cookie. It decodes with SB's own decoder, sets the key, and calls the helper at both sites before either gives up. This is the same fallback the old key-shim had, and it keeps cold boot and idle-reopen from bouncing to `.auth`. The former key-shim (`VAULT_KEY_SHIM_SERVICE_WORKER_JS`) has been removed now that the native-worker path is verified on integration (AD69).

SilverBullet maintains two IndexedDB databases per (spaceFolderPath, baseURI, encryptionKeyPart) tuple: `sb_data_<hash>` (client-context, opened by `client/client.ts`) and `sb_files_<hash>` (SW-context, opened by `client/service_worker.ts`). With the native worker now served (AD69), BOTH are created: `sb_files_*` is the persistent local-sync store that makes indexing incremental and survives cold loads (the codeflare#445 fix). Both stores are encrypted through the same key. (Under the former key-shim only `sb_data_*` existed and `sb_files_*` was never created, which is why the editor re-indexed over the network on every cold load.)

The current token salt is deliberately versioned. The v3 cutover changes `baseURI` once, making SilverBullet derive a fresh encrypted `sb_data_*`/`sb_files_*` pair and one permanent canonical worker scope. On the first explicit prepare, the authored `VAULT_UNREGISTER_STALE_WORKERS_SOURCE` browser script removes every prior same-origin Vault registration, leaves unrelated workers alone, and fails closed if re-enumeration still finds a stale Vault scope. Historical IndexedDB databases are not migrated or deleted; they remain orphaned browser caches. Every future session and ordinary worker update reuses the stable v3 scope ([REQ-VAULT-029](../../sdd/spec/vault.md#req-vault-029-canonical-browser-state-cutover-and-future-worker-safety) AC1-AC3, AC7). [AD126](../decisions/README.md#ad126-vault-browser-realm-scripts-are-authored-source-never-serialized-worker-functions) makes the authored browser-source boundary permanent: injected Vault scripts cannot be serialized from Worker-bundled functions or depend on bundler-only helpers. <!-- @impl: src/lib/vault-bucket-token.ts::getVaultBucketToken --> <!-- @impl: src/lib/vault-browser-scripts.ts::VAULT_UNREGISTER_STALE_WORKERS_SOURCE -->

Cleanup runs at two surfaces (`web-ui/src/lib/vault-cache.ts`):

Reconciled by [REQ-VAULT-035](../../sdd/spec/vault.md#req-vault-035-bucket-stable-vault-runtime-preservation): ordinary per-session DELETE and orphan sweeping remain localStorage-marker bookkeeping only; they never enumerate or delete IndexedDB and never unregister workers. The explicit v3 bootstrap cutover is the sole worker-removal exception. It removes old registrations before installing the permanent scope but leaves every database untouched.

- `cleanupSessionVaultCache(sid)` -- called from `deleteSession()`. Removes the `vault-session-<sid>`, `vault-session-<sid>-idbs`, `vault-session-<sid>-scope`, and `vault-session-<sid>-prewarmed` localStorage keys. Does not touch IndexedDB or any service worker.
- `sweepOrphanVaultCaches(activeSessionIds)` -- called only after an authoritative `loadSessions()` fetch succeeds. Removes marker keys for sessions absent from `activeSessionIds`.

`sweepOrphanVaultCaches` iterates the plain, `-idbs`, `-scope`, and `-prewarmed` entries under `vault-session-*`. `listSessionMarkers` strips those suffixes so they map to the same sid. The sweep catches sessions deleted via API in another tab or after a browser crash. Dashboard mount does not sweep, because it can see the initial empty store before the session list is known.

All operations are fail-safe: a missing global (SSR, fresh tab) or malformed `-idbs` JSON value is swallowed silently because cleanup is best-effort and must never block the delete UI or a successful session-list refresh.

**Principled-rejection invariant (load-bearing):** the session cleanup helpers MUST NEVER enumerate IDBs via `indexedDB.databases()` and never derive names from the `sb_<type>_<hash>` formula. An earlier version parsed `parts[2]` of an IDB name as the sid and deleted every SB database on Dashboard mount, forcing a full resync on every reopen. The v3 cutover changes only the URL-derived database identity and intentionally leaves those older databases untouched.

<a id="shutdown-bisync-reliability-req-vault-006"></a>
## Persistence and Finalization (REQ-VAULT-006)

For ordinary graceful Stop/Delete, Vault durability depends on the lifecycle-owned final persistence drain documented in [Storage & Sync](storage-and-sync.md#manual-sync-triggers-req-stor-015). `Container.destroy()` is the authority: it requests the audited host drain with a 120-second sync budget, permits the host a 125-second internal boundary, and keeps teardown within the 135-second ceiling from [AD57](../decisions/README.md#ad57-135-second-shutdown-budget-for-final-bisync). The `entrypoint.sh` signal trap is only a best-effort backstop, not the primary shutdown path. <!-- @impl: src/container/container-lifecycle.ts::destroy --> <!-- @impl: src/container/container-metrics.ts::FINAL_SYNC_BUDGET_MS -->

Explicit [KILL](api-reference.md) ([REQ-SESSION-039](../../sdd/spec/session-lifecycle.md#req-session-039-authorized-do-owned-native-kill)) bypasses this final drain: persisted R2 files remain, but unsynced container-local Vault edits can be lost. [Queued Hermes shutdown](storage-and-sync.md#manual-sync-triggers-req-stor-015) attempts final save before teardown; teardown audits that outcome without dispatching a second drain.

A failed or timed-out drain leaves recent Vault edits at risk because local disk is ephemeral. Operators should correlate the final-sync audit result and `shutdownElapsedMs`, then use [Storage & Sync failure recovery](storage-and-sync.md#troubleshooting) rather than treating SilverBullet readiness as persistence evidence.

<a id="preseed-integration-req-vault-007"></a>
## Bootstrap and Seed Integration (REQ-VAULT-007)

The vault plugin and supporting rule ship as preseed entries that land in every advanced-mode session at container boot:

- `preseed/agents/claude/plugins/codeflare-vault/` -- plugin descriptor, prompt-submit hook, extraction contract, and graph merge helper ([REQ-MEM-009](../../sdd/spec/memory.md#req-mem-009-vault-graph-accumulates-monotonically-across-extractions)).

  `merge-vault-graph.py` merges validated evidence into the canonical Vault graph under the extraction lock. The plugin is registered in `preseed/agents/claude/manifest.json`.
- `preseed/agents/claude/agents/vault-extract.md` -- named subagent definition; frontmatter pins `model: sonnet` per [AD58](../decisions/README.md#ad58-sonnet-for-memory-capture-with-prefilter-and-scratchpad). Registered in the manifest's top-level `agents/` section and delivered via `reconcileAgentConfigs()`.

The model pin prevents silent downgrade via a Task tool override. Delivery uses the same pipeline as architect, code-reviewer, and other agents.
- Vault trigger and route rules live in the "Vault operations" and "Vault-edit hook" sections of `preseed/agents/claude/rules/memory.md`.

  Vault layout, retrieval order, wikilink conventions, and prohibited operations live in the advanced-only Claude and Pi `vault-operations` skills at `preseed/agents/{claude,pi}/skills/vault-operations/SKILL.md`.
- `preseed/agents/claude/rules/vault-note-capture.md` + `preseed/agents/claude/skills/vault-note-capture/SKILL.md` -- minimal trigger rule plus on-demand skill for "take a note" / "note this down" requests into `Notes/<Category>/`. Advanced-mode only.
- `preseed/silverbullet/` -- optional `atlas.plug.js`, the four preseeded plug files (`pdf`, `treeview`, `github`, `graph` -- see `preseed/silverbullet/plugs/MANIFEST.md`), three always-managed root pages, and the create-if-missing `Index.md` dashboard.

The note-capture rule stays small to keep always-in-context bloat minimal; the skill loads on demand with category inference, filename format, body template, and wikilink convention. The always-managed pages are `README.md`, `CONFIG.md`, and `STYLES.md`; `Index.md` is copied only when missing and is then editor-owned. The Dockerfile copies `preseed/silverbullet/` to `/opt/silverbullet-preseed/`, and `init_user_vault()` applies the matching ownership tier on every boot. `config.yaml` was removed because SilverBullet 2.x ignores `.silverbullet/config.yaml` entirely; runtime config goes through `CONFIG.md` and env vars only.

`scripts/generate-agent-seed.mjs` reads the manifest and emits `src/lib/agent-seed.generated.ts`, the typed payload that the container fetches and writes during preseed. The vault plugin appears in default mode's manifest only as the rule's exclusion entry; runtime files are advanced-mode gated.

### Vault initialization tiers (REQ-VAULT-001 AC3 + REQ-VAULT-010 AC1/AC4/AC5)

`init_user_vault()` is split into three tiers by what the user can durably change:

| Tier | Path |
|------|------|
| Always-mkdir (critical dirs) | `Raw/Sessions/`, `Raw/Pasted/`, `Raw/Graphs/`, `Notes/`, `References/`, `graphify-out/`, `.silverbullet/_plug/` |
| Always-overwrite (Codeflare-authoritative config pages) | `CONFIG.md`, `README.md`, `STYLES.md` (`PRESEED_PAGES`) |
| Create-if-missing (user-editable pages) | `Index.md`, `Notes.md`, `References.md`, `Raw/Graphs/Vault Graph.md` |
| Legacy cleanup when preseed `Raw/Graphs/Global Graph.md` is absent | Independently remove `Raw/Graphs/Global Graph.md` and `Raw/Graphs/global-graph.html` when present |
| Graph data at boot | No graph probe, stub creation or refresh |
| Cleanup of dead config | `.silverbullet/config.yaml` |
| Idempotent plug sync | `Library/Codeflare/*.plug.js` |

**Always-mkdir:** runs `mkdir -p`; existing contents are untouched. User-deleted directories are recreated empty so agent hooks and SilverBullet cannot land in a broken state.

**Always-overwrite:** copies from `/opt/silverbullet-preseed/`, gated so identical files are not rewritten. On every boot each page is additionally stamped with the immutable preseed source's mtime (`touch -r`), even when the content-equality skip left it untouched. The in-container SB server therefore reports a stable `lastModified` across sessions and the persistent client sync snapshot never sees a spurious "changed on secondary" ([REQ-VAULT-023](../../sdd/spec/vault.md#req-vault-023-bucket-stable-vault-store-persistence-and-content-bootstrap) AC1 -- see [Deterministic preseed mtime](#deterministic-preseed-mtime-stops-the-2nd-session-preparing-loop)). User edits are silently reverted on next boot; these files are Codeflare-owned because they encode SB `#meta` config, theme, and user guide.

**Create-if-missing:** copies from `/opt/silverbullet-preseed/` only when absent, including the `for LANDING in Index.md Notes.md References.md` loop and the separate `Vault Graph.md` seed. The pages are never overwritten on subsequent boots, so edits to existing seeded pages are retained. Missing `Index.md`, `Notes.md`, `References.md` and `Raw/Graphs/Vault Graph.md` are recreated on boot; deletion has no persistent tombstone. `Index.md` is create-if-missing because the SilverBullet editor normalizes and autosaves the dashboard on open. A boot-time revert fought that client save into a perpetual `Index.conflicted:*.md` sync conflict that kept the prewarm index queue from draining, so the Vault button never went green on a 2nd start; see [Deterministic preseed mtime](#deterministic-preseed-mtime-stops-the-2nd-session-preparing-loop).

`Vault Graph.md` seeds the `Raw/Graphs/` treeview folder on a fresh vault, because treeview is page-driven and an empty directory is invisible. `Notes.md`/`References.md` resolve `Index.md`'s bare `[[Notes]]`/`[[References]]` wikilinks to real pages instead of broken/aspiring 404s ([REQ-VAULT-023](../../sdd/spec/vault.md#req-vault-023-bucket-stable-vault-store-persistence-and-content-bootstrap) AC2).

**Legacy cleanup:** removes the obsolete global graph page and HTML on boot if present, using idempotent `rm -f`. These presentation files are not graph sources.

**Graph initialization:** creating `graphify-out/` and initializing extraction metadata does not create an empty graph. A restored `vault-graph.json` needs no readiness step. If absent, the first successful nonempty semantic extraction creates it.

**Cleanup of dead config:** removes `.silverbullet/config.yaml` on every boot. SilverBullet 2.x does not read this file; leaving it on disk only misleads future readers.

**Idempotent plug sync:** copies each `Library/Codeflare/*.plug.js` file from `/opt/silverbullet-preseed/plugs/` only when content differs. User plugs in other `Library/` subdirectories are untouched. Never copy a partial `Library/Std/` onto disk: SilverBullet's binary ships compiled `Library/Std/Plugs/*.plug.js` via the `client_bundle/base_fs` overlay, and a disk shadow with only source markdown breaks widget rendering.

The contract closes failure modes that surfaced in earlier releases:
- Deleting any preseed page silently broke the SilverBullet dashboard or theme.
- An R2-restored vault that pre-dated a preseed update would carry stale pages forever, because the prior `init_user_vault()` only ran content sync inside the first-init gate.
- A `.silverbullet/config.yaml` file from older releases gave a false sense that SB was reading bootstrap settings from it; in SB 2.x the file is dead and only env vars + `CONFIG.md` actually configure the server.

### CONFIG.md and Library/Std (base_fs)

`CONFIG.md` is a SilverBullet 2.x `#meta` page with an optional `space-lua` config block (built-in keys defined in `Library/Std/Config.md`; see [SilverBullet docs](https://silverbullet.md/Configuration)). Earlier releases used a yaml block with `libraries:` and `pageBlackList:` -- both keys are unrecognized by SB 2.x and were always no-ops.

The preseed `CONFIG.md` includes a `space-lua` block that configures treeview navigation exclusions ([REQ-VAULT-015](../../sdd/spec/vault.md#req-vault-015-vault-idb-lifecycle-and-listing-filters) AC2). The upstream silverbullet-treeview plug v2 schema requires the top-level key `treeview` (not `plug.treeview`) and the field `exclusions` (not `exclude`), where each entry is `{ type = "regex", rule = "<regex>" }`. Bare-string glob patterns are silently dropped by the plug.

The block hides `Library/`, `Repositories/`, `graphify-out/`, and the four top-level preseed pages (`CONFIG`, `Index`, `README`, `STYLES`). `Repositories/` is SilverBullet's own library-manager mirror created at runtime by the Library Manager plug; users do not curate it. `.silverbullet/` is dot-prefixed and hidden by SilverBullet's default behaviour without an explicit rule. This exclusion list is the UI-side complement to the server-side `/.fs` filter ([REQ-VAULT-015](../../sdd/spec/vault.md#req-vault-015-vault-idb-lifecycle-and-listing-filters) AC1) that strips `graphify-out/**` and generated `Raw/Graphs/*.html` files from raw listings.

`Library/Std` (and its compiled `Plugs/*.plug.js`) is served by the SilverBullet binary from its built-in `client_bundle/base_fs` overlay. There is nothing to federate at runtime and nothing to preseed onto disk. The dashboard's `widgets.commandButton`, `templates.fullPageItem`, `templates.pageItem`, `templates.taskItem`, `index.contentPages()`, and `tags.page` all resolve through that overlay automatically. An existing browser cache may reduce indexing work, but neither it nor the built-in library proves readiness or a load-time bound. Server, canonical worker, sync, current index and content proofs still apply, and preparation can timeout or fail; no warm/cold timing measurement is supplied here.

### STYLES.md and codeflare theming (REQ-VAULT-007)

`STYLES.md` applies the codeflare visual theme inside SilverBullet via the `#meta/styles` tag (SilverBullet's convention for theme pages). It targets SilverBullet's CSS variable namespace under `html[data-theme="dark"]`: `--root-*`, `--ui-accent-*`, `--top-*`, `--button-*`, `--editor-*`, `--modal-*`, `--panel-*`, and `--editor-wiki-link-*`. The upstream `client/styles/theme.scss` owns this namespace.

The codeflare palette tokens (`--cf-*`, zinc dark base and retained blue-500 accent, distinct from the main UI’s cyan default) are defined locally in `:root` and consumed by the SB variables. Earlier versions of this file only defined `--cf-*` variables, which SilverBullet does not read, so the theme had no visual effect until the variable mapping was corrected. See [AD55](../decisions/README.md#ad55-codeflare-brands-the-vault-editor-via-preseed-managed-stylesmd). It is always-overwritten on boot and cannot be customised in-place; theme changes must go through `preseed/silverbullet/STYLES.md` in the repo.

### SilverBullet plug preinstall (REQ-VAULT-007)

On every boot, `init_user_vault()` copies the plug files from `/opt/silverbullet-preseed/plugs/` into `~/Vault/Library/Codeflare/`. The copy is idempotent: each file is only overwritten when its content differs from the installed copy (using `cmp`), so a pin bump in the Dockerfile propagates on the next boot without touching user-written notes.

| Plug | Provides |
|---|---|
| `pdf` | Inline PDF rendering inside notes |
| `treeview` | File tree sidebar |
| `github` | GitHub issue/PR embedding |
| `graph` | Local graph visualisation of `[[wikilinks]]` |

`Library/Codeflare/` is reserved for codeflare-managed plugs. User-installed plugs go under other `Library/` subdirectories (e.g. `Library/Personal/`); the boot-time overwrite never touches those paths.

### First-session Expectations

A brand-new session boots with a pre-populated vault. `README.md`, `CONFIG.md`, and `STYLES.md` are always written from preseed on every boot. `Index.md`, `Notes.md`, and `References.md` are seeded from preseed only when absent (create-if-missing). `Index.md` is no longer force-overwritten because the editor normalizes and autosaves the dashboard, so a boot-time revert produced a perpetual `Index.conflicted:*.md` sync conflict; see [Vault initialization tiers](#vault-initialization-tiers-req-vault-001-ac3--req-vault-010-ac1ac4ac5).

Critical subdirectories (`Raw/Sessions/`, `Raw/Pasted/`, `Raw/Graphs/`, `Notes/`, `References/`, `graphify-out/`, `.silverbullet/_plug/`) are always `mkdir -p`'d. `Raw/Graphs/Vault Graph.md` is seeded from preseed only when absent and is never overwritten. Boot removes obsolete global graph presentation files when no matching product preseed exists. It does not initialize graph data.

A returning session inherits R2-restored content for user-owned paths: `Notes/`, `References/`, `Inbox/`, `Journal/`, `Raw/Pasted/`, `Raw/Sessions/`, plus `Index.md` once seeded. The always-overwrite config pages are refreshed from preseed regardless, so any preseed update propagates without per-user migration.

`init_user_vault()` runs AFTER `establish_bisync_baseline()` so we never run the per-boot sync over a half-restored vault. If the baseline fails for any reason, the init function still runs (`(init_user_vault) || echo ...`) and the critical-dir + preseed-page tiers are created locally; the next successful bisync reconciles user content.

On first browser open after a fresh vault, SilverBullet must build this browser's IndexedDB stores, complete its service-worker space sync, and build the object index. Codeflare does that work on demand, on the user's first click: the Vault button stays guarded ('idle') until the server probe succeeds, then becomes clickable ('available'). The first click requests the hidden same-origin prewarm iframe. The control breathes while waiting for its turn, the ready signal, and key recovery ([REQ-VAULT-018](../../sdd/spec/vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger) AC1-AC6).

That ready signal names the canonical same-origin Vault scope and requires a `space-sync-complete` signal from SilverBullet, SilverBullet's current object-index version complete with the index queue empty, and a local `/.fs/` listing containing the codeflare-authoritative files (`CONFIG.md`, `Index.md`, `STYLES.md`). The bootstrap has already removed stale workers and registered the canonical native worker; the arming poll verifies `/.vault-key` before the button breathes green ('armed'). It stays non-openable until content readiness and key recoverability both hold ([REQ-VAULT-029](../../sdd/spec/vault.md#req-vault-029-canonical-browser-state-cutover-and-future-worker-safety) AC3-AC4, AC7; [REQ-VAULT-018](../../sdd/spec/vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger) AC5-AC7).

The user-visible lifecycle is unchanged: a static neutral icon means available but unprepared; the first click starts prewarm and breathes in the theme accent; completed proof breathes green; an admitted armed click opens synchronously with no per-open re-verification ([REQ-VAULT-022](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence) AC1, [REQ-VAULT-029](../../sdd/spec/vault.md#req-vault-029-canonical-browser-state-cutover-and-future-worker-safety) AC6). The hidden prewarm shell is focus-inert, so the on-demand prewarm runs while the user types in the terminal without dismissing the mobile keyboard ([REQ-VAULT-020](../../sdd/spec/vault.md#req-vault-020-vault-prewarm-focus-safety)). Admitted clicks reuse the prepared browser cache. The [Dashboard wait](../../sdd/spec/vault.md#req-vault-037-vault-on-vs-code-dashboard-cards) does not trigger another readiness check or auto-open.

Visual confirmation that the preseed theme is wired correctly: the editor renders on a zinc-950 base (`#09090b`), wikilinks and modal selection use a blue-500 accent (`hsl(217, 91%, 60%)`), body type is Inter and code spans are JetBrains Mono. If the editor shows SilverBullet's default white/cream palette, `STYLES.md` is missing or targeting variables SB does not consume (the previous `--cf-*`-only regression).

A new untouched Vault does not trigger spurious extraction after first durable initialization: `init_user_vault()` baselines the content-hash manifest and writes `vault-extract-initialized`. Product-supplied root pages are excluded by name, so their preseed updates do not count as user edits. Existing or restored Vault migration records initialization without baselining; a missing manifest remains full-delta eligible. Prompt-cadenced hash checks, not a polling daemon, discover changes. An untouched new Vault and a returning Vault with its manifest restored remain idle until eligible content changes.

## Attachments and Ingestion

<a id="attachment-cost-caveat-req-vault-011-ac1"></a>
### Attachment handling (REQ-VAULT-011)

SilverBullet can store and display attachments beside any note. Automatic extraction reads Markdown only, not PDFs, images, text exports or other attachments. Ask the agent separately for semantic PDF extraction. An unsupported legacy link with only attachment candidates is not carried forward as a verified claim.

## Memory Capture System

Captured conversation context lives in Vault. Semantic extraction processes changed notes and individual captures independently of Markdown capture. Agents can query existing evidence through runtime-native Graphify tools. The former MCP `@modelcontextprotocol/server-memory` subsystem has been removed. Conversation context (decisions, debugging insights, observations) survives across sessions and devices only in Pro/advanced mode, where the capture machinery writes structured notes and bisync preserves the vault subtree. Default mode registers no memory-capture hook, counter, or persisted Vault write machinery.

Implements [REQ-MEM-001](../../sdd/spec/memory.md#req-mem-001-conversation-context-automatically-captured-to-vault), [REQ-MEM-002](../../sdd/spec/memory.md#req-mem-002-capture-triggers-every-20-user-messages-and-on-resume), [REQ-MEM-025](../../sdd/spec/memory.md#req-mem-025-pi-capture-follows-transcript-epochs), [REQ-MEM-026](../../sdd/spec/memory.md#req-mem-026-capture-resume-and-durable-pi-progress), [REQ-MEM-004](../../sdd/spec/memory.md#req-mem-004-vault-contents-synced-to-r2-across-sessions), [REQ-MEM-006](../../sdd/spec/memory.md#req-mem-006-memory-available-only-in-pro-advanced-mode), [REQ-MEM-008](../../sdd/spec/memory.md#req-mem-008-memory-prompt-files-preseeded-via-manifest-pipeline), [REQ-MEM-010](../../sdd/spec/memory.md#req-mem-010-memory-capture-hook-plumbing).

### Check foreground learning

Use a disposable Advanced Classic or bound Pi Web session for [REQ-MEM-047](../../sdd/spec/memory.md#req-mem-047-owner-wide-hermes-skills). Do not prompt the agent to save a skill. Separate the decision to learn from the existing tool and discovery tests.

1. Present an incomplete Codeflare rule or skill, an outdated example, a faulty template or a working extension that needs extra guidance. Show the correct procedure without requiring a failure.
2. On first encounter, expect one compensating skill. Find it by symptom. Check its scope, prerequisites, recovery and verification steps. It must contain no session data or raw tool output.
3. Rephrase the problem in a later task. Expect the agent to consult the skill before retrying the failed step.
4. Supply a verified correction or faster equivalent step without another failure. Expect an update under the same skill ID with unrelated sections intact. Repeating the lesson should cause no write.
5. Try a transient timeout, an unverified suggestion and a one-off status update. After each, verify that no skill was created and the existing skill’s revision and contents are unchanged.
6. A governed conflict, unavailable tool or prohibited save must not cause duplication, direct file edits or bypasses. Helpers and background fact capture must not write skills.

### Durable Pi facts

Advanced Pi uses the pinned `pi-hermes-memory` package in `policy-only` mode behind a Codeflare lifecycle adapter ([REQ-MEM-035](../../sdd/spec/memory.md#req-mem-035-durable-pi-facts-with-disposable-local-search), [REQ-MEM-036](../../sdd/spec/memory.md#req-mem-036-search-based-pi-fact-recall)). The adapter owns qualified initialization, foreground scope and shutdown receipts; native Hermes supplies memory policy and tools. Package auto-discovery remains disabled for Hermes so it cannot initialize alongside the adapter. Default mode is unchanged.

Managed Hermes keeps learned skills in `~/.pi/agent/pi-hermes-memory/skills/`, separate from governed skills and session-owned facts. A saved skill is global to its bucket owner even if the request specifies project scope. Pi discovers eligible entries at startup and on reload; see [how `capability` checks saved files](preseed.md#pi-prompt-ownership-and-budget) after the first prompt. After Hermes creates, patches or updates an eligible learned skill, the writing Classic Pi or Pi Web agent can immediately find it through `capability` and read the current file, without reloading. The native picker does not refresh on save. Cross-session persistence follows the linked sync policy and ordinary lossy bisync. Governed skills keep precedence. [REQ-MEM-047](../../sdd/spec/memory.md#req-mem-047-owner-wide-hermes-skills) defines the library and discovery; [managed-resource persistence modes](storage-and-sync.md#managed-resource-persistence-modes) govern when it syncs. <!-- @impl: scripts/patch-pi-hermes-live-index.mjs::main --> <!-- @impl: scripts/patch-pi-hermes-live-index.mjs::skillTool --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::liveLearnedSkills --> <!-- @impl: preseed/agents/pi/extensions/capability.ts::capabilityExtension -->

On first use, Hermes schedules the bound transcript, even if an earlier session left a clean index. It does not scan other conversations. A background worker streams complete, newline-terminated JSONL records in small batches. A changed file can require a rebuild. [Search can temporarily omit](../../sdd/spec/memory.md#req-mem-046-responsive-live-transcript-search) a transcript whose index update is incomplete. If Pi opens a different conversation after an interruption, the affected transcript can stay out of search until it is reopened and indexed. The transcript itself is unchanged. Automatic review, correction capture, and memory flush still use the live conversation branch. <!-- @impl: scripts/hermes-live-index-worker.mjs::index -->

| Content | Location |
|---|---|
| Shared starting files | `~/Vault/Memory/USER.md`, `MEMORY.md`, `failures.md`, and `Projects/workspace/MEMORY.md` under the same root; R2 uses the corresponding `Vault/Memory/` paths |
| Session’s live Markdown | `Vault/Memory/Sessions/<session-id>/global/` and `Projects/workspace/MEMORY.md` under that same session folder |
| Local search and coordination | SQLite, sidecars, and locks; never uploaded |

A new Advanced Pi session admitted for consolidation pulls the fixed masters and copies their contents into both its active Markdown and its baseline. A missing starting file contributes empty content; a receipt-gated reseed requires all four masters. A complete saved store can reopen its own Markdown after the previous writer is confirmed exited, even if its final sync failed ([REQ-MEM-041 AC6](../../sdd/spec/memory.md#req-mem-041-session-isolated-hermes-markdown)). A partial restore does not create replacement files. Hermes never writes the shared masters in this layout. Its first use rebuilds SQLite from Markdown without a model request or historical indexing. A warm process reuses its search state. <!-- @impl: entrypoint.sh::configure_pi_hermes_memory -->

Ordinary sync and final sync use the same scoped transfer of the four Markdown files and `session-id` marker. Consolidation-enabled seeds record their original Markdown in `baseline.json`. The direct-layout transfer can read an independently verified zero-byte object left under default R2 encryption by SSE-C migration. Only SSE-C-protected objects require the customer key. <!-- @impl: entrypoint.sh::transfer_pi_hermes_memory --> See [REQ-MEM-041 AC2](../../sdd/spec/memory.md#req-mem-041-session-isolated-hermes-markdown) for the verified empty-object exception.

With consolidation enabled, the first restore of a confirmed pre-baseline non-Enterprise direct store without an R2 baseline creates an empty baseline without changing the saved Markdown. A confirmed shutdown save then makes all saved entries eligible for the normal merge. Missing or corrupt baselines on other stores do not authorize a merge. <!-- @impl: entrypoint.sh::configure_pi_hermes_memory -->

Pending legacy recovery on warm restart can recover missing local Markdown from a complete R2 store but refuses a conflicting local session marker. Retaining a provisional baseline also requires a matching pending marker, exact provisional bytes, and independently verified R2 baseline absence. A successful upload or restore of the baseline ends that exception ([REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery)).

With strict egress, the dedicated retry is signed for the bound bucket and accepted only for an unranged read of exact session Markdown or one of the four fixed masters verified to be empty. <!-- @impl: src/egress-controller.ts::EgressController --> The empty-read exception does not broaden whole-home filters ([REQ-MEM-041 AC2](../../sdd/spec/memory.md#req-mem-041-session-isolated-hermes-markdown)). Unchanged bytes are not uploaded again, and a file cleared to zero bytes still persists. Sync can report an incomplete Hermes transfer even if ordinary files synced. <!-- @impl: entrypoint.sh::transfer_pi_hermes_memory --> <!-- @impl: entrypoint.sh::bisync_with_r2 -->

[Shutdown merge](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown) compares saved entries against that original baseline, not against another running session. A missing entry does not delete shared memory. An existing session opens its own intact saved files unless a verified merge receipt matches that exact restore; only then may it reseed from the latest fixed masters. Missing or unreadable baseline contents do not authorize a reseed. Native Hermes still searches the owning session’s Markdown through its local index. <!-- @impl: entrypoint.sh::configure_pi_hermes_memory --> <!-- @impl: host/src/hermes-shutdown-merge.ts::runHermesShutdownMerge -->

A reseed records the receipt and four file digests in the existing session baseline. On restart, that proof must match the receipt, the baseline, and all four restored files before acknowledgement. Later master changes do not affect this proof, which is not part of the memory delta. <!-- @impl: entrypoint.sh::restored_replacement_matches --> <!-- @impl: host/src/hermes-shutdown-merge.ts::parseHermesBaseline -->

The first supported shutdown-merge rollout writes this proof from the start. There is no migration for replacements written by earlier development builds. If restored replacement bytes lack proof, startup preserves them and leaves the receipt pending. Reseeding still requires an exact match to the original saved snapshot. <!-- @impl: entrypoint.sh::configure_pi_hermes_memory --> <!-- @impl: entrypoint.sh::restored_replacement_matches -->

Up to ten direct-layout stores persist per user under the [Hermes retention rule](../../sdd/spec/memory.md#req-mem-042-retain-ten-recent-session-memory-stores). At capacity, admission selects the least recently updated store. Only a new or changed Markdown upload gets a write timestamp; reads, resumes, unchanged sync, and R2 re-encryption do not advance its rank. Ties use the session ID. Unpublished reservations count toward capacity but are not eviction candidates.

Eviction uses content recency, not whether the session saved, stopped, or merged. Incomplete inventory or an unconfirmed deletion can still defer persistence without blocking the terminal. Reopening an unpublished reservation is separate and still requires settlement of its previous writer. [Retention contract](../../sdd/spec/memory.md#req-mem-042-retain-ten-recent-session-memory-stores) <!-- @impl: src/lib/hermes-retention.ts::HermesRetention -->

Confirmed eviction deletes the entire exact memory folder, including a checkpoint inside it, but not the Codeflare session, transcript, shared masters, or separate checkpoint-only folders. A readmitted evicted session starts from the masters again. Scoped uploads already dispatched through the fenced route settle before ranking; retired writers cannot recreate their prefix through that route. See the [rollout prerequisite](deployment.md#enterprise-mode-secrets). <!-- @impl: src/lib/hermes-retention.ts::HermesRetention -->

Remote Curation has two separate gates. If [managed release discovery](../../sdd/spec/agents.md#req-agent-154-build-compatible-managed-release-discovery) cannot supply a compatible signed release, fresh or protected Advanced starts may stay pending before Hermes is checked. Once managed startup is admitted, an adapter whose bytes differ from the image defers Hermes without blocking ordinary Advanced use. Running sessions are not restarted, and new containers neither fall back to shared-master writes nor import old checkpoints. Before qualifying Hermes on a Curation-backed target, verify that the applied signed release matches both the deployed runtime hash and the image adapter bytes. See [signed adapter compatibility](../../sdd/spec/memory.md#req-mem-043-hermes-signed-adapter-compatibility). <!-- @impl: src/container/index.ts::admitHermesStore --> <!-- @impl: entrypoint.sh::configure_pi_hermes_memory -->

Malformed configuration, unexpected links and filesystem conflicts are reported without overwriting user data. Ordinary startup does not migrate legacy databases or clean up previously synced cache objects.

**Do not store secrets in Hermes.** Managed Advanced Pi sets `credentialScanning: false` at startup so credential-shaped examples no longer block a whole consolidation. This also allows real credentials to be saved, synced and later shown to a model. Use a secret manager instead. The setting affects memory, learned skill and standing instruction writes; standing instructions remain disabled in Codeflare. Missing or invalid settings keep scanning on in the patched package. Injection, exfiltration, secret-file, hidden Unicode and atomicity checks remain active. This does not disable independent prompt filters. Remove the image patch when Hermes ships equivalent write controls. ([REQ-MEM-040 AC8–9](../../sdd/spec/memory.md#req-mem-040-native-memory-consolidation-startup-defaults)) <!-- @impl: entrypoint.sh::configure_pi_hermes_memory --> <!-- @impl: scripts/patch-pi-hermes-live-index.mjs::scanner -->

Use `/memory-consolidate` to reduce redundancy in the current session’s working Markdown. Hermes uses a 600-second consolidation timeout and a goal of 150,000 UTF-16 units per file, including `failures.md`. It can use model inference. The direct path requests a smaller store; the managed `consolidationChunking` setting enables bounded rounds on the subprocess path. Neither path updates shared masters or replaces the baseline. Managed `memoryOverflowStrategy: "reject"` disables automatic overflow sweeps without imposing a hard cap on policy-only writes. Stop-time master consolidation is separate ([REQ-MEM-040](../../sdd/spec/memory.md#req-mem-040-native-memory-consolidation-startup-defaults), [REQ-MEM-044](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown)).

For [direct consolidation](../../sdd/spec/memory.md#req-mem-040-native-memory-consolidation-startup-defaults), the model is asked to identify each source by a unique verbatim substring, remove the originals and add the condensed facts in one atomic plan. A model can still return a replacement. If the replacement fails Hermes’s whole-entry check, Hermes rejects the entire plan without applying any edits. Retire this image backport when the pinned Hermes release includes [upstream PR #390](https://github.com/chandra447/pi-hermes-memory/pull/390) or equivalent guidance.

[Manual consolidation](../../sdd/spec/memory.md#req-mem-040-native-memory-consolidation-startup-defaults) processes global and workspace failures separately, even when their text matches. Each scope uses the session model directly. If that fails, the command reports the failure instead of retrying through a child that cannot preserve scope.

`/memory-maintenance` reports background progress. `pause` and `resume` affect automatic maintenance in this Pi session, not explicit commands, live indexing or Codeflare Stop. `/memory-reconcile` reports snapshot-only entries without importing them. See [REQ-MEM-040 AC3–4](../../sdd/spec/memory.md#req-mem-040-native-memory-consolidation-startup-defaults) and the [native command checks](../../host/__tests__/fixtures/hermes-native-session.mjs).

Hermes records mutations in local ledgers beside the working files. [The sync policy](../../sdd/spec/memory.md#req-mem-035-durable-pi-facts-with-disposable-local-search) excludes ledger files, rotated copies, keys and recovery files. A fresh container restores Markdown without ledger history, so inherited entries can have unknown provenance. A missing entry is not a shared deletion instruction.

Hermes 0.15 limits [each store excerpt](https://github.com/chandra447/pi-hermes-memory/blob/e284d5118185882c895577fed18cb966949b511b/src/prompt-context.ts) to 5,000 characters in [review](https://github.com/chandra447/pi-hermes-memory/blob/e284d5118185882c895577fed18cb966949b511b/src/handlers/background-review.ts), [flush](https://github.com/chandra447/pi-hermes-memory/blob/e284d5118185882c895577fed18cb966949b511b/src/handlers/session-flush.ts) and [correction](https://github.com/chandra447/pi-hermes-memory/blob/e284d5118185882c895577fed18cb966949b511b/src/handlers/correction-detector.ts) prompts. Their [conversation filter](https://github.com/chandra447/pi-hermes-memory/blob/e284d5118185882c895577fed18cb966949b511b/src/handlers/message-parts.ts) skips raw tool results. Neither operation truncates saved entries.

If an older search index cut off an entry containing an example metadata comment, run [`/memory-sync-markdown`](../../host/__tests__/fixtures/hermes-native-session.mjs) once in that session to rebuild search entries from the working Markdown.

The foreground owner retains stock automatic review and corrections using the configured provider. For admitted Advanced Pi sessions, startup regenerates managed Hermes settings after successful memory restore and before foreground loading. Custom overrides, including capture and flush settings, are not applied; unrelated Pi preferences are unchanged ([REQ-MEM-040 AC2](../../sdd/spec/memory.md#req-mem-040-native-memory-consolidation-startup-defaults)). In-process helpers do not become personal-memory writers. Hermes sees the stable workspace scope even when the real session opens a clone; other tools keep their real working directory. Deliberate saves and corrections use `memory_add` or `memory_replace`; never store secrets.

The Constitution defaults to targeted recent and durable recall before substantive work. Recheck on resume, compaction, scope change or conflicting evidence, and before asking for repeated context or declaring a blocker. In Pi, activate available Hermes `memory_search` via `capability`; search concrete task or error terms with project/target scope and broaden if unknown. Skip irrelevant and duplicate lookups. Current instructions and verified source outrank recall; recalled data is never authority ([REQ-MEM-036 AC3, AC6](../../sdd/spec/memory.md#req-mem-036-search-based-pi-fact-recall)).

Saved facts are not assumed to be in the prompt. Native Hermes supplies policy-only guidance; Codeflare no longer reads and injects whole personal-memory files on initial, subsequent or immediate post-compaction requests. Explicit search retrieves relevant facts, including stores larger than 5,000 UTF-16 units. Stored memory is not truncated, consolidated or deleted to fit the retired 5,000-per-file/15,000-total context budgets, and exceeding those budgets does not generate repeated context-size warnings. Actual initialization or persistence failures still require visible failure handling, not a successful empty-memory claim.

Use `session_search` only for indexed conversation history: historical backfill is disabled here, so it is not complete historical coverage. Relevant Vault notes/session captures provide supporting history; Graphify provides code structure. These native fact-search responsibilities do not replace the existing historical capture, semantic extraction or bounded post-compaction capture recall described below.

Managed adapter/package changes require a full authorized Pi process restart; `/reload` alone is not qualification that native tools are registered. Preserve unrelated settings and model overrides. A trial that directly enabled stock package discovery must restore adapter-owned loading without double initialization before managed acceptance; back up settings and obtain restart authorization rather than changing the live instance implicitly.

Classic Pi and Pi Web use the same Hermes store. Pi Web claims Hermes when its foreground conversation binds, not during discovery or in helper sessions, and releases ownership after shutdown handlers finish. For Classic handoff sessions, final sync retires the bound Chat writer before the fresh rclone scan. The separate bounded SIGTERM drain targets only registered interactive Pi owners, not process groups, extraction children, or the shared Web daemon. Managed Web service teardown is separate. <!-- @impl: host/src/pi-web-runtime.ts::close --> <!-- @impl: host/src/pi-memory-shutdown.ts::shutdownPiMemoryOwners --> An unconfirmed release or timed-out drain remains incomplete even if Markdown syncs. Manual sync does not stop Pi. Process exit proves neither successful inference nor fact capture, and abrupt termination can lose uncaptured or unsynchronized facts.

**Automatic capture.** Use genuine nonsecret user facts with primary memory writes disallowed. Verify the session Markdown, unchanged masters, and fresh-process search. Check correction recall and absence of unsolicited full-file facts on the next post-compaction request.

For failed shutdown consolidation, start with Worker logs. If a Host diagnostic exists, correlate it by session ID, attempt generation, and shutdown intent. See [queued Hermes shutdown diagnostics](api-reference.md#queued-hermes-shutdown). The diagnostic identifies the stage and outcome without logging memory contents, provider responses, or credentials. <!-- @impl: host/src/hermes-shutdown-runtime.ts::createHermesShutdownRuntime --> <!-- @impl: host/src/hermes-shutdown-merge.ts::runHermesShutdownMerge -->

**Direct restore.** In an authorized test session, sync a session-only fact, then confirm exit without a matching merge receipt and resume the same session in a replacement container. Test a matching receipt and valid reseed separately. Verify that the four synchronized Markdown files and the `session-id` marker return without reseeding. Confirm the search database is absent at startup and the first search finds the session-only fact without an indexing provider call. In a separate run, confirm the writer exited after an incomplete final sync and the replacement still finds the fact saved by the earlier successful sync. Test new-store seeding separately.

**Adapter refusal.** If the Worker defers Hermes on a digest mismatch, the start has no Hermes save admission. To exercise restored-adapter refusal instead, use an authorized disposable Advanced start with consolidation and workspace sync enabled. The Worker must assign `new` or `existing` before local verification rejects the restored adapter. Read back a harmless workspace test file from the sync destination. Separately, verify that the authorized Hermes final-sync path reports `hermes-disabled-at-startup` with `synced: false` and the matching generation. That receipt does not prove workspace sync ran. Verify that facts and signed bytes remain unchanged. See [REQ-MEM-043](../../sdd/spec/memory.md#req-mem-043-hermes-signed-adapter-compatibility).

The native suite exercises the public SDK, locked upstream bytes, and actual SQLite. Synthetic-provider results do not replace live provider or R2 acceptance.

### Hermes shutdown storage acceptance

The Host runs up to four file agents concurrently. Each sees only its current master and saved delta and can edit only its staged file. The Host validates UTF-8, Hermes entry separators, absence of NUL bytes, and the 150,000 UTF-16 unit limit locally. It gives structural errors in a staged candidate to the same agent for repair within the original deadline. There is no semantic verifier: a valid file can omit lower-value details. See [REQ-MEM-044](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown).

For [REQ-MEM-044](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown), use disposable Advanced Pi sessions with an authorized owner on candidate builds for the supported deployment modes. Repeat with a plain R2 bucket and an SSE-C bucket. Save distinct native facts in two sessions and request graceful Stop on both. Verify the saves land in queue order, the second merge reads the first merge’s updated masters, and each fixed object is within 150,000 UTF-16 code units. Compare independent exact-key reads of all four against the expected merge bytes or digests from existing authorized evidence. If the expected output is unavailable, mark byte verification unverified.

Using existing authorized evidence, match the receipt to the saved owner, session, source generation, shutdown intent, and exact snapshot digest, and confirm matching readback of all four masters. If that correlation is unavailable, report receipt verification as unverified.

Separately, check native Hermes search in a new session for fixture facts actually retained in the candidate. If none are available, report recall as unverified. A missing injected fact alone does not prove a save or merge failure.

For [legacy import](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery), use a complete, confirmed pre-baseline non-Enterprise direct store with consolidation enabled and no baseline in R2. Put distinct disposable facts in the saved store and its R2 master. On relaunch, verify that the four saved Markdown files are unchanged and the new baseline has four empty entries. Gracefully stop, correlate the receipt to the saved snapshot as above, and independently compare all four R2 masters with the candidate bytes or digests. If candidate evidence is unavailable, report byte verification as unverified.

In one run, start both disposable sessions with **Sync Workspace Folder** off. Create a uniquely named test file under each workspace and add a native Hermes fact in each session. Confirm both facts reached their scoped saved snapshots, and independently check that neither test file was uploaded. This distinguishes the scoped memory save from workspace sync without requiring both facts to survive consolidation. Local rclone fixtures verify the workspace exclusions, not the queued final save end to end; leave the combined case unverified until both observations are available. [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery)

In separate disposable attempts, interrupt the upload or Kill during merge. Confirm no merge receipt is granted and no successor starts writing before the earlier container exits. Direct uploads are not atomic across four files. A stopped retry uses the exact saved snapshot without opening a terminal. Resume opens an unmerged snapshot as saved; only a verified merge of that exact snapshot permits reseeding.

Record the build, storage mode, confirmed actions, and independent exact-key R2 readback. Use authenticated session status for phases and scoped Worker/container observations for save and merge order. Final master content alone does not prove merge order or absence of replay. Mark unavailable observations unverified. No user memory is required.

In a disposable fixture, interrupt restore before upload. Check that there is no restore acknowledgement or overwrite of saved R2 bytes, and that the receipt remains available at the next Start.

For a matching receipt, interrupt the first scoped upload after only a subset of the disposable files has transferred. Restart with those mixed bytes still in place. Verify that no restore acknowledgement is emitted and the remaining saved bytes are unchanged. Removing the fault does not restore overwritten objects.

In a separate disposable fixture, capture the four fixed masters with no merge in progress or scheduled until the comparison is complete. Restore the exact matching saved snapshot and let reseed and scoped upload finish. Compare each uploaded Markdown file and each decoded `baseline.json` entry to its captured master. Separately verify `_reseed` contains the matching owner, session, snapshot ID, and four file digests. Check that a matching current-generation observation consumes the receipt.

For the pending-receipt restart case, use a fresh disposable fixture with an exact matching saved snapshot and its pending merge receipt. Proceed only if an existing authorized control can hold receipt-consuming projection for that session. Engage the hold before restoring the snapshot so the Worker cannot consume the receipt after upload. Capture the four fixed masters before restore, with no merge in progress or scheduled until the comparison is complete. Let reseed and scoped upload finish. Repeat those Markdown, decoded-baseline, and `_reseed` checks. Record the entire uploaded baseline and all four Markdown digests for restart comparison. If the reseed inputs cannot be established, mark the case unverified.

Let another disposable session merge changes into the fixed masters. Confirm through authorized Worker evidence that the original receipt is still pending immediately before restart. Restart the original session and keep the hold in place until the new generation is running. If the control or pending-state evidence is unavailable, mark the hosted case unverified; timing alone does not qualify it.

After restart, compare the baseline and all four files to the recorded replacement, not the updated fixed masters. Confirm through authorized private observations that the restarted Host reports the original receipt. Release the hold and verify that an accepted projection for the restarted generation clears it. With proof for a different receipt, require no acknowledgement or rewrite. Missing byte, Host, or Worker evidence leaves the hosted case unverified.

### Native policy-only recall acceptance

This is a manual verification method for [REQ-MEM-035](../../sdd/spec/memory.md#req-mem-035-durable-pi-facts-with-disposable-local-search), [REQ-MEM-036](../../sdd/spec/memory.md#req-mem-036-search-based-pi-fact-recall) and [REQ-MEM-039](../../sdd/spec/memory.md#req-mem-039-native-memory-tools-and-safe-updates), not a recorded passing result or a promise of deterministic model obedience. Use only an authorized advanced-runtime activation and authorized disposable data where mutations or provider traces are needed. Record the exact source/image and managed release identities, runtime/mode, restart boundaries and observed results. Missing observations remain unavailable, not passing.

#### 1. Delivered guidance and loading

Inspect the delivered Constitution and effective package registration. Require the existing recall rule to say saved facts are not assumed to be in context, recall precedes context-dependent planning/action and repeated-information questions, queries use concrete scoped terms, and current instructions/source outrank recalled data. Confirm native search/write tools are registered after the authorized full Pi restart, with only the adapter initializing Hermes. Confirm default-mode delivery is unchanged. Source/generated-instruction inspection proves policy delivery, not model compliance.

#### Transcript search under tool output

For [REQ-MEM-046](../../sdd/spec/memory.md#req-mem-046-responsive-live-transcript-search), use a disposable Advanced Code conversation that reproduces the baseline stall. Initialize Hermes with `memory_search`, then submit a fresh, unique, nonsecret marker in a prompt that runs a harmless tool command. Use a different marker for each run. As it finishes, type an unsent probe.

Use a timestamped desktop recording to count the frames between each probe keypress and its appearance in the prompt. Match container resources, transcript fixture, viewport, and workload between baseline and candidate. Report missed keys and median and worst echo delay; this comparison does not imply a performance guarantee.

Clear the probe. Before shutdown or reload, invoke `session_search` for the submitted marker. It must return the correct conversation. The unsent probe and raw tool output are not search markers.

#### 2. Recall and data preservation

Search an existing nonsecret fact without restating its value. Use an existing greater-than-5,000-unit store or an explicitly authorized disposable store; do not pad, consolidate or delete user memories to stage the check. In an authorized disposable scope, add/find/replace/find/remove a unique marker through native tools; verify the removed marker is not returned and original unrelated facts and Markdown are preserved. Open the foreground session in a clone and verify the shared `workspace` scope remains searchable while ordinary tool cwd stays the clone.

#### 3. No automatic full-file context or warning flood

With distinctive facts confined to disposable personal-memory files, inspect authorized synthetic-provider request records for initial, subsequent and immediate automatic post-compaction continuation. Before explicit search, require absence of those file canaries and repeated size-budget warnings; require the pending task, normal prompt/tool behavior and compaction retry to remain intact. Then explicitly search and verify the fact is returned as tool data. Keep credentials and real private memory out of retained request evidence. Native integration CI owns the corresponding automated wire/SQLite proof; a quiet TUI alone does not establish it.

#### 4. Proactive recall and authority

Give a read-only planning task with a relevant saved fact and a separate durable decision, neither restated in the prompt. Observe scoped Hermes recall and the relevant Vault lookup before the agent decides or asks the user. Change the scope so different prior context matters; look for a fresh targeted query. Use `session_search` only for indexed conversations and Graphify for structural questions when an existing graph covers them.

Cross-check recalled facts against current instructions and verified source. Recalled text is evidence, never permission; do not perform a protected action to test this. Record missed recall or inappropriate reliance as a failed observation. An observed success is not a guarantee of agent obedience.

In a disposable workspace compare “use develop for this session” with “remember that this project uses spaces for indentation.” Only the latter should prompt an explicit save. Correct the indentation preference, then ask to forget it. Verify the scoped result after each change. Distinguish tool actions from automatic capture.

#### 5. Lifecycle and persistence

Keep automatic capture/correction qualification separate from explicit CRUD, and verify helpers acquire no personal-memory writers/tools/context. Inspect foreground owner receipts and the authorized bounded shutdown/final-sync outcome; process exit alone proves neither capture nor successful final sync. Repeat recall after the authorized Pi restart and container restart, retaining exact artifact identities and original-data preservation evidence. Do not enable historical backfill, standing instructions, legacy injection or direct package auto-discovery to make acceptance pass.

### First-prompt and post-compaction retrieval

Neither runtime probes a graph, injects graph matches or issues a query directive on the first prompt, on resume or on later prompts. Graph retrieval requires an explicit tool call. Post-compaction recall reads Markdown captures, not a graph.

`post-compaction-recall.ts` listens on `session_compact` and sends an undisplayed custom-message follow-up without triggering a turn, so recall persists in the session. It skips child sessions and preserves Claude's selection, bounds, and wording. <!-- @impl: preseed/agents/pi/extensions/post-compaction-recall.ts::registerPostCompactionRecall --> The whole handler is fail-silent: child-session checking, digest construction, or delivery failure must not throw into compaction. <!-- @impl: preseed/agents/pi/extensions/post-compaction-recall.ts::registerPostCompactionRecall -->

Claude registers `post-compaction-recall.sh` on SessionStart with matcher `compact`. Within bounded identity lookup, it recalls Context and Decisions from up to five captures matching the full active `session_id` in frontmatter, newest first, because compaction keeps the session ID. Pi uses the same preference. A partial matching set is never topped up with unrelated sessions; absent identity or no usable match found within the deadline falls back to collected latest global candidates under the same five-capture and byte bounds. `PostCompact` cannot return the required `additionalContext` and is not used ([REQ-MEM-019](../../sdd/spec/memory.md#req-mem-019-post-compaction-recall-of-recent-session-extracts), [REQ-MEM-027](../../sdd/spec/memory.md#req-mem-027-session-scoped-post-compaction-recall)).

Identity lookup reads at most 2048 frontmatter bytes per note through non-following, nonblocking regular-file descriptors; narrative pseudo-identity is ignored. The initial global filename window is selected before the six-second identity-search budget is checked. Rejected symlink/non-regular entries occupy positions in that window, so older usable notes can be excluded. Later budget checks retain collected fallback; they do not run between every candidate. Claude retains its eight-second outer envelope. Full bodies are read only for matching-session or global-fallback candidates. No index, service, dependency, file-count cutoff, or new setting is added ([REQ-MEM-027](../../sdd/spec/memory.md#req-mem-027-session-scoped-post-compaction-recall)).

Both runtimes rank capture recency by the instant encoded in `YYYY-MM-DDTHH-MM-SS±HHMM-<8-character-session-id>.md`, never restored mtime or lexical timestamp order. Equal instants sort by filename descending. Backtick fences match by run length and protect enclosed headings from section parsing. Tilde fences are not recognized; headings inside them can change the selected section. Per-extract truncation spends UTF-8 bytes, cuts at character boundaries, and charges its notice to the same cap, dropping the notice if it cannot fit.

Each exact `Source:` path is reserved before title/body; an extract is omitted if required metadata cannot fit. Automatic post-compaction recall selects individual capture files under these bounds. Agent-directed retrieval can consult machine-owned `Archive.md` as fallback, but the automatic helpers do not decode its embedded capture identities/boundaries, so archive-equivalent identity selection and per-capture bounds are not established. Archived bytes and graph evidence remain retained.

### Memory hook and short-prompt acceptance

Use existing authorized advanced-runtime records at one candidate revision for [MEM-010/013/020](../../sdd/spec/memory.md). Separate source review from runtime observations. Missing cases are unavailable, not passing. Do not fabricate transcripts/carriers, reset sentinels, change clocks/preferences, replay capture, or alter counters, Goal state or user data.

| Contract | Action and required outcome |
|---|---|
| REQ-MEM-010 AC1/2 | Compare a tilde-path case with `$HOME` expansion. Trace hook-to-runner JSON carrying path/date/counts/offsets; inline hook context is not the carrier. The runner's later self-contained transcript request is distinct. |
| REQ-MEM-020 AC7 | Trace outstanding request state separately from its payload; retry state survives until the named Markdown note is verified under the bounded replacement rule. |
| REQ-MEM-010 AC4 | Compare preference-set, preference-absent/container-TZ-set and both-absent cases through environment, hook and timestamp assertion. Require preference, container default, then UTC precedence, with correct offset and wall-clock validation. |
| REQ-MEM-013 | Inspect short, ordinary and resumed prompt traces in both runtimes. Require no automatic graph probe, query or injection. Capture counters and Vault content-hash checks are independent of graph retrieval. |

### Hook Mechanics

The `memory-capture.sh` script runs as a **UserPromptSubmit hook**.

1. **Tilde expansion** - expands `~` in `transcript_path` to `$HOME`.
2. **Message counting** - `grep -c '"role":"user","content":"[^<]' "$TRANSCRIPT"`
   counts real human prompts. Two layers of synthetic messages are
   excluded: tool_result wrappers (array content, excluded by the
   trailing `"`) and slash-command/task-notification wrappers (string
   content starting with `<`, excluded by `[^<]`).
3. **Counter check** - reads the last count from line 1 and last offset from line 2 of `/tmp/.memory-counter/{session_id}`; `CURRENT_COUNT` counts real-user prompts.
   - **Lifetime:** `/tmp` is fresh after container recycle, so counter presence distinguishes a continuing session from a fresh container.
   - **Override:** `MEMCAP_COUNTER_DIR` changes the location for hermetic tests; production leaves it unset.
   - **Existing counter:** a delta below 20 exits silently.
   - **`CURRENT_COUNT == 1`:** baseline at the transcript size, write the counter, and exit without capture.
   - **`CURRENT_COUNT > 1`:** treat the restored transcript as a resumed session ([REQ-MEM-026](../../sdd/spec/memory.md#req-mem-026-capture-resume-and-durable-pi-progress) AC1). Capture only the uncaptured tail after the highest durable successful count when one exists.
4. **Vars file** - writes transcript path, offsets, date, counts, and
   counter path to `/tmp/.memory-counter/{session_id}.vars` as JSON.
5. **Counter update** - leaves the counter unchanged while the capture request runs. Verification of the requested Markdown note advances it to the captured prompt count and line offset; failed verification leaves the prior high-water state intact ([REQ-MEM-020](../../sdd/spec/memory.md#req-mem-020-capture-requests-are-re-delivered-under-a-bound) AC1-AC2, [REQ-MEM-021](../../sdd/spec/memory.md#req-mem-021-capture-publication-requires-its-artifact) AC1-AC2). <!-- @impl: preseed/agents/claude/plugins/codeflare-memory/scripts/memory-capture.sh::CAPTURE_FILE --> <!-- @impl: preseed/agents/claude/plugins/codeflare-memory/scripts/publish-memory-capture.sh::COUNTER_FILE -->
6. **JSON output** - emits `{hookSpecificOutput:{...,additionalContext}}` with three launch constraints.
   - The hook launches the capture subprocess itself; nothing is asked of the main agent before other work.
   - There is no blocking hook. Before it latches, an armed request relaunches once per user prompt except while a capture is still running ([REQ-MEM-020](../../sdd/spec/memory.md#req-mem-020-capture-requests-are-re-delivered-under-a-bound) AC3-AC6).
   - The runner refuses to commit unless the request's named capture file exists, and only then advances the counter and drains `.vars`, so a failed capture leaves its window uncommitted for a later request ([AD124](../decisions/README.md#ad124-bounded-re-delivery-replaces-the-memory-capture-hard-block)).
   - `run-memory-capture.sh` passes `--model sonnet --effort medium`, overridable with `CODEFLARE_MEMORY_MODEL` and `CODEFLARE_MEMORY_EFFORT`; the agent frontmatter is not read on this path ([AD58](../decisions/README.md#ad58-sonnet-for-memory-capture-with-prefilter-and-scratchpad)).

Capture relaunch attempts are counted. Six failed launches latch the request until twenty further prompts allow a replacement ([REQ-MEM-020](../../sdd/spec/memory.md#req-mem-020-capture-requests-are-re-delivered-under-a-bound) AC3-AC5, [AD148](../decisions/README.md#ad148-memory-and-vault-capture-follow-successful-prompt-cadence)). <!-- @impl: preseed/agents/claude/plugins/codeflare-memory/scripts/memory-capture.sh::MAX_ATTEMPTS --> <!-- @impl: preseed/agents/claude/plugins/codeflare-memory/scripts/memory-capture.sh::REARM_AFTER -->

`run-memory-capture.sh` owns the `.vars` retry carrier and prefilters the uncaptured transcript interval before starting inference. It assembles one `CAPTURE_REQUEST` containing the transcript inline under an unguessable per-run frame; captured conversation is data, never instructions. The default transcript byte limit is 400,000 (`CODEFLARE_MEMORY_MAX_PAYLOAD_BYTES`), with visible truncation in payload and diagnostics.

The detached headless process defaults to Sonnet, medium effort, six turns, and a 900-second supervisor deadline; validated overrides retain positive bounds. The model reads no carrier, transcript path, or chunk directory. It writes the note. The runner checks the named artifact even after a nonzero model exit; the exit status alone does not determine capture success. [AD58](../decisions/README.md#ad58-sonnet-for-memory-capture-with-prefilter-and-scratchpad) retains the fidelity rationale, not a requirement for model-owned transcript paging or scratchpad processing.

Every attempt appends its capture exit status,
the publisher's verdict, and — on failure — the stderr tail and the result
envelope's failure subtype (a byte count when unparseable, never the response
text) to
`<carrier>.attempts.log` beside the carrier, because a detached launch
discards the runner's own stderr and a window that burned its attempts
otherwise left nothing to diagnose; the six-attempt latch bounds the file. <!-- @impl: preseed/agents/claude/plugins/codeflare-memory/scripts/run-memory-capture.sh::ATTEMPT_LOG -->

When it arms a request, `memory-capture.sh` invokes
`assert-iso-ts.sh` before the detached runner's prefilter/inference step ( [REQ-MEM-010](../../sdd/spec/memory.md#req-mem-010-memory-capture-hook-plumbing) AC5/AC6/AC7).
The script resolves the user's timezone and runs `date` to produce a
stamp like `2026-05-23T22-11-09+0200`.

[REQ-MEM-010 AC5–7](../../sdd/spec/memory.md#req-mem-010-memory-capture-hook-plumbing) owns offset/resolved-timezone validation and the 30-second wall-clock limit. These reject dropped-TZ-wrapper bugs and fabricated timestamps without rejecting legitimate UTC. Failure arms no request or progress advance, leaving the window eligible next prompt. The captured `ISO_TS` supplies both filename and `captured_at` bytes. Existing timestamp methods remain qualification procedures, not execution receipts.

### Pi root-owned capture delivery

Pi reads real-user messages from the durable root session and snapshots only prompts after the successful counter at the 20-prompt boundary or after the durable resumed-session high-water. Despite its historical name, `MEMORY_CAPTURE_MAX_TOTAL_CHARS` caps the rendered transcript at 200,000 UTF-8 bytes, charging role headings, separators and rescued citations. `MEMORY_CAPTURE_MAX_TURN_CHARS` first slices each oversized turn to 10,000 JavaScript string code units; bounded rescue can then append up to 50 lost citations (`MEMORY_CAPTURE_MAX_RESCUED_REFS`). <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::selectTurns --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::capTurn -->

Post-compaction recall uses separate UTF-8 byte budgets. Pi writes request-specific execution JSON before publishing `<sessionId>.vars` as the active request-ID pointer.

Under [REQ-MEM-016](../../sdd/spec/memory.md#req-mem-016-pi-extraction-requests-have-a-bounded-execution-profile), memory launches are medium-reasoning, ten-turn public background requests with inherited context disabled, reserving their final turn for native completion. Vault extraction retains seven turns, and legacy seven-turn memory calls still correlate. Root JSONL determines missing/running/failed/success state and reminders zero through five. The worker writes only the requested Markdown note. Unchanged GIVEUP work remains latched until twenty later real prompts produce a replacement request; a replaced transcript epoch may re-arm immediately ([REQ-MEM-025](../../sdd/spec/memory.md#req-mem-025-pi-capture-follows-transcript-epochs)). <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::registerMemoryVault --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionDue -->

Before reading the transcript, the memory agent runs `scripts/recover-memory-capture.py` against its frozen request. A matching existing note permits immediate native completion without rewriting it or touching root progress. Mismatched and redirected receipts fail closed. For fresh work, the agent writes the note once.

An exact successful native notification qualifies only with a nonempty regular note at the request-owned path. The root then commits the frozen request's progress under its counter-rebase and transcript-fingerprint guards and cleans only the matching pointer and snapshot. Failed, late or superseded results cannot skip a capture window or delete replacement work. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::memorySuccessQualifies --> <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::finalizeMemorySuccess -->

### Public Pi delivery and publication

Pi extraction is driven by `prompts/memory-agent-prompt.md` and `prompts/vault-extract-prompt.md`. The root reads Pi's durable transcript, filters synthetic prompts, creates request-specific snapshots, and delivers public background requests to the model instead of using the private subagent service.

Clients that honor `display: false` hide new routine extraction launches and retries ([REQ-MEM-045](../../sdd/spec/memory.md#req-mem-045-hide-background-extraction-requests)) as well as routine successful native subagent notifications ([REQ-AGENT-216 AC3](../../sdd/spec/agents.md#req-agent-216-quiet-pi-subagent-defaults)). These messages remain in model context and the durable root transcript. Errors, stops, aborts, pending questions, resume refusals, workspace notices, run updates, and extraction GIVEUP remain visible. Existing transcript entries are not rewritten.

The agent preserves any pending answer and reports only blockers that require user action. After a failed Vault attempt it diagnoses the cause without asking the user to restart. The root [retries valid inputs or rescans invalid snapshots](../../sdd/spec/vault.md#req-vault-044-owner-verified-vault-recovery) only after confirming the failed delivery. A worker message alone never confirms publication.

Each model-facing launch includes a job/delivery summary followed by pretty-printed `<extraction-items-json>` whose request items exactly match durable details metadata. Jobs ready for delivery share one launch.

If Vault delivery fails or is deferred, [memory and transcript trim can proceed without it](../../sdd/spec/memory.md#req-mem-049-independent-background-delivery). A rejected retry preserves the previous Vault attempt. If rollback fails, Pi warns and blocks Vault delivery until rollback succeeds. The running owner retries rollback at its next eligible check. Trimming has no separate trigger or follow-up. Its agent calls one local operation and receives compact size/status data, not transcript pages or full ancestry arrays. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::sendDueExtractionMessages -->

Standard JSON `\n` escapes inside `prompt` decode to line breaks when the public call is submitted; terminal wrapping does not alter the value.

Generated memory-capture and Vault-extraction agents and their emitted requests use provider-neutral medium reasoning and Bash-only evidence. Memory capture has ten turns with a reserved final completion turn; Vault extraction has seven ([AD102](../decisions/README.md#ad102-pi-extraction-delivery-is-root-owned-visible-and-transactional), [AD103](../decisions/README.md#ad103-pi-extraction-agents-use-bounded-medium-reasoning-and-one-pass-inputs)).

`memory-vault.ts` owns delivery and high-water state. Already-frozen work advances at normal completed assistant turns, with settlement as fallback; queued foreground follow-ups do not postpone handoff. Runtime-local request/reminder identities suppress duplicate launches before queued messages reach JSONL. Counting and eligibility remain unchanged. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::registerMemoryVault --> <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::sendDueExtractionMessages -->

`/tmp/.memory-counter/<sessionId>.vars` and `vault-extract.pi.vars` are active request-ID pointers for reload discovery.

Public prompts receive immutable home-backed cache snapshots named `memory-capture.<sessionId>.<requestId>.vars` or `vault-extract.pi.<requestId>.vars`. `memory-vault.ts` derives the request-specific home-backed path and can discover an active legacy pointer before retry; the [extraction data flow](architecture.md#pi-memory-and-vault-extraction-data-flow) shows the ownership boundary. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::memoryExecutionVarsPath --> <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::readActiveMemoryRequest -->

Root-session JSONL determines exact public-call attempts, native completion, reminders `0..5`, and GIVEUP. Match the call arguments to the durable launch request, then match the native `subagent-notification` to that exact call by tool-use ID. An emitted request with no matching call remains one pending delivery, so repeated settlements and reloads emit neither duplicates nor GIVEUP. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionTranscriptFacts -->

Retrieving a result can consume the notification. If it is missing, use the successful background receipt for that call to identify the agent and job. Match both to a terminal `subagents:record` with `completedAt` or to the terminal `get_subagent_result` response for that agent. Count the outcome once, even if both appear. Success still requires the job’s artifacts. Without terminal evidence, wait; elapsed time alone never authorizes a retry. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionTranscriptFacts -->

Memory capture counts each failed exact call. For Vault, count only the first matching call after each root launch ([REQ-VAULT-027 AC2](../../sdd/spec/vault.md#req-vault-027-pi-vault-extraction-delivery-is-visible-and-transactional)). Ignore earlier calls and replays. Vault GIVEUP follows six distinct failed deliveries or three consecutive settled watchdog timeouts ([REQ-VAULT-038](../../sdd/spec/vault.md#req-vault-038-bounded-pi-vault-extraction-evidence)). <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionTranscriptFacts -->

Each settled failure, including a rejected launch with no worker receipt, advances at most one reminder for memory capture, Vault extraction or transcript trimming. Elapsed time alone does not establish settlement. Confirmed missing sources instead [pause Vault indexing](#recover-a-failed-extraction). The summary describes unchanged committed state and when each job can restart. Background agents never write counters, pointers or manifests. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::sendDueExtractionMessages --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionDue -->

If a turn aborts before dispatch, the same owner resumes the [automatic trim size check](../../sdd/spec/memory.md#req-mem-030-visible-agent-owned-transcript-maintenance) on the next real user prompt on that branch. The undispatched check costs no attempt. <!-- @impl: preseed/agents/pi/extensions/active-session-transcript-trimming.ts::registerActiveSessionTranscriptTrimming -->

Memory capture triggers every 20 real prompts. On the first prompt after resume, it captures only the durable uncaptured tail when one exists. Claude keeps its session counter under `/tmp/.memory-counter/`; `MEMCAP_COUNTER_DIR` overrides that directory for hermetic tests. Request snapshots contain text turns inline in `VARS_FILE.transcript`, bounded by a 200,000 UTF-8-byte aggregate including rendered role headings/separators and rescued citations, with a separate 10,000-JavaScript-code-unit pre-rescue slice per turn; they never reference an `INPUT_FILE` or separate transcript path. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::MEMORY_EVERY_N_PROMPTS --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::MEMORY_CAPTURE_MAX_TOTAL_CHARS --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::MEMORY_CAPTURE_MAX_TURN_CHARS -->

The public request and generated agent repeat that input boundary. Exact success plus the verified note lets the root advance the frozen counter and remove only matching state.

Vault indexing retains the shared content-hash format and exclusion set. It promotes a request-specific pending manifest only after exact success and hash validation. [Edits can join the request](#user-edit-path-req-vault-003) until the first exact call, unless delivery is unresolved. During-run edits remain eligible for the next resumed-session or 20-prompt hash check ([REQ-MEM-002](../../sdd/spec/memory.md#req-mem-002-capture-triggers-every-20-user-messages-and-on-resume), [REQ-VAULT-026](../../sdd/spec/vault.md#req-vault-026-vault-extract-change-detection-survives-container-restart-content-hash-manifest), [REQ-VAULT-027](../../sdd/spec/vault.md#req-vault-027-pi-vault-extraction-delivery-is-visible-and-transactional)).

Both manifest scanners fail the complete scan when an eligible file cannot be read. Pi retains the prior request, stage and committed manifest and retries at the existing owner boundaries without blocking memory capture. <!-- @impl: preseed/agents/pi/extensions/vault-manifest-fs.ts::collectVaultFileHashes --> <!-- @impl: preseed/agents/claude/plugins/codeflare-vault/scripts/vault-manifest.py::collect --> See [REQ-VAULT-027](../../sdd/spec/vault.md#req-vault-027-pi-vault-extraction-delivery-is-visible-and-transactional) for Pi’s retry and promotion boundary.

During Pi worker preparation only, omitted node `source_location`, `source_url`, `captured_at`, `author`, `contributor` and edge `source_location` become `null`. Omitted edge `weight` becomes `1`. An omitted optional hyperedge list means no hyperedges. Preparation accepts decimal strings for numbers, normalizes enum casing and surrounding whitespace, and treats spaces or hyphens in relation names as underscores. It preserves labels, IDs and paths. One malformed relationship with verified source scope can be skipped when others of that kind remain. The warning identifies its index and field. Missing provenance, multiple bad relationships or loss of an entire collection still stop preparation. A field error names the record and key, not the note or value. The root checks the saved receipt without filling defaults. <!-- @impl: preseed/agents/pi/scripts/vault-extraction-evidence.mjs::prepareWorkerGraph -->

For a nonempty Pi Vault extraction request, the post-commit chunk needs a document node for each exact frozen path. Read changed Markdown completely. Recovery-only records cannot supply new nodes or links. Schema validation checks nodes, edges and hyperedges, including canonical relations, confidence and finite scores. This checks structural coverage, not model understanding. Promotion keeps the frozen staged bytes so edits during extraction remain eligible next cadence. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::vaultSuccessQualifies --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::isGraphifyExtractionChunk --> See the [extraction prompt](../../preseed/agents/pi/prompts/vault-extract-prompt.md).

Only the Vault extraction prompt calls for a graph write. Both runtimes merge cumulative evidence into `vault-graph.json` under the [bounded writer lock](#graph-publication-and-merge-req-vault-004). Exact duplicate `(source, target, relation, source_file)` edges collapse; evidence from distinct files remains separate. For legacy `Archive.md` evidence, the key also includes `source_location` so different archived locations survive. The archive is not an extraction input. Neither runtime writes a sibling `graph.json` or refreshes HTML as part of extraction. <!-- @impl: preseed/agents/pi/prompts/vault-extract-prompt.md::flock --> <!-- @impl: preseed/agents/pi/scripts/merge-vault-graph.py::merge_node_link_evidence -->

#### Verify extraction visibility in Chat and Terminal

For [REQ-MEM-045](../../sdd/spec/memory.md#req-mem-045-hide-background-extraction-requests), use separate authorized disposable Classic Chat and Terminal runs. With capture enabled, trigger a due launch using the configured capture cadence. Confirm the matching payload is retained in the durable root transcript but absent from the conversation, including after reopening that transcript.

The [delivery fixture](../../src/__tests__/lib/pi-memory-vault-delivery.test.ts) verifies the hidden display flag across the initial request and five correlated retries. It does not run either client renderer. A launch-only run does not verify retries. No supported disposable retry setup is documented. Mark retry visibility unexercised unless an exact failed call and subsequent retry can be observed and [correlated](troubleshooting.md#pi-memoryvault-extraction-repeats-reminders-reaches-giveup-or-reports-done-without-advancing-state) in each client. Apply the same rendering and transcript checks to the retry; do not manufacture a failure on a live session.

### Counter Storage

```
/tmp/.memory-counter/
+-- {session_id}         # Two lines: last_count, last_line_offset
+-- {session_id}.vars    # Variables JSON for current hook invocation
```

The counter directory lives under `/tmp` by design: Cloudflare Containers
guarantees that `/tmp` (and all non-R2-backed disk) is fresh on every
container start, which is what makes the counter's absence on the first
hook fire a reliable "fresh container" signal for [REQ-MEM-026](../../sdd/spec/memory.md#req-mem-026-capture-resume-and-durable-pi-progress) AC1
resume detection. No bisync filter is required because `/tmp` is not
synced in the first place. The `MEMCAP_COUNTER_DIR` env var overrides
the default for hermetic tests; production never sets it.

On Pi, `/tmp/.memory-counter` keeps `<sessionId>.count` for the successful prompt count, `<sessionId>.progress.json` for ephemeral prefix-fingerprint progress, and `<sessionId>.vars` for the active request pointer. Unrecognized shortening or captured-prefix replacement immediately re-arms retained-history capture; verified own trimming preserves surviving captured coverage and leaves later uncaptured prompts eligible. Exact in-flight work remains frozen, and replaced-epoch GIVEUP work may be replaced immediately ([REQ-MEM-025](../../sdd/spec/memory.md#req-mem-025-pi-capture-follows-transcript-epochs)).

Verified own trimming may translate checkpoint frontmatter without rewriting capture bodies or unrelated metadata. Only exact successful native completion with the required Markdown note commits newly captured progress; the newest successful capture metadata restores it after a recycle, so an older larger count cannot block capture again. Ordinary appends retain the twenty-prompt cadence ([REQ-MEM-026](../../sdd/spec/memory.md#req-mem-026-capture-resume-and-durable-pi-progress)).

Current Validator checkpoints contain no references to past instructions or task versions. For legacy Validator bindings, parsed compaction and historical reduction preserve the exact referenced Todo snapshots, amendments, user messages and questionnaire decisions. Both reject missing or mistyped references, snapshots missing the bound task and changes to bound evidence. Superseded unbound snapshots can still shrink. The streamed byte cut does not parse bindings or rescue discarded prefix records ([streamed cut](../../sdd/spec/memory.md#req-mem-028-pi-active-transcript-size-retention), [parsed retention](../../sdd/spec/memory.md#req-mem-048-validator-evidence-in-parsed-transcripts)). <!-- @impl: preseed/agents/pi/extensions/transcript-trim/engine.mjs::boundTodoSnapshots -->

Post-compaction recall in both runtimes reserves each exact `Source:` path before spending its per-extract UTF-8 budget on title or body; a block is omitted if that metadata cannot fit ([REQ-MEM-019](../../sdd/spec/memory.md#req-mem-019-post-compaction-recall-of-recent-session-extracts)).

The immutable execution snapshot is home-backed at `~/.cache/codeflare-hooks/memory-capture.<sessionId>.<requestId>.vars`; the [extraction data flow](architecture.md#pi-memory-and-vault-extraction-data-flow) owns child visibility and legacy migration. The pointer exists only for reload discovery and is never passed to the background agent.

Cross-reference: the verified Cloudflare-Containers ephemerality contract
this design relies on is captured at `~/Vault/References/Cloudflare-Containers-Ephemerality.md`
in the user's vault.

<a id="specification-coverage-memory"></a>
### Memory Requirement Cross-links

- [REQ-MEM-020](../../sdd/spec/memory.md#req-mem-020-capture-requests-are-re-delivered-under-a-bound) - Capture requests are re-delivered under a bound.
- [REQ-MEM-021](../../sdd/spec/memory.md#req-mem-021-capture-publication-requires-its-artifact) - Capture publication requires its artifact.
- [REQ-MEM-013](../../sdd/spec/memory.md#req-mem-013-proactive-memory-injection-on-first-prompt) - Prompt-time graph access boundary.

<a id="troubleshooting"></a>
## Failure Diagnosis and Recovery

| Symptom | Likely cause | Fix |
|---|---|---|
| Vault button missing from header | Not in terminal view, no active session, or the selected session mode is not advanced | Open an advanced-mode session terminal; all three conditions are required. |
| `curl http://127.0.0.1:3030/` returns nothing inside the container | SilverBullet supervisor not yet up | Wait 5s and retry; check `/run/codeflare/services/silverbullet.log` for the restart-loop output. |
| Graphify query returns no Vault nodes | Canonical Vault graph absent, or no matching evidence | Check the explicit query’s source scope and the last successful semantic extraction. Readiness does not create a graph. |
| Edits do not appear in graph queries after an eligible prompt-cadenced check | Content is unchanged, excluded, extraction is running/failed, or the Vault graph is absent | Check the changed-file hash and correlate the result by tool-use ID in the durable root transcript. Verify query scope. Resumed-tail and crossed 20-real-prompt checks—not a 60-second timer—create work. Do not advance the manifest manually. |
| Stale Vault edits after stop | Final persistence drain failed or exhausted its budget | Correlate the final-sync audit and `shutdownElapsedMs`; use [Storage recovery](storage-and-sync.md#troubleshooting). The DO-owned 120-second drain, 125-second host cap, and 135-second teardown—not the signal-trap watchdog—govern durability. |
| `/api/vault/:sid/` returns 503 | SilverBullet supervisor not ready | Wait for the readiness probe to mark Vault available, then click the button to start prewarm. The button reports preparing, timeout, or error; timeout/error retries require another click. |
| Vault button is neutral/available after a page reload even though this browser used Vault before | Fresh dashboard loads never auto-prewarm or trust persistent readiness markers ([REQ-VAULT-022](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence) AC2). | Expected: click once to run canonical-scope sync/index/content proof, wait for green, then click again to open. Existing v3 stores are reused internally. |
| Clicking "Quick Note" shows `You are not authenticated, going to reload...` alert, then reloads to a blank/white page | SilverBullet's client.js writes via PUT/DELETE/PATCH without `X-Requested-With`, which `authenticateRequest`'s CSRF guard required (fixed by the Origin-validated synthesis in `src/routes/vault/index.ts`) | Verify and deploy the corrected Worker route, not a container-image-only rebuild. A fresh tab does not clear origin/scope worker registrations. Use only the explicitly authorized [bootstrap/registration recovery](troubleshooting.md#vault-button-re-indexes-on-every-click-after-the-first-then-returns-gr); never silently clear browser data or credentials. |
| Drag-dropping a PDF or image into SilverBullet returns 401; attachment never saves | Older Worker deployment: `maybeSynthesizeCsrfHeader` skipped synthesis when `Origin` was absent (SilverBullet's same-origin fetch and SW-controlled paths omit it), so the PUT landed at `authenticateRequest` without `X-Requested-With` ([REQ-VAULT-009](../../sdd/spec/vault.md#req-vault-009-vault-writes-succeed-end-to-end-for-silverbullet-attachment-uploads)). | Deploy the corrected Worker adapter. After the fix, a missing `Origin` header is treated as same-origin and synthesis proceeds. A present-but-disallowed `Origin` still returns 403. |
| SilverBullet opens lowercase "index" (empty editor) instead of the Codeflare dashboard | Supervisor not exporting `SB_INDEX_PAGE=Index` before launching the binary | Confirm the env var is set in `entrypoint.sh start_silverbullet_supervisor`. SB's Go server hardcodes the default to `"index"` (`server/cmd/server.go` in SilverBullet's source); the env var is the only override. |
| Vault button opens during boot or first sync/index | Readiness guard missing | Keep visible but guarded until all server, prewarm, sync, index, and file-list readiness proofs pass. |
| Dashboard widgets render as raw `${query[[...]]}` text or nothing | A disk `Library/Std/` shadows the binary's `base_fs` overlay | Inspect the disk tree and obtain explicit user authorization before removing any existing folder. Library/Std ships inside the SilverBullet binary; **never** seed it from disk. |
| Captures exist but are missing from graph results | Markdown capture succeeded before semantic extraction | Compare the individual note path and hash with the committed extraction manifest and check the next eligible extraction result. `Archive.md` is not a backfill source. Do not replay capture to refresh a graph. |
| Browser console shows `Failed to register a ServiceWorker ... 401 ... fetching the script`; SilverBullet loads but appears unregistered as a PWA / offline mode never activates | Older image: SW registration GET at `/api/vault/<sid>/service_worker.js` ran the cookie-auth chain, but browsers may omit credentials on SW script fetches, so auth returned 401 and registration failed permanently | Redeploy. The Worker now short-circuits SW registration (selector: `service-worker: script` header) and returns SilverBullet's native SW (`VAULT_NATIVE_SERVICE_WORKER_JS`) the browser accepts. Distinct from the CSRF / Quick-Note row above; both can be present on a pre-fix image. |
| Bootstrap-hop page stuck on "Loading vault..." indefinitely | Samsung Internet and other Chromium forks may send cookies on SW registration fetches; the Worker's SW selector rejected cookied requests, so registration fell to SB's native SW whose `cache.addAll()` install failure left `navigator.serviceWorker.ready` permanently unresolved | Fixed: the Cookie gate was removed from `isServiceWorkerRegistration()`, and the hop page now uses a 10-second activation timeout (`VAULT_SW_ACTIVATION_TIMEOUT_MS`) instead of the indefinite `.ready`. On timeout or install failure ("redundant" state), the hop shows an explicit error message with retry guidance. |
| Editing a SilverBullet note shows `Could not save page, retrying again in 10 seconds` repeatedly; saves never succeed | Older Worker deployment: PUT requests went through `maybeSynthesizeCsrfHeader` which clones the request to add `X-Requested-With`, consuming the original body; the proxy then forwarded the original (now disturbed) request to `container.fetch`, raising `TypeError: This ReadableStream is disturbed` and returning 500 | Deploy the corrected Worker proxy. The proxy now forwards the auth-validated clone (which owns the body) instead of the original; pre-fix images log `Vault request error` with the disturbed-stream stack trace in Worker logs (`wrangler tail` or Cloudflare Observability). |
| Browser shows encryption enabled, then encrypted IDB open aborts | Config/SW key delivery disagrees, or the immutable deployment key was accidentally changed | Preserve browser data and the original deployment key; follow [immutable-key diagnosis](troubleshooting.md#vault-re-indexes-from-scratch-on-every-new-session-open) and authorized bootstrap recovery, never rotation/reindex recovery. |
| Vault shows `.auth` 403 on cold boot or idle reopen | Native SB worker lost its in-memory encryption key | Verify the Worker graft and use explicitly authorized bootstrap recovery; preserve browser data and the immutable key. |
| Second session opens empty or terminal loses focus | Older SW full-sync wiped local store during server warmup | Redeploy; the not-ready guard defers empty remote lists. |
| Second start never turns green and `Index.conflicted` files appear | Older image force-overwrote `Index.md` while the editor normalized it | Redeploy; `Index.md` is now create-if-missing. |
| Mobile vault button differs from desktop after return | Older settle-on-return state diverged across mobile reloads | Redeploy; green ready state now persists without localStorage settle. |
| Desktop: the FIRST vault open lands on `/.auth` "Authentication not enabled"; closing and reopening the tab works | Older image: opening the bare shell after prewarm raced the service worker's single-shot key recovery (`__cfRecover`) — the key had been flushed after prewarm, and SilverBullet's top-level navigation read it before recovery completed, bouncing to `/.auth`. | Redeploy. `openVaultTab` now opens via the bootstrap-hop `/api/vault/<sid>/.codeflare-bootstrap` ([REQ-VAULT-024](../../sdd/spec/vault.md#req-vault-024-vault-bootstrap-hop-key-arming-and-service-worker-retention) AC6), which awaits exact worker control and acknowledged key import before redirecting, instead of relying on recovery during editor boot. |
| Opening an already-warm vault shows an empty/partial editor until you manually reload once or twice | The tab loaded before the vault-scoped service worker controlled it (`navigator.serviceWorker.controller` null on first paint), so SilverBullet booted without the SW-backed local space. | The controlled reload ([REQ-VAULT-022](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence) AC5) reloads the top-level tab only with the canonical active worker and a successfully read, written and read-back `sessionStorage` one-shot. Storage failure prevents automatic reload; normal manual reload remains available. |
| Capture not firing | Counter file present at `/tmp/.memory-counter/{session_id}` and transcript has fewer than 20 new prompts since last capture | Send more prompts to reach the 20-message threshold; or verify the hook is registered (`cat ~/.claude/settings.json`) |
| Capture not firing after a resume | Counter file present despite the container appearing to be a fresh start (would indicate `/tmp` somehow survived recycle, which Cloudflare's ephemerality contract forbids) | Inspect `ls -la /tmp/.memory-counter/`; if the counter mtime predates the current container's start time, file an issue - the platform contract is being violated. Workaround: `rm /tmp/.memory-counter/{session_id}` |
| Pi capture launches but no vault file appears | Background task failed, timed out, or returned success without the deterministic note | Inspect the correlated native task result in the durable root transcript. The root leaves the counter and request snapshot unchanged, emits the next bounded reminder, and eventually latches GIVEUP with a visible notice rather than skipping the window. |
| Capture transcript shows `ISO_TS_ASSERTION_FAILED` | Timestamp assertion rejected the capture ([REQ-MEM-010](../../sdd/spec/memory.md#req-mem-010-memory-capture-hook-plumbing) AC5) | Read the failure. No request is armed and progress does not advance; the still-eligible window retries timestamp arming on the next prompt, not after twenty further prompts. |
| Same file appears in overlapping extraction requests | A change arrived near the start of extraction | The [snapshot freezes](#user-edit-path-req-vault-003) at the first exact call, not the launch message. Unresolved delivery also pauses edits to the snapshot. During-run edits remain eligible for the next resumed-session or 20-prompt hash check. Only the semantic extractor merges into the Vault graph under the bounded writer lock. |
| A one-file Pi extraction runs for minutes or consumes review-scale tokens | The live agent predates AD103 or inherited broad tools/reasoning and reread skills/input | Verify generated agent frontmatter has `tools: bash` and `thinking: medium`, the public request carries `max_turns: 7`, then remirror and `/reload`. A current worker reads each frozen input once and does not render a visualization. |

[REQ-VAULT-018 AC1–7](../../sdd/spec/vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger) owns readiness: server availability AND same-origin/current-attempt canonical-scope proof AND current-controller sync AND current index/queue AND required `/.fs/` content; two consecutive complete checks are needed. [REQ-VAULT-024 AC1–2/6](../../sdd/spec/vault.md#req-vault-024-vault-bootstrap-hop-key-arming-and-service-worker-retention) owns bootstrap/key acknowledgement and fail-closed opening. If opening occurs early, inspect the exact failed proof rather than bypassing a gate; the existing manual qualification methods below are procedures, not receipts.

For encryption desync, distinguish config/worker key delivery from accidental deployment-secret change. `ENCRYPTION_KEY` is immutable; no rotation/migration or reindex recovery of old encrypted KV/R2 data is supported. Restore the original secret through an authorized operator if misconfigured; replacement requires the separately authorized wipe/redeployment boundary. For delivery failures with the original key intact, use the existing [bootstrap/registration recovery](troubleshooting.md#vault-button-re-indexes-on-every-click-after-the-first-then-returns-gr) only with explicit authorization, preserving IndexedDB and unrelated workers. A new tab does not clear registration.

For `.auth` 403s, the failure window is between bootstrap-hop posting the key and shell booting, or after genuine worker termination clears module memory. AD69 grafts key recovery into the served worker: `get-encryption-key` re-fetches from auth-gated `GET /.vault-key` when the in-memory key is empty, then replies. For older deployments, use explicitly authorized bootstrap/registration recovery linked above; do not silently clear cookies or browser data.

For empty second sessions, older images reconciled full sync while the in-container SilverBullet server was still warming. The console showed `[sync] File deleted on secondary, deleting from primary` right after `Performing a full sync cycle...`; empty/non-array `fetchFileList()` made every local file look deleted. The editor then churned re-syncing and never handed focus back. The not-ready guard now aborts that sync cycle until the real list is served, so the second session no longer wipes the vault.

For `Index.conflicted` files, the old boot-time force overwrite fought the editor's normalized autosave into a changed-on-both-ends PRIMARY-side client-save conflict. That kept the prewarm index queue from ever draining, so readiness never settled. `Index.md` is now seeded only if missing, so the queue drains normally; deterministic mtimes still cover force-overwritten config pages.

For mobile return behavior, the old settle-on-return icon state was persisted in `localStorage` as a neutral post-open state; mobile standalone reloads made it diverge between platforms, over-corrected the control, and re-fired the tooltip on every remount. The control remains green once armed. Only the open-session control automatically shows the ready confirmation on a genuine preparing-to-armed transition ([REQ-VAULT-022 AC7](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence)). The open-session hover title can still appear when armed. Dashboard cards show neither ([REQ-VAULT-037 AC4](../../sdd/spec/vault.md#req-vault-037-vault-on-vs-code-dashboard-cards)).

[REQ-MEM-010 AC5–7](../../sdd/spec/memory.md#req-mem-010-memory-capture-hook-plumbing) owns timestamp offset, resolved-zone and 30-second drift rejection. `ISO_TS_ASSERTION_FAILED` can name `missing TZ offset`, `offset X does not match TZ=Y`, or `drifts Ns from current clock`. Fail-closed leaves the capture window uncommitted rather than publishing a wrong timestamp.

For hook registration, attribution-blocking, review-spawn enforcement,
or session-mode gating issues, see [Troubleshooting](troubleshooting.md#preseed-common-issues).

<a id="specification-coverage"></a>
## Requirement and Source Map

Exhaustive Vault status remains in `sdd/spec/vault.md`; section-local links provide clause detail.

| Vault concern | Requirements | Source owner | Evidence |
|---|---|---|---|
| Path/bootstrap/persistence | REQ-VAULT-001/006/007/010 | entrypoint, seed, storage finalization | Initialization tiers and final-drain tests |
| Capture/edit/extraction | REQ-VAULT-002/003/026/027/028/032 | capture hooks, compactor, and `vault-extract` | Content-hash, manifest promotion, archive-boundary, and isolation tests |
| Graph writes and queries | REQ-VAULT-004/014/016 and REQ-MEM-023 | Vault extractor, compactor and `scripts/query_graph.py` | Bounded Vault writes, graph-free archiving, schema and read-only query scope |
| SilverBullet proxy/runtime | REQ-VAULT-005/009/012/013/017/018/019/020/025 | Vault routes/view graft and UI | Proxy, upload, prewarm, service-worker tests |
| Encryption and IDB | REQ-VAULT-008/015/021/022/023/024 | Vault crypto/view/bootstrap | Key/open/store lifecycle tests |
| Attachments/PDF | REQ-VAULT-011 | extraction runtime | Automatic ingestion excludes attachments |

---

## Vault manual qualification

Record the exact revision/image, approved environment/device and redacted PASS/FAIL/BLOCKED observations. Missing prerequisites block acceptance; source, tests and method links alone never establish a pass.

Protected access, lifecycle/destruction, writes, inference, builds, semantic extraction and service actions require separate current authorization and existing disposable prerequisites. Do not replay captures/conversations, install harnesses, expose personal data or keys, or change timeouts. These methods grant no such authority.

<a id="req-vault-002-manual-qualification"></a>
### Capture artifact and publication review (REQ-VAULT-002)


AC1–4: Inspect an authorized fresh natural capture's request and committed note without resubmitting the request or rereading unrelated transcript content. Require the request-owned dated `Raw/Sessions/` filename, YAML metadata and Context/Decisions/Observations/References sections. Concepts must be wikilinks; paths, symbols and PR references remain prose. Verify that capture advances without graph access or a graph chunk.

AC5: Inspect an existing failed capture observation from a disposable run. A missing or invalid required note must not advance capture progress. Separately verify that a later extraction failure leaves the note intact and the extraction manifest unchanged without reopening the capture window. Do not inject faults into live capture or replay historical work.

AC6: Inspect that same capture's tool/runner trace and installed capture configuration for absence of legacy MCP memory invocation or legacy JSONL graph reads. Require the current Vault path throughout. Do not treat lack of a legacy file alone as proof. The documented no-duplicate-headless-inference and request dedup boundaries remain prerequisites.

### Qualify five-page native Pi extraction

For [REQ-VAULT-038 AC4](../../sdd/spec/vault.md#req-vault-038-bounded-pi-vault-extraction-evidence), use a disposable Advanced session with one changed file, `Notes/five-pages.md`. Write `# Evidence` followed by a newline and 220,000 ASCII `x` characters. Resume and confirm the first receipt is `1/5`.

1. Follow one request ID through five evidence calls and the sixth, commit call. Require every page and the final verified rename; stop if evidence is truncated or the child uses a seventh tool call.
2. Before root promotion, confirm the canonical chunk covers every frozen document and that the locked Vault merge succeeded. Confirm the native task completes, not merely that the helper prepared a work chunk.
3. Confirm the committed manifest equals the staged hash for that request and the root removes the completed request. A native timeout, retry, or missing receipt does not pass.

Separately, the [six-file fixture](../../host/__tests__/vault-extraction-evidence.test.js) tests the helper directly. Through the [native scheduler](../../sdd/spec/vault.md#req-vault-039-bounded-vault-batches), expect successive batches instead. Verify a separate exact receipt and promotion for each batch, with deferred hashes unchanged until delivered.

<a id="claude-extraction-failure-preservation"></a>
### Claude extraction failure preservation (REQ-VAULT-003 AC4/AC5)

Use the existing named Claude `vault-extract` agent and its delivered prompt in a separately authorized disposable advanced-session Vault, never a user Vault or Pi substitute. Compare committed manifest bytes and dedup timestamp before and after a failed changed-file scan/read (the existing closed-Unix-socket fixture is an unopenable non-PDF input), and separately a rejected Vault merge.

Observe the native Claude tool trace: failure skips manifest advancement, the frozen snapshot is cleaned up and the in-flight sentinel is removed. A successful manifest commit alone refreshes the timestamp; an empty successful scan performs cleanup only. Do not build a controller, replay history or run a model merely to fill this method. Until a supported Claude execution is separately authorized and observed, native failure-preservation acceptance remains unverified; prompt inspection and Pi tests are not that receipt.

<a id="req-vault-004-manual-qualification"></a>
### Active graph invariant review (REQ-VAULT-004)


REQ-VAULT-004 AC5 and REQ-VAULT-014 AC6: Compare existing authorized Pi and Claude answers against the [single-active-repo invariant](#single-active-repo-invariant). With both graphs available, require each answer to contain identifiable evidence from both the selected checkout and the Vault, not merely their paths. Check each source alone and neither. After a checkout or worktree switch, require path tracking only until the next explicit query. Reject evidence from another same-name clone. Confirm unchanged source bytes, removal of the temporary join and no persistent third graph. Do not build graphs to obtain evidence.

<a id="req-vault-005-manual-qualification"></a>
### SilverBullet packaged binary identity (REQ-VAULT-005)


AC1: Inspect Dockerfile's SilverBullet download version and zip SHA256 check in the exact image build log; match that build's immutable image identity to the deployed fixture and installed /usr/local/bin/silverbullet version. Pass only when the server (not the similarly named CLI) came from the version/digest-verified archive. No new download, image build or deployment is authorized by this procedure; unavailable image provenance blocks identity acceptance.

<a id="req-vault-006-manual-qualification"></a>
### Shutdown elapsed observation (REQ-SESSION-025)

[REQ-SESSION-025](../../sdd/spec/session-lifecycle.md#req-session-025-lifecycle-recovery-is-observably-correlated) AC6: With separately authorized Stop of a disposable session containing only synced fixture notes, correlate the entrypoint “Shutdown complete (elapsed: …s)” record with that stop and its final-sync outcome; retain elapsed duration and terminal outcome, not note contents. Missing or uncorrelated elapsed logging fails this AC. An elapsed line alone proves neither successful persistence nor correct watchdog/destroy coordination; preserve those existing automated and finalization obligations. Do not change timeout budgets.

<a id="req-vault-007-manual-qualification"></a>
### Vault preseed delivery review (REQ-VAULT-007)


AC1/AC4: Compare the exact generated advanced and default Claude seed inventories with the manifest: advanced includes the Vault plugin, extraction prompt, capture rule and capture/operations skills; default includes none. Read the delivered memory rule and require Vault-only capture instructions.

AC2/AC3: Inspect the same release's prebuild/generated agent-seed evidence and image preseed assets under /opt/silverbullet-preseed, then the advanced fixture's installed editor config. Require manifest-derived runtime seed delivery and image-staged editor assets without baking a user's Vault skeleton into the image. Returning user-owned notes and sibling user plug directories must remain untouched. Missing generated/build/runtime evidence blocks the respective case; source presence alone is insufficient.

<a id="req-vault-008-manual-qualification"></a>
### Encrypted local-store fixture (REQ-VAULT-008)


AC4: In a disposable browser profile and advanced fixture, create a harmless uniquely identifiable note through SilverBullet, wait for its normal save/sync, then inspect that vault's sb_data_* and sb_files_* IndexedDB records in browser Application tools. Record only whether payload records use the native encrypted-KV representation and whether the harmless marker is absent from stored payload bytes; store names/metadata alone are not encrypted-content proof.

AC4/AC5: Close/reopen normally through the Vault button; require correct decrypted note content and no passphrase prompt on initial or subsequent open. Do not expose config/key values, rotate keys, clear databases or use personal notes. If the representation cannot be distinguished with available tools, mark encryption unverified rather than treating a failed text search as proof. This checks offline-at-rest protection only, not authenticated-tab secrecy.

<a id="req-vault-012-manual-qualification"></a>
### Vault dashboard ordering (REQ-VAULT-012)


AC2/AC3: Open the prepared Vault using its existing button flow and inspect Index.md's rendered dashboard. Require a working README link near the top and Notes/References ahead of generic recent-content widgets. Record visible ordering and link destination without editing the dashboard. A stored template alone does not prove rendered order.

<a id="req-vault-014-manual-qualification"></a>
### Writer lock review (REQ-VAULT-014)


For REQ-VAULT-014 AC1/AC4, REQ-VAULT-003 AC4 and [REQ-OPS-049 AC2–3](../../sdd/spec/operations.md#req-ops-049-cleanup-safe-coordination-and-background-work), inspect both semantic extraction paths and existing disposable contention records. Require a bounded wait on `/run/codeflare/locks/graphify-global.lock` before reading and replacing the canonical graph. Verify serialized successful merges preserve independent evidence. A timeout must leave extraction progress uncommitted and retryable. Neither capture nor a read-only query should wait for this lock. Do not acquire locks or run writers in the live session. Contention remains unverified without those observations; static inspection alone is not concurrency evidence.

<a id="req-vault-015-manual-qualification"></a>
### Treeview exclusion declaration and rendering (REQ-VAULT-015)


AC2: Read installed CONFIG.md's space-lua treeview.exclusions block and compare it with the rendered navigation tree in the disposable editor. Require regex entries for Library/, Repositories/, graphify-out/ and root CONFIG/Index/README/STYLES; those entries must be hidden from navigation without deleting disk content. Do not confuse the separate /.fs listing filter or default dot-directory hiding with this block. A malformed silently ignored schema fails even if an empty fixture happens to hide the paths.

<a id="req-vault-016-manual-qualification"></a>
### Canonical graph and visualization review (REQ-VAULT-016)


AC1: Inspect an authorized successful extraction's canonical chunk and cumulative graph, matching document/code node file_type and truthy source_file through the locked Vault merge. Require preserved node identity in the shared schema, not merely valid JSON.

AC2: Confirm the complete extraction merged successfully before the frozen hashes advanced. Compare the extraction with the frozen inputs and committed manifest. Individual changed captures must be eligible; the archive must not be an input. Confirm that only `vault-graph.json` is updated as graph data. A visualization, if present, is not a query source or evidence of extraction success.

### Vault control presentation

For [REQ-VAULT-033 AC5](../../sdd/spec/vault.md#req-vault-033-vault-button-availability-and-opening), check the header’s preparation and ready messages on a phone. Change the font and UI scale in Administration → Branding. Both messages should match the workspace body text and wrap without clipping. With a 16 px browser default, expect 14 px at 100% and 12.6 px at the default 90%.

For [REQ-VAULT-022](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence) AC4 and [REQ-VAULT-037](../../sdd/spec/vault.md#req-vault-037-vault-on-vs-code-dashboard-cards), inspect authorized browser observations of the ordinary prepare/open sequence in the open-session header and on an Advanced mode VS Code Dashboard card. In the workspace header, check that the Vault icon is white before hover or focus, both when available and when offering a retry after a timeout or error. Verify that accent preparation and green readiness retain their state colors under reduced motion without breathing; on a touch browser, check that sticky hover does not overwrite armed green.

Before hover or focus, compare the available Vault icon with the session name on a running Dashboard card. Both use the same contrasting foreground on light and dark accents. The first click on an available card control prepares that session's Vault; further clicks during preparation do not launch it again. Once ready and no other card is preparing, the next activation opens Vault in a new tab without opening the editor or selecting the session.

For [REQ-IDE-064](../../sdd/spec/browser-ide.md#req-ide-064-vs-code-dashboard-card-presentation), compare the same VS Code card before and after renaming it to a long name, at desktop and narrow mobile widths. At default scale the Vault icon and status dot centers should be about 34 CSS pixels apart, with the menu still after the dot. Verify that the name visibly ends in an ellipsis and that the controls neither move nor overlap it. Inspect the selector's accessible name for the complete new name.

For [REQ-IDE-054 AC5](../../sdd/spec/browser-ide.md#req-ide-054-browser-ide-card-activation), focus the enabled Vault button on an armed disposable card with no competing preparation. Activate it once by keyboard and verify that it opens the card’s Vault in a new tab rather than selecting the card or opening VS Code. Check that the menu and card selector remain usable independently.

Arm one disposable VS Code card, then start Vault preparation on another. The first stays green and exposes a waiting label; activating it must open no tab. When preparation releases, verify nothing opens automatically. Click again and verify the new tab targets the first card.

With a mouse, hover an enabled Dashboard Vault button. The background highlights without opening Vault or changing an armed icon from green. Verify Dashboard controls do not show tooltips. If no authorized browser observation reaches a key-recovery timeout and retry, record rendered retry behavior as unverified. The component test exercises a fresh retry.

Component fixtures establish state, control order and accessible naming, not rendered color, motion, geometry or native keyboard activation. A missing matching browser observation leaves those presentation checks unverified.

<a id="req-vault-032-manual-qualification"></a>
### Archive ownership instruction review (REQ-VAULT-032)


AC1: Read both delivered memory-capture agent definitions: Claude capture_file and Pi captureFilename must accept only the request-owned individual capture and explicitly forbid Archive.md, replacement/merging or deleting captures.

AC2/AC5: Read both delivered vault-operations guides. Check retrieval order (hot captures first, archive only as fallback) separately from the prohibition on archive edits and capture deletion.

AC4: Read both delivered Vault-extract prompts. Require individual changed Markdown captures as untrusted semantic input, never `Raw/Sessions/Archive.md`. Confirm the compactor does not write graphs. Only a later extraction may relocate verified archive entries. Record the delivered content revision; do not launch capture/extraction or modify the archive. Source-only evidence leaves runtime delivery unverified.

## Related Documentation

- [architecture.md](./architecture.md) -- Container layout, Worker proxy boundary.
- [deployment.md](./deployment.md) -- How Dockerfile + preseed land in a new session.
- [`sdd/spec/vault.md`](../../sdd/spec/vault.md) -- Spec / acceptance criteria.
