# Pi package reference

**Audience:** Agent-environment contributors

**Owns:** installed package inventory, entrypoints, image-owned compatibility transforms, prewarm gates, and package-specific startup preparation. [Preseed](../lanes/preseed.md) owns manifests, modes, tool discovery, workflow delivery, and configuration assembly; [Container](../lanes/container.md#pi-extension-npm-cache) owns runtime cache placement and supervision. Package installation is not activation, authorization, or deployed acceptance.

## Source inventory

The authoritative inventory is [`preseed/agents/pi/package.json`](../../preseed/agents/pi/package.json), its committed lockfile, [`preseed/npm-tools/package.json`](../../preseed/npm-tools/package.json), Docker inputs, and startup assembly. The image uses `npm ci` and rejects runtime/prewarm Pi drift. This reference authorizes no dependency update.

| Package | Surface |
|---|---|
| `@earendil-works/pi-coding-agent` | Runtime/prewarm lockstep |
| `@earendil-works/pi-agent-core`, `pi-ai`, `pi-tui` | Matching development SDKs |
| `@gotgenes/pi-subagents` | Native background delivery and public service accessor |
| `@juicesharp/rpiv-advisor` | Explicit-current-user advisor workflow |
| `@juicesharp/rpiv-ask-user-question` | Questionnaire and stable notifier channel |
| `@juicesharp/rpiv-todo` | Session-scoped task state and the optional [completion guard](#todo-validation) |
| `@dumbmice/pi-todo-loop` | Opt-in RPIV todo continuation, `/todoloop`, and `todo_loop_block` |
| `@narumitw/pi-plan-mode` | Native Plan and registered-tool policy transform |
| `@calesennett/pi-codex-fast` | Native Fast/Ultrafast controls for supported OpenAI models |
| `pi-open-tui` | Native terminal header, footer, prompt editor and `/open-tui` settings |
| `pi-smart-compact` | Provider-neutral Block compaction and the shared Smart tool loader |
| `pi-smart-memory` | Project recall, save and resolution through the [local SQLite adapter](#smart-compact) |
| `pi-smart-session` | Session anchors, navigation and handoff through the [shared tool loader](#smart-compact) |
| `pi-hermes-memory` | [Image-locked package](../../preseed/agents/pi/package-lock.json) loaded by the [managed foreground adapter](../../preseed/agents/pi/extensions/hermes-memory-runtime.ts); [Vault & Memory](../lanes/vault.md#durable-pi-facts) owns its lifecycle |
| `context-mode` | Disabled at container start; foreground-owned after explicit `/ctx on` |
| `pi-evaluate` | User-invoked reporting skill, no tool or command |
| `pi-mcp-adapter` | Cached/deferred MCP discovery, idle cleanup and one managed connection owner |
| `pi-web-access` | Web retrieval and headless-safe default search workflow |

## Loading and warm compatibility

Image construction warms RPIV, Subagents, MCP Extension, web-access, Evaluate, Open TUI, Codex Fast, Smart Compact, Smart Memory, Smart Session, Todo Loop, Plan Mode, and every local TypeScript extension through the exact installed path. Required JITI artifacts must exist. A second fresh Pi process must report cache hits without misses, including imported dependencies. JavaScript entrypoints use native import checks rather than nonexistent JITI artifacts. This is a transpilation-cache gate, not V8-cache evidence or a startup-latency guarantee for restored user content. Runtime updates invalidate only runtime-owned caches.

The build compares only the managed package portion of its explicit replay inputs with the pinned SDK’s discovered package entrypoints. A separate fresh Hermes worker replay checks the baked cache; the Pi replay alone does not start that worker. See [Container warm-up](../lanes/container.md#pi-extension-jiti-transpile-cache-warm-up-ad79).

Every file scanned as a Pi extension exports a default factory; pure helpers retain a no-op default beside named exports. Package-presence checks cannot replace actual extension loading. Warming loads resources without requesting model completions. Extension-load errors in either warm-up process fail qualification even when Pi exits zero; genuine cache hits do not excuse a failed factory.

Changed restored or managed-release bytes safely invalidate old transpiles and can require first-load compilation. Fast Start Off deliberately isolates caches after runtime updates. Preserve authoritative restored content rather than overwriting it to obtain image-cache hits; these paths are not an unchanged-image startup-latency guarantee.

### Pi runtime and operator compatibility

The shared CLI and prewarm SDK use Pi 1.12.0. [Pi Web](../../image/pi-web/package.json) uses 1.202612.6: its Pi peers are optional, and the Host passes the package owning `/usr/local/bin/pi` as `PI_WEB_PI_PACKAGE_DIR`. Only managed Terminal instruments the reviewed CLI prompt-preflight boundary for [handoff](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff). <!-- @impl: host/src/pi-web-services.ts::managedPiPackage --> <!-- @impl: image/pi-web/native-preflight.mjs::profiles -->

For [interactive responsiveness](../../sdd/spec/agents.md#req-agent-367-pi-tool-turn-responsiveness), both Pi 1.12.0 installations use a [version-checked session preview fix](../../scripts/pi-session-preview.mjs). A turn without drafts uses the live branch rather than rebuilding an in-memory journal per callback. Only the branch and context selection are reused, keyed by journal identity, length and leaf. Appends, branches and session changes refresh the selection, even with a missing prefix. Drafts still use isolated previews. This does not trim transcripts or change retention. Remove the patch when the unmodified SDK and CLI both pass [the regression checks](../../preseed/agents/pi/test/session-preview.test.mjs).

In Code, [the header](../../preseed/agents/pi/extensions/startup-header.ts) keeps one frame until its inputs change or Pi invalidates it. The [prepared subagent widget](../../scripts/patch-pi-subagents-notifications.mjs) reads context only for running rows that show usage. Stable frames reuse the percentage for the same session, leaf, model and context window. Virtual routes resolve limits on each frame.

Pi 1.12.0 retains JITI 2.7's path/content-sensitive cache rules; keep the fresh-process replay gate rather than infer reuse from artifact presence. Its extension loader supplies the upstream Pi-AI compatibility view, while ordinary package-root imports no longer export TypeBox. New extension schemas import `typebox` directly and follow Pi's JSON-Schema validation rules; TypeBox-only refinements/codecs are not validation guarantees. The image's gateway-label preparation accepts only reviewed source and bundle hashes and avoids repeating the label as a secondary name. <!-- @impl: scripts/patch-pi-native-model-display.mjs::patchPiNativeModelDisplay -->

Keep the interactive packages separate from the [Worker](../../package.json). [Flue 3.0.0-beta.4](../lanes/operators.md#private-assessment-qualification-req-operator-229) requires Pi 1.8.0 and its Vite plugin selects Agents 0.35.x. The [Worker lock](../../package-lock.json) resolves Agents 0.35.1 with its MCP SDK 1.32.2 peer. Upgrade these together: a nested Pi copy can split provider registration from inference. The Worker verifies the installed SDK trees and the actual bundle inputs. Dispatcher resolves the owner's saved login in Codeflare, not in the operator application. <!-- @impl: scripts/ci/dispatcher-package.mjs::verifyInstalledSdk --> <!-- @impl: scripts/ci/dispatcher-package.mjs::verifySdkGraph -->

### Native Codex prompt caching

Interactive Pi 1.12.0 retains the upstream GPT-6.2 fix introduced in 1.6.0. Under [REQ-AGENT-238](../../sdd/spec/agents.md#req-agent-238-native-codex-prompt-prefix-compatibility), the system prompt travels in a leading developer input item rather than top-level instructions. CI verifies the pristine library and bundled CLI, including WebSocket continuation and reconnect. Cacheable placement does not establish a live cache hit or cost reduction.

Pi’s pinned provider owns [full request construction](https://github.com/earendil-works/pi/blob/968e93846beaa5c881d32ed95dd8b7be072e323f/packages/ai/src/api/openai-codex-responses.ts#L574-L599) and [WebSocket continuation](https://github.com/earendil-works/pi/blob/968e93846beaa5c881d32ed95dd8b7be072e323f/packages/ai/src/api/openai-codex-responses.ts#L1487-L1504), including in the bundled CLI. These external sources have no repository-local implementation anchors.

### Native terminal UI

[REQ-AGENT-056](../../sdd/spec/agents.md#req-agent-056-pi-local-statusline-footer) owns the native UI and session-status contract. Open TUI is exact-pinned and integrity-locked in the image's Pi extension inventory. Startup selects the exact `pi-open-tui` pin owned by the [Pi manifest](../../preseed/agents/pi/package.json), with `extensions: []`: package auto-discovery is suppressed because managed `startup-header.ts` delegates the installed native entrypoint once. Open TUI owns header, footer and editor in both modes; the adapter gates terminal handlers and `/open-tui` to TUI contexts and bounds header/footer lines by real terminal column width. RPC, print and background execution do not acquire its settings overlay or project probes.

`local-statusline.ts` keeps the repository and branch in one native status. Goal, Loop and Validator appear together before MCP. Loop and Validator each show `active` or `paused`, including after reload. Unavailable workflows stay hidden. Neither has a timer. Goal keeps its elapsed time. Parent-workspace sessions retain remembered nested repositories and the guarded display-only sentinel. Other extensions keep their statuses and colors; native context/model rendering remains upstream-owned. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::repositoryLabel -->

The repository label [refreshes after tools and checks every 15 seconds](../../sdd/spec/agents.md#req-agent-267-repository-only-pi-session-status) for changes made outside the agent, without republishing unchanged text. For ordinary named branches, matching `HEAD` file metadata avoids a Git process after each tool. The timer still queries Git directly. Detached heads and linked worktrees continue to use Git.

After home restore, entrypoint enforces the following `open-tui.json` preferences on every container startup, including existing workplaces ([REQ-AGENT-221](../../sdd/spec/agents.md#req-agent-221-pi-startup-presentation-preferences)). Unrelated root and nested fields survive. <!-- @impl: entrypoint.sh::configure_pi_open_tui -->

| Group | Enforced preferences |
|---|---|
| General | Enabled, English, thinking peek two lines, inline footer off |
| Appearance | ASCII icons, block cursor |
| Footer on | Session name, context bar, extension statuses |
| Footer off | CWD, hostname, Git branch/status/detached commit, runtime, tokens, cost, live TPS, provider capitalization |
| Telemetry | Master disabled; subordinate TPS, TTFT, duration, token counts, stall details and cost switches on but inactive |

A successful startup preference update enables the context percentage and bar; unsafe preferences remain unchanged under [REQ-AGENT-221 AC1 and AC4](../../sdd/spec/agents.md#req-agent-221-pi-startup-presentation-preferences). Under [REQ-AGENT-056 AC5–7](../../sdd/spec/agents.md#req-agent-056-pi-local-statusline-footer), Code with valid Open TUI configuration uses Pi’s default animated Braille spinner in the prompt. Its active standalone footer shows working/done and elapsed time where space allows. Stock Open TUI reuses context on unchanged physical-model redraws and refreshes on history, model or window changes. Virtual models retain native per-draw lookup.

The manifest-pinned Open TUI's live-TPS footer segment is independent of the telemetry master; startup explicitly disables it to preserve the quiet presentation.

Entrypoint uses a private atomic replacement for safe configuration. Malformed, symlink or nonregular files stay unchanged and produce a content-free warning. The terminal adapter performs read-only validation before native activation and falls back to Pi's built-in UI on unsafe configuration without blocking execution. `/open-tui` remains the upstream settings UI; later container startups restore the enforced fields. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::validateConfig -->

The image explicitly warms `extensions/open-tui/index.ts` and verifies its path-correct cache. Source tests, image loading, a compatible curation compiler, signed publication and actual terminal activation are distinct gates; the older curation checkpoint cannot supply this new package.

The complete RPIV preparation contract remains [REQ-AGENT-210](../../sdd/spec/agents.md#req-agent-210-managed-extension-startup-preparation):

- The image-installed Pi preseed RPIV extensions declare host TypeBox as a wildcard peer, preserving other package metadata.
- Actual image startup must load advisor, questionnaire and todo tools without host-dependency warnings or extension errors.
- Startup updates and npm repair reapply the peer correction to the Pi profile extension tree before PTY release.
- RPIV shadow-pin candidates update matching lock-backed manifests and must pass the patch and actual loading of the preseed extensions through both installed Pi SDKs before any branch push.
- RPIV Questionnaire 2.16.0 normally restores `ask_user_question` after the managed tool filter in an interactive session. Image preparation removes only that automatic activation. Headless removal, dialog handling and the existing deadline are unchanged.
- Both Code and Vibe use `capability` to activate the registered tool when needed; the next ordinary prompt returns to [five tools](../../sdd/spec/agents.md#req-agent-158-bounded-initial-pi-tool-exposure).
- RPIV Advisor uses the terminal picker in Code and public selection dialogs in Vibe ([REQ-AGENT-306](../../sdd/spec/agents.md#req-agent-306-advisor-configuration-in-vibe)). Its preparation does not modify Pi, Pi Web, or Open TUI.
- For an Advisor bump, review the locked source and update the transform or retire it if upstream provides the same behavior.
- Before publication, [Advisor qualification](../../sdd/spec/agents.md#req-agent-307-advisor-release-qualification) checks paging, save, and cancel in both Pi SDK trees. The separate packaged Pi Web smoke verifies the stock command-to-dialog bridge.
- Incompatible candidates fail the job without publication.

Pi includes native MCP, but deferred tool exposure is not lazy server allocation: enabled native servers connect eagerly. The replacement extension remains the managed MCP lifecycle owner. On successful package reconciliation, managed startup disables `builtin:mcp` with the documented `-builtin:mcp` extension entry while preserving unrelated extension selections <!-- @impl: entrypoint.sh::configure_pi_packages_and_review_inventory -->; a first-session command warning is not proof of correct ownership. Retired-adapter evidence does not qualify the replacement MCP extension. Image construction, installed runtime behavior and deployed acceptance remain separate pending gates; package presence and source CI do not satisfy them.

## Fast and Ultrafast

The image pins `@calesennett/pi-codex-fast` 0.1.16. Startup registers it once and preserves settings, provider, model and authentication. Only `./packages/pi-codex-fast-0.1.13`, `./packages/pi-codex-fast-0.1.16` and their absolute equivalents under the agent directory are replaced by the managed registration. Custom paths and files remain untouched ([REQ-AGENT-224](../../sdd/spec/agents.md#req-agent-224-pi-fast-and-ultrafast-controls)).

On `openai` and `openai-codex`, `/codex-fast` requests priority for GPT-6.3 Astra. `/codex-ultrafast` does not apply to that model. Both tiers remain supported for GPT-6.2 Sol and Astra. Toggles persist per session; trusted project settings override global `pi-codex-fast.mode` defaults. New profiles start off. The footer shows selection, not provider acceptance. These controls do not affect separately hosted Operator inference ([REQ-AGENT-247](../../sdd/spec/agents.md#req-agent-247-native-pi-speed-selection)).

Never install into the live `~/.pi/agent/npm` link. Dependency changes belong in the committed preseed manifest/lock and image build; publication of dependent curation follows a successful compatible deployment.

## Context-mode and web access

Context-mode has image-owned ESM compatibility and update-probe suppression in both installed copies. Version mismatch, missing required bundles, or failed post-write shim/probe verification fails the image build. An already-absent update-probe URL is permitted; no self-update path is introduced. <!-- @impl: scripts/patch-context-mode-bundles.mjs::patchContextModeInstallations --> <!-- @impl: scripts/patch-context-mode-bundles.mjs::patchContextModeDirectory --> <!-- @impl: scripts/patch-context-mode-bundles.mjs::patchContextModeBundle -->

The earlier Context-mode 2.1.4 review found embedded Zod 4.0.0. The current release is recorded in the [Pi package manifest](../../preseed/agents/pi/package.json) and [shared tool manifest](../../preseed/npm-tools/package.json); a version change or removal of transitive Zod 3 lock records alone does not establish remediation of that embedded copy.

The foreground extension loads v2's installed `pi/index.js` in-process without changing package lifecycle ownership. In-process children do not initialize competing context-mode owners. Entrypoint leaves inherited `CONTEXT_MODE_BRIDGE_IDLE_MS` untouched and creates no override; the foreground runtime clears it before upstream initialization, retaining upstream managed root/subagent ownership and idle reaping rather than preserving inherited values end to end. Startup-prefix evidence is not enabled-runtime evidence. Fresh startup defaults to disabled; `/ctx on` enables the managed runtime and tools across Pi reloads until the next container startup. Every managed workflow retains native fallbacks. Licensing rationale remains [AD49](../decisions/README.md#ad49-context-mode-delivered-as-preseed-plugin-not-runtime-install). [REQ-AGENT-076 AC4](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement) distinguishes startup configuration from enabled runtime.

Web access retains `web_search`, `source_check`, `fetch_content`, and paged `get_search_content` offset/limit retrieval. Search uses Pi's model registry or zero-config Exa routing without a per-user API key. The [reviewed upstream changelog](https://github.com/nicobailon/pi-web-access/blob/7e6e2386dc9a31d5e2a448172060dd1339c604f7/CHANGELOG.md) specifies all-failed tool errors, structured results, Perplexity Search API snippets for ordinary search and isolated session/cache lifetimes. OpenAI search prefers the newest Luna model; the API-key default is `gpt-6-luna`. Paid Ceramic is explicit-only, excluded from `auto`/`all`.

Its declared native `dist/index.js` remains the image warm target; the standalone MCP CLI is not configured for Claude. Native import evidence is not a V8 cache-hit claim. Create-if-missing `~/.pi/web-search.json` defaults to `{"workflow":"auto-summary"}`; deliberate `summary-review` opt-in survives later boots. Codeflare supplies the retained `librarian` skill in both modes, not a duplicate upstream copy. Optional `web_enable` follows upstream `toolActivation`; an old resumed session may need a new session to acquire its recorded selection ([REQ-AGENT-115](../../sdd/spec/agents.md#req-agent-115-pi-web-access-014-skill-compatibility)).

Web Access retains explicit-only Cloudflare/Tabstack search and opt-in hosted fetching. Hosted fetch requires provider-order inclusion and `fetchRouting.allowRemoteHostedProviders: true`; credentials alone do not authorize external URL disclosure or cost. Node fetch remains default; optional curl configuration never authorizes a private-URL or egress bypass. Provider summaries are not page quotations, and returned PDF text retains bounded stored-result paging.

[Version 0.49](https://github.com/nicobailon/pi-web-access/blob/v0.49.0/CHANGELOG.md) removes fourteen built-in search providers including SearchApi, Sofya and Outcrawl. A removed provider name fails unless configured explicitly as a custom provider. Do not silently substitute services. Keep the public-URL boundary even though upstream accepts local PDF paths. Leave `proxy` unset by default and never clear a configured `lockProxy` to bypass authentication or routing failures.

## Smart Compact

Smart Compact is exact-pinned and integrity-locked in the image inventory. Entrypoint replaces the managed `smartCompact` section after restore and removes the legacy `semanticCompact` alias. An invalid managed section is replaced in an otherwise valid file. Unrelated settings, malformed files, and occupied settings locks remain untouched. <!-- @impl: entrypoint.sh::configure_pi_smart_compact_defaults --> <!-- @impl: preseed/agents/pi/extensions/00-smart-compact-config.ts::configureSmartCompact -->

Both R2 policies sync `~/.pi/agent/settings.json`, including user model, reasoning, and theme preferences. Entrypoint replaces the restored Smart Compact section before Pi starts. No separate settings projection is used. [Native Operators](../lanes/operators.md#pi-native-owner-profile) still read their existing owner R2 profile. Extension reload by itself does not replace valid settings. [Smart Compact’s branch policy](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/app/smart-compact-policy.ts#L196-L208) can still restore overrides for automatic compaction, tool access, and status visibility; the startup settings replacement does not rewrite transcripts.

Startup writes the complete managed profile, including the three built-in budget profiles and inherited model selectors. The managed profile uses Auto mode, background preparation at 70%, and eligibility for idle compaction at 75% of the active context window, with no Codeflare token cap. The pinned package floors both thresholds at 5,000 tokens and [caps automatic runs at four calls](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/app/mode-policy.ts#L49-L79) despite the configured ten-call budget. Fast can use at most three.

Summary and segmentation use low thinking. Secret scrubbing, context hygiene and [lost-detail monitoring](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/app/steps/persist.ts#L102-L146) remain enabled; approval prompts, backups, and the footer remain disabled. Local project memory and lazy tool loading are enabled. Use `capability` to discover recall, save, and history; Codeflare excludes `smart_compact` from discovery and exact-name activation. The SQLite store stays out of workspace sync ([REQ-AGENT-223](../../sdd/spec/agents.md#req-agent-223-pi-smart-compact-settings-preservation)). Hermes, capture, and post-compaction recall keep their existing roles.

Codeflare tests its registration, startup defaults, and settings preservation. These tests do not qualify upstream replacement decisions or live summary quality. See [REQ-AGENT-222](../../sdd/spec/agents.md#req-agent-222-pi-smart-compact-defaults) and [REQ-AGENT-223](../../sdd/spec/agents.md#req-agent-223-pi-smart-compact-settings-preservation).

[Smart Compact 11.2.0, Smart Memory 0.1.1 and Smart Session 0.1.2](../../preseed/agents/pi/package.json) share one tool loader. Check `/smart-compact extensions` for status and `/smart-session` for anchors. Smart Memory owns recall and save. The image uses the locked `codeflare-smart-memory` 10.9.0 library for the [existing project SQLite graph](../../sdd/spec/agents.md#req-agent-336-smart-compact-memory-and-session-compatibility), without registering the old compactor or migrating facts. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::localGraphLibrary -->

A targeted Smart Session view describes history, not the current workspace. `latest-compaction` is view-only. The [anchor delta](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/shared/src/app/navigation-data.ts#L262-L278) (`include_delta`) compares linked records, not files. An unknown delta does not mean nothing changed.

Only `memoryBackend: "local"` is supported. If an in-session edit selects Mnemopi, Hindsight or an unknown store, or makes settings unreadable, Memory pauses. Fix the setting to resume recall, handoff and writes. No fallback store is used. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::prepareMemoryTools -->

For reductions and map calls, a [per-call timeout](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/utils/llm-call.ts#L17-L29) takes precedence over the stored `codexMaxCallMs` (5,000–3,600,000 ms). Without either override, manual reductions and maps use [provider defaults](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/infra/llm-client.ts#L128-L166). Only automatic Block reductions, including single-pass summaries and repairs, default to 150 seconds per call. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::patchSmartCompact -->

[Automatic summary recovery](../../sdd/spec/agents.md#req-agent-335-automatic-smart-compact-summary-recovery) applies to built-in providers and custom models. At dispatch, automatic reductions reserve ten seconds of the five-minute run for fallback. If no time remains beyond that reserve, the request consumes no call or token budget and records no provider failure. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::codeflareDispatchOptions -->

Invalid or truncated drafts can use spare calls on the inherited model: one in Fast or Balanced, up to two in Thorough. Required map calls take priority. A configured alternate model keeps its normal second attempt. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::patchSmartCompact -->

To investigate a fallback streak, open `/smart-compact status` and choose [Metrics](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/ui/status-list.ts#L81-L99). The [session summary count](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/app/effective-state.ts#L201-L202) counts [applied results only](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/domain/telemetry.ts#L43-L54), not cancelled or discarded preparations. A successful application can still be a deterministic fallback. If full session history is unavailable, the count is labeled “Recent records only”. The [yield check](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/domain/yield-gate.ts#L17-L46) measures savings, not the quality of the original draft.

Bump Shadow Pins qualifies either package with the same image patch. An unreviewed version, changed entrypoint or bundle digest mismatch blocks publication. See [Pi preseed bump artifact coherence](../../sdd/spec/operations.md#req-ops-025-pi-preseed-bump-artifact-coherence).

Existing local settings can contain the earlier `./packages/pi-smart-compact-10.6.2` registration (or its absolute agent-directory equivalent) alongside the managed npm package. Container startup treats this known location as the same identity and retains only the required npm registration before Pi discovery. The curated config factory repairs the same duplicate only when an npm declaration already exists, preserving its filters and all package/memory files. Because factories run after path selection, that repair applies to the next discovery/reload, not the current load; it never forces another reload. Custom paths, similarly named packages and local-only installations remain untouched ([single-installation contract](../../sdd/spec/agents.md#req-agent-222-pi-smart-compact-defaults), [safe migration contract](../../sdd/spec/agents.md#req-agent-223-pi-smart-compact-settings-preservation)).

A compatible image must exist before publishing a curation release requiring a new package. This registration-only repair uses the existing runtime ABI and can publish without a new image, but boot-time prevention requires the corrected image. Source CI and publication do not establish installed or deployed acceptance; see [managed curation ownership and runtime compatibility](../lanes/preseed.md#managed-curation-ownership).

### Pinned Smart Compact fallback and warning inspection

For [REQ-AGENT-222 AC6–7](../../sdd/spec/agents.md#req-agent-222-pi-smart-compact-defaults), use the [Pi lockfile](../../preseed/agents/pi/package-lock.json) to identify the release and integrity, then inspect the pinned source for behavior.

Check that the [Block engine](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/engine/run.ts#L341-L371) carries recent user evidence in a fallback and checks savings before returning it. Rejection leaves the [Pi hook](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/index.ts#L550-L586) free to fall through to native compaction.

Check that the [applied-result handler](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/index.ts#L588-L625) calls the [warning logic](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/ui/overlays.ts#L144-L172) after commit, and that the notifier warns on consecutive fallbacks. A mismatched release or missing linkage does not establish either behavior.

The [disposable suite](../../host/__tests__/pi-smart-compact-repair.test.js) checks the yield gate and notifier with simulated applied history. It does not exercise Pi transcript application or measure live summary quality.

## Todo validation

Use `/validator resume` to check subsequent task completions or `/validator pause` to stop checking. A change from the button or command notifies the agent privately. If idle, the agent wakes without a user prompt. The notice stays out of visible history. Check the current state with `/validator`. Every session [starts paused](../../sdd/spec/agents.md#req-agent-341-optional-todo-validation), including a user fork, resume or reload. Compaction within a running session preserves its setting.

Subagents 27 carries the parent’s project trust decision into child settings. Validator [stays isolated from project extensions](../../sdd/spec/agents.md#req-agent-352-native-validator-subagent) even in a trusted workspace.

Each admitted completion that passes the [managed role check](../../sdd/spec/agents.md#req-agent-352-native-validator-subagent) starts one [native background Validator](../../preseed/agents/pi/agents/todo-validator.md). The main agent waits for the verdict. Even independent tasks cannot advance until the current task passes. Open `/subagents:sessions` to inspect the running review’s assignment and eventual verdict. If the role is missing or changed after a registry reload, no child starts, no fallback receives evidence, and the Todo returns to `pending` with an **Unverified** verdict.

[Validator](../../sdd/spec/agents.md#req-agent-341-optional-todo-validation) asks whether the agent followed the approved task, stayed within scope and avoided unnecessary machinery. It is not a PR reviewer. **Accepted** means no concrete deviation was found, **Reopened** means correct the identified departure, and **Unverified** means the check did not reach a valid decision. None certifies tests or delivery.

Make each task self-contained: include scope, constraints, exclusions, checks and observable acceptance. Plan references guide the executor only. Validator never opens a referenced plan, requires particular headings or invalidates a verdict when a plan changes. Validation needs no evidence declarations, citations, shell receipts or pauses to repair evidence. The [assignment is capped at 16 KiB](../../sdd/spec/agents.md#req-agent-347-todo-validation-evidence-and-safe-recovery), including current work excerpts, intent and prerequisite status. With strict mode off, active Validator screens new proposals and prerequisite additions for unsafe intent and reserves space for operation labels and dependency status. If screening fails, the batch stays unsaved. Correct the proposal, not an existing task.

[Validator](../../sdd/spec/agents.md#req-agent-364-validator-work-ownership) binds each observed tool call to the active task selected when the call starts. A later selection cannot take a delayed result. Submit completion separately after work finishes. If several tasks are active when PR remediation arrives, select the owner again with `todo update` and `status: "in_progress"` before continuing. Reselecting the same status survives compaction. When replaying older sessions, Validator excludes work first recorded during that overlap before an owner was selected. This does not clear a finding or grant acceptance.

Pausing Validator excludes late results from validation. It does not cancel running tools or clear unresolved findings. Successful shell work counts by operation alone. Verify results normally; never reread private content for Validator. If delegated work left no observed activity, select the task, verify a safe result and retry completion.

For [standalone Git and GitHub delivery commands](../../sdd/spec/agents.md#req-agent-356-validator-evidence-preflight-and-repair), only the operation name is included. The child does not receive command arguments, output, the parent conversation or old findings. Legacy task requirements remain in scope without executing their checks.

[Task definitions stay locked](../../sdd/spec/agents.md#req-agent-353-active-validator-task-management) while Validator is active. By default, you can add tasks and standalone prerequisites. Cleanup is limited to completed tasks that passed validation or never required it.

If you started Code or Vibe with [Strict Graph & Validation](../lanes/preseed.md#task-validation-acceptance) on, active Validator also blocks additions, dependency changes and cleanup. Rewriting the proposal won’t unlock the graph. Use `/validator pause` before changing it and `/validator resume` afterward.

Use `todo get` for a finding. Correct work on the same ID; only necessary prerequisites may advance before acceptance. A paused correction supersedes the obsolete intent. Pausing an active check cancels it, never grants acceptance. New or reopened work cancels the [final wait](../../sdd/spec/agents.md#req-agent-344-validator-session-feedback-and-delivery), not the Goal.

Before warming, the [image-only bridge](../../scripts/patch-rpiv-todo-completion.mjs) installs [RPIV PR 401](https://github.com/juicesharp/rpiv-mono/pull/401) and recovery support. Todo binds recovery when the session starts. Validator recovers current unresolved completions on activation or replay while active.

The bridge does not replace the session store, modify the npm lock or provide a general reverse transition. Unrecognized package bytes fail preparation. If the running package lacks the hook, Validator is unavailable; an extension reload alone cannot add it.

For a Todo upgrade, run the [native bridge tests](../../host/__tests__/rpiv-todo-completion.test.js) against the published package. Once it supports precommit refusals, session-bound registration, conditional reopen after commit and recovery after replay, retire the transform, image and bump wiring, and patch-only checks in that update. Keep direct, nested and disk replay coverage. See [AD165](../decisions/README.md#ad165-temporary-todo-completion-hook).

## Goal

Goal 0.58.4 treats former queue commands as new objective text. For example, [`/goal add docs` can start a paid turn](../../sdd/spec/agents.md#req-agent-355-explicit-goal-objectives). [Saved queues do not run automatically](../../sdd/spec/agents.md#req-agent-317-native-workflow-state-for-vibe-chat). Use `/goal edit` to change the current objective. If delivery fails while that edit still controls the active Goal, the previous objective returns. If review pauses the edited Goal first, it stays paused with the new objective.

Starting a new `/goal` while one is unfinished opens the same questionnaire in Vibe and Code. Compare **Current goal** with **New goal**. Choose **Replace goal** to start the new objective, or **Keep current goal** to leave the existing one unchanged. After five minutes without an answer, the first choice replaces the goal automatically. Cancelling, a failed dialog or an intervening change to the goal or session does not approve replacement.

Use `/goal` for a session-owned objective and `/todoloop` for continuation driven by open tasks. They can run separately or together. Todo Loop starts paused and does not read `pi-goal.json`. Validator does not turn on either one.

Startup normalizes valid `~/.pi/agent/pi-goal.json` settings without changing prior Goal session history. Missing preferences default to tools after the first Goal and unlimited automatic turns. Startup replaces the former five-minute managed value with three minutes, raises shorter intervals to three minutes, and preserves other longer intervals. It sets the stalled-run limit to five and preserves explicit visibility, automatic turn limits, and malformed settings. <!-- @impl: entrypoint.sh::configure_pi_goal_defaults -->

Starting or explicitly resuming a Goal sends the full contract to the agent without echoing it in chat. The compact status and ordinary conversation still appear. [Automatic reminders](../../sdd/spec/agents.md#req-agent-299-silent-goal-reminders) remain hidden. Cancelling a reminder does not restart Goal or invoke a model; queued context remains available for the next turn. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchHiddenOwnedPromptRuntime --> <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchHiddenReminderRuntime --> <!-- @impl: scripts/patch-pi-native-model-display.mjs::patchPiNativeModelDisplay -->

The configured interval paces automatic continuations, not manual resume. Goal blocks after five consecutive stalled automatic attempts, not after a wall-clock deadline. Only idle time after Pi settles counts toward the reminder delay. Verified progress or submitted user input clears the stall streak; extension notifications do not. The blocker tool requires four completed automatic stalls and an evidenced stall in the current automatic attempt. [Continuation safety](../../sdd/spec/agents.md#req-agent-294-managed-goal-continuation-safety)

Resuming a paused or blocked Goal resets its stall streak. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressSafety --> Waking a still-active waiting Goal preserves its existing attempt history. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressRuntime -->

Post the result, verification and gaps or the blocker and required action in assistant text **before** calling `goal_complete` or `goal_blocked`. An accepted call ends the turn. Codeflare defaults **Completion summary** to Off. Turning it on requests a separate, tool-free report after successful completion and can incur a charge outside the Goal budget. Keep the tool summary brief. Embedded Vibe also displays the confirmed outcome [outside Events](../../sdd/spec/agents.md#req-agent-325-vibe-activity-visibility); a Pi `/reload` updates guidance but cannot install a browser plugin. Refresh the browser after the corrected plugin is served.

One compact footer shows state and displays accumulated duration only while active. Goal and Plan cannot start over one another. [Managed Goal](../../sdd/spec/agents.md#req-agent-293-managed-goal-alongside-todo-loop)

If you activate a Goal during an ordinary turn, a progress report for that Goal in the same turn records nothing. If the Goal is still active and owned by this session, report progress on the next Goal-owned turn. [Continuation safety](../../sdd/spec/agents.md#req-agent-294-managed-goal-continuation-safety)

With `always`, `goal_progress`, `goal_complete`, and `goal_blocked` can appear before the first Goal. An active Plan still limits exposure to its allowlist and helpers. If its restored policy is missing or malformed, Pi exposes only bootstrap tools, not Goal tools ([REQ-AGENT-158](../../sdd/spec/agents.md#req-agent-158-bounded-initial-pi-tool-exposure)). `goal_wait` is blocked in capability search, exact activation, and direct calls ([REQ-AGENT-248](../../sdd/spec/agents.md#req-agent-248-managed-goal_wait-exclusion)).

The [Shadow Pins gate](../lanes/ci-cd.md#shadow-pin-ownership-and-mutation-boundaries) requires the exact locked Goal candidate to match the reviewed archive, pass the Codeflare transform and behavior tests, and load under both locked Pi installations before opening an update PR. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> The image warms the installed entrypoint and verifies cache reuse in a fresh Pi process. <!-- @impl: Dockerfile::goal_hit -->

## Todo Loop

Both Pi modes register the exact-pinned [`@dumbmice/pi-todo-loop` 0.4.4](https://www.npmjs.com/package/@dumbmice/pi-todo-loop/v/0.4.4) once, independently of context-mode. Each new or reopened Pi session, including Pi Web Chat, starts paused. Run `/loop resume` in that session to enable automatic continuation; restarting or reloading does not carry the opt-in forward ([REQ-AGENT-111](../../sdd/spec/agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions)).

The image installs the integrity-locked package, sets the initial pause flag and adds review-wait guidance to continuation prompts, and then warms its declared `src/index.ts` at the installed path. The transform refuses any other version, entrypoint, or source revision. A future pin bump must review or retire the transform before building the image. <!-- @impl: scripts/patch-pi-todo-loop-default-pause.mjs::patchTodoLoopDefaultPause -->

Todo Loop reads the current session branch's RPIV `todo` state. The latest native snapshot takes precedence over tool results, which can arrive after a task has already reopened. In a foreground session, Loop can use that snapshot while `todo` is registered but still deferred behind `capability`. It does not activate the tool. A restricted child without active `todo` stays inert.

The [foreground result filter](../../preseed/agents/pi/extensions/todo-validator/index.ts) reduces repeated copies of deleted task descriptions when it finds an identical native checkpoint nearby. The shorter display result is not a replay source. Use `todo get` for a specific task or `includeDeleted` for the full list. Nested tools and native snapshots keep all task data.

After explicit resume, the loop can request another turn following a completed, tool-free reply with open tasks. It neither edits tasks nor grants authority; saving a plan or staging tasks does not authorize execution. The agent updates tasks through `todo` and uses `todo_loop_block` with a reason when it needs the user or is waiting on work it already started. The wait clears on the next user message or when a later turn uses a tool again. These tools use ordinary optional-tool activation in Codeflare. See [`package/src/index.ts` (`turn_end` and block handling) in the pinned 0.4.4 archive](https://registry.npmjs.org/@dumbmice/pi-todo-loop/-/pi-todo-loop-0.4.4.tgz).

Finish progress reports first, then call `todo_loop_block` alone. Its reason is the user-facing request; don’t repeat it in chat. A successful block ends the turn without another model reply. Pi can continue after a mixed tool batch, so Codeflare's [managed patch](../../scripts/patch-pi-todo-loop-default-pause.mjs) declines a block with sibling calls before announcing a wait. The other results remain available.

While review or CI runs, immediately implement and test ready, authorized tasks in isolation. If all work needs human input, approval or an external event, block once until a reply or completion notification. Do not poll, relaunch or repeat requests, reminders or unchanged status. See [REQ-AGENT-302](../../sdd/spec/agents.md#req-agent-302-todo-loop-review-waits). <!-- @impl: scripts/patch-pi-todo-loop-default-pause.mjs::patchTodoLoopDefaultPause -->

Use `/loop` to see open tasks, the continuation limit, and why the loop stopped. `/loop pause` stops automatic continuation; `/loop resume` lifts the pause without clearing a pending block. `/loop reset` clears the count and pending block without unpausing or changing tasks. The original `/todoloop` is still supported. <!-- @impl: preseed/agents/pi/extensions/loop-command.ts::registerLoopCommand --> The stock extension reads `maxRounds` from `~/.pi/agent/todo-loop.json` as a per-message continuation cap when set; the stock default is uncapped. A `todo-loop-off` file in `~/.pi/agent/` or the working directory’s `.pi/` disables the loop. Stock settings apply; Goal pacing and stalled-work policy do not carry over. See [`package/src/index.ts` (`todoloop` command and settings) in the pinned 0.4.4 archive](https://registry.npmjs.org/@dumbmice/pi-todo-loop/-/pi-todo-loop-0.4.4.tgz).

<a id="goal-and-plan-transforms"></a>
## Plan Mode transform

Plan's exact-version transform resolves helper availability and configured policy from registered tools rather than the small active bootstrap set. It preserves Plan's native custom-turn boundary without adding a duplicate guard, validates the `dist/index.ts` declaration, and rejects source-layout or partial-patch drift before writing. <!-- @impl: scripts/patch-pi-plan-mode-tool-policy.mjs::patchPiPlanModeDirectory --> The image warm verifier loads the entrypoint and checks the JITI output. Shadow Pins checks that the lock matches the reviewed archive, then transforms the installed candidate before opening a bump PR. <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions -->

Startup attempts to replace `pi-plan-mode.json` atomically; [startup warns and continues on failure](../../sdd/spec/agents.md#req-agent-266-managed-pi-plan-mode-policy). On successful application, the managed frozen policy excludes generic questions, arbitrary context execution, MCP, delegation, task mutation, and advisor. <!-- @impl: entrypoint.sh::configure_pi_plan_mode -->

The [pinned Plan Mode 0.62.0 release](../../host/__fixtures__/narumitw-pi-plan-mode-0.62.0.tgz) is read-only in Codeflare: new and restored draft writes are disabled. Completion takes Markdown as an argument. File export remains an explicit user action; pathless export uses `PLAN.md` ([REQ-AGENT-266 AC3](../../sdd/spec/agents.md#req-agent-266-managed-pi-plan-mode-policy)). <!-- @impl: scripts/patch-pi-plan-mode-tool-policy.mjs::patchReadOnlyDraftPolicy -->

## MCP adapter

The Pi inventory restores the exact `pi-mcp-adapter` pin owned by the [Pi manifest](../../preseed/agents/pi/package.json), with `index.ts` as its warm target. Pi runtime-family pins and unrelated SDK/security overrides remain independently owned. Installed archive integrity and real-client behavior are qualified independently of manifest edits.

Successful startup package reconciliation removes the replaced stock npm registration and retains `-builtin:mcp`, leaving one managed lifecycle owner. Native `mcp-adapter.json` supports proxy discovery/execution and deferred direct tools. Managed portals use lazy ten-minute idle cleanup, public placeholder headers and `auth: false`; all real portal OAuth remains on Cloudflare. Active calls prevent idle closure, cached discovery survives it, and the next call reconnects. Deferred startup still permits a metadata-only discovery pass when the gateway runtime first initializes.

`requestTimeoutMs: 360000` is the adapter's progress-resetting request timeout, not a fixed total deadline. Browser navigation can use 120000ms where supported; provider retention remains twenty minutes. Unmanaged local OAuth uses the adapter's own supported storage and is not a reason to import another client's grants.

Guarded native preparation preserves valid native definitions over proven generated duplicates and imports missing supported legacy servers. It archives exact originals before retiring the obsolete `mcp.json` filename. Generated policy differences are not custom conflicts; genuine custom collisions, unsupported expressions and unsafe paths preserve both originals. Startup removes generated registrations for the retired consultation service without replacing them. Generated browser entries refresh from current inputs; portal reconciliation retains Worker-owned credentials. Literal leading bangs are escaped, never executed. Explicit stock-only loading and dual/unknown-selection guards remain unchanged. Native configuration and passive recovery files stay sync-eligible. See [REQ-AGENT-217](../../sdd/spec/mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration).

Client qualification covers actual Pi proxy/deferred exposure, placeholder transport, idle reconnect, stdio cancellation/progress timeout behavior, uncertain-write non-replay and unmanaged OAuth. It does not prove why an existing hosted portal grant failed, publish curation, deploy an image or activate the current process.

## User workflows and retirement

Advisor requires an explicit current-user request; startup guidance adds no autonomous route. RPIV Advisor provides one identical-input retry for a transient empty model response while preserving immediate abort/error propagation. Its `advisor` tool and user-only `/advisor` command do not authorize assistant invocation.

The [Pi manifest](../../preseed/agents/pi/package.json) and [lockfile](../../preseed/agents/pi/package-lock.json) pin Evaluate's reviewed MIT package and integrity. Its extension registers the packaged skill directory on `resources_discover`; it ships no tool or command and runs only when the user invokes `/skill:evaluate`. The skill reads a [reespec](https://github.com/bnenu/reespec) brief and specs when `reespec/requests/` exists, otherwise a user-pasted contract, together with produced outputs. It returns per-capability satisfied/partial/unsatisfied/unclear verdicts and triage, deliberately excludes implementation intent, and reports gaps rather than fixing them. Codeflare applies no patch or fork. The image explicitly loads `extensions/evaluate.ts` and requires its path-correct JITI artifact ([REQ-AGENT-133](../../sdd/spec/agents.md#req-agent-133-native-evaluation-workflow-in-pi-sessions)). Lock-backed weekly shadow-pin discovery includes future releases.

Managed `@narumitw/pi-usage` and its `/usage` provider-quota workflow are retired. Startup removes only that exact npm identity from restored string/object package entries; credentials, history and unrelated packages remain untouched ([REQ-AGENT-209](../../sdd/spec/agents.md#req-agent-209-retired-pi-package-migration)). Plan retains its own locked TUI-kit. Open TUI's local token/context/cost display is not equivalent to subscription-quota reporting and does not change Codeflare billing or usage records.

The startup retirement pass removes explicit retired package registrations and replaces only the known superseded local Todo Loop registration with the managed npm entry. It does not change `pi-goal.json`, package files, session history, or unrelated user additions. [Goal startup normalization](#goal) runs separately. Todo state stays session/transcript scoped; no global task database or retired AD100 source override returns. Subagents' active-resume guard rejects queued/running mutation through the reviewed public accessor; settled/unknown records retain upstream behavior.

## Native terminal qualification

These methods are not acceptance evidence. Record exact source/image/seed/mode and redacted outcomes; missing prerequisites remain blocked. Marked manual observations are not replaced by supplemental tests. Runtime, inference, protected access, state changes and publication need separate current authorization with existing disposable resources. Never replay uncertain operations or expose secrets. Static guidance review does not prove deterministic obedience or deployed behavior; CI/image/publication/deployment gates remain separately owned.

### Native Pi terminal acceptance

Use separately authorized existing candidate-image/deployed terminals and the installed native commands. Record image/runtime/seed identities, mode, terminal width and observed outcomes. Do not install a package, write a UI harness, patch an SDK, enable a provider route or make inference merely to inspect presentation. Every runtime claim requires actual observation; source presence is not terminal activation. For the Code Mode header check, verify the signed seed separately when using remote curation.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-266](../../sdd/spec/agents.md#req-agent-266-managed-pi-plan-mode-policy) | In the candidate packaged Pi terminal, record active tools, reload Pi, enter /plan, do read-only discovery, answer a native structured question, explicitly complete the plan, and hand off implementation; compare the restored tool inventory with the initial one. Do not perform implementation without its own approval. | Native /plan supports discovery, structured questions, explicit completion and implementation handoff; planning stays read-only and exiting restores the prior tool set. |
| [REQ-AGENT-161](../../sdd/spec/agents.md#req-agent-161-pi-startup-header-terminal-width-safety) | Open candidate-image Pi at a desktop width and a narrow embedded-terminal width; count rendered columns of each startup-header line against the terminal's supplied width, including colored text rather than escape-byte length. | Every rendered startup-header line fits Pi's supplied columns at both observed widths, including the narrow embedded pane. |
| [REQ-AGENT-056](../../sdd/spec/agents.md#req-agent-056-pi-terminal-ui-and-session-status) | In authorized candidate-image terminals for both modes, inspect the header/footer/editor, terminal-only `/open-tui` settings, and other extensions’ nonempty statuses. Resize desktop/narrow widths with colored statuses and inspect clipping, wrapping and style bleed without adding a competing footer. | Both modes activate exactly one native header/footer/editor and terminal-only settings. Other nonempty statuses survive, empty-only rows do not appear, and narrow colored lines fit without style bleed. |
| [REQ-AGENT-359](../../sdd/spec/agents.md#req-agent-359-pi-terminal-workflow-labels) | With Goal active, enable Loop and Validator, pause each separately and reload. | Goal, Loop and Validator precede MCP in that order. Only Goal shows elapsed time. Loop and Validator independently reflect `active` or `paused` after reload. Unavailable workflows stay hidden. |
| [REQ-AGENT-056 AC4](../../sdd/spec/agents.md#req-agent-056-pi-local-statusline-footer) | Follow the [Open TUI fallback check](#open-tui-fallback-check). | Pi starts with its stock header, warns without exposing configuration content, and leaves the invalid file unchanged. |
| [REQ-AGENT-056 AC5–7](../../sdd/spec/agents.md#req-agent-056-pi-local-statusline-footer) | Observe separately authorized turns in fresh and restored candidate Code terminals. Use active Open TUI with both context displays enabled and room for the standalone bar. Watch the prompt while Pi works, type during streaming, and inspect elapsed time through completion. Without authorization, mark blocked. | Pi’s default Braille spinner animates during work and stops on completion. Working/done, elapsed time, input and streaming still update. With context available, the percentage and bar are visible. This visual check does not establish context freshness. |
| [REQ-AGENT-367 AC5](../../sdd/spec/agents.md#req-agent-367-pi-tool-turn-responsiveness) | On matched long Code sessions with the same model, extensions, viewport and CPU allocation, type an unsent draft across tool completions. Compare input-to-echo delays and dropped or reordered characters with the baseline. Record CPU and total turn time separately. | Queued input can paint during tool completion, in order and without submitting the draft. The Open TUI callback yields once; it does not eliminate Pi’s history traversal or bound time spent in other handlers. |
| [REQ-AGENT-221 AC5–7](../../sdd/spec/agents.md#req-agent-221-pi-startup-presentation-preferences) | In qualified Code Mode with Open TUI, two scoped models, and no startup overrides, inspect at 80 columns, 23 columns, and below the title width. Cycle models with `Ctrl+P`. Confirm a known prompt or skill appears in slash-command completion without invoking it. | The versioned `CODEFLARE` title fits at 80 and 23 columns and clips without overflow below its width. The wide border closes around a block-letter `CDFLR` mark. The startup inventories are hidden; the selected model cycles and the known resource is still available. |
| [REQ-AGENT-267](../../sdd/spec/agents.md#req-agent-267-repository-only-pi-session-status) | Compare repository and no-repository status against native context/model display and routing identity. Follow [the branch refresh check](#branch-refresh-check). | Only the repository and branch are added, without changing routing identity. Both refresh triggers are distinguishable. |
| [REQ-AGENT-076](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults) | In separately authorized fresh Standard and Advanced Pi terminals inspect /ctx disabled and no runtime owner; run /ctx on, activate one context tool via capability and perform a harmless read; run /ctx off and inspect reload/tool disappearance. Do not treat command text or config presence as successful tool operation. | Fresh startup is disabled without a context runtime; /ctx on reload enables an actual harmless context operation, and /ctx off reload removes those tools in both modes. |
| [REQ-AGENT-089](../../sdd/spec/agents.md#req-agent-089-pi-context-mode-foreground-ownership) | In an already-authorized context-mode-enabled foreground session inspect completed reviewer child manifests/process evidence, then exercise a harmless foreground context read after they finish. Inspect session shutdown and a subsequent fresh session's successful context initialization. Children must not initialize an additional owner/server; no reviewer or service is launched by this preparation. | Children have no context tools or competing owner/server; foreground context remains functional after child completion and a later session initializes after prior shutdown releases ownership. |
| [REQ-AGENT-247 AC1–2](../../sdd/spec/agents.md#req-agent-247-native-pi-speed-selection) | In a separately authorized fresh deployment profile, compare provider, model, redacted authentication identity and preferences before and after `/codex-fast` and `/codex-ultrafast`. Never run inference or change authentication or models just for evidence. | Speed starts Off. Provider, model, authentication and preferences remain unchanged. GPT-6.3 Astra supports Fast only; Ultrafast stays inactive. Confirm supported tiers through separately authorized provider acceptance, not the footer. |
| [REQ-AGENT-247 AC3](../../sdd/spec/agents.md#req-agent-247-native-pi-speed-selection) | In an authorized session with default speed Off and no launch overrides, select Fast using `/codex-fast`. Resume that session, then open an independent session in the same profile and project. | The resumed session retains Fast. The independent session starts Off. Project and global defaults remain unchanged. |

For REQ-AGENT-056 AC6, [the automated footer test](../../preseed/agents/pi/test/startup-header.test.mjs) verifies that unchanged physical-model redraws reuse one reading. It compares the percentage and bar after a new entry, checks that compaction clears the old percentage and verifies percentage updates after tree navigation, context window changes and virtual routing. A visual check alone cannot distinguish a stale display from an expected non-change.

#### Open TUI fallback check

Use a disposable copy of the packaged Pi profile; do not edit the live profile. Launch Pi directly in a fresh terminal with `PI_CODING_AGENT_DIR` set to the absolute path of the copy. Confirm the valid copy loads the Open TUI frame first.

Repeat the same launch separately with malformed JSON, a symlink to a valid fixture inside the copy, and a directory at `open-tui.json`. For each trial, compare the entry before and after launch. Pi must show its stock header, warn without exposing configuration content, and leave the entry and any symlink target unchanged.

#### Branch refresh check

In a disposable repository, time a branch switch from a separate terminal while Pi is idle. The new label must appear within one 15-second fallback interval plus time for the asynchronous Git check. Record the switch and label update on the same clock.

Test the tool trigger in a separate fresh session. Start a stopwatch before launching Pi. Once the initial label is visible, switch branches using a Pi tool. Record tool completion and label publication on that clock. The label must change after completion and before 15 seconds from launch, when the first periodic poll cannot yet have run. If the trial misses that window, mark it inconclusive and retry.

## Adjacent owners

- [Preseed](../lanes/preseed.md): modes, manifests, compiler and runtime delivery.
- [Container](../lanes/container.md#pi-extension-npm-cache): installed cache placement and supervision.
- [Vault & Memory](../lanes/vault.md#memory-capture-system): capture/retrieval/publication lifecycle.
- [Storage & Sync](../lanes/storage-and-sync.md#durable-seed-reconciliation): durable provenance, cleanup, verification and applied state.

Requirement statuses and verification qualifiers remain in Agents; this reference is source documentation, not installation, CI, publication, activation or deployed acceptance.
