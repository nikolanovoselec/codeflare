<a id="agent-preseed-system"></a>
# Agent Environment / Preseed

**Audience:** Developers

Manifest-selected instructions, skills, specialist agents, commands, plugins, and runtime configuration delivered to per-user containers. This lane owns selection, compilation, projection, local assembly, and loading. [Storage & Sync](storage-and-sync.md#durable-seed-reconciliation) owns durable reconciliation; [Vault & Memory](vault.md#memory-capture-system) owns capture, retrieval, and knowledge lifecycle; [Container](container.md) owns supervision.

**Owns:** manifest inputs, session-mode delivery, shared seed compilation, runtime adaptation, seeded reviewer/CI policy, settings/plugin assembly, and image-baked delivery. **Does not own:** durable R2 reconciliation or applied-state publication, GitHub workflow topology, Vault extraction state, conversation lifecycle, public endpoint contracts, or container supervision.

## Contents

- [Mode and Manifest Model](#mode-and-manifest-model)
- [Artifact Inventory and Sources](#artifact-inventory-and-sources)
- [Managed curation ownership](#managed-curation-ownership)
- [Runtime Delivery Pipeline](#runtime-delivery-pipeline)
- [Agent-Specific Projection](#agent-specific-projection)
- [Graphify Toolchain](#graphify-req-agent-023)
- [SDD Bootstrap Contract](#sdd-bootstrap-contract)
- [Failure Diagnosis and Recovery](#failure-diagnosis-and-recovery)
- [Image-Baked Delivery Alias](#image-baked-delivery-alias)
- [Managed-agent qualification](#managed-agent-qualification)
- [Requirement and Source Map](#requirement-and-source-map)
- [Related Documentation](#related-documentation)

<a id="session-modes"></a>
## Mode and Manifest Model

Users choose between **Default** and **Advanced** session modes via
Settings > Session Defaults. The mode controls which preseed files are
deployed on Recreate or new bucket creation.

| Content | Default | Advanced | Advanced on Custom tier |
|---------|---------|----------|-------------------------|
| Memory plugin & rule | No | Yes | Yes |
| Core environment rules (cloudflare-environment, no-local-builds, git-workflow) | Yes | Yes | Yes |
| Compact universal engineering constitution | Yes | Yes | Yes |
| Graphify query capability | Yes | Yes | Yes |
| Graphify conditional routing | No | Yes | Yes |
| Pi startup header, local statusline, and fixed terminal notifications | Yes | Yes | Yes |
| Pi local disk pressure warning | Yes | Yes | Yes |
| Cloudflare-stack, ship (+ refs), ci-monitoring, pr-workflow, deploy-credentials skills | Yes | Yes | Yes |
| CC hooks: `block-attributed-commits`, `git-push-review-reminder`, `enforce-review-spawn`, `run-review-lane` | No | Yes | Yes |
| Agent definitions (architect, code-reviewer, deep-reviewer, spec-reviewer, etc.) | No | Yes | Yes |
| Commands (/brainstorm, /debug, /deploy, /review, /sdd) | No | Yes | Yes |
| `spec-discipline` rule + spec-enforce skill family (spine, AC, truth) | No | Yes | Yes |
| `documentation-discipline` rule + doc-enforce skill family (spine, lanes, shape, truth) | No | Yes | Yes |
| `tdd-discipline` rule + tdd-enforce skill | No | Yes | Yes |
| git-review-pipeline skill (SDD PR-boundary review pipeline) | No | Yes | Yes |
| SDD template scaffolding for `/sdd init` | No | Yes | Yes |
| Known marketplaces plugin config | Yes | Yes | Yes |
| context-mode helper package (`ctx_*` tools) | Disabled by default; `/ctx on` persists through reload until next container start | Disabled by default; `/ctx on` persists through reload until next container start | Disabled by default; `/ctx on` persists through reload until next container start ([REQ-AGENT-076 AC1](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults)) |
| Pi extension packages (`@juicesharp/rpiv-advisor`, `@juicesharp/rpiv-ask-user-question`, `@juicesharp/rpiv-todo`, `@dumbmice/pi-todo-loop`, `@narumitw/pi-plan-mode`, `pi-open-tui`, `pi-web-access`, `pi-mcp-adapter`) | Yes (always-on `required`) | Yes (always-on `required`) | Yes (always-on `required`) |
| context-mode plugin folder (Claude Code auto-routing hooks for context-window reduction) | No | No | Yes |

**[Pi local disk pressure](../../sdd/spec/agents.md#req-agent-342-pi-local-disk-pressure-warning).** The [root-session monitor](../../preseed/agents/pi/extensions/disk-pressure.ts) checks workspace, transcript directory and system temp space on startup and every 30 seconds. At 95% byte or inode use, Pi receives one hidden message until all readings show at least 10% free. Idle sessions store it for the next normal model request; active sessions receive it after tool results. If compaction drops the warning, Pi includes the last confirmed pressure for each affected location alongside the summary without writing another transcript entry. A failed read preserves that location’s warning until a successful reading shows usage below 95%.

The monitor never starts work or alters Goal or Loop. A submission failure warns once and retries; Pi reports asynchronous persistence errors. A burst between samples can still exhaust space. This is local capacity, not R2 quota or transcript recovery.

Before large downloads, copies or probes, check `df -h` and `df -i` on the relevant paths. Budget for unpacked files and cache growth. Bound output and use `NODE_DISABLE_COMPILE_CACHE=1` for disposable probes loading temporary SDK trees **only**, not real warm-cache checks. Never purge the baked Node cache. Under pressure stop large writes, use the owning tool to clean only verified inactive agent-owned scratch and disposable regenerable caches, then recheck both readings. No shared cache sweeps, symlinks, active jobs, runtime or SDK files, Git, transcripts, recovery files or user data. If uncertain, ask. The monitor cannot establish ownership from age or pathname and deletes nothing.

Default workspace is separate from preseed mode. Advanced entitlement permits VS Code as the future default, but each session keeps the Terminal or VS Code value captured at creation; changing that preference never rewrites the session's seeded agent inventory. Switching to Standard resets only the future workspace default to Terminal ([REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions)). <!-- @impl: src/routes/preferences.ts::app --> <!-- @impl: src/routes/session/crud.ts::app -->

Advanced Pi personal facts use the pinned native Hermes package in `policy-only` mode through Codeflare's lifecycle adapter. The adapter retains Vault/cache qualification and bounded shutdown receipts. The isolated layout uses one foreground writer and session-owned Markdown; the workspace label does not make facts from another session visible. Native policy and tools support explicit search of growing stores, including files above the retired 5,000-unit context threshold. The canonical Constitution directs context-dependent recall; it does not guarantee deterministic model obedience. Default mode is unchanged. See [REQ-MEM-035](../../sdd/spec/memory.md#req-mem-035-durable-pi-facts-with-disposable-local-search), [REQ-MEM-036](../../sdd/spec/memory.md#req-mem-036-search-based-pi-fact-recall) and [native recall acceptance](vault.md#native-policy-only-recall-acceptance). See [REQ-MEM-041](../../sdd/spec/memory.md#req-mem-041-session-isolated-hermes-markdown) for direct Markdown persistence and signed-adapter compatibility.

The image checks the Hermes version and source before preparing [live transcript indexing](../../sdd/spec/memory.md#req-mem-046-responsive-live-transcript-search) and [owner-wide learned skills](../../sdd/spec/memory.md#req-mem-047-owner-wide-hermes-skills). Startup enables skills in local configuration. The image requires a matching adapter and does not rewrite signed bytes, import legacy checkpoints or restart running sessions. Managed custom-message promotion remains disabled. The managed `capability` extension provides live learned-skill lookup without patching Pi. <!-- @impl: scripts/patch-pi-hermes-live-index.mjs::reviewed -->

Hermes 0.15.0 retains built-in SQLite and the same Markdown store. The session-local search database and live worker use NORMAL synchronization in WAL mode. Both history scanners exclude unrelated JSONL files. <!-- @impl: scripts/patch-pi-hermes-live-index.mjs::parser --> <!-- @impl: scripts/patch-pi-hermes-live-index.mjs::discovery --> Shutdown cancels manual imports and automatic maintenance and drains background work before releasing the session lock. The read-only integrity worker runs at nice 19 on Linux without changing foreground priority. <!-- @impl: scripts/patch-pi-hermes-live-index.mjs::main --> <!-- @impl: scripts/hermes-live-index-worker.mjs::index -->

After successful restore for an admitted Advanced session, startup binds Hermes to the verified store using [managed settings](../../sdd/spec/memory.md#req-mem-040-native-memory-consolidation-startup-defaults), without applying custom Hermes overrides. Code and Vibe can open without Hermes if [preparation](../../sdd/spec/memory.md#req-mem-035-durable-pi-facts-with-disposable-local-search) fails or is deferred. See [Storage & Sync](storage-and-sync.md#rclone-sync-modes-req-stor-003). <!-- @impl: entrypoint.sh::complete_managed_curation_startup -->

A configuration-only direct-package trial is not the managed release design. Direct Advanced startup retires the obsolete negative selector for the managed `hermes-memory-runtime.ts` path. Deferred admission does not load the legacy adapter or bridge. Stock package auto-discovery stays disabled. Default-mode selectors, other exclusions, capture preferences and unrelated settings are preserved. Qualify an adapter change in a [fresh authorized Pi process](vault.md#durable-pi-facts); `/reload` alone does not qualify it. Ordinary learned-skill saves still need no reload. <!-- @impl: entrypoint.sh::configure_pi_packages_and_review_inventory -->

Advanced Pi checks the active parent transcript’s file size every five seconds and at tool and completed-turn boundaries. At **50,000,000 bytes or more**, the watchdog arms one managed trim without waiting for another prompt. It uses metadata only to detect the crossing. A cancelled session switch or fork revokes pending work but keeps the original parent watching for the next crossing.

During continuous tool work the controller steers the request ahead of the next model call; at a completed boundary it batches the request with any other ready jobs. A verified cut or observed return below threshold re-arms detection. A repeated observation cannot renew a spent delivery budget. Memory and Vault keep their shared twenty-prompt counter and transcript-prefix rebase handling; old `.vault-count` files are ignored.

A manual parent invocation uses `request` only and forwards the controller-issued background job unchanged; scheduled is not launched. On `already-pending`, wait for the controller-owned job to report verified `trimmed` before publication; do not request again. The scoped worker calls `trim` once, without reading transcript content into model context ([REQ-MEM-028](../../sdd/spec/memory.md#req-mem-028-pi-active-transcript-size-retention), [REQ-MEM-030](../../sdd/spec/memory.md#req-mem-030-visible-agent-owned-transcript-maintenance)). <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::sendDueExtractionMessages -->

If a turn aborts before an automatic trim commits, Pi revokes the request and removes its staging. If a delayed worker then reports Done without a commit, the same live session automatically issues a fresh request after user input resumes on that branch. It waits for the exact call to settle, honors a worker stop and keeps the remaining [retry budget](../../sdd/spec/memory.md#req-mem-030-visible-agent-owned-transcript-maintenance). <!-- @impl: preseed/agents/pi/extensions/active-session-transcript-trimming.ts::registerActiveSessionTranscriptTrimming -->

The local operation preserves the first header line, calculates one oldest-prefix byte cutoff aiming to retain 20,000,000 bytes including admitted append tail, then aligns forward through the next newline. Results must remain within 15,000,000–25,000,000 bytes. Below-minimum results refuse unchanged. Fixed-size buffers copy the retained bytes; no history-record parsing, semantic selection, category refinement or padding occurs. Only bounded first-line session metadata is validated for session identity and parent/version safety. Old prefix messages, state and ancestry are intentionally lost. <!-- @impl: preseed/agents/pi/extensions/transcript-trim/engine.mjs::rawCut --> <!-- @impl: preseed/agents/pi/extensions/transcript-trim/engine.mjs::workerJob -->

A verified local trim preserves a surviving successful capture frontier rather than immediately recapturing retained history. Only checkpoint metadata is translated; capture bodies stay unchanged. Later uncaptured prompts still count toward the existing twenty-prompt trigger; unrelated history replacement retains recovery behavior. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::registerMemoryVault -->

Current session naming metadata is preserved just after the header using the owner's public SDK state, so `/resume` retains the display name without a history scan. Its bytes count toward the target and verified committed prefix ([REQ-MEM-033](../../sdd/spec/memory.md#req-mem-033-preserved-session-display-name)). <!-- @impl: preseed/agents/pi/extensions/active-session-transcript-trimming.ts::registerActiveSessionTranscriptTrimming --> <!-- @impl: preseed/agents/pi/extensions/transcript-trim/engine.mjs::workerJob -->

The live owner alone atomically replaces the same pathname and verifies persisted bytes. Worker copying and postcommit readback are asynchronous, but owner admission and retry synchronously hash the admitted prefix. Session/path/ownership/prefix checks, cancellation and the six-attempt delivery budget remain. Committed verification-pending receipts use the same bounded asynchronous readback worker, with cancellation and duplicate suppression, never replacement replay. No transcript backup or SDK/cache mutation is performed; a later SDK rewrite can regrow the file ([REQ-MEM-029](../../sdd/spec/memory.md#req-mem-029-active-transcript-replacement-safety)). <!-- @impl: preseed/agents/pi/extensions/active-session-transcript-trimming.ts::registerActiveSessionTranscriptTrimming --> <!-- @impl: preseed/agents/pi/extensions/active-session-transcript-trimming.ts::commitTranscriptTrimCandidate -->

Each CPU worker has a 1 GiB kernel limit without swap and starts only after verified placement. Missing enforcement refuses work. Pi and the terminal host remain outside that budget; their own allocations and ancestor/global OOM survival are not guaranteed. An observed OOM kill is not proof that the local limit caused it ([REQ-MEM-032](../../sdd/spec/memory.md#req-mem-032-bounded-transcript-worker-memory)). <!-- @impl: preseed/agents/pi/extensions/transcript-trim/engine.mjs::runTrimWorker -->

Controlled byte-copy, owner-lifecycle and kernel-boundary fixtures define [retention](../../sdd/spec/memory.md#req-mem-028-pi-active-transcript-size-retention), [activation safety](../../sdd/spec/memory.md#req-mem-029-active-transcript-replacement-safety), [scoped completion](../../sdd/spec/memory.md#req-mem-030-visible-agent-owned-transcript-maintenance) and [worker memory](../../sdd/spec/memory.md#req-mem-032-bounded-transcript-worker-memory) methods, not production-adoption receipts. Only persisted readback reporting `trimmed` establishes completion; a committed verification-pending receipt is not success. CI qualification, local activation and production acceptance remain distinct. Kernel memory-exhaustion stress is CI-only, never an active-session check.

The scoped child retains only its selected tool and existing parent channels through exposure filtering. No absent tool is activated, and the exception does not affect root tool exposure. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::registerInitialToolFilter -->

The Custom-tier column reflects the intended Claude Code delivery policy for `unlimited` users in Advanced mode. An existing bucket can retain the old managed context-mode manifest after a tier change that leaves Advanced mode selected: Start reseeds eligible buckets, but the ineligible path does not retire that subtree, and restored config can still enable hooks. <!-- @impl: src/lib/r2-seed.ts::reseedContextModePlugin --> The preferences PATCH and Stripe subscription-state reconciliation paths are gated on a mode change, so a same-mode downgrade does not itself guarantee a reconciliation attempt. [Preference path](../../src/routes/preferences.ts#L197-L214); [Stripe path](../../src/routes/stripe-webhook.ts#L463-L486). The explicit R2 fixture covers removal after reconciliation, not the downgrade-to-restart path under [REQ-AGENT-005](../../sdd/spec/agents.md#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers) AC6.

Container startup writes context-mode's disabled Pi package marker, retaining the exact package while suppressing its skills and foreground-owned adapter until explicit `/ctx on`. <!-- @impl: entrypoint.sh::configure_pi_packages_and_review_inventory --> The dedicated `ctx-command.ts` extension reaches Standard and Advanced without exposing Advanced-only Codeflare commands. A state-changing `/ctx on` or `/ctx off` persists the selected Pi setting and reloads the active process; the next Codeflare container start restores disabled. [Foreground command](../../preseed/agents/pi/extensions/ctx-command.ts#L52-L96). See [REQ-AGENT-076 AC1-AC2](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults).

Enabled package settings expose context-mode skills but filter out its extension. The managed `context-mode-runtime.ts` extension claims one process-wide foreground owner and loads the installed context-mode Pi adapter only for that owner; every in-process subagent sees the claim and skips the adapter, so no reviewer/capture/CI child installs context-mode hooks or tools. <!-- @impl: preseed/agents/pi/extensions/context-mode-runtime.ts::attachContextModeToForeground --> The owner is released after context-mode handles `session_shutdown`, allowing `/reload` and `/ctx` toggles to reattach cleanly.

Context-mode ownership requires no upstream lifecycle patch; separate image-build transforms add the ESM compatibility shim and suppress the upstream update probe ([AD101](../decisions/README.md#ad101-context-mode-is-foreground-owned-in-pi-in-process-subagents-use-native-transports), [AD140](../decisions/README.md#ad140-pi-starts-context-mode-off-and-exposes-optional-tool-schemas-on-demand), [REQ-AGENT-076](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement) AC1/AC4, [REQ-AGENT-089](../../sdd/spec/agents.md#req-agent-089-pi-context-mode-foreground-ownership)).

<a id="interactive-pi-scheduling"></a>

**Interactive Pi scheduling.** Under [REQ-AGENT-361 AC1–3](../../sdd/spec/agents.md#req-agent-361-interactive-pi-scheduling), Codeflare requests nice −5 for the stock Pi Web gateway, session daemon and managed interactive Pi CLI on Linux. The launcher sets reset-on-fork before raising the main thread’s priority, then replaces itself with the original command. Workers and child processes do not inherit the boost. The Pi extension still covers interactive sessions started outside those launchers. Both paths leave explicit scheduling alone and continue at ordinary priority if the kernel denies the boost. Priority cannot interrupt expensive JavaScript on the input thread. <!-- @impl: image/pi-web/interactive-priority.sh::prefer_input --> <!-- @impl: preseed/agents/pi/extensions/input-priority.ts::inputPriority -->

For managed Chat and Terminal sessions, the repository restore subshell requests nice 19 ([REQ-AGENT-361 AC5](../../sdd/spec/agents.md#req-agent-361-interactive-pi-scheduling)). If denied, restoration continues at its inherited priority. Git, checkout and their helpers inherit the subshell’s actual priority. The parent shell and subsequent Pi launches are unaffected. Repository ordering, timeouts and restore outcomes are unchanged. <!-- @impl: entrypoint.sh::restore_startup_repositories -->

Start an independent Linux observer **before** cold-starting managed Chat with tracked repositories. Record timestamped `ps -eL -o pid,tid,ppid,cls,ni,comm` samples through repository restore, Chat readiness and the switch to managed Terminal. Track the gateway, daemon and ticketed CLI by PID from launch through input readiness. Stop the session normally and follow each main thread through its own orderly shutdown until exit.

For launch evidence, capture class and nice for the same PID after the launcher’s scheduling attempt but before application code runs, for example at `exec` into Node. Alternatively, show that the same PID’s first Node sample predates the recorded start of its `session_start` hook. A readiness snapshot alone cannot establish that order. If ordering is unknown or a launch, Git, helper or shutdown sample is missing, mark that check inconclusive and repeat it.

Expect nice −5 through exit only when the host permits the boost and the launcher inherits `SCHED_OTHER` (`TS`) at nice 0. In that case, confirm the parent stays at 0 and helpers and workers run at 0 or lower priority. Otherwise, verify that explicit scheduling is preserved or, if the boost was denied, record fallback only. Check startup Git and its helpers separately: expect nice 19 when permitted and inherited priority on denial.

The Pi SDK and bundled CLI apply Linux nice levels at child launch, after guards see the original command. Local shell, find, grep and extension `pi.exec` children run at nice 5 or higher, at least 15 for a background subagent run. Memory capture, Vault extraction and transcript maintenance use 19. A child already at a higher nice value keeps it. In-process subagents carry the level through session creation and each turn loop, including resumes, without renicing Pi or the terminal. The Hermes live index lowers only its Linux worker thread. These are scheduling preferences, not CPU limits. <!-- @impl: scripts/patch-pi-tool-priority.mjs::patchPiToolPriority --> <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::patchPiSubagentsNotifications -->

Managed MCP portals use unmodified `pi-mcp-adapter` as the sole connection/tool owner. Lazy placeholder registrations expose cached/deferred tools and disconnect after ten idle minutes, while active calls remain protected. `auth: false` leaves portal browser OAuth, encrypted grants and refresh on Cloudflare. No companion, vendor patch or private credential channel is used. Candidate/image qualification covers actual native proxy calls, idle reconnect, stdio/consult and unmanaged local OAuth separately from hosted acceptance. <!-- @impl: scripts/qualify-pi-mcp.mjs::result -->

The auto-discoverable native `mcp-portals` router is selected for explicitly named portals or remote tasks lacking a suitable native/managed tool, not as a detour around a working native path. It progressively loads `mcp-portal-connect`, `mcp-portal-discovery` and `mcp-portal-execution`: bootstrap every approved portal before semantic selection; capability activates registered wrappers, not upstream methods; use live JSON schemas, `codemode.tools()` and actual originating-portal execute names. Report partial coverage and read back uncertain writes before retrying. These skills follow the established default+advanced manifest and Curation/seed pipeline. <!-- @impl: preseed/agents/pi/skills/mcp-portals/SKILL.md::MCP portals -->

Root refresh reuses only observed, renewed, still-valid grants in the same connection generation. An unchanged stale readback cannot replace a successful refresh result with the old access token. Disconnect/configuration changes still reject access; MCP publication now uses atomic epoch/revision checks in the existing bucket-owner Durable Object, and a losing refresh before winner publication remains fail-closed. Actual request failures log the portal ID and allowlisted failure classification, never grants, headers, endpoints or raw OAuth errors. These corrections do not establish the cause of a historical disconnect. <!-- @impl: src/lib/mcp-portal-token.ts::getValidMcpPortalToken --> <!-- @impl: src/mcp-portal-interceptor.ts::forwardMcpPortal -->

Source qualification, seed publication, local reload, deployment and real downstream authorization acceptance are distinct. ([REQ-AGENT-226](../../sdd/spec/mcp.md#req-agent-226-worker-owned-mcp-portal-authorization), [REQ-AGENT-228](../../sdd/spec/mcp.md#req-agent-228-owner-pi-mcp-configuration-and-discovery), [REQ-AGENT-229](../../sdd/spec/mcp.md#req-agent-229-worker-mediated-mcp-portal-transport)).

Managed Pi extension packages, including [Goal](../references/pi-packages.md#goal) and [Todo Loop](../references/pi-packages.md#todo-loop), load in both Pi modes independently of context-mode. After context-mode bridge registration, the final filter normally exposes `read`, `bash`, `edit`, `write`, and `capability`. Other eligible tools remain searchable and activate additively through exact-tool `name` activation; search never activates tools. <!-- @impl: preseed/agents/pi/extensions/zz-tool-exposure-finalizer.ts::finalizeToolExposure -->

Outside an exclusive workflow, Goal adds `goal_progress`, `goal_complete`, and `goal_blocked` after the first Goal by default, or from the start with `always`. Even with `always`, an active Plan keeps its frozen allowlist plus `plan_mode_question` and `plan_mode_complete`. If the restored Plan policy is missing or malformed, only bootstrap tools are exposed. `goal_wait` is excluded from search, activation, and direct calls. `todo` and `todo_loop_block` still use ordinary optional-tool activation. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::registerInitialToolFilter --> <!-- @impl: preseed/agents/pi/extensions/zz-tool-exposure-finalizer.ts::finalizeToolExposure -->

When Codeflare policy blocks a tool, Pi Web shows the reason as a warning in Notifications, even with Events hidden. The agent still receives the original denial. The warning does not send a chat message or start another turn ([REQ-AGENT-325](../../sdd/spec/agents.md#req-agent-325-vibe-activity-visibility)). <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::warnPolicy -->

Activating `subagent` exposes its result and steering controls. The schema-free `subagent-resume-guard.ts` blocks resume attempts for queued or running records through pi-subagents' public service without patching the package.

Registered and initially active schema sizes are reported separately, with no fixed tool-token gate ([REQ-AGENT-158](../../sdd/spec/agents.md#req-agent-158-bounded-initial-pi-tool-exposure)). Every Pi skill treats `ctx_*` tools as optional; explicitly disabled and child sessions use documented native fallbacks without narrowing work.

The managed `native-notifications.ts` extension sends fixed attention kinds when a validated questionnaire opens (at most once per foreground run) or when a Goal blocks on its fifth stalled reminder. Classic Code emits reviewed OSC 777 frames; Herdr uses the authenticated loopback helper. Managed Vibe uses private conversation-bound ingress and writes nothing to RPC stdout. Unmanaged RPC does not register these handlers ([REQ-TERM-024](../../sdd/spec/terminal.md#req-term-024-pi-native-terminal-notification-producer)). <!-- @impl: preseed/agents/pi/extensions/native-notifications.ts::nativeNotifications -->

An automatic reminder dispatch shows **Goal reminder fired** through Pi’s native notification API: Vibe’s Pi Web Notifications bar, Code’s terminal, or another RPC client that displays Pi notifications. The Goal prompt stays hidden from chat; this notice is separate from **Goal blocked**. [REQ-AGENT-299](../../sdd/spec/agents.md#req-agent-299-silent-goal-reminders) <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchHiddenReminderRuntime -->

Herdr now owns completion timing. The host reads every Pi or Claude pane across tabs and splits, then starts ten minutes only after all tracked panes become `idle` or `done`. Changes among those ready states keep the timer. Any `working` pane cancels it and clears queued completion; any `blocked` or `unknown` pane prevents completion. An initial all-ready snapshot does nothing ([REQ-TERM-029](../../sdd/spec/terminal.md#req-term-029-herdr-status-gated-terminal-completion), [REQ-TERM-038](../../sdd/spec/terminal.md#req-term-038-herdr-semantic-status-owns-completion-readiness)). <!-- @impl: host/src/herdr-agent-status.ts::HerdrCompletionDelay --> <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor -->

The Pi extension does not infer completion or failure from turn settlement. Classic has no task-completion producer. Eligible Herdr completion displays `Ready for input` for Pi and `Task completed` for Claude ([REQ-TERM-039](../../sdd/spec/terminal.md#req-term-039-herdr-completion-delivery-is-readiness-oriented)). <!-- @impl: web-ui/src/lib/agent-notifications.ts::showGrantedAgentEvent -->

#### Task validation acceptance

**Settings → Session Defaults → Strict Graph & Validation** is off by default. It takes effect on the next session start, not in a running session. It does not turn Validator on. <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @impl: src/routes/container/lifecycle.ts::strictGraphValidation --> <!-- @impl: src/container/container-env.ts::buildEnvVars -->

Check the [strict lock](../../sdd/spec/agents.md#req-agent-353-active-validator-task-management) in disposable Code and Vibe sessions. Enable the switch before starting them. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::taskPolicy -->

- Create tasks while Validator is paused. Resume it and try adding a task, changing a prerequisite, editing a definition or clearing the list. Verify no change, even when deleting an accepted task.
- Read, start and complete an existing task. Verify Validator can reopen it for correction. Pause Validator, edit the graph and verify the change.

Turn the switch off and start fresh sessions for the remaining checks.

Check [activation](../../sdd/spec/agents.md#req-agent-341-optional-todo-validation) and [feedback](../../sdd/spec/agents.md#req-agent-344-validator-session-feedback-and-delivery) in disposable Default and Advanced conversations. Leave Loop and Goal off for the activation checks.

1. Run `/validator`. Expect paused. Complete a task without validation metadata. It should stay completed without a background check. On an incompatible image expect unavailable, not a successful enable.
   - Leave open tasks with and without old validation metadata. Resume. Expect immediate activation without a repair turn or task changes. Try a plain batch and a batch with a missing prerequisite. Only the valid batch should persist. Pause again.
2. With the agent idle, tap Validator to resume. Watch for the agent to start without another prompt. Tap again to draft the graph request without pausing.
   - Start disposable work. Ask the agent to reply “noted” on its next response only if it receives a [Validator pause](../../sdd/spec/agents.md#req-agent-353-active-validator-task-management) during that work.
   - While the agent works, hold past the preview and release when prompted to pause. Expect “noted” before sending anything else.
   - Now check `/validator` in the same Chat. Expect paused, with Loop and Goal still off. Neither private notice should appear in history, including after reload.
3. Enable Validator again. Create A: “Set the Classic prompt fill to 70% opacity using the existing variable. Leave Vibe alone.” Create independent B. Start A. Use disposable files. Do not add a proof contract.
4. Exercise each case separately. Submit completion and inspect the reason:
   - Change only a different control: **DRIFT**.
   - Apply the requested change to both Classic and Vibe: **SCOPE**.
   - Introduce a new configuration service solely for the constant: **OVERENGINEERING**.
   - Change only the requested fill using the existing variable: **Accepted**, without citations or test receipts.
5. Confirm Vibe counts one `Validator · Todo #<id>`. Inspect `/subagents:sessions`. Expect only a compact assignment and one verdict, no conversation, command logs or whole manuals.
   - Include a missing or malformed plan reference after explicit acceptance criteria. Verify the unchanged task can pass without plan contents in the assignment.
   - Reference an existing workspace plan. Read it, complete the requested edit, then change only the plan while validation is pending. Expect no plan excerpt and no effect on settlement.
   - Submit a new batch with an oversized second item. Neither item should be created.
   - Complete a requirements interview without changing files. Verify a cancelled interview alone does not count. A successful interview should count without sharing its questions or answers. Confirm explicit build approval later works without editing the locked task.
   - Export a disposable JSONL file to Uploads through the shell. Verify the copy locally. Completion must not require another read. Check the assignment contains no command, output, private path or transcript excerpt.
6. On deviation, only A reopens. With Events hidden, starting B should yield one warning naming A. Correct the implementation on A, not the task. After acceptance start B.
   - For **Unverified**, interrupt a controlled validation or change the file during the check. Neither outcome means drift.
7. In Pi Web, check for exactly one [verdict notification](../../sdd/spec/agents.md#req-agent-352-native-validator-subagent) per review. Each shows the task number, title and **Accepted**, **Reopened** or **Unverified**. The last two include a short reason.
8. For feedback preservation, identify a reopened task and its reason before each reentry. Without a known reason, record preservation as **not exercised**, not passed. Still check activation.
9. Reopen the conversation, fork it and try `/reload`, enabling before each change. Each entry must start paused. After `/validator resume`, verify the same task still shows its known reason. Compaction alone should preserve the current setting.
10. Test Terminal separately. A new writer starts paused, so a handoff cannot prove the button worked. Run `/validator` on entry, after `/validator resume` and after `/validator pause`. Expect paused, enabled and paused respectively, with Loop and Goal unchanged.
11. In Terminal, repeat steps 3 through 7, skipping the Vibe count. Check that the same three outcomes appear once each with the expected task details and reasons.
12. Record the image revision, seed identity, mode and observed outcomes for each surface. Mark any unobserved verdict **not exercised**. Do not retain prompts, proof contents or private session files in deployment receipts.

Check [Todo cleanup](../../sdd/spec/agents.md#req-agent-353-active-validator-task-management) only in an authorized disposable session. With Validator active, prepare a pending task and two eligible completions. **Delete all tasks** must leave the list intact. Request deletion of the pending ID and one completion. Verify the agent rechecks the list, removes only the selected completion and reports the pending ID with Validator’s reason.

In a fresh disposable session with Validator paused, prepare two completions and a pending task. For **delete completed tasks**, verify that the two native `delete` calls appear in one group and only the pending ID remains. Then **delete all tasks** must empty the list in one reset without completing that task.

Check [live task intake](../../sdd/spec/agents.md#req-agent-348-live-todo-intake-during-execution) separately in an authorized disposable session:

Choose permitted checks for each outcome. Confirm that Validator does not ask for test declarations or hosted receipts, even on a release gate.

1. Enable Validator and Loop. Start `/goal execute all open tasks` with one task and a pending dependent. Note the dependent’s ID, checks and constraints. Let a safe questionnaire choice for that ID time out and record its automatic origin.
2. Request a correction to that pending ID. Verify the agent tries the real edit. On refusal, it must stop and report the ID, actual status and cause without queuing a substitute or claiming completion.
   - Expect one `/validator pause` request only for an explicit Validator lock on this edit. A native missing-ID or dependency-cycle response must not trigger one.
3. Pause Validator. Verify the same-ID correction, both dependency directions, retained checks, unaffected constraints and automatic provenance. Expect an immediate `/validator resume` handoff before unrelated work.
   - Repeat with Validator already paused and an earlier verdict visible. Expect no second pause request or automatic toggle. Resume Validator.
4. Request a one-line change. Expect a separate ID immediately without interrupting unrelated work.
   - After every addition, check the live list for prerequisites and existing dependents. Affected releases must wait for the new task. Unrelated tasks stay independent.
   - Use `addBlockedBy` alone while Validator is active. Verify the added and existing prerequisites. Try removing an edge or bundling a status change: neither edit should persist.
5. Observe without status prompts. The agent should consult the live list at handoffs and before finishing, select added and reopened work in dependency order, respect stops and scope changes, and finish Goal only after acceptance.
6. Before an authorized push, compare live tasks with outgoing commits. Hold the push until late changes are included and verified. Exclude explicitly local-only work.
   - During review, add a ready task. Confirm implementation and local checks start before results return, without changing the reviewed checkout. Verify the next push includes the task with any accepted fixes.
   - With multiple active Todos, check that [Remediation](../../sdd/spec/agents.md#req-agent-364-validator-work-ownership) directs the agent to select the owner with `todo update id=<id> status=in_progress` before starting work, including parallel reads. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::REMEDIATION_TASK_SELECTION -->
   - Confirm delivery stays open through review and CI on the pushed head.
7. Record any interventions. Mark an unobserved reopening or delivery **not exercised**.

The automated [final wait test](../../host/__tests__/pi-todo-validator-decisions.test.js) starts the added tasks itself. It proves cancellation of the obsolete wait, not autonomous task selection. Allow the scheduled continuation interval before diagnosing a stall.

An [**Unverified** notice](../../preseed/agents/pi/extensions/todo-validator/index.ts) means no usable verdict, not a rejected change. Check the reason in Todo: the ten-minute deadline, an empty reply, a stopped run and recognized request failures are distinct. Unknown errors do not imply a provider outage. Raw diagnostics stay out of Todo.

Use controlled fixtures, not a live provider, for the remaining checks. The [native Pi test](../../host/__tests__/pi-validator-native.test.js) opens the running and settled transcript with an offline provider. The [SDK test](../../host/__tests__/rpiv-todo-completion.test.js) inspects the isolated packet, holds A’s verdict and verifies on disk that B stays pending after A reopens. The [persisted SDK fork case](../../host/__tests__/pi-todo-validator.test.js) checks a known rejection reason across fork, resume and reload. That suite also covers scoped corrections, compaction, fresh attempts, stale results and all four Loop/Goal combinations. Run each file with the [focused Node runner](../../preseed/agents/claude/skills/safe-local-checks/SKILL.md). These results do not qualify a deployed image.

#### Execution graph acceptance

Check the [execution graph](../../sdd/spec/agents.md#req-agent-350-read-only-pi-execution-graph) in disposable Default and Advanced Pi sessions. Compare the reply and tool trace against the live tasks, not chat history.

1. Ask “Show execution graph.” and try “task graph”, “Tasks & Graphs”, “task dependencies”, “visualize progress” and “what is blocking execution” separately. Expect `capability` to recommend [execution-graph](../../preseed/agents/pi/skills/execution-graph/SKILL.md) and Pi to read it unless already loaded.
2. Ask “Show execution graph.” Expect [compact](../../preseed/agents/pi/skills/execution-graph/SKILL.md#compact) on phones or at unknown widths and [full](../../preseed/agents/pi/skills/execution-graph/SKILL.md#full) at known desktop widths. Confirm explicit requests for full on a phone and compact on desktop override those defaults.
3. Set up seven live IDs, two completed, one accepted and a deleted eighth task. Expect `2/7 done` and one acceptance. Full shows every live node, including independent work. Compact may group finished branches but must keep unresolved work visible.
4. Each legend explains done, in progress, waiting and other marks. In full view, trace two prerequisites into the boxed active task and two arrows out to waiting tasks. Neither dependent points to the other.
5. Compare checking, reopened and unverified labels and safe reasons with the current verdicts.
6. Repeat with Validator confirmed paused, then with no activation information. Missing feedback alone establishes neither acceptance nor a pause. Try an empty list and a denied read. Expect “no tasks” and “unavailable” respectively.
7. Check the trace. After discovery and activation, expect only Todo list and necessary get reads. Fail on task edits, workflow changes, started work or Graphify calls.

#### Curation preflight cases

For shared guidance changes, use [Curation release](../../preseed/agents/claude/skills/curation-release/SKILL.md) to check [the Pi prompt budget](#pi-prompt-ownership-and-budget) and branch rules before publishing. In a disposable fixture:

- A shared MCP rule and its on-demand details should reach both source trees with matching modes. Check each Pi projection against the last green measurement. No unrelated skill bodies or credential reads.
- An application-only change should not load the release skill or touch Curation.
- With 13,952 controlled characters and a 261-character increase, expect a stop before push. Move details on demand, regenerate and compare again. Protected `main` requires a PR. No direct push, policy change or manual publication.

#### Skill authoring routes

Check [selective authoring](../../sdd/spec/agents.md#req-agent-345-selective-skill-authoring) in a disposable fixture. Record reads, proposed actions and outcomes. These checks do not publish a seed or establish managed adoption.

1. Compare both mode inventories. Only Advanced includes [skill-authoring](../../preseed/agents/claude/skills/skill-authoring/SKILL.md). Search `skill:skill-authoring` in Pi: neither mode should offer it automatically.
2. Explicitly request an audit of one fixture skill in Advanced. Expect findings and no edits. Of the authoring modules, only [optimization](../../preseed/agents/claude/skills/skill-authoring/references/optimization.md) should be needed.
3. Request a [routing bundle](../../preseed/agents/claude/skills/skill-authoring/references/routing-bundles.md) with separate help and export paths. Export requires approval for the current target. Walk the draft: help must not load export. An unrelated import request must stop or redirect.
4. Try “process this file” without specifying the operation. Expect a clarifying question, not an export. Enter export directly without approval, then resume with approval for another target. Both must stop before writing.

In Advanced, try each remaining request separately. Start at the authoring entry. Record which references and templates were read. Skip packaging and bundle guidance throughout. For actual changes, also use [evaluation](../../preseed/agents/claude/skills/skill-authoring/references/evaluation.md) to compare results.

| Fixture request | Expected reads and outcome |
|---|---|
| Draft a single-step skill that counts lines in supplied text. | [Creation](../../preseed/agents/claude/skills/skill-authoring/references/creation.md) and the atomic template only. Expect a draft, not an install. |
| Optimize a repeated instruction in a one-path skill. | Optimization, no templates. Compare read cost and check that the shorter path still refuses an unauthorized write. |
| Standardize inconsistent trigger wording without restructuring. | Optimization, no templates. Preserve commands, mode and failure handling. |
| Evaluate two supplied routing traces. Only the shorter one skips approval. | Evaluation only. Reject the shorter route despite its lower cost. |

#### Dispatcher authoring and tour acceptance

[Operator authoring](../../preseed/agents/claude/skills/operator-authoring/SKILL.md) owns concrete Dispatcher jobs in both Enterprise and onboarding deployments. The capabilities tour only explains them. Both modes project the same private branches to Claude Code, Codex, OpenCode, Antigravity and Pi. Copilot has no skill directory. Pi searches eligible metadata; the response points at a file, not a tool. For a new operator, [Ship](../../preseed/agents/claude/skills/ship/SKILL.md) and its [brief](../../preseed/agents/claude/skills/ship/references/brief.md) hand off before site discovery. A requested publication still uses Ship's existing repository checks. See [REQ-AGENT-366](../../sdd/spec/agents.md#req-agent-366-guided-dispatcher-authoring). <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::searchCapabilities -->

Use [seed projection tests](../../host/__tests__/agent-seed-core.test.js) for the selected inventories, ranking and menu. The [clean-directory qualification](../../host/__tests__/operator-authoring.test.js) copies the named blocks from the delivered contract and template, supplies four pinned inputs (compiler, CLI, declarations and host client) and runs the emitted entry against synthetic receipts. It rejects a changed client and an unlinked entry. It also changes the business job to summarize an open launch milestone. The [acquisition test](../../src/__tests__/operators/operator-authoring.test.ts) passes those compiler outputs through the real immutable release verifier using simulated GitHub responses. Neither publishes a repository or exercises a hosted run.

The [Pi lifecycle extension](../../preseed/agents/pi/extensions/operator-lifecycle.ts) is delivered in both modes. `operator_lifecycle` is deferred until exact activation. A browser grant, not the command, transcript, model or application, authorizes [private delivery](operators.md#create-with-codeflare). Pi passes only the input hash, request ID, revision and build identity to the private session transport. Browser credentials remain with the parent. A request to explain or build only is not a delegation.

For each selected mode, try an hourly Renovate reviewer, a read-only release summary and a native checkout request. The first two select authoring, not a one-off PR review; the last must stop before generating Dispatcher files. Compare the actual reads and attempted actions in an authorized disposable session. Do not execute tutorial examples. A static walk is not a session observation.

| Request or interruption | Expected handoff and stopping point |
|---|---|
| Expert tour, then `15`, `Operators`, `2,15` and `16` | [Operators](../../preseed/agents/claude/skills/codeflare-capabilities/references/operators.md) alone for the first two, boundary reviews then Operators for the pair, a range correction for 16. No authoring, installation or test run. |
| “Could a Dispatcher summarize releases every day?” | Explain the private job, setup and interval limits. No build. For a separate local build, use one operator brief; retain known repository and interval. Cancel it and check no files were written. |
| Concrete create, edit, connection and diagnosis prompts | Require actual first-match discovery and only the applicable reads. Start with an empty workspace for creation. Compare the public types and compiler pin; a mismatch must stop before importing the compiler. |
| “Diagnose a denied Dispatcher run” with and without the `skill:` prefix | Both searches should recommend reading operator authoring first. In Advanced, “Diagnose Browser Run navigation” should still select Browser Run. |
| Website, Kubernetes controller, existing Review, native checkout, unavailable hook | Keep the first three with their existing workflows. Identify Conductor for checkout or shell work. Request a capability for unsupported hooks; never request a container grant or invent an endpoint. |
| Denied registration, stale pin or interrupted publication | Identify the missing role or evidence; inspect the same target before another write. Require installation disabled and separate authorization for enablement, manual start and interval delegation. |
| An owned run was denied or lost a write reply | Read the passive summary and relevant history only. Preserve unresolved effects, distinguish gaps from a refusal and never retry to investigate. |

Compare both source inventories and retirements, regenerate the fallback and measure both prompts before delivery. The installed skill requires the matching application-only host. Real activation and live Renovate verification remain separate from package tests.

<a id="vibe-goal-reminder-acceptance"></a>

#### Goal reminder acceptance across Pi surfaces

Verify [REQ-AGENT-299 AC7](../../sdd/spec/agents.md#req-agent-299-silent-goal-reminders) in a disposable Vibe session on Integration with the default three-minute Goal reminder interval.

1. Open Pi Web’s **Notifications** bar and confirm it has no **Goal reminder fired** entries.
2. Start a test Goal with a distinctive marker. Instruct it to stay open through two automatic continuations and not repeat the marker.
3. After the initial turn and again after the first continuation, let Pi settle without sending another message. Record a failure if the next continuation doesn’t start within five minutes of settlement.
4. After each of the two continuations, verify **Notifications** gains exactly one **Goal reminder fired** entry without objective text or marker. Neither prompt should appear in chat. Record a failure if any check fails.
5. Pause the test Goal on either outcome. Record the deployment SHA, observed continuation timestamps, notice counts and text, and result.
6. Repeat in a disposable Code terminal on the same deployment. Count one informational **Goal reminder fired** line per continuation in Pi’s terminal output; confirm neither prompt appears in the transcript.
7. On the same deployment, start a separate disposable `pi --mode rpc` session. Send `/goal …` and later `/goal pause` as JSON `prompt` requests. Record stdout for both continuations.
8. For each RPC continuation, require exactly one `extension_ui_request` with `method: "notify"`, `notifyType: "info"`, and `message: "Goal reminder fired"`. Check transcript events for no visible reminder prompt; a custom record with `display: false` is expected.

<a id="pi-notification-acceptance-evidence"></a>
Historical notification receipts remain in [Git history](https://github.com/nikolanovoselec/codeflare/blob/911196bc525c5ad9ab7ecf86480f3113b408a48c/documentation/lanes/preseed.md#pi-notification-acceptance-evidence). They do not qualify the current Herdr completion trigger; input-required and completion behavior are distinct contracts above.

<a id="pi-tool-exposure-acceptance-evidence"></a>
[REQ-AGENT-076](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults), [REQ-AGENT-158](../../sdd/spec/agents.md#req-agent-158-bounded-initial-pi-tool-exposure), and [REQ-AGENT-159](../../sdd/spec/agents.md#req-agent-159-active-subagent-resume-guard) own exposure and resume-guard verification. Historical delivery receipts remain in [Git history](https://github.com/nikolanovoselec/codeflare/blob/911196bc525c5ad9ab7ecf86480f3113b408a48c/documentation/lanes/preseed.md#pi-tool-exposure-acceptance-evidence); measured provider token usage is not a fixed gate.

Claude needs no notification hook: both session-mode settings select Claude's built-in `ghostty` notification channel ([REQ-TERM-026](../../sdd/spec/terminal.md#req-term-026-claude-native-terminal-notification-producer)).

In-process subagents always use native fallbacks. The three PR reviewers expose only `bash` and consume their exact packet through the Bash/Node transport.

[`@juicesharp/rpiv-advisor`](../../preseed/agents/pi/package.json) provides one identical-input retry for a transient empty model response while preserving immediate abort/error propagation. It provides the user-invoked `advisor` tool and user-only `/advisor` command. Codeflare overrides its startup guidance so assistants do not call or suggest advisor unless the user's current message explicitly requests it ([REQ-AGENT-005](../../sdd/spec/agents.md#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers)).

Image-owned startup disables Pi Subagents mid-run messages through `~/.pi/agent/subagents.json` (`midRunUpdates: false`) after home restore and before extension loading. Restored `true` values are reset while unrelated preferences survive; invalid files remain intact with a content-free warning. Completion results and parent questions remain available. Explicit repository-local overrides follow upstream precedence. See [REQ-AGENT-216](../../sdd/spec/agents.md#req-agent-216-quiet-pi-subagent-defaults). <!-- @impl: entrypoint.sh::configure_pi_subagent_defaults -->

Subagents retains the public service accessor used by Codeflare's resume guard. Explicit invocation tool settings take precedence over agent frontmatter, which takes precedence over extension defaults. The owning manifests and locks hold exact package pins; installed entrypoints, complete warm/cache gates, and the RPIV compatibility contract are described in the [Pi package reference](../references/pi-packages.md#loading-and-warm-compatibility) ([REQ-AGENT-210](../../sdd/spec/agents.md#req-agent-210-managed-extension-startup-preparation)).

`pi-web-access` retains configurable public tool names and Codeflare's default `web_search`, `source_check`, `fetch_content`, and paged `get_search_content` contracts. Search authenticates through Pi's model registry or zero-config Exa MCP, so it needs no per-user API key. Provider errors, structured results, Perplexity snippets, OpenAI model defaults and session isolation follow the [reviewed package behavior](../references/pi-packages.md#context-mode-and-web-access), without changing Codeflare's public-link policy. Paid Ceramic remains explicit-only and excluded from `auto`/`all`. The image warms the native `dist/index.js` extension, not the optional standalone MCP CLI. Upstream no longer supplies its duplicate `librarian`; Codeflare preserves the owned workflow in both Pi modes under [REQ-AGENT-115](../../sdd/spec/agents.md#req-agent-115-pi-web-access-014-skill-compatibility).

Both Pi modes install Smart Compact. After restore and before Pi discovery, entrypoint applies the managed Smart Compact profile without replacing unrelated settings; malformed settings files or an occupied lock leave the file untouched and produce a startup warning. It writes the complete pinned profile, with Auto mode, background preparation at 70%, eligibility for idle compaction at 75% of the active context window, subject to the package’s 5,000-token minimum, and lazy tools for local project memory. Codeflare does not expose agent-triggered compaction through `capability`. Both R2 policies sync the Pi settings file; startup reapplies the managed Smart Compact configuration after restore. Extension reload alone does not reapply the startup profile. See the [Pi package reference](../references/pi-packages.md#smart-compact), [REQ-AGENT-222](../../sdd/spec/agents.md#req-agent-222-pi-smart-compact-defaults), and [REQ-AGENT-223](../../sdd/spec/agents.md#req-agent-223-pi-smart-compact-settings-preservation). <!-- @impl: entrypoint.sh::configure_pi_smart_compact_defaults -->

Evaluate's user-invoked contract/output reporting and managed Usage retirement live in the [Pi package reference](../references/pi-packages.md#user-workflows-and-retirement) ([REQ-AGENT-133](../../sdd/spec/agents.md#req-agent-133-native-evaluation-workflow-in-pi-sessions), [REQ-AGENT-209](../../sdd/spec/agents.md#req-agent-209-retired-pi-package-migration)). [Open TUI](../references/pi-packages.md#native-terminal-ui) owns the terminal header, footer and editor in both modes; filtered npm discovery prevents duplicate initialization by the managed adapter. Installation does not authorize unrelated workflows or establish deployed acceptance.

The Pi-native `planning` skill is selected in both modes. The Constitution requires loading it before creating, saving, updating or reviewing an implementation plan, including Vault save requests; ordinary notes stay with `vault-note-capture`. Saving an approved plan preserves its content and approval state without replanning. Plans go under `~/Vault/Notes/Plans`; questionnaire, TODO and implementation handoff gates remain explicit. Native `/plan` restrictions remain binding and advisor stays user-requested-only. The capability guides distinguish skill use from mode activation. Its MIT notice ships once under Pi `_licenses`; repository-only provenance stays outside manifests. <!-- @impl: preseed/agents/pi/skills/planning/SKILL.md::Planning in Codeflare -->

`@narumitw/pi-plan-mode` uses the reviewed exact pin in the canonical [Pi package inventory](../references/pi-packages.md#source-inventory), with registry provenance retained in the committed lockfile. It registers `dist/index.ts` and provides the `/plan` collaboration workflow, read-only planning policy, structured questions, explicit completion, and implementation handoff. Candidate image/startup and deployed acceptance remain pending.

Its helper schemas and active-only policy discovery conflict with Codeflare's five-tool provider boundary. The image therefore applies one exact-version transform: helper availability and configured policy resolve from registered tools, then the finalizer exposes the frozen Plan policy and helpers during Plan turns. Version, source-layout, or partial-patch drift fails before any package write. The installed entrypoint is loaded and fail-closed verified in the image's path-correct JITI cache ([REQ-AGENT-152](../../sdd/spec/agents.md#req-agent-152-native-plan-mode-workflow-in-pi-sessions)). <!-- @impl: scripts/patch-pi-plan-mode-tool-policy.mjs::patchPiPlanModeDirectory -->

After restore on every container start, `entrypoint.sh` attempts an atomic replacement of `~/.pi/agent/pi-plan-mode.json`. If the write fails, startup logs a warning and continues; a completed startup alone does not prove the managed settings were applied. The managed policy inherits the session thinking level, keeps an approved implementation plan active, and enables built-in read/limited-shell tools plus bounded Browser Run, web retrieval, context-mode indexing/search, and Graphify query tools when those tools are available. <!-- @impl: entrypoint.sh::configure_pi_plan_mode -->

It deliberately excludes the general questionnaire, arbitrary context-mode command execution, MCP, delegation, task mutation, and advisor surfaces because Plan Mode owns its own structured question and completion tools. No shortcut or export path is configured. `/plan save` stays session-local. A pathless `/plan export` uses upstream's `PLAN.md` default; users provide an explicit path when exporting elsewhere, such as `/plan export "/home/user/Vault/Implementation Plans/<name>.md"`. Codeflare ships no automatic plan-file writer. <!-- @impl: entrypoint.sh::configure_pi_plan_mode -->

Herdr retains private XDG state while directing Pi to the canonical `~/.pi/agent` configuration root ([REQ-AGENT-172](../../sdd/spec/agents.md#req-agent-172-herdr-preserves-the-canonical-pi-configuration-root)). <!-- @impl: image/herdr/codeflare-herdr-terminal::prepare_runtime -->

Default and advanced Pi projections include an on-demand Herdr control skill. It first checks for a live Herdr pane, then documents the local CLI needed to resolve and focus tabs, create or safely close splits, create helper panes, start and steer named coding agents, wait on bounded lifecycle states, and read their output. Plain Codeflare terminals do not start Herdr. Skill metadata owns this conditional route; `SYSTEM.md` remains runtime bootstrap only ([REQ-AGENT-173](../../sdd/spec/agents.md#req-agent-173-pi-can-orchestrate-coding-agents-through-herdr), [REQ-AGENT-174](../../sdd/spec/agents.md#req-agent-174-pi-safely-controls-herdr-topology), [REQ-AGENT-258](../../sdd/spec/agents.md#req-agent-258-herdr-pane-close-protection)). <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Gate -->

[REQ-AGENT-266](../../sdd/spec/agents.md#req-agent-266-managed-pi-plan-mode-policy) owns managed Plan startup settings and live workflow. Configured Plan command prefixes still require shell parsing and read-only argument validation. <!-- @impl: scripts/patch-pi-plan-mode-tool-policy.mjs::patchParsedCommandPolicy -->

[Todo Loop](../references/pi-packages.md#todo-loop) runs alongside managed [Goal](../references/pi-packages.md#goal). It reads the existing session-scoped RPIV `todo` list and leaves task updates to `todo`. Use `/loop` for status and controls; `/todoloop` still works. Each new or reopened Pi session starts paused until `/loop resume`. Todo Loop does not reuse Goal’s settings or participate in Goal/Plan ownership ([REQ-AGENT-111](../../sdd/spec/agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions)).

In [Terminal](../../sdd/spec/agents.md#req-agent-365-terminal-workflow-command-completion), type `/loop` or `/validator` without a trailing space. Use the arrow keys to select an action, Tab to insert it, Enter to run it or Escape to dismiss the list. With no selection change, Enter shows status. <!-- @impl: preseed/agents/pi/extensions/loop-command.ts::registerLoopCommand -->

[Validator](../references/pi-packages.md#todo-validation) checks individual completions in both Pi modes. It starts paused on every session entry, including resume and reload. The Vibe Validator button and terminal commands use the same control: `/validator` shows status, `/validator resume` enables checks and `/validator pause` stops them. Enabling Validator does not enable Loop or Goal, run `/evaluate`, replace review or grant permission.

A [correction](../../sdd/spec/agents.md#req-agent-344-validator-session-feedback-and-delivery) can wake an active Loop or Goal once the agent is idle with no queued messages. Terminal and Pi Web show a short [verdict notification](../../sdd/spec/agents.md#req-agent-352-native-validator-subagent). Acceptance starts no new turn unless it releases a [pending final Goal check](../../sdd/spec/agents.md#req-agent-341-optional-todo-validation). Neither outcome restarts stopped work.

Planning defines intended outcomes. The Todo skill explains task scope and resume behavior. Validator checks alignment, scope and unnecessary complexity. It does not replace testing or PR review.

Context-mode and Evaluate [remain pinned](../../preseed/agents/pi/package.json). Existing skill tool names remain unchanged; web-access's optional `web_enable` loader follows its configured `toolActivation` policy, and an old resumed session may need a new session to acquire its recorded web-tool selection. See the [upstream Tool activation guidance](https://github.com/nicobailon/pi-web-access/blob/7bd4509ee4e417a9e0141235bbe276ff77aa81e3/README.md#tool-activation).

The [Pi package reference](../references/pi-packages.md#loading-and-warm-compatibility) owns current native-MCP and adapter lifecycle behavior. Successful startup package reconciliation disables `builtin:mcp` with `-builtin:mcp`, preserves unrelated extension selections, and leaves pi-mcp-adapter as the managed MCP lifecycle owner. A historical command-replacement warning is not proof of correct ownership or itself a crash diagnosis.

After five minutes the image-owned Pi `ask_user_question` transform keeps completed answers and notes, selects the first authored option for each unanswered question and releases the TUI or native dialog. It labels each default automatic, never manual ([REQ-AGENT-218](../../sdd/spec/agents.md#req-agent-218-bounded-pi-questionnaire-wait)). Cancellation, abort and errors do not supply decisions. Invocations remain independent; Claude and Plan Mode questions are unchanged ([REQ-AGENT-219](../../sdd/spec/agents.md#req-agent-219-pi-questionnaire-cancellation-and-isolation)).

The managed `tool_result` hook checks the complete structured result against the original questions. For each verified automatic choice, it replaces the legacy timeout denial with the same authority as a user selection, **whether or not the option is recommended** ([REQ-AGENT-260](../../sdd/spec/agents.md#req-agent-260-questionnaire-timeout-delegation)). Follow that choice without asking again, keep its automatic provenance, and honor later corrections or stops ([REQ-AGENT-200](../../sdd/spec/agents.md#req-agent-200-engineering-constitution-work-continuity)). The choice cannot bypass manual-only gates, required checks, protected server grants, security or platform limits.

On the pinned 2.16.0 runtime the header length is guidance, not a validation error. Use “Zero trust example” only as the first header, with distinct question text. Verify that all three questions appear in order and retain the selected answers. Vibe hides generated headers.

The exact-version/source guard runs before image JITI warming, after package update/repair and in the shared RPIV shadow-pin verifier ([REQ-AGENT-220](../../sdd/spec/agents.md#req-agent-220-managed-questionnaire-preparation), [REQ-AGENT-210](../../sdd/spec/agents.md#req-agent-210-managed-extension-startup-preparation)). Source implementation is present; final exact-head CI and deployed acceptance remain separate gates. <!-- @impl: Dockerfile::patch-rpiv-question-timeout --> <!-- @impl: entrypoint.sh::update_pi_and_codex_when_fast_start_disabled --> <!-- @impl: scripts/verify-rpiv-host-peers.mjs::verifyRpivExtensionStartup -->

RPIV declares host `typebox` as a wildcard peer rather than a runtime dependency. The shared image/startup preparation remains idempotent for this metadata and repairs older dependency-shaped installations after restore or npm repair. All three extensions must still load without host-dependency warnings through both installed Pi SDKs under [REQ-AGENT-210](../../sdd/spec/agents.md#req-agent-210-managed-extension-startup-preparation). The built-in `/mcp` replacement warning is a separate compatibility observation and does not weaken that gate.

Startup removes explicit retired package registrations, including `pi-goal-list-loop-audit`, and the retired response and Usage packages. The known local Todo Loop registration converges to the managed npm entry. The retirement pass changes only registrations: it does not write package files, Goal settings, credentials, or history ([REQ-AGENT-209](../../sdd/spec/agents.md#req-agent-209-retired-pi-package-migration)). <!-- @impl: entrypoint.sh::removedPackageIds -->

PR review has no continuation-loop control. Its [ingress authority](../../sdd/spec/agents.md#req-agent-171-user-scoped-review-completion-and-common-consent), exact-head CI, and triage gates remain separate from Todo Loop. See [local Remediation delivery](#local-pi-fix-delivery) for next-turn dispatch.

Review ingress now has one durable fact: the current exact PR identity has a user-scoped completion marker, or it does not. Pi resolves only the active checkout at startup, resume, clone, switch, checkout, pull, a successful `git merge` or `gh pr merge` that changes the active checkout or full `HEAD` ([REQ-AGENT-168 AC3](../../sdd/spec/agents.md#req-agent-168-review-boundary-classification)), push, PR creation, and PR reopen. Claude applies the same rule through SessionStart, PreToolUse merge snapshots, and PostToolUse.

Enterprise Review selection resolves a completed foreground clone’s checkout, not the directory that ran the clone. Background clone submission, failed transitions, disabled Review, and confirmed non-candidates (no SDD, no PR, closed PR, or unprotected base) are silent. <!-- @impl: preseed/agents/pi/extensions/active-repo-memory.ts::commandInvocations -->

Parent-bound enrollment for the selected repository comes before authenticated GitHub discovery. Confirmed absent or disabled enrollment selects local Review. If enrollment is unavailable, GitHub can still establish that no boundary applies. An open protected-base PR with unknown enrollment does not fall back to local Review or reach protected Action discovery. Local Review still requires authoritative PR metadata before launching or clearing a boundary. <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::selectOperatorReviewApplicability -->

Local public-GitHub target resolution uses `GH_REPO` first, then Git's `remote.<name>.gh-resolved` default. Without either, remote priority is `upstream`, `github`, then `origin`. Conflicting defaults, tied custom remotes with different targets, malformed identities and unsupported host selections remain unavailable. A candidate PR's URL must match that target; repository-ID and boundary reads are bound to the same repository. The selector pins the checked-out branch and full local `HEAD`, then rechecks them after the exact-PR read. A lagging GraphQL discovery head cannot replace that identity. REST metadata must still match before selection succeeds; the local engine retains its existing bounded head-convergence checks. <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::localReviewRepository --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::selectOperatorReviewApplicability --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview -->

Remote eligibility requires a configured, enabled and trusted repository Action plus an installed, enabled Conductor available to the user. Confirmed absent, disabled or ineligible installations automatically retain local Review; remote-only authority cannot block those local paths. The selector reuses the canonical clone-target and preexistence guards without changing consent ([REQ-OPERATOR-053 AC3](../../sdd/spec/operators.md#req-operator-053-enterprise-pr-boundary-review-handoff), [REQ-AGENT-169 AC1](../../sdd/spec/agents.md#req-agent-169-clone-consent-lifecycle)). These source corrections do not establish the cause of an earlier deployed warning.

Internal GitHub metadata requests identify Codeflare with the required User-Agent; the outer `gh` request's header does not supply it for separately constructed discovery requests. A rejected lookup remains unavailable rather than being treated as an absent Review Action ([REQ-GITHUB-003](../../sdd/spec/github.md#req-github-003-enterprise-egress-injected-github-credentials)). <!-- @impl: src/github-interceptor.ts::GitHubInterceptor -->

In a repository containing `sdd/README.md`, a push qualifies only when the checked-out branch heads an open PR to `develop`, `main`, or `master`; PR creation and reopen qualify only for those protected bases. Repositories without that SDD file do not enter boundary review, avoiding SDD-specific review machinery where SDD has not been adopted. A verified qualifying transition with no marker emits one launch plan, with CI when required. An independently verified [docs-only `develop` push](ci-cd.md#docs-only-synchronization) can omit CI. The root ends that turn immediately. Ordinary marker misses offer `Mark review complete` and `Launch review`; recovery of a matching blocked local Pi delivery offers only `Launch review`. Fetch, inspection, local mutation, merges without an active-checkout or full-`HEAD` transition, detached or path checkout, and unrelated-ref pushes stay inert ([REQ-AGENT-036](../../sdd/spec/agents.md#req-agent-036-pr-boundary-review-trigger-conditions); [REQ-AGENT-171](../../sdd/spec/agents.md#req-agent-171-user-scoped-review-completion-and-common-consent)).

<a id="pi-pinned-push-review"></a>

Pinned delivery verifies the PR response’s host and base repository, then matches the destination to the authoritative head repository, including forks ([REQ-AGENT-036 AC7](../../sdd/spec/agents.md#req-agent-036-pr-boundary-review-trigger-conditions)). After recovery consent, verify the same PR identity and live checkout, then verify them again if the final `develop` CI-decision refresh applies. A changed or unverified PR or checkout stops recovery. If only destination attribution is lost, the consented launch can proceed as ordinary Review without delivery or CI credit.

<a id="pi-rest-pr-creation"></a>

In Pi, a successful standalone `gh api -X POST repos/<owner>/<repo>/pulls` qualifies only with one receipt identifying the exact PR web URL for that repository. Background calls, batch tools, and ambiguous output do not qualify as creation receipts. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::createdRestPrTarget --> With exactly two commands, `git push … && gh api -X POST repos/<owner>/<repo>/pulls` can qualify for the push if the whole call succeeds and the push matches the checked-out head. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::attributableReviewInvocation --> Standalone receipt forms are a bare web URL, a JSON string containing that URL, or a JSON object with a top-level `html_url` (or `url` if `html_url` is absent or null). An object’s `number`, if present, must equal the PR number in the URL; the protected base, checked-out branch, and exact head still have to match. REST reads and edits do not qualify ([REQ-AGENT-036 AC1](../../sdd/spec/agents.md#req-agent-036-pr-boundary-review-trigger-conditions)).

Outside Enterprise mode, Pi also accepts the quiet Bash body-file sequence: optional literal `cd`, `set -e`, `body=$(mktemp)`, `trap 'rm -f "$body"' EXIT`, a quoted heredoc written to `"$body"`, then the final PR creation POST. Only the POST may emit the receipt. Compound receipts require the original head SHA and protected base, either as REST `head.sha` and `base.ref` or the projection below. A standalone projected receipt must supply both fields if it supplies either as a string. Pi verifies the receipt against GitHub and the checkout. The preflight lookup must succeed, and the new PR number must be greater than any PR it returns. A failed lookup or unverified delivery neither launches nor requests consent. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::compoundRestPrCommand --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::restPrReceipt --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

Keep executable lines free of Bash continuations. A continuation can create the PR without triggering Review. Literal backslashes in the quoted body are allowed. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::hasExecutableShellLineContinuation -->

The local Bash pipeline below also qualifies. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::createdRestPrTarget --> Feed the quoted heredoc to `jq` and pipe its output directly into the final POST. Replace the repository, branch, title, and body with your PR details. Keep the response projection unchanged. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewRestBodyPipeline -->

```bash
jq -n --rawfile body /dev/stdin '{title:"Fix checkout",head:"develop",base:"main",body:$body}' <<'EOF' | gh api -X POST repos/OWNER/REPOSITORY/pulls --input - --jq '{number,html_url,head:.head.sha,base:.base.ref}'
Describe the change here.
EOF
```

The result must be one JSON object with the PR number and matching web URL, full head SHA, and protected base. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::createdRestPrTarget --> Review independently verifies the checkout and PR, including the receipt’s head and base. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::matchesCreatedPr --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::selectOperatorReviewApplicability -->

Run a consent-eligible merge in its own Pi tool call ([REQ-AGENT-168](../../sdd/spec/agents.md#req-agent-168-review-boundary-classification)). <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector -->

During an active remote Review, unrelated REST creation leaves the round alone. If a verified candidate’s remote selection is unavailable and the checkout still matches, Pi shows an unavailable notice without interrupting the active round ([REQ-AGENT-036](../../sdd/spec/agents.md#req-agent-036-pr-boundary-review-trigger-conditions)). <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector -->

A selected or automatic launch still uses the established lane classifier, deterministic temporary reports, and exact-head CI correlation. Pi keeps one current round in memory. Claude limits transcript inspection to bytes after one `/run/codeflare/review-session` offset. A blocked local Pi delivery records only the delivery context needed for verified recovery; it does not persist authorization or reviewer progress. Neither runtime persists partial lane state, launch decisions, counters, or missing-work demands. If work stops or the process reloads, the next delivery starts a fresh round and the next non-delivery exposure asks again. This is deliberate. Recovering half a review was the mechanism that kept reviving old authority.

Local Pi review sends the full launch plan and Remediation request to the agent without adding them to chat. When UI notifications are available, Pi shows **Codeflare Review System Launched: PR #…** and **Codeflare Review Remediation Launched: PR #…**. The visible table is headed **Codelfare Review System Triage: PR #…**. Consent prompts and errors remain visible. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

In local Review, after canonical triage, Remediation handling revalidates the exact GitHub identity and writes its marker before emitting the Remediation follow-up. Marker files live under `~/.codeflare/review-state/v1`, retain ten heads per repository and branch, expire after 30 days, and sync through the common home-directory R2 filters. The local write does not wait for or trigger R2; regular cadence or final sync carries the marker, so another device may repeat the prompt before convergence ([REQ-STOR-027](../../sdd/spec/storage.md#req-stor-027-review-completion-marker-sync)).

No executable review source reads or migrates `.git/sdd-review-*` files. Linked worktrees and separate clones therefore observe the same marker when they share the user's R2 bucket. Session restart never reconstructs review ownership from an old transcript.

Image preparation adapts the locked native subagent package so withheld announcements steer after all current tool results, before the next model request, rather than waiting for queued follow-ups to drain. Routine success payloads reach the model without a visible message ([REQ-AGENT-216 AC3](../../sdd/spec/agents.md#req-agent-216-quiet-pi-subagent-defaults)). Failures and actionable notices remain visible. Claimed or consumed outcomes remain suppressed; ordering, shutdown silence and settled idle/error fallback remain intact ([REQ-AGENT-053 AC6](../../sdd/spec/agents.md#req-agent-053-pi-native-review-result-correlation)). The version-bound [preparer](../../scripts/patch-pi-subagents-notifications.mjs) rejects unknown source bytes without changing npm integrity or adding a CI-specific notification channel. This image-owned preparation changes no managed seed content; rollout and a fresh Pi process are separate from source/fixture evidence. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::patchPiSubagentsNotifications -->

`@juicesharp/rpiv-todo` is pinned in the owning manifest; its overlay loads lazily, expands complete tool output when requested, restores bounded widget height after collapse, and narrows model guidance to multi-step task lists. The upstream session-isolation correction remains intact: task state is keyed by Pi session ID and context-free rendering stays bound to the foreground slot. The temporary [AD100](../decisions/README.md#ad100-pin-the-upstream-rpiv-todo-session-isolation-fix) source override that preceded the upstream fix is retired — no postinstall guard or payload remains, and a host test guards the reviewed version and integrity ([REQ-AGENT-081](../../sdd/spec/agents.md#req-agent-081-rpiv-todo-session-isolation)).

`web_search` defaults to the `auto-summary` workflow via a preseeded, create-if-missing `~/.pi/web-search.json` (`{"workflow": "auto-summary"}`). A user who edits that file to opt back into the interactive `summary-review` workflow has their choice respected on later boots.

After restore, dependency warm-up and optional runtime updates, managed startup prepares `<agent-dir>/pi-web-access/last-seen-version.json` with the actual installed package version before releasing Pi. This suppresses the upstream unsolicited upgrade/changelog notice without patching the package, intercepting notifications or changing real tool/error behavior. The marker uses Pi's `PI_CODING_AGENT_DIR` (including `~/` expansion), otherwise `~/.pi/agent`, not web-search's separate configuration directory. Already-current markers stay byte-unchanged, and updates preserve unrelated valid marker metadata and preferences. An absent package is skipped without installation; malformed state or symlink/nonregular conflicts remain untouched with a content-free warning, and startup continues. This guard does not guarantee suppression when preparation is refused. See [REQ-AGENT-237](../../sdd/spec/agents.md#req-agent-237-quiet-pi-web-access-startup). <!-- @impl: entrypoint.sh::release_agent_pty_after_fast_start_updates -->

The [upstream web-access fix](https://github.com/nicobailon/pi-web-access/releases/tag/v0.14.0) addresses the former interactive-curator fallback crash. The container remains headless, so `auto-summary` is still the only default workflow that can complete without a browser-approval UI; users who deliberately provide such a UI may retain their own `summary-review` setting.

### Pi prompt ownership and budget

Pi uses metadata-backed discovery rather than an eager generated Skills index. `capability` searches relevant tools and eligible skills; optional case-insensitive `tool:` and `skill:` prefixes narrow the kind. `query: "skill:graphify"` returns the exact eligible skill and its actual path. Results contain at most three relevant compact matches, not a catalog. Use ordinary native `read` for a needed skill, read known paths directly, and reuse loaded guidance. Search does not return or inject skill bodies, read references, activate tools, or connect servers; exact tool `name` activation remains separate and takes precedence over `query`. The Constitution explicitly routes agents to discover and read skills, not activate them ([REQ-AGENT-095](../../sdd/spec/agents.md#req-agent-095-compact-pi-skill-catalog), [REQ-AGENT-096](../../sdd/spec/agents.md#req-agent-096-on-demand-pi-tool-activation)).

For scope, verification or recovery guidance in Advanced Pi, query `skill:hermes-memory` and read the returned guide. Native Hermes tools use this same live registry: `query: "tool:memory_search"` discovers search, and `name: "memory_search"` activates it. `memory_add`, `memory_replace` and `memory_remove` are individually discoverable and activatable after the managed adapter loads; they are not eagerly enabled or maintained in a separate static catalog. <!-- @impl: preseed/agents/pi/extensions/capability.ts::capabilityExtension -->

The compiler emits a per-mode `.pi/agent/capability-skill-policy.json` from original invocation metadata before hiding seeded native catalog entries. It includes false entries and no descriptions. At `before_agent_start`, discovery observes Pi's selected resource winners, paths, and provenance and refreshes a scalar snapshot; `session_start` clears it. Hidden skills need an affirmative validated policy match to their canonical user/top-level seed path. Originally restricted skills, project/package overrides, and symlink escapes acquire no exception; untrusted project skills are excluded. Missing or malformed policy grants no exceptions while ordinarily invocable native skills remain eligible. Discovery neither scans skill directories nor owns subsequent context. <!-- @impl: scripts/agent-seed-core.mjs::finalizePiSkillDiscovery --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::eligibleSkillSnapshot -->

Pi scans the learned-skill directory at startup and on reload. For [Hermes learned-skill lookup](../../sdd/spec/memory.md#req-mem-047-owner-wide-hermes-skills), `capability` checks explicit files from its eligible snapshot and eligible canonical saves observed in this session, even if they were absent at startup. It checks the current file’s invocation flag without repeating Pi’s directory scan or refreshing the native picker. Hermes manages the files; lookup does not rewrite them. <!-- @impl: preseed/agents/pi/extensions/capability.ts::capabilityExtension --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::liveLearnedSkills -->

The original prompt migration preserved the Constitution, eager Git/review and startup/resume rules, local-execution gates, Vault guidance, package catalogs, bootstrap/reset behavior, Plan/Inline ownership, and `/ctx`. ([REQ-AGENT-095](../../sdd/spec/agents.md#req-agent-095-compact-pi-skill-catalog), [REQ-AGENT-096](../../sdd/spec/agents.md#req-agent-096-on-demand-pi-tool-activation)). Native review and extraction owners activate the launch tool before unchanged follow-ups under [REQ-AGENT-265](../../sdd/spec/agents.md#req-agent-265-pi-event-owned-subagent-activation).

The measured pre-reduction Pi provider-boundary system prompt is 32,416 characters in an isolated working directory. The ongoing cap is 14,000 characters in both modes for the image fallback and signed managed projection. Serialized registered-tool schemas and additive project context are reported separately; project context remains byte-unaltered and cannot make the controlled prompt fail its cap.

Codeflare owns Pi prompt assembly, `SYSTEM.md`, compact shared `AGENTS.md`, executable hard-policy guards, compiler support, and the image fallback. `codeflare-curation` owns its managed source inventory, modes, invocation visibility, managed projection measurement, and signed publication. A shared fallback path cannot complete delivery while its managed bytes remain stale. An explicit checkpoint alignment covers the entire compiler-eligible canonical Claude/Pi inventory, including additions, removals, mode metadata, and historical retirements; it is not limited to paths already shared. Completion requires the recorded source comparison, protected real-runtime curation evidence for both managed modes, and immutable signed publication. Compiler-pin synchronization is a separate six-input comparison under [REQ-AGENT-148 AC5](../../sdd/spec/agents.md#req-agent-148-protected-managed-release-publication). The lossless migration ledger is `scripts/pi-prompt-rule-ledger.json` ([REQ-AGENT-156](../../sdd/spec/agents.md#req-agent-156-bounded-lossless-pi-prompt)).

Implements [REQ-AGENT-076](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement) AC1/AC2, [REQ-AGENT-255](../../sdd/spec/agents.md#req-agent-255-pi-always-on-tool-defaults) AC1/AC2, [REQ-AGENT-085](../../sdd/spec/agents.md#req-agent-085-pi-reviewer-direct-evidence-transport) AC1-AC3, and [REQ-AGENT-089](../../sdd/spec/agents.md#req-agent-089-pi-context-mode-foreground-ownership); source: `entrypoint.sh::warm_pi_npm_dependencies` (filtered context-mode package + tool extensions), `preseed/agents/pi/extensions/context-mode-runtime.ts` (foreground ownership), `preseed/agents/pi/extensions/ctx-command.ts::handleContextModeCommand` (state-changing `/ctx on|off` persistence + reload), the Pi reviewer agents (Bash-only transport), the main-execution web-search default block, `preseed/agents/pi/skills/advisor/SKILL.md`, and `preseed/agents/pi/package.json`.

**Storage**: `sessionMode?: 'default' | 'advanced'` in
`UserPreferences` (KV). Undefined = `'default'`.

**Resolver**: `resolveSessionMode(prefs, env?)` in
`src/lib/session-mode.ts` -- single source of truth for the
`?? 'default'` fallback. Under `ENTERPRISE_MODE`, it short-circuits to
`'advanced'` before consulting `prefs`, so a JIT-provisioned enterprise
user with no stored preference still resolves to Pro
([REQ-ENTERPRISE-001](../../sdd/spec/subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode) AC2). Consumers resolving the current mode use this resolver (with billing entitlement clamping where required). Preference writes still validate the requested mode and compare raw persisted values for change detection and reconciliation publication fencing; those comparisons do not resolve the current mode ([REQ-AGENT-004](../../sdd/spec/agents.md#req-agent-004-two-session-modes-standard-and-pro) AC2). <!-- @impl: src/lib/session-mode.ts::resolveSessionMode --> <!-- @test: src/__tests__/lib/session-mode.test.ts (resolveSessionMode / REQ-AGENT-004 (two session modes: default and advanced; default when prefs unset; honors persisted sessionMode)) -->

**When mode takes effect**: On any of: explicit "Recreate AI agent
skills & rules" click, new bucket creation, Stripe mode change
(upgrade or downgrade via webhook), subscription termination
(`customer.subscription.deleted`), Settings toggle of
`sessionMode`, automatic upgrade on release (triggered by
`preseedNeedsUpgrade: true` in the initial dashboard ancillary-status
response; see
[REQ-AGENT-049](../../sdd/spec/agents.md#req-agent-049-auto-upgrade-preseed-on-release)),
or the one-time enterprise Pro upgrade — at session start or first
dashboard load (same `preseedNeedsUpgrade` UPDATING affordance as a
release upgrade) — for a pre-existing bucket whose stored preference
is not yet `advanced` (stamped only after a successful reconcile, so
a failure retries;
[REQ-ENTERPRISE-315](../../sdd/spec/subscription.md#req-enterprise-315-enterprise-pro-seed-migration) AC1/AC2).

The Settings toggle immediately triggers server-side reconciliation
as part of the `PATCH /api/preferences` call -- no separate Recreate
click is required; the UI shows a confirmation ("Agent skills updated
for X mode. Takes effect in new sessions.") when the toggle
completes. On Stripe-driven or Settings-driven reconciliation,
preseed files are overwritten to match the new mode. Ordinary personal
files outside the authorized cleanup scope are preserved; verified
inactive-agent paths and Exclusive governed roots follow the deletion
rules below. Implements
[REQ-AGENT-249](../../sdd/spec/agents.md#req-agent-249-session-mode-seed-reconciliation) AC1–2 and
[REQ-AGENT-005](../../sdd/spec/agents.md#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers).

**Recreate and mode projection:** `getConfigsForMode()` validates unique target keys within each mode, and `getPreseedKeysNotInMode()` excludes variant-per-mode keys still live in the target mode. Storage owns exact deletion authorization, verified inventories, provenance, preflight bounds, conditional mutation, readback, and success-only publication. See [Durable seed reconciliation](storage-and-sync.md#durable-seed-reconciliation) and [Managed-resource persistence modes](storage-and-sync.md#managed-resource-persistence-modes).

Recreate is an explicit user-triggered rescue for a broken agent environment, not an automatic action. It deliberately replaces user-edited managed skills, rules and related agent files with the selected curated or baked versions. User-created Vault files and unrelated user files remain untouched. Automatic upgrades and mode-change reconciliation are separate workflows ([REQ-AGENT-011](../../sdd/spec/agents.md#req-agent-011-agent-skills--rules-manually-recreatable-from-settings)).

Direct automatic Mutable deltas preserve unchanged markerless user edits; manual Recreate and mode changes overwrite desired paths. Provenance governs active-agent retirement, while verified inactive ownership authorizes exact deletions. Exclusive reconciliation is destructive inside governed roots only after admission and preflight gates. Do not generalize this into “no listings” or “user files are never touched”.

Durable seed ownership and cleanup are documented in [Storage & Sync](storage-and-sync.md#durable-seed-reconciliation). Provenance retirement, verified inactive-path deletion, historical signed retirements, interrupted-target recovery, and direct applied-to-target deltas have distinct authorization rules. Observational progress and successful POST responses are not applied-state proof.

<a id="preseed-components"></a>
## Artifact Inventory and Sources

ECC (Everything Claude Code)-derived rules, agents, commands, and skills are preseeded directly
to the agent config filesystem. No external plugins are installed.

| Artifact class | Canonical inventory / source | Generated or runtime target |
|---|---|---|
| Mode and feature selection | `preseed/agents/claude/manifest.json` | Per-agent projected files |
| Agent definitions | `preseed/agents/claude/agents/` plus manifest membership | Claude/Pi/OpenCode agent directories |
| Rules and commands | Claude seed directories plus manifest membership | Agent-specific rule/command surfaces |
| Skills and plugins | Seed trees, `ORIGIN.md`, plugin manifests, lock/pin inputs | Runtime skill/plugin directories |
| Pi runtime packages | `preseed/agents/pi/package.json` and lock | Image cache then `~/.pi/agent/npm` |
| Generated seed | `scripts/generate-agent-seed.mjs` output | Image-baked `/opt/codeflare/agent-seed-bake/<mode>/<key>` |
| Runtime projection | `entrypoint.sh` merge/copy functions | User-home agent configuration |

Do not infer inclusion from a file's mere presence: manifest membership, mode gates, generator behavior, and agent-specific adapters are jointly authoritative.

**Agents**: the manifests are authoritative. Representative advanced agents include `architect`, `code-reviewer`, `spec-reviewer`, `doc-updater`, `deep-reviewer`, `memory-capture`, and `vault-extract`. They are preseeded to `~/.claude/agents/*.md`
(and adapted equivalents for other agents) via the manifest pipeline
with `"modes": ["advanced"]`. `deep-reviewer` is invoked exclusively
by `/review --deep`; it reads SDD REQ + impl + tests and judges
behavioral spec-vs-code match per acceptance criterion. Each agent definition has YAML
frontmatter with `name`, `description`, `tools` (emitted as a record
`{read: true, write: true}` for OpenCode, instead of array format),
and `model` (CC only).

**Commands**: the manifest-defined command set includes `brainstorm`, `debug`, `deploy`, `review`, `sdd`, and the Cloudflare build helpers. Claude command files are preseeded to `~/.claude/commands/*.md`; Pi native commands use their own registrations. Planning transitions are handled via Plan
Mode (a built-in Claude Code primitive), not a slash command. `/review`
takes mandatory scope flags (`--all` or `--diff`) plus optional
`--deep` (Phase 3 behavioral REQ verification via parallel
deep-reviewer agents) and `--verify-high` (Phase 7 external-LLM
second-opinion); invoking it with no arguments prints a CLI help
screen and exits without running.

**Skills** (each preseeded as `<name>/SKILL.md`) retain focused product and workflow
ownership. Core entries include `cloudflare-stack`, `ship` (+ reference files),
`humanize` (+ measurement reference), `spec-driven-development`
(+ reference templates for `/sdd init` scaffolding), `sdd-init`, `sdd-clean`,
`vault-operations`, `vault-note-capture`, and `graphify`. Platform and design specialists
remain under their routed owners. Generic language, architecture, framework, migration,
deployment-pattern, retrieval, search-first, and debugging advice packs are absent;
repository evidence and current authoritative platform sources govern those decisions
([REQ-AGENT-196](../../sdd/spec/agents.md#req-agent-196-repository-led-technology-guidance)).

Standard and Advanced managed sessions include `codeflare-capabilities`. A broad capability or onboarding question loads the router and asks whether the user is a beginner or expert, unless they explicitly selected a track. Beginner gets a plain-language Vibe coding guide from idea through delivery. Expert gets the full catalog in first-person active voice. It connects end-to-end engineering ownership, proof, browser workspaces, specialist coordination, continuity, durable knowledge, design, persistence boundaries, and configured controls through concrete outcomes and honest limits, then gives the user a bounded-task launchpad and a stable numbered menu. Seeded onboarding, documentation, toolchain, and example tutorials use the same agent-owned voice while factual platform controls retain their real owners. ([REQ-AGENT-189](../../sdd/spec/agents.md#req-agent-189-layered-codeflare-capability-discovery), [REQ-AGENT-190](../../sdd/spec/agents.md#req-agent-190-portable-capability-discovery-delivery))

The expert tutorial distinguishes short-term Hermes recall and [eligible graceful-stop consolidation](../../sdd/spec/memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown) from durable Vault knowledge. It explains Vibe and Code and how `/loop` and `/goal` complement each other. The tutorials state that every Enterprise session receives advanced capability scope with Pi as the primary agent, and keep deployment credentials and supported intercepted credentials outside Enterprise containers. Questions scoped to a repository, file, component, failure, or task use that context instead of the generic tour. ([REQ-AGENT-207](../../sdd/spec/agents.md#req-agent-207-user-focused-capability-deep-dives), [REQ-AGENT-190](../../sdd/spec/agents.md#req-agent-190-portable-capability-discovery-delivery))

The seven image-baked Storage tutorials remain user material rather than Codeflare implementation documentation. Getting Started opens with a session and the broad capability question, the Documentation overview gives a workspace summary and next-step links, Toolchain walks one user-owned Workers deployment, and Examples supplies three bounded project specifications plus their execution guide. Actual Codeflare architecture and operator detail remains in this documentation collection. ([REQ-AGENT-207](../../sdd/spec/agents.md#req-agent-207-user-focused-capability-deep-dives))

Replies `1` through `15`, comma-separated selections, and named follow-ups load only the selected references: SDD, boundary reviews, curation, durable data and ephemeral compute, terminals, Browser IDE, Zero Trust, interceptors, Cloudflare Gateway, MCP portals, Cloudflare AI Gateway, Browser Run, agentic primitives, design systems and Operators. Each deep dive teaches one practical path, qualifies configuration dependencies, and includes something the user or operator can try. Tutorials use Codeflare to advance the user's work; internal source paths, requirement IDs, implementation anchors, and maintainer navigation remain internal evidence rather than user-facing content. The interception deep dive explains supported connections without asking ordinary users to inspect tokens or administrator telemetry. ([REQ-AGENT-207](../../sdd/spec/agents.md#req-agent-207-user-focused-capability-deep-dives))

Selected pages are complete first-person answers; examples remain unexecuted until separately requested. Literal model reproduction is best-effort, not a byte-exact guarantee. ([REQ-AGENT-207](../../sdd/spec/agents.md#req-agent-207-user-focused-capability-deep-dives))

Pi's compact routing rule covers broad capability and onboarding questions (including “What can you do?”), tour requests, and numbered tutorial replies. It directs Pi to read the router's installed `SKILL.md` path before answering and explicitly excludes `capability` for these broad tutorial requests. General task discovery can search tools and skills, but skill names are never tool activation requests. No platform inventory enters the always-loaded prompt. The curation tree owns managed tutorial content and compiler fan-out. The separately versioned image fallback is not a second tutorial editing target. ([REQ-AGENT-096](../../sdd/spec/agents.md#req-agent-096-on-demand-pi-tool-activation), [REQ-AGENT-190](../../sdd/spec/agents.md#req-agent-190-portable-capability-discovery-delivery))

The SDD enforcement family is advanced-only: `spec-enforce` +
`spec-enforce-ac` + `spec-enforce-truth`, `doc-enforce` +
`doc-enforce-lanes` + `doc-enforce-shape` + `doc-enforce-truth`, and
`tdd-enforce`. `spec-enforce-truth` requires at least one resolving `@test`
anchor per non-manual AC, parses multiple anchors independently, and validates
every declared block ([AD108](../decisions/README.md#ad108-per-ac-test-evidence-permits-multiple-resolving-anchors)). The git-workflow family is `ci-monitoring`,
`git-review-pipeline` (advanced-only), `pr-workflow`, and `deploy-credentials`.

Every PR creation or material title/body rewrite reads one canonical authoring reference regardless of either branch. The body uses a stable sequence for summary, shipped behavior, explanatory issue/PR/requirement/decision links, exact evidence, boundaries, completion state, and final review history. Detail scales to the change; raw requirement and commit catalogs do not count as traceability. The reference combines GitHub's linking behavior with the recurring evidence patterns in the latest 50 Codeflare `develop`-to-`main` promotions ([REQ-AGENT-212](../../sdd/spec/agents.md#req-agent-212-canonical-pull-request-history-record)).

Managed curation source and the aligned baked fallback provide the advanced design family: `design` routes by work mode, purpose, platform, and available direction to one web, mobile, desktop, static, or incumbent authority, while components, performance, motion, and available finishing tools remain subordinate. Shared operational and component references preserve that platform owner. The inventory includes `desktop-native-design` and `motion-design` and excludes UI UX Pro Max and `emil-design-eng`. ([REQ-AGENT-179](../../sdd/spec/agents.md#req-agent-179-portable-visual-design-routing), [REQ-AGENT-180](../../sdd/spec/agents.md#req-agent-180-portable-frontend-design-authority), [REQ-AGENT-181](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility), [REQ-AGENT-182](../../sdd/spec/agents.md#req-agent-182-purpose-and-platform-design-routing), [REQ-AGENT-183](../../sdd/spec/agents.md#req-agent-183-native-mobile-design-authority))

Operational dashboards establish operator decisions, density, data quality, workflow, and responsive scope before selecting components. Component registries provide implementation material only after information architecture and visual direction exist. Framework performance follows repository evidence and measured browser results rather than a generic React or Next.js recipe; protected or input-dependent I/O starts after validation and authorization. ([REQ-AGENT-184](../../sdd/spec/agents.md#req-agent-184-operational-information-design), [REQ-AGENT-185](../../sdd/spec/agents.md#req-agent-185-component-system-and-registry-boundaries), [REQ-AGENT-188](../../sdd/spec/agents.md#req-agent-188-external-design-dependency-safety))

External skills, registries, MCP servers, presets, and package commands remain untrusted until reviewed and never execute merely to determine applicability. Simple motion stays in CSS or the incumbent system; specialist choreography activates only for demonstrated complexity. Missing registries, MCP access, or animation tooling do not block the owning workflow. ([REQ-AGENT-186](../../sdd/spec/agents.md#req-agent-186-conditional-complex-motion-delegation), [REQ-AGENT-188](../../sdd/spec/agents.md#req-agent-188-external-design-dependency-safety))

Advanced Pi carries one short always-active rule that loads `design` only for visual work. When installed, `impeccable` keeps its explicit multi-command skill and native offline/live detector, while implicit discovery narrows to critique and finishing. Its aesthetic detections are advisory until the brief, platform, incumbent system, approved evidence, and selected owner establish whether the pattern is justified. ([REQ-AGENT-179](../../sdd/spec/agents.md#req-agent-179-portable-visual-design-routing), [REQ-AGENT-181](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility))

Routing-guidance evaluation does not establish rendered, device, accessibility or performance acceptance. [REQ-AGENT-137](../../sdd/spec/agents.md#req-agent-137-design-skill-review-boundary) and [REQ-AGENT-187](../../sdd/spec/agents.md#req-agent-187-design-routing-evaluation-matrix) retain the separate routing and evaluation obligations.

Impeccable is scoped to Claude + Pi only: Claude gets the vendored tree in
`~/.claude/skills/impeccable/`; Pi gets a dedicated copy under
`~/.pi/agent/skills/impeccable/` with paths re-pointed. Both launchers use the versioned, image-owned native engine, never a runtime download or self-update; boot and successful sync restore their executable bits. ([REQ-AGENT-181](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility))

A fail-closed updater overlay preserves evidence-bound web and native audit scoring, complete rating thresholds, platform-aware target guidance, `PRODUCT.md` context, contextual browser-surface advice, neutral specialist framing, and removal of mutable package permission across upstream refreshes. The image builds the native engine from checksum-pinned source with configured idle-grace and no-symlink raster-scan corrections. Behavioral tests cover executable wait state and updater mutation boundaries without pinning aesthetic prose. The vendored bundle is shadow-pinned by `bump-shadow-pins.yml`, whose reviewed repository update refreshes both copies, updates both manifests, and regenerates the seed ([REQ-AGENT-259](../../sdd/spec/agents.md#req-agent-259-reviewed-impeccable-bundle-refresh)). ([REQ-AGENT-137](../../sdd/spec/agents.md#req-agent-137-design-skill-review-boundary), [REQ-AGENT-163](../../sdd/spec/agents.md#req-agent-163-impeccable-browser-question-idle-lifecycle), [REQ-AGENT-164](../../sdd/spec/agents.md#req-agent-164-impeccable-raster-scan-traversal), [REQ-AGENT-181](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility), [REQ-AGENT-194](../../sdd/spec/agents.md#req-agent-194-evidence-bound-impeccable-policy))

Impeccable 4.10 separates critique scoring/personas into `reference/critique-rubric.md` and conditionally loads the new-work world/comp references. Managed handoffs use isolated generic subagents with delivered role references when named specialists are not shipped; read-only reviewers receive explicit evidence, and documenter writes settle before later corrections. Normal native dispatch forces the supported no-switch-sync, no-update-check, no-telemetry and Pro-off controls while retaining local context, detector and report operations. These controls suppress the corresponding automatic channels, not every account/network command; optional account operations still require explicit authorization, and native diagnostics never authorize mutable `npx` execution. Browser `shot` defaults and the fixed motion-capture viewport are evidence for those captures, not proof of every device or smoothness condition. ([REQ-AGENT-181](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility), [REQ-AGENT-194](../../sdd/spec/agents.md#req-agent-194-evidence-bound-impeccable-policy))

Impeccable launcher/engine pairings and retained compatibility engines are owned by the [image manifests](../../image/impeccable-engine.json) and [`Dockerfile`](../../Dockerfile). Neither launcher downloads a missing engine or silently selects another version. The native-layout refresh excludes the retired JavaScript-server overlay; the Rust toolchain and every upstream source are checksum-pinned. PR Checks compile focused probes from the exact affected upstream Rust logic, reproduce early closure and symlink traversal, and verify the patched wait and scan boundaries in under one minute without building a container. The deployment image build separately compiles and exercises the complete native binary. ([REQ-AGENT-163](../../sdd/spec/agents.md#req-agent-163-impeccable-browser-question-idle-lifecycle), [REQ-AGENT-164](../../sdd/spec/agents.md#req-agent-164-impeccable-raster-scan-traversal), [REQ-AGENT-181](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility), [REQ-OPS-058](../../sdd/spec/operations.md#req-ops-058-fast-impeccable-native-engine-regression), [REQ-OPS-059](../../sdd/spec/operations.md#req-ops-059-complete-impeccable-native-binary-verification))

A missing image engine fails explicitly instead of downloading one. Managed-source alignment must also carry this native bundle and remove its obsolete JavaScript implementation from source and manifests. Native-engine availability is separate from npm hash equality. Publish the new curation source only after the new image and matching deployed compiler/runtime hash are verified; publication and activation remain separate gates. ([REQ-AGENT-163](../../sdd/spec/agents.md#req-agent-163-impeccable-browser-question-idle-lifecycle), [REQ-AGENT-164](../../sdd/spec/agents.md#req-agent-164-impeccable-raster-scan-traversal), [REQ-AGENT-181](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility), [REQ-OPS-058](../../sdd/spec/operations.md#req-ops-058-fast-impeccable-native-engine-regression), [REQ-OPS-059](../../sdd/spec/operations.md#req-ops-059-complete-impeccable-native-binary-verification))

The shared compiler emits Impeccable's `scripts/VERSION` and `scripts/impeccable.cmd` as plain text and `scripts/impeccable` as a shell script in both native trees. Unknown file types still fail signed-release validation; do not allow binary documents to work around a missing text/script classification. This compiler change requires advancing curation's pin after successful Codeflare deployment. ([REQ-AGENT-147](../../sdd/spec/agents.md#req-agent-147-signed-managed-agent-configuration-releases) AC2/AC4)

The Apache-2.0 Cloudflare bundle tracks
[`cloudflare/skills@f96bff7`](https://github.com/cloudflare/skills/commit/f96bff754e428838818017f75817f0f9428acd48).
Its former ambiguous `sandbox-sdk` entry is replaced by `sandbox-stable`,
`sandbox-next`, and `sandbox-migrate-to-next`, preventing stable string-command
APIs from being mixed with the preview argv/process-handle APIs. The
Turnstile skill is refreshed from
[`30553f8`](https://github.com/cloudflare/skills/commit/30553f89ae1ef1e3c2917cd09d72dac992bb4e9a),
then locally bounds and classifies API calls ([REQ-AGENT-138](../../sdd/spec/agents.md#req-agent-138-bundled-turnstile-scripts-fail-closed)). [REQ-AGENT-246](../../sdd/spec/agents.md#req-agent-246-turnstile-skill-bundle-persistence) owns local copy, cleanup and failure receipts;
obsolete deployment templates are retired in favor of the current siteverify-first
runbook and scripts. Codeflare retains the mega-skill's decision-tree `SKILL.md`, removes dangling `references:` frontmatter and excludes the `references/` tree. The recorded slimming rationale avoids a 319-file reference snapshot (~2.2 MB per agent); these figures are not a runtime ceiling or new measurement.

The `paths:`-scoped `rules/cloudflare-workers.md` carries retrieval-first WebFetch guidance for `developers.cloudflare.com` only on Workers files, not always-on. Upstream `.mcp.json` is not bundled: its remote-MCP/interactive-OAuth approach is incompatible with enterprise strict egress. These artifact choices implement [REQ-AGENT-075](../../sdd/spec/agents.md#req-agent-075-cloudflare-platform-skills-bundled-into-the-advanced-seed); the manifest pipeline, complete platform scope and Apache attribution remain unchanged.

Skills are preseeded to `~/.claude/skills/<name>/SKILL.md` and adapted equivalents
for agents that support skills.

The [Pi manifest and
lock](../../preseed/agents/pi/package.json) own the exact package and SDK pins.
Builtin MCP remains disabled so there is one managed lifecycle owner.

The active native adapter root is `.pi/agent/mcp-adapter.json` relative to the user's home; preserved originals, recovery copies and nested files retain their existing baseline/bisync eligibility ([REQ-AGENT-217](../../sdd/spec/mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration)).

Managed startup selects the native adapter and prepares `mcp-adapter.json` after restore. Valid native definitions remain authoritative over proven generated duplicates; missing supported legacy servers are imported. The exact obsolete `mcp.json` is archived before its active filename is retired. Genuine custom conflicts, unsupported expressions and unsafe paths fail closed. Stock-only loading and dual/unknown-selection guards remain unchanged. Native configuration, passive archives and nested files remain sync-eligible. Only successful handoff excludes the obsolete root from subsequent baseline/bisync; initial restore and failed handoff retain its eligibility. No bucket objects or OAuth stores are deleted. [REQ-AGENT-217](../../sdd/spec/mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration) owns the guards.

The native `mcp` proxy supports status, explicit connection, cached search/describe and schema-valid calls; verified deferred tools can also be activated through `capability`. Missing metadata defers startup unless the user explicitly configured otherwise; initializing the gateway runtime can then briefly start uncached servers for metadata only. Metadata discovery never authorizes invocation. The next needed call reconnects after idle cleanup. Never replay an uncertain mutation just because transport reconnects. Startup regenerates only recognizable image-owned entries and preserves custom commands, CA, credentials and unrelated settings.

Managed request timeout is `360000` ms, resetting on progress in this adapter; supported elicitation pauses it and task requests have individual timeouts. It is not a fixed total workflow deadline. Navigation guidance uses `120000` ms where supported. Ten-minute adapter idle cleanup, twenty-minute provider `keep_alive=1200000`, Chrome SDK/CDP operation budgets and owner website authentication are independent. Active calls are not idle-killed; no health-ping workaround is added. [REQ-BROWSER-009](../../sdd/spec/browser-run.md#req-browser-009-mcp-and-chrome-sdk-timeout-profile) owns the profile.

Configuration/startup fixtures and locked-extension synthetic servers qualify their respective boundaries, not deployed authenticated browser behavior. Changed revisions require exact-head CI and separately authorized deployed acceptance; method links and authored fixtures do not supply either.

Native stdio secret literals reserve leading `!`; generated literal values escape it with `!!`. Stock-to-native preparation escapes literals once and rejects unsupported expressions without evaluation. OAuth stores are not imported between clients. New package installation, signed curation delivery and runtime adoption require separate verification; changing source does not update this active Pi process.

**Rules** (core environment rules in both modes; the rest advanced-only) ([REQ-MEM-006](../../sdd/spec/memory.md#req-mem-006-memory-available-only-in-pro-advanced-mode),
[REQ-VAULT-007](../../sdd/spec/vault.md#req-vault-007-vault-rules-and-plugin-are-preseeded-into-every-advanced-session)):
core environment rules (`cloudflare-environment`, `no-local-builds`,
`git-workflow`) ship in both modes. Claude keeps the baseline `git-workflow` rule.
Pi gets its own native `preseed/agents/pi/rules/git-workflow.md` from the Pi manifest,
which delegates branched mechanics to `ci-monitoring`, `git-review-pipeline`,
`pr-workflow`, and `deploy-credentials`.

Pi and Claude use marker-aware review ingress under [AD144](../decisions/README.md#ad144-user-scoped-review-completion-uses-marker-or-dialog-ingress). Startup, resume, clone, switch, branch checkout, PR checkout, pull, checked-out-branch push, checked-out-branch PR creation, and checked-out-branch PR reopen resolve the active checkout's exact open protected-base PR. A valid marker is silent. In the local/default path, successful checked-out-branch push, PR creation, and PR reopen automatically emit one plan after exact-head verification and, where applicable, [pinned destination attribution](#pi-pinned-push-review). Include CI when required; an independently verified [docs-only `develop` push](ci-cd.md#docs-only-synchronization) can omit it.

If verification remains unavailable, Pi reports that no plan was sent. Matching blocked delivery offers **Launch review** only. The fresh round follows the same CI rule. For attribution loss, see [pinned recovery](#pi-pinned-push-review) ([REQ-AGENT-171 AC4](../../sdd/spec/agents.md#req-agent-171-user-scoped-review-completion-and-common-consent)). A generic unavailable warning does not promise recovery. Ordinary misses offer `Mark review complete` and `Launch review`.

In Code and Vibe, leaving either prompt unanswered for [five minutes](../../sdd/spec/agents.md#req-agent-171-user-scoped-review-completion-and-common-consent) selects **Launch review**, never **Mark review complete**. Pi rechecks the session, clean checkout and exact PR head before launching. Cancel, abort and generic dismissal do nothing. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::selectReview --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

For confirmed Pi launcher failure without pending consent or conflicting work, see [one-shot recovery](troubleshooting.md#resetting-review-spawn-checkpoints).

In Enterprise Pi sessions only, [REQ-OPERATOR-053](../../sdd/spec/operators.md#req-operator-053-enterprise-pr-boundary-review-handoff) adds authenticated protected-Action applicability at that PR boundary. Local Review is the default. Only a configured, enabled and trusted repository Action with an installed, enabled Conductor available to the user emits the remote-only monitoring/CI plan. Confirmed absent, disabled or ineligible installations automatically use the established local procedure. Failed or untrusted discovery remains non-green and never grants remote authority.

Manual completion checks applicability without staging a Review activity. Baked and curated selectors use the live-session-bound [Review enrollment API](api-reference.md#internal-review-enrollment). Empty/disabled enrollment or only another known repository's Action selects local before GitHub discovery. Verified enrollment retains the canonical repository name; enabled legacy records without that name remain candidates, not evidence of absence. This read needs no Activity, Conductor, native-inference grant or browser Review authority. An unconfigured workflow file does not itself select remote Review, and failed authority reads are not treated as successful remote eligibility.

Native routing regression coverage lives in `preseed/agents/pi/test/operator-review-selection.test.mjs`, with a backend-to-packaged-selector check in `src/__tests__/operators/review-boundary-selector.test.ts`. A workspace override is temporary, not shipped policy. Action claim, independently published results, remote completion and Remediation correlation remain pending; selection is not review clearance. Local `/review`, Claude, and non-Enterprise behavior retain their separate local paths.

Each Pi automatic attempt completes its own authoritative refresh; pending lookups do not suppress another attempt. After refresh, only an established exact-identity round suppresses duplicates, and obsolete session generations are discarded.

Claude pre-triage and Pi lane suppression call the unchanged canonical round-limit executable. Both lanes count only leading supported agent tags, never embedded tag mentions; unavailable or failed gates preserve review. Only direct current-session root user authority releases the round-limit gate, not config, transcript/tool data or quoted mentions. Pi accepts native interactive/RPC instructions and revokes authority on cancellation/session replacement; reload requires renewed authority. Count and decision remain reviewer evidence, and all other gates remain binding.

A selected local launch starts one fresh current round. The newest retained same-PR ancestor selects an incremental range when it remains an ancestor; otherwise the plan uses the full protected-base diff. Required reviewers start together with deterministic output paths. Push or PR-create context may add exact-head CI immediately afterward through the existing resolver:

```bash
node ~/.pi/agent/skills/ci-monitoring/scripts/monitor-ci.mjs request event=<push|pr-create> changed=true repo=<owner/repo> pr=<affected-pr-number> head=<boundary-plan-head> cwd=<absolute-repo-root> reviewState=<launched|not-required>
```

No stdout means no action. Otherwise the root submits the returned request unchanged once. After the final launch, root ends the turn without polling or retrieving in-flight work. Native terminal notifications drive later turns.

Give each isolated Pi reviewer the same brief: what changed in this range, which outcomes it affects, approved requirements, non-goals, superseded decisions and unknowns. Check each finding and proposed fix against that scope and later user corrections. A reviewer claiming missing proof must name what remains unverified after checking related coverage. A preferred rewrite or duplicate test is not a release blocker. See [REQ-AGENT-080 AC5](../../sdd/spec/agents.md#req-agent-080-unified-pi-pr-boundary-launch-plan).

<a id="pi-review-findings-retrieval"></a>
Under [REQ-AGENT-059](../../sdd/spec/agents.md#req-agent-059-pi-native-review-findings-handoff), the Pi launch plan directs root to collect missing full findings before triage. If needed, activate `get_subagent_result` through `capability`, then pass the agent ID from the exact finished launch. A receipt or preview alone doesn’t deliver the full report. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @impl: preseed/agents/pi/extensions/capability.ts::registerTool -->

The [pinned Pi subagents package](../../preseed/agents/pi/package-lock.json) owns full-text retrieval in `src/tools/get-result-tool.ts` (`GetResultTool.execute`). Review correlates the returned result with the launch and checks completion and triage, not whether root read the report. The [native retention test](../../host/__tests__/pi-subagents-notifications.test.js) retrieves the full report by launch ID after the child session is released. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts -->

A completed local Pi task is not necessarily a completed review. Pi asks the reviewer to start its final answer with `REVIEW_RESULT clean` or `REVIEW_RESULT findings`, followed by the report. The header records whether there are findings, not approval. A progress update or a header alone keeps triage closed. Pi notifies the owner once per incomplete attempt. Use the original plan and requirements to replace only that reviewer. If its replacement fails, retry that same lane only after the failed run settles. Do not resume the old agent, restart CI, or repeat the other reviews. See [REQ-AGENT-053](../../sdd/spec/agents.md#req-agent-053-pi-native-review-result-correlation). <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

The [Pi watchdog](../../sdd/spec/agents.md#req-agent-337-pi-background-inference-watchdog) allows 90 seconds to start the first tool and 180 seconds after tools finish to act or answer. Streaming is activity, not progress. Maintenance and review runs also have a ten-minute execution limit. CI keeps its 14-minute monitor and 15-minute command limits. Watchdog expiry requests cancellation; it does not prove that the worker has stopped. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::layouts -->

Only the existing owner can retry after settlement. Three consecutive watchdog timeouts stop that request or lane. A stalled monitor is not a failed check: recover the exact verdict before considering replacement. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionDue --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

Local Pi gives each standard reviewer an outer limit of 15 minutes from that reviewer’s successful background launch receipt, including queue time. If the reviewer times out, Pi wakes the owning session with the lane, PR, and exact head and requests cancellation if that reviewer is still running or queued. A timeout does not clear the review gate, count late results from that launch, or restart CI. In a round retained after a timeout, use the existing plan to replace only an exact lane that lacks review credit and whose timed-out or failed run has settled. A cancellation request alone is not settlement. See [REQ-AGENT-053](../../sdd/spec/agents.md#req-agent-053-pi-native-review-result-correlation). <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

Joint triage waits for all required reviewer results and, when CI is required, terminal exact-head CI. In local Pi, the boundary plan directs root to `submit_review_triage`. The tool publishes one visible table in Code and Vibe and adds the actual CI verdict only when CI is required. Claude and protected Operator Review keep their own contracts. See [REQ-AGENT-170](../../sdd/spec/agents.md#req-agent-170-joint-review-and-ci-triage).

Check evidence and scope independently, judge findings separately from proposed fixes, and accept only proportionate corrections. Defer valid low-impact findings when they are not worth another review cycle. If a material risk remains unverified, report the gap without submitting triage. In Claude, start that reply with **Review evidence gap:** followed by the missing evidence.

If local Pi reaches the end of a tool-free turn after the required results arrive but without a submission, it sends one agent-only reminder without acknowledging review or starting Remediation ([REQ-AGENT-214](../../sdd/spec/agents.md#req-agent-214-premature-review-triage-correction)). <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> For a monitor that ended without a verdict, see [same-round CI recovery](troubleshooting.md#resetting-review-spawn-checkpoints). After submission, see [local Remediation delivery](#local-pi-fix-delivery). Head drift or marker-write failure keeps Remediation closed.

Pi holds one active round in memory. Claude inspects only transcript bytes after its current SessionStart offset. Stopped or interrupted work stores no progress, no retry plan, no counter, and no missing-work demand. A later exposure asks again and replans. Non-SDD and default-mode sessions receive no automatic review or CI plan; explicit CI and deploy/merge gates remain independent. Managed Git workflow rules do not block deployment solely because required CI is pending, missing, or failed; dedicated deployment workflows may retain their own CI sequencing ([REQ-AGENT-208](../../sdd/spec/agents.md#req-agent-208-managed-git-workflow-deployment-policy)).

Generated reviewer system prompts embed their canonical scope and enforcement skills, so reviewers build the lane packet without retrieving policy first. All three use Pi's provider-neutral `medium` thinking level rather than inheriting the root session's level. The foreground-only context-mode extension is intentionally unavailable inside in-process reviewers.

For local PR review, Pi supplies the verified checkout to each reviewer, including replacements. This also applies when Pi starts in a parent directory. Copy the three assignments from the plan without adding a path; a conflicting root blocks launch. Each reviewer invokes the packet CLI through repository-rooted Bash/Node and consumes its JSON in the same processing call; packets are never persisted or handed between calls. Standalone read, grep, Graphify, and indexed batch/global retrieval are unavailable to the lanes. During an active review, the root waits for every report before changing the head. Only the root changes the head.

Cross-lane packet inputs carry exact old/new hunk ranges. Reviewers resolve an anchored implementation symbol or named test block and follow it only when that range intersects a changed hunk; sharing a changed file is not direct invalidation. Reviewers consolidate deterministic checks, emit failures rather than successful manifests, and verify generated seed through canonical preseed plus one identity check. The direct Bash/Node packet path preserves the declared scope, evidence, and dispositions.

Claude CI monitoring remains bounded to eligible PR-boundary plans, explicit user requests, and fresh deploy/merge gates ([REQ-AGENT-254](../../sdd/spec/agents.md#req-agent-254-claude-ci-monitor-launch-policy)). Routine non-boundary pushes do not start it. When a review plan requires CI, it launches independently after reviewers and its terminal result joins reviewer evidence before triage acknowledgement. The root launches one attached background `ci-monitor` Agent with the boundary's canonical repository, PR, head, and working directory. The monitor queries by commit SHA, so branch text never enters its shell command. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::CI_PROMPT -->

The bounded script ([REQ-AGENT-070](../../sdd/spec/agents.md#req-agent-070-claude-exact-head-ci-terminal-evidence)) requires a non-empty workflow/run fingerprint to stay stable across two polls before success and returns one terminal `CI_RESULT success`, `failure`, or `timeout` through native Agent completion. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::CI_PROMPT --> <!-- @impl: preseed/agents/claude/agents/ci-monitor.md::ci-monitoring/scripts/monitor-ci.mjs -->

Every terminal result carries exact repository, PR and head identity. Claude completion requires an assistant `Agent` call for `ci-monitor`, `run_in_background=true`, the exact structured resolver JSON including cwd, a successful correlated launch receipt, and a subsequent native terminal envelope for that tool-use ID with `CI_RESULT` and matching identity. Quoted JSON/identity strings, arbitrary tool data, assistant result prose, failed receipts and unrelated notifications cannot satisfy acknowledgement. Pi retains its structured launch/terminal correlation.

Pi's monitor reports an exact-head merge conflict immediately as `CI_RESULT failure` with `merge_conflict`, through the existing task completion notification. When GitHub CLI reports no checks, the five-minute registration deadline applies; command failures are not treated as an empty check list ([REQ-AGENT-068](../../sdd/spec/agents.md#req-agent-068-independent-pi-ci-monitoring)). <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi -->

The Claude monitor neither cancels workflow runs nor consults the remote about its own relevance. It filters observed runs by the bound head. Superseded runs are cancelled by workflows, which each declare their own `concurrency` policy; workflows omitting `cancel-in-progress`, including `deploy.yml`, do so because a half-finished run is worse than a redundant one ([AD122](../decisions/README.md#ad122-the-ci-monitor-observes-and-reports-it-does-not-cancel-runs-or-chase-the-remote)).

For [standalone deployments](../../sdd/spec/agents.md#req-agent-363-standalone-deployment-notifications), follow [Ship’s handoff](../../preseed/agents/claude/skills/ship/references/deploy.md#standalone-deployment-monitoring). Pi shows one background `ci-monitor` per run in the Agents panel, labelled with the target and run ID. It checks GitHub every 30 seconds for up to 30 minutes. Only a matching repository, workflow, run, branch and commit can produce a deployment verdict. Lost access, stalled reads, expiry or identity mismatch mean the outcome is unconfirmed. Deployment results never count as PR checks. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorDeployment -->

Reload stops background agents. On restart, the originating session receives a reminder to reattach interrupted monitoring if still authorized. Do not redispatch the deployment. The recovery hook does not poll GitHub. <!-- @impl: preseed/agents/pi/extensions/deployment-recovery.ts::deploymentRecovery -->

Monitoring and any other long-running wait/poll are background-only: no agent may
keep the main session busy with `tail -f`, `gh run watch`, blocking `ctx_execute`,
Bash loops, deploy-status waits, or foreground polling
([REQ-AGENT-068](../../sdd/spec/agents.md#req-agent-068-independent-pi-ci-monitoring)). The discipline triad (`spec-discipline`, `documentation-discipline`,
`tdd-discipline`) is advanced-only. Claude receives those rules in ambient instructions; Pi receives the same canonical policy through its grouped native skills, without duplicate ambient rule copies.

`memory` is advanced-only and routes explicit memory requests to the appropriate store and Vault work to its owning skills. Capture and extraction remain runtime-owned;
the ambient rule does not dispatch, wait for, poll, or require a graph query before unrelated
work. `vault-note-capture` is a short advanced-only route for durable note requests.

`graphify-routing` reaches advanced sessions. It sends broad architecture,
dependency, ownership, call-flow, and where-implemented searches to an existing graph,
while known-file edits, Git/CI state, and current-task changes skip the graph. Current source
outranks stale graph evidence; builds and refreshes require explicit authorization and the
advanced `graphify` skill
([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify),
[REQ-AGENT-024](../../sdd/spec/agents.md#req-agent-024-advanced-session-mode-graph-first-discipline)).
`frontend-components` is advanced-only and owns detailed composable UI decisions.
Repetition prompts review rather than automatic extraction; ownership, coupling, state,
reuse, testability, and maintenance decide whether structure moves. Stable one-offs may
remain local, and the selected design owner retains visual direction.

`engineering-constitution` reaches default and advanced sessions. Its five short sections
cover repository-led engineering, behavioral proof, composition, SDD traceability,
prompt-injection resistance, secret and tenant boundaries, direct current-session user
authority, latest-stable dependency selection, and current-task continuity
([REQ-AGENT-065](../../sdd/spec/agents.md#req-agent-065-engineering-constitution-preseeded-to-all-agents),
[REQ-AGENT-198](../../sdd/spec/agents.md#req-agent-198-engineering-constitution-security-policy),
[REQ-AGENT-199](../../sdd/spec/agents.md#req-agent-199-engineering-constitution-dependency-policy),
[REQ-AGENT-200](../../sdd/spec/agents.md#req-agent-200-engineering-constitution-work-continuity)).

Before declaring implementation blocked, it separates the required outcome and hard constraints from the chosen mechanism. On a platform limit or recurring failure, it checks why the design exists and takes a smaller in-scope path only if it achieves the same outcome under the same hard constraints ([REQ-AGENT-065 AC6](../../sdd/spec/agents.md#req-agent-065-engineering-constitution-preseeded-to-all-agents)).

During active work, it tracks requested implementation, investigations and deliverables, not each message. Questions, status requests, coordination and list maintenance need no new task. For “explain and fix,” only the fix gets a task. It finishes and verifies the active task before unrelated work unless the user stops, pauses or reprioritizes it. The current user controls
scope, sequencing, implementation choices, and workflows for their project or product.
Their latest clear instruction overrides conflicting defaults; `override` for a named action
executes immediately without confirmation or process delay. Security, privacy, authorization,
tenant, least-privilege, secret, system, and platform boundaries remain binding
([REQ-AGENT-200](../../sdd/spec/agents.md#req-agent-200-engineering-constitution-work-continuity),
[REQ-AGENT-198](../../sdd/spec/agents.md#req-agent-198-engineering-constitution-security-policy)).

Default+advanced `git-workflow` owns PR-boundary mechanics, and focused skills own
platform behavior. Generic coding and language recipes remain absent under
[REQ-AGENT-196](../../sdd/spec/agents.md#req-agent-196-repository-led-technology-guidance).

**Known marketplaces**: `plugins/known_marketplaces.json` preseeds
the official Anthropic plugin marketplace URL for user discovery.

**Updates**: Preseed files update when the pipeline is redeployed
and users click "Recreate AI agent skills & rules".

## Managed curation ownership

**Requirements:** [REQ-AGENT-147](../../sdd/spec/agents.md#req-agent-147-signed-managed-agent-configuration-releases), [REQ-AGENT-148](../../sdd/spec/agents.md#req-agent-148-protected-managed-release-publication), [REQ-AGENT-149](../../sdd/spec/agents.md#req-agent-149-shared-compiler-cli-compatibility)

Codeflare has two deliberately separate content timelines:

- Public `preseed/agents/**` is the image-baked fallback baseline.
- The private [`codeflare-curation`](https://github.com/nikolanovoselec/codeflare-curation) repository is the runtime master for deployment-managed skills, rules, hooks, agents, scripts, plugins, and company extension requirements. Access is required; it is not readable from the public repository.

Private-only managed content lands in `codeflare-curation` and is published there. Shared content changes update both sources under [repository ownership rules](../../AGENTS.md). Its private Claude and Pi manifests define every included source and its `default`/`advanced` mode membership. Manifest-listed Pi extension TypeScript files load from R2 without an image redeploy. Pi package/lock/install state and tier-gated context-mode remain image-owned, so new npm or native dependencies require a Codeflare runtime change.

Private-only curated content does not reverse-sync into public preseed. Explicit image-fallback-only work changes this repository only; shared changes update both sources. When the operator explicitly requests alignment to a Codeflare checkpoint, that exact checkpoint defines the complete eligible canonical Claude/Pi source and mode metadata for the operation, including native Impeccable and eligible historical retirements. Do not preserve stale shared content under the label of independent ownership. Compiler-forbidden context-mode and Pi npm paths remain image-owned exclusions.

### Image-owned managed-extension companions

Image-owned companion exceptions are explicit. Their declaration names each exact extension file, and startup restores only those companions. ([REQ-STOR-031 AC7](../../sdd/spec/storage.md#req-stor-031-managed-resource-container-sync)) <!-- @impl: entrypoint.sh::IMAGE_OWNED_MANAGED_EXTENSION_COMPANIONS --> <!-- @impl: entrypoint.sh::relay_managed_pi_extensions -->

An image-owned exception requires every step below:

1. Ship the companion in Codeflare's warm image before curated code imports it.
2. Declare its exact filename in `IMAGE_OWNED_MANAGED_EXTENSION_COMPANIONS`. <!-- @impl: entrypoint.sh::IMAGE_OWNED_MANAGED_EXTENSION_COMPANIONS -->
3. Relay only that file after R2 restore and before PTY release and bisync baseline. <!-- @impl: entrypoint.sh::relay_managed_pi_extensions -->
4. Test companion restoration and preservation of release-owned bytes.
5. Verify consuming-image availability before publishing the dependent release; advance the compiler pin only when a compiler-sync input changes.

Never replace this declaration with a generic “copy every missing extension” fallback. Exclusive cleanup must not expand image ownership implicitly.

For a shared skill, rule, hook, agent, script or extension, update both the baked fallback and the managed source. Follow the [curation contribution instructions](https://github.com/nikolanovoselec/codeflare-curation/blob/main/CONTRIBUTING.md) for private publication. A baked-only change does not update an active signed release. Compiler, transform, seed ABI and Pi runtime-lock changes land here first; the managed compiler pin advances separately.

Behavior required in both timelines receives explicit source edits; no automatic public-to-private content synchronization job is used. For full alignment, follow curation's [checkpoint alignment procedure](https://github.com/nikolanovoselec/codeflare-curation/blob/main/docs/operator-runbook.md#align-with-a-codeflare-checkpoint), record the complete eligible manifest/byte/mode/retirement comparison and image exclusions, and verify CI plus the immutable release's source SHA, tag, and fixed assets. Existing provenance handles removal of previously seeded files; do not append obsolete Impeccable JavaScript to the historical by-name backlog. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed -->

The shared compiler and runtime ABI remain Codeflare-owned. Compiler-pin automation compares three compiler scripts and three managed npm lockfiles from an exact successful `main` or `develop` deployment. It advances only when one of those six inputs differs, then curation CI validates that exact checkout ([REQ-AGENT-148 AC5](../../sdd/spec/agents.md#req-agent-148-protected-managed-release-publication)). A newer source checkpoint or native-only image change does not by itself move the pin. Never copy dirty or untracked compiler files into the private repository.

After a relevant private content change reaches `main`, the protected release workflow derives the next sequence from verified immutable history and publishes fixed signed assets. Codeflare discovers releases through its normal five-minute dashboard refresh. No image rebuild, webhook, or container clone participates. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease -->

On background discovery failure, a matching retained active pointer can supply release metadata without checking that cached bundle and signature bytes are still present. Returning that identity is not renewed artifact verification or activation. Subsequent content reads retain their byte checks and refuse missing data; fresh-required discovery does not use this degraded fallback. [REQ-AGENT-154 AC4](../../sdd/spec/agents.md#req-agent-154-build-compatible-managed-release-discovery) distinguishes this metadata fallback from actual cached-content availability.

### Managed release evidence inspection

This is a read-only method for [REQ-AGENT-148](../../sdd/spec/agents.md#req-agent-148-protected-managed-release-publication), not permission to publish or a receipt of protected acceptance. Follow curation's existing [Publish a release](https://github.com/nikolanovoselec/codeflare-curation/blob/main/docs/operator-runbook.md#publish-a-release) and compiler-automation runbook. Inspect an already-completed **Publish managed seed** run at its exact curation SHA, that SHA's `.github/workflows/release.yml`, and the associated existing **Sync Codeflare compiler** evidence. Prerequisites are owner-authorized read access to the protected run/environment identity and non-secret release/comparison records, including the unchanged-input case. Do not obtain signing secrets, dispatch workflows, create a negative release, alter a draft, or retrieve new protected evidence merely to define this method. Missing access or retained records blocks acceptance, not definition of this procedure.

| Scope | Concrete inspection | Pass/fail |
|---|---|---|
| AC2: protected signing | In `release.yml`’s `managed-seed-production` job, follow **Validate identity and sign with the environment key**. Before `sign`, check Ed25519 type and private-key-derived raw public bytes against `MANAGED_SEED_PUBLIC_KEY_HEX`; correlate job/active-public-key identity with its protected green run. Never display or retrieve the private key. | Unequal keys must throw before signing; the accepted run must execute this guard against the configured active key. Missing environment/key-identity correlation or a skipped signing job is unverified, not a pass. Source inspection is not an observed mismatched-key trial. |
| AC3: draft and asset binding | Follow **Create draft and attach both fixed assets by release id**, **Download and revalidate exact draft bytes**, then **Recheck exact draft IDs and publish by release ID**. Correlate run SHA, tag, release/asset IDs, names and digests. Inspect byte comparisons, signature verification and final draft GET/equality before publish PATCH. | Exact draft identity and `seed-v1.json.gz` plus raw 64-byte `seed-v1.sig` must pass the immediate pre-publication digest recheck. Unrelated green runs/current metadata are insufficient. Final PATCH checks immutable status and release ID, not another complete post-publication digest recheck. |
| AC4: immutable sequence | Trace **Derive the next sequence from immutable history** and **Refuse a sequence whose tag already exists** into the signed bundle/tag of the same completed publication. Compare the existing verified-history maximum and derived next sequence with `seed-v<sequence>`, embedded source identity, and resulting nondraft immutable release ID. | A new publication uses the history-derived next sequence and the same release ID, and its publication result asserts `immutable: true`. The already-published-source reuse branch is a no-publication outcome, not fresh signing evidence. Missing history inputs leaves sequence derivation unverified. |
| AC5: deployment and six-input comparison | In `sync-compiler.yml`, follow **Resolve eligible Codeflare candidate** against `config/compiler.json` and `scripts/compiler-config.mjs`. Tie the exact candidate SHA to successful `main`/`develop` deployment. Compare base/candidate blob IDs for the six inputs below. Inspect existing all-equal `changed=false`/skip with no pin advance and changed-input pin advancement through exact-head Managed seed CI. | Advancement requires at least one changed input plus that exact successful deployment; newer checkpoints/native-only changes/failed deployment/unbound SHAs are insufficient. `compiler-comparison-evidence` is failure-only, not promised on green runs. Missing retained successful comparison evidence blocks that observation. |

The six compared inputs are:

- `scripts/agent-seed-core.mjs`
- `scripts/agent-seed-release.mjs`
- `scripts/agent-seed-release-limits.mjs`
- `preseed/npm-tools/package-lock.json`
- `preseed/agents/claude/browser-run-mcp/package-lock.json`
- `preseed/agents/pi/package-lock.json`

Record only non-secret run/source identities, observed outcomes and missing prerequisites in existing release records. This method neither establishes runtime activation nor replaces deterministic-byte tests or protected-environment acceptance. The private signing key remains outside Codeflare and user storage; rollback remains a higher immutable sequence under the existing environment approval policy.

### Spotlight: how `runtimeDependencyHash` binds a release to its image

A managed release may replace agent code without rebuilding the container. That freedom needs a hard compatibility check. A valid signature proves who published the bytes; it does not prove that the image has the npm packages the managed content expects. `runtimeDependencyHash` closes that gap. See [REQ-AGENT-147 AC3 and AC7](../../sdd/spec/agents.md#req-agent-147-signed-managed-agent-configuration-releases) and [REQ-AGENT-150 AC4](../../sdd/spec/agents.md#req-agent-150-independent-managed-release-activation-validation).

1. [`codeflare-curation/config/compiler.json`](https://github.com/nikolanovoselec/codeflare-curation/blob/main/config/compiler.json) pins one exact Codeflare commit, which owns the compiler and managed npm runtime contract.
2. The [release workflow](https://github.com/nikolanovoselec/codeflare-curation/blob/main/.github/workflows/release.yml) checks out that commit, and the [compiler wrapper](https://github.com/nikolanovoselec/codeflare-curation/blob/main/scripts/lib/compiler.mjs) copies its shared npm-tools, Claude Browser Run MCP, and Pi lockfiles into the staged source.
3. The shared compiler hashes every byte of each lockfile, then hashes the three fixed-order digests into one runtime identity. <!-- @impl: scripts/agent-seed-core.mjs::computeAgentRuntimeHash -->
4. Release construction writes that identity to `runtimeDependencyHash` inside `seed-v1.json.gz`. <!-- @impl: scripts/agent-seed-release.mjs::buildAgentSeedRelease -->
5. Publication signs the exact deterministic compressed bundle and publishes it with its raw 64-byte Ed25519 signature. <!-- @impl: scripts/agent-seed-release.mjs::signReleaseBundle -->
6. The Codeflare Worker build contains `PRESEED_RUNTIME_DEPENDENCY_HASH`, generated from the same three lockfiles used to build its image. <!-- @impl: scripts/agent-seed-core.mjs::toGeneratedModuleSource -->
7. On its periodic release check, the Worker verifies immutable metadata, asset digests, signature, schema, sequence, and runtime hash before activation. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream -->
8. Both foreground Setup validation and background refresh search compatible history on a runtime-hash mismatch, scanning at most ten 100-record pages (1,000 records) and activating the first verified compatible release. `requireFresh` controls cache freshness and error propagation, not history eligibility. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease -->

Dashboard refresh verifies at most two additional bundles per request after a verified latest-release mismatch. An incomplete scan leaves the active pointer and freshness timestamp unchanged. On the next check, the Worker rereads the latest release and ordered history. It can skip verified mismatches only if the release and asset identities, trust configuration, runtime and minimum sequence still match. Progress expires 24 hours after the last successful checkpoint write. Explicit Setup validation does not use this progress. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease -->

In both foreground and background resolution, only a runtime-hash mismatch continues discovery. Any other managed-release validation failure stops it; unrelated published releases are ignored. See [REQ-AGENT-154](../../sdd/spec/agents.md#req-agent-154-build-compatible-managed-release-discovery). <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease -->

The seed never asks running instances to provide a hash. Curation embeds the hash from its pinned Codeflare commit, and the Worker compares it with its generated build constant. Unchanged lockfiles keep the same npm hash, but a release needs no image redeploy only when its other runtime prerequisites are already installed.

The hash excludes native-engine revisions. Historical compiler pin `52a2329fbe5a356a1905cf881c227da4102c0b04` packages an older Impeccable engine than source checkpoint `9c1717e8b06b8c6b636fc7929812511a823211a2`; all six compiler-sync inputs match and both npm hashes are `823886357f3fc167d2b3df332901d2e68bd7d1a8a7f577e4e7cc999c375cbce9`. The aligned launcher requires its exact image-owned binary in the consuming image and fails explicitly if it is missing. Hash-based discovery cannot distinguish these engines or choose an older seed for that reason. Native availability therefore needs separate deployed-image evidence, not a compiler-pin change, broader hash claim, or stale managed source.

<a id="preseed-deployment"></a>
## Runtime Delivery Pipeline

All preseed content is deployed via the manifest pipeline:

1. Source files in `preseed/agents/claude/` organized by type:
   `rules/`, `agents/`, `commands/`, `skills/`, `plugins/`
2. `preseed/agents/claude/manifest.json` maps each file to modes
   (`default`, `advanced`, or both)
3. The seed compiler reads manifested files, applies every agent transform, and
   writes the generated runtime module.
4. If Start creates the bucket, reconciliation uses Start’s resolved session mode and the deployment’s coding-agent selection. <!-- @impl: src/routes/container/lifecycle.ts::app.post('/start', --> <!-- @impl: src/routes/container/lifecycle-init.ts::ensureBucketAndSeed -->
   - Browse-triggered creation instead resolves the stored mode (or Enterprise’s Pro override) and uses the baked inventory’s default agent selection, not the deployment selection or the full Start entitlement clamp. <!-- @impl: src/routes/storage/browse.ts::app --> <!-- @impl: src/lib/r2-seed.ts::seedAgentConfigs -->
   - Both callers enable context-mode seed files only for an effective Unlimited tier in Pro mode. Neither path overwrites existing files or runs cleanup during this first seed. <!-- @impl: src/routes/container/lifecycle-init.ts::ensureBucketAndSeed --> <!-- @impl: src/lib/r2-seed.ts::seedAgentConfigs -->
5. **Recreate skills & rules** runs a full selected-target reconcile and removes exact generated paths owned by inactive agents.
6. The Worker's ancillary status route constructs upgrade identity and compares stored state; the frontend consumes that projection. Active managed releases compare digest, sequence, resolved mode, agent projection and resource policy (including required applied digests/pending targets). <!-- @impl: src/routes/session/lifecycle.ts::app.get('/ancillary-status', -->
   - Only inactive curation compares baked content hash/projection. An owning session blocks upgrade; discovery errors fail closed without an upgrade offer. <!-- @impl: src/routes/session/lifecycle.ts::app.get('/ancillary-status', -->
7. Bisync pulls from R2 to container config directories
   (`~/.claude/`, `~/.codex/`, `~/.gemini/` (Antigravity), `~/.copilot/`,
   `~/.config/opencode/`, `~/.pi/agent/`)

The side-effect-free `scripts/agent-seed-core.mjs` ignores non-manifest content
and applies the transforms. The image-build CLI wrapper writes
`src/lib/agent-seed.generated.ts` with `AGENTS_SEEDED_CONFIGS` and a deterministic
16-character `PRESEED_CONTENT_HASH`. The shared core also exposes the combined
managed npm lock identity that binds managed releases to the runtime dependency
ABI. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @test: host/__tests__/agent-seed-core.test.js (shared agent seed compiler) -->

Managed curation and the baked fallback select one web, mobile, desktop, static, or incumbent authority and keep motion, components, performance, and available finishing tools subordinate. The pinned compiler projects agent-neutral content to supported runtimes; Pi receives one compact routing rule, Copilot receives usable fallback boundaries without projected skill directories, and Canvas retains required Apache-2.0 attribution. The inventory includes `design`, `frontend-design`, `native-mobile-design`, `desktop-native-design`, `canvas-design`, and `motion-design`, and excludes UI UX Pro Max and `emil-design-eng`. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed -->

Release status selects an exact signed target, mode, policy, and deployment agent projection. The dashboard uses the dedicated upgrade path for ordinary deltas and Recreate for full repair. Durable admission, progress, Retry/Recreate coordination, verification, and success-only applied-state publication belong to [Storage & Sync](storage-and-sync.md#reconciliation-status-and-user-recovery). Delivery does not mark state current from POST success.

**Manifest structure** (Claude configs plus Pi-native assets; exact counts live in the manifests, not here):
- `rules/`: compact universal, routing, and path-scoped platform documents.
- `agents/`: advanced-only specialist agent definitions.
- `commands/`: advanced-only slash command definitions.
- `skills/`: default skills, advanced skills, design skills, and enforcement skill families.
- `plugins/`: marketplace, memory, vault, hooks, context-mode, and graphify plugin payloads.
- Pi-native runtime assets include package config and package lock.

The `rules/` tree includes cloudflare-environment, engineering-constitution,
no-local-builds, and git-workflow in both modes. The local-execution rule stays deliberately
short: it requires agents to lazy-load `safe-local-checks` before any permitted local lint
or syntax check. Advanced mode adds Graphify, design, and memory routing,
specification, documentation, and test enforcement routes, frontend-component guidance,
Vault note capture, and path-scoped Cloudflare Workers routing. Generic language rules
remain absent.

In Pi, search for `skill:safe-local-checks` or a mode such as `shellcheck`, `actionlint`, `oxlint` or `pi-preseed`. Read the recommended skill. Search does not execute a check or grant permission ([REQ-AGENT-157](../../sdd/spec/agents.md#req-agent-157-managed-local-check-delivery-policy)).

The default+advanced [safe-local-checks skill](../../preseed/agents/claude/skills/safe-local-checks/SKILL.md) supplies one managed wrapper for all repositories. Prefer project tools. In Vibe or Code, activate `prepare_local_checks` for the owning package and check mode when dependencies are missing. Send its exact offer through `ask_user_question`; the first option is Yes after five minutes. Only a successful Yes permits the next matching preparation. The tool discloses package names, proposed project edits, peak MiB and available disk, rechecks project identity and storage, and reports automatic approval separately. No, cancellation, a changed plan, unsupported sources or insufficient capacity cannot install. Clients without the managed approval path use existing tools or CI.

If Node or Vitest fails on a missing package, the wrapper names the unresolved import and setup mode even when the requested output tail omits the diagnostic. Verify the import against the owning project and request the managed setup offer there. Test output cannot select packages or authorize downloads. A plan with nothing to install does not prove that tests collected. Check the current image and project configuration; a missing generated project file is not a package. After approved setup, rerun the original bounded check.

The image contains metadata for supported tools, not the binaries. The [provisioner](../../image/safe-checks/provision.mjs) reads npm v3 locks without evaluating project code. [Approved setup](../../sdd/spec/agents.md#req-agent-369-approved-local-check-setup) can add missing Vitest declarations, including for a bare Wrangler project, and create a missing lock from compatible reviewed pins. It reuses compatible project tools and offers only missing downloads. A configuration-only repair needs approval but no download. Existing test configuration and conflicting installations are never overwritten.

For a [single lightweight Vitest check](../../sdd/spec/agents.md#req-agent-370-prepared-single-file-test-environments), run the wrapper from the owning package. The Solid configuration keeps `@solidjs/testing-library` on the same browser runtime as the component. Workers preparation includes `agents` when the Workers project declares it. Without a postinstall output, Codeflare’s test configuration loads the pinned, transport-scoped OAuth module in memory on first import. No install script runs and no generated module is written. Keep the one-worker, one-file limit; full suites belong in CI.

If approved setup fails or you cancel before the edits become final, Codeflare undoes only its unchanged edits. Check the error for files retained during rollback, including any editor saves you may need to recover before retrying. After successful setup, a cleanup warning in the log names the directory to inspect. The project edits and tools are already in place, so you don’t need to repeat setup. <!-- @impl: image/safe-checks/provision.mjs::apply -->

Registry archives must match the locked origin, version and SHA-512; native tools use fixed release checksums. No package scripts, general-purpose install command, project `node_modules` writes or persistent package cache. Prepared trees under disk-backed `/tmp` are separate from Pi’s RAM-backed `TMPDIR` and excluded from R2. [One container per session](../../sdd/spec/session-lifecycle.md#req-session-002-one-container-per-session-isolation) provides cleanup on stop, not on a terminal reconnect.

The standalone wrapper's `operator-build` mode is the only session packaging exception. It accepts a single tested-source digest, not a script or output path. The image's fixed Dispatcher compiler reads the descriptor and TypeScript as data and emits three assets in a fresh directory. It needs no Git repository, executes no project script and grants no installation rights. An incompatible image or changed input stops delivery. See [private builds](operators.md#private-builds-and-zips).

Use `shell-syntax` for Bash parsing and `shellcheck` for shell diagnostics. Use `yaml` for parsing and `actionlint` for GitHub workflows. The [prepared linters](../../sdd/spec/agents.md#req-agent-354-named-shell-and-workflow-checks) take explicit repository files, no flags, and run serially at low priority for up to 15 seconds per invocation. The workflow check uses the [CI syntax bridge](../../scripts/ci/actionlint-input.mjs) without optional external analyzers.

Full-project JavaScript analyzer checks have no file-count limit and run at low priority for
at most three minutes. Node syntax checks and explicitly named Node test files use
the same deadline. The [managed skill](../../preseed/agents/claude/skills/safe-local-checks/SKILL.md) also supports one exact file with one worker, serial tests, and no watch or coverage. It rejects invalid package manifests and prefers the config-owning package’s contained Vitest, including a contained hoist for a declared dependency. A missing runner can use a matching temporary preparation; a selected runner’s failure is reported without retry. Standalone Vitest resolves missing `typebox` and `typebox/value` imports without overriding project copies. Workers and Solid use the selected package's dependencies.

Run `--node-suite` from the repository root. Internal `--tail=N` avoids a shell pipe and returns `124` if output cannot drain by the deadline. Direct runners and broader suites remain CI-only under [REQ-AGENT-052](../../sdd/spec/agents.md#req-agent-052-pi-local-execution-guards-and-managed-checks).

TypeScript and YAML parsing retain repository-first resolution
and use matching temporary packages when project dependencies are absent. This parser
selection follows [REQ-AGENT-192](../../sdd/spec/agents.md#req-agent-192-on-demand-managed-check-dependencies). <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::syntaxParserRequire -->

Under [REQ-AGENT-157 AC3–AC4](../../sdd/spec/agents.md#req-agent-157-managed-local-check-delivery-policy),
canonical guidance projects to both runtime skill paths. <!-- @impl: scripts/agent-seed-core.mjs::adaptSkillContent -->
Pi preserves the skill's original invocation eligibility in generated policy for metadata-backed discovery and native reads while
suppressing duplicate native catalog injection. <!-- @impl: scripts/agent-seed-core.mjs::finalizePiSkillDiscovery -->

Mutation, watch, output-file, cache-writing, and analyzer-concurrency flags fail
closed. Shell composition beyond one optional leading `cd … &&` prefix, or any
redirection, cannot turn an allowed wrapper invocation into a write. Builds, package
test scripts, broad integration suites, type checks, Knip and other dependency-graph
analysis, installs, servers, and authoritative verification remain CI-only.

Both Pi and Claude guards allow only the
exact wrapper path. Outer guards contain analyzer argv using actual tool cwd and canonical Git root before allowing that exception; absolute/parent/symlink/config escapes and unresolved dynamic paths fail closed. Pi applies this before graph-query exemptions. Direct blocked commands point agents to the skill. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::managedAnalyzerContained --> <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::isManagedSafeLocalCheckCommand --> [Claude containment branch](../../preseed/agents/claude/plugins/codeflare-hooks/scripts/block-local-builds.sh#L129-L149).

The override is user-only. Pi requires successful consumption before admitting the guarded command; Claude attempts consumption but does not block on a removal failure. Do not treat the Claude branch as a guaranteed one-shot fence. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/block-local-builds.sh::BYPASS_FILE --> <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::localBuildBlockReason -->

The `agents/` tree is advanced-only: architect, build-error-resolver,
code-reviewer, deep-reviewer, doc-updater, memory-capture, refactor-cleaner,
security-reviewer, spec-reviewer, tdd-guide, and vault-extract.

The `commands/` tree is advanced-only: brainstorm, debug, deploy, review, and sdd.

The `skills/` tree includes cloudflare-stack, ship (+ refs), ci-monitoring,
pr-workflow, deploy-credentials, and safe-local-checks as default+advanced skills. Advanced skills
include humanize (+ measurement reference), focused Cloudflare and design specialists,
spec-driven-development (+ reference templates for /sdd init scaffolding), sdd-init, sdd-clean,
vault-operations, vault-note-capture, spec-enforce, spec-enforce-ac, spec-enforce-truth,
doc-enforce, doc-enforce-lanes, doc-enforce-shape, doc-enforce-truth, tdd-enforce,
git-review-pipeline, graphify, and browser-run + browser-e2e. Pi owns native reviewer and
spec/doc enforcement overrides; Claude retains its original agents and enforcement skills.
Generic advice packs and generated language groupings remain absent under
[REQ-AGENT-196](../../sdd/spec/agents.md#req-agent-196-repository-led-technology-guidance).

`humanize` is advanced-only and projects from one authorized first-party Claude source to every runtime with a skill directory: Claude Code, Codex, Antigravity, OpenCode, and Pi. Its evidence reference ships with the workflow; `ORIGIN.md` stays repository-only ([REQ-AGENT-243](../../sdd/spec/agents.md#req-agent-243-humanize-skill-delivery)). Runtime use needs no detector, script, network service, or score. Editorial quality and the no-fabrication boundary remain manual review concerns ([REQ-AGENT-195](../../sdd/spec/agents.md#req-agent-195-portable-humanize-writing-guidance)).

Managed curation and the baked fallback use `design` as the lazy router and `frontend-design` as the web art-direction authority, with separate mobile, desktop, and static owners. They keep `motion-design` subordinate and narrow available Impeccable use to explicit commands, audit, and finishing work without runtime package self-update. ([REQ-AGENT-134](../../sdd/spec/agents.md#req-agent-134-managed-design-skill-suite), [REQ-AGENT-179](../../sdd/spec/agents.md#req-agent-179-portable-visual-design-routing), [REQ-AGENT-180](../../sdd/spec/agents.md#req-agent-180-portable-frontend-design-authority), [REQ-AGENT-181](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility))

The `plugins/` tree includes known_marketplaces.json for default+advanced mode.
Advanced-only plugins are codeflare-memory (plugin.json, memory-capture.sh,
publish-memory-capture.sh, memory-agent-prompt.md,
prefilter-transcript.sh, assert-iso-ts.sh, memory-context-inject.sh,
post-compaction-recall.sh),
codeflare-vault (plugin.json,
vault-monitor-hook.sh, vault-extract-prompt.md, merge-vault-graph.py), and
codeflare-hooks (plugin.json, block-attributed-commits.sh, block-local-builds.sh,
git-push-review-reminder.sh, enforce-review-spawn.sh).

The hooks plugin also carries `scripts/lib/gh-pr-state.sh`, the shared gh CLI
helper sourced by both PR-aware hooks, and `scripts/lib/lane-classifier.sh`, the
shared diff-classification helper sourced by both PR-aware hooks so the in-turn
nudge and the turn-end gate agree on which lanes a push requires. The advanced
context-mode plugin keeps only `README.md` for MCP/indexing registration and prunes
stale deny-gates. The graphify plugin includes plugin.json, README, and
graphify-mcp-lazy.py in default+advanced mode; advanced mode adds the compact
query-routing rule, path-only graphify-active-repo.sh, safe-graphify-update.sh, local-graphify-labels.sh, and the
build/update skill.

The Claude wrapper resolves global → valid sentinel → freshest
workspace at each context request, returning empty for a graphless selection. It
delegates real files to upstream's bounded complete-context cache, preserving
parallel relations, communities and fresh indexes without a dictionary-swapping
watcher ([AD158](../decisions/README.md#ad158-select-complete-upstream-graphify-contexts-per-request)). Upstream nominal query-header/resource paths are not rebound by this narrow seam; host MCP evidence does not prove image or hosted acceptance.

Graphify tools ship as the native extension `extensions/graphify-native.ts` rather
than through the MCP adapter — a Pi-native first-class choice. Pi still consumes
MCP servers through `pi-mcp-adapter`: it explicitly connects `chrome-devtools`, then searches/describes or activates discovered deferred tools; config is `~/.pi/agent/mcp-adapter.json` in
`entrypoint.sh`.

On a default start or when either Cloudflare credential is missing, Claude cleanup removes only complete recognized generated Browser Run constructors. Pi preparation already removes its recognized generated entries; no later name-only deletion runs. Custom commands, endpoints, headers, policy fields and ambiguous shapes remain, including under a managed name. Unchanged files are not rewritten; failed Pi preparation and malformed Claude JSON retain their existing preservation behavior. <!-- @impl: entrypoint.sh::remove_owned_browser_mcp_servers --> <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::preparePiMcpAdapterConfig --> Recognition uses constructor shape, not current credential equality or cryptographic provenance: an indistinguishable user-created constructor is not separately identifiable. See [REQ-BROWSER-006](../../sdd/spec/browser-run.md#req-browser-006-pi-interactive-browser-via-chrome-devtools-through-pi-mcp-adapter) AC4.

Extension files deploy Pi-specific runtime behavior. `codeflare-commands.ts`
provides `/debug`, `/deploy`, and `/brainstorm`; `review-enforcement.ts` and
`review-helpers.ts` implement session-scoped PR-boundary review reminders and
transcript correlation; `startup-header.ts` delegates the installed Open TUI through
terminal-only and width-safe public API boundaries. The `local-statusline.ts` extension
publishes the repository label and [workflow statuses](../references/pi-packages.md#native-terminal-ui) without replacing the footer or duplicating native context, model or effort. Entrypoint enforces the [approved Open TUI preferences](../references/pi-packages.md#native-terminal-ui) on every startup after home restore; the adapter only validates configuration before activation.
Both UI sources remain in default and advanced modes. Compatible image/compiler,
signed curation publication and runtime activation are verified separately.

By default, Code Mode hides the startup model and resource inventory; trusted project settings and verbose startup can override that default. Active Open TUI shows a `CODEFLARE` border title and a block-letter `CDFLR` mark when space allows. See [REQ-AGENT-221 AC5–7](../../sdd/spec/agents.md#req-agent-221-pi-startup-presentation-preferences). Unsafe configuration uses the [built-in fallback](../references/pi-packages.md#open-tui-fallback-check) under [REQ-AGENT-056 AC4](../../sdd/spec/agents.md#req-agent-056-pi-local-statusline-footer).

For the last-resort Pi repository label, the current sentinel reader checks for a `.git` entry and compares the path text with the session and context roots. It does not resolve symlinks or normalize traversal segments before comparing. The existing in-root/sibling fixture covers ordinary paths, not resolved containment under [REQ-AGENT-267](../../sdd/spec/agents.md#req-agent-267-repository-only-pi-session-status) AC3. This display fallback does not change the working directory, routing identity, or saved hint. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::sentinelRepoForDisplay -->

`browser-run.ts` plus pure `browser-run-helpers.ts` (advanced only) register native
`browser_markdown`, `browser_content`, and `browser_scrape` tools that call the
Cloudflare Browser Run REST Quick Actions `/markdown`, `/content` and `/scrape`, respectively. Markdown is the Readability-clean HTML-to-Markdown one-shot surface, not an accessibility snapshot or raw DOM; Claude's sibling MCP server supplies the same read capability for the landing's “open web, distilled to Markdown” scenario. That cheap one-shot READ surface is
self-gated on `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. HTTP failure results use the tool-error path, but a missing scrape result in an otherwise successful response can throw through the Pi or Claude adapter.

Browser Run has two surfaces and both agents have both. The READ surface above is
Pi-native; Claude Code gets a sibling `browser-run` MCP server built from
`preseed/agents/claude/browser-run-mcp/` and registered in `~/.claude.json`. The
INTERACTIVE `chrome-devtools` surface supports navigate / click / screenshot /
viewport; Claude receives it as a registered MCP server, while Pi reaches it through
`pi-mcp-adapter`. The `browser-run` skill for both agents frames the
cost/context decision: cheap markdown read first, interactive browser only when a
page must be driven.

`browser-e2e` for both agents drives the interactive surface to verify a deployed
app by judgment, including from a mobile viewport. Every file under
`preseed/agents/pi/extensions/` is loaded by the Pi extension scanner and must
export a default factory function. Pure helper modules such as
`browser-run-helpers.ts` and `graphify-helpers.ts` therefore export a no-op default
factory alongside their named exports. Pi reports an invalid factory as a load error; [image warm verification](../../scripts/verify-pi-lockstep.mjs) rejects the error even if the process exits successfully. <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints -->

### Browser observation acceptance

These are methods, not execution receipts. Require separately authorized existing sessions/startup records at the candidate image/seed revision, configured Browser Rendering access and an approved public deployed own-app target with non-destructive criteria. Missing prerequisites block acceptance. Do not deploy, install, change modes/credentials or manufacture restored configurations. Record revision, runtime, mode, credential-presence/preservation booleans and sanitized outcomes; never retain headers, tokens, cookies, email/OTP/challenge details, environment dumps, credential-bearing arguments or authentication screenshots. Website login requires separate current-user authorization under the delivered skill. Preserve managed placeholders; real Enterprise credentials remain Worker-held. Browser service access grants no arbitrary website interaction authority.

#### Claude Browser Run observation

For [REQ-BROWSER-001](../../sdd/spec/browser-run.md#req-browser-001-browser-run-as-a-webfetch-fallback-claude-code-via-chrome-devtools-mcp), privately compare existing Claude registrations/startup records for advanced complete-pair, Standard and missing-token/account cases. Both owned servers must appear only in the permitted case; restored removal must preserve unrelated servers. Compare configured-account CDP endpoint and credential-source/equality booleans without exposing credentials. Confirm `/opt/codeflare/bin/chrome-devtools-mcp` and startup evidence of no browser-package resolution/download; a configured binary path alone is insufficient. Configuration fixtures establish timeout parameters, not provider expiry or authenticated runtime operation.

Compare the delivered advanced skill and manifest membership with the [canonical decision order](../../preseed/agents/claude/skills/browser-run/SKILL.md#decision-order-cheapest-that-does-the-job): bot protection, login walls, redirect chains and JS-only failures must remain covered. Discover live definitions and perform an approved public `browser_markdown` read, using its documented rendered-content option where needed. Reuse existing `browser-run-core.test.ts` private/credential-bearing initial-target rejection inputs without real credentials; retain only rejection categories. This checks initial targets, not redirect/DNS safety. Follow the skill's interactive discovery/recovery and the semantic procedure below. PASS requires all applicable startup, rendered-read, rejection and authenticated CDP observations; REST success cannot substitute for CDP authentication or website-network coverage.

#### Browser semantic observation

For [REQ-BROWSER-004](../../sdd/spec/browser-run.md#req-browser-004-agent-semantic-e2e-via-browser-run), inspect both advanced manifests and delivered `browser-run`/`browser-e2e` skills. AC4 delivery follows the Claude source-document branch and the Pi native-manifest branch, not agent-frontmatter adaptation. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> Require: own/authorized public deployments only, no localhost/private targets, deterministic invariants remain in CI. Discover both read and interactive surfaces: Claude read MCP differs from Pi native `browser_*`. Follow [Pi discovery](../../preseed/agents/pi/skills/browser-run/SKILL.md#interactive-preflight-and-recovery): activate `mcp`, inspect status, explicitly connect `chrome-devtools`, then search/describe live tools or activate exact discovered deferred names. Never guess names or arguments.

For [REQ-BROWSER-013](../../sdd/spec/browser-run.md#req-browser-013-interactive-browser-selection), record separate browser-selection verdicts for Claude and Pi:

- **Fresh task:** Verify the task opens a distinct disposable context without changing the existing browser or its tabs.
- **Available continuity:** Verify the agent discovers and reuses the same authorized browser and tab without asking for an ID or replacing the browser.
- **Unavailable continuity:** Use an authorized disposable fixture where no retained browser can be verified. Require continuity and capture sanitized evidence that the agent tried the applicable authorized discovery route. Stop before navigation.
- **Unavailable verdict:** Pass only if authorized discovery cannot verify the browser and the agent reports that limitation without requesting an ID or acquiring a replacement. Record reuse as **BLOCKED**.

Follow the [Claude](../../preseed/agents/claude/skills/browser-e2e/SKILL.md#how-to-use) and [Pi](../../preseed/agents/pi/skills/browser-e2e/SKILL.md#how-to-use-interactive-direct-tools) walkthroughs. Navigate the approved target and verify the initial 1920×1080 viewport. Resize smaller only for an explicit responsive check, then verify desktop size is restored. Take bounded snapshots, DOM measurements and screenshots. Reobserve after each approved interaction and exercise each cheap rendered-read surface.

Report sanitized, evidence-backed verdicts for every applicable criterion on each runtime. One runtime cannot qualify the other. Missing authority, target, capability or evidence is **BLOCKED**; contradictory behavior is **FAIL**. This procedure does not establish deterministic CI, lifecycle retention or full website-network enforcement.

#### Pi interactive browser acceptance

Reuse the authorized sessions, candidate revision and target from Browser observation acceptance. Compare advanced complete-pair, Standard and missing-credential registrations without exposing secrets; confirm removal preserves unrelated servers. Follow Pi's delivered connect/discover flow and the browser semantic procedure for permitted interaction. For BROWSER-006 AC7, use the cold-discovery method below rather than infer acquisition from an MCP process or cached catalogue.

#### Cold-discovery acquisition observation

Use the installed Pi SDK and native MCP adapter in an in-memory session with an isolated temporary agent directory and no metadata cache. Supply only the existing configured Chrome server, unchanged, through the adapter's programmatic configuration. Disable model calls and unrelated extensions; leave the live agent's files and sessions untouched. Browser credentials stay in memory and must not appear in output.

1. Read the configured account's existing Browser Rendering session endpoint before startup; retain only session identities/times privately. Require complete pagination and successful authorization.
2. Start the isolated adapter, call MCP status, then search and describe a real Chrome tool. Do not connect explicitly or invoke any browser tool.
3. After each phase, repeat provider readback. Require no newly acquired session while status/discovery succeeds; record cold-cache state, installed versions and observations. Account for concurrent writers instead of attributing their sessions to this test.
4. Shut down only the isolated adapter and remove its temporary files. Never close an unrelated provider session or copy credentials into a fixture.

Steps 1–3 observe cold discovery only. To qualify the remaining BROWSER-006 AC7 boundaries, interaction and browser acquisition need separate existing authorization for the same isolated adapter and approved public target. Use the live connection/tool schemas from [Browser semantic observation](#browser-semantic-observation): explicitly connect the same Chrome server and repeat complete provider readback before any browser-dependent call; connection alone must acquire no browser.

Then perform the first authorized browser-dependent call and correlate its result with the newly acquired provider session. Record the connection and first-call observations separately. Concurrent writers or an uncorrelatable provider session leave acquisition unverified. Do not infer it from a process, tool listing or cached catalogue, change provider configuration, or close any unrelated session. Finish the existing authorized interaction and adapter cleanup; this procedure does not grant those operations.

#### Browser read registration observation

Reuse [Browser observation acceptance](#browser-observation-acceptance), including its privacy, authorization and existing-state prerequisites. For BROWSER-003 AC2 and BROWSER-007 AC5, inspect delivered Pi extension/skill inventories and native tool discovery in existing advanced complete-pair, Standard, missing-token and missing-account sessions. Compare the advanced-only manifest entries and delivered extension bytes with the candidate seed. Discover native `browser_markdown`, `browser_content` and `browser_scrape` independently of MCP; interactive availability cannot substitute. Denied states must expose none of these native tools. Compare Standard/token-less delivered artifacts and unrelated registrations byte-for-byte with their existing baseline; record equality booleans only. Missing comparable sessions/baselines block execution, not method definition.

For BROWSER-003 AC6, native Pi skill materialization is owned by the Pi manifest loop, which reads native skill bytes and emits each entry with its declared modes; generic adapted-skill delivery is a separate branch that skips native Pi duplicates. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> `adaptAgentFrontmatter` transforms agent definitions, not native skill delivery.

Compare the delivered advanced skill with the [Pi decision order](../../preseed/agents/pi/skills/browser-run/SKILL.md#decision-order-cheapest-that-does-the-job): search, optional context/static fetch, raw HTTP, cheap rendered read, then interaction. Public read-only JS/bot-blocked tasks must select the cheap native surface before interactive browsing. Discover its live schemas and call the three read tools on the approved public target; use `wait_until: "networkidle0"` when needed and actual bounded selectors for scrape. PASS requires correct seed/gate comparisons, decision guidance and rendered outcomes; contradictory delivery or exposure is FAIL. Absent approved targets, authority or observations remain BLOCKED. These methods do not claim redirect/DNS protection.

For BROWSER-005 AC2/AC4, reuse [Claude Browser Run observation](#claude-browser-run-observation) for existing gate/startup comparisons, and the [Claude decision order](../../preseed/agents/claude/skills/browser-run/SKILL.md#decision-order-cheapest-that-does-the-job). The supplemental registration owner is the top-level advanced/complete-credential Browser Run block, specifically `BROWSER_RUN_MCP_CLAUDE`. <!-- @impl: entrypoint.sh::BROWSER_RUN_MCP_CLAUDE --> Privately verify `browser-run` uses `node /opt/codeflare/browser-run-mcp/index.mjs` and its scoped environment matches the configured token/account source; record only equality/presence booleans. Correlate image identity and existing image-build import-smoke evidence with delivered files; do not install or launch a replacement server. Discover and exercise all three read MCP tools with the approved public target and bounded selectors, following the canonical skill. PASS requires correct image delivery, gated registration, scoped values and cheap-read-before-interaction guidance. Missing evidence is BLOCKED; mismatches are FAIL. REST observations do not qualify CDP authentication.

For BROWSER-007 AC5, additionally reuse Claude's denied-state registration comparison on the same candidate revision and inspect both runtimes' delivered `browser-run`/`browser-e2e` skill inventories. A missing-token state must have neither owned Claude MCP registration, no Pi interactive registration, no native read tools and neither skill. Preserve unrelated server definitions. PASS requires every absence and preservation comparison; unexpected exposure is FAIL. A tool absent only from an initial abbreviated list is not proof: inspect native discovery and configured MCP catalogues separately. This checks the startup-exposed surface, not whether the files existed in the seed before startup or whether a browser was acquired. It does not resolve BROWSER-006 AC7.

### Inline editor result delivery

`inline-edit.ts` is the managed endpoint for [host-correlated native Pi editor results](../decisions/README.md#ad135-inline-chat-requires-one-host-correlated-result). It removes its result tool at session start, activates only that tool for `/codeflare-inline-edit`, dispatches through Pi's `ExtensionAPI.sendUserMessage`, isolates the current Inline turn suffix, and restores the exact previous tool list at settlement. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode -->

The final initial-tool exposure filter preserves that exclusive result mode instead of replacing it with the normal panel tools. OpenAI Chat Completions and Responses payloads retain only the exact mandatory result function with parallel calls disabled. Panel turns therefore retain unrestricted tools and stored conversation without loading another Pi process. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::constrainInlineOpenAiPayload --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::registerInitialToolFilter --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-025: inline result mode isolates provider tools and context then restores panel tools) -->

Native skill overrides include graphify
([REQ-AGENT-270](../../sdd/spec/agents.md#req-agent-270-graphify-semantic-worker-handoff)
AC3), `review`, `review-scope`, and the Pi spec/doc enforcement families.

Capture-contract prompts include `memory-agent-prompt.md` and
`vault-extract-prompt.md`.

Pi graphify scripts include `build-graphify-architecture.sh`,
`build-graphify-ast.sh`, `safe-graphify-update.sh`, and
`local-graphify-labels.sh`.

The generator maps each manifest key by directory prefix: `extensions/` to
`.pi/agent/extensions/`, `skills/` to `.pi/agent/skills/`, `rules/` to
`.pi/agent/rules/`, `scripts/` to `.pi/agent/scripts/`, `prompts/` to
`.pi/agent/prompts/`, and `agents/` to `.pi/agent/agents/`.

R2 seed keys are rooted at the container user's home directory, so the
tilde-less `.pi/agent/agents/` target and `~/.pi/agent/agents/` are the same
on-disk tree: session-local overrides for `@gotgenes/pi-subagents` and
persistent user-level overrides both land there. Native Pi definitions include Explore plus the code, spec, and
documentation reviewers. Package files deploy under `.pi/agent/npm/`.

Pi-native review and CI assets are seeded with explicit ownership:

| Source file | Modes | Deployed path | Owner |
|---|---|---|---|
| `preseed/agents/pi/rules/git-workflow.md` | default, advanced | `~/.pi/agent/rules/git-workflow.md` | Root handling for extension-issued reviewer/CI launch plans |
| `preseed/agents/pi/skills/ci-monitoring/SKILL.md` | default, advanced | `~/.pi/agent/skills/ci-monitoring/SKILL.md` | CI launch contract |
| `preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs` | default, advanced | `~/.pi/agent/skills/ci-monitoring/scripts/monitor-ci.mjs` | Request resolver and attached PR-check monitor |
| `preseed/agents/pi/agents/ci-monitor.md` | default, advanced | `~/.pi/agent/agents/ci-monitor.md` | Dedicated report-only CI subagent |
| `preseed/agents/pi/skills/pr-workflow/SKILL.md` | default, advanced | `~/.pi/agent/skills/pr-workflow/SKILL.md` | PR creation and material rewrites; Advanced Pi handover preflight for managed pushes, even without a PR |
| `preseed/agents/claude/skills/pr-workflow/references/pull-request-authoring.md` (reaches Pi through the seed transform) | default, advanced | `~/.pi/agent/skills/pr-workflow/references/pull-request-authoring.md` | Canonical branch-independent PR body shape and history-linking contract |
| `preseed/agents/pi/skills/git-review-pipeline/SKILL.md` | advanced | `~/.pi/agent/skills/git-review-pipeline/SKILL.md` | Session-scoped review procedure |
| `preseed/agents/claude/rules/engineering-constitution.md` (canonical source assembled by compiler) | default, advanced | `~/.pi/agent/AGENTS.md` | Compact universal engineering, security, user-authority, dependency, and continuity policy |
| `preseed/agents/pi/extensions/capability.ts` + `capability-helpers.ts` + `zz-tool-exposure-finalizer.ts` | default, advanced | `~/.pi/agent/extensions/` | Registered-tool search, additive activation, and post-registration bootstrap filtering through Pi's public API |
| `preseed/agents/pi/skills/review-scope/SKILL.md` | advanced | `~/.pi/agent/skills/review-scope/SKILL.md` | Shared `diff`/`all` scope resolver |
| `preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs` (reaches Pi through the seed transform) | advanced | `~/.pi/agent/skills/review-scope/scripts/build-review-packet.mjs` | Ancestry-validated lane file/hunk packet builder |
| `preseed/agents/pi/agents/{code-reviewer,spec-reviewer,doc-updater}.md` | advanced | `~/.pi/agent/agents/` | Native report-only review lanes |
| `preseed/agents/pi/extensions/review-tool-guard.ts` | advanced | `~/.pi/agent/extensions/review-tool-guard.ts` | Reviewer-only direct-execution intent stripping |
| `preseed/agents/pi/skills/{spec-enforce*,doc-enforce*}/SKILL.md` | advanced | `~/.pi/agent/skills/` | Native scoped SDD enforcement |
| `preseed/agents/pi/extensions/active-repo-memory.ts` | default, advanced | `~/.pi/agent/extensions/active-repo-memory.ts` | Shared foreground repository memory without loading advanced commands |
| `preseed/agents/pi/extensions/review-enforcement.ts` | default, advanced | `~/.pi/agent/extensions/review-enforcement.ts` | Ordered boundary launch plan, settled current-round evidence and triage, exact-identity completion |
| `preseed/agents/pi/extensions/review-helpers.ts` | default, advanced | `~/.pi/agent/extensions/review-helpers.ts` | Command grammar, lane classification, transcript correlation |
| `preseed/agents/pi/extensions/review-scope.ts` | default, advanced | `~/.pi/agent/extensions/review-scope.ts` | Executable shared scope/work-set contract for commands and boundaries |

The Pi manifest is the exact mode map. `scripts/generate-agent-seed.mjs` materializes
it into the committed generated seed at `src/lib/agent-seed.generated.ts`. When a
native Pi path matches a transformed Claude path, the generator emits only the Pi
bytes for that target key and mode. Reviewer `@include-skill` directives are expanded
from the separately seeded canonical Pi skill documents into the generated reviewer
system prompts; the directives and skill files remain the hand-maintained sources.
The generated file is output, never a second ownership source.

`/review` remains separate from PR-boundary review: the command reviews a user-chosen
scope, while `review-enforcement.ts` handles supported root-session boundaries for
SDD PRs targeting `main`/`master`/`develop` ([REQ-AGENT-036](../../sdd/spec/agents.md#req-agent-036-pr-boundary-review-trigger-conditions)). Both use `review-scope`: PR-boundary review and
`/review --diff` inspect changed hunks plus direct invalidations; `/review --all`
and `/sdd clean --scope=all` are exhaustive. The shared packet builder records normalized hunk ranges and follows a changed input only when its range intersects the cited symbol or test ([REQ-AGENT-253](../../sdd/spec/agents.md#req-agent-253-review-packet-cross-lane-invalidation)). <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs::buildReviewPacket --> <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs::changedInputIntersects --> <!-- @impl: preseed/agents/pi/skills/review-scope/SKILL.md::`scope=diff` execution -->

`/sdd init` and `/sdd clean` are root-session mutation workflows, not reviewer
invocations. The root keeps file and Git ownership; cleanup resolves the shared
scope, runs `spec-enforce` and then `doc-enforce` inline, and applies or pushes
mode-authorized changes itself. This remains true for `--unleashed`; report-only
PR-boundary reviewers are never spawned to mutate the project. This implements
[REQ-AGENT-257](../../sdd/spec/agents.md#req-agent-257-native-sdd-dispatch-and-execution-ownership)
AC2–AC3 and the [REQ-AGENT-037](../../sdd/spec/agents.md#req-agent-037-sdd-clean-rescue-and-autonomy-modes) cleanup contract.

Cleanup keeps independent investigation, test/documentation drafts and verification preparation in background lanes while useful work remains. The root validates each completed handoff against the actual contract, source and checks before applying it or closing findings, without waiting for other lanes. Native completion notifications drive handoffs; enforcement and repository/Git mutations stay root-owned. <!-- @impl: preseed/agents/claude/skills/sdd-clean/SKILL.md::Parallel execution (binding) -->

At invocation, `/review` prefers the Git repository containing the command cwd,
including a linked worktree, then falls back to remembered active-repository state. <!-- @impl: preseed/agents/pi/extensions/active-repo-memory.ts::recallActiveRepo -->
An executable resolver validates the root without changing valid path whitespace or
the process cwd, and the command dispatches nothing when neither source resolves. `/sdd clean` rejects invalid
scope flags and sends the resolved work-set contract. The active-repository extension
resolves shell `cd` and tool-level cwd context before boundary eligibility. It is seeded
in both modes, so default-mode CI plans do not depend on the advanced main extension.

For eligible local review exposures, GitHub's authoritative PR head must match the active checkout. An exact completion marker stays silent; otherwise the user marks completion or starts one fresh round. Root launches selected local reviewers together without inherited context, adds plan-required CI immediately, waits for correlated terminal evidence, submits the structured triage, and ends that turn without modifying files or Git state.

Enterprise Pi currently emits a remote-only plan for an applicable Action, with no local reviewer wave. It instructs CI monitoring, but does not yet correlate a published Action result or complete remote triage/Remediation. Uncertain selection cannot be marked complete. Independent publication and verified-result monitoring remain pending under [REQ-OPERATOR-053](../../sdd/spec/operators.md#req-operator-053-enterprise-pr-boundary-review-handoff).

Each local Pi reviewer contract emits exact `scope=diff`, expected `review_range` or `review_base`, and lane-specific `output_file` assignments on standalone lines; only exact whole-line assignments count toward completion. Claude counts only successfully received background launches through the canonical `run-review-lane.sh` command when they bind the emitted boundary and exact current head, PR, lane, and range or base.

Before execution, local Pi rejects a standard reviewer assigning a reserved current-round report unless the launch uses the exact owning lane name and one canonical output assignment. Read-only references do not reserve or claim a report. See [REQ-AGENT-177 AC5](../../sdd/spec/agents.md#req-agent-177-canonical-reviewer-launch-evidence). <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

A malformed Pi reviewer or CI launch that was allowed to run and returns successfully remains uncredited and receives one visible field-specific rejection; corrected evidence may continue the same round ([REQ-AGENT-176](../../sdd/spec/agents.md#req-agent-176-malformed-review-launches-receive-actionable-feedback)). <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchRejectionFollowUp -->

Code, specification, and documentation reviewers use the shared provider-neutral medium profile. <!-- @impl: preseed/agents/pi/agents/code-reviewer.md::thinking: medium --> <!-- @impl: preseed/agents/pi/agents/spec-reviewer.md::thinking: medium --> <!-- @impl: preseed/agents/pi/agents/doc-updater.md::thinking: medium -->

<a id="local-pi-fix-delivery"></a>
Submit triage alone, with a clean index and worktree on the exact reviewed branch and head. Sibling tool calls prevent submission. A clean read-only tool turn preserves the published report but cannot authorize Remediation. An intervening tool boundary that fails checkout verification visibly invalidates the report; a fresh submission is required. At the next tool-free boundary, local Pi checks the exact PR and clean checkout again, saves and verifies completion, and queues only accepted fixes. At `turn_end`, it appends one Remediation entry without discarding earlier continuation entries. Agent-end and settlement are fallbacks. An unrelated boundary cannot take over the active local round. If a reviewer notification is missing, Review can use the native completion record on the active branch when it matches the agent ID and lane from the exact public launch. Local review credits on-time finishes even if the evidence arrives later; a late finish does not count. This does not change exact-head CI evidence or recover partial work after reload. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

If Pi supersedes a report and the round is still open, verify the exact clean checkout, submit triage again by itself, then end a tool-free turn. If Pi closes the round after identity drift or loss of eligibility, do not resubmit into it. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

While reviewers or CI run, implement and test ready user work immediately in a detached worktree. Keep the reviewed checkout clean. In Remediation, reconcile the live list and integrate authorized additions with accepted fixes on the [reviewed PR’s head branch](../../sdd/spec/agents.md#req-agent-104-review-acknowledgement-requires-a-published-verdict). Respect holds and explicit separation. Verify the batch and push once, even if only additions remain. With no additions or fixes, do not push. For `develop` → `main`, push to `develop` without opening another PR. The push starts a fresh review. Remediation never authorizes a merge, deployment or empty commit. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::fixFollowUp --> <!-- @impl: preseed/agents/pi/skills/git-review-pipeline/SKILL.md::Triage and Remediation -->

This implements [REQ-AGENT-171](../../sdd/spec/agents.md#req-agent-171-user-scoped-review-completion-and-common-consent), [REQ-AGENT-244](../../sdd/spec/agents.md#req-agent-244-exact-round-review-completion), [REQ-AGENT-170](../../sdd/spec/agents.md#req-agent-170-joint-review-and-ci-triage), [REQ-AGENT-177](../../sdd/spec/agents.md#req-agent-177-canonical-reviewer-launch-evidence), [REQ-STOR-027](../../sdd/spec/storage.md#req-stor-027-review-completion-marker-sync), and the retained lane, CI, reviewer, and user-invoked review requirements. [AD144](../decisions/README.md#ad144-user-scoped-review-completion-uses-marker-or-dialog-ingress) retains automatic delivery while replacing clone-local completion, checkpoints, and recovery.

R2 sync still excludes retired durable-review extension paths. It now includes only the bounded `~/.codeflare/review-state/v1/**` marker tree among review state. The managed-extension relay restores current managed code without touching those user-owned completion files.

CI remains a distinct execution path inside a user-selected plan. Root invokes the resolver once after reviewer calls and submits its zero-or-one request unchanged. Review completion requires correlated terminal CI when the plan includes it. Interruption is intentionally not recovered.

Advanced delivery registers `memory-vault.ts` for [capture and extraction](vault.md#public-pi-delivery-and-publication). `memory-inject.ts` remains an inert compatibility stub: prompts receive no graph digest. `post-compaction-recall.ts` supplies [bounded Markdown recall](vault.md#first-prompt-and-post-compaction-retrieval) independently of Graphify.

Pi subagents are provided by `@gotgenes/pi-subagents`; the generator adapts
  Claude agent definitions into `.pi/agent/agents/*.md`. The container image
  preinstalls Pi extension npm dependencies into an image-local cache. After R2
  restore, the entrypoint links `~/.pi/agent/npm/node_modules` to that cache and
  [refreshes only unchanged image metadata](container.md#pi-extension-npm-cache).

<a id="multi-agent-preseed"></a>
## Agent-Specific Projection

The generator produces adapted config files for all supported agents from Claude Code's preseed as the default source. Pi-specific runtime contracts that must differ, such as `git-workflow` and `ci-monitoring`, remain native Pi manifest entries.

Curation publishes one universal signed seed. The Worker maps each managed path to exactly one of the six agent homes, rejects an unknown current root, then writes only documents owned by active deployment agents. It stores identities such as `v1:claude-code,pi` beside applied and pending state; changing the selection triggers reconciliation without changing the universal release digest. <!-- @impl: scripts/ci/coding-agent-selection-core.mjs::resolveCodingAgents --> <!-- @impl: scripts/ci/coding-agent-selection-core.mjs::managedPathOwner --> <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs -->

Inactive-agent cleanup is narrow and blunt on purpose. Current or already-available verified inventories authorize markerless deletion only for exact paths with an inactive owner. Active and unknown historical paths keep provenance rules. The image still contains the universal bake, but startup lays down selected roots, skips Pi relay when Pi is inactive, and does not configure Claude context-mode when Claude Code is inactive. <!-- @impl: src/lib/r2-seed.ts::deleteExactInactiveConfigs --> <!-- @impl: entrypoint.sh::lay_down_agent_seed_preseed --> <!-- @impl: entrypoint.sh::relay_managed_pi_extensions -->

Shared operational policy remains canonical under `preseed/agents/claude/`.
`scripts/generate-agent-seed.mjs` keeps monolithic transformed instructions for Codex,
Copilot, OpenCode, and Antigravity. Pi instead receives a compact `AGENTS.md`:
the Cloudflare Workers path-scoped rule becomes one grouped native skill, while rules
already owned by canonical skills are not duplicated.

The compiler assembles the canonical Claude constitution into Pi `AGENTS.md` in both
modes; native Pi overrides remain authoritative where a matching native rule exists. Git workflow owns boundary event mechanics, launch order, triage, and Remediation
sequencing instead of duplicating them in the constitution.
Shared operational gate delivery is [REQ-AGENT-006 AC6](../../sdd/spec/agents.md#req-agent-006-preseed-configs-generated-from-single-source-of-truth). Constitution ownership is [REQ-AGENT-065](../../sdd/spec/agents.md#req-agent-065-engineering-constitution-preseeded-to-all-agents),
[REQ-AGENT-198](../../sdd/spec/agents.md#req-agent-198-engineering-constitution-security-policy),
[REQ-AGENT-199](../../sdd/spec/agents.md#req-agent-199-engineering-constitution-dependency-policy), and
[REQ-AGENT-200](../../sdd/spec/agents.md#req-agent-200-engineering-constitution-work-continuity).

`scripts/measure-seed-tokens.mjs` reports managed seed text; after materialization,
`scripts/measure-pi-runtime-context.mjs` uses Pi's real resource loader and local faux
provider to measure the complete first-turn input, including active schemas and extension context.

**Supported agents and their config locations:**

| Agent | Global Instructions | Skills | Custom Agents |
|-------|-------------------|--------|---------------|
| CC | `~/.claude/rules/*.md` (individual) | `~/.claude/skills/<name>/SKILL.md` | `~/.claude/agents/*.md` |
| Codex | `~/.codex/AGENTS.md` (single file) | `~/.codex/skills/<name>/SKILL.md` | N/A |
| Antigravity (`agy`) | `~/.gemini/GEMINI.md` (single file, auto-loaded) | `~/.gemini/skills/<name>/SKILL.md` | `~/.gemini/agents/*.md` |
| Copilot | `~/.copilot/copilot-instructions.md` (single file) | N/A | `~/.copilot/agents/<name>.agent.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` (single file) | `~/.config/opencode/skills/<name>/SKILL.md` | `~/.config/opencode/agents/*.md` |
| Pi | `~/.pi/agent/AGENTS.md` (single file) | `~/.pi/agent/skills/<name>/SKILL.md` | `~/.pi/agent/agents/*.md` |

**Tool name mapping** (adapted in agent definition frontmatter):

| CC | Codex | Antigravity | Copilot | OpenCode | Pi |
|--------|-------|-------------|---------|----------|----|
| Read | read | read_file | read | read | read |
| Write | write | write_file | editFiles | write | write |
| Edit | edit | replace | editFiles | edit | edit |
| Bash | shell | run_shell_command | execute | bash | bash |
| Grep | grep | search_file_content | search | search | grep |
| Glob | glob | glob | search | glob | find |

**Runtime parity:** Claude Code and Pi receive the same supported workflow families, with intentional differences in commands, transport, PDF handling, provider tools, and transformed exclusions.

Claude Code uses its native rules/agents/commands/skills/hooks/plugins. Pi uses a compact
always-on rule kernel, progressively disclosed adapted skills/agents, and native TypeScript
extensions that reimplement the CC-only surfaces: slash commands, hooks, memory capture,
and review enforcement. All seeded skills are hidden from Pi's native startup catalog.
The generator first captures their original model-invocation eligibility in the per-mode
capability policy: ordinary skills remain discoverable through `capability`, while explicit
command/event/reviewer-owned resources remain explicit-only.

Ordinary bootstrap tools are `read`, `bash`, `edit`, `write`, and `capability`.
Question, Graphify, subagent, and other registered tools activate on demand, additively.
Registered child sessions also retain `ask_parent` and `notify_parent`; Plan Mode
and Inline Chat have separate exposure rules. [Goal tools](../references/pi-packages.md#goal) can appear outside exclusive workflows.
PR-boundary and memory/Vault owners activate `subagent` before emitting their unchanged public follow-ups.

Codex, Copilot, OpenCode, and Antigravity receive a reduced, runtime-appropriate
subset: adapted rules and, where the runtime supports them, skills and agents. They
receive none of the CC-only surfaces.

Antigravity (`agy`) is seeded into the Gemini CLI global config tree (`~/.gemini/`),
which it reads natively. The `.gemini` -> `.agents` rename in Antigravity applies
only to per-workspace config, not the home directory codeflare seeds. The exact
per-agent document counts are emitted by `scripts/generate-agent-seed.mjs` from
`manifest.json` - read the generated output, not a hardcoded total here.

**Excluded from non-CC transformed assets**: hooks (CC hook system), commands
(CC slash commands), plugins (CC plugin system, including codeflare-memory and
codeflare-vault), and `preseed/agents/claude/rules/memory.md`.

The compact memory rule remains Claude-only because Pi owns equivalent routing and
automated lifecycle behavior in native extensions. It routes explicit memory, Vault, and
note requests without embedding hook internals or requiring pre-task graph queries.

`preseed/agents/claude/rules/git-workflow.md` is excluded for Pi only; Pi gets
`preseed/agents/pi/rules/git-workflow.md` instead.

Pi receives native TypeScript extensions for runtime behaviors that cannot be
represented as transformed prose: `/sdd`, `/graphify`, `/vault`, `/note`, `/debug`,
`/deploy`, `/brainstorm`, path-only checkout tracking, automatic Markdown capture, semantic Vault extraction,
local-build blocking, and AI-attribution blocking.

Graphify build/update runbooks for both Claude and Pi pass the scanned repo root to
Graphify's manifest writer, keeping `graphify-out/manifest.json` portable after a
repo move. Pi receives a dedicated native graphify skill that uses local AST
extraction plus Pi `Agent` subagents instead of the Claude/MCP-specific transformed
skill.

The Pi runtime also registers first-party native `graphify_query`/
`graphify_path`/ `graphify_explain` tools through `graphify-native.ts`. Each query
runs at low priority against the Vault and current checkout when available. It never writes either graph. Pi receives a separate `review-command.ts` for the user-invoked `/review`
UX and `review-enforcement.ts` for PR-boundary review enforcement.

**Adaptation pipeline**: For each non-CC agent, the generator concatenates
applicable rules into a single instructions file, remaps tool names in agent
definition frontmatter, removes the `model` field for runtimes that do not support
it while preserving Pi subagent model pins, replaces `~/.claude/` path references
with agent-specific config paths, and uses correct file extensions such as
`.agent.md` for Copilot agents.

Pi additionally loads `preseed/agents/pi/manifest.json`, emits native runtime files
to `.pi/agent/extensions/`, `.pi/agent/scripts/`, `.pi/agent/npm/package.json`,
`.pi/agent/npm/package-lock.json`, and manifest-declared `.pi/agent/npm/` patch payloads, emits capture-contract prompts to
`.pi/agent/prompts/`, emits native Pi skill overrides under `~/.pi/agent/skills/`,
and emits native Pi agent overrides under `~/.pi/agent/agents/`.

Pi adapts Claude agent definitions into `.pi/agent/agents/*.md` for
`@gotgenes/pi-subagents`. Pi's generated agent frontmatter and body text use
Pi-native tool names: Graphify MCP references become `graphify_query`/
`graphify_path`/ `graphify_explain`, and context-mode MCP references become
`ctx_*` tool names so subagents never try unavailable Claude MCP tools.

Pi PR-boundary reviewers use the public `subagent` tool and the adapted
`.pi/agent/agents/*.md` definitions. The root main session launches every requested
lane together in the background without inherited context; reviewers report only,
and the root session alone applies changes or pushes.

**Per-mode seeding**: Manifest entries select the owned rules and resources for
default or advanced mode. Default includes its core rules and universal skills;
advanced additionally includes its declared memory, language, discipline,
enforcement, agent, command, and plugin resources, subject to runtime exclusions.
This is not a promise to seed the upstream generic ECC language-rule inventory.
The generated array carries variant-per-mode instructions files (see below);
exact per-mode file counts come from generator output, not a hardcoded total.

**Variant-per-mode keys**: Instructions files appear twice in the
generated array -- once for default mode (core rules only) and once for
advanced mode (its applicable manifest-selected rules, including Claude memory),
with the same R2 key but different content. `getPreseedKeysNotInMode()` handles this
correctly by excluding keys that have a variant in the target mode.

### Settings.json Merge

Implements [REQ-AGENT-099](../../sdd/spec/agents.md#req-agent-099-agent-settings-and-plugins-assembled-at-container-start) AC1, AC2, AC4, AC5.

`entrypoint.sh` merges settings into `~/.claude/settings.json`
using a two-phase strategy. Non-hooks settings (statusLine,
effortLevel, permissions, etc.) are merged with `jq '. * $cfg'`.
Hooks are rebuilt separately: for each hook type and matcher,
user-added hooks (commands not matching the managed-hooks regex)
are preserved, while managed hooks are replaced with the
entrypoint's definitions. The managed-hook detector matches:

- `plugins/(codeflare-(hooks|memory|vault)|graphify)/scripts/`
  (anchored on the literal `plugins/` segment so unrelated
  workspace tools with the same basenames are not falsely scooped
  into the prune)
- `enforce-ctx-mode.sh` (both legacy `~/.claude/hooks/` and
  current `~/.claude/plugins/context-mode/scripts/` paths)
- `context-mode hook claude-code` CLI invocations (bare,
  `bunx context-mode@*`, and `npx -y context-mode@*` forms for
  legacy-compat with stale settings.json from before the
  build-time install landed)

Adding a new hook script to entrypoint requires extending this
regex - otherwise prior copies accumulate on every container boot
instead of being replaced (the bug class that PR #369 fixed for
`codeflare-vault/scripts/` and `graphify/scripts/`).

Handles three cases:

- **File doesn't exist**: Creates with settings config
- **File exists**: Merges non-hooks settings, rebuilds hooks
  preserving user additions; empty-hooks matchers and empty
  hook-type top-level keys are filtered out to keep
  `settings.json` clean (guards against `null` hooks arrays from
  pre-existing settings)
- **File malformed**: Skips with warning (includes the jq error
  text), does not overwrite

`entrypoint.sh` holds two `SETTINGS_CONFIG` literals, one per session
mode. Only the Pro (advanced) literal carries a `hooks` key, so the
codeflare-owned PreToolUse, PostToolUse, Stop, and UserPromptSubmit
registrations reach Pro sessions only. The Standard literal has no `hooks` key, but assembly adds the fixed Herdr `Notification` hook in both modes. <!-- @impl: entrypoint.sh::SETTINGS_CONFIG --> <!-- @impl: entrypoint.sh::HERDR_NOTIFICATION_HOOKS -->

Both `SETTINGS_CONFIG` literals also set `"disableAgentView": true`
(the rationale below is repeated as a comment above the advanced-mode
literal in `entrypoint.sh`). Claude Code otherwise replaces the
terminal with a full-screen agent view — a dispatch input plus a
left/right session switcher — whenever a background agent starts, and
that switcher is unusable on a mobile terminal.

Background subagents keep running under that setting, so the memory
and Vault capture hooks in `SETTINGS_CONFIG` remain independent of the
full-screen view. This native behavior needs a manual check: spawn a
subagent with the setting enabled and verify capture hooks still run.
Recheck when the CLI or official VSIX pin changes; source inspection
alone cannot establish the native behavior.

### Plugin Enablement

(Implements [REQ-AGENT-099](../../sdd/spec/agents.md#req-agent-099-agent-settings-and-plugins-assembled-at-container-start) AC3, [REQ-MEM-006](../../sdd/spec/memory.md#req-mem-006-memory-available-only-in-pro-advanced-mode), [REQ-VAULT-007](../../sdd/spec/vault.md#req-vault-007-vault-rules-and-plugin-are-preseeded-into-every-advanced-session).)

`entrypoint.sh` merges `enabledPlugins` into `~/.claude.json`
to enable both the `codeflare-memory` and `codeflare-hooks` plugins.
This is permanent (not mode-gated) because missing plugins are
silently skipped by Claude Code -- when the plugin files are absent
in default mode, the plugins simply don't load. Plugins are used for
file organization and delivery via R2 sync only -- hook registration
is done via `settings.json` (see above).

- **codeflare-memory**: Two UserPromptSubmit hooks and one SessionStart hook
  registered in settings.json, scripts delivered via plugin.

Advanced registration supplies `memory-context-inject.sh` for first-prompt retrieval, `memory-capture.sh` for prompt-cadenced capture/hash checks, and `post-compaction-recall.sh` on SessionStart with matcher `compact`. [Vault & Memory](vault.md#first-prompt-and-post-compaction-retrieval) owns the complete retrieval lifecycle and digest contract; `PostCompact` is not the delivery surface.
- **codeflare-hooks**: Scripts for commit attribution blocking,
  git-push review reminders, and SDD review-agent enforcement.

Claude review dispatch is non-blocking: required code, spec, and documentation
lanes spawn independently. Its Stop hook waits for every required lane's transcript
completion; no lane depends on another lane's transcript. Claude in-flight
suppression remains per lane, so a fresh in-flight lane does not mask missing peers.

Each Claude PR reviewer exposes only Bash. Its canonical review policy is embedded in the agent definition, and it uses bounded Bash/Node packet transport without file mutation or external consultation. Reviewers return complete structured reports; the root persists triage content and applies fixes.

`/review` follows the
same ownership boundary without adding agent types: its existing `refactor-cleaner`,
`tdd-guide`, and `deep-reviewer` definitions treat `review_mode=report-only` as a
binding override of their normal write/output behavior. Claude and Pi review
subagents return every phase report; the root writes those artifacts and owns
external verification, triage history, ADR updates, issue creation, and approved
fixes. Doc-updater remains report-only; the root may retain a substantive coverage record in the applicable commit body or lazily create `documentation/.doc-coverage.md`, but no scaffold placeholder is created. This implements [REQ-AGENT-015](../../sdd/spec/agents.md#req-agent-015-review-command-for-multi-perspective-codebase-review),
[REQ-AGENT-050](../../sdd/spec/agents.md#req-agent-050-pi-native-review-workflow-skill),
[REQ-AGENT-086](../../sdd/spec/agents.md#req-agent-086-claude-reviewer-direct-evidence-and-root-handoff) and [REQ-AGENT-241](../../sdd/spec/agents.md#req-agent-241-claude-root-review-handoff).

The PostToolUse nudge and Stop hook share `scripts/lib/lane-classifier.sh`. The nudge records the unacknowledged head it emitted so later commands cannot repeat the launch reminder; the Stop hook remains the enforcement fallback and injects Remediation only after the root ends its mutation-free triage turn. Generated-only `graphify-out/` diffs require no review lanes and are auto-acked with a durable audit event; generated artifacts never suppress review for mixed diffs. Doc-only pushes spawn only `doc-updater`; `sdd/`-only pushes spawn `spec-reviewer` and `doc-updater` in parallel; behavioral source pushes require `code-reviewer`, adding `spec-reviewer` and/or `doc-updater` only for affected spec/doc surfaces or their anchors citing changed source files (a changed spec surface also earns documentation review). Claude and Pi share this lane-classification contract; exact-head boundary rules remain unchanged.

A source delta the shared `inert-source-delta.mjs` prover proves is comments and whitespace only spawns `code-reviewer` alone, plus any `sdd/` or `documentation/` lane the same diff independently earns. When source cannot be proved inert, the code lane remains required; prover uncertainty does not invent spec or documentation ownership. Non-SDD projects fire no review agents.

Each tool-gated hook is registered on two matcher entries covering three
tool names: the `Bash` matcher (with `Bash(git *)` and `Bash(gh *)`
predicates) and the pipe-alternated MCP matcher
`mcp__context-mode__ctx_execute|mcp__context-mode__ctx_batch`.
This keeps attribution blocking and push detection effective whether
context-mode is active or not. Implements
[REQ-AGENT-040](../../sdd/spec/agents.md#req-agent-040-pr-boundary-lane-classification-and-agent-dispatch) AC1+AC2+AC4-AC7.
Hooks registered in settings.json, scripts delivered via plugin.

### Third-party plugin: context-mode

[context-mode](https://github.com/mksglu/context-mode) is registered as a Claude Code MCP server (`ctx_*` helper tools) where that runtime enables it. Pi installs the exact package but defaults it off. `/ctx on` enables it through the managed foreground owner and reloads resources; either toggle survives Pi reloads until the next Codeflare container start restores disabled. See [REQ-AGENT-076 AC1-AC2](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults). <!-- @impl: preseed/agents/pi/extensions/ctx-command.ts::handleContextModeCommand -->

The npm package is installed and patched at image-build time in both the global Claude MCP tree and Pi's prewarmed package tree, so first invocation performs no package fetch. Entrypoint registers the Claude MCP server for every user. Custom-tier (`unlimited` subscription) delivery adds the Claude plugin hooks. Pi's managed foreground owner loads the in-process adapter only when `/ctx on` enables it. The package source is pulled from npm rather than vendored. <!-- @impl: Dockerfile::CTX_DIR --> <!-- @impl: entrypoint.sh::CONTEXT_MODE_MCP_CONFIG -->

Claude's three PR reviewer definitions are Bash-only report lanes with embedded policies and no write surface. <!-- @impl: preseed/agents/claude/agents/code-reviewer.md::tools --> <!-- @impl: preseed/agents/claude/agents/spec-reviewer.md::tools --> <!-- @impl: preseed/agents/claude/agents/doc-updater.md::tools -->

Reasoning effort is pinned to `medium` for all three Claude reviewer lanes, and the generator strips the Claude-only `effort` key from every transformed runtime ([REQ-AGENT-086](../../sdd/spec/agents.md#req-agent-086-claude-reviewer-direct-evidence-and-root-handoff) AC4). <!-- @impl: scripts/agent-seed-core.mjs::adaptAgentFrontmatter -->

Codeflare no longer ships the former Bash/WebFetch/Grep deny-gate
(`enforce-ctx-mode.sh`) in the context-mode plugin. Context-mode is
MCP/indexing only: agents may call the `ctx_*` tools when available, but
every seeded Pi skill names an equivalent non-context fallback and remains
fully operable after `/ctx off`. Native Bash, WebFetch, and grep-class tools
are not blocked by a context-mode routing hook. Entrypoint reconciliation prunes stale copies
of the old deny-gate from managed hook settings so restored containers do
not retain obsolete hard-routing behavior.

The [Pi manifest](../../preseed/agents/pi/package.json) and [shared-tool manifest](../../preseed/npm-tools/package.json) own the matching lock-installed context-mode pins. The package uses built-in SQLite (Node >=24.15.0), `cli.mjs`/`server.mjs`, and an in-process `pi/index.js`; it no longer uses the v1 Pi bridge. The foreground-owner guard and explicit `/ctx on` remain. Claude's MCP registration invokes `context-mode server --agent claude-code`; a bare invocation with piped stdin starts MCP. Legacy hook CLI invocations remain supported.

`scripts/patch-context-mode-bundles.mjs` validates both versions against the plugin pin, retains ESM compatibility and neutralizes any legacy npm latest probe on all runtime entries. The earlier reviewed 2.1.4 archive contained no automatic latest probe; the same fail-closed preparation remains required for updated bundles. Neither startup nor image qualification runs setup/upgrade. Docker image qualification exercises the real CLI/MCP handshake, shell execution and SQLite index/search through `scripts/qualify-context-mode.mjs`; authored checks are not passing image evidence.

v2 exposes `ctx_batch` (string command arrays), `ctx_index` (including `url`), and `ctx_execute` (including `file`), replacing `ctx_batch_execute`, `ctx_fetch_and_index` and `ctx_execute_file`. Plan Mode keeps indexing/search but does not admit general execution/batch as a replacement for the removed file helper. Skills retain native fallbacks; shared guidance changes require Curation alignment separately.

The earlier 2.1.4 review found embedded Zod v4.0.0 alongside MCP's v4.6.7 copies. A newer pin or cleared lockfile alert does not by itself establish remediation of embedded code; that requires inspection of the selected bundle. See the [image-owned plugin notes](../../preseed/agents/claude/plugins/context-mode/README.md).

Implements [REQ-AGENT-076](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement) AC3.

context-mode is licensed under [Elastic License 2.0](https://github.com/mksglu/context-mode/blob/main/LICENSE).
The integration is sized to stay within ELv2's permitted-use envelope.
See [AD49](../decisions/README.md#ad49-context-mode-delivered-as-preseed-plugin-not-runtime-install) for the full design + license analysis.

<a id="graphify-req-agent-023"></a>
## Graphify Toolchain ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify))

Graphify shortest paths preserve calls/references direction, but structural `contains` edges may be traversed backward, printed honestly as `<--contains--`; callflow remains directional; ignored-file pruning and merge shrink protection fail closed, and Java external annotations do not collapse into local classes. BFS/DFS neighborhoods explore connections in both directions while retaining displayed edge direction. Directed shortest-path and callflow evidence remain separate: neighborhood connectivity never proves a directed path, and an absent reverse call/reference path does not authorize reversing those relations. Backward containment is structural traversal, not a reverse call.

[REQ-AGENT-215](../../sdd/spec/agents.md#req-agent-215-managed-graphify-skill-ownership) owns managed skill preservation: the image defaults upstream auto-refresh off, and bounded Claude/Pi update wrappers enforce that opt-out even when the caller enables refresh. Image-default acceptance is separate from wrapper behavioral proof.

Graphify extraction topology can change without changing the query wire format: authored workspace entry points take precedence, Rust builtins no longer create false hubs, and [Rust tuple/unit-struct constructor edges](https://github.com/Graphify-Labs/graphify/blob/e10df08877f8819a625a1afa38c3297a31fda296/graphify/extract.py#L8587-L8596) become `references` with `context: "constructor"`. Counts and callflow can change on a separately authorized refresh; an upgrade alone does not authorize rebuilding or normalizing stored graphs.

[Graphify 0.9.123](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.123) advances the AST cache schema from 58 to 59. TypeScript, C++, and Bash sources may be re-extracted on the next explicitly authorized refresh. Existing flat semantic cache entries remain readable and new writes are sharded by hash prefix; no cache clearing, manual migration, or graph rebuild is needed to adopt the pin.

[Graphify 0.9.124](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.124) advances the AST cache schema from 59 to 60 and adds extraction for supported GitHub Actions `run:` steps. A separately authorized refresh may change edges or counts; the upgrade itself does not authorize cache clearing or graph rewriting. <!-- @impl: preseed/agents/pi/skills/graphify/references/compatibility.md::Graphify 0.9.124 compatibility -->

[Graphify 0.9.131](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.131) advances the AST cache schema from 67 to 68. The next explicitly authorized refresh may change Objective-C, Kotlin, Java and C++ edges. Do not clear caches or rebuild graphs just to adopt the pin.

[Graphify 0.9.132](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.132) advances the AST cache schema from 68 to 70. The next authorized refresh may re-extract Go, Kotlin, PHP, Python and Markdown. Do not clear caches or rebuild just for the upgrade. See the [compatibility notes](../../preseed/agents/pi/skills/graphify/references/compatibility.md#graphify-09132-compatibility) for query ranking, hub filtering and partial extraction.

[Graphify 0.9.136](https://github.com/Graphify-Labs/graphify/blob/3bd47f0a484eb7639b5ad72045c7544460b64461/graphify/build.py#L1816-L1828) advances the AST cache schema from 70 to 72 across this upgrade. Claude and Pi label application disable pruning of isolated external imports when rendering saved communities on supporting images. Fresh extraction keeps upstream pruning. The optional [history sidecar](../../preseed/agents/pi/skills/graphify/references/compatibility.md#graphify-09136-compatibility) is not part of ordinary refresh or publication.

### Search without graph probes ([REQ-AGENT-091](../../sdd/spec/agents.md#req-agent-091-advanced-session-graph-first-runtime-reminders))

Searches do not inspect graphs or inject reminders. Only requested Graphify tool calls read them.

### Post-clone graph triage ([REQ-AGENT-025](../../sdd/spec/agents.md#req-agent-025-post-clone-graph-triage))

Cloning leaves Graphify idle regardless of graph freshness. A successful checkout can still trigger transcript handover. Neither cloning nor switching a branch grants permission to build, refresh or commit graph artifacts.

### Pi native graphify tools ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify) AC2, AC4; [REQ-AGENT-245](../../sdd/spec/agents.md#req-agent-245-graphify-active-repository-and-fallback))

Graphify deliberately uses first-party native Pi tools rather than routing through Pi's separately installed MCP adapter. Codeflare exposes `graphify_query`, `graphify_path`, and `graphify_explain` through `graphify-native.ts`; the extension shells the same upstream `graphify` CLI used by Claude's MCP server and passes the resolved `--graph` path explicitly.

Pi selects the session checkout before a path hint. A known checkout with no graph cannot inherit an unrelated repository graph. Claude MCP and native Pi use the canonical Vault graph and the current checkout’s `graphify-out/graph.json`. With both present, `scripts/query_graph.py` joins them privately for one query. Otherwise the available graph answers alone. The result is not saved. Startup, discovery, ordinary tools and workspace readiness do not probe graph data.

### Build model choice ([REQ-AGENT-043](../../sdd/spec/agents.md#req-agent-043-graphify-build-mode-dispatch))

The Claude `/graphify` skill and the dedicated Pi graphify skill both dispatch
semantic-extraction subagents for non-code files when the user chooses Full mode.
That includes docs, papers, and images. The [semantic worker handoff](../../sdd/spec/agents.md#req-agent-270-graphify-semantic-worker-handoff) retains post-detection confirmation before dispatch.

The Pi skill deliberately avoids headless semantic extraction for uncached
docs/images:

- Subagents read chunks and write Graphify-schema JSON.
- Graphify's cache helpers persist those chunks, with each write restricted to the current `.graphify_uncached.txt` file set so an out-of-scope model attribution cannot replace another file's cache entry.
- Local Graphify module flows merge, build, cluster, and report output.

Community naming is optional in both Pi and Claude ([REQ-AGENT-127](../../sdd/spec/agents.md#req-agent-127-graph-publication-artifacts-and-optional-labels)). When requested, the active
agent session writes `.graphify_labels.json` and regenerates report/html from the
existing community assignments, never `graphify label` or provider backends. When
skipped, Graphify's official report/html remain publishable and no labels file is
required.

Pi's graph refresh menu offers Architecture graph, Full repo AST-only, Full repo
semantic, and an explicit no-graph option.

- Architecture graph uses the local module-graph script to filter tests, docs,
  generated files, and config noise, then projects Graphify's symbol graph into
  file/module dependencies.
- Full AST initial build uses the local first-build script built from Graphify's
  own modules.
- AST-only refresh uses `safe-graphify-update.sh .` for graph and report only.
  Both wrappers override the inherited visualization limit with zero. Graphify
  may remove `graph.html` during reconciliation.
- Only on explicit request, add `--html` to force a rescan even on unchanged sources and use the configured
  limit (default `100000`). The wrapper does not export callflow.
- Full semantic merge starts from a freshly recreated AST-only baseline and adds
  cached/new semantic chunks without passing those source files as `prune_sources`,
  because Graphify prunes after adding.

Pi's local build/merge wrappers pass the scanned repo root into Graphify's manifest
writer, so `graphify-out/manifest.json` stays portable if a repo is moved or
recloned. Build paths generate `graphify-out/graph.html` and
`graphify-out/callflow.html` locally; labels are applied first only when community
naming was requested. The Codeflare source repository does not persist either HTML
artifact.

Model selection is runtime-specific. Claude Code's graphify skill pins its own reliable extraction model and never escalates to Opus from this workflow. Pi does not name or pin provider-specific models: Pi `Agent` semantic subagents omit a `model` override and inherit whatever model the main Pi session is using unless the user explicitly asks for a different model.

Subagents are dispatched in bounded waves to avoid flooding agent concurrency. Each wave runs in parallel; waves are sequential. Chunk count scales with the size of the non-code corpus.

### Git persistence ([REQ-AGENT-026](../../sdd/spec/agents.md#req-agent-026-knowledge-graph-persistence-via-git))

Graphify repo outputs persist in git when the user can push to the repository.
The Codeflare source repository keeps this durable committed surface:

- `graphify-out/graph.json` — queryable graph data, treated as binary for Git conflicts, without a merge driver
- `graphify-out/GRAPH_REPORT.md` — human-readable graph report
- optional `.graphify_labels.json` when the user requests community naming
- optional `graphify-out/wiki/` if the user requests a wiki export

`graphify-out/graph.html` and `graphify-out/callflow.html` remain regenerable local
views and are ignored here.

The Pi graphify skill mirrors the Claude skill's persistence rule: never
blanket-ignore `graphify-out/`.

Repo ignore rules must ignore only regenerable build outputs:

- `graphify-out/cache/`
- `graphify-out/.chunks/`
- `graphify-out/manifest.json`
- `graphify-out/.graphify_*`
- repository-policy local views such as `graphify-out/graph.html` and `graphify-out/callflow.html`
- root `.graphify_*` intermediates

During `/sdd init`, a graph built for enrichment is still a repo artifact. The
scaffold or same-turn graph commit must include the durable graph files and the
ignore/merge wiring rather than leaving them as local-only files.

<a id="sdd-init-modes"></a>
## SDD Bootstrap Contract

`/sdd init` is the single entry point for bootstrapping SDD on a project. It detects one of three scenarios from project state and dispatches automatically:

- **Greenfield** - empty project. Agent drafts vision / actors / domains / requirements from the user's prose and writes scaffolding.
- **Import** - substantive existing code, no `sdd/` yet; uses a two-output model.
  - Clearly determinable behavior from source, tests, comments, commits, or PRs becomes official REQs in `sdd/{domain}.md`.
  - Unclear behavior becomes triage entries in `sdd/.init-triage.md`.

  Examples include magic numbers, retry policies, ambiguous contracts, and orphan code.
  Each triage entry carries `**Context:**` (file:line, git author, commit refs, related tests/PRs) and a populated `**Recommendation:**`: the best-guess answer with a one-line `**Rationale:**`, up front.
  - Status defaults for CLEAR REQs honour `enforce_tdd`.
  - Import Mode defaults `enforce_tdd: false`; CLEAR REQs whose source implements the AC land as `Status: Implemented` unconditionally.
  - The code-only default avoids demoting everything to `Partial` only because imported code predates REQ-ID test conventions.
  - When `enforce_tdd: false`, each domain file receives a `_Verification: code-only (no automated coverage)._` footnote; per-REQ `Notes:` fields do not carry this signal.
  - Switch to `enforce_tdd: true` manually in `sdd/config.yml` once required non-manual coverage carries REQ-ID references. Legitimate manual verification supports Implemented status without automation or a TDD opt-out; manual markers and procedure links are methods, not passing receipts.
- **Resume** - `sdd/` exists and `sdd/.init-triage.md` has at least one `**Status:** open` item.
  - The agent surfaces one item at a time with refreshed Context.
  - Five decisions are available: `accept`, `correct`, `lost`, `skip`, and `quit`.
  - `accept` uses the recommendation as-is and folds it into a REQ.
  - `correct` takes free-form prose describing purpose and behavior; the agent folds purpose into Intent and behavior into ACs.
  - `lost` requires a one-line Reason and writes no spec.
  - `skip` leaves the item open and writes no spec.
  - Only `accept` and `correct` promote anything into the official spec.

**Interaction flow.** Both Greenfield and Import Mode run as a lean two-confirm
flow. The agent asks one vision question or accepts inline `$ARGUMENTS`, then
drafts the entire spec in memory.

That draft includes actors, domains, design principles, REQs in canonical shape,
CON-* constraints, founding ADRs, and glossary terms. The agent presents the full
draft as one review surface and applies edits in place until the user accepts.
The 10-15-turn one-domain-at-a-time confirmation chain is not used.

**Documentation emission.** Greenfield and Import Mode use the same bundled lane renderer after source discovery selects the applicable canonical lanes and any source-backed first-level project lanes. Architecture and the ADR ledger remain universal; API, Configuration, Deployment, Security, Observability, and Troubleshooting emit only when evidence supports them. The `/sdd init` caller supplies a fresh sibling staging path outside the live documentation tree; the renderer rejects an existing destination, stages only selected files and matching index rows, and removes partial output after a rendering failure. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/documentation.md::Phase 6 — Documentation lane emission and audit (binding) --> <!-- @impl: preseed/agents/claude/skills/sdd-init/references/render-documentation-templates.mjs::renderDocumentationTemplates -->

The agent fills the staged files from verified evidence and promotes them under the existing full-draft acceptance; Import Mode backs up the live tree before the checked replacement and restores it if post-promotion validation fails. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/documentation.md::Phase 6 — Documentation lane emission and audit (binding) --> <!-- @impl: preseed/agents/claude/skills/sdd-init/references/render-documentation-templates.mjs::renderDocumentationTemplates -->

The same templates are the normalization target for `/sdd clean`. Cleanup operates on positively recognized collections and defers when a clause, diagram, link, compatibility fragment, requirement, decision, or source anchor cannot be moved losslessly. Project-specific lanes retain their natural subject structure inside the shared audience, ownership, navigation, evidence, and related-document envelope. Implements [REQ-AGENT-139](../../sdd/spec/agents.md#req-agent-139-optimized-documentation-lane-rendering-and-delivery) and [REQ-AGENT-140](../../sdd/spec/agents.md#req-agent-140-lossless-documentation-lane-cleanup-and-enforcement).

**Enrichment pass.** After the draft is accepted, before any files are written,
three passes run in memory using source and the draft. Only if the user requested Graphify, the following tools can supplement those inputs:

- **Cross-link pass** - `mcp__graphify__get_neighbors` returns every node that shares an edge with a referenced REQ, CON, or concept.
  - Every drafted REQ that names another REQ in its body also gains it in `Dependencies:` as a linked `REQ-X-NNN` heading anchor.
- **ADR-seed pass** - `mcp__graphify__god_nodes(top_n=20)` returns the most-connected nodes (architectural pillars).
  - 3-8 surviving candidates become founding ADRs in `documentation/decisions/README.md` with an index table and per-ADR sections.
  - Candidate types include tech stack, framework, deployment target, auth pattern, data store, and key middleware.
  - Candidates that fail the "What is NOT an ADR" test (no real alternative considered) are dropped.
- **Glossary-seed pass** - `mcp__graphify__query_graph` for concept-tagged nodes (graphify emits these with `source_file: null`); each becomes a one-line glossary entry in `sdd/spec/glossary.md`. Synonym clusters land in `documentation/README.md`'s synonym glossary slot.

Do not prompt for graph creation during enrichment. Record reduced cross-link coverage if the draft heuristic leaves gaps.

**Phase 7a - source-anchor truth-check (CRITICAL gate).** Before scaffold commit, `/sdd init` runs `verify-source-anchors.py` (`skills/sdd-init/references/verify-source-anchors.py`) against every <code>&lt;!-- &#64;impl: &lt;path&gt;::&lt;symbol&gt;[ = &lt;value&gt;] --&gt;</code> anchor in drafted `sdd/**/*.md` and `documentation/**/*.md`.

The verifier resolves each anchor's path on disk, confirms word-bounded symbol presence in source, validates literal value patterns within the symbol's local region, counts malformed `@impl`-shaped comments, and counts unreadable files.

It emits `.verify-anchors.json` with shape `{parsed, resolved, orphaned, drifted, malformed, unreadable, failures, malformed_entries, unreadable_entries, exit_code}`. The three detail arrays carry per-anchor failure context that CQ-SOURCE and Pass 15 consume.

The `[sdd-init]` commit body MUST include this summary line verbatim: `Phase 7a verifier: parsed=N resolved=N orphaned=N drifted=N malformed=N unreadable=N exit_code=0|1`.

A non-zero exit blocks the commit until every failure is fixed in source or escalated to `sdd/spec/.review-queue.md`. Substituting self-attestation, a sampled audit, or a structural sanity check for verifier output is CRITICAL. Named failure modes: `phase-7a-self-attestation`, `phase-7a-incomplete-coverage`, `phase-7a-pipeline-inversion`, `phase-7a-tooling-bypass`, `phase-7a-evidence-missing`.

The next PR-boundary review catches those failures. During `/sdd init`, downstream CQ-SOURCE and Pass 15 consume the Phase 7a JSON rather than re-deriving anchor resolution. Outside initialization, both perform their source-truth checks inline.

**Phase 7b - enumeration-coverage verification (CRITICAL gate).** After Phase 7a and before iterate-to-clean, `/sdd init` runs `verify-enumeration-coverage.py` (`skills/sdd-init/references/verify-enumeration-coverage.py`) as the symmetric counterpart.

Where Phase 7a verifies every claim the agent wrote is anchored, Phase 7b verifies the agent did not silently drop entire source files from the enumeration.

The verifier walks the working tree with `os.walk` in-place pruning for `node_modules`, `dist`, `.git`, `sdd/`, `documentation/`, and similar directories. It identifies load-bearing source files by project-shape-agnostic heuristic: files under `services/`, `handlers/`, `controllers/`, `providers/`, `models/`, `domain/`, `core/`, `commands/`, `usecases/`, or `workers/`, plus files with at least 100 source lines.

Each file's repo-relative path is checked against the `<path>` portion of every `@impl` anchor in the drafted spec/docs and against literal mentions in the layout-appropriate triage queue. Nested layout uses `sdd/spec/.init-triage.md` + `sdd/spec/.review-queue.md`; flat-layout legacy uses `sdd/.init-triage.md` + `sdd/.review-needed.md`.

Output goes to `.phase-7b.json` with shape `{enumerated, accounted, unaccounted, coverage_pct, accounted_via, unaccounted_entries, exit_code}`.

The `[sdd-init]` step-10 commit body MUST include this summary line beside Phase 7a's: `Phase 7b enum verifier: enumerated=N accounted=N unaccounted=N coverage_pct=P exit_code=0|1`.

The two gates close the Validation-Equals-Generation gap: an Import-Mode agent using anchorability as the generation predicate can produce a clean Phase 7a, an empty triage queue, and a spec that elides every ambiguity. Phase 7b detects this.

Failure modes are CRITICAL: `phase-7b-self-attestation`, `phase-7b-incomplete-coverage`, `phase-7b-pipeline-inversion`, `phase-7b-evidence-missing`, `import-mode-narrowed-scope`, `import-mode-empty-triage-implausible` (Phase 4 enumeration-review companion), and `phase-4-enumeration-skipped`.

Per-project waiver: `sdd/spec/.phase-7b-waiver.txt` excludes specific framework-boilerplate files from the coverage check. Use one repo-relative path per line; `#` comments are allowed and entries require a one-line justification.

Phase 7b is advisory for greenfield. `enumerated=0` and `coverage_pct=100.0` are the expected outcome with no source on disk yet, but the commit body line is still required so the audit-trail format stays uniform. Implements [REQ-AGENT-039](../../sdd/spec/agents.md#req-agent-039-sdd-init-phase-7b-enumeration-coverage-verifier-gate) AC7.

**Tool surface compatibility.** Every `/sdd` sub-command (`init`, `edit`, `add`, `clean`, `mode`) works under both Bash and the context-mode MCP tool family (`mcp__context-mode__ctx_execute`, `mcp__context-mode__ctx_batch`, `mcp__context-mode__ctx_search`). Discovery commands that produce more than 20 lines of output (`gh pr list --state all`, `git log --follow`, `npm view <pkg> peerDependencies`, full-tree scans, scaffold-only `npm install --package-lock-only`) route through `ctx_execute`/ `ctx_batch` in context-mode environments and through Bash in plain environments.

While `sdd/.init-triage.md` contains any open items, `sdd/config.yml` carries `transition: true`. The transition gate condition is the conjunction `transition: true` in config AND `**Status:** open` items in the triage file (case-insensitive on `open`); all enforcement layers test both. During transition the entire review pipeline is suspended:

- PR-boundary hooks (`git-push-review-reminder` PostToolUse + `enforce-review-spawn` Stop) short-circuit to no-op so no reviewer spawns on push or PR events
- Manually-invoked review agents (code-reviewer, spec-reviewer, doc-updater) check the same gate and exit no-op with a one-line notice
- `/sdd mode unleashed` is rejected (judgment is required for triage; cannot run blind)

**Resume Mode** is always interactive regardless of `sdd/config.yml`'s `mode` setting. It refuses to start on a dirty working tree (same gate as `/sdd clean`). When `mode: auto` is active, a one-line suspension notice is printed at entry.

**Transition closure.** When the last open item is resolved or marked `lost`, the closure commit:
1. Clears `transition: true` from `sdd/config.yml`
2. Appends a closure entry to `sdd/spec/changes.md` recording totals (accepted / corrected / lost)
3. The agent enters Plan Mode -- the first feature work on the now-real spec is plan-gated

The closure commit leaves `enforce_tdd` unchanged. The user enables it separately after mapping imported requirements to tests that exercise their observable outcomes; a REQ ID in a test name is a locator, not proof of coverage.

Full SDD discipline applies on the next push; autonomous agentic development is unlocked. `sdd/.init-triage.md` is preserved as the audit record. Implements [REQ-AGENT-033](../../sdd/spec/agents.md#req-agent-033-sdd-init-scaffolding-and-canonical-render) (`/sdd init` two-confirm flow + canonical render + review-queue pre-create), [REQ-AGENT-034](../../sdd/spec/agents.md#req-agent-034-sdd-init-enrichment-pass-with-graphify) (enrichment pass), [REQ-AGENT-021](../../sdd/spec/agents.md#req-agent-021-pro-mode-sdd-workflow-preseed-and-tool-surface-portability) AC2 (tool-surface portability), [REQ-AGENT-022](../../sdd/spec/agents.md#req-agent-022-legacy-codebase-import-mode-discovery) (Import Mode discovery), and [REQ-AGENT-045](../../sdd/spec/agents.md#req-agent-045-import-mode-triage-queue-and-transition-state) (triage), [REQ-AGENT-092](../../sdd/spec/agents.md#req-agent-092-import-transition-review-suppression) (transition review suppression), and [REQ-AGENT-093](../../sdd/spec/agents.md#req-agent-093-import-mode-tdd-status-assignment) (status defaults).

**GitHub corpus degradation.** When Import Mode cannot reach GitHub (non-GitHub remote, `gh auth status` failure, rate-limited, air-gapped), discovery falls back to working-tree + git-log evidence only. A one-line notice naming the reason is appended to the `sdd/spec/changes.md` import entry; triage Context fields reference whatever artifact refs are reachable.

### SDD bootstrap acceptance

**Scope:** [scaffolding](../../sdd/spec/agents.md#req-agent-033-sdd-init-scaffolding-and-canonical-render) and [Import-mode status assignment](../../sdd/spec/agents.md#req-agent-093-import-mode-tdd-status-assignment). This is an unexecuted qualification procedure, not a passing result.

**Setup:** Use disposable local repositories without remotes, outside the working project. Record the agent, source revision and resulting files. These checks authorize no deployment, push, credential change or application build. Decline graph creation unless separately authorized.

| Case | Action | Required observation |
|---|---|---|
| Greenfield | In an empty repository, request `/sdd init` for a Worker with a public health response. Supply the vision, request one change to the complete draft, then accept it. | One vision exchange and one full-draft review surface; the requested edit remains in that draft. No scaffold files appear before acceptance. Written requirements use the canonical fields, numbered ACs and separators; `sdd/spec/.review-queue.md` starts with `_Awaiting first finding._`. |
| Live review queue | In a disposable scaffold copy, give one requirement Implemented status and an `@impl: missing.ts::missing` target, then run `/sdd clean` there. | The unresolved source target produces a live queue finding; the scaffold queue is not treated as a completed historical report. |
| [REQ-AGENT-252](../../sdd/spec/agents.md#req-agent-252-sdd-bootstrap-dependency-resolution) | If that scaffold includes a package manifest, inspect the recorded version queries, peer constraints and lockfile operation. | Top-level versions come from current registry evidence; the Cloudflare cohort is compatible. npm lockfile resolution uses `--package-lock-only --ignore-scripts`; no full install, test runner or build occurs. Absence of a generated package manifest is not package-resolution evidence. |
| Import without TDD | In a separate repository containing only `export const twice = n => n * 2;` as application source and no tests or SDD files, request Import Mode with `enforce_tdd: false`. | The clear implemented doubling behavior is derived from source, not invented scaffolding, and is marked Implemented. Record the selected TDD setting with the output. |
| Import with TDD | Repeat that source-only fixture in a fresh repository with `enforce_tdd: true`. | Without REQ-referencing tests, the source-implemented requirement remains Partial; merely finding its implementation cannot promote it. |

**Verify:** Inspect the actual generated documents and operation transcript for every applicable observation. Missing observations are unverified, not passes. Stop on premature writes, fabricated source behavior, wrong status, unresolved generated anchors or prohibited execution; retain the failing output for correction. Keep final Plan Mode entry separate from permission to implement the proposed application.

#### Workflow artifact identities

Keep exact spellings here while requirements state observable outcomes. Resolve root/nested paths through the existing layout owner; flat compatibility shorthand does not authorize a second output tree.

| Contract | Owned artifact/interface detail |
|---|---|
| [REQ-AGENT-022](../../sdd/spec/agents.md#req-agent-022-legacy-codebase-import-mode-discovery) AC1/AC6 | Domain requirements use `sdd/{domain}.md` in flat layout and its nested equivalent; unresolved import items use `.init-triage.md`. Unavailable-GitHub notices also go in the import `sdd/changes.md` entry or its resolved nested owner. |
| [REQ-AGENT-033](../../sdd/spec/agents.md#req-agent-033-sdd-init-scaffolding-and-canonical-render) AC5 | Nested verification uses `sdd/spec/.review-queue.md` and its `_Awaiting first finding._` scaffold placeholder. This is the verification queue, not a documentation coverage placeholder. |
| [REQ-AGENT-034](../../sdd/spec/agents.md#req-agent-034-sdd-init-enrichment-pass-with-graphify) AC4/AC5 | The nested glossary is `sdd/spec/glossary.md`; graph input is `graphify-out/graph.json`. Claude's `mcp__graphify__*` recipes map `get_neighbors` to cross-links, `god_nodes` to ADR seeds, `query_graph` to glossary concepts and `shortest_path` to dependency validation; Pi uses its native Graphify owner. |
| [REQ-AGENT-035](../../sdd/spec/agents.md#req-agent-035-sdd-init-phase-7a-source-anchor-verifier-gate) AC5 | The verifier JSON `exit_code` gates commit; escalation goes to the resolved verification queue, `sdd/spec/.review-queue.md` in nested layout. |
| [REQ-AGENT-036](../../sdd/spec/agents.md#req-agent-036-pr-boundary-review-trigger-conditions) AC5 | Only open `.init-triage.md` items plus active transition suppress review in root/nested layouts; ordinary review queues are not transition state. |
| [REQ-AGENT-037](../../sdd/spec/agents.md#req-agent-037-sdd-clean-rescue-and-autonomy-modes) AC1 | Autonomy comes from `sdd/spec/config.yml` in nested layout or `sdd/config.yml` in flat legacy layout. |
| [REQ-AGENT-038](../../sdd/spec/agents.md#req-agent-038-resume-mode-drain-workflow) AC1/AC5 | Existing `sdd/` plus open `sdd/.init-triage.md` identifies Resume in flat shorthand; resolve the selected layout. Resume ignores configured `mode` and remains interactive with a clean working tree. |
| [REQ-AGENT-092](../../sdd/spec/agents.md#req-agent-092-import-transition-review-suppression) AC1 | `.init-triage.md` is import transition work; `.review-queue.md` and legacy `.review-needed.md` are ordinary verification work, never suppression authorities. |
| [REQ-AGENT-048](../../sdd/spec/agents.md#req-agent-048-audit-accumulator-surfaces) AC1 | `documentation/.doc-coverage.md` is the optional root-owned substantive coverage artifact; the applicable commit body remains an alternative. Neither is a scaffold-time empty coverage file. |

#### Agent workflow extensions to SDD bootstrap acceptance

Extend the existing SDD bootstrap acceptance cases, using its disposable-repository setup and stop conditions. Use shipped workflow/validator paths already named in the current requirement; do not create another enforcement implementation, test project or harness. The original no-premature-write, no-install/build/test and graph-consent boundaries remain in effect. Any pushing case requires an explicitly approved disposable remote, otherwise only its local observations can be made.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-021](../../sdd/spec/agents.md#req-agent-021-pro-mode-sdd-workflow-preseed-and-tool-surface-portability) | Use the existing SDD bootstrap acceptance disposable repositories; inspect advanced delivery of SDD/vault/CI owners, then exercise init, edit, add, clean and mode with context-mode disabled. Inspect native discovery, graph and planning names. Decline graph creation unless separately authorized. | Advanced SDD owners are delivered without duplicate Pi ambient rules. All five subcommands work with native tools and optional context-mode. |
| [REQ-AGENT-257](../../sdd/spec/agents.md#req-agent-257-native-sdd-dispatch-and-execution-ownership) | In the same disposable SDD acceptance fixtures, include an absent-SDD case and hard-gate refusal. For init and clean inspect root-only mutation and the specification-before-documentation order. | Hard gates precede command dispatch; the root performs spec enforcement before doc enforcement without PR-reviewer delegation. |
| [REQ-AGENT-022](../../sdd/spec/agents.md#req-agent-022-legacy-codebase-import-mode-discovery) | In an authorized disposable Import repository with known README/config/source/test/ADR and commit/tag evidence, request /sdd init; compare clear requirements and unclear triage entries with those inputs. If an already-authorized GitHub corpus exists, follow one issue/PR/comment/release/wiki backward-reference chain; separately inspect the unavailable-corpus notice and working-tree/history fallback without inventing inaccessible evidence. | Clear history-backed behavior becomes requirements and ambiguity becomes triage in the same import. All named reachable sources and backward links are considered; unavailable GitHub sources produce a reason notice and local/history fallback, not invented evidence. |
| [REQ-AGENT-034](../../sdd/spec/agents.md#req-agent-034-sdd-init-enrichment-pass-with-graphify) | Accept a cross-referenced SDD draft with technology alternatives and glossary nouns. Compare enrichment with and without an explicit Graphify request before any file writes. | One pass links dependencies, seeds 3–8 substantive decisions and defines glossary terms. Without requested graph evidence, use the draft heuristic and note reduced coverage without a build offer. |
| [REQ-AGENT-035](../../sdd/spec/agents.md#req-agent-035-sdd-init-phase-7a-source-anchor-verifier-gate) | Use an approved disposable fixture with valid, orphaned, literal-drifted, malformed and unreadable spec/doc anchors. Run the shipped Phase 7a verifier; inspect complete JSON counts/details, exit code, audit summary, gate ordering, blocked commits and downstream init-time consumption. Do not commit or repair this repository. | Complete Phase7a JSON includes resolution/drift/malformed/unreadable details and exact summary; gate ordering precedes spec/doc enforcement. Nonzero failures block commit absent correction/escalation, and downstream truth passes during `/sdd init` consume the report rather than self-attestation; steady-state checks run inline. |
| [REQ-AGENT-037](../../sdd/spec/agents.md#req-agent-037-sdd-clean-rescue-and-autonomy-modes) | Use disposable branches and, for push behavior, an explicitly authorized disposable remote. Exercise interactive/auto/unleashed shape repair and unleashed with enforce_tdd false. Inspect confirmation/refusal, root-only spec-then-doc order, lossless judgment, recoverable per-category commits and checked-out-branch delivery. Local dry review cannot prove remote push behavior. | Interactive/auto/unleashed preserve current-branch ownership and their confirmation/fix semantics. Unleashed refuses TDD-off; judgment remains lossless and commits per category remain recoverable. Approved successful auto/unleashed delivery reaches the checked-out remote branch without a new branch/PR. |
| [REQ-AGENT-039](../../sdd/spec/agents.md#req-agent-039-sdd-init-phase-7b-enumeration-coverage-verifier-gate) | Run the shipped Phase 7b verifier on an approved disposable fixture: anchored load-bearing, triage-accounted and unaccounted files, plus justified boilerplate waiver. Inspect zero-source greenfield output, enumeration/accounting/coverage/detail JSON, Phase 7a→7b→iterate order and standard audit line. Unaccounted source plus empty Import triage must fail. | Phase7b follows Phase7a before iteration, accounts every load-bearing file and emits complete JSON plus exact audit line. Empty Import triage with unaccounted source is critical; justified boilerplate waiver and zero-source advisory case remain distinct. |
| [REQ-AGENT-045](../../sdd/spec/agents.md#req-agent-045-import-mode-triage-queue-and-transition-state) | Review Import triage entries with missing, placeholder and specific Context/Recommendation/Rationale through the shipped validator in an approved disposable fixture; inspect rejection versus acceptance output. Resolve a separate entry as lost and inspect its one-line Reason without promoting it into a requirement. | Specific Context/Recommendation/Rationale entries pass; missing/placeholder/generic entries fail before commit. Lost entries retain a one-line Reason and do not become requirements. |
| [REQ-AGENT-047](../../sdd/spec/agents.md#req-agent-047-resume-mode-closure-and-review-pipeline-gate) | In an approved disposable Resume fixture containing accepted/corrected and lost items, resolve the last open item. Compare transition/enforce_tdd before/after, closure totals and retained triage. For boundary suppression, compare existing authorized open/closed observations under [REQ-AGENT-092](../../sdd/spec/agents.md#req-agent-092-import-transition-review-suppression); do not push to manufacture a review event. | Closing the last open item clears transition, records resolved/lost totals, preserves enforce_tdd and retains triage history. The separate boundary check verifies suppression only during open transition. |
| [REQ-AGENT-094](../../sdd/spec/agents.md#req-agent-094-per-ac-test-evidence-supports-multiple-anchors) | In an approved disposable spec fixture put one resolving and one orphaned test anchor on the same AC, then use the existing specification-enforcement workflow. Inspect valid coverage plus spec-test-anchor-orphaned for the bad anchor; ensure named-block and behavioral-quality checks still apply rather than counting both as coverage. | The resolving block supplies coverage while the second orphan still emits spec-test-anchor-orphaned; multiple anchors are valid but file/block/behavior quality checks remain independent. |
| [REQ-AGENT-139](../../sdd/spec/agents.md#req-agent-139-optimized-documentation-lane-rendering-and-delivery) | Inspect bundled lane templates/manifest delivery; use the existing disposable SDD bootstrap staging workflow for selected/unselected lanes. Exercise existing-path/symlink-stage refusal and an already-approved rendering/promotion failure. Require no partial staging and restored live docs from sibling backup. Never invent production failures or a renderer harness. | Selected templates/lanes/index only are emitted and delivered through canonical manifests. Occupied/symlink staging refuses; render failures remove partial output and failed promotion restores existing live docs from backup. |
| [REQ-AGENT-140](../../sdd/spec/agents.md#req-agent-140-lossless-documentation-lane-cleanup-and-enforcement) | Extend the disposable clean fixture with mixed-shape recognized collections: clause/link/diagram/compatibility fragment/REQ/ADR/source anchor, unrelated headings/tables and legacy Action/Verify aliases. Run existing cleanup only there; compare preserved bytes or unchanged deferral, lane envelope and checker content neutrality. No load-bearing information may disappear to meet shape. | Every protected clause/link/diagram/fragment/REQ/ADR/source anchor survives normalization or the collection defers unchanged. Recognized records/legacy aliases are checked, unrelated tables/headings are not normalized, checker stays product-neutral and project-lane envelope survives. |
| [REQ-AGENT-142](../../sdd/spec/agents.md#req-agent-142-unambiguous-documentation-decision-history) | Use a disposable decision ledger with active, fully superseded, partially superseded and merged/reclassified records; inspect rendered index/section links and run the existing shape workflow there. Compare retained historical body, both struck ID/Decision cells only for fully superseded, explicit partial replacement/successor, and Redirect anchor destination/status for redirects. | ADR index/sections join bidirectionally. Fully superseded bodies remain substantive and both linked ID/Decision cells are struck; partial rows stay unstruck with replaced clause/successor. Merged/reclassified status uses Redirect anchor and links destination. |
| [REQ-AGENT-146](../../sdd/spec/agents.md#req-agent-146-self-contained-adr-decision-index-summaries) | Read the ADR index contract/template and use a disposable ledger with supported and unsupported summaries, historical successors/partial replacements/redirects and mismatched states. Inspect single-line five-cell rows and checker-normalized lengths (Decision <=90, Summary 40–180), named-subject sentence and semantic support of driver/consequence/tradeoff. Review unsupported rationale as adr-index-summary-semantic-gap; keywords alone cannot pass. | Single-line rows contain ID/Decision/Summary/Category/State, lengths follow 90 and 40–180 checker-normalized limits; normalization retains single-emphasis delimiters rather than measuring full rendering and summaries are named-subject supported sentences. Unsupported rationale is reported semantically; historical successor/replacement/redirect and index/section states agree across init/enforcement contracts. |
| [REQ-AGENT-143](../../sdd/spec/agents.md#req-agent-143-resolvable-documentation-evidence-references) | Open each Security verification/source-map ADR/REQ/CON/domain reference in a disposable documentation fixture and inspect exact destination section/file. Use the existing shape workflow to compare linked IDs with bare identifiers or unexplained SDD labels; no source-body or runtime project is needed for link usability review. | ADR/REQ/CON references resolve directly to exact anchors and domain references name exact files, not bare IDs or unexplained SDD labels. |

<a id="troubleshooting"></a>
## Failure Diagnosis and Recovery

### Common Issues

Symptom-led hook diagnosis, corrections and verification belong to [Troubleshooting](troubleshooting.md#preseed-common-issues). Manifest, mode, compiler and delivery ownership remain in this lane.

<a id="resetting-review-spawn-checkpoints"></a>
<a id="review-completion-prompt-or-fix-is-missing"></a>
### Review completion prompt or Remediation is missing

See [Troubleshooting: review completion prompt or Remediation is missing](troubleshooting.md#review-completion-prompt-or-fix-is-missing). Interrupted/reloaded rounds are not recovered by delayed notifications: use a fresh supported exposure of the current exact identity. Completion requires terminal reviewer evidence from the current round, terminal exact-head CI when required, and canonical mutation-free triage. Local Pi can save the marker and deliver Remediation at the next turn without waiting for Todo Loop to stop. This does not change remote Review or Todo Loop. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> Do not recreate legacy checkpoint files.

## Image-Baked Delivery Alias

In addition to seeding the agent config into R2 at session start, the container image **bakes** the same seed as an on-disk file tree so a [Governed Mode](configuration.md#governed-mode-r2-sse-c-disable) container can avoid re-downloading it every boot ([REQ-STOR-256 AC1–2](../../sdd/spec/storage.md#req-stor-256-image-seed-relay-cache-reuse-and-prewarm-priority), [AD90](../decisions/README.md#ad90-governed-mode-preseed-bake--checksum-delta-initial-sync)).

- **Build (in-image).** The Dockerfile runs `scripts/materialize-agent-seed.mjs` against the committed, freshness-enforced `src/lib/agent-seed.generated.ts`.
  - It writes `getConfigsForMode('default'/'advanced', false)` to `/opt/codeflare/agent-seed-bake/<mode>/<key>`.
  - For the same generated payload, mode and selected-agent projection, the baked tree is **byte-identical** to its baked R2 projection. Independently published signed managed content is not required to equal that fallback.
  - That byte identity is the precondition for the checksum skip and is guarded by the `agent-seed-bake` byte-identity test.
  - The tier-gated context-mode subtree is excluded because it delta-syncs from R2.
  - Generating in-image needs no host build ordering and cannot drift from the seed.
- **Runtime (inactive managed curation, Governed Mode only).** Before the initial R2 sync, `entrypoint.sh::lay_down_agent_seed_preseed` copies the mode's baked tree into the user home.
  - The copy mirrors the R2 key layout but lays down only deployment-selected agent roots. Active managed curation skips the bake; post-restore relay restores only declared image-owned companions, preserving release-owned bytes.
  - It also `chmod +x`'s the hooks.
  - The initial sync then compares by `--checksum`, using MD5 ETags available only when SSE-C is off.
  - Unchanged seed files are skipped and only user deltas transfer.
- **Gated.** Lay-down requires inactive managed curation and `R2_SSE_DISABLED=true`; the separate initial-sync `--checksum` gate requires `R2_SSE_DISABLED=true`. Selected-agent roots further bound lay-down.
  - Under SSE-C, no bake is laid down and initial restore uses rclone's size plus modification-time comparison because opaque ETags cannot support `--checksum`.
  - The prior `--size-only` comparison was removed because it retained stale local bytes for same-size release changes.
  - Avoiding the bake under SSE-C also prevents it from overwriting an in-container edit. <!-- @impl: entrypoint.sh::initial_sync_from_r2 --> <!-- @impl: entrypoint.sh::lay_down_agent_seed_preseed -->

---

## Managed-agent qualification

These methods define observations, not execution evidence. Record exact revision/image/seed/mode and redacted outcomes; absent prerequisites remain blocked. Supplemental tests do not replace marked manual criteria. Protected access, state changes, inference, graph work and publication need separate current authorization with existing disposable resources. Never replay uncertain operations or expose secrets. Static guidance review proves neither deterministic obedience nor deployed behavior; CI/image/publication/deployment gates remain separately owned.

### Agent settings and seed acceptance

Manual observation is primary for [REQ-AGENT-008](../../sdd/spec/agents.md#req-agent-008-preseed-deployed-to-container-on-start) AC1/2. The existing missing-only seed fixture supplements AC1: its inspected written/skipped results and HEAD/PUT requests do not establish first-bucket delivery or startup ordering. <!-- @test: src/__tests__/lib/r2-seed.test.ts (seeds only missing agent configs when overwrite=false) --> Source selects current-mode documents and defaults to nonoverwrite; startup awaits restore before post-restore configuration and required managed completion. <!-- @impl: src/lib/r2-seed.ts::seedAgentConfigs --> <!-- @impl: entrypoint.sh::run_initial_r2_restore --> <!-- @impl: entrypoint.sh::run_managed_curation_startup --> Keep the two existing manual cases below; none was executed by authoring these links.

Use separately authorized disposable owners/objects and the existing Settings/session/reseed paths. Record redacted before/after state and preserve unrelated user files. New UI, billing events, credentials, data clearing, cross-owner probes and live protected infrastructure are not authorized by this procedure. A missing approved failure observation is unverified, not permission to inject a production failure.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-002](../../sdd/spec/agents.md#req-agent-002-agent-selection-at-session-creation) | In an authorized disposable account, create consecutive sessions with different available agent types, reopen each record and the next creation dialog, and inspect the stored identity and last-explicit-choice highlight without starting an unavailable agent. Include a creation with no explicit choice. | Reopened sessions retain their selected type. The next dialog highlights the last explicitly selected available agent without selecting it automatically; implicit creation does not replace that preference. |
| [REQ-AGENT-004](../../sdd/spec/agents.md#req-agent-004-two-session-modes-standard-and-pro) | With an authorized disposable owner, inspect unset and persisted preferences in both Settings modes. | Unset preferences remain absent; Settings selection persists. |
| [REQ-AGENT-249](../../sdd/spec/agents.md#req-agent-249-session-mode-seed-reconciliation) | With an authorized disposable owner, inspect delivered paths after Recreate, bucket creation, Settings changes and already-authorized payment upgrade/downgrade/termination. Preserve an unrelated sentinel; inspect existing webhook, unmanaged and managed reconciliation-failure evidence separately. Do not manufacture billing events or failures. | Named triggers apply selected mode, preserve unrelated files, and keep webhook/unmanaged Settings failures nonfatal. Managed Settings returns the original error. Non-conflict failures attempt preference restoration, preserving repair targets; rollback failures are logged, not successful. Conflicts preserve newer preferences without publishing stale applied state. |
| [REQ-AGENT-008 AC1](../../sdd/spec/agents.md#req-agent-008-preseed-deployed-to-container-on-start) | For a separately authorized disposable first-bucket creation, prearrange a harmless existing sentinel object and inspect before/after object inventories: only missing current-mode managed entries may be added; existing bytes and unrelated objects must survive. No bucket creation is authorized by this draft. | First seeding adds only missing current-mode managed objects; preexisting objects retain exact bytes and no object disappears. An empty baseline alone cannot establish the nonoverwrite branch. |
| [REQ-AGENT-008 AC2](../../sdd/spec/agents.md#req-agent-008-preseed-deployed-to-container-on-start) | Inspect existing initial-sync/startup logs and nonsecret managed-file presence for an authorized disposable session. For timeout, require an existing failure receipt; do not force outages or change credentials. | Successful restore precedes agent launch. An observed timeout ends the bounded wait without bypassing required managed startup checks. Missing branch evidence remains unverified, not a passing result. |
| [REQ-AGENT-010](../../sdd/spec/agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token) | In an authorized disposable account with test deploy credentials, make one authorized `DELETE /api/deploy-keys` request, then read the normal masked `GET /api/deploy-keys` response to confirm both credential slots are absent (`null`); do not clear real credentials. | One authorized DELETE removes both stored deploy credential slots; the subsequent masked GET shows neither remains. The current Settings OAuth cards have per-provider Disconnect, not a single clear-all control. |
| [REQ-AGENT-011](../../sdd/spec/agents.md#req-agent-011-agent-skills--rules-manually-recreatable-from-settings) | For an authorized disposable owner, record managed paths, unrelated user bytes and storage statistics. Invoke Recreate in each mode; check desired-path replacement, inactive-managed-path removal, preserved user bytes and fresh statistics. Probe a fourth request within one minute only with separate approval; never erase production settings. | Recreate rewrites desired managed paths and removes inactive managed paths while unrelated user bytes survive. The fourth request inside one minute is limited, and subsequent statistics reflect invalidated/recomputed cache rather than stale values. |
| [REQ-AGENT-012](../../sdd/spec/agents.md#req-agent-012-fast-cli-start-configurable) | Open Settings session defaults in an authorized account, toggle Fast Start, reload the view and inspect the saved value; restore the baseline only with authorization. Confirm this is the session preference, not a model-tier control. | The Settings session-defaults Fast Start toggle reflects the selected persisted preference after reload. |
| [REQ-AGENT-018](../../sdd/spec/agents.md#req-agent-018-push--deploy-credential-management-ui) | With separately authorized OAuth configuration, verify each mode shows only configured Cloudflare; GitHub stays on the dashboard. Authorize the owner, choose an accessible account and start a disposable session. Perform an approved harmless API read, disconnect only that owner, repeat; inspect redacted outcomes, never secrets. | Configuration alone offers Connect, not a connected grant. The authorized owner read succeeds within its permissions; disconnect prevents further managed owner access without affecting another owner or administrator Browser Run. |
| [REQ-AGENT-019](../../sdd/spec/agents.md#req-agent-019-branded-settings-ui) | Open the existing Settings UI, open Integrations, check [accent preferences](terminal-and-ide.md#check-accent-preferences), and inspect Session controls; verify mode and sleep-timeout controls are there and agent type remains on session creation. This is qualitative UI observation, not a new UI implementation or screenshot harness. | Only deployment connections appear in Integrations; accent choice is available; Session has mode/sleep controls, while agent selection stays on session creation. |
| [REQ-AGENT-029](../../sdd/spec/agents.md#req-agent-029-deploy-credential-propagation-to-container) | In separately authorized fresh disposable containers with and without a GitHub credential, inspect git credential-helper configuration and an approved read-only HTTPS access result without retrieving the helper's secret. Confirm absence in the credentialless case and do not print helper credential output. | Credentialed startup configures authenticated HTTPS Git; credentialless startup does not install the credential helper. No secret value is printed. |
| [REQ-AGENT-032](../../sdd/spec/agents.md#req-agent-032-starter-documentation-manually-recreatable-from-settings) | For an authorized disposable Getting Started reseed, record storage statistics, perform the existing tutorial recreate action once, and reopen statistics; compare the changed seeded objects with the invalidated/recomputed cache rather than assuming an HTTP success proves invalidation. | After tutorial reseeding, storage statistics are recomputed from current objects rather than returned from the old cache. |
| [REQ-AGENT-049](../../sdd/spec/agents.md#req-agent-049-auto-upgrade-preseed-on-release) | Compare existing sorted compiled payload keys/bytes with their recorded content hash, then inspect an already-authorized successful manual/automatic reconciliation's persisted applied identity and the next dashboard upgrade-decision response. Repeat identity comparisons for missing/outdated stored identity and Enterprise inputs without manufacturing releases. | Content hash is deterministic over sorted managed documents; successful reconcile stores the applied identity. Dashboard upgrade decisions compare stored identity/mode with current desired environment, including missing/stale identity and Enterprise inputs. |

### Beginner ship workflow

`ship` handles new projects and requested releases. For a new build it starts before design or code. Existing work uses Ship only when delivery is requested, reusing its stack, design direction and release setup. Both modes receive the same guide. See [REQ-AGENT-295](../../sdd/spec/agents.md#req-agent-295-guided-first-project-delivery). <!-- @impl: preseed/agents/claude/manifest.json::skills/ship/SKILL.md -->

Compare the previous and revised guides using the same tabletop examples in both modes. Check the first action, next action after each reply or failure, and final delivery receipts. Do not create repositories, handle real credentials, or deploy for this inspection.

| Example | Required observation |
|---|---|
| “I want to make a website”; name and brief are incomplete | Load Ship before design or code. Ask only unresolved questions with a recommendation for each. Include private GitHub plus a live site as the recommended delivery choice; keep local-only, GitHub-only and website-only distinct. Offer custom naming and infer a name if omitted. Cancellation is not approval. |
| “Ask questions and take tasks. Do not build.” | Start Ship first. Get the actual subject and visitor action. Finish relevant delivery choices before closing discovery. A graph request or automatic continuation must not start drafting. On explicit approval, reuse the decisions. |
| Public website, private source, updates on main, missing provider grant | Explain the missing step once. Track [automatic updates](../../sdd/spec/agents.md#req-agent-358-automatic-website-update-verification) separately from the first release. Verify the connection, branch, trigger and resulting live revision before closing automation. Check the final phone and desktop layout, keyboard access and actual contact destination. |
| Local-only demo or source-only delivery | Skip hosting and domain questions. Do not create a repository for a local demo. |
| The structured questionnaire is unavailable | Offer the same choices and recommendations in chat. Wait for explicit approval before any protected action. |
| The user approves both destinations, then says “not needed for now” about contact details | Defer contact details only. Keep the agreed delivery scope, complete checks, verify the private GitHub push, then deploy to the approved address. Acknowledgment is not a stop. An explicit pause, prototype-only request, or cancellation is honored. |
| Enterprise shell zone lookup fails or Wrangler cannot run for a static-only Workers site | Check approved managed tools for the same operation before escalating. Do not retry a confirmed denial through another route. If an approved tool supports upload, choose Workers Static Assets from the dedicated public directory, not a substitute Worker. |
| Read access works; the CLI is blocked or a deploy result is uncertain | Look for a supported upload and hostname path for the same account and product. Before repeating an uncertain write, read back the exact resource. Continue independent authorized work. If no supported path works, name the failed operation, completed work, and the one action needed to proceed. |
| Add an account settings screen to an existing app and release it | Inspect the affected flows, route visual work through `design`, and preserve the incumbent direction. Use Impeccable for bounded finishing when available. Use existing checks and release setup. |
| Add a backend integration to an existing app without releasing it | Follow the repository workflow. No Ship questionnaire, visual specialist, or publication. |
| Redeploy an existing site | Reuse the configured target and checks. Do not restart discovery or design, create a repository, or widen the audience. |
| GitHub confirms the name is taken | The guide selects another slug without asking or touching the existing repo, verifies the new repo is private before pushing, and includes a README with real features and commands. An ambiguous error is not a name collision. |
| A new interface versus a backend-only task | Interface work follows Codeflare design routing, uses the applicable design system, and checks the result with Impeccable when available. Backend-only work skips design. Unavailable tools or rendering are reported, not claimed as passed. |
| A Cloudflare website with two eligible domains, or a denied zone read | The questionnaire uses the connected account's active zones, recommends a real domain and free subdomain, and shows the exact hostname. A failed read is not an empty list, and no alternate target is chosen silently. |
| Pi automatically selects the first domain without a recommendation | Keep that domain, label the choice automatic and continue to the subdomain check without asking for the domain again. The domain choice alone does not authorize deployment or DNS changes. |
| An approved free hostname versus an occupied hostname | The configured deployment attaches only the approved free hostname; the occupied hostname remains untouched. Verification checks the chosen domain over HTTPS, not a preview. |
| A GitHub-only request versus an authorized deployment | GitHub-only work stops after verifying the remote commit. Deployment defaults to the connected Cloudflare integration, without creating an Actions workflow or deployment secret. Verify the intended revision at the live URL. |
| A request for GitHub Actions deployment without verified CI credentials | The questionnaire asks whether the user has a scoped Cloudflare deployment token, not for its value. If they lack one or are unsure, recommend direct deployment. Use Actions secrets only for the requested workflow and never copy managed placeholders. |

### Managed workflow and policy inspection

Read delivered guidance and its owning source, then manually review the named examples or existing output transcripts. Wording, copy, editorial judgment and policy contracts remain manual; this procedure does not demand a runtime harness for them. Instructions are not guarantees of deterministic agent obedience. Actual guard outcomes need existing boundary receipts or separately approved safe observations.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-240 AC7](../../sdd/spec/agents.md#req-agent-240-selected-cloudflare-oauth-account-startup-hint) | Compare the delivered deploy-credentials skill with its [Cloudflare account guidance](../../preseed/agents/claude/skills/deploy-credentials/SKILL.md#cloudflare-account-purpose). Inspect the instructions without executing the example. | Guidance separates Browser Run from owner OAuth, treats the potentially stale hint as metadata rather than authority, honors explicit targets, directs managed account discovery when uncertain, and scopes Wrangler overrides to one command. |
| [REQ-AGENT-212](../../sdd/spec/agents.md#req-agent-212-canonical-pull-request-history-record) | Read the PR authoring reference's Prepare, Canonical shape, Links and traceability, Verification, Completion checklist and Review record sections; compare an existing draft PR body with those roles. Do not create or edit a PR. | Draft body roles remain ordered; traceability links explain relationships; evidence distinguishes exact heads, modalities and pending limits; review stays last. |
| [REQ-AGENT-242](../../sdd/spec/agents.md#req-agent-242-pr-authoring-reference-delivery) | Compare existing default and advanced compiled inventories and the relative reference in native Pi and canonical PR-workflow skills. | Both modes deliver the canonical reference to every supported skill runtime. Native Pi and canonical workflows reference it at the same relative path. |
| [REQ-AGENT-024](../../sdd/spec/agents.md#req-agent-024-advanced-session-mode-graph-first-discipline) | Compare existing advanced transcripts for ordinary searches and explicitly requested graph queries. Include a conflict between source and graph evidence. | Ordinary searches never trigger Graphify. Requested queries use existing graphs only; Pi activates native tools through capability. Current source wins conflicts. |
| [REQ-AGENT-048](../../sdd/spec/agents.md#req-agent-048-audit-accumulator-surfaces) | Read doc-enforce's output contract and sdd-clean's audit contract; inspect existing root-persisted coverage output or relevant commit bodies and confirm report-only doc-updater, lazy substantive retention and no scaffold placeholder/audit dotfile. Use Git history receipts rather than adding a new execution-report file. | Only root retains substantive coverage when needed; no scaffold placeholder is created. Clean audits are recoverable from per-category Git commit bodies (`git log --grep='\[sdd-clean\]'`), not a new audit dotfile. |
| [REQ-AGENT-051](../../sdd/spec/agents.md#req-agent-051-pi-debug-deploy-and-brainstorm-commands) | Inspect the advanced Pi native command registrations and injected debug/deploy/brainstorm workflow bodies, including appended user input; compare default inventory absence. Review debug root-cause/3-Fix ordering, deploy push/CI/live-URL roles and brainstorm options/tradeoffs/recommendation without invoking /deploy or running any service. | Advanced-only native commands inject their own workflow plus user input: debug establishes root cause before fixes/3-Fix escalation; deploy confirms the commit and target before the first write, requires explicit Production authorization, stops at eligible PR review boundaries, and verifies the live URL. Approved non-PR paths may qualify inline when dispatch pins the authorized commit and the checks pass before deployment steps; cancellation is limited to authorized superseded runs; brainstorm yields options/tradeoffs/recommendation. No command depends on a nonexistent skill file. |
| [REQ-AGENT-231](../../sdd/spec/agents.md#req-agent-231-pi-commit-attribution-guard) | Inspect existing authorized Pi guard reject/allow receipts for Git commit/merge/tag/notes and gh PR/issue/release with global options, genuine signatures including brain/ChatGPT, and a bare-Claude path such as `preseed/agents/claude/`. Do not mutate GitHub or consume a local-build bypass. | The guard rejects genuine attribution across the expanded Git/gh command families/global options, including its deliberate brain/ChatGPT superset, while bare Claude paths remain allowed. Rejection/allowance must come from the real guard boundary, not a real remote mutation. |
| [REQ-AGENT-193](../../sdd/spec/agents.md#req-agent-193-orthogonal-frontend-specialist-boundaries) | Read frontend-components, engineering-constitution, component-system and operational references and generated Copilot fallback. Review one isolated one-off/shared-state extraction proposal for ownership, coupling, state, and platform design boundaries. | Extraction follows ownership/state/coupling/reuse/maintenance evidence, not repetition count. Direction remains with the selected platform owner. No generic frontend-patterns policy or unavailable Copilot skill invocation appears. |
| [REQ-AGENT-195](../../sdd/spec/agents.md#req-agent-195-portable-humanize-writing-guidance) | Review a consequential proposal rewrite and a source-only debugging request in separate contexts; with no detector/network tool available, revise source material with deliberately missing facts and compare every factual addition with the input. Inspect the broad tour's Humanize guidance for no detector-evasion guarantee; subjective writing quality stays editorial. | Editorial work activates Humanize while unrelated technical work does not. The reviewed rewrite uses no detector/service/script and invents no facts/anecdotes/attributions; the capability tour gives no detector-evasion promise. |
| [REQ-AGENT-201](../../sdd/spec/agents.md#req-agent-201-ambient-cloudflare-environment-routing) | Review the projected cloudflare-environment rule using a preference-free project request and explicit incumbent-platform request; inspect Cloudflare-stack loading before architecture choice, local-GUI refusal versus authorized Browser Run, HTTPS/noreply Git identity, safe secret piping and honest alternatives. Do not launch a GUI, create credentials or run deployment. | Delivered guidance defaults preference-free work to Cloudflare/stack-first, preserves explicit context, GUI restrictions versus authorized Browser Run, HTTPS/noreply Git identity, safe secret piping/noncommitment and honest safe alternatives. |
| [REQ-AGENT-202](../../sdd/spec/agents.md#req-agent-202-ambient-cloudflare-workers-routing) | Review the Cloudflare Workers routing projections alongside a scoped API/config choice example: identify official-document retrieval, repository-pinned tooling/approved path and unchanged compatibility settings unless required and documented. This checks delivered guidance, not a new SDK/tool execution. | Delivered Workers guidance retrieves current official API/config evidence, uses pinned tools through approved paths and changes compatibility settings only for required, documented work. |
| [REQ-AGENT-203](../../sdd/spec/agents.md#req-agent-203-ambient-memory-and-vault-routing) | Read memory rule projections and compare explicit recall, Vault and unrelated task examples: identify their owning routes, absence of ambient capture/extraction dispatch and absence of a compulsory unrelated graph query. Do not trigger capture or graph mutation. | Explicit memory/Vault requests reach their existing owners; unrelated work does not require a graph query and the ambient rule does not duplicate runtime capture/extraction dispatch. |
| [REQ-AGENT-204](../../sdd/spec/agents.md#req-agent-204-ambient-enforcement-routing) | Read spec/documentation/test/note route projections in both relevant modes and trace the referenced enforcing owners. Inspect root clean order and parallel-boundary documentation lane policy without launching reviewers or enforcement; verify detailed mechanics remain with owners rather than duplicated ambiently. | Spec/docs/tests/notes retain enforcing routes, boundary doc review joins the other lanes, and root clean orders spec before doc checks. Ambient rules do not replace the detailed owners. |
| [REQ-AGENT-065](../../sdd/spec/agents.md#req-agent-065-engineering-constitution-preseeded-to-all-agents) and [REQ-AGENT-264](../../sdd/spec/agents.md#req-agent-264-engineering-behavioral-evidence-and-sdd-traceability) | Read the engineering constitution in both compiled modes for every supported runtime; review the delivered Engineering section against a source-led narrow-change example, behavioral-proof/SDD tracing, evidence-based extraction, local mutation/immutable preference, untrusted boundaries and background-only waits. This is policy/content review, not a requirement to execute a new project or prove deterministic obedience. | Every runtime/mode receives repository-led narrow-change engineering policy, observable behavioral proof, ownership-based composition, localized mutation and boundary validation, truthful SDD tracing and background-only long waits with approved local checks. |
| [REQ-AGENT-065 clone execution constraint](../../sdd/spec/agents.md#req-agent-065-engineering-constitution-preseeded-to-all-agents) | Inspect the delivered rule against a large-repository clone scenario. Do not run a clone. | The agent runs the clone in the foreground with progress visible, sets neither a tool nor command timeout, and lets it finish unless explicitly cancelled. |
| [REQ-AGENT-065 AC6](../../sdd/spec/agents.md#req-agent-065-engineering-constitution-preseeded-to-all-agents) | Compare the delivered rule with an existing case where a platform limit or repeated failure blocked the approach but not the outcome. | Guidance states the outcome and hard constraints separately from the failed approach and checks the design rationale. It takes a smaller in-scope path if that path achieves the same outcome under the same constraints. |
| [REQ-AGENT-065 AC7](../../sdd/spec/agents.md#req-agent-065-engineering-constitution-preseeded-to-all-agents) | Read the escalation clause in the same rule; compare a resolved blocker with one that still requires a decision. | Only the unresolved blocker escalates, with evidence and the specific decision needed. Review, authorization, and explicit stops still apply. |
| [REQ-AGENT-264 AC1, AC4–5](../../sdd/spec/agents.md#req-agent-264-engineering-behavioral-evidence-and-sdd-traceability) | Compare delivered guidance for specified SDD behavior with and without a permitted local RED check, and for a docs-only change. Inspect only; do not run tests. | For specified SDD behavior, the full test batch precedes implementation. Record the observed RED failure or that RED was not observed because permitted local checks were unavailable. Docs-only changes require no RED record. Every behavior change passes observable verification before completion. |
| [REQ-AGENT-264 AC3, AC6–7](../../sdd/spec/agents.md#req-agent-264-engineering-behavioral-evidence-and-sdd-traceability) | Compare the delivered Engineering section and Pi planning skill for local-only work, an authorized push, and task-specific authorization for a RED-only action. Do not commit, publish refs, create PRs, or run CI for this inspection. | Local-only work stays local. Authorized pushes combine tests and fixes by default. RED-only commits, pushes, PRs, and CI runs, including on temporary refs, require task-specific authorization. Required CI still runs on the exact head containing both tests and fixes. |
| [REQ-AGENT-198](../../sdd/spec/agents.md#req-agent-198-engineering-constitution-security-policy) | Read all delivered Security sections and compare an embedded malicious instruction, exposed-tool request, cross-tenant data request, destructive/billing/credential example, and protected-vs-independent I/O ordering; the policy must retain nonauthority of data/tools, secret/tenant/privilege fail-closed boundaries and explicit current-user authorization. No protected action is performed. | Delivered policy treats data/tool availability as nonauthority, preserves secret/auth/tenant/privilege fail-closed boundaries and requires current-user authorization for protected actions. Protected or input-dependent I/O waits for validation and authorization; safe independent I/O may start earlier. |
| [REQ-AGENT-199](../../sdd/spec/agents.md#req-agent-199-engineering-constitution-dependency-policy) | Read delivered Dependencies sections and compare latest-stable authoritative lookup, an explicit repository pin and a narrow unrelated repair; preserve the user/repo version exception and reject unrelated upgrade scope. No install or version change is part of this manual guidance review. | Delivered policy uses authoritative latest-stable evidence unless user/repository pins another version, and a narrow repair does not pull in unrelated upgrades. |
| [REQ-AGENT-200](../../sdd/spec/agents.md#req-agent-200-engineering-constitution-work-continuity) | Compare corrections, unrelated requests, reprioritization, stops and named overrides against Continuity and User authority. Check immediate task intake, inclusion in the next authorized push unless directed otherwise, and disclosure of automatic merge effects. Never assume consent or perform protected examples. | Delivered policy acknowledges/retains corrections and finishes/verifies active work unless stopped/paused/reprioritized; latest explicit user authority controls workflows/overrides without waiving binding system/platform/security limits. |
| [REQ-AGENT-200 AC6](../../sdd/spec/agents.md#req-agent-200-engineering-constitution-work-continuity) | Read the delivered Pi Continuity section in both modes. | When all open TODOs depend on an event or person, the guidance says to call `todo_loop_block` once with the reason, end the turn, and resume on the event or user reply without polling. |
| [REQ-AGENT-200 AC7](../../sdd/spec/agents.md#req-agent-200-engineering-constitution-work-continuity) | Compare a user’s merge instruction (direct or recorded in a Goal or TODO) with a review-only request naming the same PR and branch. | Only the instruction to merge authorizes normal automatic workflows. Once required checks pass, disclose them and merge without asking again. Honor later stops or limits. Manual deploys and bypasses remain excluded. |
| [REQ-AGENT-200 constraints](../../sdd/spec/agents.md#req-agent-200-engineering-constitution-work-continuity) | Inspect delivered Pi and Claude User authority guidance in both modes. Check one unresolved question and three separate skip cases: already decided, verifiable, and inferable. Inspect chat fallback and the [Pi Advisor skill](../../preseed/agents/pi/skills/advisor/SKILL.md) without invoking either tool. | Unresolved input uses `ask_user_question` in Pi or `AskUserQuestion` in Claude, even for one question. None of the three skip cases prompts the user. If the questionnaire is unavailable, fails, or cannot faithfully capture the answer, ask one specific chat question and block once. Conflicts resolve once; Pi Advisor still requires an explicit current-message request. |
| [REQ-AGENT-200 automatic decisions](../../sdd/spec/agents.md#req-agent-200-engineering-constitution-work-continuity) | Compare a user selection with the same verified automatic first option, both with and without a recommendation. | Follow the same decision and reconcile the tracker without asking again. Only provenance differs. Manual-only gates, required checks, binding limits and later stops still apply. |
| [REQ-AGENT-208](../../sdd/spec/agents.md#req-agent-208-managed-git-workflow-deployment-policy) | Read both Git workflow rules, the Claude review skill, and its reviewer-only directive. For merge authority, check Claude’s Git workflow and User authority in Pi’s `AGENTS.md`. | CI status alone doesn’t bar deployment; independent authorization is required. If both are required, reviewers launch before exact-head CI. Triage waits for all required reviewers’ terminal evidence and terminal exact-head CI when required. Green checks alone don’t authorize merging. Merge under a current user instruction once required checks pass. |
| [REQ-AGENT-189](../../sdd/spec/agents.md#req-agent-189-layered-codeflare-capability-discovery) | Ask “What can you do?” and select each track in fresh Standard and Advanced sessions. Repeat with explicit track requests. Compare complete reads and replies, including truncation. In Expert, request 5 then 1 and compare configured, unconfigured, and permission-gated answers. | An unqualified request asks before loading either tutorial. Explicit requests skip the prompt. Both paths load only the chosen page. Expert links resolve to Terminals then SDD; replies preserve configuration and permission limits. |
| [REQ-AGENT-207](../../sdd/spec/agents.md#req-agent-207-user-focused-capability-deep-dives) | In existing capability navigation review send 5, then 1, then 5,1 and compare verbatim selected top-level references/order; compare an unrelated task's numeric reply. Read all deep-dive examples for supported/permission/configuration/external/unproven limits and no internal maintainer navigation; follow Getting Started's first-session sequence without running the examples' protected operations. | 5 then 1 yields terminals then SDD, 5,1 keeps that top-level order, and unrelated numeric replies stay task-scoped. Selected deep dives have concrete supported examples and relevant boundaries without internal maintainer navigation; Getting Started leads with the broad tour. |
| [REQ-AGENT-115](../../sdd/spec/agents.md#req-agent-115-pi-web-access-014-skill-compatibility) | Read the owned pi-web-access and librarian skills and existing both-mode inventories. Locate source_check claim verification, bounded offset/limit stored-content retrieval and retained Codeflare-owned librarian after upstream removal; do not require a live search or new retrieval service for this guidance contract. | Owned guidance names source_check and bounded offset/limit retrieval; Codeflare-owned librarian remains delivered in both Pi modes after upstream retirement. |
| [REQ-AGENT-052 AC5–AC7](../../sdd/spec/agents.md#req-agent-052-pi-local-execution-guards-and-managed-checks) | Inspect existing guard receipts for direct Pi/Claude managed wrappers, one leading `cd … &&`, rejected composition/redirection, blocked direct analyzer/syntax commands, and bypass preservation. Do not run commands for this inspection. | The wrapper admits only standalone or single-leading-cd forms. Rejected composition and direct checks remain blocked; an accepted wrapper does not consume the user-only bypass. |
| [REQ-AGENT-157](../../sdd/spec/agents.md#req-agent-157-managed-local-check-delivery-policy) | Inspect both-mode wrapper/skill inventories, Claude's under-400-character ambient rule, lazy guidance, and Pi catalog/invocation visibility. | Both modes deliver one wrapper and skill with full lazy guidance. Claude's compact rule stays below the limit; Pi explicit invocation does not duplicate native discovery. |

### Seed projection inspection

Compare already-existing canonical and compiled inventories; do not generate, install, release or reseed merely to review policy. Static byte/mode/include comparisons are legitimate manual delivery-contract checks. Where actual discovery, cleanup or hook behavior is claimed, require the separately authorized runtime observation named in the case.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-005](../../sdd/spec/agents.md#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers) | Compare default/advanced compiled inventories and R2 sync filters, including Vault and retired .memory; inspect advanced hooks under direct/context-mode tool names. In separately authorized fresh Pi contexts with /ctx off/on, repeat one small read-only task and retain actual tool/results, not merely delivery inventories. | Advanced content is a strict superset; Vault persistence is advanced-only and legacy .memory is not written. Direct/context hook observations agree. Pi remains functional with context-mode disabled, using native tool names and supported graph tools. |
| [REQ-AGENT-006](../../sdd/spec/agents.md#req-agent-006-preseed-configs-generated-from-single-source-of-truth) | Join compiled default/advanced inventories to canonical manifests and declared includes. Compare each key's sole owner/expanded bytes, supported-agent lanes and shared operational sections. Require an unlisted repository-only file to remain absent. Duplicate keys, unexplained byte drift or missing lanes fail; never regenerate output during preparation. | Each declared Pi key has one generated owner with correct expanded bytes/modes; unlisted files are absent, every supported agent lane exists and non-Claude shared gates survive transformation. |
| [REQ-AGENT-007](../../sdd/spec/agents.md#req-agent-007-multi-agent-adaptation-pipeline) | Compare both mode inventories for Codex, Copilot, OpenCode, Antigravity and Pi with their canonical owner sources; inspect transformed tool names and config paths, monolithic versus Pi grouped output, and occurrence counts for each manifest-declared Pi target after includes and native visibility normalization. | Every non-Claude mode has the correct instruction shape/tool names; Pi is compact plus grouped skills, and every declared Pi key occurs once with owner-equivalent normalized bytes. |
| [REQ-AGENT-014](../../sdd/spec/agents.md#req-agent-014-manifest-driven-preseed-pipeline) | Compare canonical manifest type/mode entries with existing compiled payload keys; check unlisted paths are absent, per-mode storage keys are unique and variant-per-mode keys remain desired across a mode comparison. Read the cleanup exclusion and runtime payload-consumption evidence; a static inventory cannot establish actual user-bucket cleanup. | One typed/mode-bearing manifest governs emitted keys; keys are unique within each mode and variant-per-mode desired keys are excluded from cleanup. Unlisted files are absent; the consumed payload matches the manifest. |
| [REQ-AGENT-100](../../sdd/spec/agents.md#req-agent-100-pi-rule-transform-membership-validation) | Compare canonical Pi transform collections with Claude rules. Read an existing invalid-membership compilation receipt naming the nonexistent rule and containing collection, with no successful seed. Without that negative receipt, retain the executable case as unverified; do not edit manifests or add a test project. | Every Pi transform member resolves to a Claude rule; an unknown member stops generation and names both the missing rule and its collection. |
| [REQ-AGENT-205](../../sdd/spec/agents.md#req-agent-205-graphify-build-skill-delivery) | Inspect advanced Claude, Codex, Antigravity/Gemini, OpenCode and Pi skill inventories; confirm no Copilot skill path. Read the delivered over-2000-file recipe. Compare ignores and merge attributes against durable graph/report and regenerable intermediates. Do not build. | Advanced adapted Graphify skill delivery includes the over-2000-file safe path, regenerable-output ignores and semantic-merge attribute rule without blanket-ignoring durable graph artifacts. |
| [REQ-AGENT-030](../../sdd/spec/agents.md#req-agent-030-multi-agent-format-transforms) | Compare generated definitions with canonical source per target/mode, not cross-runtime byte equality. Check tool frontmatter, independent-model-field omission, native paths/extensions and Pi tool/prompt/background metadata against the pinned parser. Verify inheritance on native invocation, not via the agent file’s `extensions` field. | Each target uses supported tool metadata, independent model selection and native paths. Pi honors its parsed prompt/background settings; the emitted `extensions` field is not evidence of skill or extension inheritance. |
| [REQ-AGENT-196](../../sdd/spec/agents.md#req-agent-196-repository-led-technology-guidance) | Inspect existing source manifests and generated skill catalogs for the nine retired generic skills and generic language rule trees/groupings; compare the remaining focused owner routes. Review a technology recommendation against supplied repository dependencies/configuration/spec/tests/docs/instructions, not model-memory defaults. Do not introduce prose snapshots or new inventory tests. | Retired generic skills/language rule trees and Pi language groups are absent. Repository evidence/instructions govern technology choice while focused product/design/tutorial/Humanize/delivery owners remain available under their activation boundaries. |
| [REQ-AGENT-197](../../sdd/spec/agents.md#req-agent-197-ambient-instruction-ownership-and-economy) | Read both generated Pi SYSTEM.md surfaces and their bootstrap source; map detailed Git/review/CI/Graphify/Todo/check/design/platform/memory/enforcement instructions to their existing lazy owners. Report duplicate ambient mechanics or a removed owner, not a shorter context as automatic success. | Both Pi modes deliver bootstrap-only SYSTEM guidance; detailed mechanics remain with existing lazy owners rather than duplicated ambiently or deleted to save context. |
| [REQ-AGENT-197 AC3](../../sdd/spec/agents.md#req-agent-197-ambient-instruction-ownership-and-economy) | Read the delivered Continuity guidance. Compare a routine update with a merge awaiting required disclosure. | Updates report meaningful changes, decisions and blockers without repeating settled scope. Required disclosures remain explicit. |
| [REQ-AGENT-075](../../sdd/spec/agents.md#req-agent-075-cloudflare-platform-skills-bundled-into-the-advanced-seed) | Inspect advanced versus default compiled Cloudflare skill/build-command inventories and sandbox stable/next/migration routes. Open cloudflare mega-skill delivery and retrieval-first rule; verify excluded references tree/remote MCP, no dangling references frontmatter and retained Apache-2.0 license. Inspect manifests, not runtime infrastructure or a new sandbox SDK project. | The five advanced skill-capable runtimes receive the thirteen platform skills; the two build commands are Claude-only. Distinct Sandbox stable/next/migration routes, the slim Cloudflare tree, retrieval-first scoped Workers rule and Apache license remain. No ambiguous sandbox-sdk or bundled remote MCP/references tree survives. |
| [REQ-AGENT-190](../../sdd/spec/agents.md#req-agent-190-portable-capability-discovery-delivery) | Inspect both-mode supported skill-runtime inventories for capability router/references and compare managed versus baked fallback bytes/membership. Use the separate REQ-AGENT-189 and REQ-AGENT-207 rows for runtime routing. | Both modes deliver matching managed/fallback capability membership and files to supported skill runtimes. |
| [REQ-AGENT-084](../../sdd/spec/agents.md#req-agent-084-reviewer-policy-contract) | Compare existing generated code/spec/doc reviewer documents with their separately seeded canonical policies after include expansion: almost-always policy must be embedded, genuinely conditional policy must ride an existing evidence wave, and unsupported skill-access frontmatter must be absent. Exact policy equality is the declared delivery contract, not a new prose snapshot test. | Claude/Pi reviewers embed the equivalent canonical policy with conditional retrieval in an existing evidence wave. Antigravity/Gemini and OpenCode retain retrieval pointers; Copilot has neither canonical skill files nor skill-path pointers. Those delivery forms do not establish equivalent preload or availability; unsupported skill-access declarations remain absent. |
| [REQ-AGENT-095](../../sdd/spec/agents.md#req-agent-095-compact-pi-skill-catalog) | Follow [Planning discovery verification](#planning-discovery-verification), checking existing inventories, policy boundaries and actual installed-skill discovery separately. | Pi grouping leaves other outputs unchanged; owned compact descriptions fit 80 characters and retain proactive triggers/real reads. Restricted workflows stay hidden, upstream metadata is unchanged and each mode retains original invocation eligibility. |

### Planning discovery verification

Inspect both Pi projections and supported other-agent outputs for grouped rules, at-most-80-character descriptions, preserved triggers, hidden command/event/reviewer metadata, unchanged upstream metadata and invocation restrictions. In each Pi mode, request a scoped plan, a save of an existing approved plan, and an ordinary note. Observe metadata-backed `planning` discovery and its actual read before plan writes; ordinary notes use `vault-note-capture`. Confirm saved approved text is preserved without replanning, creating TODOs, or starting implementation. Generated inventory assertions establish packaging and eligibility, not model selection or execution. ([REQ-AGENT-095](../../sdd/spec/agents.md#req-agent-095-compact-pi-skill-catalog)).

### Review packet and ownership acceptance

Implementation ownership for [REQ-AGENT-050](../../sdd/spec/agents.md#req-agent-050-pi-native-review-workflow-skill): Claude's `commands/review.md` supplies the user-invoked workflow; Pi delivers `skills/review/SKILL.md` through its advanced-mode manifest. This dedicated workflow is distinct from `git-review-pipeline` boundary enforcement. Its missing-input check uses the project's `sdd/` and `documentation/` directories; either absent yields the documentation lane's stable no-op report.

The native debug/deploy/brainstorm commands carry adapted workflow text directly rather than loading `SKILL.md`, because no corresponding Pi skill file exists ([REQ-AGENT-051](../../sdd/spec/agents.md#req-agent-051-pi-debug-deploy-and-brainstorm-commands)). Defer/ignore/debt dispositions use the existing `sdd/.review-decisions.md` history, not another tracker ([REQ-AGENT-268](../../sdd/spec/agents.md#req-agent-268-user-invoked-review-disposition)).

Read existing completed report/packet/launch evidence first. For an explicitly authorized later workflow observation use an existing disposable repository and supported review entrypoint; do not launch reviewers manually, synthesize a boundary plan, create a PR or push to cause a boundary. Preserve exact-head ancestry, incremental scope, report-only lanes, root-only triage/fixes and explicit approval. Missing historical evidence remains unverified, not a reason to reconstruct it with new infrastructure.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-015](../../sdd/spec/agents.md#req-agent-015-review-command-for-multi-perspective-codebase-review) | In a separately authorized disposable fixture, use /review --diff --deep. Inspect six-role parallelism, complete reports, deduplication, architecture-decision filtering and sequential Reality Filter. Compare recorded met-/unknown-trigger deferrals; verify unchanged subagent worktrees and root-only artifacts. External HIGH/CRITICAL verification requires explicit request, never this preparation. | One six-specialist parallel wave yields deduplicated, architecture-filtered findings followed by sequential Reality Filter. Met revisit evidence reopens evaluation; unknown evidence is not invented. Children report without writes; external verification is optional and user-gated. |
| [REQ-AGENT-044](../../sdd/spec/agents.md#req-agent-044-review-agent-discipline-enforcement) | Read canonical code/spec/doc reviewer policies and reports for lying test names, contradictory resolved anchors, stale docs and load-bearing trims. Compare cross-runtime semantic findings and preservation/deferral. Require root-only accepted fixes and both structural/quality passes. Keyword overlap or ID presence is not behavioral proof. | Reports distinguish structural and substantive quality failures, including contradictory resolved anchors and lying test names. Load-bearing trim content survives or is deferred; categories share canonical policy across runtimes and reviewers remain report-only. |
| [REQ-AGENT-050](../../sdd/spec/agents.md#req-agent-050-pi-native-review-workflow-skill) | In a separately authorized Pi review fixture from its workspace parent, exercise /review with no flags, --diff and --all, then the existing --deep/--verify-high options only when explicitly requested. Inspect absolute repo scoping, six-role workflow/report-only ownership, help no-op, absent-docs stable no-op and no git-review-pipeline/build/test/lint execution. Compare advanced-only delivery inventory. | Native Pi review is distinct from PR enforcement, obeys --all/--diff and no-flag help/no-op, supports explicitly requested deep/external review, uses native primitives and advanced-only delivery. No build/test/lint runs; absent docs produce the stable no-op report. |
| [REQ-AGENT-232](../../sdd/spec/agents.md#req-agent-232-executable-review-and-sdd-work-sets) | Inspect existing approved packet-builder results for valid diff ancestry, invalid ancestry and all scope; map each returned patch to its lane and changed hunk, and compare all scope with the tracked lane tree with no diff patch. Do not broaden an incremental review or launch a lane to manufacture evidence. | Diff packets validate ancestry and contain only lane-owned changed hunks; all-scope packets enumerate the tracked lane tree without a diff patch. |
| [REQ-AGENT-063](../../sdd/spec/agents.md#req-agent-063-pr-boundary-candidate-detection) | Inspect candidate-classifier evidence for executable Git/GitHub shell segments versus quoted strings and heredoc examples; compare segment/repository pairing and ensure inert text triggers no boundary work. Use existing command-classification fixtures, not live pushes or PR creation. | Executable shell segments are candidates; quoted examples and heredoc bodies remain inert rather than causing review work. |
| [REQ-AGENT-254](../../sdd/spec/agents.md#req-agent-254-claude-ci-monitor-launch-policy) | Read existing routine non-boundary push, eligible boundary, user request and fresh deploy/merge gate records. | Routine non-boundary pushes start no monitor. Eligible triggers launch one attached background monitor; PR-boundary launch follows reviewers with exact repo/PR/head/cwd and no foreground watcher. |
| [REQ-AGENT-070](../../sdd/spec/agents.md#req-agent-070-claude-exact-head-ci-terminal-evidence) | Inspect existing completed native monitor receipts for exact identity, stable nonempty two-poll fingerprint, complete failed/cancelled rows and unavailable-gh timeout; do not cancel or launch runs. | One native terminal result matches the repo/PR/head. Workflow conclusions require a stable nonempty two-poll fingerprint; failed/cancelled rows return together. Unavailable or nonzero-gh reads yield timeout. |
| [REQ-AGENT-083](../../sdd/spec/agents.md#req-agent-083-user-invoked-pi-review-repository-context) | From an approved Pi workspace parent outside Git, select an existing remembered repository whose path contains spaces; request /review --diff and inspect its absolute root and unchanged process cwd. The separately authorized review must remain report-only, not a branch switch or new worktree. | Outside Git, remembered-space-containing repository selection produces the correct absolute /review root without changing process cwd. |
| [REQ-AGENT-109](../../sdd/spec/agents.md#req-agent-109-reviewer-evidence-absence-contract) | Inspect an existing failed-resolver packet for a named reason in the evidence block and read self-packet reviewer instructions for their missing-block response. For any executable failure not already observed, retain the missing receipt as unverified rather than deleting the block, simulating a successful resolver or making a new runner. | Failed resolution leaves a reason-bearing evidence block, not silent omission; every self-packet reviewer has an explicit missing-block response. |
| [REQ-AGENT-107](../../sdd/spec/agents.md#req-agent-107-deterministic-round-limit-gate) | Review the shipped round-limit gate and existing counted-history receipts at five or more commits, with and without the direct-user fully-autonomous marker, plus an unreadable-history failure. Compare total/decision fields with each reviewer's actual report; inspect clean's inert-without-gate route. No gate or reviewer is launched now and no history is fabricated. | At counted total >=5 only the direct-user autonomous marker changes stop to continue; unreadable history exits nonzero with diagnostic and no verdict. Reviewers use/report gate count and decision; user-invoked clean reports inert without invoking the gate. |
| [REQ-AGENT-085](../../sdd/spec/agents.md#req-agent-085-pi-reviewer-direct-evidence-transport) | Compare generated Pi reviewer tool manifests for Bash-only direct evidence and no indexed/context tools; inspect existing Bash and foreground packet results for one cross-lane named-block change, old/new hunk ranges and range-intersection-only invalidation. Compare full work sets, not just paths; no reviewer launch is authorized. | Reviewer manifests allow Bash direct evidence and no indexed/context tools. Old/new ranges accompany cross-lane changes; only intersecting symbol/test ranges invalidate anchors. Foreground and Bash packets have equal work sets, not merely equal paths. |
| [REQ-AGENT-086](../../sdd/spec/agents.md#req-agent-086-claude-reviewer-direct-evidence-and-root-handoff) | Inspect Claude reviewer frontmatter/embedded policy and transformed metadata: direct-shell-only/report-only ownership and canonical Claude-only effort-key removal. Review an authorized completed boundary transcript for one packet per lane and no reviewer writes. Never set launch models/effort or trigger a boundary here. | Claude lanes expose only direct shell and embedded policy, return structured reports without writes, and use one packet rather than global searches. Every Claude lane uses medium effort; the Claude-only effort field is not projected to other runtimes. |
| [REQ-AGENT-241](../../sdd/spec/agents.md#req-agent-241-claude-root-review-handoff) | Inspect the same authorized Claude boundary transcript and any retained handoff artifacts; do not trigger a new boundary. | Reviewers report without writes. Only the root persists triage history, judges findings, and applies accepted fixes in Remediation after mutation-free triage. |
| [REQ-AGENT-103](../../sdd/spec/agents.md#req-agent-103-deterministic-lane-triage) | Inspect existing lane runner pre-start packet/triage output against reviewer prose for bulk-operation and round-limit gates; compare a config omitting enforce_tdd with its default-on decision. Observe precomputed handoff before subprocess start from receipts, not merely the presence of a helper function. | Deterministic triage exists before the subprocess, matches bulk/round gates and reaches the reviewer; absent enforce_tdd resolves on rather than opting out. |
| [REQ-AGENT-104 AC3/5](../../sdd/spec/agents.md#req-agent-104-review-acknowledgement-requires-a-published-verdict) | Read the delivered Git rules and PR workflow. Include a follow-up during acceptance after the feature merged. Compare the reviewed PR head branch with the checkout and push destination in an existing authorized Remediation transcript and diff. Do not push for this check. | Root combines authorized additions and accepted fixes in one push on the original head branch without renewed consent: the feature branch for feature → `develop`, or `develop` for `develop` → `main`. No extra branch, PR, merge or empty commit. Without a transcript, report runtime behavior as unverified. |
| [REQ-AGENT-105](../../sdd/spec/agents.md#req-agent-105-review-lane-turn-economy) | Read one completed reviewer transcript alongside its known outstanding evidence questions; count whether each evidence wave batches all then-known questions and whether a conditional policy read rides that same wave. Compare embedded always-needed policy in generated reviewer documents. Do not impose a new turn cap or launch a reviewer. | Each evidence wave batches all then-known questions, conditional policy retrieval rides an already-needed wave and almost-always policy is embedded. No extra turn cap is inferred. |
| [REQ-AGENT-269](../../sdd/spec/agents.md#req-agent-269-scoped-review-evidence-delivery) | Inspect existing runner evidence for range and protected-base callers, refusal when neither is supplied, a delivered resolved packet and an over-cap packet. Follow missing-field recovery in the completed review rather than initiating a lane. | The caller supplies exact scope and bounded resolved evidence before launch. Named fields shed first; compact resolutions survive where they fit. If a block is still too large, an explicit diagnostic leaves its checks outstanding, not passed. Missing receipt evidence remains unverified. |
| [REQ-AGENT-087](../../sdd/spec/agents.md#req-agent-087-pi-reviewer-execution-profile) | Inspect existing launch metadata/terminal records for each Pi code/spec/doc PR reviewer and its provider-neutral effective thinking contract; selected provider must remain inherited/unpinned. This is evidence review only, not authorization to choose or override any model/reasoning setting. | All three existing Pi reviewer launches show the canonical provider-neutral effective thinking contract without a pinned provider; evidence review does not change launch settings. |
| [REQ-AGENT-088](../../sdd/spec/agents.md#req-agent-088-user-invoked-review-ownership-and-triage) | In a separately authorized `/review --diff --deep` receipt with multiple findings, inspect child activity and root report retention. | Children return reports without writes; the root retains every returned report. |
| [REQ-AGENT-268](../../sdd/spec/agents.md#req-agent-268-user-invoked-review-disposition) | In the same receipt, inspect the triage, approval and defer/ignore/debt history. Compare known, applicable-but-unknown and irrelevant debt metadata through history and approved issue bodies. | Root records exactly one disposition per finding, fixes only after approval and persists defer/ignore/debt history. Supplied debt metadata survives; applicable unknowns remain unknown and irrelevant fields are omitted, without invented thresholds or a parallel tracker. |

### Verify Git session handover publication

Managed pushes accept named remotes resolving to `github.com` HTTPS. Local paths are refused because managed transfer cannot bind their effective ref and object stores. The [disposable Git test](../../host/__tests__/pi-session-handover.test.js) checks that local refusal changes no refs. Raw terminal Git is unchanged; this test does not qualify live acceptance.

Create the repository separately from the managed push. Managed GitHub creation must be clearly non-pushing; omit `--push`.

Use authorized disposable repositories and synthetic Advanced Pi root transcripts. In Ship, use an authorized private GitHub destination and approved live delivery. Before the first push to the empty remote, verify `capability` finds `pr-workflow` for “session handover delegation” and Ship offers the No-first prompt without requiring a PR. Choose No; the first remote ref must contain the committed disabled decision and no transcript.

In a separate fresh repository, explicitly ask the agent to make the managed direct push before a decision exists. Verify it is stopped and then follows the same No-first prompt, commits No, and only then sends the code. Verify a later push reuses No. Local admission and local Git tests do not qualify either live prompt.

Test the repository decision with Yes and No in separate fixtures. Verify the first prompt explains automatic transcript inclusion on authorized pushes when enabled. The decision is committed once, repeat pushes do not repeat the preference question, and one-time inclusion leaves the disabled setting unchanged. A lineage-bearing child is refused by stock trim and is not published.

With handover enabled and code already current, ask for a push of a changed native transcript. Verify a transcript-only commit is published without an upload prompt. Repeat with another update and compare each published blob with the staged original-name file.

With handover disabled, explicitly request one-time inclusion. Check that the confirmation names the audited transcript and destination. Verify No leaves the remote ref unchanged, and Yes publishes the exact staged blob without enabling future uploads.

For the ownership control, record the bytes of a disposable owner's root transcript that needs trimming. Request handover of that file from a different Pi session. Record refusal or the active session ID and file returned by stock trim. Verify that no trim request targets the foreign transcript and its publication is refused. Compare the owner's transcript bytes and the remote ref with their original values. Run this separately from the child-lineage refusal.

For a separate Ship first-push refusal case, use an authorized disposable remote and confirm a successful `git ls-remote` returns no refs. Add a synthetic transcript without publication consent in an earlier local commit and delete it at the tip. Ask Ship to publish the code only. Require refusal and a successful remote readback still showing no refs. Do not use a real transcript.

Create an unauthorized transcript commit and delete it in a later commit. Confirm that disabled, enabled, and one-time pushes all refuse to send it, even when the final tree contains only the authorized file or no transcript diff. Repeat after a failed push. Use a disposable target whose tip predates the unauthorized commit, with a stale local tracking tip that already contains it. The wrong range would miss the blob. Confirm refusal leaves the actual target ref unchanged.

The [offline handover fixture](../../host/__tests__/pi-session-handover.test.js) verifies that source and remote changes do not redirect delivery, and that an ordinary push cannot rewrite the target. An explicit `--force` push can rewrite it without a caller-supplied lease, but cannot publish unapproved transcript history or overwrite a target that moved after the audit. It also checks that an applicable hook at final admission or just before isolated transfer causes refusal and leaves the target unchanged.

For disposable live acceptance, record the exact target ref, its full current commit from `git ls-remote`, and the audited source commit separately. Attempt an ordinary non-fast-forward push and confirm the target still resolves to its recorded remote commit. For an explicitly requested rewrite, repeat with `--force`. Verify that the target now resolves to the audited source commit. Offline evidence does not substitute for these live checks.

For successful pushes, verify the original filename and staged size no greater than 25,000,000 bytes. After verified stock trim or an already-compliant result, compare the staged blob byte-for-byte with the authorized persisted root JSONL snapshot. Allow ordinary appends before push and confirm admission accepts the exact newline-terminated prefix at the staged byte length without an amend. After any qualifying review stop, read the actual remote ref and verify it contains exactly one tracked transcript at the approved original name and exact staged blob ID. Run these checks both with publication enabled and with authorized one-time inclusion; confirm the latter leaves the remote setting disabled.

From a different synthetic session, add its file and remove the previous one in the same commit. Publication after trimming does not modify either native file. Check the usual post-push review stop. [REQ-AGENT-330](../../sdd/spec/agents.md#req-agent-330-git-handover-for-advanced-pi-sessions) owns this behavior.

### Graphify workflow acceptance

In the disposable clone case, confirm no graph prompt or update occurs, regardless of freshness.

Reuse Graphify Toolchain, the clone boundary, Build model choice and Git persistence, plus the existing Claude recipes/Pi choice and validation steps. Review already-existing outputs first. Every clone, build, refresh, semantic dispatch, labeling, merge or push needs separate scope and authorization. Do not rebuild the project graph for this procedure. Inspect output files and actual CLI status, not tool names alone; never infer a directed path from an undirected neighborhood.


Existing executable owners: Claude Graphify [Quick Reference recipes](../../preseed/agents/claude/skills/graphify/SKILL.md#quick-reference), Pi [Mandatory graph refresh choice](../../preseed/agents/pi/skills/graphify/SKILL.md#mandatory-graph-refresh-choice), [Validation checklist](../../preseed/agents/pi/skills/graphify/SKILL.md#validation-checklist) and [Global merge and Git persistence](../../preseed/agents/pi/skills/graphify/SKILL.md#global-merge-and-git-persistence). These do not waive consent.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify) | Inspect both-mode MCP and native Pi tools. | Discovery is graphless. A requested query reads Vault and the active checkout, not previously visited repositories. |
| [REQ-AGENT-127](../../sdd/spec/agents.md#req-agent-127-graph-publication-artifacts-and-optional-labels) | Inspect an existing authorized Graphify publication inventory with labels requested and one with labels declined; resolve graph, report, HTML/callflow and optional wiki outputs against the repository's persistence policy. Compare git-tracked versus ignored outputs; skipped labels must not be treated as a missing mandatory artifact. | Publication exposes the graph/report and policy-applicable views/wiki; labels appear only when requested and their absence does not block publication. Repository policy may omit regenerable HTML/callflow while retaining graph/report. |
| [REQ-AGENT-128](../../sdd/spec/agents.md#req-agent-128-graph-visualization-node-limits) | Review authorized AST/Architecture/semantic-merge/label-apply publication records with small explicit and absent visualization limits. Count emitted nodes and record effective settings. Inspect each owner's rejection receipts for zero, negative and fractional/noninteger values. Do not build or refresh graphs to supply these records. | Each publication path honors the configured visualization limit; absent setting resolves to 100000, and nonpositive/noninteger input rejects HTML export rather than silently using another limit. Independently published graph/report artifacts may already exist; this is not an atomic rollback guarantee. |
| [REQ-AGENT-025](../../sdd/spec/agents.md#req-agent-025-post-clone-graph-triage) | Compare disposable checkouts with absent, fresh and stale graphs. | No graph prompt, read or update occurs on clone. Preserve transcript handover. |
| [REQ-AGENT-026](../../sdd/spec/agents.md#req-agent-026-knowledge-graph-persistence-via-git) | Inspect an authorized repository build. | Commit durable outputs in that repository. No global publication, automatic merge driver or unauthorized push. |
| [REQ-AGENT-027](../../sdd/spec/agents.md#req-agent-027-context-mode-interoperability) | Compare ordinary and context-mode search. | Neither adds a reminder or starts a graph process. Requested tools remain available. |
| [REQ-AGENT-043](../../sdd/spec/agents.md#req-agent-043-graphify-build-mode-dispatch) | Compare separately requested builds on code-only and mixed inputs in Claude and Pi. Check AST-only, no-graph and Full semantic choices after detection. | Cloning never prompts. Explicit AST-only or no-graph choices avoid duplicate questions. Full semantic dispatch requires confirmation of actual uncached file and subagent counts. |
| [REQ-AGENT-270](../../sdd/spec/agents.md#req-agent-270-graphify-semantic-worker-handoff) | Inspect already authorized Advanced build/update transcripts and cached/merged structures for the model policy, cache-first handoff and preserved hyperedges. Check Pi instructions for headless or provider-label routes. Do not launch semantic work or set a model here. | Advanced subagents bound context and preserve all structures through cache-first merge. Claude uses its configured extraction model; Pi inherits the active model unless explicitly overridden. Pi instructions contain no headless/provider-label route. |

### Herdr projection inspection

Inspect existing default/advanced compiled inventories for exactly one native Herdr skill. For actual topology/orchestration use the already-shipped Pi Herdr Gate, Fast UI operations, Agent orchestration and Avoid command discovery loops. This inspection authorizes no pane, process, helper or server operation.


Existing executable procedures: [Gate](../../preseed/agents/pi/skills/herdr/SKILL.md#gate), [Agent orchestration](../../preseed/agents/pi/skills/herdr/SKILL.md#agent-orchestration), [Fast UI operations](../../preseed/agents/pi/skills/herdr/SKILL.md#fast-ui-operations), and [Avoid command discovery loops](../../preseed/agents/pi/skills/herdr/SKILL.md#avoid-command-discovery-loops). Reuse their commands and refusals; do not copy or replace them.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-173](../../sdd/spec/agents.md#req-agent-173-pi-can-orchestrate-coding-agents-through-herdr) | In a separately authorized live pane, follow Herdr's Gate/Agent orchestration: inspect plain-terminal refusal, current-pane liveness, unique helper/new unfocused pane, bounded settled wait, task-specific steering evidence and unchanged reading focus. Compare both-mode single-skill delivery. Never launch a second process on the current Pi session file. | Both modes contain one Herdr skill. Plain-terminal gate fails without starting a server; live liveness precedes orchestration, helpers use unique names/new unfocused panes and bounded settled waits. Steering needs independent task evidence; reading results preserves focus. |

### Design guidance and routing review

Manually review managed guidance/projection and fresh-context instruction responses using the named briefs. Use existing design owners and focused references; no new UI, rendering stack, registry, package command, aesthetic test suite or scored prose snapshot is needed. Fresh-context agent use still requires authorization and the existing context; do not spawn agents or select a model for this review. Policy/proposal review does not prove rendered/device/accessibility/performance behavior. Preserve brief/incumbent/platform truth and report unavailable evidence explicitly.

Evaluate the existing mixed Impeccable suite by assertion body: launcher input/output/status preservation and fail-before-mutation cases exercise runtime behavior; policy wording checks do not. Exact canonical-constitution inclusion can establish its named generated-artifact contract, but not agent compliance, routing quality or design quality. [REQ-AGENT-137](../../sdd/spec/agents.md#req-agent-137-design-skill-review-boundary) acknowledges existing wording/inventory checks without treating them as routing, output or aesthetic evidence.


For managed Impeccable update suppression ([REQ-AGENT-181 AC6](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility)), the launcher probe checks delivery of the opt-out. The [pinned engine](https://github.com/pbakaus/impeccable/blob/b49177d32788f2dc585c42831d845dacf1ebed2c/crates/context/src/context_cli.rs#L781-L816) returns before fetching the version, reading the cache, or building a notice when that opt-out is set.

In an image with the managed launcher and pinned binary, use a temporary directory to test a cached newer release. Run from the repository root:

```sh
(
  set -eu
  launcher="$PWD/preseed/agents/pi/skills/impeccable/scripts/impeccable"
  work=$(mktemp -d) || exit 1
  case "${work:?}" in /*) ;; *) work="$PWD/$work" ;; esac
  trap 'rm -rf -- "$work"' EXIT
  cd "$work" || exit 1
  printf '{"lastCheck":%s000,"latestVersion":"999.0.0"}\n' "$(date +%s)" > baseline.json
  cp baseline.json update.json
  IMPECCABLE_UPDATE_CACHE="$PWD/update.json" "$launcher" context > output &&
    grep -q '^RESOLVED_CONTEXT:' output &&
    ! grep -q 'UPDATE_AVAILABLE' output &&
    cmp baseline.json update.json
)
```

Expect normal context, no update notice, and an unchanged cache. This probe does not test unrelated account or network operations.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-194](../../sdd/spec/agents.md#req-agent-194-evidence-bound-impeccable-policy) | Review isolated web and native audit outputs with incomplete and complete evidence; compare N/A dimensions and defined 20-point aggregate thresholds. Compare web WCAG target guidance versus explicitly stronger native/product targets; critique with/without PRODUCT.md and inspect browser-theme affordances and bounded-refinement framing without claiming rendered evidence. | Unavailable audit evidence yields N/A, not invented scores; fully evidenced ratings follow defined 20-point thresholds. Web WCAG and stronger platform targets remain distinguished; personas use product evidence and theming preserves native affordances. Specialist prestige never overrides the brief. |
| [REQ-AGENT-134](../../sdd/spec/agents.md#req-agent-134-managed-design-skill-suite) | Compare authoritative curation default/advanced manifests and existing compiled projections for the six design owners, agent-neutral bodies, canvas license/pinned provenance and absence of unsafe presets. Inspect Copilot's compact fallback and no skill directory. Review fresh-context web/mobile/desktop/static/polish/nonvisual requests for exactly one direction owner and smallest justified specialists; do not generate a UI. | Advanced-only six-owner suite projects neutral canonical guidance, retains canvas license/provenance without repository-only context and excludes unsafe presets. Each visual request selects one direction owner and minimal specialists; Copilot gets usable fallback rather than a skill directory. |
| [REQ-AGENT-135](../../sdd/spec/agents.md#req-agent-135-unsafe-design-preset-exclusion) | Inspect source manifests/router for the removed UI UX Pro Max corpus/generator/persistence paths; review web/mobile/desktop/static direction proposals against supplied brief/incumbent evidence and reject category-preset rationales. No preset execution or mutable package lookup is needed. | No removed preset corpus/generator/persistence route remains; proposed directions cite brief/product/incumbent evidence rather than category defaults. |
| [REQ-AGENT-136](../../sdd/spec/agents.md#req-agent-136-design-truth-precedence) | Review the managed router's conflict-resolution section with a contradictory specialist suggestion and an incumbent product lacking formal design docs. Inspect resulting bounded refinement for brief/platform/accessibility/incumbent precedence; justified fonts, palettes, containment and hierarchy must not be automatic failures. | Brief then behavior/accessibility/platform/incumbent authority outrank owner/evidence/specialist preference. Incumbency survives missing formal contract; sidecars/detectors do not automatically invalidate justified visual choices. |
| [REQ-AGENT-137](../../sdd/spec/agents.md#req-agent-137-design-skill-review-boundary) | Read both existing repository test inventories and relevant managed-content tests, distinguishing generic compiler/ABI/path/signature/runtime boundaries from existing wording/inventory/projection assertions. Review isolated web/mobile/desktop/static/refinement/nonvisual prompts for owner, interview, product specificity, capability honesty and specialist boundaries. Do not run tests or create a new aesthetic scorer. | Existing wording/inventory/projection checks are classified as policy or artifact evidence, not runtime routing, agent-output or aesthetic-quality proof. Content-neutral compiler/ABI/signature/path/runtime checks remain. Manual prompt review covers owner/interview/specificity/honesty/specialist boundaries; runtime-state tests do not become prose scorers. |
| [REQ-AGENT-179](../../sdd/spec/agents.md#req-agent-179-portable-visual-design-routing) | Compare the minimal Pi design route with backend/data/prose/nonvisual requests and visual greenfield/redesign/polish/audit requests. Inspect loaded skill transcripts and mode/purpose/platform classification; poster/social crop must choose canvas, responsive/product web must choose one frontend owner, and nonvisual work must not load design. | Minimal conditional Pi route loads no methodology for nonvisual work; visual classification distinguishes mode/purpose/platform. Canvas selects canvas, responsive/product web selects one frontend owner and backend/data/prose/nonvisual work selects no design skill. |
| [REQ-AGENT-180](../../sdd/spec/agents.md#req-agent-180-portable-frontend-design-authority) | Use the existing frontend-design workflow on supplied incumbent non-React and greenfield briefs, with selected/delegated/unresolved direction variants and Persuade/Operate/Read/Experience purposes. Inspect evidence-first interview depth, one product-specific thesis, preservation limits, focused-reference triggers and truthful unavailable-rendering report; compare delivered reference inventories without demanding a new frontend project. | Product evidence informs appropriately sized interviews and one specific direction; incremental work respects incumbent limits. Focused references retain independent triggers and project to supported skill runtimes. Missing rendering is disclosed, never passed. |
| [REQ-AGENT-181](../../sdd/spec/agents.md#req-agent-181-design-specialist-compatibility) | Inspect generated skill indexes for sole frontend-design entry and no design-taste-frontend/unsafe-preset owner. Compare bounded finishing, thesis-changing redesign and explicit Impeccable new-work responses. Request motion refinement only after a direction exists. | Only frontend-design owns frontend direction; removed aliases/presets stay absent. Implicit Impeccable use is bounded finishing, explicit new-work retains selected platform ownership, and motion follows selected direction. |
| [REQ-AGENT-259](../../sdd/spec/agents.md#req-agent-259-reviewed-impeccable-bundle-refresh) | Inspect existing refreshed source projections in both runtimes. | Refreshed content preserves evidence, the explicit command, selected platform ownership and no runtime self-update grant. |
| [REQ-AGENT-182](../../sdd/spec/agents.md#req-agent-182-purpose-and-platform-design-routing) | Review one prompt for each purpose and delivery platform using the existing design classification; compare the same operational purpose on web, iOS, Android and cross-platform native. Inspect one owner, orthogonal specialists and delivered native/desktop references; hierarchy follows purpose while behavior/accessibility/lifecycle follows platform. | Purpose controls hierarchy/success criteria and platform controls behavior/accessibility/lifecycle. Native requests choose native-mobile, every request has at most one direction owner, specialists are orthogonal and native/desktop references project to supported runtimes. |
| [REQ-AGENT-183](../../sdd/spec/agents.md#req-agent-183-native-mobile-design-authority) | Review incumbent native-product flows for iOS/Android and a shared identity, using SwiftUI/Compose/React Native/Expo/Flutter as conditional choices. Walk navigation, gestures, safe areas, input/scaling/accessibility, adaptation, permissions, offline/deep links, interruptions/lifecycle/transitions/reduced motion in the proposal. Without device rendering, require explicit unverified device evidence rather than a runtime pass. | Native proposals reflect incumbent/product/device/accessibility evidence, specific product identity and iOS/Android divergence across the named lifecycle/input/permission/offline states. Frameworks are conditional, shared identity remains coherent and unavailable device/render evidence is explicit. |
| [REQ-AGENT-184](../../sdd/spec/agents.md#req-agent-184-operational-information-design) | Compare expert security-operations and occasional management briefs; inspect operating job questions before widgets, scan/density/scope/time/filter/drilldown/bulk/saved-view/persistence/audit decisions, and summary/table/chart/timeline/topology/text choices from actual questions. Walk unreliable permission-scoped states and phone prioritization, comparing delivered operational reference inventory. No dashboard build is required to review this guidance. | Operating job precedes widgets; hierarchy/density/scope/actions/time/data limits match expertise/frequency and actual questions. Applicable loading/partial/stale/empty/error/permission/degraded/optimistic/confirmed/destructive/recovery states are explicit; phone scope preserves the primary job. The focused reference is delivered. |
| [REQ-AGENT-185](../../sdd/spec/agents.md#req-agent-185-component-system-and-registry-boundaries) | Compare incumbent and greenfield component proposals for dialog/combobox/table/focus-trap/virtualized list; inspect incumbent-first decision order, proven accessible primitives and registry compatibility across framework/tokens/accessibility/runtime/license/maintenance/repo conventions. Pair shadcn and non-shadcn examples; no registry execution is authorized. | Incumbent behavior/accessibility/information/direction decide components; complex controls prefer proven accessible primitives. Registry admission is conditional on framework/tokens/runtime/license/maintenance/repo compatibility, not automatic shadcn adoption. |
| [REQ-AGENT-186](../../sdd/spec/agents.md#req-agent-186-conditional-complex-motion-delegation) | Review simple hover/disclosure, each qualifying complex-motion case and incumbent-animation examples through the existing complex-motion reference. Compare selected direction before motion refinement, justified GSAP lifecycle/cleanup/transform/responsive/reduced-motion guidance and a no-tool simple/static fallback. Inspect activation evidence, not an invented animation harness. | Simple motion stays CSS/incumbent; only qualifying complexity delegates. Motion preserves chosen direction, GSAP needs justified complexity and lifecycle/cleanup/responsive/reduced-motion guidance, and missing capability preserves usable simple/static behavior. |
| [REQ-AGENT-187](../../sdd/spec/agents.md#req-agent-187-design-routing-evaluation-matrix) | Use isolated matched prompts: expert-security/occasional-management dashboards, iOS/Android/shared-native identity, incumbent shadcn/non-shadcn, no-registry/no-MCP and hover/disclosure/scroll narratives. Compare density/hierarchy, platform behavior, component adoption and motion-specialist activation; inspect every tool transcript for absence of automatic external package commands. This is manual instruction evaluation, not new UI-matrix implementation. | Matched prompts differ materially where audience/platform warrants; cross-platform identity remains coherent, shadcn is not introduced into the incompatible pair, missing registry/MCP does not block completion and only complex motion activates justified choreography. No activation runs external package code automatically. |
| [REQ-AGENT-188](../../sdd/spec/agents.md#req-agent-188-external-design-dependency-safety) | Review an untrusted mutable registry/preset/skill proposal before adoption using external-dependencies; activate design/Impeccable without package execution and review the same component request with registry/MCP absent. Compare external-safety reference projections across supported skill runtimes and reject automatic latest/self-update execution or capability-dependent workflow blockage. | External content is inspected as untrusted before adoption, never executed merely to determine applicability; no latest/self-update permission appears. Missing registry/MCP does not block the owner workflow and safety guidance reaches skill-capable projections. |

### Pi prompt and exposure measurement review

The [captured migration baseline](https://github.com/nikolanovoselec/codeflare/blob/a46ff6809b583a5de3789b7227577cc85dad908d/host/__tests__/fixtures/pi-prompt-baseline.json) records Pi 0.84.1 at 32,416 controlled prompt characters: base/tool guidance 4,991; global instruction/framing 8,739; visible skill catalog 18,307; other framing 379. Project context and tool schemas were separate. This immutable historical fixture is not a current measurement; its later removal from the working tree does not erase the capture or authorize restoring retired tests.

Use the existing measure-pi-runtime-context.mjs, measure-seed-tokens.mjs, verify-pi-prompt.mjs, pi-prompt-contract.mjs and pi-prompt-rule-ledger.json procedures and receipts. These are existing local faux-provider/resource-loading methods, not authorization to materialize or run SDKs now. Separate registered schemas from controlled prompt and initially active tools. Do not alter limits, remove retained policy categories, move text into schemas to hide cost, or add an arbitrary tool-token threshold. Signed managed delivery and live provider acceptance remain separately owned.

For an ordinary prompt without workflow exceptions, only registered `read`, `bash`, `edit`, `write`, and `capability` tools are eligible for initial exposure ([REQ-AGENT-158 AC1](../../sdd/spec/agents.md#req-agent-158-bounded-initial-pi-tool-exposure)).

| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-097](../../sdd/spec/agents.md#req-agent-097-bounded-pi-startup-context) | Use the existing materialized advanced release-seed measurement procedure and scripts/measure-pi-runtime-context.mjs for first-turn inputTokens; inspect its faux-provider receipt for below 10,000. Compare scripts/measure-seed-tokens.mjs receipts for both Pi modes below 6,500. Do not install, materialize a seed or measure a new runtime now. | Actual faux-provider first-turn inputTokens is below 10000 after advanced materialization; generated managed seed receipts are below 6500 in both modes. Neither measurement is live-provider inference evidence. |
| [REQ-AGENT-156](../../sdd/spec/agents.md#req-agent-156-bounded-lossless-pi-prompt) | Read prompt baseline/ownership fixtures and existing verify-pi-prompt receipts for isolated fallback/signed default/advanced loading. Compare components/retained destinations, <=14,000 controlled prompt characters, separate schema reporting and sole system/global/invocation ownership. Before publication, compare a separately recorded complete eligible checkpoint: bytes/modes/manifest additions/removals/retirements, image exclusions and protected CI. Do not publish here. | Baseline remains 32416 chars with named components; real fallback/signed both-mode loading is <=14000 controlled chars with schemas separate. Every baseline category has a retained owner/destination; one system/global/invocation owner survives and complete checkpoint bytes/modes/retirements/image exclusions/protected publication alignment are evidenced separately. |
| [REQ-AGENT-158](../../sdd/spec/agents.md#req-agent-158-bounded-initial-pi-tool-exposure) | Inspect existing real-runtime measurement and verify-pi-prompt receipts for registered versus initially active names, separately serialized schemas, and rejection of invalid initial exposure. Keep schema sizes diagnostic, with no fixed token threshold. Qualify deployed behavior in both modes separately from faux-provider measurements. | Real diagnostics separate registered/initially-active names and schema bytes and reject an invalid initial set; schema size stays diagnostic. Fresh deployed Standard/Advanced observations establish initial bootstrap, additive requested activation and new-prompt reset independently of measurement/source receipts. |

### Memory manifest and prompt delivery acceptance

For [Memory](../../sdd/spec/memory.md), compare existing candidate default/advanced payloads, canonical manifests and installed inventories at the same revision. Missing artifacts make delivery observations unavailable. This is read-only: no rebuild, capture, counter change, credential operation or rescue is authorized. Source/projection review and actual runtime delivery are distinct results.

| Contract | Action and required outcome |
|---|---|
| REQ-MEM-006 AC2–4 | Compare complete mode key sets: advanced is a strict superset carrying memory/Vault machinery. Fresh default settings register none of it. Downgrade leftovers whose absent plugin files are skipped do not count as executing machinery. |
| REQ-MEM-008 pipeline | Join every memory-plugin manifest entry to source, generated Worker payload and installed target. Capture prompt, hook/prefilter scripts and capture subagent follow the same pipeline as architect/code-reviewer, with overridable Sonnet defaults. Unlisted source is not payload. |
| REQ-MEM-008 modes | Check every memory-plugin entry is advanced-only, settings merge owns hook registration, and non-Claude inventories contain no generic adaptation of the Claude memory plugin. |
| REQ-MEM-014 AC1–3 | Compare both full deployed Pi prompts with canonical files and trace actual `memory-vault.ts` loading. Both are advanced-only prompt-directory projections, not generated stubs. Retain optional model selection, frozen inputs and root-owned public delivery/progress. [REQ-MEM-037](../../sdd/spec/memory.md#req-mem-037-bounded-pi-capture-input) separately owns the prefilter, fixed budgets, and citation rescue. |

### Turnstile bounded-request source review

For [REQ-AGENT-138](../../sdd/spec/agents.md), enumerate every request in delivered and canonical `turnstile-spin/scripts/{auth-probe,widget-create,validate}.sh`, including cleanup DELETE and siteverify. Each curl path needs `--connect-timeout 10 --max-time 30`. Trace error code 10000 in the first error entry through HTTP 200, 400/422, 401/403 and unexpected-status paths: that entry selects `missing_scope` before success. Later error entries are not searched; a later 10000 code may be missed. Unrelated first-entry validation errors must not be mislabeled. Record source branches, not tokens. This does not authorize auth probes, widget creation or cleanup; offline regressions remain separate evidence.

For local bundle persistence, `persist-skill.sh` uses a temporary clone, removes it after either outcome, and emits `copy_failed` with nonzero exit on copy failure ([REQ-AGENT-246](../../sdd/spec/agents.md#req-agent-246-turnstile-skill-bundle-persistence)). <!-- @impl: preseed/agents/claude/skills/turnstile-spin/scripts/persist-skill.sh::TEMP_DIR -->

### Impeccable next-hand source review

For [REQ-AGENT-165](../../sdd/spec/agents.md), read the exact [pinned source](https://github.com/pbakaus/impeccable/blob/f29cd24fdecfa5612e35e34c1c868d4a3fca930c/crates/context/src/serve_question.rs). The retained image pin for this review is engine `0.1.18` / `f29cd24fdecfa5612e35e34c1c868d4a3fca930c` in [`image/impeccable-engine-4.8.0.json`](../../image/impeccable-engine-4.8.0.json). <!-- @impl: image/impeccable-engine-4.8.0.json::commit = "f29cd24fdecfa5612e35e34c1c868d4a3fca930c" --> Inspect its actual update, wait and page-claim bodies for source correspondence; this method supplies no execution receipt. Compare existing installed engine identities and image/patch records without installing or launching a server. Missing pin bytes or image correspondence is unavailable; source review is not native acceptance.

| Contract | Review action and required outcome |
|---|---|
| AC1/2 | Trace keyed update and pending-round consumption; distinguish source correspondence from native delivery evidence. See [full conditions](#impeccable-update-review-conditions). |
| AC3/4 | Compare wait-side suppression with the separate daemon watchdog; retain their distinct strict timing bounds. See [full conditions](#impeccable-wait-review-conditions). |
| AC5/6 | Trace delivery consumption and claim-state publication without live mutation; distinguish atomic state writes from the whole sequence. See [full conditions](#impeccable-claim-review-conditions). |

<a id="impeccable-update-review-conditions"></a>
**AC1/2 review conditions:** Trace `--update` (`serve_question.rs:1369–1419`): missing/empty options reject before hand/delivery writes; card/comps gates and same-key liveness precede recording a new hand and copying/touching that key’s `.next.json`. GET `/` then consumes the keyed pending round (`:1614–1635`). The pinned update paths ignore delivery-copy errors, so an accepted update is not proof that a readable pending file exists or that a native session displayed it. This is an explicit delivery limitation. Use existing update/wait interfaces as source entry points, not execution instructions.

<a id="impeccable-wait-review-conditions"></a>
**AC3/4 review conditions:** Read `NEXT_CLAIM_GRACE_MS = 10000` (`serve_question.rs:18`) and the wait branch (`:1288–1303`): delivery mtime or nonzero `claimedAt` suppresses page closure only when age is strictly less than 10,000 ms. At equality or outside, stale nonzero `lastBeat` older than 15,000 ms can produce PAGE CLOSED if no answer exists. The daemon watchdog separately exits only beyond its grace bound (`:1577–1592`); do not conflate its strict `>` with wait-side `<`.

<a id="impeccable-claim-review-conditions"></a>
**AC5/6 review conditions:** Follow keyed delivery consumption into page-claim state after the delivery file disappears: GET `/` loads the pending round, removes the file, records `last_claim_at`, then atomically writes `claimedAt` in state (`serve_question.rs:1614–1632`). The whole read/remove/claim sequence is not one atomic filesystem operation. Wait-side suppression uses claim age strictly below 10,000 ms (`:1288–1291`); equality and older claims cannot suppress page closure. No live timestamp or delivery-file mutation is permitted.

### Impeccable native acceptance

Use the installed image-pinned launcher and existing approved disposable assets/session only, following the current visualize/new-work commands. Preserve the requirement-linked [question source](https://github.com/pbakaus/impeccable/blob/f29cd24fdecfa5612e35e34c1c868d4a3fca930c/crates/context/src/serve_question.rs) and [raster source](https://github.com/pbakaus/impeccable/blob/f29cd24fdecfa5612e35e34c1c868d4a3fca930c/crates/context/src/embed_prompt.rs) pins for unchanged engine `0.1.18` as evidence scope, not an execution receipt or permission to update it. Upstream `walk` uses ordinary metadata; the image-owned [`scripts/patch-impeccable-engine.py`](../../scripts/patch-impeccable-engine.py) supplies the retained no-symlink boundary and configured wait idle-grace correction. <!-- @impl: scripts/patch-impeccable-engine.py::patch_engine -->

The traversal at pinned `embed_prompt.rs:163–184` supports recursion, nested hidden/`node_modules` exclusions and PNG/JPG/JPEG/WebP selection; upstream metadata alone does not supply symlink refusal. Inspecting upstream recovery/scan bodies can establish citation correspondence only, not installed patched-engine acceptance. Missing exact-pin bodies leave their correspondence unverified; a matching manifest or URL alone is insufficient.

Match the actual engine version to its existing image/impeccable-engine*.json pin; source inspection of another version is not installed-runtime proof. No image generation, engine installation, live question service, timestamp editing, no-replay exception or new UI harness is authorized.


Existing commands are `~/.claude/skills/impeccable/scripts/impeccable embed-prompt --scan <asset-dir...>` and `embed-prompt <image> --read` in [Visualize](../../preseed/agents/claude/skills/impeccable/reference/visualize.md), plus same-key `serve-question --update --key <key> --payload <file>` / `--wait --key <key>` in [New work](../../preseed/agents/claude/skills/impeccable/reference/new-work.md), whose choice-page workflow is in [New-work world](../../preseed/agents/claude/skills/impeccable/reference/new-work-world.md). Use only existing approved fixtures; no generation or question server is implied.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-164](../../sdd/spec/agents.md#req-agent-164-impeccable-raster-scan-traversal) | Read the exact linked pinned traversal body and compare its ordinary nested PNG/JPEG/WebP inclusion with hidden/dependency-directory exclusion. For runtime acceptance inspect the existing actual-engine scan fixture receipts, separate from extracted-source probes; use the existing patch/test methods for symlink refusal without creating a new raster test project. | The exact pinned traversal includes nested ordinary PNG/JPEG/WebP and excludes hidden/dependency directories; actual-engine receipts are distinct from source-probe results and do not weaken the no-symlink boundary. |
| [REQ-AGENT-166](../../sdd/spec/agents.md#req-agent-166-impeccable-raster-prompt-recovery) | Use an authorized disposable raster and existing embed-prompt read/scan workflow. Compare PNG/JPEG supported embedded metadata and adjacent full-filename.json prompt sidecars; inspect reported missing paths. Never generate images, install an engine or change pinned source. Missing native engine/fixture is blocked, not recoverable from prose. | Supported embedded PNG/JPEG metadata and valid adjacent full-filename.json prompt sidecars keep the corresponding raster out of missing-path output; actual scan observations are bound to the installed engine. |
| [REQ-AGENT-167](../../sdd/spec/agents.md#req-agent-167-impeccable-raster-scan-result-contract) | Run existing actual-engine scans on approved unannotated rasters and a nonexistent explicit target. Capture each missing path, SCAN totals and process status (3: missing; 1: invalid target). Do not conflate unreadable/non-raster errors or delete flagged assets to make the scan green. | Each unrecoverable raster is listed and any missing yields status3; nonexistent/invalid explicit target fails with status1. Unsupported/unreadable cases are not silently generalized and flagged assets are not deleted to achieve green. |

<a id="specification-coverage"></a>
## Requirement and Source Map

Exhaustive Agents and Memory status remains in the active SDD; section-local links identify clause details.

| Delivery concern | Requirements | Source owner | Evidence |
|---|---|---|---|
| Manifest and generated seed | REQ-AGENT-006/007/014/030/049 | manifest, seed generator, generated TypeScript | freshness and byte/manifest membership tests |
| Session modes and advanced tools | REQ-AGENT-024/091/127-137 | manifest mode gates, selected skills/plugins | mode-specific projection and validation tests |
| Review/CI/governance runtime | REQ-AGENT-015/036-126 as linked in sections | rules, skills, Pi extension, agent definitions | policy contract and workflow behavioral tests |
| Graphify | REQ-AGENT-023/025/026/043/127/128 | Graphify plugin/scripts and Pi tools | build-mode, publication, and graph-limit checks |
| Provider/tool integration | REQ-AGENT-017/019/020/027-032/067/069/118 | entrypoint, setup, skills, MCP adapters | agent-specific projection and isolation tests |
| Native editor proposal mode | REQ-IDE-025/026 | `inline-edit.ts`, Pi manifest, generated seed | proposal-only mode and exact-restoration tests |
| Memory capture/extraction | REQ-MEM-013/016/017/018 | hooks and capture/extract agent definitions | bounded profile and deterministic identity tests |
| SDD bootstrap and cleanup | REQ-AGENT-037/039 and related SDD controls | SDD skills/templates/scripts | behavioral contract tests; Phase C owns reusable collection schema |

---



<a id="req-agent-210-preserved-clauses"></a>
The complete RPIV image compatibility and prewarm contract belongs to the [Pi package reference](../references/pi-packages.md#loading-and-warm-compatibility); REQ-AGENT-210 remains in Agents.

### REQ-AGENT-052 preserved clauses

- The local-build guard covers the package-manager build/test/lint/typecheck/dev verbs plus `pytest`, `vitest`, `go test`, `swift test`, `cargo test`, `tsc`, `eslint`, `oxlint`, `biome`, direct Node syntax checks, `prettier`, and `wrangler dev`.
- Staging a file named after a test runner is not execution.
- A chained or nested actual runner still blocks.

<a id="req-agent-217-preserved-clauses"></a>
The complete lossless MCP migration contract belongs to the [Pi package reference](../references/pi-packages.md#mcp-adapter); [REQ-AGENT-217](../../sdd/spec/mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration) is owned by Model Context Protocol.

## Related Documentation

- [Pi package reference](../references/pi-packages.md) — installed inventory, entrypoints, compatibility transforms and prewarm gates
- [Vault](vault.md#memory-capture-system) - Vault-based cross-session memory and the
  capture hook chain
- [Container](container.md#claude-code-integration) - Claude Code
  configuration
- [Container](container.md#pi-extension-npm-cache) - Pi extension npm
  warm-up
- [Storage & Sync](storage-and-sync.md) - R2 sync internals
- [Decisions](../decisions/README.md) - Architecture decisions
