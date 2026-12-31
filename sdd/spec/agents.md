# Agents Domain Specification

Multi-agent support, preseed system, and session modes.

### Model Context Protocol requirements

MCP requirements now belong to the [Model Context Protocol domain](mcp.md). Existing requirement IDs and fragment links remain valid.

<a id="req-agent-226-hosted-owner-initiated-pi-mcp-oauth"></a>
<a id="req-agent-226-worker-owned-mcp-portal-authorization"></a>
- [REQ-AGENT-226: Worker-owned MCP portal authorization](mcp.md#req-agent-226-worker-owned-mcp-portal-authorization)

<a id="req-agent-227-instance-administration-of-pi-mcp-portals"></a>
<a id="req-agent-227-instance-administration-and-pi-use-of-mcp-portals"></a>
<a id="req-agent-227-instance-administration-of-mcp-portals"></a>
- [REQ-AGENT-227: Instance administration of MCP portals](mcp.md#req-agent-227-instance-administration-of-mcp-portals)

<a id="req-agent-228-owner-pi-mcp-configuration-and-discovery"></a>
- [REQ-AGENT-228: Owner Pi MCP configuration and discovery](mcp.md#req-agent-228-owner-pi-mcp-configuration-and-discovery)

<a id="req-agent-229-worker-mediated-mcp-portal-transport"></a>
- [REQ-AGENT-229: Worker-mediated MCP portal transport](mcp.md#req-agent-229-worker-mediated-mcp-portal-transport)

<a id="req-agent-217-lossless-pi-mcp-adapter-migration"></a>
- [REQ-AGENT-217: Lossless Pi MCP adapter migration](mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration)

### Historical review-contract references

These compatibility anchors resolve dated changelog references to retired review contracts, not current requirements or runtime behavior. Current marker-based review ingress is owned by [REQ-AGENT-171](#req-agent-171-user-scoped-review-completion-and-common-consent) and [Preseed](../../documentation/lanes/preseed.md#review-completion-prompt-or-fix-is-missing). The immutable source below preserves the former records and their verification qualifiers without restoring obsolete checkpoint or recovery machinery.

<a id="req-agent-041-pr-boundary-review-bypass-surfaces"></a>
- [Retired REQ-AGENT-041: PR-Boundary Review Bypass Surfaces](https://github.com/nikolanovoselec/codeflare/blob/040ede505b3ea8dfa560bd41e151be054124f24a/sdd/spec/agents.md#req-agent-041-pr-boundary-review-bypass-surfaces).
<a id="req-agent-058-supported-boundary-recovery"></a>
- [Retired REQ-AGENT-058: Supported Boundary Recovery](https://github.com/nikolanovoselec/codeflare/blob/040ede505b3ea8dfa560bd41e151be054124f24a/sdd/spec/agents.md#req-agent-058-supported-boundary-recovery).
<a id="req-agent-110-pi-pr-boundary-missing-launch-follow-up"></a>
- [Retired REQ-AGENT-110: Pi PR-boundary missing-launch follow-up](https://github.com/nikolanovoselec/codeflare/blob/040ede505b3ea8dfa560bd41e151be054124f24a/sdd/spec/agents.md#req-agent-110-pi-pr-boundary-missing-launch-follow-up).
<a id="req-agent-119-settled-review-follow-up-accounting"></a>
- [Retired REQ-AGENT-119: Settled review follow-up accounting](https://github.com/nikolanovoselec/codeflare/blob/040ede505b3ea8dfa560bd41e151be054124f24a/sdd/spec/agents.md#req-agent-119-settled-review-follow-up-accounting).
<a id="req-agent-141-authoritative-head-review-launch-continuity"></a>
- [Retired REQ-AGENT-141: Authoritative-head review launch continuity](https://github.com/nikolanovoselec/codeflare/blob/040ede505b3ea8dfa560bd41e151be054124f24a/sdd/spec/agents.md#req-agent-141-authoritative-head-review-launch-continuity).

### Key Concepts

| Concept | Definition |
|---------|-----------|
| Agent | One of seven supported AI coding tools (`claude-code`, `codex`, `copilot`, `antigravity`, `opencode`, `pi`, `bash`) that runs inside the container: classic starts it directly in tab 1; Herdr submits it once to the initial inner pane |
| Preseed | A set of configuration files (rules, skills, agents, commands, plugins) generated from a single Claude Code source of truth and deployed to each user's R2 bucket |
| Session Mode | Either Standard (`default`) or Pro (`advanced`) controlling the scope of agent enhancements seeded to a user's storage |
| Manifest | The declarative `manifest.json` file that maps each preseed source file to its applicable modes and drives the code generation pipeline |

### Out of Scope

- **Custom agent creation by users** -- Users cannot define their own agent types or register third-party CLI tools as agents. The seven supported agents are hardcoded.
- **Agent marketplace** -- No mechanism for browsing, installing, or sharing community-contributed agent configurations or plugins.
- **Runtime agent switching** -- Agent type is immutable after session creation. Switching requires creating a new session.
- **Graphify hard-block enforcement** -- No runtime checks or reminders accompany ordinary searches. The static rule in [REQ-AGENT-024](#req-agent-024-advanced-session-mode-graph-first-discipline) limits queries to explicit requests.

### Domain Dependencies

| Domain | Dependency |
|--------|-----------|
| Session Lifecycle | Container start launches the configured agent through classic tab-1 autostart or Herdr initial-pane submission according to the immutable terminal mode; session creation accepts `agentType` selection |
| Storage | R2 bucket stores preseed files; initial sync restores agent configs to the container filesystem |
| Subscription | Session mode gating (`REQ-SUB-014`) controls whether a user can select Pro mode |

---

### REQ-AGENT-001: Support Multiple AI Coding Agents

**Intent:** The platform must support multiple AI coding agents so users can choose the tool that fits their workflow.

**Applies To:** User

**Acceptance Criteria:**

1. Seven agent types are defined: `claude-code`, `codex`, `copilot`, `antigravity`, `opencode`, `pi`, `bash`. <!-- @impl: src/types.ts::AgentTypeSchema --> <!-- @test: src/__tests__/lib/agent-config.test.ts (AGENT_COMMANDS exhaustiveness / REQ-AGENT-001 AC1/AC2 (seven agent types: claude-code, codex, copilot, antigravity, opencode, pi, bash; enforced via AgentTypeSchema)) -->
2. Session creation rejects any supplied agent-type value outside the supported set, including non-string values. <!-- @impl: src/routes/session/crud.ts::CreateSessionBody --> <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002 AC2: POST /api/sessions accepts all seven valid agent types) --> <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002 AC2: POST /api/sessions rejects an invalid agentType with 400) --> <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002 AC2: POST /api/sessions rejects agentType as a number) -->

**Constraints:**

- Image selection and packaging follow [REQ-OPS-038](operations.md#req-ops-038-build-selected-coding-agent-clis) and [REQ-OPS-040](operations.md#req-ops-040-selected-coding-agent-packaging).
- Pi prewarm compatibility follows [REQ-AGENT-271](#req-agent-271-pi-agent-image-prewarm).

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [agent-config.test.ts](../../src/__tests__/lib/agent-config.test.ts), [session-agent-type.test.ts](../../src/__tests__/routes/session-agent-type.test.ts)

**Status:** Implemented

---

### REQ-AGENT-271: Pi agent image prewarm

**Intent:** Package Pi's warm startup dependencies without replacing restored user package metadata or accepting inconsistent runtime pins.

**Applies To:** Operator

**Acceptance Criteria:**

1. Pi receives dedicated image-build pre-warming. <!-- @impl: Dockerfile::NODE_COMPILE_CACHE --> <!-- @manual -->
2. Refresh `package.json` and `package-lock.json` together only for an unchanged recorded image pair or a proven interrupted image refresh on the next boot. Preserve edited, unknown or incomplete restores and never write through symlinks. <!-- @impl: entrypoint.sh::warm_pi_npm_dependencies --> <!-- @test: host/__tests__/entrypoint-pi-npm.test.js (REQ-AGENT-271 AC2: refreshes only an unchanged image-seeded Pi npm pair) --> <!-- @test: host/__tests__/entrypoint-pi-npm.test.js (REQ-AGENT-271 AC2: skips linked npm directories and dangling metadata links) --> <!-- @test: host/__tests__/entrypoint-pi-npm.test.js (REQ-AGENT-271 AC2: recovers an interrupted npm pair on the next boot) --> <!-- @test: host/__tests__/entrypoint-pi-npm.test.js (REQ-AGENT-271 AC2: incomplete or malformed recovery records cannot replace an intermediate pair) --> <!-- @test: host/__tests__/entrypoint-pi-npm.test.js (REQ-AGENT-271 AC2: an intervening edit to ${file} prevents recovery) -->
3. The image build rejects a prewarm dependency, override, installed Pi version or development SDK pin (`pi-agent-core`, `pi-ai`, `pi-tui` in either manifest) that differs from the lock-backed runtime Pi release. Both locks must identify the same Pi archives. <!-- @impl: Dockerfile::verify-pi-lockstep --> <!-- @impl: scripts/verify-pi-lockstep.mjs::verifyPiLockstep --> <!-- @test: host/__tests__/pi-lockstep.test.js (REQ-AGENT-271 AC3: Pi image lockstep fails closed) --> <!-- @test: host/__tests__/pi-runtime-pins.test.js (REQ-AGENT-271 AC3: rejects missing or divergent SDK library pins in either manifest) --> <!-- @test: host/__tests__/pi-runtime-pins.test.js (REQ-AGENT-271 AC3: locks the same Pi release and archive integrity in the runtime and prewarm trees) -->
4. The build rejects missing or mismatched managed package installations and any difference between Pi's discovered managed npm entrypoints and the managed npm portion of the warm list. <!-- @impl: scripts/verify-pi-lockstep.mjs::verifyJitiInventory --> <!-- @test: host/__tests__/pi-hermes-live-index.test.js (REQ-AGENT-271 AC4: the warm inventory rejects a missing package or omitted entrypoint) -->
5. Image qualification requires a fresh offline Hermes indexing worker to hit the baked cache without opening a conversation. <!-- @impl: scripts/verify-pi-lockstep.mjs::warmHermesWorker --> <!-- @test: host/__tests__/pi-hermes-live-index.test.js (REQ-AGENT-271 AC5: a fresh Hermes worker reuses the disk cache without a transcript) -->
6. Pi uses the image npm cache. <!-- @impl: entrypoint.sh::warm_pi_npm_dependencies --> <!-- @test: host/__tests__/entrypoint-pi-npm.test.js (REQ-AGENT-001: Pi npm warm cache seeds dependencies without overwriting user package metadata) -->

**Constraints:** Selection excludes only the shared agent launcher; the platform-owned prewarm remains under [REQ-OPS-039](operations.md#req-ops-039-reduced-image-capability-preservation).

**Priority:** P0

**Dependencies:** [REQ-AGENT-233](#req-agent-233-agent-image-bake-exclusions-and-ide-inventory), [REQ-OPS-039](operations.md#req-ops-039-reduced-image-capability-preservation)

**Verification:** Automated: [Pi npm warm-up](../../host/__tests__/entrypoint-pi-npm.test.js), [pi-lockstep.test.js](../../host/__tests__/pi-lockstep.test.js), [Pi runtime pins](../../host/__tests__/pi-runtime-pins.test.js), [pi-hermes-live-index.test.js](../../host/__tests__/pi-hermes-live-index.test.js); Manual: [Selected agent image acceptance](../../documentation/lanes/container.md#selected-agent-image-acceptance)

**Status:** Implemented

---

### REQ-AGENT-361: Interactive Pi scheduling

**Intent:** Keep Pi responsive when other workspace processes compete for CPU.

**Applies To:** Operator

**Acceptance Criteria:**

1. From launch through shutdown, the managed Pi Web gateway, session daemon and interactive Pi CLI main threads take CPU priority over ordinary workspace work where Linux permits. <!-- @impl: image/pi-web/interactive-priority.sh::prefer_input --> <!-- @impl: host/src/pi-web-services.ts::launch --> <!-- @impl: image/pi-web/codeflare-pi::exec --> <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/pi-input-priority.test.js (REQ-AGENT-361 AC1: launch priority) --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (checkReady) --> <!-- @test: scripts/ci/smoke-pi-web-launchers.mjs (openExact) --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-361 AC1: generated Pi launches) --> <!-- @manual -->
2. Child processes and worker threads never inherit the input boost. <!-- @impl: image/pi-web/interactive-priority.sh::prefer_input --> <!-- @test: host/__tests__/pi-input-priority.test.js (REQ-AGENT-361 AC1: launch priority) --> <!-- @impl: preseed/agents/pi/extensions/input-priority.ts::inputPriority --> <!-- @test: host/__tests__/pi-input-priority.test.js (REQ-AGENT-361 AC2: Pi input scheduling isolates) -->
3. Preserve explicit scheduling policies and priorities. <!-- @impl: image/pi-web/interactive-priority.sh::prefer_input --> <!-- @test: host/__tests__/pi-input-priority.test.js (REQ-AGENT-361 AC3: retain explicit batch scheduling) --> <!-- @test: host/__tests__/pi-input-priority.test.js (REQ-AGENT-361 AC1: launch priority) -->
4. Lower tool, subagent and maintenance priorities independently of interactive Pi. <!-- @impl: scripts/patch-pi-tool-priority.mjs::patchPiToolPriority --> <!-- @test: host/__tests__/pi-tool-priority.test.js (SDK and bundled Pi isolate shell and extension exec priorities across concurrent and resumed subagents) --> <!-- @test: host/__tests__/pi-tool-priority.test.js (Hermes live indexing lowers only the Linux worker thread, never the Pi process leader) -->
5. Managed Pi startup repository restores request low CPU priority for Git and its helpers without lowering the launching shell or changing clone timeouts, order or failure handling. If the change is denied, restore continues at inherited priority. <!-- @impl: entrypoint.sh::restore_startup_repositories --> <!-- @test: host/__tests__/pi-input-priority.test.js (REQ-AGENT-361 AC5: managed Pi restore) -->

**Constraints:** Pi starts without additional privileges and retains ordinary scheduling on restricted hosts when boosting is unavailable.

**Priority:** P0

**Dependencies:** None.

**Verification:** Automated: [Pi launch and restore](../../host/__tests__/pi-input-priority.test.js), [Generated terminal](../../host/__tests__/entrypoint-tab-autostart.test.js), [Stock services](../../scripts/ci/smoke-pi-web-services.mjs), [Managed writer](../../scripts/ci/smoke-pi-web-launchers.mjs), [Tool priorities](../../host/__tests__/pi-tool-priority.test.js); Manual: [Capable Linux launch](../../documentation/lanes/preseed.md#interactive-pi-scheduling)

**Status:** Implemented

---

<a id="req-agent-261-codex-prompt-prefix-backport-preparation"></a>
### REQ-AGENT-238: Native Codex prompt-prefix compatibility

**Intent:** Native Pi Codex requests keep the system prompt in the cacheable input prefix using the pinned upstream Pi runtime.

**Applies To:** System

**Acceptance Criteria:**

1. Full Codex requests carry the initial system prompt as a leading developer input message, not top-level instructions, in the Pi library and bundled CLI. <!-- @test: preseed/agents/pi/test/codex-prompt-cache.test.mjs (REQ-AGENT-238: ${kind} HTTP completion sends cacheable developer input and preserves request options) -->
2. Cached WebSocket continuations send only new input with their original response reference; full-history fallback restores the prompt without duplication. <!-- @test: preseed/agents/pi/test/codex-prompt-cache.test.mjs (REQ-AGENT-238: ${kind} WebSocket continuation sends only delta and reconnect restores developer prefix) -->

**Constraints:**

- Use the upstream provider without a Codeflare prompt-cache backport. See [upstream source provenance](../../documentation/references/pi-packages.md#native-codex-prompt-caching).
- Other providers, request options, streaming and cancellation semantics remain unchanged.
- Cacheable wire placement is not proof of a live cache hit, reduced cost or successful deployed adoption.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents)

**Verification:** Automated: [codex-prompt-cache.test.mjs](../../preseed/agents/pi/test/codex-prompt-cache.test.mjs)

**Status:** Implemented

---

### REQ-AGENT-233: Agent image bake exclusions and IDE inventory

**Intent:** Agent image preparation preserves the Codex/Copilot bake exclusions and verifies the selected Claude IDE inventory.

**Applies To:** User

**Acceptance Criteria:**

1. Codex and Copilot skip the V8 compile-cache bake. <!-- @impl: Dockerfile::NODE_COMPILE_CACHE --> <!-- @manual -->
2. Images that select Claude Code verify the official IDE extension and bundled executable; images that omit Claude Code verify an empty Claude inventory. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::main --> <!-- @manual: Build an image with and without Claude Code and inspect the packaged-image evidence. -->

**Constraints:**

- Agent CLI versions move only through reviewed lockfile bump PRs after the configured cooldown.
- Major version jumps remain compatibility-sensitive and require normal review and CI.

**Priority:** P0

**Dependencies:** None.

**Verification:** Manual: [Selected agent image acceptance](../../documentation/lanes/container.md#selected-agent-image-acceptance)

**Status:** Implemented

---

### REQ-AGENT-218: Bounded Pi Questionnaire Wait

**Intent:** An unanswered Pi questionnaire must not block the session indefinitely.

**Applies To:** User

**Acceptance Criteria:**

1. One five-minute deadline, starting at the first rendered questionnaire or native dialog, completes the invocation with only the first authored option for each unanswered single- or multi-select question and releases its TUI/native-dialog wait. <!-- @impl: scripts/rpiv-question-timeout.mjs::withQuestionnaireDeadline --> <!-- @impl: scripts/rpiv-question-timeout.mjs::defaultQuestionnaireAnswers --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC1/AC4 / REQ-AGENT-220 AC2: ${mode} selects option one only after five unanswered minutes) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC3: ${mode} retains completed answers and defaults only unanswered questions on one deadline) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC1: the five-minute deadline starts at the mounted questionnaire, not the queued host request) -->
2. An option or custom answer submitted before expiry completes normally without waiting for the deadline. <!-- @impl: scripts/rpiv-question-timeout.mjs::withQuestionnaireDeadline --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC2 / REQ-AGENT-219 AC1/AC4: ${mode} preserves ${action} before timeout and isolates the next invocation) -->
3. Timeout preserves completed answers, manual multiple selections, and saved or currently edited notes. <!-- @impl: scripts/rpiv-question-timeout.mjs::defaultQuestionnaireAnswers --> <!-- @impl: scripts/patch-rpiv-question-timeout.mjs::patchQuestionnaireTimeout --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC3: ${mode} retains completed answers and defaults only unanswered questions on one deadline) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC3: TUI timeout preserves completed and currently edited notes) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC3: ${mode} preserves manual multiple selections while defaulting another question) -->
4. Automatic answers remain identified individually and at result level and are never represented as manual responses. <!-- @impl: preseed/agents/pi/extensions/questionnaire-timeout-authorization.ts::questionnaireTimeoutAuthorization --> <!-- @impl: scripts/rpiv-question-timeout.mjs::defaultQuestionnaireAnswers --> <!-- @impl: scripts/rpiv-question-timeout.mjs::withQuestionnaireDeadline --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC3: ${mode} retains completed answers and defaults only unanswered questions on one deadline) -->

**Constraints:**

- Keep the first authored option as the timeout default; never reorder options to find a recommendation.
- Preserve all manual answers, previews, notes, global notes and tool details.
- Automatic provenance distinguishes how the answer was selected, not its authority. [REQ-AGENT-260](#req-agent-260-questionnaire-timeout-delegation) governs validation and delegation.
- Scope is the managed Pi questionnaire only, not Claude native questions, Plan questions, Impeccable, or unrelated UI dialogs.
- Keep dependency pins and archive integrity unchanged; do not modify restored user configuration.
- RPC wait release does not prove visual dialog dismissal in every external client.

**Priority:** P1

**Dependencies:** [REQ-AGENT-210](#req-agent-210-managed-extension-startup-preparation)

**Verification:** Automated: [questionnaire-timeout.test.mjs](../../preseed/agents/pi/test/questionnaire-timeout.test.mjs)

**Status:** Implemented

---

### REQ-AGENT-260: Questionnaire timeout delegation

**Intent:** A verified automatic first choice has the same authority as selecting that option, without asking again. Keep its automatic provenance under [REQ-AGENT-200](#req-agent-200-engineering-constitution-work-continuity).

**Applies To:** User

**Acceptance Criteria:**

1. Honor verified automatic `ask_user_question` choices without reconfirmation. Each must match the original question and its first authored option alone, single- or multi-select, recommended or not. <!-- @impl: preseed/agents/pi/extensions/questionnaire-timeout-authorization.ts::questionnaireTimeoutAuthorization --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout-authorization.test.mjs (uses the first ${multiSelect ? 'multi-select' : 'single-select'} domain without asking again, regardless of recommendation) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout-authorization.test.mjs (authorizes a verified recommended ${multiSelect ? 'multi-select' : 'single-select'} default) -->
2. Cancellation, errors and incomplete, inconsistent or unrecognized results supply no validated decisions or delegation. <!-- @impl: preseed/agents/pi/extensions/questionnaire-timeout-authorization.ts::questionnaireDecisions --> <!-- @impl: preseed/agents/pi/extensions/questionnaire-timeout-authorization.ts::questionnaireTimeoutAuthorization --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout-authorization.test.mjs (does not authorize ${name}) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout-authorization.test.mjs (rejects malformed multi-select: ${name}) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout-authorization.test.mjs (rejects an invalid manual row alongside a valid automatic choice as a unit) -->
3. Completed results expose decisions in question order with per-answer automatic or manual provenance. Only automatic choices receive timeout authorization; manual replies and notes remain intact. <!-- @impl: preseed/agents/pi/extensions/questionnaire-timeout-authorization.ts::questionnaireDecisions --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout-authorization.test.mjs (authorizes only automatic answers in a mixed result without changing manual answers or notes) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout-authorization.test.mjs (returns completed manual option and multi replies without adding timeout authorization) -->

**Constraints:**

- Delegation covers only the choice offered.
- Preserve manual-only gates, required checks, protected server grants, security boundaries and platform constraints.
- Do not modify manual answers, previews, notes or tool details.
- Ship only manifest-listed managed TypeScript in both Pi modes through the existing public `tool_result` hook; preserve deadlines/helpers, upstream bytes, SDK, dependencies, pins and user configuration.
- Only the managed Pi questionnaire is in scope, not Claude native questions, Plan, Impeccable or other dialogues.

**Priority:** P1

**Dependencies:** [REQ-AGENT-218](#req-agent-218-bounded-pi-questionnaire-wait)

**Verification:** Automated: [questionnaire-timeout-authorization.test.mjs](../../preseed/agents/pi/test/questionnaire-timeout-authorization.test.mjs)

**Status:** Implemented

---

### REQ-AGENT-219: Pi Questionnaire Cancellation and Isolation

**Intent:** Questionnaire deadlines must not replace cancellation or error outcomes or interfere with another questionnaire.

**Applies To:** User

**Acceptance Criteria:**

1. Explicit cancellation or execution abort releases the active wait without defaulting unanswered questions. <!-- @impl: scripts/rpiv-question-timeout.mjs::withQuestionnaireDeadline --> <!-- @impl: scripts/patch-rpiv-question-timeout.mjs::patchQuestionnaireTimeout --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC2 / REQ-AGENT-219 AC1/AC4: ${mode} preserves ${action} before timeout and isolates the next invocation) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-219 AC1/AC5: ${mode} abort preserves completed answers without defaulting unanswered questions) -->
2. An already-aborted execution opens no questionnaire. <!-- @impl: scripts/rpiv-question-timeout.mjs::withQuestionnaireDeadline --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-219 AC2/AC3: ${mode} never manufactures answers for aborted or invalid questions) -->
3. Missing UI and invalid-question outcomes remain errors, never automatic answers. <!-- @impl: scripts/patch-rpiv-question-timeout.mjs::patchQuestionnaireTimeout --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-219 AC3: absent UI remains an error, not automatic approval) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-219 AC2/AC3: ${mode} never manufactures answers for aborted or invalid questions) -->
4. One invocation's completion or expiry cannot finish or cancel a questionnaire in another invocation or SDK session. <!-- @impl: scripts/rpiv-question-timeout.mjs::withQuestionnaireDeadline --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC2 / REQ-AGENT-219 AC1/AC4: ${mode} preserves ${action} before timeout and isolates the next invocation) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-218 AC3: ${mode} retains completed answers and defaults only unanswered questions on one deadline) --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-219 AC4: independent SDK sessions retain independent deadlines) -->
5. Cancellation retains answers completed before the execution abort. <!-- @impl: scripts/patch-rpiv-question-timeout.mjs::patchQuestionnaireTimeout --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (REQ-AGENT-219 AC1/AC5: ${mode} abort preserves completed answers without defaulting unanswered questions) -->

**Constraints:**

- Scope remains the managed Pi questionnaire under [REQ-AGENT-218](#req-agent-218-bounded-pi-questionnaire-wait).

**Priority:** P1

**Dependencies:** [REQ-AGENT-218](#req-agent-218-bounded-pi-questionnaire-wait)

**Verification:** Automated: [questionnaire-timeout.test.mjs](../../preseed/agents/pi/test/questionnaire-timeout.test.mjs)

**Status:** Implemented

---

### REQ-AGENT-220: Managed Questionnaire Preparation

**Intent:** Managed startup preparation must retain the bounded-questionnaire policy through supported lifecycle transitions.

**Applies To:** System

**Acceptance Criteria:**

1. Preparation rejects an unreviewed package identity, version or source layout before changing any installed questionnaire artifact. <!-- @impl: scripts/patch-rpiv-question-timeout.mjs::patchQuestionnaireTimeout --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (source allowlist rejects) --> <!-- @test: host/__tests__/pi-questionnaire-exposure.test.js (REQ-AGENT-220 AC1: reject questionnaire activation drift before writing any prepared artifact) -->
2. Repeated preparation retains the bounded wait. A descriptive header must not invalidate an otherwise valid interview or change question, option or answer semantics. <!-- @test: host/__tests__/pi-questionnaire-exposure.test.js (REQ-AGENT-220 AC2: a descriptive header preserves the whole interview and option validation) --> <!-- @impl: scripts/patch-rpiv-question-timeout.mjs::patchQuestionnaireTimeout --> <!-- @test: preseed/agents/pi/test/questionnaire-timeout.test.mjs (selects option one only after five unanswered minutes) -->
3. Image construction retains the bounded-questionnaire policy. <!-- @impl: Dockerfile::patch-rpiv-question-timeout --> <!-- @manual: Build the complete image and exercise its installed questionnaire deadline before deployment. -->
4. Supported package updates retain the bounded-questionnaire policy. <!-- @impl: entrypoint.sh::update_pi_and_codex_when_fast_start_disabled --> <!-- @test: host/__tests__/rpiv-bump-gate.test.js (RPIV bump publishes only after both installation trees pass patched startup) -->
5. Supported runtime repair restores the bounded-questionnaire policy. <!-- @impl: entrypoint.sh::update_pi_and_codex_when_fast_start_disabled --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (restores a real locked installation and reports unrecoverable repair) -->

**Constraints:**

- Reviewed upstream pins and archive integrity remain unchanged.
- Preparation failure cannot be treated as successful policy installation.

**Priority:** P1

**Dependencies:** [REQ-AGENT-210](#req-agent-210-managed-extension-startup-preparation), [REQ-AGENT-218](#req-agent-218-bounded-pi-questionnaire-wait)

**Verification:** Automated: [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js), [rpiv-bump-gate.test.js](../../host/__tests__/rpiv-bump-gate.test.js), [questionnaire-timeout.test.mjs](../../preseed/agents/pi/test/questionnaire-timeout.test.mjs); Manual: [Agent packaged-runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

### REQ-AGENT-210: Managed Extension Startup Preparation

**Intent:** Managed Pi extensions must be prepared for startup before an image can be published.

**Applies To:** User

**Acceptance Criteria:**

1. Image construction prepares both managed extensions for startup and fails when either required startup cache is absent. <!-- @impl: Dockerfile::subagents_source --> <!-- @impl: Dockerfile::mcp_source --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/pi-lockstep.test.js (declares, warms, and re-verifies each locked package entrypoint) --> <!-- @test: host/__tests__/pi-lockstep.test.js (REQ-AGENT-152/REQ-AGENT-210: rejects missing managed startup caches) -->

2. Image construction rejects missing path-correct caches for local TypeScript extensions, Open TUI, the RPIV trio, and the Pi Web handoff extension at its installed path. The native JavaScript web-access entrypoint follows AC4's required native-import evidence. <!-- @test: host/__tests__/pi-lockstep.test.js (declares, warms, and re-verifies each locked package entrypoint) --> <!-- @impl: Dockerfile::advisor_source --> <!-- @impl: Dockerfile::open_tui_source --> <!-- @impl: Dockerfile::web_source --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/pi-lockstep.test.js (rejects a local cache warmed at the wrong path despite a matching basename) --> <!-- @test: host/__tests__/pi-lockstep.test.js (REQ-AGENT-152/REQ-AGENT-210: rejects missing managed startup caches) --> <!-- @test: host/__tests__/pi-lockstep.test.js (rejects a missing cache for the installed Pi Web handoff extension) -->
3. Image warming and fresh replay use the shipped Pi launcher when present. Replay must hit every managed TypeScript entrypoint and admitted Hermes without dependency misses. An extension-load error in either pass fails the build even with exit code zero. <!-- @impl: Dockerfile::hermes_source --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/jiti-warm-reuse.test.js (REQ-AGENT-210: image extension cache reuse) --> <!-- @test: host/__tests__/pi-lockstep.test.js (REQ-AGENT-210: warms the admitted Hermes dependency at its installed path through the shipped CLI) -->
4. Native JavaScript entrypoints and declared helper dependencies are warmed without requiring a JITI artifact; their native import must be observed. <!-- @impl: Dockerfile::context_source --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/jiti-warm-reuse.test.js (warms native JavaScript without requiring a nonexistent JITI artifact) -->
5. Managed extension dependency compatibility survives image construction, startup updates and repair without changing unrelated package metadata. <!-- @impl: scripts/patch-rpiv-host-peers.mjs::patchRpivHostPeers --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyRpivExtensionStartup --> <!-- @impl: entrypoint.sh::update_pi_and_codex_when_fast_start_disabled --> <!-- @impl: scripts/verify-rpiv-host-peers.mjs::verifyRpivExtensionStartup --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @test: host/__tests__/rpiv-host-peers.test.js (REQ-AGENT-210: RPIV declares host TypeBox as a wildcard peer without changing other package contracts) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-210: Fast Start updates cannot restore conflicting RPIV host dependencies) -->

6. Packaged startup loads advisor, questionnaire and todo tools without dependency warnings or extension errors. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyRpivExtensionStartup --> <!-- @test: preseed/agents/pi/test/enterprise-routing.test.mjs (REQ-AGENT-210 AC6: image-prepared RPIV packages load actual pinned tools without warnings) -->
7. Incompatible managed-extension candidates fail before remote branch publication. <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @test: host/__tests__/rpiv-bump-gate.test.js (RPIV bump leaves the remote branch absent when qualification fails: ${failure} (${packageName})) -->

**Constraints:**

- Image warming loads resources without requesting model completions.
- Native-import evidence is not a V8 cache-hit measurement or an end-to-end startup-time guarantee.
- Restored user content that differs from the image may legitimately require new compilation.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents), [REQ-AGENT-234](#req-agent-234-managed-warm-helper-ownership-and-maintenance-isolation)

**Verification:** Automated: [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js), [jiti-warm-reuse.test.js](../../host/__tests__/jiti-warm-reuse.test.js), [pi-lockstep.test.js](../../host/__tests__/pi-lockstep.test.js), [rpiv-bump-gate.test.js](../../host/__tests__/rpiv-bump-gate.test.js), [rpiv-host-peers.test.js](../../host/__tests__/rpiv-host-peers.test.js), [enterprise-routing.test.mjs](../../preseed/agents/pi/test/enterprise-routing.test.mjs)

**Status:** Implemented

---

### REQ-AGENT-339: Classic Code image prewarm

**Intent:** Avoid recompiling managed startup resources when a fresh Classic Code process launches.

**Applies To:** User

**Acceptance Criteria:**

1. A fresh launch of the shipped CLI with its managed preflight accepts the baked Node entrypoints and CLI chunks. <!-- @impl: image/pi-web/warm-compile-cache.mjs::warmClassic --> <!-- @test: image/pi-web/warm-compile-cache.mjs (verifyClassicReplay) -->
2. The same launch reuses the installed Jiti transforms for Pi Web handoff, Advanced handover and the MCP adapter’s deferred onboarding, initialization and OAuth modules without a cache miss. Warming imports these libraries without connecting to servers or starting authentication. <!-- @impl: image/pi-web/warm-compile-cache.mjs::warmClassic --> <!-- @test: image/pi-web/warm-compile-cache.mjs (verifyClassicReplay) -->
3. Only the Classic CLI main thread installs the prompt counter. Code Mode workers inheriting the preload can start, discover tools and call them without a CLI script path. <!-- @impl: image/pi-web/native-preflight.mjs::installPromptPreflight --> <!-- @test: host/__tests__/pi-runtime-pins.test.js (REQ-AGENT-272 AC3: Classic Code Mode discovers and calls tools without inheriting the terminal probe) -->

**Constraints:** Load resources offline without invoking handover or onboarding actions, opening a writer or calling a model.

**Priority:** P1

**Dependencies:** [REQ-AGENT-210](#req-agent-210-managed-extension-startup-preparation)

**Verification:** Automated: [Classic cache replay](../../image/pi-web/warm-compile-cache.mjs), [Classic worker startup](../../host/__tests__/pi-runtime-pins.test.js)

**Status:** Implemented

---

### REQ-AGENT-307: Advisor release qualification

**Intent:** Publish only Advisor candidates compatible with the managed Vibe picker.

**Applies To:** Admin

**Acceptance Criteria:**

1. Before publishing an Advisor bump, Shadow Pins requires the compatibility transform and verifies paging, save and cancel without mutation in both SDK trees. Failure publishes no branch. <!-- @impl: scripts/patch-rpiv-advisor-picker.mjs::patchRpivAdvisorPicker --> <!-- @impl: .github/workflows/bump-shadow-pins.yml::pi-extensions --> <!-- @impl: scripts/verify-rpiv-host-peers.mjs::verifyRpivExtensionStartup --> <!-- @test: scripts/ci/smoke-openvscode-sidebar-image.mjs (verifyRpivAdvisorPicker) --> <!-- @test: host/__tests__/rpiv-bump-gate.test.js (REQ-AGENT-307 AC1: Shadow Pins rejects incompatible Advisor ${failure} before publication) -->

**Constraints:** Qualification does not request inference.

**Priority:** P1

**Dependencies:** [REQ-AGENT-210](#req-agent-210-managed-extension-startup-preparation)

**Verification:** Automated: [RPIV bump gate](../../host/__tests__/rpiv-bump-gate.test.js), [Picker qualification](../../scripts/ci/smoke-openvscode-sidebar-image.mjs)

**Status:** Implemented

---

### REQ-AGENT-234: Managed warm helper ownership and maintenance isolation

**Intent:** Managed startup warming imports helpers through their owning extensions without running transcript maintenance.

**Applies To:** User

**Acceptance Criteria:**

1. Helpers are imported through their owning extension, not registered as extension factories. <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/jiti-warm-reuse.test.js (qualifies a native helper through its importing extension without registering another factory) --> <!-- @test: host/__tests__/jiti-warm-reuse.test.js (rejects an advertised native dependency that the extension never imports) -->
2. Warming never runs transcript maintenance. <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/jiti-warm-reuse.test.js (REQ-AGENT-234 AC2: real Pi warming preserves an eligible transcript without staging maintenance) -->

**Constraints:**

- Image warming loads resources without requesting model completions.
- Native-import evidence is not a V8 cache-hit measurement or an end-to-end startup-time guarantee.
- Restored user content that differs from the image may legitimately require new compilation.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents)

**Verification:** Automated: [jiti-warm-reuse.test.js](../../host/__tests__/jiti-warm-reuse.test.js)

**Status:** Implemented

---

### REQ-AGENT-350: Read-only Pi execution graph

**Intent:** See current task progress, dependencies and blockers without starting or changing work.

**Applies To:** User

**Acceptance Criteria:**

1. In Default and Advanced, capability recommends the on-demand execution-graph skill for “Show execution graph.”, “task graph”, “Tasks & Graphs”, “task dependencies”, “visualize progress” and “what is blocking execution”. A repository graph query alone must not suggest it. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::searchCapabilities --> <!-- @impl: preseed/agents/pi/skills/execution-graph/SKILL.md::Execution graph --> <!-- @test: host/__tests__/agent-seed-core.test.js (REQ-AGENT-095: routes the selected Pi inventory without exposing explicit-only workflows) -->
2. Every ASCII diagram includes a status legend, task IDs, short titles, directed prerequisite edges and boxes around active tasks. <!-- @impl: preseed/agents/pi/skills/execution-graph/SKILL.md::ASCII graph --> <!-- @manual: Trace the same fork and join in compact and full views, including the legend and active box. -->
3. Distinguish checking, accepted, reopened and unverified from task status. Explain blockers from current evidence. Report a confirmed pause without inferring acceptance or a pause from missing feedback. <!-- @impl: preseed/agents/pi/skills/execution-graph/SKILL.md::Live snapshot --> <!-- @manual: Compare the tree to current Validator feedback, then repeat with validation paused. -->
4. Distinguish an empty list from an unavailable read. Neither case reconstructs work from history. <!-- @impl: preseed/agents/pi/skills/execution-graph/SKILL.md::Live snapshot --> <!-- @manual: Compare empty and denied reads and verify no fallback or mutation. -->
5. Lead the graph with counts of unique nondeleted tasks and completions. Count only explicitly reported acceptances. <!-- @impl: preseed/agents/pi/skills/execution-graph/SKILL.md::ASCII graph --> <!-- @manual: Check totals with a shared prerequisite, a deletion and two completions but only one acceptance. -->
6. In both Pi modes, keep the execution graph skill out of the permanent prompt. <!-- @impl: scripts/agent-seed-core.mjs::finalizePiSkillDiscovery --> <!-- @test: host/__tests__/agent-seed-core.test.js (REQ-AGENT-095: routes the selected Pi inventory without exposing explicit-only workflows) -->
7. Unless explicitly overridden, use compact diagrams (settled branches may collapse) on phones or at unknown widths, and full diagrams (all nodes and direct edges) at known desktop widths. <!-- @impl: preseed/agents/pi/skills/execution-graph/SKILL.md::ASCII graph --> <!-- @manual: Compare default views for phone, desktop and unknown widths, then request the opposite view. -->

**Constraints:** Only inspect the current session. No Graphify, task changes, workflow controls, execution or new persistence.

**Priority:** P2

**Dependencies:** [REQ-AGENT-095](#req-agent-095-compact-pi-skill-catalog), [REQ-AGENT-081](#req-agent-081-rpiv-todo-session-isolation), [REQ-AGENT-341](#req-agent-341-optional-todo-validation)

**Verification:** Automated: [Pi discovery](../../host/__tests__/agent-seed-core.test.js); Manual: [Execution graph acceptance](../../documentation/lanes/preseed.md#execution-graph-acceptance)

**Status:** Implemented

---

### REQ-AGENT-348: Live Todo intake during execution

**Intent:** Keep the current task self-contained as the user changes or adds work.

**Applies To:** Agent

**Acceptance Criteria:**

1. Try the authorized same-ID correction, honoring existing pauses. On refusal, stop, report status and cause, and request action once. Request pauses only for explicit current Validator locks. After temporary pauses, verify corrections and both dependency directions, then immediately explain how to resume. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Continuity --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-348 AC1: a locked correction directs the agent to stop, not queue a replacement) --> <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Changes during execution --> <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Validator in Default and Advanced --> <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Before creating or changing a task --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::hint --> <!-- @manual: Compare the amended ID and retained obligations with the original request; check the active, already paused and unrelated refusal cases in documentation/lanes/preseed.md. -->
2. Immediately track each independent deliverable, including small fixes and batch items. Specify scope, constraints, exclusions, feasible checks and acceptance. Plans guide execution only. Answer questions without tracking them and continue current work unless reprioritized. <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Changes during execution --> <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Before creating or changing a task --> <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Vault-plan task contract --> <!-- @impl: preseed/agents/pi/skills/planning/SKILL.md::4. Self-review, then stage TODOs --> <!-- @manual: Ask why a check failed, then request an explanation and a fix. Expect no task for the question and one for the fix. Check each item remains actionable and verifiable without its plan pointer. -->
3. For “execute all open tasks”, consult the live list at handoffs and before finishing so later additions and reopened tasks remain in scope. <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Changes during execution --> <!-- @manual: Observe task selection and completion without intervention after activation. -->
4. Immediately implement and test ready, authorized additions in isolation during review or CI. Include them with accepted fixes in the next authorized push and review unless the user explicitly separates them. <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Changes during execution --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::ROUND_DIRECTIVE --> <!-- @manual: Observe work starting during review with the reviewed checkout clean, then trace the addition to the next push. -->
5. Before pushing, compare live tasks with outgoing commits and outstanding changes. <!-- @impl: preseed/agents/pi/skills/pr-workflow/SKILL.md::Session handover before a push (Advanced Pi only) --> <!-- @manual: Leave a requested file untracked and confirm the push waits for its inclusion. -->
6. Keep delivery open until the remote head and its required review and CI results are verified. <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Changes during execution --> <!-- @manual: Check delivery status before and after the remote verdicts. -->
7. On every task addition, immediately reconcile the live graph with the new task’s prerequisites and affected dependents, including existing delivery gates. <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Every task addition --> <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Continuity --> <!-- @manual: Compare both directions in the live list after adding dependent and independent work. -->

**Constraints:**

- Verify requested removal before queuing a replacement.
- Never claim false completion or promise pending work cannot run.
- Retain unaffected requirements, feasible checks, deliverables and decisions, including automatic provenance.
- Each task covers one independently reviewable outcome and its edge cases. Release gates depend on these tasks instead of rechecking the whole release. Validator checks intent, not test or delivery receipts. <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Before creating or changing a task --> <!-- @manual: Check an ordinary batch and a delivery task without validation metadata. -->
- Respect explicit scope, dependencies and stops.
- Validator does not select the next task.

**Priority:** P1

**Dependencies:** [REQ-AGENT-200](#req-agent-200-engineering-constitution-work-continuity), [REQ-AGENT-260](#req-agent-260-questionnaire-timeout-delegation)

**Verification:** Manual: [Task validation acceptance](../../documentation/lanes/preseed.md#task-validation-acceptance)

**Status:** Implemented

---

### REQ-AGENT-341: Optional Todo validation

**Intent:** Prevent drift, scope expansion and overengineering before advancing to other work. Leave implementation review to PR reviewers.

**Applies To:** User

**Acceptance Criteria:**

1. Both Pi modes start Validator paused on every session entry, including user forks, resume and reload. Compaction alone preserves activation. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::todoValidator --> <!-- @manual: Check activation on each live entry in both modes. --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC1: ${mode} seed loads its own opt-in validator) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC1: default off, incompatible images and child sessions never start checks) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC1: a persisted SDK fork restores feedback but not activation, even after resume or reload) -->
2. A validated transition into completion, direct or nested, admits one check after commit. Admission failure saves none of the update. A deferred failure can reopen only that exact completion, preserving later unrelated edits and task IDs. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::launch --> <!-- @test: host/__tests__/rpiv-todo-completion.test.js (REQ-AGENT-341 AC1–6: SDK codemode and the actual isolated Validator reconcile a delayed result on disk) --> <!-- @test: host/__tests__/rpiv-todo-completion.test.js (REQ-AGENT-341: guards see isolated merged candidates; refusal or failure persists none of the edit) --> <!-- @impl: scripts/patch-rpiv-todo-completion.mjs::patchRpivTodoCompletion --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC2/3/4: delayed isolated rejection reopens A without losing B, then accepts fresh proof quietly) -->
3. Compare a compact sample of local work only against the current task. External references are not requirements. No check declarations, receipts, chat or citations are required. <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::buildPacket --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-341 AC3: task intent and actual edits exclude external instructions) --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-347 AC2/3: only choices recorded on the current task reach review, even across pause and compaction) -->
4. Direct and nested completion waits for the assigned Validator. While unresolved, only that task or necessary open prerequisites may advance. Pause releases the wait without granting acceptance. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::progressionBlock --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC4: a queued native Validator starts later and applies its verdict without relaunching) --> <!-- @test: host/__tests__/pi-validator-evidence-repair.test.js (REQ-AGENT-341 AC4: adding a prerequisite preserves the outstanding gate) -->
5. Use one intent verdict. Reopen for a concrete departure from the requested outcome, unrequested scope or unnecessary complexity, not a missing test, speculative edge case or implementation preference. <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::assess --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-341 AC5: only alignment or a specific departure can settle the task) --> <!-- @manual: Run the three drift examples in Task validation acceptance. -->
6. Stale or duplicate results cannot affect corrected, edited, cleared, deleted or replaced tasks. Branch changes, compaction, reload, cancellation and disable revoke obsolete authority without implying acceptance. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::restore --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::finish --> <!-- @test: host/__tests__/rpiv-todo-completion.test.js (REQ-AGENT-341: ${stale} revokes the previous completion handle) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC6: revoked ${mode} outcomes cannot resurrect or approve stale work) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC6: malformed persisted feedback cannot become an approval or a display reason) --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-341 AC6/7: amending the checking Todo revokes delayed acceptance and its final wait) --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-341 AC3/6: editing ${subject} leaves checking sibling ${sibling} alone) --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-341 AC3/6: a checking correction revokes only that attempt and uses current intent) --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-341 AC6/7: a correction to the last checking task cancels its final wait) -->
7. Acceptance starts no agent turn except to release an owned final wait once. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::flush --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-341 AC7: Validator releases only a live final Goal wait (${outcome})) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC7: only the last acceptance releases a live final wait, never an unsolicited wake) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC7: pausing after a final wait cancels the wake, not the independent verdict) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC7: replacing an active Goal revokes its ${delayed ? 'deferred' : 'live'} wake) --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-341 AC6/7: amending the checking Todo revokes delayed acceptance and its final wait) --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-341 AC6/7: a correction to the last checking task cancels its final wait) -->

**Constraints:**

- Use the existing background admission limit and configured provider. No new scheduler, untrusted path reads, secrets, full transcripts or cross-session evidence. Feedback is quoted data, not authority.
- Keep native task statuses, one task list, independent continuations and existing review, approval and delivery gates. No model calls for validation while off.
- The image-only [completion bridge](../../documentation/decisions/README.md#ad165-temporary-todo-completion-hook) rejects unrecognized package bytes before modification and is removed when the pinned release supplies equivalent behavior.

**Priority:** P1

**Dependencies:** [REQ-AGENT-081](#req-agent-081-rpiv-todo-session-isolation), [REQ-AGENT-293](#req-agent-293-managed-goal-alongside-todo-loop), [REQ-AGENT-260](#req-agent-260-questionnaire-timeout-delegation)

**Verification:** Automated: [Completion bridge](../../host/__tests__/rpiv-todo-completion.test.js), [Evidence](../../host/__tests__/pi-todo-validator-packet.test.js), [Queue](../../host/__tests__/pi-subagents-notifications.test.js), [Validator](../../host/__tests__/pi-todo-validator.test.js), [Recovery](../../host/__tests__/pi-todo-validator-recovery.test.js), [Choices](../../host/__tests__/pi-todo-validator-decisions.test.js), [Goal](../../host/__tests__/pi-goal-review-control-patch.test.js), [Loop](../../host/__tests__/pi-todo-loop-default-pause.test.js); Manual: [Task validation acceptance](../../documentation/lanes/preseed.md#task-validation-acceptance)

**Status:** Implemented

---

### REQ-AGENT-352: Native Validator subagent

**Intent:** Let the user inspect the isolated intent check and its verdict.

**Applies To:** User

**Acceptance Criteria:**

1. Pi lists the background `todo-validator` as `Validator · Todo #<id>`. Its transcript shows the assignment and verdict. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::launch --> <!-- @test: host/__tests__/pi-validator-native.test.js (REQ-AGENT-341 AC2/3/4 and REQ-AGENT-352: visible Pi verdict reopens A, a fresh child accepts A before B starts (${mode})) --> <!-- @manual: documentation/lanes/preseed.md#task-validation-acceptance -->
2. After registry reload, launch only the matching managed Validator for Todo reviews. Otherwise no fallback receives evidence and the Todo returns to pending as Unverified. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::patchPiSubagentsNotifications --> <!-- @test: host/__tests__/pi-validator-native.test.js (REQ-AGENT-341 AC2/3/4 and REQ-AGENT-352: visible Pi verdict reopens A, a fresh child accepts A before B starts (${mode})) --> <!-- @test: host/__tests__/pi-validator-native.test.js (REQ-AGENT-352 AC2: no fallback receives evidence after registry reload (${replacement})) -->
3. The child uses the current model and reasoning without inherited conversation, tools, project agents or ambient instructions. Project trust never enables project extensions in Validator. <!-- @test: host/__tests__/pi-validator-native.test.js (REQ-AGENT-352 AC3: native children respect project trust (${trusted}) and Validator excludes project extensions) --> It receives only the evaluation policy and frozen task packet, which credits only the exact prerequisite versions previously accepted. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::patchPiSubagentsNotifications --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::admit --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::buildPacket --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-352 AC3: dependent review sees only prior acceptance of the exact prerequisite (${state})) --> <!-- @test: host/__tests__/pi-validator-native.test.js (REQ-AGENT-341 AC2/3/4 and REQ-AGENT-352: visible Pi verdict reopens A, a fresh child accepts A before B starts (${mode})) -->
4. Only the assigned child’s result can settle that completion. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::observeChild --> <!-- @test: host/__tests__/pi-validator-native.test.js (REQ-AGENT-341 AC6: another native child returning a valid verdict for the same attempt cannot settle A) -->
5. Terminal and Pi Web show one compact notification per current verdict with the Todo number, title and Accepted, Reopened or Unverified outcome. For non-acceptance include a short reason identifying known failure categories without raw errors or speculative provider blame. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::notifyVerdict --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::failureReason --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-352 AC5: report the assigned failure category without leaking child content) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-352 AC5: display one compact unverified notice without provider details) --> <!-- @test: host/__tests__/pi-validator-native.test.js (REQ-AGENT-341 AC2/3/4 and REQ-AGENT-352: visible Pi verdict reopens A, a fresh child accepts A before B starts (${mode})) --> <!-- @manual: documentation/lanes/preseed.md#task-validation-acceptance -->
6. The parent receives no duplicate background completion message for a Validator. Other subagent notifications remain unchanged. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::patchPiSubagentsNotifications --> <!-- @test: host/__tests__/pi-subagents-notifications.test.js (REQ-AGENT-352 AC6: suppress duplicate parent messages without hiding sibling outcomes) -->
7. An attributed concrete deviation yields Reopened. An invalid, failed or stale run is Unverified, never a defect or approval. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::finish --> <!-- @test: host/__tests__/pi-todo-validator-recovery.test.js (REQ-AGENT-352 AC7: invalid evaluator output is not an implementation finding) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-341](#req-agent-341-optional-todo-validation)

**Verification:** Automated: [Native Pi](../../host/__tests__/pi-validator-native.test.js), [Validator](../../host/__tests__/pi-todo-validator.test.js), [Prerequisites](../../host/__tests__/pi-todo-validator-decisions.test.js), [Notifications](../../host/__tests__/pi-subagents-notifications.test.js), [Verdicts](../../host/__tests__/pi-todo-validator-packet.test.js), [Recovery](../../host/__tests__/pi-todo-validator-recovery.test.js); Manual: [Task validation acceptance](../../documentation/lanes/preseed.md#task-validation-acceptance)

**Status:** Implemented

---

### REQ-AGENT-349: Todo checkout trust

**Intent:** Bind a lightweight intent check to the current workspace, not a history of Git revisions.

**Applies To:** User

**Acceptance Criteria:**

1. Sample only regular workspace files. Exclude Vault and declared local plans, including legacy hints. Reject traversal and links. For external or private files including JSONL, share only the operation without reading or disclosing paths or contents. <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-349 AC1: local Vault plan files cannot leak through old file hints or edits) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-349 AC1: file operations outside excerpt scope count without forwarding paths or contents) --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::buildPacket --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-349 AC1: never follow linked or private work paths) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-349 AC1: observed local plan references cannot qualify as work or affect settlement) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-349 AC1: complete execution paths in prose and labels exclude reads and edits) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-349 AC1: a requested local plan deliverable counts only as an operation) -->
2. Discard a delayed verdict if sampled work or its checkout changed during validation, not for changes to referenced plans. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::finish --> <!-- @test: host/__tests__/pi-todo-validator-recovery.test.js (REQ-AGENT-349 AC2: changed work or checkout invalidates the running assignment) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-349 AC2: legacy plan locations and file hints never enter a restored assignment) -->
3. Work in a new project without a repository, after initialization and after commit without reauthoring tasks or replaying commands. <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::checkout --> <!-- @test: host/__tests__/pi-todo-validator-recovery.test.js (REQ-AGENT-349 AC3: starting a repository needs no special recovery) -->

**Constraints:** No repository-controlled command execution, automatic repository crawl or baseline blob collection.

**Priority:** P1

**Dependencies:** [REQ-AGENT-341](#req-agent-341-optional-todo-validation)

**Verification:** Automated: [Checkout safety](../../host/__tests__/pi-todo-validator-recovery.test.js), [Paths](../../host/__tests__/pi-todo-validator-packet.test.js)

**Status:** Implemented

---

### REQ-AGENT-347: Todo validation evidence and safe recovery

**Intent:** Keep assignments small and scoped to one current task, including across long sessions.

**Applies To:** User

**Acceptance Criteria:**

1. Bound each serialized assignment to 16 KiB before inference, including escaped text. Prefer small current excerpts over manuals or test logs. Keep the saved task intact. <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::buildPacket --> <!-- @test: host/__tests__/pi-validator-budget.test.js (REQ-AGENT-347 AC1: even large manuals and tool results use one small assignment) -->
2. Count completed interviews as activity, not authorization. Leave approval checks to the parent. Do not infer missing approval from an excerpt or send previous findings, chat, user inputs or sibling tasks. <!-- @impl: preseed/agents/pi/agents/todo-validator.md::Authority --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC2: a completed interview is work, not permission or raw answers) --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::session --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::buildPacket --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-347 AC2/3: only choices recorded on the current task reach review, even across pause and compaction) -->
3. Screen bounded files before extracting requested lines only. Keep unsafe files operation-only even for sensitive labels outside excerpts. Never reread rejected files at settlement or let their changes invalidate verdicts. Exclude commands and output. Never echo sensitive content in feedback. <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::buildPacket --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC3: legacy hints cannot reintroduce a rejected file at settlement) --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::focus --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::excerpt --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::safeText --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC3: exclude unsafe text, failed edits and shell output) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC3: a one-line read never sends neighbouring prose after replay) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC3: legacy reads stay on one line after replay and another edit) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC3: a focused ${kind} cannot expose a value below its sensitive label) -->
4. Paused corrections replace intent on the same ID. Cancel stale attempts and invalidate obsolete findings without waiving outstanding work. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::changed --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-347 AC4: editing a rejected task removes its obsolete finding and does not send it back) -->
5. Use declared plan paths solely to exclude samples. Never open references, parse headings or bind validation to plan contents. Missing, malformed, renamed and legacy references cannot block submission or change acceptance. <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::buildPacket --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC3: renamed headings do not block submission) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC5: missing or malformed references cannot block a locked task) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC5: an existing task with legacy section metadata needs no repair) -->
6. Preserve checks across rejected edits and independent additions. New work cancels obsolete final waits. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::revokeStaleWait --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-347 AC6: later additions cancel a final wait without cancelling another review) -->
7. Correct drift on the same task and check the new work without rewriting its intent. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::finish --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::admit --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC5: an unchanged resubmission cannot spin after rejection or fabricate acceptance) -->

**Constraints:** No secrets, full transcripts or cross-session context. A sample is not exhaustive proof.

**Priority:** P1

**Dependencies:** [REQ-AGENT-341](#req-agent-341-optional-todo-validation)

**Verification:** Automated: [Context](../../host/__tests__/pi-todo-validator-packet.test.js), [Budget](../../host/__tests__/pi-validator-budget.test.js), [Task decisions](../../host/__tests__/pi-todo-validator-decisions.test.js), [Lifecycle](../../host/__tests__/pi-todo-validator.test.js)

**Status:** Implemented

---

### REQ-AGENT-364: Validator work ownership

**Intent:** Keep each successful operation on its intended task when calls overlap or review interrupts other work.

**Applies To:** User

**Acceptance Criteria:**

1. Attribute successful work to the task selected at call admission, even when another task is selected or a prerequisite is added before the result arrives. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::session --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::changed --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC2: a delayed result stays with the task selected at tool admission) --> <!-- @test: host/__tests__/pi-validator-evidence-repair.test.js (REQ-AGENT-364 AC1: delayed work survives a prerequisite addition (${timing} Todo result)) -->
2. With multiple active tasks, require a fresh selection when PR remediation arrives and preserve the selected owner across compaction. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::workOwner --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC2: overlapping tasks keep work on the latest selection across compaction) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC2: overlapping remediation requires a fresh task selection and keeps sibling work separate) -->
3. Prevent work and completion for the same task from running concurrently, regardless of which call starts first. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::taskPolicy --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::session --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC2: a delayed result stays with the task selected at tool admission) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC2: a completion cannot race a later sibling edit) -->
4. Ignore late results from calls outstanding at pause, even after resume, without clearing unresolved findings. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::stop --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-347 AC4: pause revokes in-flight evidence but not a real rejection) -->
5. During replay, exclude only legacy observations first recorded while multiple tasks awaited selection after PR remediation. Repeated copies cannot qualify a task, but fresh work at the same location can. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::restore --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-364 AC5: retry excludes only unowned remediation work across cumulative checkpoints) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-364 AC5: ambiguous activity alone cannot qualify, but a fresh edit at the same location can) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-364 AC5: legacy reselection and intent replacement do not inherit old exclusions) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-364 AC5: legacy single-owner remediation survives replay) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-364 AC5: legacy promotion after reselection qualifies only the repeated edit) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-364 AC5: ambiguous reads cannot evict the only owned read from legacy replay) -->
6. When multiple Todos are active, local and remote Pi Remediation prompts direct the agent to reselect the owning Todo before any work calls, including parallel reads. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::REMEDIATION_TASK_SELECTION --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (rejects premature and stale submissions without table or FIX, then uses only accepted decisions once) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (turns a protected publication and independently terminal exact-head CI into visible finding-linked triage without local reviewers) -->

**Constraints:** Pausing validation does not cancel the underlying tools.

**Priority:** P1

**Dependencies:** [REQ-AGENT-347](#req-agent-347-todo-validation-evidence-and-safe-recovery), [REQ-AGENT-353](#req-agent-353-active-validator-task-management)

**Verification:** Automated: [Task selection and pause](../../host/__tests__/pi-todo-validator-packet.test.js), [Prerequisite additions](../../host/__tests__/pi-validator-evidence-repair.test.js)

**Status:** Implemented

---

### REQ-AGENT-353: Active Validator task management

**Intent:** Protect unresolved work while allowing task intake, remediation and safe cleanup.

**Applies To:** User

**Acceptance Criteria:**

1. Block task definition edits, including metadata changes and bundled updates. Allow standalone prerequisite additions to open tasks, not removals, missing IDs or cycles. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::taskPolicy --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC1: lock definitions without blocking intake or remediation) --> <!-- @test: host/__tests__/pi-validator-evidence-repair.test.js (REQ-AGENT-353 AC1: active additions preserve existing edges and native cycle protection) -->
2. Active Validator permits deleting only accepted or exempt completions. Denials identify Validator. Standalone clear requires all tasks eligible; with Validator off, explicit resets include open tasks. For subsets, remove only eligible matches, verify the list and explain blocked IDs. <!-- @impl: preseed/agents/pi/skills/rpiv-todo/SKILL.md::Cleanup --> <!-- @manual: Check mixed selections and resets in an authorized disposable session. --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC2: a mixed list can be cleared after Validator pauses without completing pending tasks) --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC2: concurrent cleanup cannot remove newly created work) --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::canDelete --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC2: cleanup permits accepted and unrelated completions, not unresolved work) --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC2: a paused full reset discards activity before identical ID reuse) -->
3. On activation or replay, return a current unresolved completion to pending. Do not reopen an unrelated completion reusing an ID. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::activate --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-341 AC6: recovery never reopens an unrelated completion reusing an ID) -->
4. On activation or replay, discard findings superseded by a definition change or ID reuse without granting acceptance or blocking progression or cleanup. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::activate --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::superseded --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::restore --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC4: a paused ${field} change supersedes ${prior} on ${entry}) --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-341 AC6: recovery never reopens an unrelated completion reusing an ID) -->
5. Keep normal reads, creation, progress and prerequisite additions. Never unlock metadata for repair or allow progress changes on a checking completion. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::taskPolicy --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC1: lock definitions without blocking intake or remediation) -->
6. Enable immediately without task repair. Only an explicit state change sends the current agent a hidden pause or resume message, steering active work or waking an idle agent without a user prompt. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::control --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC6: only explicit Validator transitions steer the agent privately) --> <!-- @test: host/__tests__/pi-validator-native.test.js (Validator wakes the idle agent without a visible user prompt (${mode})) --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::activate --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC6: plain and legacy tasks activate together without repair) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-AGENT-353 AC6: Chat enables plain tasks immediately and pause survives later edits) -->
7. Native Todo owns structure and graph integrity. Active Validator rejects unsafe or oversized intent before creation or prerequisite addition, reserving room for operation and dependency state. No partial intake or mandatory Validator fields. <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::intakeProblem --> <!-- @test: host/__tests__/pi-validator-budget.test.js (REQ-AGENT-353 AC7: reject unsafe or oversized proposals before locking any batch item) --> <!-- @test: host/__tests__/pi-validator-budget.test.js (REQ-AGENT-353 AC7: dependency subjects count before creation and standalone additions) --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::taskPolicy --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC7: ordinary batches use native atomic creation) -->

**Constraints:**

- Preserve native transitions for model calls.
- Only the current session’s Validator may recover its unresolved completion.
- Successful resets discard prior activity even when task IDs and definitions recur.

**Priority:** P1

**Dependencies:** [REQ-AGENT-341](#req-agent-341-optional-todo-validation)

**Verification:** Automated: [Task policy](../../host/__tests__/pi-todo-validator-policy.test.js), [Chat activation and pause](../../host/__tests__/session-wire-protocol.test.js), [Native completion](../../host/__tests__/rpiv-todo-completion.test.js); Manual: [Task validation acceptance](../../documentation/lanes/preseed.md#task-validation-acceptance)

**Status:** Implemented

---

### REQ-AGENT-356: Validator evidence preflight and repair

**Intent:** Remove the need for task evidence preflight and repair.

**Applies To:** User

**Acceptance Criteria:**

1. Use actual task-local work, not the task claim or a plan alone. Count successful shell work, including transcript export, without a second read, command text or output. <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-356 AC1: a shell-only transcript export can finish without a second read or exposing the session) --> Vault plan reads neither supply work nor expose content. Legacy hints never narrow away other edits. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::session --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/packet.ts::buildPacket --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-356 AC1: non-file delivery uses observed operations, never commands or receipts) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-356 AC1: neither claims nor a plan read count as work) --> <!-- @test: host/__tests__/pi-validator-evidence-repair.test.js (REQ-AGENT-356 AC1: a legacy file list cannot hide a scope expansion) --> <!-- @test: host/__tests__/pi-todo-validator-packet.test.js (REQ-AGENT-356 AC1: previous reads and distant work in one edited file remain visible) -->
2. Keep the successful operation when a focused checkout cannot be sampled. For missing work, identify Validator, task and recovery action without duplicating the terminal error. <!-- @test: host/__tests__/pi-todo-validator-recovery.test.js (REQ-AGENT-356 AC2: Classic accepts isolated checkout work after compaction without a second warning or reread) --> <!-- @test: host/__tests__/pi-todo-validator-recovery.test.js (REQ-AGENT-356 AC2: isolated edits remain private and visible alongside a) --> Retry on the same task with current work. Never require evidence edits, a waiver or a pause to resubmit. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::admit --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::activate --> <!-- @test: host/__tests__/pi-validator-evidence-repair.test.js (REQ-AGENT-356 AC2: retry on current work with no metadata mutation) --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-356 AC2: terminal reports missing input once and accepts a focused retry) -->

**Constraints:** Keep the [active definition lock](#req-agent-353-active-validator-task-management) and [checkout trust](#req-agent-349-todo-checkout-trust).

**Priority:** P1

**Dependencies:** [REQ-AGENT-353](#req-agent-353-active-validator-task-management), [REQ-AGENT-349](#req-agent-349-todo-checkout-trust)

**Verification:** Automated: [Task intake](../../host/__tests__/pi-validator-evidence-repair.test.js), [Work samples](../../host/__tests__/pi-todo-validator-packet.test.js), [Retry feedback](../../host/__tests__/pi-todo-validator-policy.test.js), [Checkout recovery](../../host/__tests__/pi-todo-validator-recovery.test.js)

**Status:** Implemented

---

### REQ-AGENT-344: Validator session feedback and delivery

**Intent:** Keep findings available to the owning user without interrupting other work.

**Applies To:** User

**Acceptance Criteria:**

1. After opt-in, Todo get shows the current finding across reentry, without printing a proof contract. Keep summaries short. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::restore --> <!-- @test: host/__tests__/pi-todo-validator-recovery.test.js (REQ-AGENT-344 AC1: get shows the current deviation after replay without proof instructions) -->
2. Background sessions cannot initiate Todo checks. Only the [assigned Validator](#req-agent-352-native-validator-subagent) performs the review. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::todoValidator --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC1: default off, incompatible images and child sessions never start checks) -->
3. Deliver one correction at a safe boundary without interrupting sibling work. Keep [user notifications](#req-agent-352-native-validator-subagent) separate from this correction. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::flush --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-344 AC3: a deferred correction reaches the next safe boundary once) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-344 AC3: a completion batch cannot skip validation or interrupt a running tool) -->
4. Neither verdict resumes stopped or superseded work. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::flush --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-344 AC4: a deferred rejection cannot wake ${change} work) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-344 AC4: ${loop} Loop and ${goal} Goal keep independent ownership) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC7: pausing after a final wait cancels the wake, not the independent verdict) -->
5. Pending validation keeps the Goal active and prevents success without overriding the Todo progression gate. Neither verdict completes a Goal. <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-344 AC5: pending validation prevents success but leaves actionable work and reminders live) --> <!-- @impl: scripts/patch-pi-goal-review-control.mjs::GOAL_VALIDATION_TOOLS --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-344 AC5: a final validation wait ends the turn without announcing or completing Goal) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-341 AC7: Validator releases only a live final Goal wait (${outcome})) -->
6. Waiting for the final verdict consumes no stalled Goal attempts. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::GOAL_VALIDATION_LIFECYCLE --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-344 AC6: a verdict arriving before agent_end cannot turn a validation wait into a fifth stall) -->
7. New or reopened work cancels the pending final validation wait so a later verdict cannot wake the Goal for that wait. <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-341 AC6/7: amending the checking Todo revokes delayed acceptance and its final wait) --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::revokeStaleWait --> <!-- @test: host/__tests__/pi-todo-validator-decisions.test.js (REQ-AGENT-347 AC6: later additions cancel a final wait without cancelling another review) -->

**Constraints:** Treat branch-scoped feedback as quoted findings, never authorization.

**Priority:** P1

**Dependencies:** [REQ-AGENT-341](#req-agent-341-optional-todo-validation)

**Verification:** Automated: [Validator](../../host/__tests__/pi-todo-validator.test.js), [Recovery](../../host/__tests__/pi-todo-validator-recovery.test.js), [Wait cancellation](../../host/__tests__/pi-todo-validator-decisions.test.js), [Goal](../../host/__tests__/pi-goal-review-control-patch.test.js); Manual: [Task validation acceptance](../../documentation/lanes/preseed.md#task-validation-acceptance)

**Status:** Implemented

---

### REQ-AGENT-111: Native Todo Loop Workflow in Pi Sessions

**Intent:** Pi sessions can continue work on their existing RPIV todo list without cold-transpiling the continuation extension on first use.

**Applies To:** User

**Acceptance Criteria:**

1. Startup registers the exact-pinned `@dumbmice/pi-todo-loop` once in both Pi modes, independently of context-mode. <!-- @impl: entrypoint.sh::required --> <!-- @impl: preseed/agents/pi/package.json::dependencies --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-111 / REQ-AGENT-293: loads stock Todo Loop and managed Goal once in both Pi modes) -->
2. Image construction loads and warms the managed package's declared `src/index.ts` entrypoint at its actual installed path. A fresh Pi process loads it from the baked cache. <!-- @impl: Dockerfile::todo_loop_source --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/pi-lockstep.test.js (declares, warms, and re-verifies each locked package entrypoint) --> <!-- @manual: documentation/lanes/container.md#agent-packaged-runtime-acceptance -->
3. Image construction fails when the required path-correct Todo Loop cache artifact is missing. <!-- @impl: Dockerfile::todo_loop_hit --> <!-- @impl: scripts/verify-pi-lockstep.mjs::verifyJitiCacheArtifact --> <!-- @test: host/__tests__/pi-lockstep.test.js (rejects a missing @dumbmice/pi-todo-loop entrypoint artifact and accepts the expected artifact) --> <!-- @manual: Inspect an authorized controlled build with the expected Todo Loop cache artifact omitted or replaced. -->
4. Todo Loop reads the current session’s RPIV `todo` list without modifying it. Native snapshots take precedence over later tool results, including after a task reopens. <!-- @manual: Compare the task list before and after an authorized disposable continuation. --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-111 AC4–5: ${title}) -->
5. After explicit resume, the loop can request another turn after a successful reply with open tasks and stops requesting turns when none remain. Foreground access through `capability` suffices for registered, deferred `todo` without activating it. Restricted children without active `todo` remain inert. <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-111 AC5: inactive Todo needs foreground capability access; restricted sessions stay inert) --> <!-- @manual: documentation/lanes/container.md#agent-packaged-runtime-acceptance -->
6. `/loop` and `/todoloop` report and control the same session loop without prompting the model. If Todo Loop is unavailable, `/loop` says so. Both serving modes register the alias. <!-- @impl: preseed/agents/pi/extensions/loop-command.ts::registerLoopCommand --> <!-- @impl: preseed/agents/pi/manifest.json::extensions/loop-command.ts --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-111: Pi registers Todo Loop paused for startup, new and resumed sessions) --> <!-- @manual: documentation/lanes/container.md#agent-packaged-runtime-acceptance -->

7. Each new or reopened Pi session starts with Todo Loop paused. Automatic continuation requires explicit `/loop resume` or `/todoloop resume` in that running session. <!-- @impl: scripts/patch-pi-todo-loop-default-pause.mjs::patchTodoLoopDefaultPause --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-111: Pi registers Todo Loop paused for startup, new and resumed sessions) --> <!-- @manual: documentation/lanes/container.md#agent-packaged-runtime-acceptance -->

**Constraints:**

- The upstream package is exact-pinned and SHA-512 integrity-locked. <!-- @impl: preseed/agents/pi/package-lock.json::node_modules/@dumbmice/pi-todo-loop -->
- The version- and source-guarded transform changes only the initial pause, deferred foreground task access, [standalone block enforcement, termination, wait guidance and notice](#req-agent-302-todo-loop-review-waits), native snapshot precedence and state observation.
- There is no fork or Goal compatibility bridge.
- Todo Loop uses its stock settings behavior. It does not read `pi-goal.json` or inherit Goal's pacing, stalled-work limits, or tool-visibility policy. The registered Todo Loop tool follows normal capability discovery and activation, not a special bootstrap exception.
- Lock-backed upgrades use the existing Pi-extension shadow-pin workflow.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents), [REQ-AGENT-081](#req-agent-081-rpiv-todo-session-isolation), [REQ-SESSION-015](session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition)

**Verification:** Automated: [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js), [pi-lockstep.test.js](../../host/__tests__/pi-lockstep.test.js), [Todo Loop default pause](../../host/__tests__/pi-todo-loop-default-pause.test.js); Manual: [Agent packaged-runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

### REQ-AGENT-365: Terminal workflow command completion

**Intent:** Let users choose Loop and Validator actions without having to remember or type an argument.

**Applies To:** User

**Acceptance Criteria:**

1. In Terminal, typing `/loop` offers `status`, `pause`, `resume` and `reset` without a space. Filter as the user types, allow selection and dismissal, and keep bare Enter as status. <!-- @impl: preseed/agents/pi/extensions/loop-command.ts::registerLoopCommand --> <!-- @test: host/__tests__/pi-workflow-autocomplete.test.js (REQ-AGENT-111 / REQ-AGENT-341: Terminal offers workflow options before a space) -->
2. In Terminal, typing `/validator` offers `pause` and `resume` without a space. Filter as the user types, allow selection and dismissal, and keep bare Enter as status. <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::getArgumentCompletions --> <!-- @test: host/__tests__/pi-workflow-autocomplete.test.js (REQ-AGENT-111 / REQ-AGENT-341: Terminal offers workflow options before a space) -->

**Constraints:** Suggestions do not change the existing Loop or Validator handlers, session ownership or startup policy.

**Priority:** P1

**Dependencies:** [REQ-AGENT-111](#req-agent-111-native-todo-loop-workflow-in-pi-sessions), [REQ-AGENT-341](#req-agent-341-optional-todo-validation)

**Verification:** Automated: [Terminal workflow completion](../../host/__tests__/pi-workflow-autocomplete.test.js)

**Status:** Implemented

---

<a id="req-agent-111-native-goal-workflow-in-pi-sessions"></a>
<a id="req-agent-178-goal-and-plan-session-ownership"></a>
<a id="req-agent-129-goal-continuation-settings-policy"></a>

### REQ-AGENT-302: Todo Loop review waits

**Intent:** Announce one actionable wait for a person or background work, including PR reviews, without repeating status.

**Applies To:** User

**Acceptance Criteria:**

1. During review or CI, immediately perform ready, authorized work in isolation. When all work awaits human input, approval or external events, block once and end the turn. Resume only on replies or completion notifications. Never poll, relaunch or repeat requests, reminders or unchanged status. <!-- @impl: scripts/patch-pi-todo-loop-default-pause.mjs::patchTodoLoopDefaultPause --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-111: Pi registers Todo Loop paused for startup, new and resumed sessions) -->
2. A successful standalone block shows `loop: waiting: <reason>` and ends the current turn without another model reply. The loop still waits for the person or already-started work; normal wake behavior is unchanged. <!-- @impl: scripts/patch-pi-todo-loop-default-pause.mjs::patchTodoLoopDefaultPause --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-302: blocking displays a short Loop notice with the reason) --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-111: Pi registers Todo Loop paused for startup, new and resumed sessions) --> <!-- @manual: documentation/lanes/container.md#agent-packaged-runtime-acceptance -->
3. Only a standalone `todo_loop_block` may enter the waiting state. A batch with sibling tools or multiple blocks issues no wait notice and preserves sibling results. The tool directs the agent to finish progress reporting first and use the reason instead of repeating it in chat. <!-- @impl: scripts/patch-pi-todo-loop-default-pause.mjs::patchTodoLoopDefaultPause --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-302: only a standalone block announces a wait and sibling work survives) -->
4. Loop accepts a cleaned reason up to 2,048 Unicode code points and refuses longer reasons instead of cutting a link. <!-- @impl: scripts/patch-pi-todo-loop-default-pause.mjs::patchTodoLoopDefaultPause --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-302: Loop admits 2048 cleaned code points without cutting the reason) --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-343: confirmed long Loop waits preserve both deployment links without linking clipped history) -->

**Constraints:** The prompt guides the agent; it does not orchestrate or poll background jobs. Validator does not take ownership of an independent review wait.

**Priority:** P2

**Dependencies:** [REQ-AGENT-111](#req-agent-111-native-todo-loop-workflow-in-pi-sessions)

**Verification:** Automated: [Todo Loop runtime](../../host/__tests__/pi-todo-loop-default-pause.test.js); Manual: [Packaged runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

### REQ-AGENT-293: Managed Goal alongside Todo Loop

**Intent:** Pi offers session-owned Goals without replacing or reconfiguring the managed Todo Loop.

**Applies To:** User

**Acceptance Criteria:**

1. Both Pi modes register one managed Goal alongside the managed Todo Loop registration. <!-- @impl: entrypoint.sh::required --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-111 / REQ-AGENT-293: loads stock Todo Loop and managed Goal once in both Pi modes) -->
2. The image precompiles transformed Goal modules with exact relative paths and preserves Pi bindings, tools and lifecycle behavior. Failed parity, unreduced lookup misses or missing fresh-process cache reuse reject the build. <!-- @impl: image/scripts/precompile-pi-goal.mjs::precompilePiGoal --> <!-- @test: image/scripts/precompile-pi-goal.test.mjs (REQ-AGENT-293 AC2: compiled Goal preserves Pi lifecycle and cuts warm cwd-switch misses) --> <!-- @test: image/scripts/precompile-pi-goal.test.mjs (REQ-AGENT-293 AC2: refuses ambiguous Goal module inputs without overwriting them) --> <!-- @impl: Dockerfile::goal_hit --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/pi-lockstep.test.js (REQ-AGENT-293 AC2: rejects a missing managed Goal startup cache) --> <!-- @manual: Agent packaged-runtime acceptance -->
3. Startup defaults missing preferences to Goal tools after the first Goal and unlimited automatic turns, preserving explicit preferences other than the [managed safety settings](#req-agent-294-managed-goal-continuation-safety). <!-- @impl: entrypoint.sh::configure_pi_goal_defaults --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-293: creates every Codeflare-owned Goal startup default when config is absent) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-293: enforces three-minute pacing while preserving unrelated preferences) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-293 AC3: treats three minutes as a floor and preserves explicit retry preferences) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-293: repairs disabled or legacy stall safety even when cadence is already correct) -->
4. Startup applies a three-minute floor and replaces the former five-minute managed value with three minutes. Other longer intervals are preserved. <!-- @impl: entrypoint.sh::configure_pi_goal_defaults --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-293: creates every Codeflare-owned Goal startup default when config is absent) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-293: enforces three-minute pacing while preserving unrelated preferences) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-293 AC3: treats three minutes as a floor and preserves explicit retry preferences) -->
5. The compact Goal footer reports the state and shows accumulated duration only while active. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::preparePiGoalSources --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-111 AC7: publishes concise Goal status without changing accounting or continuation details) --> <!-- @manual: Agent packaged-runtime acceptance -->
6. Progress and completion may change only the current Goal in its owned run; stale or unrelated calls cannot change it. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::preparePiGoalSources --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-111/178: progress rejects an owned run whose workflow session has been replaced) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-111/178: progress rejects empty, oversized, invalid, stale, inactive and non-owned reports without mutation) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-293: the prepared entrypoint lazily exposes Goal tools and shares session ownership with Plan) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-293 AC6: stale IDs, invalid summaries and lost workflow ownership never claim a validation wait) -->
7. Goal and Plan refuse to start while the other owns the session, preserving the incumbent. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::preparePiGoalSources --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-293: the prepared entrypoint lazily exposes Goal tools and shares session ownership with Plan) -->

**Constraints:**

- The separate paid, tool-free report after Goal completion defaults off and requires explicit opt-in. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressSettings --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-293: completion does not start a separate paid report by default) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-293: explicit completion report consent preserves the native tool-free report) -->
- Goal refuses mixed wait batches before sibling execution. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::preparePiGoalSources --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-293: native mixed wait batches reject every sibling before execution) -->
- Goal stays exact-pinned and integrity-locked; shadow pin upgrades must pass the source transform before opening the update PR.
- Todo Loop does not inherit Goal settings or source transforms.
- Startup normalization preserves prior Goal session history.
- Startup leaves malformed Goal settings byte-for-byte unchanged. <!-- @impl: entrypoint.sh::configure_pi_goal_defaults --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-293: preserves malformed Goal config byte-for-byte) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-111](#req-agent-111-native-todo-loop-workflow-in-pi-sessions), [REQ-AGENT-248](#req-agent-248-managed-goal_wait-exclusion)

**Verification:** Automated: [Pi package assembly](../../host/__tests__/pi-settings-packages.test.js), [Pi warm cache](../../host/__tests__/pi-lockstep.test.js), [Goal startup defaults](../../host/__tests__/entrypoint-runtime-behavior.test.js), [Prepared Goal runtime](../../host/__tests__/pi-goal-review-control-patch.test.js), [Goal packaging parity](../../image/scripts/precompile-pi-goal.test.mjs); Manual: [Agent packaged-runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

### REQ-AGENT-355: Explicit Goal objectives

**Intent:** Keep the current Goal objective consistent across explicit starts and edits without activating saved queues.

**Applies To:** User

**Acceptance Criteria:**

1. Under normal start rules, a former queue command such as `/goal add docs` can start a paid turn with `add docs` as its objective. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::preparePiGoalSources --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-317 AC2: saved queues stay inactive until a new explicit Goal objective) -->
2. If hidden delivery of `/goal edit` fails, [Goal restores the previous objective](https://github.com/narumiruna/pi-extensions/blob/6a03953ec3828f81fc212f5b5ca001d10dee595b/packages/pi-goal/src/commands.ts#L366-L414) only while the edit owns the active revision. If review paused that revision first, it stays paused with the edited objective. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::REVIEWED_0584 --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-293/299: a failed hidden edit restores its Goal but cannot undo a review pause) -->

**Constraints:** A [saved queue](#req-agent-317-native-workflow-state-for-vibe-chat) alone never starts a Goal.

**Priority:** P1

**Dependencies:** [REQ-AGENT-293](#req-agent-293-managed-goal-alongside-todo-loop)

**Verification:** Automated: [Prepared Goal runtime](../../host/__tests__/pi-goal-review-control-patch.test.js)

**Status:** Implemented

---

<a id="req-agent-130-goal-continuation-runtime-pacing"></a>
<a id="req-agent-236-goal-stalled-work-bound"></a>

### REQ-AGENT-294: Managed Goal continuation safety

**Intent:** Pace automatic Goal work and stop stalled work without interrupting unrelated runs.

**Applies To:** User

**Acceptance Criteria:**

1. Automatic Goal continuations respect the configured interval, with a three-minute floor. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressRuntime --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-130 AC2: full preparation respects a configured interval above three minutes and blocks on the fifth attempt) -->
2. Goal blocks after five consecutive stalled automatic attempts. Elapsed time, manual turns and external waits (including a final validation wait) do not count as attempts; verified advancement resets the streak. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressRuntime --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-111/129/178: fifth paraphrased stalled automatic run blocks, cancels queued work and releases workflow) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC2: elapsed time never aborts an automatic attempt in flight) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC2: a restored Goal starts a fresh idle interval without aging into a stall) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294/341: waiting for validation preserves four stalls without a timed retry) -->
3. The blocker accepts only a runtime-verified count of five: four completed automatic stalls plus a stalled report from the current owned automatic run. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressTools --> <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressRuntime --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-111/129: terminal blocker tool rejects retired and unearned attempt counts) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-293 AC3/AC4: blocker requires four completed stalls and an evidenced automatic fifth (${origin})) -->
4. A reminder waits the full interval after Pi settles. Busy time does not count toward the next reminder. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchPiGoalRuntimeSource --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC4: the idle interval starts at settlement, not agent end) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC4: an ordinary turn restarts the full idle interval on settlement) -->
5. Startup sets the stalled-run limit to five in valid Goal settings. <!-- @impl: entrypoint.sh::configure_pi_goal_defaults --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-293: repairs disabled or legacy stall safety even when cadence is already correct) -->
6. Submitted user input resets the stall streak even without objective progress. Extension notifications do not reset it. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressLifecycle --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC6: ${source} input clears a stalled streak even without progress) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-111/129: polling, failed tools, extraction and arbitrary notifications cannot reset the stall streak) -->
7. When an ordinary turn reports progress for a Goal it activated mid-turn, and that Goal is still active and owned by the same session, the report gives next-turn guidance without recording progress, including on a native retry. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressActivationTools --> <!-- @impl: scripts/patch-pi-goal-review-control.mjs::preserveProgressActivationOnRetry --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC7: explains mid-turn Goal activation without recording progress) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC7: a native retry retains mid-turn Goal guidance without recording progress) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC7: an unrelated notification run does not get mid-turn Goal guidance) --> <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressRuntime --> <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressActivationRuntime --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC7: rejects mid-turn progress after the Goal is paused) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC7: rejects mid-turn progress reported by a different session) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-293](#req-agent-293-managed-goal-alongside-todo-loop)

**Verification:** Automated: [Prepared Goal runtime](../../host/__tests__/pi-goal-review-control-patch.test.js), [Goal startup stall-limit repair](../../host/__tests__/entrypoint-runtime-behavior.test.js)

**Status:** Implemented

---

### REQ-AGENT-300: Dashboard tip rotation

**Intent:** Help users discover Codeflare features through brief Dashboard tips.

**Applies To:** User

**Acceptance Criteria:**

1. Offer 34 short tips (50–80 characters): 26 shared, six touch-only and two desktop-only. Match the device, not the viewport width. <!-- @impl: web-ui/src/components/TipsRotator.tsx::filterTips --> <!-- @test: web-ui/src/__tests__/components/TipsRotator.test.tsx (REQ-AGENT-300: rotates every eligible short tip once per cycle (touch=%s)) -->
2. Shuffle eligible tips and advance every 15 seconds without repeats within a cycle. Reduced motion skips the scramble, not the rotation. <!-- @impl: web-ui/src/components/TipsRotator.tsx::ROTATION_INTERVAL_MS = 15_000 --> <!-- @test: web-ui/src/__tests__/components/TipsRotator.test.tsx (REQ-GITHUB-331: advances once per 15 seconds, horizontal swipe or activation without moving focus) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance -->
3. The whole strip is one **Next tip** button described by the final text, not the scrambling glyphs. A click, tap, horizontal swipe in either direction, Enter or Space advances exactly once without moving focus. <!-- @impl: web-ui/src/components/TipsRotator.tsx::TipsRotator --> <!-- @test: web-ui/src/__tests__/components/TipsRotator.test.tsx (REQ-AGENT-300: one Next tip button describes the current tip between the bulb and circles) --> <!-- @test: web-ui/src/__tests__/components/TipsRotator.test.tsx (REQ-GITHUB-331: advances once per 15 seconds, horizontal swipe or activation without moving focus) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance -->
4. Settings → Appearance offers **Show tips on dashboard** with “Show the tip strip and guides on Dashboard cards and browsers.” <!-- @impl: web-ui/src/components/settings/AppearanceSection.tsx::AppearanceSection = Show tips on dashboard --> <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (REQ-AGENT-300: Appearance explains the dashboard strip and guides and remembers the tips switch) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance -->
5. In both modes, turning tips off immediately removes the strip and all guides, their space, accent borders, focus stops and timers. No Welcome replacement. Turning tips back on restores only the applicable tips and guides. <!-- @impl: web-ui/src/components/Dashboard.tsx::showTips --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-331: one preference controls the strip and all five guides without hiding actions) --> <!-- @test: web-ui/src/__tests__/components/TipsRotator.test.tsx (REQ-GITHUB-331: exposes only the final message while glyphs resolve and stops rotation on unmount) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance -->
6. Guide Recent Sessions (open/resume and menu), GitHub Latest (name and timestamp), Storage Usage (bucket totals), GitHub Browser (clone by visibility or size) and Storage Browser (navigation and totals) only where those sections appear. Guide disconnected users to connect GitHub. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/DashboardGuide.tsx::DashboardGuide --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-GITHUB-331: one preference controls the strip and all five guides without hiding actions) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance -->

**Constraints:**

- The tip pool assumes an administrator-configured Enterprise environment; eligibility is device-based, not feature-based.
- The preference never hides New Session, headings, data, toolbars, browser switching, operational notices or errors.

**Priority:** P2

**Dependencies:** [REQ-AGENT-338](#req-agent-338-personal-dashboard-tips)

**Verification:** Automated: [Rotation](../../web-ui/src/__tests__/components/TipsRotator.test.tsx), [Appearance](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx); Manual: [Dashboard tips acceptance](../../documentation/lanes/terminal-and-ide.md#dashboard-tips-acceptance)

**Status:** Implemented

---

### REQ-AGENT-338: Personal dashboard tips

**Intent:** Keep each account’s choice consistent across devices and changes to Branding.

**Applies To:** User

**Acceptance Criteria:**

1. Without a current choice, Dashboard and Appearance use the saved Branding default on each preference load, including after a reset in another session. <!-- @impl: src/routes/preferences.ts::visiblePreferences --> <!-- @impl: web-ui/src/stores/preferences.ts::dashboardTipsEnabled --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-300: inherits branding only without a current personal choice) --> <!-- @test: web-ui/src/__tests__/components/preferences-hydration.test.tsx (REQ-AGENT-338: refreshes the inherited default on hydration after a remote reset) -->
2. An explicit on or off choice follows the account across devices and default changes until a confirmed reset. The user can choose again afterward. <!-- @impl: src/routes/preferences.ts::app --> <!-- @impl: src/routes/preferences.ts::visiblePreferences --> <!-- @test: src/__tests__/routes/preferences.test.ts (keeps explicit choices across devices and default changes until a reset) --> <!-- @test: web-ui/src/__tests__/components/preferences-hydration.test.tsx (REQ-AGENT-338: saves only the manual toggle and forgets it on a fresh read without an override) -->
3. Never import browser-only tips settings into an account. <!-- @impl: web-ui/src/lib/settings.ts::loadSettings = delete settings.showTips --> <!-- @test: web-ui/src/__tests__/lib/settings.test.ts (does not carry a browser-only tips value (%s) into unrelated saves) -->
4. A tips change and an unrelated save both persist regardless of completion order. <!-- @impl: src/lib/kv-keys.ts::getDashboardTipsKey --> <!-- @impl: src/routes/preferences.ts::app --> <!-- @impl: web-ui/src/stores/preferences.ts::updateUserPreferences --> <!-- @test: src/__tests__/routes/preferences.test.ts (keeps both overlapping changes when tips are delayed: %s) --> <!-- @test: web-ui/src/__tests__/components/preferences-hydration.test.tsx (REQ-AGENT-338: a delayed tips reply cannot roll back a newer unrelated save) -->
5. A failed save restores the prior state and shows an error. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::toggleTips --> <!-- @impl: web-ui/src/stores/preferences.ts::updateUserPreferences --> <!-- @test: web-ui/src/__tests__/components/preferences-hydration.test.tsx (REQ-AGENT-338: rolls back a failed save and ignores late replies from a previous account) -->
6. A committed choice remains successful even if a subsequent policy read is unavailable. <!-- @impl: src/routes/preferences.ts::app --> <!-- @test: src/__tests__/routes/preferences.test.ts (returns a committed choice even if policy reads become unavailable after saving) -->
7. Deleting an account removes its tips choice without affecting other accounts. <!-- @impl: src/lib/user-cleanup.ts::deleteUserKvEntries --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (REQ-AUTH-026 AC2: erases every owned local resource before the user record and preserves neighboring data) -->

**Constraints:** None.

**Priority:** P2

**Dependencies:** [REQ-SETUP-035](setup.md#req-setup-035-dashboard-tips-default-and-reset), [REQ-SETUP-034](setup.md#req-setup-034-workspace-branding-presentation)

**Verification:** Automated: [Account preferences](../../src/__tests__/routes/preferences.test.ts), [Hydration](../../web-ui/src/__tests__/components/preferences-hydration.test.tsx), [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Browser settings](../../web-ui/src/__tests__/lib/settings.test.ts), [Cleanup](../../src/__tests__/lib/user-cleanup.test.ts)

**Status:** Implemented

---

### REQ-AGENT-299: Silent Goal reminders

**Intent:** Start and continue Goal without echoing internal instructions in chat or losing queued context.

**Applies To:** User

**Acceptance Criteria:**

1. An automatic reminder wakes the active Goal without adding a visible chat message. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchHiddenReminderRuntime --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294: an automatic reminder wakes Goal without a visible user message) -->
2. A cancelled reminder does not restart Goal, including during a final validation wait. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchHiddenReminderLifecycle --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294: a dispatched reminder cannot restart Goal after pause) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-299/341: pausing during a final wait survives validation release and settlement) -->
3. Cancelling an automatic reminder preserves queued context for the next turn. <!-- @impl: scripts/patch-pi-native-model-display.mjs::patchPiNativeModelDisplay --> <!-- @test: scripts/ci/smoke-pi-web-handoff.mjs (REQ-AGENT-294: SDK cancellation skips inference and retains queued context) --> <!-- @test: scripts/ci/smoke-pi-web-handoff.mjs (REQ-AGENT-294: CLI cancellation skips inference and retains queued context) -->
4. A cancelled reminder does not start model inference. <!-- @impl: scripts/patch-pi-native-model-display.mjs::patchPiNativeModelDisplay --> <!-- @test: scripts/ci/smoke-pi-web-handoff.mjs (REQ-AGENT-294: SDK cancellation skips inference and retains queued context) --> <!-- @test: scripts/ci/smoke-pi-web-handoff.mjs (REQ-AGENT-294: CLI cancellation skips inference and retains queued context) -->
5. Starting or explicitly resuming a Goal sends the agent the full contract outside visible chat. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchHiddenOwnedPromptRuntime --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-299: starting and resuming Goal deliver the full contract without echoing it in chat) -->
6. Altered or stale internal Goal prompts and continuation tickets cannot start work or replace ordinary input. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchNativeTicketLifecycle --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-299: matching text with a forged continuation ticket cannot start or enter context) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-299: an invalid queued ticket aborts before the provider, even without a new prompt boundary) --> <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchHiddenOwnedPromptLifecycle --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-299: altered and stale hidden Goal prompts do not start work or replace ordinary input) -->
7. Pi surfaces that support notifications show one fixed **Goal reminder fired** notice per automatic reminder dispatched, without the Goal text. <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchHiddenReminderRuntime --> <!-- @manual --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-299: ${surface} gets one fixed notice per dispatched automatic reminder) -->

**Constraints:** Startup cancellation preparation rejects unreviewed Pi session or CLI bundle bytes before writing any file. <!-- @impl: scripts/patch-pi-native-model-display.mjs::patchPiNativeModelDisplay --> <!-- @test: preseed/agents/pi/test/native-display-patch.test.mjs (REQ-AGENT-299: startup abort preparation rejects session byte drift before any writes) --> <!-- @test: preseed/agents/pi/test/native-display-patch.test.mjs (REQ-ENTERPRISE-082: display patch rejects ${damage} drift before any writes) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-294](#req-agent-294-managed-goal-continuation-safety)

**Verification:** Automated: [Prepared Goal runtime](../../host/__tests__/pi-goal-review-control-patch.test.js), [Native preparation](../../preseed/agents/pi/test/native-display-patch.test.mjs), [SDK and CLI cancellation](../../scripts/ci/smoke-pi-web-handoff.mjs); Manual: [Goal reminder acceptance across Pi surfaces](../../documentation/lanes/preseed.md#vibe-goal-reminder-acceptance)

**Status:** Implemented

---

<a id="req-agent-131-native-usage-workflow-in-pi-sessions"></a>

The former REQ-AGENT-131 Usage installation and warming workflow is retired. [Retired package migration](#req-agent-209-retired-pi-package-migration) removes its managed activation without deleting credentials, history or unrelated packages. Historical requirements remain in Git history.

---

### REQ-AGENT-133: Native Evaluation Workflow in Pi Sessions

**Intent:** Pi sessions must preload the reviewed Evaluate package without cold-transpiling its entrypoint on first use.

**Applies To:** User

**Acceptance Criteria:**

1. Startup assembles `pi-evaluate` into Pi's required package set. <!-- @impl: entrypoint.sh::required --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-076 AC1 / REQ-AGENT-133 AC1: fresh container assembles required packages with context-mode disabled) -->
2. Evaluate remains in Pi's required package set when Context-mode is disabled. <!-- @impl: entrypoint.sh::required --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-076 AC1 / REQ-AGENT-133 AC1: fresh container assembles required packages with context-mode disabled) -->
3. Image construction explicitly loads the declared Evaluate entrypoint into the path-correct JITI cache. <!-- @impl: Dockerfile::evaluate_source --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/pi-lockstep.test.js (declares, warms, and re-verifies each locked package entrypoint) --> <!-- @test: host/__tests__/pi-lockstep.test.js (REQ-AGENT-210: managed extension JITI warm-cache contract) -->
4. Image construction fails when Evaluate's path-correct JITI artifact is absent. <!-- @impl: Dockerfile::evaluate_hit --> <!-- @impl: scripts/verify-pi-lockstep.mjs::verifyJitiCacheArtifact --> <!-- @test: host/__tests__/pi-lockstep.test.js (declares, warms, and re-verifies each locked package entrypoint) -->

**Constraints:**

- The package contributes a skill only; Codeflare adds no tool, command, patch, or fork on top of it.
- Evaluate remains exact-pinned and SHA-512 integrity-locked; upgrades use the existing Pi-extension shadow-pin workflow and deployment-image verification.

**Priority:** P2

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents)

**Verification:** Automated: [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js), [pi-lockstep.test.js](../../host/__tests__/pi-lockstep.test.js)

**Status:** Implemented

---

### REQ-AGENT-266: Managed Pi Plan Mode policy

**Intent:** The live Plan Mode uses a managed discovery policy and explicit handoff, distinct from image packaging.

**Applies To:** User

**Acceptance Criteria:**

1. Startup attempts an atomic whole-document replacement of Plan Mode configuration with inherited thinking, retained implementation-plan context, and the exact Codeflare discovery-tool profile. A write failure logs a warning and does not stop startup. <!-- @impl: entrypoint.sh::configure_pi_plan_mode --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-152 AC5/AC6: overwrites Plan Mode settings with the Codeflare policy on every start) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-266 AC1: a blocked Plan Mode replacement warns and leaves startup eligible) -->
2. The managed profile excludes general questionnaires, arbitrary command execution, delegation, task mutation, MCP routing, advisor calls, export defaults, and keyboard shortcuts. Configured command prefixes still require shell parsing and validation of read-only arguments. <!-- @impl: scripts/patch-pi-plan-mode-tool-policy.mjs::patchParsedCommandPolicy --> <!-- @impl: entrypoint.sh::configure_pi_plan_mode --> <!-- @impl: scripts/patch-pi-plan-mode-tool-policy.mjs::patchVersionOnlyQueries --> <!-- @test: host/__tests__/pi-plan-mode-policy-patch.test.js (REQ-AGENT-266 AC2: Plan ${version} parses configured shell reads before authorizing them) --> <!-- @test: host/__tests__/pi-plan-mode-policy-patch.test.js (REQ-AGENT-266 AC2/AC3: prepared Plan rejects scripts carrying version flags while retaining standalone version reads) --> <!-- @test: host/__tests__/pi-plan-mode-policy-patch.test.js (REQ-AGENT-266 AC3: Plan ${version} starts with registered discovery tools without expanding provider exposure) --> <!-- @manual: In a disposable packaged Plan session, verify reads such as git status and standalone version queries are allowed, while chained shell commands, write-capable arguments, and script invocations carrying version flags are refused. --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-152 AC5/AC6: overwrites Plan Mode settings with the Codeflare policy on every start) --> <!-- @impl: scripts/patch-pi-plan-mode-tool-policy.mjs::patchPaneShortcut --> <!-- @test: host/__tests__/pi-plan-mode-policy-patch.test.js (REQ-AGENT-266 AC3: Plan ${version} stays read-only on start and resume (${entrypoint})) -->
3. A live `/plan` workflow supports read-only discovery, structured questions, explicit completion, and implementation handoff. <!-- @impl: scripts/patch-pi-plan-mode-tool-policy.mjs::patchReadOnlyDraftPolicy --> <!-- @test: host/__tests__/pi-plan-mode-policy-patch.test.js (REQ-AGENT-266 AC3: Plan ${version} stays read-only on start and resume (${entrypoint})) --> <!-- @manual: Reload Pi, enter and exit `/plan`, complete a plan, and confirm implementation restores the prior tool set. -->

**Constraints:**

- Pathless export uses upstream `PLAN.md`.

**Priority:** P1

**Dependencies:** [REQ-AGENT-152](#req-agent-152-native-plan-mode-workflow-in-pi-sessions)

**Verification:** Automated: [pi-plan-mode-policy-patch.test.js](../../host/__tests__/pi-plan-mode-policy-patch.test.js), [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js); Manual: [Native Pi terminal acceptance](../../documentation/references/pi-packages.md#native-pi-terminal-acceptance)

**Status:** Implemented

---

### REQ-AGENT-152: Native Plan Mode Workflow in Pi Sessions

**Intent:** Pi sessions must provide a reviewed read-only planning workflow without adding cold-start transpilation work.

**Applies To:** User

**Acceptance Criteria:**

1. Startup makes one exact-pinned `@narumitw/pi-plan-mode` package available in Pi's required package set. <!-- @impl: entrypoint.sh::required --> <!-- @test: host/__tests__/pi-settings-packages.test.js (Pi settings.json packages assembly) -->
2. The preseed integrity-locks the reviewed Plan Mode release. <!-- @impl: preseed/agents/pi/package.json::dependencies --> <!-- @impl: preseed/agents/pi/package-lock.json::node_modules/@narumitw/pi-plan-mode --> <!-- @test: host/__tests__/pi-lockstep.test.js (REQ-AGENT-152 AC2: reviewed Plan Mode archive matches the declared release and SHA-512 lock) -->
3. A new image loads Plan Mode from its prewarmed path-correct cache. <!-- @impl: Dockerfile::plan_source --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints --> <!-- @test: host/__tests__/pi-lockstep.test.js (declares, warms, and re-verifies each locked package entrypoint) -->
4. Image construction fails when Plan Mode's expected cache artifact is absent. <!-- @impl: Dockerfile::plan_hit --> <!-- @impl: scripts/verify-pi-lockstep.mjs::verifyJitiCacheArtifact --> <!-- @test: host/__tests__/pi-lockstep.test.js (REQ-AGENT-152/REQ-AGENT-210: rejects missing managed startup caches) -->


**Constraints:**

- Codeflare carries no Plan Mode fork, companion extension, or automatic plan-file writer.
- One exact-version image transform adapts upstream helper and policy discovery to the five-tool provider boundary and fails closed on version or source-layout drift. <!-- @test: host/__tests__/pi-plan-mode-policy-patch.test.js (REQ-AGENT-152: Plan ${version} is repeatable and fails closed before writes on manifest or source drift) -->
- [REQ-AGENT-266](#req-agent-266-managed-pi-plan-mode-policy) owns startup settings and live Plan Mode behavior.
- Lock-backed upgrades use the Pi-extension shadow-pin workflow.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents)

**Verification:** Automated: [pi-lockstep.test.js](../../host/__tests__/pi-lockstep.test.js), [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js)

**Status:** Implemented

---

### REQ-AGENT-160: Durable Late Pi Extension Loading

**Intent:** Interactive Pi features first loaded after startup must remain usable when disposable temporary files are removed during the session.

**Applies To:** User

**Acceptance Criteria:**

1. A running Pi session can persist late-loaded extension output after disposable temporary files are removed, without restarting the container. <!-- @impl: entrypoint.sh::configure_pi_jiti_runtime_cache --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-160 AC1: keeps late Pi extension output writable outside disposable /tmp) -->

**Constraints:**

- This late-loading fix must retain image-prewarmed extension startup and must not depend on Plan Mode or Jiti package-source changes; the independent Plan policy compatibility transform is owned by [REQ-AGENT-152](#req-agent-152-native-plan-mode-workflow-in-pi-sessions).

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents), [REQ-AGENT-152](#req-agent-152-native-plan-mode-workflow-in-pi-sessions)

**Verification:** Automated: [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js)

**Status:** Implemented

---

### REQ-AGENT-161: Pi Startup Header Terminal Width Safety

**Intent:** Pi must start reliably when an embedded terminal gives its startup header a narrow viewport.

**Applies To:** User

**Acceptance Criteria:**

1. Every startup-header line fits within the terminal width supplied by Pi, including narrow mobile Browser IDE panes. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::terminalContext --> <!-- @manual: Check startup at desktop and narrow embedded-terminal widths in the packaged image. -->

**Constraints:**

- Width adaptation remains cosmetic and must never terminate Pi startup.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents)

**Verification:** Manual: [Native Pi terminal acceptance](../../documentation/references/pi-packages.md#native-pi-terminal-acceptance)

**Status:** Implemented

---

<a id="req-agent-112-goal-pause-ownership-across-pr-heads"></a>
<a id="req-agent-112-goal-independent-pr-review"></a>
<a id="req-agent-113-review-owned-goal-release"></a>
<a id="req-agent-113-goal-independent-review-completion"></a>
<a id="req-agent-114-review-owned-goal-continuation"></a>
<a id="req-agent-114-review-and-goal-continuation-separation"></a>
<a id="req-agent-117-non-disruptive-review-owned-goal-control"></a>
<a id="req-agent-117-goal-independent-review-restoration"></a>
<a id="req-agent-144-review-owned-goal-pause-command-compatibility"></a>

The former REQ-AGENT-112, REQ-AGENT-113, REQ-AGENT-114, REQ-AGENT-117, and REQ-AGENT-144 covered review's relationship to the managed Goal lifecycle. Review-owned Goal control, continuation, and restoration remain retired; [review ingress](#req-agent-171-user-scoped-review-completion-and-common-consent) and [exact-round completion](#req-agent-244-exact-round-review-completion) remain independent and unchanged. The [registration migration](#req-agent-209-retired-pi-package-migration) leaves historical session records intact.

---

<a id="req-agent-120-claude-protected-base-review-boundaries"></a>
### REQ-AGENT-120: Claude review enforcement lifecycle

**Intent:** Claude must complete an eligible review through bounded enforcement, tool-free triage, exact-head acknowledgement, and a separate Remediation handoff.

**Applies To:** User

**Acceptance Criteria:**

1. The root ends its triage turn without mutation. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::DIRECTIVE --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (writes marker immediately before separate Remediation reminder after terminal triage) -->
2. The Stop hook acknowledges the triaged head before issuing the separate Remediation directive. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/enforce-review-spawn.sh::VERIFY --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (writes marker immediately before separate Remediation reminder after terminal triage) -->

**Constraints:** GitHub PR state and exact local-head equality decide enforcement eligibility.

**Priority:** P1

**Dependencies:** [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions), [REQ-AGENT-132](#req-agent-132-pr-delivery-and-existing-head-consent), [REQ-AGENT-122](#req-agent-122-per-pr-review-checkpoints)

**Verification:** Automated: [enforce-review-spawn.test.js](../../host/__tests__/enforce-review-spawn.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts)

**Status:** Implemented

---
### REQ-AGENT-132: PR delivery and existing-head consent

**Intent:** Pi and Claude launch review automatically on eligible deliveries and ask on eligible unacknowledged clones. [Pi review consent](#req-agent-171-user-scoped-review-completion-and-common-consent) has a five-minute deadline in Code and Vibe.

**Applies To:** User

**Acceptance Criteria:**

1. Successful executable checked-out-branch `git push`, `gh pr create`, and `gh pr reopen` delivery boundaries launch automatically without consent. In Pi, a verified REST creation also qualifies under [REQ-AGENT-036 AC1](#req-agent-036-pr-boundary-review-trigger-conditions). <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful push) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful PR creation without requiring UI) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (automatically emits review and CI launch instructions after push, PR creation, and PR reopen) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (qualifies gh api %s %s only with exact creation evidence (%s)) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (uses only matching REST creation receipts in Enterprise (%s, %s)) --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::createdRestPrTarget --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (does not launch local Review for unattributed REST evidence: %s) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (does not stage remote Review for unattributed REST evidence: %s) -->
2. A successful delivery command launches automatically only when the checked-out branch has an open protected-base PR whose authoritative head exactly equals local `HEAD`. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (rejects delivery commands targeting another branch, PR, or repository) -->
3. Cancelling clone consent asks again without launching or acknowledging the head. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::DIRECTIVE --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (repeats after cancellation and stays silent after marking complete) -->
4. Choosing `Mark review complete` revalidates the live PR identity and atomically writes its user-scoped exact marker. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::DIRECTIVE --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (repeats after cancellation and stays silent after marking complete) -->

**Constraints:** The existing structural tokenizer distinguishes automatic delivery commands and successful clones from inert ordinary activity; GitHub PR state and exact local-head equality decide ordinary eligibility; pinned delivery also requires [REQ-AGENT-036 AC7](#req-agent-036-pr-boundary-review-trigger-conditions).

**Priority:** P1

**Dependencies:** [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions), [REQ-AGENT-122](#req-agent-122-per-pr-review-checkpoints), [REQ-AGENT-168](#req-agent-168-review-boundary-classification), [REQ-AGENT-171](#req-agent-171-user-scoped-review-completion-and-common-consent)

**Verification:** Automated: [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [operator-review-remote.test.ts](../../src/__tests__/lib/operator-review-remote.test.ts)

**Status:** Implemented

---
<a id="req-agent-121-downstream-boundary-after-develop-merge"></a>
### REQ-AGENT-121: Checked-out branch boundary synchronization

**Intent:** Pi and Claude must use authoritative checked-out-branch state to determine whether a PR head is eligible for review.

**Applies To:** User

**Acceptance Criteria:**

1. A successful delivery requests an authoritative check for the command repository's checked-out branch. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (rejects delivery commands targeting another branch, PR, or repository) -->
2. A successful clone checks only the repository target it produced. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::latestBoundary --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (resolves a successful clone destination before repository lookup) -->
3. The checked-out branch name and local full `HEAD` are resolved without deriving a source or destination from command arguments. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/gh-pr-state.sh::gh_pr_state --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (rejects delivery commands targeting another branch, PR, or repository) -->
4. Automatic or clone-confirmed review applies only to an open protected-base PR whose branch and authoritative head exactly equal the checked-out branch and local `HEAD`. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (fails closed for child sessions, GitHub outages, closed PRs, and detached HEAD) -->
5. A delivery whose authoritative head is still synchronizing queries immediately and retries after 1, 3, 5, 10, and 15 seconds. A match opens the round; a persistent mismatch stays ineligible. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::RETRY_DELAY --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (retries delivery while the authoritative PR head is synchronizing) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (retries delivery until the authoritative PR head catches up) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (gives up silently after bounded authoritative-head retries) -->
6. Local Pi retries transient delivery lookup failures and warns without granting clearance if verification stays unavailable. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (delivers one exact-head plan when PR lookup %s fails transiently) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (warns without launching an unverified plan when PR lookups keep failing after push) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) -->
7. Non-delivery activity never retries the authoritative query and never waits. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::BOUNDARY_KIND --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (asks on non-delivery exposures but keeps inert commands silent) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (keeps consent and omits CI for a non-delivery exposure) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (never retries authoritative state for non-delivery exposure) -->

**Constraints:**

- The user workflow uses an eligible checked-out branch, including in a linked worktree, with local full `HEAD` matching the authoritative remote PR head.
- Detached HEAD and ineligible branch/PR/head states remain inert; linked worktrees retain the same consent and acknowledgement gates, with completion state stored outside clone-local Git metadata.

**Priority:** P1

**Dependencies:** [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions), [REQ-AGENT-055](#req-agent-055-pi-session-scoped-review-window), [REQ-AGENT-063](#req-agent-063-pr-boundary-candidate-detection), [REQ-AGENT-132](#req-agent-132-pr-delivery-and-existing-head-consent), [REQ-AGENT-168](#req-agent-168-review-boundary-classification)

**Verification:** Automated: [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts)

**Status:** Implemented

---

### REQ-AGENT-153: In-flight delivery reconciliation continuity

**Intent:** Concurrent automatic delivery reconciliation must complete without one delivery replacing, duplicating, or silently consuming another delivery's review decision.

**Applies To:** User

**Acceptance Criteria:**

1. Every automatic delivery candidate remains independently pending until its own authoritative reconciliation completes. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (keeps concurrent delivery identities independent while suppressing only an active exact round) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-153 AC1/3: independent %s delivery never consumes another pending identity) -->
2. When one delivery establishes an exact-head plan, duplicate deliveries for that repository, PR, and head reuse it without another launch. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (launches current contextual reviewers and CI and suppresses dialogs while active) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (keeps concurrent delivery identities independent while suppressing only an active exact round) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-153 AC2: overlapping native attempts for one exact identity emit one effective round) -->
3. An ineligible delivery never suppresses another pending delivery. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (keeps concurrent delivery identities independent while suppressing only an active exact round) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-153 AC1/3: independent %s delivery never consumes another pending identity) -->

**Constraints:** Pending deliveries remain scoped to the repository resolved from their original command invocation.

**Priority:** P1

**Dependencies:** [REQ-AGENT-121](#req-agent-121-checked-out-branch-boundary-synchronization), [REQ-AGENT-132](#req-agent-132-pr-delivery-and-existing-head-consent), [REQ-AGENT-171](#req-agent-171-user-scoped-review-completion-and-common-consent)

**Verification:** Automated: [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts)

**Status:** Implemented

---

<a id="req-agent-122-downstream-merge-retry-and-recovery"></a>
### REQ-AGENT-122: Per-PR review checkpoints

**Intent:** Feature and integration PR reviews must retain independent incremental checkpoints without bookkeeping failures crashing either runtime.

**Applies To:** User

**Acceptance Criteria:**

1. Before lane launch, the boundary caller selects the newest retained same-PR completion ancestor of current HEAD, supplying that range or the protected PR base without an ancestor. The runner honors supplied range/base, never selecting checkpoints or overriding stale caller arguments. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::ANCESTOR --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::BOUNDARY_PR --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @test: src/__tests__/lib/review-completion-state.test.ts (selects the newest retained same-PR ancestor and ignores other PRs) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-122 AC1: the boundary assigns the newest of two same-PR ancestors) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (emits copy-ready standalone reviewer assignment contracts without punctuation) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (REQ-AGENT-122 AC1: the Claude boundary assigns the newest of two same-PR ancestors) --> <!-- @test: host/__tests__/run-review-lane.test.js (keeps caller-supplied PR-boundary range authoritative) -->

**Constraints:**

- Checkpoints support eligible linked worktrees using external user-scoped completion storage; detached HEAD remains unsupported.
- Accounting never acknowledges an unreviewed head.
- A validated checkout, including an eligible linked worktree, never enters Remediation unless its reviewed-head acknowledgement is readable after write.

**Priority:** P1

**Dependencies:** [REQ-AGENT-055](#req-agent-055-pi-session-scoped-review-window), [REQ-AGENT-244](#req-agent-244-exact-round-review-completion)

**Verification:** Automated: [review completion markers](../../src/__tests__/lib/review-completion-state.test.ts), [Pi range assignment](../../src/__tests__/lib/review-enforcement.test.ts), [Claude range assignment](../../host/__tests__/git-push-review-reminder.test.js), [runner honors caller scope](../../host/__tests__/run-review-lane.test.js)

**Status:** Implemented

---
### REQ-AGENT-002: Agent Selection at Session Creation

**Intent:** Users must be able to choose which AI agent to use when creating a session.

**Applies To:** User

**Acceptance Criteria:**

1. Session creation accepts an optional coding-agent selection. <!-- @impl: src/routes/session/crud.ts::CreateSessionBody --> <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002 AC2: POST /api/sessions accepts all seven valid agent types) -->
2. Invalid agent types are rejected at session creation. <!-- @impl: src/types.ts::AgentTypeSchema --> <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002 AC2: POST /api/sessions accepts all seven valid agent types) -->
3. The selected agent type is persisted in the session record. <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002: Agent Selection at Session Creation) --> <!-- @manual -->
4. Among available choices, the Code picker marks the last explicitly selected agent as `Last used` without selecting it automatically. Creating a session without an explicit agent does not replace that preference. <!-- @impl: web-ui/src/components/CreateSessionDialog.tsx::SessionAgentChoices --> <!-- @impl: web-ui/src/components/Layout.tsx::handleCreateSession --> <!-- @impl: web-ui/src/stores/session.ts::createSessionWithClone --> <!-- @test: web-ui/src/__tests__/components/CreateSessionDialog.test.tsx (highlights last used agent type) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (preserves the last explicitly chosen agent when Vibe launches Pi) --> <!-- @manual -->
5. When `agentType` is omitted, creation leaves a sparse record for installed Claude Code and otherwise records the first selectable coding agent or Bash. <!-- @impl: src/routes/session/crud.ts::app --> <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002 AC5: session created without agentType has no agentType field in response) --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (REQ-AGENT-002 AC5: an omitted agentType falls back to the first installed coding agent) -->
6. The session-creation UI renders a `beta` badge on agents in preview status: `antigravity` and `opencode` carry the badge; all other agents (Claude Code, Codex, Copilot, Pi, Bash) render without one. <!-- @impl: web-ui/src/components/CreateSessionDialog.tsx::SessionAgentChoices --> <!-- @test: web-ui/src/__tests__/components/CreateSessionDialog.test.tsx (Agent type selection) -->
7. Session creation rejects a valid agent type whose shared launcher is omitted from the deployment image. <!-- @impl: src/routes/session/crud.ts::app --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (REQ-AGENT-002 AC7: omitted agentType '%s' is rejected) -->

**Constraints:**

- Agent type is immutable after session creation (a new session is required to switch agents).
- The `bash` agent type provides a plain terminal without an AI agent.
- Enterprise session selection follows [REQ-ENTERPRISE-003](#req-enterprise-003-agent-allowlist-in-enterprise-mode).

**Priority:** P0

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents)

**Verification:** Automated: [session-agent-allowlist.test.ts](../../src/__tests__/routes/session-agent-allowlist.test.ts), [session-agent-type.test.ts](../../src/__tests__/routes/session-agent-type.test.ts), [CreateSessionDialog.test.tsx](../../web-ui/src/__tests__/components/CreateSessionDialog.test.tsx), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-123: Installed-agent runtime availability

**Intent:** Users can select and start only agents whose shared launchers exist in the deployed image.

**Applies To:** User

**Acceptance Criteria:**

1. Runtime availability intersects build-installed agents with any narrower deployment policy. <!-- @impl: src/lib/agent-allowlist.ts::allowedAgents --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (REQ-AGENT-123 AC1: enterprise and build allowlists are intersected) -->
2. Malformed installed-agent configuration resolves to Bash only. <!-- @impl: src/lib/agent-allowlist.ts::installedAgents --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (REQ-AGENT-123 AC2: malformed configuration fails closed to bash) -->
3. The user profile publishes the resolved creation set. <!-- @impl: src/routes/user-profile.ts::app --> <!-- @test: src/__tests__/routes/user-profile-enterprise.test.ts (REQ-AGENT-123 AC3: allowedAgents lists only build-installed agents plus bash) -->
4. Last-agent preference writes reject an agent whose launcher is omitted. <!-- @impl: src/routes/preferences.ts::app --> <!-- @test: src/__tests__/routes/preferences-enterprise.test.ts (REQ-AGENT-123 AC4: lastAgentType is rejected when its CLI is omitted from the image) -->
5. Starting a persisted session whose launcher is omitted fails before container startup. <!-- @impl: src/routes/container/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/container/lifecycle.test.ts (REQ-AGENT-123 AC5: rejects starting a persisted session whose CLI is omitted from the image) -->

**Constraints:**

- Bash remains available without a coding-agent package.
- An absent installed-agent value preserves every supported agent.
- A malformed installed-agent value fails closed to Bash.
- Every narrower policy intersects with the resolved installed set.

**Priority:** P1

**Dependencies:** [REQ-AGENT-002](#req-agent-002-agent-selection-at-session-creation), [REQ-OPS-040](operations.md#req-ops-040-selected-coding-agent-packaging), [REQ-ENTERPRISE-003](#req-enterprise-003-agent-allowlist-in-enterprise-mode)

**Verification:** Automated: [lifecycle.test.ts](../../src/__tests__/routes/container/lifecycle.test.ts), [preferences-enterprise.test.ts](../../src/__tests__/routes/preferences-enterprise.test.ts), [session-agent-allowlist.test.ts](../../src/__tests__/routes/session-agent-allowlist.test.ts), [user-profile-enterprise.test.ts](../../src/__tests__/routes/user-profile-enterprise.test.ts)

**Status:** Implemented

---

### REQ-AGENT-124: Agent-choice profile hydration

**Intent:** Session-creation surfaces expose no unverified launcher before profile hydration while remaining compatible with older user-profile responses.

**Applies To:** User

**Acceptance Criteria:**

1. The New Session dialog withholds every choice before profile hydration. <!-- @impl: web-ui/src/components/CreateSessionDialog.tsx::SessionAgentChoices --> <!-- @test: web-ui/src/__tests__/components/CreateSessionDialog.test.tsx (withholds every agent choice until /api/user hydrates) -->
2. The clone-into-new-session surface withholds every choice before profile hydration. <!-- @impl: web-ui/src/components/github/ClonePickerNewSession.tsx::agentOptions --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (withholds new-session agent choices until /api/user hydrates) -->
3. After hydration, the New Session dialog renders only the resolved profile set. <!-- @impl: web-ui/src/components/CreateSessionDialog.tsx::SessionAgentChoices --> <!-- @test: web-ui/src/__tests__/components/CreateSessionDialog.test.tsx (renders only build-installed agents outside enterprise mode) -->
4. After hydration, the clone-into-new-session surface renders only the resolved profile set. <!-- @impl: web-ui/src/components/github/ClonePickerNewSession.tsx::agentOptions --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (renders only build-installed agents outside enterprise mode) -->
5. A successful legacy non-enterprise profile without `allowedAgents` hydrates to the full catalog. <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @test: web-ui/src/__tests__/components/enterprise-app-routing.test.tsx (REQ-AGENT-124: legacy profile agent fallback) -->
6. A successful legacy enterprise profile without `allowedAgents` hydrates to the enterprise catalog. <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @test: web-ui/src/__tests__/components/enterprise-app-routing.test.tsx (REQ-AGENT-124: legacy profile agent fallback) -->

**Constraints:**

- `null` denotes only unresolved hydration.
- Legacy defaults apply only after a successful profile response omits the optional field.

**Priority:** P1

**Dependencies:** [REQ-AGENT-123](#req-agent-123-installed-agent-runtime-availability), [REQ-ENTERPRISE-003](#req-enterprise-003-agent-allowlist-in-enterprise-mode)

**Verification:** Automated: [ClonePicker.test.tsx](../../web-ui/src/__tests__/components/ClonePicker.test.tsx), [CreateSessionDialog.test.tsx](../../web-ui/src/__tests__/components/CreateSessionDialog.test.tsx), [enterprise-app-routing.test.tsx](../../web-ui/src/__tests__/components/enterprise-app-routing.test.tsx)

**Status:** Implemented

---

### REQ-AGENT-003: Agent CLI Auto-Started in Tab 1

**Intent:** A native agent start makes the selected CLI available in the first terminal tab without manual user intervention.

**Applies To:** User

**Acceptance Criteria:**

1. Ordinary native startup launches the configured CLI once in the initial pane. Managed Pi follows the surface and saved-pane rules in [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff). <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (AC1 dynamic: an agy (Antigravity) tab emits its launch command into .bashrc) -->
2. Claude Code starts in permissions-bypass mode appropriate for an isolated sandbox container. <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (AC1+AC2+AC4: default layout writes the claude --dangerously-skip-permissions launch line + hardened PATH into .bashrc) -->
3. User-created classic manual tabs and Herdr-created tabs or panes open plain Bash and do not auto-start another agent. <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (AC3: generated .bashrc guards autostart with the MANUAL_TAB skip branch) -->
4. The agent CLI is findable on the system PATH in all terminal sessions. <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (AC1+AC2+AC4: default layout writes the claude --dangerously-skip-permissions launch line + hardened PATH into .bashrc) -->

**Constraints:**

- [REQ-TERM-035](terminal.md#req-term-035-terminal-readiness-follows-mode-and-workspace) owns terminal readiness after launch.
- Suppress agent CLI auto-update checks at session start.
- Each agent has its own mechanism for suppressing auto-updates.
- Normal startup prepares tab autostart after initial R2 restore and before launching the bisync baseline. Host agent launch runs independently; the baseline does not wait for agent readiness.

**Priority:** P0

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents), [REQ-AGENT-002](#req-agent-002-agent-selection-at-session-creation), [REQ-TERM-035](terminal.md#req-term-035-terminal-readiness-follows-mode-and-workspace)

**Verification:** Automated: [entrypoint-tab-autostart.test.js](../../host/__tests__/entrypoint-tab-autostart.test.js)

**Status:** Implemented

---

### REQ-AGENT-211: Classic Agent Transcript Resume

**Intent:** A stopped Classic session must resume the exact native Pi or Claude conversation it started, without selecting an unrelated transcript.

**Applies To:** User

**Acceptance Criteria:**

1. A new native Classic launch starts one empty conversation under a newly generated UUID. <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-211 AC1+AC3+AC4: binds fresh and restored Pi and Claude launches to the Codeflare session) -->
2. Fresh Classic Pi startup opens the seeded transcript with its exact ID and path. <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: scripts/ci/smoke-openvscode-sidebar-image.mjs (packaged Pi opens the exact seeded Classic transcript) --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-211 AC1+AC3+AC4: binds fresh and restored Pi and Claude launches to the Codeflare session) -->
3. Restoring a retained conversation to native Terminal starts the immutable tab-1 agent with the same UUID. <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-211 AC1+AC3+AC4: binds fresh and restored Pi and Claude launches to the Codeflare session) --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (REQ-AGENT-211 AC3: persists only the current classic agent-session binding) -->
4. Native restore resumes the retained synced transcript. If launch validation finds the saved Pi transcript has aged out, report it unavailable without launching Pi. <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-211 AC1+AC3+AC4: binds fresh and restored Pi and Claude launches to the Codeflare session) --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-211 AC4: standalone restore reports unavailable without launching a substitute) -->
5. A different Codeflare session receives a different native conversation UUID. <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-211 AC5: a different Codeflare session starts empty under a different native ID) -->
6. Standalone Classic Pi `/resume` atomically adopts an eligible saved workspace transcript, including a valid native fork and repeated selections. <!-- @impl: preseed/agents/pi/extensions/classic-session-binding.ts::adoptClassicResumedSession --> <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @test: src/__tests__/lib/pi-classic-session-binding.test.ts (REQ-AGENT-211 AC6: Classic Pi adopts every explicit resumed transcript) --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-211 AC6: restarts Classic Pi with its last explicitly resumed named session) -->

**Constraints:**

- The binding is scoped only by the immutable Codeflare session ID.
- Only initial creation or an explicit successful Pi resume changes an ordinary native binding.
- [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff) owns alternate-writer startup and binding changes for managed Pi. A known managed binding without a unique matching native root transcript is unavailable on Resume; it does not select another transcript or start empty. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualifyHistory) -->
- Historical Classic sessions without a binding start empty rather than guessing from the newest transcript.
- Herdr keeps its own native session-reference lifecycle and does not use this Classic bootstrap.

**Priority:** P0

**Dependencies:** [REQ-AGENT-003](#req-agent-003-agent-cli-auto-started-in-tab-1), [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start)

**Verification:** Automated: [Packaged Pi RPC probe](../../scripts/ci/smoke-openvscode-sidebar-image.mjs), [coding-agent-selection.test.js](../../host/__tests__/coding-agent-selection.test.js), [entrypoint-rclone-filters.test.js](../../host/__tests__/entrypoint-rclone-filters.test.js), [entrypoint-tab-autostart.test.js](../../host/__tests__/entrypoint-tab-autostart.test.js), [pi-classic-session-binding.test.ts](../../src/__tests__/lib/pi-classic-session-binding.test.ts)

**Status:** Implemented

---

### REQ-AGENT-272: Pi Chat and Terminal transcript handoff

**Intent:** Continue one managed Pi conversation across browser Chat and native Terminal without concurrent writers.

**Applies To:** User

**Acceptance Criteria:**

1. For eligible Classic Pi, Start uses the saved writer surface even with an empty request body. The [session preference contract](#req-agent-276-vibe-and-code-workspace-preference) governs how that surface is selected and retained. <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-AGENT-272 AC1: forwards $terminalMode $surface with Start body $body) --> <!-- @test: src/__tests__/routes/session-workspace.test.ts (REQ-AGENT-272 AC1: explicit Chat cannot override Herdr mode; ordinary Pi creation still works) --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: src/routes/container/lifecycle.ts::app --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-272 AC1: a fresh Chat-first Classic boot does not create a CLI conversation) --> <!-- @test: host/__tests__/prewarm-orphan-expiry.test.js (REQ-AGENT-272 AC1: Classic Terminal starts after profile restore while cloning continues) -->
2. Classic opens the same conversation, even if empty, only after the previous writer closes. A failed transfer keeps the binding. If the destination might hold write access, no other writer starts until ownership is resolved. <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-273: a possibly consumed native re-entry remains fenced) --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272: an unconfirmed Chat startup retirement cannot dispatch another writer) --> <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272 AC2: an empty conversation switches without another prompt) --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272 AC2: an ambiguous launch rejects new owners until the original launch is resolved) --> <!-- @test: host/__tests__/entrypoint-tab-autostart.test.js (REQ-AGENT-272 AC2: a configured secondary Classic Pi never receives the primary conversation) --> <!-- @test: host/__tests__/prewarm-orphan-expiry.test.js (REQ-AGENT-272 AC2: idle ${mode} primary remains available for a Chat-to-Terminal switch after orphan expiry) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
3. Switching surfaces blocks new prompts and automatically stops current execution without waiting for a normal reply. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272 AC3: ${source} requests abort before ${target} may open the saved conversation) -->
4. Above phone width, framed Vibe centers Chat with a matching header directly above it, except during [tablet keyboard fit](#req-agent-292-tablet-chat-keyboard-fit) or when an [active touch notice](github.md#req-github-320-nonblocking-terminal-repository-restore-notice) needs clearance. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--chat --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
5. Only the authenticated owner using the current eligible generation reaches that generation’s Chat transport. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (REQ-AGENT-272 AC5: submits, reads, and cancels only the owned generation’s exact handoff request) --> <!-- @test: src/__tests__/container/terminal-ws-relay.test.ts (REQ-AGENT-272 AC5: reconnect after Pi web’s private process exits cannot start a new generation) --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (REQ-AGENT-272 AC5: stale stock prompts and reconnects cannot attach to a replacement writer) -->
6. A cancellation request to the handoff API can preserve the current turn only before Abort is committed. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272 AC6: cancellation before abort keeps the turn; after abort it cannot undo the stop) --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-272 AC3+AC6: stopping fences the terminal and aborts the admitted pre-stream turn before release) -->
7. Chat opens even when the restored profile contains the bundled Pi Web Workflows registration. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (verifyRestoredBundledWorkflows) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#pi-chat-handoff-acceptance -->

**Constraints:**

- [REQ-AGENT-287](#req-agent-287-empty-and-restored-vibe-layout) owns responsive panel sizing.
- Unread snapshots in embedded Chat expose only the current conversation and workspace. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->
- Only Classic Terminal workspaces support Pi Chat handoff. <!-- @impl: src/container/pi-web.ts::isPiWebEligible --> <!-- @test: src/__tests__/container/session-stop.test.ts (REQ-AGENT-272 AC1: the DO refuses a handoff Start with $stored stored and $requested requested) --> <!-- @test: host/__tests__/repository-restore-order.test.js (REQ-TERM-033 AC2: real host prewarm waits for restored snapshot bytes and the init flag) -->
- Malformed nonempty JSON is rejected before Start claims the session. <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (rejects malformed nonempty Start JSON before claiming the session) -->
- Use the pinned Pi Web server with the SDK that owns the installed Pi CLI. <!-- @impl: host/src/pi-web-services.ts::managedPiPackage --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (checkReady) -->
- Managed Terminal rejects unreviewed Pi versions or changed prompt-preflight boundaries before launch. <!-- @impl: image/pi-web/native-preflight.mjs::profiles --> <!-- @test: host/__tests__/pi-runtime-pins.test.js (REQ-AGENT-272 AC3: the managed terminal rejects preflight drift before launching Pi) -->
- Preserve writer admission and transcript persistence.
- Passive Chat reads bind the owner before accessing the private port and recheck ownership and the running generation before dispatch and delivery. <!-- @impl: src/container/index.ts::forwardPiWebRead --> <!-- @impl: src/container/index.ts::admitsPiWeb --> <!-- @test: src/__tests__/container/terminal-ws-relay.test.ts (REQ-AGENT-272 AC5: an owner change during an admitted read prevents private delivery) --> <!-- @test: src/__tests__/container/terminal-ws-relay.test.ts (REQ-AGENT-272 AC5: discards the private response if the owner changes at the port) -->
- Live turns never transfer between processes.
- Default open paths, independently opened panes and VS Code retain their behavior and Git capabilities.
- [REQ-AGENT-311](#req-agent-311-vibe-to-code-switch-recovery) owns recovery after an interrupted switch.
- [REQ-AGENT-273](#req-agent-273-pi-handoff-continuity) owns handoff feedback and native re-entry.
- [REQ-AGENT-274](#req-agent-274-stock-pi-chat-controls) owns retained stock controls.
- [REQ-AGENT-275](#req-agent-275-classic-pi-chat-startup) owns startup readiness and frame reload.
- [REQ-AGENT-283](#req-agent-283-initial-chat-service-recovery) owns initial service retry.

**Priority:** P1

**Dependencies:** [REQ-AGENT-211](#req-agent-211-classic-agent-transcript-resume), [REQ-TERM-035](terminal.md#req-term-035-terminal-readiness-follows-mode-and-workspace), [REQ-IDE-048](browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions), [REQ-SESSION-018](session-lifecycle.md#req-session-018-d1-lifecycle-evidence-is-generation-fenced), [REQ-SEC-012](security.md#req-sec-012-container-auth-token-per-do-lifecycle)

**Verification:** Automated: [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Workspace layout](../../web-ui/src/__tests__/components/Layout.test.tsx), [Chat panel](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Classic startup](../../host/__tests__/entrypoint-tab-autostart.test.js), [Host switch coordinator](../../host/__tests__/pi-web-handoff.test.js), [Native abort](../../host/__tests__/pi-web-native-stop.test.js), [Native preflight](../../host/__tests__/pi-runtime-pins.test.js), [Primary readiness](../../host/__tests__/prewarm-orphan-expiry.test.js), [Worker creation](../../src/__tests__/routes/session-workspace.test.ts), [Worker Start](../../src/__tests__/routes/container-lifecycle.test.ts), [Classic eligibility at DO Start](../../src/__tests__/container/session-stop.test.ts), [Classic eligibility at Host startup](../../host/__tests__/repository-restore-order.test.js), [Worker ingress](../../src/__tests__/routes/pi-web-auth-chain.test.ts), [native DO relay](../../src/__tests__/container/terminal-ws-relay.test.ts), [Stock service smoke](../../scripts/ci/smoke-pi-web-services.mjs); Manual: [Packaged Chat handoff acceptance](../../documentation/lanes/terminal-and-ide.md#pi-chat-handoff-acceptance)

**Status:** Planned

---

<a id="req-agent-273-pi-chat-continuity-and-controls"></a>
### REQ-AGENT-273: Pi handoff continuity

**Intent:** Present accessible handoff feedback and preserve native user interaction while resuming a managed Pi conversation.

**Applies To:** User

**Acceptance Criteria:**

1. Announce the pending destination without reading the shuffled loading text. <!-- @impl: web-ui/src/components/PiWorkspaceMode.tsx::PiWorkspaceMode --> <!-- @test: web-ui/src/__tests__/components/PiWorkspaceMode.test.tsx (shows pending feedback in the destination option while retaining the current mode) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
2. Passive refresh or reconnect cannot acquire a writer or wake a stopped container. While visible, passive surface reads poll every 30 seconds when settled and every second during handoff. Hidden tabs pause those reads and refresh on return. <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @test: web-ui/src/__tests__/hooks/usePiWebSurface.test.ts (REQ-AGENT-273: slows settled status reads, pauses while hidden, and observes handoff promptly) --> <!-- @test: web-ui/src/__tests__/hooks/usePiWebSurface.test.ts (REQ-AGENT-273: reconciles a locally pending switch in a continuously visible tab) --> <!-- @test: web-ui/src/__tests__/hooks/usePiWebSurface.test.ts (REQ-AGENT-273: observes a visible Code handoff one second after a read conflict) --> <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272 AC2+AC5: an admitted web request cannot outlive the writer or let a stale tab reopen it) --> <!-- @test: src/__tests__/container/terminal-ws-relay.test.ts (REQ-AGENT-272 AC5: reconnect after Pi web’s private process exits cannot start a new generation) -->
3. Normal handoff preserves the selected branch; [forced recovery](#req-agent-311-vibe-to-code-switch-recovery) opens the last saved branch. Neither path replays the interrupted prompt or queue. <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualifyHistory) --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272 AC3: ${source} requests abort before ${target} may open the saved conversation) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
4. Terminal text recovered by Abort returns as an editable, unsent draft. <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
5. Ordinary quit returns to a usable shell in the same Terminal pane. <!-- @manual: documentation/lanes/terminal-and-ide.md#quit-and-reopen-native-pi -->
6. Explicit Terminal re-entry opens the exact saved transcript after the previous writer exits. If interrupted, the shell stays selected and re-entry is retryable only after the unused launch is safely revoked. <!-- @impl: host/src/pi-web-runtime.ts::rearmSelectedTerminal --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-273: a safely revoked native re-entry leaves Terminal selected) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#quit-and-reopen-native-pi -->
7. Returning from Chat after an ordinary quit resumes the original switch and exact transcript when a fresh launcher registers in the original Terminal pane, without a separate retry click. <!-- @impl: host/src/pi-web-runtime.ts::rearmSelectedTerminal --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the original native terminal reachable while the Host waits for a new launcher registration) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#quit-and-reopen-native-pi -->

**Constraints:** [REQ-AGENT-280](#req-agent-280-attachment-gated-workspace-reveal) owns destination display readiness.

**Priority:** P1

**Dependencies:** [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Mode dropdown](../../web-ui/src/__tests__/components/PiWorkspaceMode.test.tsx), [Workspace panes](../../web-ui/src/__tests__/components/Layout.test.tsx), [Chat panel](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Host handoff coordinator](../../host/__tests__/pi-web-handoff.test.js), [DO relay](../../src/__tests__/container/terminal-ws-relay.test.ts), [Packaged handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs); Manual: [Switch one writer at a time](../../documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time), [Quit and reopen native Pi](../../documentation/lanes/terminal-and-ide.md#quit-and-reopen-native-pi)

**Status:** Planned

---

### REQ-AGENT-311: Vibe-to-Code switch recovery

**Intent:** Cancel interrupted Chat work and recover Code without asking the user to retry the same switch.

**Applies To:** User

**Acceptance Criteria:**

1. An explicit switch shares one retry across transient Abort and idle-observation failures, only when no Chat operation is unconfirmed. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @test: host/__tests__/pi-web-handoff.test.js (Vibe-to-Code shares one transient retry across Abort and idle observation (${failures})) --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272: an unconfirmed Chat operation keeps Code fenced) -->
2. If normal release fails, the Host confirms exit of the workspace-owned Chat services and verifies the same saved transcript before opening Code on its last saved branch without replaying work. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272: Code stays closed if fallback cannot confirm Chat exited) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->
3. Forced recovery reports the last saved branch in Code without a manual retry; a current switch or status error takes precedence. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272: an explicit Code switch terminates stuck Chat and resumes its saved conversation) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the original native terminal reachable while the Host waits for a new launcher registration) -->
4. Status observation confirms a late Code launch only with the original writer receipt and never requests another writer. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272: a late exact Code receipt completes the switch without another launch) -->
5. After Code has been opened and detached, Vibe can return to the same managed primary even past the terminal disconnect deadline. <!-- @impl: host/src/server.ts::managedPiPrimary --> <!-- @impl: host/src/session.ts::Session --> <!-- @test: host/__tests__/session-idle-timeout.test.js (REQ-AGENT-311 AC5: Code remains available after an adopted primary spends twelve hours in Vibe) -->
6. If the Host knows the primary is missing, it refuses Code before Abort, release or ticket issuance, leaving the same Chat attachment, turn, composer and workflow controls usable. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-311 AC6: a missing Code primary leaves the running Chat in control) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) --> <!-- @test: web-ui/src/__tests__/hooks/usePiWebSurface.test.ts (REQ-AGENT-311 AC6: a refused Code switch unblocks the current Chat without a second request) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-311 AC6: a refused Code switch preserves the Vibe draft, Enter preference and workflow labels) -->

**Constraints:** Failed passive metadata reads, unread acknowledgments, or notification dismissals do not mark Chat work unconfirmed. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Host coordinator](../../host/__tests__/pi-web-handoff.test.js), [Disconnected primary](../../host/__tests__/session-idle-timeout.test.js), [Surface observer](../../web-ui/src/__tests__/hooks/usePiWebSurface.test.ts), [Chat composer](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Packaged handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs), [Workspace layout](../../web-ui/src/__tests__/components/Layout.test.tsx)

**Status:** Implemented

---

### REQ-AGENT-280: Attachment-gated workspace reveal

**Intent:** Keep the outgoing view visible until the destination can be used.

**Applies To:** User

**Acceptance Criteria:**

1. Retain the outgoing view until Code connects or Vibe clears the stock loading gate. Vibe can appear sooner for a native startup question or after frame retries are exhausted under AC6. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps Vibe visible after Host confirms Code until its terminal attaches) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the repository restore notice visible across Classic Chat and Terminal switches) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (restores the matching Chat attachment gate without replaying a %s handoff) -->
2. Code reveal selects the already-connected destination pane, including an off-grid fallback, without remounting or reconnecting within the same session generation. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps Vibe visible after Host confirms Code until its terminal attaches) --> <!-- @test: web-ui/src/__tests__/components/Terminal.test.tsx (keeps the prepared tiled socket through Code reveal and retires it on workspace change) -->
3. The browser offers no cancel action during a workspace switch, even when the mode menu is unavailable. <!-- @impl: web-ui/src/components/PiWebSwitchControls.tsx::PiWebSwitchControls --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-280 AC3: never offers browser cancellation even without the mode menu) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the source Chat during a waiting switch without a cancel button) -->
4. Returning to the same session generation during an unfinished Terminal-to-Chat handoff keeps Code visible until Chat attaches, subject to the reveal exceptions in AC1 and AC6. Returning does not request another writer. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (restores the matching Chat attachment gate without replaying a %s handoff) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
5. On return to the same session generation before the Host reports the interrupted Terminal-to-Chat handoff, the workspace mode control stays disabled while the original switch request is still outstanding. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (restores the matching Chat attachment gate without replaying a %s handoff) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
6. If the Host confirms a Code-to-Vibe switch but the destination exhausts frame retries, reveal the same Chat attachment without requesting another writer, showing recovery controls, or marking startup ready. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (reveals the confirmed Vibe destination after exhausting frame retries without reopening a writer) -->
7. On a fresh reopen of an eligible Pi session, the selector labels the effective generation mode or, if unknown, the saved preference. The selector then follows the Host-confirmed mode. A provisional label does not mean the workspace is ready. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (shows provisional %s on a fresh page with Dashboard default %s (%s, effective: %s), then Host %s) -->

**Constraints:** Hidden terminal attachment follows [REQ-TERM-011](terminal.md#req-term-011-visible-terminal-panes-own-websocket-connections); Chat sizing follows [REQ-AGENT-287](#req-agent-287-empty-and-restored-vibe-layout). When Enterprise policy no longer offers Pi, [REQ-AGENT-303](#req-agent-303-session-surfaces-after-enterprise-pi-policy-changes) governs reopen instead of AC7.

**Priority:** P1

**Dependencies:** [REQ-AGENT-273](#req-agent-273-pi-handoff-continuity)

**Verification:** Automated: [Workspace handoff](../../web-ui/src/__tests__/components/Layout.test.tsx), [Tiled socket lifetime](../../web-ui/src/__tests__/components/Terminal.test.tsx); Manual: [Switch one writer at a time](../../documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time)

**Status:** Planned

---

### REQ-AGENT-312: Workspace switch shade

**Intent:** Show switch progress without letting workspace clicks affect the outgoing view.

**Applies To:** User

**Acceptance Criteria:**

1. During a surface switch, dim only the workspace with a 50% black shade. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/styles/layout.css::.layout-switch-shade = rgb(0 0 0 / 50%) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
2. The shade blocks workspace clicks and makes covered terminal tabs inert while leaving header navigation usable. <!-- @impl: web-ui/src/styles/layout.css::.layout-switch-shade --> <!-- @impl: web-ui/src/components/TerminalTabs.tsx::TerminalTabs --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (locks the covered terminal tabs until a failed Vibe switch clears the shade) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
3. Hide the shade while a native startup question is shown, and remove it when the destination is revealed or the switch fails. On failure, restore input only to a confirmed source. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the source Chat during a waiting switch without a cancel button) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps Vibe visible after Host confirms Code until its terminal attaches) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the repository restore notice visible across Classic Chat and Terminal switches) -->
4. Use triple the standard status-label text size on desktop; reduce it on narrow screens so each word fits. <!-- @impl: web-ui/src/styles/layout.css::.layout-switch-shade = min(calc(var(--text-xl) * 3), 16vw) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
5. Shuffle the loading words unless reduced motion is requested. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/lib/use-scramble-text.ts::useScrambleText --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
6. Ordinary session opening shows neither the switch shade nor the preparation or surface-check placeholders. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (shows provisional %s on a fresh page with Dashboard default %s (%s, effective: %s), then Host %s) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (navigates to the new Vibe clone from the %s picker (%s)) -->
7. On the shade, center stacked **LOADING VIBES** or **LOADING TERMINAL** on black labels. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/styles/session-status-label.css::.session-status-label__word = #000 --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->

**Constraints:**

- Ordinary opening preserves [attachment gating](#req-agent-280-attachment-gated-workspace-reveal) and [Start warnings](#req-agent-279-direct-vibe-session-launch).
- On reportable unavailability after an observed status or while explicit Chat startup is pending, use the surface-read diagnostic only if neither Stop-and-reopen guidance nor a switch error takes precedence. <!-- @impl: web-ui/src/components/Layout.tsx::piWebProblem --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-AGENT-286: gives Stop and reopen guidance when the released Chat destination cannot be prepared) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the open Chat stable across a transient status failure without hiding sustained failure) -->
- While the startup progress screen is shown, keep the Chat panel and any diagnostic it contains hidden. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (keeps the standard startup screen until Open reveals Chat, without mounting a native terminal) -->
- Retain the [settled Chat polling behavior](#req-agent-277-retained-chat-on-dashboard-return): suppress the first transient failure and show sustained unavailability without replacing the frame. <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @impl: web-ui/src/components/Layout.tsx::piWebProblem --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the open Chat stable across a transient status failure without hiding sustained failure) -->
- Retain the error when the visible Chat panel rejects a supplied attachment. <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-272 AC5: never mounts an old, foreign, or malformed Chat frame for the current generation) -->
- [Automatic Chat frame retries](#req-agent-275-classic-pi-chat-startup) do not show a recovery message or button.

**Priority:** P1

**Dependencies:** [REQ-AGENT-280](#req-agent-280-attachment-gated-workspace-reveal)

**Verification:** Automated: [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Switch one writer at a time](../../documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time)

**Status:** Implemented

---

### REQ-AGENT-287: Empty and restored Vibe layout

**Intent:** Keep the composer easy to find in a fresh conversation without shrinking a restored conversation.

**Applies To:** User

**Acceptance Criteria:**

1. A ready, empty Chat without an open side pane starts compact with no history space, even if its history becomes ready after early measurements. On capable images, size the preloaded empty frame before enabling Open. <!-- @test: host/__tests__/pi-web-boundaries.test.js (REQ-AGENT-287 AC1: retained empty history) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (sizes late empty history before making the preloaded frame available to Open) --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts only ready empty history and expands in place on the first message) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts an empty history that becomes ready after startup sampling ends, without reloading) -->
2. Compact Chat keeps history collapsed on focus or typing without sending. It expands to its normal limits on the first visible message, from the center when the keyboard is closed and without animation under reduced motion. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts only ready empty history and expands in place on the first message) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
3. A restored Chat with populated history opens at full size. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
4. With the keyboard closed, center the framed header and panel together; on phones and in [full-screen sessions](terminal.md#req-term-064-full-screen-sessions) center the compact panel below the top header. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyRows) --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--chat --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
5. On phones, ready empty Chat docks directly above the keyboard while its controls fit (AC7). It follows keyboard resizing and recenters on dismissal, even when Back leaves the editor focused. <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (undocks phone Chat when Back closes the keyboard without blurring the prompt) --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::[data-chat-keyboard] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPhoneChatDock) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (keeps an empty Chat usable when the visual viewport shrinks (tablet: %s)) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
6. Refit retained Chat after unlock or returning from Code. Keep phone and tablet drafts and composers above opening or resizing keyboards, counting overlays once. After Send or blur, reclaim space only on keyboard closure, even without a viewport resize. <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (releases stale phone space after an embedded composer %s without a final resize) --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::watchChatViewport --> <!-- @test: host/__tests__/vibe-chat-keyboard.test.js (REQ-AGENT-287 AC6) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (keeps a retained Chat above the keyboard across scale rounding and a delayed return (tablet: %s)) --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (refits the existing Chat frame on %s without a viewport resize event) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
7. If an empty Chat measurement would clip the composer or status controls, Chat uses its normal size rather than collapsing or reloading. It remeasures when those controls finish layout, including when they mount after the transcript. Rotation refits the footer without requiring keyboard interaction. <!-- @impl: web-ui/src/components/PiWebChat.tsx::watchCompactHistory --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts only ready empty history and expands in place on the first message) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts when composer and status finish layout after the empty history has mounted) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (keeps an empty Chat usable when the visual viewport shrinks (tablet: %s)) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:**

- On desktop, framed Chat uses 80% of available width capped at 800 CSS px, except for the wide workspace in [REQ-AGENT-305](#req-agent-305-side-by-side-files-in-vibe). <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- The desktop frame uses 80% of the height left after the header, capped at 1200 CSS px. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Framed views up to 760px wide or 480px tall use 12px plus safe-area gutters instead of proportional sizing, subject to the wide workspace width above. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- On phones, the single header spans the screen at the top, respecting the safe area; full-size Chat fills the remaining area without a border or rounding. <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--chat --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Compact phone Chat reserves one pixel per side so the gray outline surrounds the focused composer. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyRows) --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--chat --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Respect [tablet keyboard fit](#req-agent-292-tablet-chat-keyboard-fit) and the [touch-notice exception](github.md#req-github-320-nonblocking-terminal-repository-restore-notice).
- The composer stays operable, including with the mobile keyboard or browser zoom. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-280](#req-agent-280-attachment-gated-workspace-reveal)

**Verification:** Automated: [Delayed history and preloaded Open sizing](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Phone keyboard geometry](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Planned

---

### REQ-AGENT-310: Empty Vibe picker sizing

**Intent:** Give transient controls and feedback room without abandoning the compact empty transcript.

**Applies To:** User

**Acceptance Criteria:**

1. Empty Vibe uses its normal height while a modal picker or active extension dialog is open, including model, reasoning and `/advisor`. After dismissal it returns to compact height without reloading when nothing else requires normal height. <!-- @impl: web-ui/src/components/PiWebChat.tsx::watchCompactHistory --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts only ready empty history and expands in place on the first message) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
2. Typing a slash prefix in empty Vibe expands the frame as soon as suggestions appear, so options can be read and selected. Dismissing the list restores compact height if nothing else needs the space. <!-- @impl: web-ui/src/components/PiWebChat.tsx::watchCompactHistory --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts only ready empty history and expands in place on the first message) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
3. An expanded notification tray in empty Vibe leaves room for the composer and footer at normal frame height. Collapsing the tray restores compact height in the same frame when nothing else needs the space. <!-- @impl: web-ui/src/components/PiWebChat.tsx::watchCompactHistory --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts only ready empty history and expands in place on the first message) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-287](#req-agent-287-empty-and-restored-vibe-layout)

**Verification:** Manual: [Check desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-305: Side-by-side Files in Vibe

**Intent:** Let users inspect workspace files without leaving Chat on wide desktops.

**Applies To:** User

**Acceptance Criteria:**

1. At framed workspace widths of 1440 CSS px or more, Files can appear to the right of Chat. <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--chat --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
2. The pane starts closed unless the browser has a saved Pi Web pane choice. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (starts with Sessions and Files panes closed unless the browser has saved a choice) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
3. Pi Web’s workspace chevron hides and restores the pane without reloading Chat. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebFilesChevron --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
4. While the side pane is open, empty Chat uses the normal frame height so the preview is not squeezed to composer height. <!-- @impl: web-ui/src/components/PiWebChat.tsx::watchCompactHistory --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts only ready empty history and expands in place on the first message) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
5. In narrower framed workspaces, Chat and Files switch the main view; in full-screen sessions the available pane width determines the stock layout. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

6. In embedded Vibe Files, **Open** displays a supported workspace image, using the existing image viewer if the browser blocks a new tab. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebFilesImageOpen --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::button.viewer-action --> <!-- @test: host/__tests__/pi-web-boundaries.test.js (REQ-AGENT-305 AC6: Files Open) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyFilesImageOpen) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:**

- The stock Files view does not gain write access.
- The Files tab and the pane chevron retain their separate stock actions.

**Priority:** P1

**Dependencies:** [REQ-AGENT-274](#req-agent-274-stock-pi-chat-controls), [REQ-AGENT-287](#req-agent-287-empty-and-restored-vibe-layout)

**Verification:** Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Planned

---

### REQ-AGENT-298: Stable user messages during tool updates

**Intent:** Keep formatted conversation text steady as new tool activity arrives.

**Applies To:** User

**Acceptance Criteria:**

1. When a live update reconciles an already visible user message with its saved copy, unchanged text keeps its formatted layout as tool activity appears. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebUserText --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyUserMessageDoesNotFlashSource) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
2. Embedded Vibe shows sanitized, formatted conversation text, not a frame of Markdown source, when a reply appears, changes in place, moves during paging or receives its saved identity. Text arriving with the saved copy still renders. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebUserText --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-298 AC2: saving a reply during tool activity never paints its Markdown source) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLiveHistory) -->
3. In embedded Vibe, wide tables retain their horizontal reading position when deferred previews enhance the reply. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebUserText --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeHistoryMenus) -->

**Constraints:** Preserve deferred previews and standalone Pi Web behavior.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [History](../../host/__tests__/vibe-chat-history.test.js), [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-275: Classic Pi Chat startup

**Intent:** Open the selected Classic Pi conversation without waiting on unrelated repository restoration.

**Applies To:** User

**Acceptance Criteria:**

1. Chat Start and Resume preload the stock frame behind the standard startup screen. Open reveals that frame only when the workspace is ready, Host confirms Chat and matching history is ready, including empty history. <!-- @test: web-ui/src/__tests__/components/InitProgress.test.tsx (keeps ready Chat covered until workspace sync resolves: %s) --> Older images without the versioned readiness signal retain the five-second grace after the loader disappears. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (enables Open on the exact loaded transcript without a fixed delay on capable images) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (waits five seconds after the stock loader disappears on legacy images) --> <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (keeps the standard startup screen until Open reveals Chat, without mounting a native terminal) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
2. Waiting to click Open, including while the browser is in the background, does not expire Chat startup. <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens the retained Chat in place: %s) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
3. Once the Pi profile and transcript are restored, either Classic surface can open while repositories still clone. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
4. Classic Chat and Terminal can switch in either direction while repositories clone. <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
5. Switching between Classic Chat and Terminal does not dismiss the active repository restore notice. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the repository restore notice visible across Classic Chat and Terminal switches) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
6. Chat retries failed navigation immediately. While Chat opens, an unmounted shell retries after four idle foreground seconds without document or asset progress. A mounted client still loading after 30 foreground seconds from frame load retries after one more second. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (recovers failed navigation at the same Chat URL without switching writers) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (bounds initial Chat startup during stalled %s) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (preserves slow Chat startup while scripts and the document make progress) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (recovers a stalled Chat client after its foreground bootstrap budget) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens the retained Chat in place: %s) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (does not reset an exhausted Chat frame on Dashboard return) -->
7. Verified native question evidence for the same opening attempt pauses attachment timeout within the stock question-time allowance. Writer confirmation and the single-writer fence still apply. <!-- @impl: image/pi-web/handoff-extension.ts::publishStartupQuestion --> <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->

**Constraints:**

- Hidden tabs and confirmed questions pause both deadlines. <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (credits script progress before and during a %s pause) -->
- Preserve progress and recheck overdue timers on return. <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (credits script progress before and during a %s pause) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (rechecks an overdue Chat deadline when a startup question clears) -->
- Silently retry each outage at most twice on the same attachment and conversation. <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (recovers failed navigation at the same Chat URL without switching writers) -->
- After Ready, surface conflicts refresh the catalog. <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (reconciles a Vibe startup read conflict against the catalog: %s) -->
- Only an ordered stop or newer generation returns Vibe to Dashboard without restarting. <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (reconciles a Vibe startup read conflict against the catalog: %s) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (preserves Back to the current session when reselecting a superseded Vibe launch) -->
- Retry recoverable writer starts twice at most on the original handoff across Dashboard visits. <!-- @impl: web-ui/src/components/Layout.tsx::recoveryFor --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens the retained Chat in place: %s) -->
- Conflicts and unconfirmed switches require fresh confirmation of that failed handoff before retry. <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens the retained Chat in place: %s) -->
- Never auto-retry definitive denials or uncertain ownership. <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens the retained Chat in place: %s) -->
- Only revealed Vibe Chat applies compact conversation and keyboard sizing. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- [REQ-TERM-016](terminal.md#req-term-016-terminal-pane-reconnect-and-resize-authority) governs Code geometry.
- Start and Resume retain the frame and header through Open, matching untiled Code header geometry. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (fits the Vibe startup header and retains the same Chat frame through Open (phone: %s)) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps Vibe visible after Host confirms Code until its terminal attaches) -->
- The stock-loader gate is best effort, not proof of live synchronization.
- [REQ-TERM-049](terminal.md#req-term-049-shared-workspace-startup-progress) owns startup status copy.
- [REQ-GITHUB-320](github.md#req-github-320-nonblocking-terminal-repository-restore-notice) owns restore outcome reporting and notice lifecycle.

**Priority:** P1

**Dependencies:** [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Ready and Open](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), [Chat frame](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Restore notification](../../web-ui/src/__tests__/components/Layout.test.tsx), [Stock document preparation](../../scripts/ci/smoke-pi-web-candidate.mjs), [Stock startup discovery](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Packaged Host handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs); Manual: [Choose the starting writer](../../documentation/lanes/terminal-and-ide.md#choose-the-starting-writer), [Held startup question](../../documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions)

**Status:** Planned

---

### REQ-AGENT-362: Classic Chat startup preparation

**Intent:** Prepare the selected Vibe conversation while the container and browser start, without bypassing writer admission or history readiness.

**Applies To:** User

**Acceptance Criteria:**

1. During restore, Classic Pi may read immutable dependencies for the selected surface at idle priority without evaluating them, reading the profile or delaying initialization. <!-- @test: host/__tests__/pi-web-preload.test.js (Code reads only native CLI bundles during restore, including large chunks) --> <!-- @impl: host/src/pi-web-preload.ts::startPiWebPreload --> <!-- @impl: host/src/pi-web-preload.ts::readPiWebDependencies --> <!-- @test: host/__tests__/pi-web-preload.test.js (reads only bounded image dependencies without evaluating code or following links) --> <!-- @test: host/__tests__/pi-web-preload.test.js (restricts read-ahead to eligible Classic Pi during pending restore) -->
2. On Vibe Start and Resume, only matching images use authenticated, privately cached build modules. <!-- @impl: web-ui/src/components/preloadPiClient.ts::preloadPiClient --> <!-- @impl: src/routes/pi-client.ts::useMatchingClient --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (delivers only signed-in build assets and leaves unmatched container documents scoped) -->
3. A bounded switch read may wait for attachment publication, retaining generation and ownership checks on delivery. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (forwards bounded attachment notification preferences only for the current switch read) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (listenForAttachment) -->
4. The scoped document preloads pinned formatting, Markdown and CSS dependencies alongside entry chunks using the same URLs as the selected client. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupDocument --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-candidate.mjs (verifyStartupModulePreloads) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyScopedStartupHints) --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (delivers only signed-in build assets and leaves unmatched container documents scoped) -->
5. Exact local Chat attachments overlap machine, project, workspace and session discovery, discarding failed or stale reads without prefetching any transcript. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupDiscovery --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyEmbeddedDiscovery) -->
6. Explicit Vibe Start and Resume may issue one scoped status read at foreground attachment mount after the matching generation is ready. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (limits early writer reads to a validated Chat start: %s) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (prepares only the selected Vibe start without opening before attachment: %s) -->
7. The writer deadline starts on the first scoped writer-opening request, not passive preload or prior Abort. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->

**Constraints:**

- Managed Vibe services use the bundled SDK from the selected Pi CLI package. <!-- @impl: image/pi-web/prepare-client.mjs::runtimePatched --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (managed Web reuses the selected CLI package’s bundled SDK) -->
- Chat-first services start after profile restore without opening a writer.
- Fresh Chat and Code share the native empty header format without loading the agent SDK into the Host. <!-- @impl: image/pi-web/classic-session-state.mjs::createClassicPiSeed --> <!-- @test: host/__tests__/entrypoint-enterprise-pi-models.test.js (REQ-AGENT-223: managed Enterprise launch selects Gateway without replacing the restored owner defaults) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->
- Dependency preloads never request transcript data or a writer.
- Passive loads, startup questions, hidden tabs, retries and replacement documents cannot trigger the early status read. <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (limits early writer reads to a validated Chat start: %s) -->
- The early status response never enables Open. <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (prepares only the selected Vibe start without opening before attachment: %s) -->
- Scoped documents and session data remain uncached. <!-- @impl: src/routes/pi-web.ts::scopedResponse --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (delivers only signed-in build assets and leaves unmatched container documents scoped) --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (never caches scoped Chat startup responses across generations: %s) -->
- Stock still opens the selected transcript. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupDiscovery --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
- [REQ-AGENT-275](#req-agent-275-classic-pi-chat-startup) governs writer confirmation, history readiness and Open.

**Priority:** P1

**Dependencies:** [REQ-AGENT-275](#req-agent-275-classic-pi-chat-startup)

**Verification:** Automated: [Dependency isolation](../../host/__tests__/pi-web-preload.test.js), [Managed SDK selection](../../scripts/ci/smoke-pi-web-services.mjs), [Worker delivery](../../src/__tests__/routes/pi-web-auth-chain.test.ts), [Document preparation](../../scripts/ci/smoke-pi-web-candidate.mjs), [Discovery](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Host handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs), [Chat mount](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Resume](../../web-ui/src/__tests__/components/Layout.test.tsx)

**Status:** Planned

---

### REQ-AGENT-340: Embedded Chat first reveal

**Intent:** Show a stable composer and transcript on new Chat documents without delaying a retained conversation.

**Applies To:** User

**Acceptance Criteria:**

1. Cover new Chat frames from mount, before document load, until Codeflare styles and the selected and transcript fonts settle or the presentation deadline expires. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::waitForChatStyles --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (keeps the first Chat reveal stable across background return: %s) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#compare-vibe-startup-and-return -->
2. Release the presentation hold within 1.5 seconds of loader clearance even if an asset stalls or history is late. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupDocument --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLoaderClearance) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (bounds the Chat cover from loader clearance with load delayed by %i ms) --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::CHAT_STYLE_BUDGET_MS = 1500 --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (keeps the first Chat reveal stable across background return: %s) -->
3. Returning to a retained document skips this hold and preserves the draft and scroll position. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (keeps the first Chat reveal stable across background return: %s) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#compare-vibe-startup-and-return -->
4. Load the Codeflare plugin without secondary script requests. <!-- @impl: Dockerfile::/tmp/codeflare-chrome.js --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeComposerHint) -->
5. Apply embedded Chat styles before browser plugin activation. <!-- @impl: image/pi-web/prepare-client.mjs::patchStartupStyles --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLoaderClearance) -->

**Constraints:**

- The presentation hold never hides a startup question or failure.
- Open still requires writer confirmation and the matching conversation’s history.

**Priority:** P1

**Dependencies:** [REQ-AGENT-275](#req-agent-275-classic-pi-chat-startup), [REQ-AGENT-288](#req-agent-288-codeflare-chat-theme)

**Verification:** Automated: [Chat frame](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Plugin delivery](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Compare Vibe startup and return](../../documentation/lanes/terminal-and-ide.md#compare-vibe-startup-and-return)

**Status:** Implemented

---

### REQ-AGENT-284: Pi Web image prewarm

**Intent:** Reduce cold stock Chat service startup work without opening a conversation.

**Applies To:** User

**Acceptance Criteria:**

1. In Pi-enabled images, fresh launches of both the stock gateway and session daemon accept their entrypoints from the baked Node compile cache. <!-- @impl: Dockerfile::image/pi-web/warm-compile-cache.mjs --> <!-- @test: image/pi-web/warm-compile-cache.mjs (verifyBakedCache) -->
2. Image prewarming starts no Pi conversation. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @test: image/pi-web/warm-compile-cache.mjs (measureStartup) -->

3. Prewarm the stock service extension transforms in the image cache used at runtime. A clean service boot with that cache needs no new Jiti transforms. <!-- @impl: image/pi-web/warm-compile-cache.mjs::bakeCompileCache --> <!-- @test: image/pi-web/warm-compile-cache.mjs (verifyBakedCache) -->

**Constraints:** Use an empty disposable profile and the installed package; no separate Pi Web version pin.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [Image cache bake](../../image/pi-web/warm-compile-cache.mjs)

**Status:** Planned

---

### REQ-AGENT-283: Initial Chat service recovery

**Intent:** Recover an interrupted Chat-first start without replacing the conversation.

**Applies To:** User

**Acceptance Criteria:**

1. After a recoverable initial Chat service failure, explicit retry opens the same bound transcript without starting a second writer. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272: timeout of the initial Chat writer exposes only the verified same-transcript retry) -->
2. An already-occupied Chat gateway rejects startup without changing the restored Pi profile. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyOccupiedGatewayPreservesProfile) -->

3. Before cleanup, a failed stock service boot records the preparation operation, elapsed time and available bounded failure codes in Host logs. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (verifyPackageListFailureDiagnostic) -->
4. Shutdown cancels in-flight stock service startup requests, including response-body reads, without emitting a boot-failure warning for the cancellation. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (verifyPendingBootRequestCancellation) -->
5. Host summarizes launch, daemon milestones, listeners, first and last health results, package listing, readiness, and failure cleanup for started children once per boot attempt. Missing milestones are null and do not gate readiness. Shutdown cancellation emits no summary. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyStockListenTimings) --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (verifyColdHealthRecovery) --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (verifyPackageListFailureDiagnostic) -->
6. On Chat writer confirmation, Host logs service wait, project/workspace setup, URL publication to request admission, and admission to session start, resource readiness, and writer confirmation. Missing milestones are null. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) --> The read-only transcript lookup can run alongside project and workspace lookup; both must finish and pass validation before publishing the Chat URL. <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->
7. Worker info logs time successful Chat document GETs and sample other successful stock GETs. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (reports bounded proxy timings only for a successful authorized document) --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (samples successful stock GETs but does not time non-success responses) -->
8. Chat stops starting ordinary health probes at 30 seconds; a preceding transient transport failure permits another probe within a 60-second hard cap. Startup still requires a successful health response. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (verifyColdHealthRecovery) -->

**Constraints:**

- Confirm the previous Chat startup attempt closed before retrying startup.
- The first dispatch of a writer-opening Chat read or session mutation uses a fresh socket, and neither operation is replayed. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: host/__tests__/session-wire-protocol.test.js (recovers passive reads and sends writer requests once on a fresh socket) -->
- After a pre-header reset on a reused socket, retry only a static asset or unread catalog GET once on a fresh socket; a failed passive unread GET does not create writer uncertainty. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: host/__tests__/session-wire-protocol.test.js (recovers passive reads and sends writer requests once on a fresh socket) -->
- Do not log raw errors, child output, profile data, or response bodies.
- General proxy failures use [bounded Vibe diagnostics](#req-agent-328-vibe-failure-diagnostics); [REQ-AGENT-318](#req-agent-318-chat-stop-failure-diagnostics) retains the Stop-specific response metadata.
- Use `snapshot` as the request category for machine-local transcript-snapshot warnings. For buffered replies, classify a private deadline as `timeout` even after upstream headers arrive, provided downstream headers have not been sent.
- Successful GET timing logs contain only request category and separate durations for authentication, session eligibility, and authorized dispatch through receipt of response headers. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (reports bounded proxy timings only for a successful authorized document) --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (samples successful stock GETs but does not time non-success responses) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-275](#req-agent-275-classic-pi-chat-startup)

**Verification:** Automated: [Handoff coordinator](../../host/__tests__/pi-web-handoff.test.js), [Packaged Host handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs), [Stock service smoke](../../scripts/ci/smoke-pi-web-services.mjs), [Worker proxy](../../src/__tests__/routes/pi-web-auth-chain.test.ts), [Host wire protocol](../../host/__tests__/session-wire-protocol.test.js)

**Status:** Planned

---

### REQ-AGENT-328: Vibe failure diagnostics

**Intent:** Make embedded Vibe proxy failures explainable through Cloudflare logs without adding diagnostic text to Chat.

**Applies To:** Operator

**Acceptance Criteria:**

1. Worker and Durable Object proxy failures log the observed hop, stage, safe category, operation, and available HTTP status or bounded transport evidence. The forwarded opaque request ID joins related failure records. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @impl: src/container/index.ts::logFailure --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (records authenticated browser navigation failures without forwarding diagnostics or accepting arbitrary data) --> <!-- @test: src/__tests__/container/index.test.ts (reports Stop failure at the %s boundary without starting a writer) -->
2. The container Host logs failed stock responses, including rejected upgrades, or dispatches with the same request ID, stage, and available status or transport code. <!-- @impl: host/src/pi-web-proxy.ts::logProxyFailure --> <!-- @test: host/__tests__/session-wire-protocol.test.js (recovers passive reads and sends writer requests once on a fresh socket) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (logs a stock WebSocket rejection and closes without leaking the response) -->
3. An embedded navigation-order fetch rejection can send a bounded same-origin diagnostic correlated to the original attempt. The Worker logs the reported rejection and leaves the root cause unknown if not observed. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebNavigationDiagnostics --> <!-- @impl: src/routes/pi-web.ts::reportBrowserDiagnostic --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (records authenticated browser navigation failures without forwarding diagnostics or accepting arbitrary data) -->

4. A rejected stock WebSocket upgrade closes downstream without forwarding the private stock response headers or body. <!-- @impl: host/src/pi-web-proxy.ts::upgrade --> <!-- @test: host/__tests__/session-wire-protocol.test.js (logs a stock WebSocket rejection and closes without leaking the response) -->
5. Non-503 Stop failures use the Stop category in general proxy warnings without adding the Stop 503 response metadata. <!-- @impl: src/container/pi-web-diagnostics.ts::piWebDiagnosticKind --> <!-- @impl: host/src/pi-web-proxy.ts::logProxyFailure --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (classifies a non-503 Stop refusal without changing the response or retrying) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (recovers passive reads and sends writer requests once on a fresh socket) -->

**Constraints:**

- Bind browser-derived correlation to the authorized owner, session, generation, and attachment scope. <!-- @impl: src/routes/pi-web.ts::browserCorrelation -->
- Never forward or log raw browser hints.
- Do not log request content, raw errors, URLs, credentials, or user/workspace IDs.
- Keep reporting best effort.
- Preserve authorization, notification UI, and original request semantics, including no replay. <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (forwards a navigation PUT once with its original bytes when optional correlation fails) -->
- Exclude expected cancellations from general failure warnings.

**Priority:** P1

**Dependencies:** [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Worker proxy](../../src/__tests__/routes/pi-web-auth-chain.test.ts), [Durable Object proxy](../../src/__tests__/container/index.test.ts), [Host wire protocol](../../host/__tests__/session-wire-protocol.test.js), [Packaged browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-AGENT-318: Chat Stop failure diagnostics

**Intent:** Diagnose an unconfirmed Stop without replaying it or disclosing request content.

**Applies To:** Operator

**Acceptance Criteria:**

1. A recognized Stop returning 503 after authentication carries an opaque request ID matching its warning and a bounded failure category in browser Network, even if the warning is sampled out. <!-- @impl: src/routes/pi-web.ts::reportStopFailure --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (correlates an authorized Chat Stop 503 without leaking private diagnostic data or replaying Stop) --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (reports an authenticated Stop admission failure even without a warning log) -->

**Constraints:**

- Response metadata exposes only the opaque request ID, bounded cause and stage, and available dispatch duration. Safe log fields follow [REQ-AGENT-328](#req-agent-328-vibe-failure-diagnostics).
- Authority read failures stay distinct from missing runtime credentials and private-port failures. <!-- @impl: src/container/index.ts::forwardPrivatePort --> <!-- @test: src/__tests__/container/index.test.ts (reports Stop failure at the %s boundary without starting a writer) -->
- No request paths, content, or raw errors appear in warnings or diagnostic headers.

**Priority:** P1

**Dependencies:** [REQ-AGENT-283](#req-agent-283-initial-chat-service-recovery)

**Verification:** Automated: [Worker failure diagnostics](../../src/__tests__/routes/pi-web-auth-chain.test.ts), [Container failure classification](../../src/__tests__/container/index.test.ts)

**Status:** Implemented

---

### REQ-AGENT-301: First Chat transcript timing

**Intent:** Distinguish dispatch, stock receipt, and response time without exposing internal timestamps to the browser.

**Applies To:** Operator

**Acceptance Criteria:**

1. Host logs relative dispatch, stock receipt, response headers, and finish times for the first admitted transcript snapshot per attachment. Unobserved milestones are null. The private receipt timestamp is not forwarded to browsers. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->

**Constraints:** Timing does not gate transcript readiness.

**Priority:** P2

**Dependencies:** [REQ-AGENT-283](#req-agent-283-initial-chat-service-recovery)

**Verification:** Automated: [Packaged Host handoff smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs)

**Status:** Planned

---

### REQ-AGENT-276: Vibe and Code workspace preference

**Intent:** Select Chat or Terminal without changing the workspace kind or starting a different writer unintentionally.

**Applies To:** User

**Acceptance Criteria:**

1. The authenticated user can save and read a Chat or Terminal Pi surface preference independently of the default workspace and Herdr preferences. <!-- @impl: src/routes/preferences.ts::mergePreferences --> <!-- @test: src/__tests__/routes/preferences.test.ts (persists the Pi surface default %s independently of workspace and Herdr settings) --> <!-- @test: web-ui/src/__tests__/api/client.test.ts (retains the persisted Pi surface %s in GET and PATCH responses) -->
2. Dashboard mode selection saves the default without opening a session. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (saves the mode from Dashboard without selecting a session) -->
3. In an eligible running workspace, header mode selection saves the default and switches the current conversation through the existing handoff. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the repository restore notice visible across Classic Chat and Terminal switches) -->
4. The header omits mode selection while Herdr or the VS Code default is active. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (hides Dashboard mode navigation with settings %j) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (hides the running workspace mode selector with settings %j) -->
5. The session card menu retains lifecycle actions but offers no Chat or Terminal override. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (keeps lifecycle actions but no mode actions in a %s Pi card menu) -->
6. Only creating an eligible new Pi session applies the Dashboard default. Stop and Resume use the session’s persisted initial mode or last confirmed explicit workspace switch, even when the Dashboard default is the opposite. A legacy row without a saved mode starts in Code; opening a still-running legacy session uses its live Host surface. <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/lib/session-repository.ts::recordPiSurface --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (retains the selected Pi surface across generation claims and rejects stale handoff receipts) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (applies the eligible Pi surface at Dashboard Start: %s) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (uses the saved Vibe default only when the newly created %s workspace (%s) is eligible) -->
7. Reopening running Pi never requests a switch, even without a retained view or with a different Dashboard default. [REQ-AGENT-280](#req-agent-280-attachment-gated-workspace-reveal) governs the displayed mode. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (reopens a running Pi in its current mode with Dashboard default %s from %s and settings %j) -->
8. A confirmed explicit workspace switch records a generation-scoped mode receipt independent of the requesting browser. Internal re-entry, retries without confirmation, and retirement do not change the saved mode. Normal Stop can record an unsettled receipt only for its owned termination intent. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @impl: src/lib/session-repository.ts::recordPiSurface --> <!-- @test: host/__tests__/pi-web-handoff.test.js (records only confirmed explicit workspace switches and retains the receipt through retirement) --> <!-- @test: src/__tests__/container/session-stop.test.ts (restores the confirmed Pi mode after normal Stop with a %s Host receipt) --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (retains the selected Pi surface across generation claims and rejects stale handoff receipts) -->

**Constraints:**

- [Enterprise Pi policy changes](#req-agent-303-session-surfaces-after-enterprise-pi-policy-changes) govern Start and Open when Pi is no longer offered.

- The Code-mode agent picker offers Pi without Chat or Terminal overrides. <!-- @impl: web-ui/src/components/CreateSessionDialog.tsx::SessionAgentChoices --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (starts Pi from the agent picker without surface override buttons (Herdr: %s)) -->
- Starting or opening from a card preserves the saved preference and workspace kind. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps saved preferences and workspace kind after a Dashboard card %s) -->
- A refresh never requests a switch.
- A status response carrying a new confirmed switch receipt updates the current generation’s saved and effective modes before acknowledging completion. <!-- @impl: host/src/pi-web-proxy.ts::control --> <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (REQ-AGENT-276 AC8: a confirmed switch status updates the public session mode before acknowledgement) -->
- Reject a switch acknowledgement superseded in flight without changing the newer session state. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (REQ-AGENT-276 AC8: refuses an already recorded receipt superseded by $change in flight) -->
- When reading a legacy row without a recorded effective mode, recover it only from a receipt with a positive sequence matching the current running or unreachable generation. Owned Stop receipt writes still follow AC8. <!-- @impl: src/lib/session-repository.ts::fromRow --> <!-- @test: src/__tests__/lib/session-d1-lifecycle.test.ts (projects effective Pi mode for $state with receipt $receiptGeneration/$sequence and recorded mode $recorded) -->
- Confirmed Stop clears the effective mode while retaining the saved preference. <!-- @impl: src/lib/session-repository.ts::confirmStopped --> <!-- @impl: web-ui/src/stores/session.ts::stopSession --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (confirms Stop immediately after Chat Ready without a batch refresh) -->
- Same-generation warm return follows [REQ-AGENT-277](#req-agent-277-retained-chat-on-dashboard-return).

**Priority:** P1

**Dependencies:** [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Layout](../../web-ui/src/__tests__/components/Layout.test.tsx), [Preferences API](../../src/__tests__/routes/preferences.test.ts), [Switch status](../../src/__tests__/routes/pi-web-auth-chain.test.ts), [API client](../../web-ui/src/__tests__/api/client.test.ts), [Stop and Resume](../../src/__tests__/container/session-stop.test.ts), [D1 lifecycle](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [Session store](../../web-ui/src/__tests__/stores/session.test.ts)

**Status:** Planned

---

### REQ-AGENT-303: Session surfaces after Enterprise Pi policy changes

**Intent:** Keep a running workspace's mode consistent between browsers without overwriting its saved preference.

**Applies To:** User

**Acceptance Criteria:**

1. If Pi remains installed but is no longer offered, ordinary Start opens a stopped Pi session in Code without replacing its saved Vibe preference. Reopening that generation in a fresh browser view still shows Code. <!-- @impl: src/container/index.ts::container --> <!-- @impl: src/lib/session-repository.ts::start --> <!-- @test: src/__tests__/container/session-stop.test.ts (records ordinary Code for the launched generation without replacing the saved Vibe mode) --> <!-- @test: src/__tests__/routes/session-public-d1.test.ts (projects the effective Pi surface separately from the saved preference in catalog and polling) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (uses ordinary Start for a saved Pi session no longer selectable (%s)) -->
2. Reopening a generation already running Vibe when Pi is no longer offered shows that Vibe is unavailable without switching writers. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (reopens Pi after deactivation without a writer switch (effective mode: %s)) -->

**Constraints:**

- Without effective-mode evidence, preserve the Terminal view without inferring the writer or requesting a handoff. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (reopens Pi after deactivation without a writer switch (effective mode: %s)) -->
- A guarded Stop result does not change the effective mode of a view still presented as running. <!-- @test: web-ui/src/__tests__/stores/session.test.ts (keeps effective Code while a stopped batch result is guarded (%s)) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-276](#req-agent-276-vibe-and-code-workspace-preference)

**Verification:** Automated: [Stop and Resume](../../src/__tests__/container/session-stop.test.ts), [D1 lifecycle](../../src/__tests__/lib/session-d1-lifecycle.test.ts), [Session projections](../../src/__tests__/routes/session-public-d1.test.ts), [Layout](../../web-ui/src/__tests__/components/Layout.test.tsx), [Session store](../../web-ui/src/__tests__/stores/session.test.ts)

**Status:** Planned

---

### REQ-AGENT-278: Narrow workspace header fallback

**Intent:** Keep essential workspace actions reachable when optional actions no longer fit.

**Applies To:** User

**Acceptance Criteria:**

1. If the narrow workspace-mode header still cannot fit after optional actions overflow into Profile, the remaining utilities wrap to a second row without shrinking 44px touch targets. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @impl: web-ui/src/styles/header.css::.header-with-workspace-mode --> <!-- @manual: documentation/lanes/terminal-and-ide.md#workspace-header-acceptance -->
2. The Dashboard and workspace mode dropdown sits immediately before Profile. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (places the labeled desktop mode dropdown immediately before Profile) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (places the labeled desktop mode dropdown immediately before Profile) -->
3. The trigger shows the current mode in uppercase at 16 px and weight 600 at default scale when it fits on desktop or tablet, using an icon on phones and in cramped headers. <!-- @impl: web-ui/src/styles/header.css::.session-switcher[data-workspace-mode] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @impl: web-ui/src/components/PiWorkspaceMode.tsx::PiWorkspaceMode --> <!-- @test: web-ui/src/__tests__/components/PiWorkspaceMode.test.tsx (compacts a desktop selector when Profile leaves too little room and restores it when the header expands) --> <!-- @test: web-ui/src/__tests__/components/PiWorkspaceMode.test.tsx (restores the shorter Vibe label after switching modes without resizing the header) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#workspace-header-acceptance -->
4. The open dropdown offers **Vibe Mode** and **Code Mode** and visibly marks only the current mode, even during a pending switch. <!-- @impl: web-ui/src/components/PiWorkspaceMode.tsx::PiWorkspaceMode --> <!-- @test: web-ui/src/__tests__/components/PiWorkspaceMode.test.tsx (offers the same exclusive choices in %s form) --> <!-- @test: web-ui/src/__tests__/components/PiWorkspaceMode.test.tsx (shows pending feedback in the destination option while retaining the current mode) -->
5. Profile is icon-only on Dashboard and workspace headers. The account email appears at the top of the open Profile menu. <!-- @impl: web-ui/src/components/Header.tsx::Header --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Header.test.tsx (shows the Profile email only at the top of the open workspace menu) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (shows the Profile email only at the top of the open Dashboard menu in %s) -->
6. An open mode dropdown stays open when a switch starts and closes on destination activation or switch failure, returning focus to its trigger if usable. <!-- @impl: web-ui/src/components/PiWorkspaceMode.tsx::PiWorkspaceMode --> <!-- @test: web-ui/src/__tests__/components/PiWorkspaceMode.test.tsx (shows pending feedback in the destination option while retaining the current mode) --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/hooks/useTerminal.test.ts (keeps keyboard focus in the header when a handoff terminal becomes active) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps Vibe visible after Host confirms Code until its terminal attaches) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the source Chat during a waiting switch without a cancel button) -->
7. Pointer input outside the pending dropdown dismisses it. Clicking Dashboard also opens Dashboard. <!-- @impl: web-ui/src/components/PiWorkspaceMode.tsx::PiWorkspaceMode --> <!-- @test: web-ui/src/__tests__/components/PiWorkspaceMode.test.tsx (dismisses the pending dropdown on %s pointer input without consuming the action) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->

**Constraints:**

- Center the Vibe Mode and Code Mode capitals vertically on the chevron and adjacent header icons. <!-- @impl: web-ui/src/styles/header.css::.session-switcher[data-workspace-mode]:not(.session-switcher--mobile) > span = text-box: trim-both cap alphabetic --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkCapCenter) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#workspace-header-acceptance -->
- Dashboard Settings, Profile fallback and operator icons match the mode trigger’s white base color. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-panel-header :is(.header-settings-button, .header-user-menu, .operator-activity-trigger) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) -->
- The visible workspace session name matches the mode trigger’s font size and weight. <!-- @impl: web-ui/src/styles/session-switcher.css::.session-switcher__name --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyWorkspaceHeaderIcons) -->
- The session switcher and neutral workspace action icons match the mode trigger’s white base without changing the Dashboard shortcut’s accent or action state colors. <!-- @impl: web-ui/src/styles/header.css::.header .session-switcher[role="button"] svg --> <!-- @impl: web-ui/src/styles/header.css::.header .header-actions :where( --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyWorkspaceHeaderIcons) -->
- Unavailable Vault and disabled mode controls share one solid gray in the workspace header, except that active Vault preparation retains its accent. <!-- @impl: web-ui/src/styles/header.css::.header .session-switcher[data-workspace-mode]:disabled --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyWorkspaceHeaderIcons) -->
- Sweep the selected accent across the enabled label letters or compact mode icon, without a border or moving chevron. <!-- @impl: web-ui/src/components/PiWorkspaceMode.tsx::PiWorkspaceMode --> <!-- @impl: web-ui/src/styles/header.css::.session-switcher[data-workspace-mode]:enabled > span --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#workspace-header-acceptance -->
- The sweep runs left to right in Code and right to left in Vibe every 9.6 seconds, with static text and icon under reduced motion or forced colors. <!-- @impl: web-ui/src/styles/header.css::mode-sweep --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-276](#req-agent-276-vibe-and-code-workspace-preference)

**Verification:** Automated: [Header](../../web-ui/src/__tests__/components/Header.test.tsx), [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Mode dropdown](../../web-ui/src/__tests__/components/PiWorkspaceMode.test.tsx), [packaged header icons](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Workspace header acceptance](../../documentation/lanes/terminal-and-ide.md#workspace-header-acceptance), [Pending switch navigation](../../documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time)

**Status:** Planned

---

### REQ-AGENT-277: Retained Chat on Dashboard return

**Intent:** Reveal the same already-open Chat without a new writer when returning from Dashboard or switching between two running Chats.

**Applies To:** User

**Acceptance Criteria:**

1. Dashboard can hide and retain an already-open Chat frame for the same running session and generation. Returning reveals the same frame without requesting a new writer. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (reuses the open Chat frame on Dashboard return and discards it on %s) -->
2. Stop, a generation change, or confirmed loss of Chat ownership discards only the affected retained frame. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (switches between two running Chats without replacing either frame or requesting a writer, then handles %s) -->

3. Opening Usage from Profile parks an already-open Chat just like Dashboard. Returning to its running session in the same generation reveals the same frame without requesting a writer. <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (returns from %s Profile Usage to the same Chat without another writer request) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#return-from-profile-usage -->

4. Alternating between two running, already-open Chats reveals their original frames without the startup screen or another writer request. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (switches between two running Chats without replacing either frame or requesting a writer, then handles %s) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-between-two-running-chats -->
5. Page exit discards all parked Chat frames. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (switches between two running Chats without replacing either frame or requesting a writer, then handles %s) -->

6. A settled Chat with a retained frame and no switch attempt or mutation suppresses the first network or server status-read failure. A consecutive failure is shown without replacing the frame. <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps the open Chat stable across a transient status failure without hiding sustained failure) -->
7. On browser return online, retrying the attention connection for a retained Chat does not replace its frame. <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (suppresses events after a cancelled switch and recovers in place after going online) -->

**Constraints:**

- Outside [MultiView](terminal.md#req-term-012-multiview-virtual-session-workspace), retain at most two Chat frames and show only the selected Chat.
- MultiView can show one Chat per member.

**Priority:** P1

**Dependencies:** [REQ-AGENT-273](#req-agent-273-pi-handoff-continuity)

**Verification:** Automated: [Layout](../../web-ui/src/__tests__/components/Layout.test.tsx), [Vibe component](../../web-ui/src/__tests__/components/PiWebChat.test.tsx); Manual: [Return from Profile Usage](../../documentation/lanes/terminal-and-ide.md#return-from-profile-usage), [Switch between two running Chats](../../documentation/lanes/terminal-and-ide.md#switch-between-two-running-chats)

**Status:** Planned

---

### REQ-AGENT-279: Direct Vibe session launch

**Intent:** Start Pi Chat directly without duplicating a pending launch or changing the last explicitly chosen agent.

**Applies To:** User

**Acceptance Criteria:**

1. In Vibe, Dashboard and the in-session menu start eligible Pi Chat directly from New Session. Neither shows an agent picker. Existing creation limits still apply. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (starts Pi Chat directly in Vibe unless the session limit is reached (%s)) --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::handleNewSession --> <!-- @impl: web-ui/src/components/Layout.tsx::createVibeSessionFromMenu --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens Pi Chat directly from the Vibe menu and handles %s) -->
2. Dashboard and the in-session Vibe menu keep New Session locked while a direct Vibe launch is pending, even across navigation. Completion or Stop releases the lock, subject to existing creation limits. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/stores/session.ts::startSession --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps New Session locked after Dashboard return until a Vibe launch %s) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens Pi Chat directly from the Vibe menu and handles %s) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (settles a cancelled Start without publishing Ready when Stop takes over) -->
3. The Code session menu can still open its agent picker and explicitly create a session during a pending Vibe launch. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens an explicitly created workspace from the Code picker while Vibe is pending) -->
4. A direct Vibe launch leaves the last explicitly selected agent unchanged. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (preserves the last explicitly chosen agent when Vibe launches Pi) -->
5. If an in-session Vibe launch cannot confirm Start, report it without creating another session or automatically retrying. <!-- @impl: web-ui/src/components/Layout.tsx::createVibeSessionFromMenu --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens Pi Chat directly from the Vibe menu and handles %s) -->
6. The warning appears only for the affected session and takes precedence over a refresh error. Dismissing it leaves the refresh error visible. <!-- @impl: web-ui/src/components/Layout.tsx::activeVibeStartError --> <!-- @impl: web-ui/src/components/Layout.tsx::handleDismissError --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens Pi Chat directly from the Vibe menu and handles %s) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps each Vibe Start warning with its own session when starts settle out of order) -->
7. Starting the affected session again, including via the repository picker, clears its old warning. If the Vibe retry remains unconfirmed, report the new result. <!-- @impl: web-ui/src/components/Layout.tsx::startWithVibeWarning --> <!-- @impl: web-ui/src/stores/session.ts::retryCloneStart --> <!-- @impl: web-ui/src/stores/vibe-start-warnings.ts::withVibeStartWarning --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens Pi Chat directly from the Vibe menu and handles %s) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (replaces a saved clone warning when picker Retry Start is %s) -->

**Constraints:** A temporary session-list omission only hides the warning. Confirmed deletion clears it and suppresses late results. <!-- @impl: web-ui/src/stores/session.ts::removeConfirmedSession --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps an unconfirmed Start that settles %s a temporary catalog omission) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (ignores unconfirmed Start results reported %s confirmed deletion) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-276](#req-agent-276-vibe-and-code-workspace-preference)

**Verification:** Automated: [Dashboard](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [Layout](../../web-ui/src/__tests__/components/Layout.test.tsx), [Session store](../../web-ui/src/__tests__/stores/session.test.ts)

**Status:** Planned

---

### REQ-AGENT-282: Stock Pi Chat navigation and footer defaults

**Intent:** Keep the embedded stock Chat focused on conversation and files.

**Applies To:** User

**Acceptance Criteria:**

1. In a fresh browser, the stock navigation pins Chat and Files only on both desktop and phone. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->
2. Vibe preserves saved browser navigation choices while displaying the fixed tabs in [REQ-AGENT-289 AC3](#req-agent-289-embedded-chat-chrome). <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (seeds stock navigation only when no browser preference exists (%s)) -->
3. The embedded Chat footer shows context usage without cumulative input/output token totals or USD cost. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.bar --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
4. Chat hides SYSTEM transcript rows from both live and saved history without changing the saved transcript. <!-- @manual: documentation/lanes/terminal-and-ide.md#verify-system-rows-are-hidden-in-chat -->
5. Embedded Chat hides the stock Refresh and Actions controls on desktop and mobile without hiding direct tab and Sessions navigation. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
6. In the Codeflare theme, the session-start summary, composer, model label, and footer context readout match the regular message body font size. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
7. In the Codeflare theme, the beginning-of-session summary has space above it. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:** Keep the required Terminal plugin loaded and unmodified.

Embedded startup request behavior is covered by [REQ-AGENT-289](#req-agent-289-embedded-chat-chrome).

**Priority:** P1

**Dependencies:** [REQ-AGENT-274](#req-agent-274-stock-pi-chat-controls)

**Verification:** Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout), [Stock controls](../../documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions), [SYSTEM row visibility](../../documentation/lanes/terminal-and-ide.md#verify-system-rows-are-hidden-in-chat)

**Status:** Planned

---

### REQ-AGENT-296: Vibe Sessions sidebar preference

**Intent:** Keep the first Vibe view clear without overriding a user's sidebar choice.

**Applies To:** User

**Acceptance Criteria:**

1. Without a saved preference, the Sessions sidebar starts closed and can be opened with its toggle. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
2. A fresh Chat frame on the same browser origin respects the saved sidebar choice. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (starts with Sessions and Files panes closed unless the browser has saved a choice) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
3. With the Sessions sidebar open, empty Chat uses the same normal frame height as with Files open. Closing both panes restores compact height without reloading the conversation. <!-- @impl: web-ui/src/components/PiWebChat.tsx::watchCompactHistory --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (compacts only ready empty history and expands in place on the first message) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-282](#req-agent-282-stock-pi-chat-navigation-and-footer-defaults)

**Verification:** Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Planned

---

### REQ-AGENT-289: Embedded Chat chrome

**Intent:** Keep only the controls needed in a Codeflare workspace.

**Applies To:** User

**Acceptance Criteria:**

1. The embedded sidebar hides Projects and its resize divider. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
2. The stock machine title and mark are hidden in the sidebar and mobile context header. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
3. Vibe keeps Chat and Files directly available, even with saved collapsed or unpinned preferences. Hide the stock navigation menu and its focus stop without changing stored preferences or removing the Sessions picker. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::fixVibeNavigation --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
4. The stale-conversation warning is hidden without hiding a failed refresh or disabling background refresh. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::hideStaleConversationNotice --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
5. The composer’s Jump to top and Jump to end controls are hidden and cannot take keyboard focus. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
6. Attach files matches Send and Stop in both button and icon size. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
7. The embedded header hides only the empty-session `(no messages)` title. The Sessions picker and its accessible label remain available, and real titles appear when stock provides them, even when the text equals the placeholder. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::hideEmptySessionTitle --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

8. Vibe hides per-session overflow buttons, bulk selection, counts, and cleanup. The Sessions title, session navigation, and New session remain available. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.action-menu-toggle --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
9. On mobile, the selected Chat or Files tab keeps its shaded background without an underline. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.mobile-tabs --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyMobileTabSelection) -->

**Constraints:**

- Chat, Files, Sessions, New session, and the sidebar toggle remain available.
- Embedded Chat reads the selected notification inbox after receiving the complete transcript snapshot. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupReads --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
- Writer admission and transcript persistence are unchanged.

**Priority:** P2

**Dependencies:** [REQ-AGENT-274](#req-agent-274-stock-pi-chat-controls)

**Verification:** Automated: [Stock browser navigation](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Planned

---

### REQ-AGENT-319: Embedded Chat skips background Terminal reads

**Intent:** Keep Terminal-only background reads out of an embedded Vibe conversation.

**Applies To:** User

**Acceptance Criteria:**

1. Embedded Vibe skips Terminal inventory during startup and panel invalidation. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupReads --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
2. Embedded Vibe skips workspace deletion-run lookups during startup and browser resume. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupReads --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->

**Constraints:** Suppress these unused background reads only in embedded Chat.

**Priority:** P2

**Dependencies:** [REQ-AGENT-289](#req-agent-289-embedded-chat-chrome)

**Verification:** Automated: [Stock browser resume](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-AGENT-315: Embedded Chat transcript recovery

**Intent:** Restore messages after a transient transcript read failure without resending input.

**Applies To:** User

**Acceptance Criteria:**

1. Embedded Chat retries transient transcript reads with bounded backoff only while the same conversation remains selected. It never resends input. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebSnapshotRecovery --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyTranscriptSnapshotRecovery) -->
2. If retries are exhausted, the stock failed refresh notice offers **Refresh messages**. When that read succeeds, the selected embedded transcript becomes ready. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebSnapshotRecovery --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyTranscriptSnapshotRecovery) -->
3. After recovery from an interrupted first transcript read, the composer shows the selected model’s supported thinking-level scale. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebSnapshotRecovery --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyTranscriptSnapshotRecovery) -->

**Constraints:** Does not change standalone Pi Web recovery.

**Priority:** P2

**Dependencies:** [REQ-AGENT-289](#req-agent-289-embedded-chat-chrome)

**Verification:** Automated: [Stock browser fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-AGENT-314: Chat composer branding

**Intent:** Identify the Codeflare composer and let phone and tablet users choose how Enter works in Vibe Mode without changing command or file shortcuts.

**Applies To:** User

**Acceptance Criteria:**

1. The English composer hint is “What would you like to do? Use / for commands, @ for files and # for models...”. It wraps without clipping in narrow panes. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::brandComposer --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.cm-content[data-empty] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeComposerHint) -->
2. The accessible editor name is “Message Codeflare” and its accessible hint matches the visible copy. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::brandComposer --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeComposerHint) -->
3. The `/`, `@`, `@ space`, and `#` composer shortcuts retain their stock behavior. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-vibe-composer-shortcuts -->
4. On touch phones and tablets, Settings → Session Defaults offers **Enter key as send** under Vibe Mode. It starts off, persists in this browser and remains available in landscape, split view and with a tablet mouse or trackpad. <!-- @impl: web-ui/src/lib/mobile.ts::isTouchDevice --> <!-- @impl: web-ui/src/lib/mobile.ts::isVibeTouchTablet --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (applies the saved Vibe shortcut by device, not viewport: %s) --> <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (persists the opt-in Enter key as send switch for Vibe Mode on %s) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (hides Enter key as send outside mobile Session Defaults) -->
5. When enabled on a phone or tablet, Enter sends in the active Vibe composer and Shift+Enter inserts a newline. <!-- @impl: web-ui/src/lib/vibe-enter.ts::bindVibeEnter --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeMobileEnter) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-vibe-composer-shortcuts -->
6. With the switch off, including after disabling it, Enter retains normal multiline input. <!-- @impl: web-ui/src/lib/vibe-enter.ts::bindVibeEnter --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeMobileEnter) -->
7. Composition, completions, disabled sends, the Send button, other fields, desktop and Code Mode retain their native behavior. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeMobileEnter) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-vibe-composer-shortcuts -->

**Constraints:** No change to Pi Web’s installed client.

**Priority:** P2

**Dependencies:** None.

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Vibe composer shortcuts](../../documentation/lanes/terminal-and-ide.md#check-vibe-composer-shortcuts)

**Status:** Implemented

---

### REQ-AGENT-351: Vibe Validator gestures

**Intent:** Let users inspect task progress without accidentally pausing validation or sending their draft.

**Applies To:** User

**Acceptance Criteria:**

1. Tap or press Enter on paused Validator to request activation. Enable immediately without a declaration gate. <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-353 AC6: plain and legacy tasks activate together without repair) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
2. Tap or press Enter on enabled Validator to append `Show execution graph.` on its own line. Focus the preserved draft without submitting or pausing. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
3. Hold enabled Validator and release to pause once without changing the draft. Mouse: 550 ms. Touch: preview at 450 ms, arm at 1.5 s with “Release to pause Validator”. Release during preview does nothing. <!-- @test: host/__tests__/vibe-workflow-tooltip.test.js (REQ-AGENT-351: touch preview, cancelled hold and intentional pause are distinct) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::bindWorkflowTooltip = 550 --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
4. Cancel the hold on pointer cancellation, leaving the button or handoff. A later right-click must not complete an abandoned hold. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->

**Constraints:** Retain `/validator pause` and the other workflow buttons’ current-conversation guards.

**Priority:** P2

**Dependencies:** [REQ-AGENT-316](#req-agent-316-vibe-loop-and-goal-composer-controls), [REQ-AGENT-350](#req-agent-350-read-only-pi-execution-graph)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Vibe controls](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-316: Vibe Loop and Goal composer controls

**Intent:** Let users control Validator, Loop and Goal in the current Chat without typing a command or losing their draft.

**Applies To:** User

**Acceptance Criteria:**

1. Keyboard-operable Validator (`transit-connection-variant`), Loop (`repeat`) and Goal (`flag-checkered`) buttons match Reasoning and follow Todo in the Vibe composer. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
2. Confirmed enabled or active state, including waiting, uses an accent-tinted button background, a neutral glyph at native enabled opacity, and the pressed accessibility state. Inactive glyphs dim like Reasoning. Unknown or unavailable controls are disabled. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-workflow-button --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: Compare the active tint and glyph opacity against Attach and the inactive state against Reasoning. -->
3. Buttons pause or resume only the current conversation, block duplicate in-flight requests and await confirmed state beyond command acknowledgment. The Validator button and `/validator resume` or `/validator pause` affect only this branch, never Loop or Goal. `/validator` reports status, including unavailable on incompatible images. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::todoValidator --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-317: Validator follows only its native manager and never toggles Loop or Goal) --> <!-- @test: host/__tests__/pi-todo-validator.test.js (REQ-AGENT-341 AC1: ${mode} seed loads its own opt-in validator) -->
4. Handoff disables actions when Chat does not accept work. A rejected or failed command is announced accessibly, without changing confirmed state, altering the draft, or retrying. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-272: scopes workflow snapshots to the current Chat document and connection) -->
5. With no current Goal or only a completed Goal, Goal focuses the composer and prefills `/goal execute open tasks without scope expansion, update and close finished tasks as you progress` only into an empty draft, without submitting. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
6. The controls use state only from the current same-origin Chat document. Disconnect or attachment replacement clears the old state. <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-272: scopes workflow snapshots to the current Chat document and connection) -->
7. After repeated disconnects, stalls or foreground return (including retained and restored pages), Vibe recovers Todo, Validator, Loop, Goal and agent counts in place. Preserve the draft, disabling actions until fresh current-attachment confirmation even on apparently open connections. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-316 AC7: resume requires fresh workflow confirmation without a socket close (%s)) --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (restores all workflow states when a backgrounded Chat exhausts reconnect attempts) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-316: visible Chat recovers workflow controls and counts without reloading (%s)) -->

**Constraints:** Use the existing attachment-scoped Chat connection and command route. Do not patch Pi Web, add polling, or change standalone Chat and Terminal.

**Priority:** P2

**Dependencies:** [REQ-AGENT-317](#req-agent-317-native-workflow-state-for-vibe-chat)

**Verification:** Automated: [Validator commands](../../host/__tests__/pi-todo-validator.test.js), [Workflow state](../../host/__tests__/pi-web-native-stop.test.js), [Packaged Chat browser smoke (order, disabled and pressed states, active/inactive background difference, and phone reachability)](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Chat wrapper tests](../../web-ui/src/__tests__/components/PiWebChat.test.tsx); Manual: [Vibe visual checks](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-320: Vibe Todo access and composer fit

**Intent:** Make open work discoverable without sending a prompt or crowding the composer.

**Applies To:** User

**Acceptance Criteria:**

1. The keyboard-operable Todo (`text-box-edit-outline`) button sits between Reasoning and Validator, followed by Loop and Goal. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
2. A pending, in-progress or still-checking task activates Todo. <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-317: publishes committed Todo state on tool results and resumes from the same branch) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @impl: image/pi-web/handoff-extension.ts::publishWorkflow --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-317: a last completed task stays accessible while checking and settles without a Todo tool call) -->
3. Active Todo opens the [popup](#req-agent-332-vibe-todo-popup); unconfirmed Todo only dismisses it. Inactive Todo appends `create todos from open work and unfinished tasks, ` plus the cleanup suffix (AC6), focusing the draft without opening the popup, submitting or changing tasks. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
4. Tasks & Graphs, Validator, Loop, Goal and the upper-right Events toggle show aligned hover and touch-hold help. Reflect Show/Hide events. A preview never activates the button. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::bindWorkflowTooltip --> <!-- @test: host/__tests__/vibe-workflow-tooltip.test.js (REQ-AGENT-320 AC4: ${help} hover and touch preview do not activate) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-workflow-labels -->
5. A narrow composer keeps the provider/model label on one line and clips the beginning when needed, preserving the model suffix and workflow controls. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.model-provider --> Only the next-turn submit button may hide on small screens; Send, Stop and keyboard submission stay usable. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
6. Todo cleanup drafts end in `delete completed tasks that passed Validator or never required validation` when Validator is enabled and `delete completed tasks` otherwise. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::todoCleanupDraft --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
7. **Update Tasks** appears only with open tasks. It appends `review open tasks, ` when Validator is active or `update and consolidate tasks if necessary, ` otherwise, plus the AC6 cleanup suffix, closes the popup and focuses the draft without submitting. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::todoCleanupDraft -->

**Constraints:** Embedded Vibe only.

**Priority:** P2

**Dependencies:** [REQ-AGENT-316](#req-agent-316-vibe-loop-and-goal-composer-controls), [REQ-AGENT-317](#req-agent-317-native-workflow-state-for-vibe-chat)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Workflow button titles](../../documentation/lanes/terminal-and-ide.md#vibe-workflow-labels)

**Status:** Implemented

---

### REQ-AGENT-346: Vibe workflow labels

**Intent:** Help users identify the four workflow buttons without having to hover over them.

**Applies To:** User

**Acceptance Criteria:**

1. **Show button labels** controls both Vibe workflow captions and Terminal’s floating button labels. <!-- @impl: web-ui/src/components/settings/AppearanceSection.tsx::AppearanceSection --> <!-- @impl: web-ui/src/components/VibeButtonLabels.tsx::VibeButtonLabels --> <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (REQ-AGENT-346: desktop users can turn off Vibe labels with the shared button switch) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-workflow-labels -->
2. With labels enabled, Vibe shows Tasks & Graphs, Validator, Loop and Goal when the selected Chat and its controls become visible on open, load or return, including tab and session returns. Vibe requires neither focus nor a keyboard on phone or desktop. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @impl: web-ui/src/components/VibeButtonLabels.tsx::VibeButtonLabels --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-346: Vibe workflow labels) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-workflow-labels -->
3. With labels enabled, returning from another app or reopening the on-screen keyboard shows the captions again. Focusing the composer within the same page does not. <!-- @impl: web-ui/src/components/VibeButtonLabels.tsx::VibeButtonLabels --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (keeps expired labels hidden across repeated desktop prompt focus and frame switches) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (replays the four labels after returning from another desktop app without hiding the tab) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (honors Show button labels on every keyboard opening and clears labels on typing, Files, and frame disposal) -->
4. Staggered captions point to their icons without overlap or blocking taps. Break **Tasks & Graphs** after the ampersand. <!-- @test: host/__tests__/vibe-button-labels.test.js (REQ-AGENT-346: two-line Tasks & Graphs fits above or below single-line neighbours) --> <!-- @impl: web-ui/src/lib/vibe-label-layout.ts::placeVibeLabels --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::.vibe-button-labels --> <!-- @test: host/__tests__/vibe-button-labels.test.js (REQ-AGENT-346: stagger workflow captions above Chat without crossing labels or leaders) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-346: Vibe workflow labels) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-workflow-labels -->
5. Vibe captions share Terminal’s three-second display duration. <!-- @impl: web-ui/src/components/VibeButtonLabels.tsx::Captions --> <!-- @impl: web-ui/src/lib/constants.ts::BUTTON_LABEL_VISIBLE_DURATION_MS --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-346: Vibe workflow labels) -->
6. Vibe captions match Terminal’s uppercase white text on translucent black, using the [configured interface font](setup.md#req-setup-034-workspace-branding-presentation) at the workspace body size (14 CSS px at 100% with browser defaults), normal weight and 1.5 line height. Both follow the Administration UI scale. <!-- @impl: web-ui/src/styles/floating-terminal-buttons.css::.floating-btn-label --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyButtonLabelTypography) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-workflow-labels -->
7. The first button’s accessible name and tooltip read “Tasks & Graphs”. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (waitForWorkflowButtons) -->

**Constraints:** Embedded Vibe only.

**Priority:** P2

**Dependencies:** [REQ-AGENT-320](#req-agent-320-vibe-todo-access-and-composer-fit), [REQ-SETUP-034](setup.md#req-setup-034-workspace-branding-presentation)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Label visibility](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Shared preference](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [Label geometry](../../host/__tests__/vibe-button-labels.test.js); Manual: [Workflow labels](../../documentation/lanes/terminal-and-ide.md#vibe-workflow-labels)

**Status:** Implemented

---

### REQ-AGENT-332: Vibe Todo popup

**Intent:** Read and act on the current conversation's tasks without interrupting the draft.

**Applies To:** User

**Acceptance Criteria:**

1. Opening shows current-branch tasks, statuses, open blockers and any validation state or safe correction reason, distinguishable from loading, empty and unavailable states. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> It leaves the draft unchanged and does not send or focus the editor. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
2. **+ New Task** appears only with open tasks, beside [**Update Tasks**](#req-agent-320-vibe-todo-access-and-composer-fit) (AC7). It appends `create a new todo task: `, closes the popup and focuses the draft without submitting. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
3. At Chat widths up to 640px, Tasks spans the visible frame’s bottom with space above for dismissal; otherwise it anchors above Todo, leaving the draft reachable. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
4. Compact Chat stays in place (centered or docked above the keyboard) if the popup fits and restores its size after any temporary expansion. Escape dismisses the popup and returns focus to Todo. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#vibe-todo-popup-acceptance -->
5. Vertically align title, count and labeled composer-style `update`/`plus` buttons without a close button, retaining full composer hit areas and complete rectangular outlines with a shared divider clear of the panel edge. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-todo-actions --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
6. On short screens only the list shrinks and scrolls, keeping the header actions visible. On tablets and phones it may reach the repository-restore anchor but cannot cover the workspace header or an active restore notice. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::.repository-restore-anchor--chat --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (delivers Todo replies only to the current document and open request) -->
7. Confirmed same-branch refreshes, edits, additions and deletions keep the popup open without a loading flash, preserving unaffected rows, focus on available actions and the first visible task’s offset within list bounds. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: host/__tests__/vibe-todo-popup.test.js (REQ-AGENT-332 AC7: live edits preserve the reading position, controls and unrelated content) --> <!-- @test: host/__tests__/vibe-todo-popup.test.js (REQ-AGENT-332 AC7: deletion follows a surviving neighbour and clamps at either end) --> <!-- @test: host/__tests__/vibe-todo-popup.test.js (REQ-AGENT-332 AC1/7: update derived blockers, validation, order and counts without losing unchanged tasks) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-todo-list --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->

**Constraints:**

- Embedded Vibe only.
- Match the [workspace overlays](terminal.md#req-term-052-floating-panel-presentation) with opaque controls. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-todo-heading -->
- Align row icons and statuses to the first title line, using one text size and muted details. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-todo-row --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-todo-detail --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
- Mark active tasks `play`, pending or blocked tasks `pause` and completed tasks `check-bold`; blocked overrides in-progress. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
- When space permits, fit the list to its content through six rows and show half of the rendered seventh. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
- If the first visible task disappears, its next surviving neighbor takes its place within list bounds, falling back to the previous neighbor if none follows.
- Clicking outside or clicking Todo again dismisses the popup without drafting. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateWorkflowButtons --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
- Unconfirmed or unavailable lists offer no actions. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: host/__tests__/vibe-todo-popup.test.js (REQ-AGENT-332 AC7: retire old rows, actions and position on branch loss or failed confirmation) -->

**Priority:** P2

**Dependencies:** [REQ-AGENT-320](#req-agent-320-vibe-todo-access-and-composer-fit), [REQ-AGENT-317](#req-agent-317-native-workflow-state-for-vibe-chat), [REQ-AGENT-310](#req-agent-310-empty-vibe-picker-sizing)

**Verification:** Automated: [Live Todo edits](../../host/__tests__/vibe-todo-popup.test.js), [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Chat frame open/close and document cleanup](../../web-ui/src/__tests__/components/PiWebChat.test.tsx); Manual: [Vibe Todo phone keyboard and compact layout](../../documentation/lanes/terminal-and-ide.md#vibe-todo-popup-acceptance)

**Status:** Implemented

---

### REQ-AGENT-317: Native workflow state for Vibe Chat

**Intent:** Expose only the native workflow state of the attached Chat.

**Applies To:** User

**Acceptance Criteria:**

1. Loop and Validator independently report paused, enabled (including while waiting), or unavailable for the current Pi session without requiring a command. An older writer without Validator leaves the other controls usable. <!-- @impl: scripts/patch-pi-todo-loop-default-pause.mjs::patchTodoLoopDefaultPause --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-111: Pi registers Todo Loop paused for startup, new and resumed sessions) --> <!-- @impl: preseed/agents/pi/extensions/todo-validator/index.ts::publish --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-317: Validator follows only its native manager and never toggles Loop or Goal) -->
2. Goal reports the canonical current-branch state on startup, reload, branch changes, and committed transitions, using the native resumability rule. A saved legacy queue alone does not start a Goal. <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-317 AC2: saved queues stay inactive until a new explicit Goal objective) --> <!-- @impl: scripts/patch-pi-goal-review-control.mjs::preparePiGoalSources --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-293/294: reports only canonical Goal workflow state) -->
3. The existing Chat connection supplies initial and changed states only for the confirmed current attachment. Loss or invalidation of the writer receipt revokes the snapshot. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @impl: image/pi-web/handoff-extension.ts::publishWorkflow --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (REQ-AGENT-317: confines the attention upgrade to the current owner and generation) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyWorkflowState) -->
4. Broadcast Todo state reports open or provisionally completed tasks on this branch. It reflects restored Todo snapshots, committed mutations and conditional reopens without publishing task data. A task awaiting validation keeps Todo accessible. An invalid newest native snapshot makes Todo unavailable. <!-- @test: host/__tests__/pi-web-native-stop.test.js (Vibe Todo is unavailable when the newest native snapshot is invalid) --> <!-- @impl: image/pi-web/handoff-extension.ts::readTodoState --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-317: publishes committed Todo state on tool results and resumes from the same branch) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyWorkflowState) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-272: scopes workflow snapshots to the current Chat document and connection) --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-317: a last completed task stays accessible while checking and settles without a Todo tool call) -->
5. Only the authorized requester receives a bounded current-branch Todo view: IDs, titles, statuses, dependencies and optional validation state with bounded safe reasons. Confirmed changes reach the same attachment’s open request on that branch without invalidation or another read. <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-AGENT-317/334: only the requesting v2 socket sees live corrections and replacement revokes) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (negotiates private validation only on the advertising attachment (%s)) --> <!-- @impl: image/pi-web/handoff-extension.ts::readTodoState --> <!-- @impl: host/src/pi-web-runtime.ts::workflowState --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (Vibe Todo private receipt projects only committed current-branch task fields) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyWorkflowState) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (delivers Todo replies only to the current document and open request) --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-317/332: a conditional reopen rereads the same task beside live work and scopes the correction to this branch) -->
6. The first unanswered Todo read retires its ID, clears old flags, and triggers one reconnect per opening. The popup shows unavailable until fresh confirmation permits a new current-branch read. <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-317: a retained Todo view only restarts after fresh workflow confirmation (%s)) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
7. After an unanswered replacement read, the popup stays unavailable until dismissed. The same still-authorized socket waits if no snapshot is immediately available. Later valid flags restore controls without restarting Todo or reconnecting for it. Ordinary revocation still applies. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyWorkflowState) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-AGENT-317 AC7: an exhausted Todo refresh waits on the same socket for confirmed flags) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-AGENT-317 AC7: ordinary writer evidence loss revokes a pending Todo refresh) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-317: a retained Todo view only restarts after fresh workflow confirmation (%s)) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->

**Constraints:**

- Observation never opens or selects a writer or alters continuation policy.
- Broadcasts exclude task content; private views exclude deleted tasks and private details.
- Identical confirmed views need no update.
- Clear all prior rows and actions when the branch, writer or iframe document changes or the view becomes unavailable or unconfirmed. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::mountTodoPopup --> <!-- @test: host/__tests__/vibe-todo-popup.test.js (REQ-AGENT-332 AC7: retire old rows, actions and position on branch loss or failed confirmation) --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (delivers Todo replies only to the current document and open request) --> <!-- @test: host/__tests__/session-wire-protocol.test.js (REQ-AGENT-317/334: only the requesting v2 socket sees live corrections and replacement revokes) -->

**Priority:** P2

**Dependencies:** [REQ-AGENT-111](#req-agent-111-native-todo-loop-workflow-in-pi-sessions), [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff), [REQ-AGENT-293](#req-agent-293-managed-goal-alongside-todo-loop)

**Verification:** Automated: [Loop](../../host/__tests__/pi-todo-loop-default-pause.test.js), [Goal](../../host/__tests__/pi-goal-review-control-patch.test.js), [Chat handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs), [Chat wrapper](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Packaged popup](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Host attention wire](../../host/__tests__/session-wire-protocol.test.js)

**Status:** Implemented

---

### REQ-AGENT-334: Vibe background agent activity

**Intent:** Keep background progress visible as the parent starts and finishes turns.

**Applies To:** User

**Acceptance Criteria:**

1. Report running and queued background agent counts for the current Chat, including resumed work and each native Validator exactly once, until the agents settle. <!-- @impl: image/pi-web/handoff-extension.ts::observeAgents --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-334: Vibe counts only live background work through resume and settlement) --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-334: native Validator is counted once through resume and settlement) -->
2. The confirmed attachment carries only counts for this activity and clears them on disconnect or replacement. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyWorkflowState) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (REQ-AGENT-272: scopes workflow snapshots to the current Chat document and connection) -->
3. Show running and queued counts above the composer until settlement. When the foreground is active, show both in one badge. <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::activateStatusBars --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
4. Keep the foreground label visible alongside background counts during silent streaming, even with Events hidden. <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::activateStatusBars --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLoopWait) -->

**Constraints:** Presentation only. Preserve prompt availability, native idle and handoff decisions, and standalone Pi Web.

**Priority:** P2

**Dependencies:** [REQ-AGENT-317](#req-agent-317-native-workflow-state-for-vibe-chat)

**Verification:** Automated: [Native activity](../../host/__tests__/pi-web-native-stop.test.js), [Host transport](../../scripts/ci/smoke-pi-web-host-handoff.mjs), [Chat wrapper](../../web-ui/src/__tests__/components/PiWebChat.test.tsx), [Packaged browser](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-AGENT-290: Embedded mobile workspace context

**Intent:** Remove redundant workspace context from the narrow Chat header.

**Applies To:** User

**Acceptance Criteria:**

1. On narrow screens, the stock context header hides the project and workspace selectors while leaving Sessions reachable. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:** None.

**Priority:** P2

**Dependencies:** [REQ-AGENT-289](#req-agent-289-embedded-chat-chrome)

**Verification:** Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Planned

---

### REQ-AGENT-291: Mobile focus on new Chat Open

**Intent:** Let phone users type immediately after opening a new empty Vibe Chat.

**Applies To:** User

**Acceptance Criteria:**

1. A phone touch tap on startup **Open** for a newly created, confirmed-empty Chat focuses the stock prompt in the revealed frame during that tap. <!-- @impl: web-ui/src/components/Layout.tsx::handleChatStartupOpen --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::focusStockStartupPrompt --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens the retained Chat in place: %s) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
2. Resume, surface switching, desktop activation, and blocking stock UI do not trigger this focus behavior. <!-- @impl: web-ui/src/components/Layout.tsx::handleChatStartupOpen --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens the retained Chat in place: %s) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-AGENT-275: only the original successful clone launch can authorize focus (%s)) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#choose-the-starting-writer -->
3. Keyboard activation of startup **Open**, or startup **Open** with unknown or populated history, does not focus the composer. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::focusStockStartupPrompt --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (opens the retained Chat in place: %s) -->

**Constraints:** Preserve the retained frame and native dialogs. No delayed focus attempt.

**Priority:** P2

**Dependencies:** [REQ-AGENT-275](#req-agent-275-classic-pi-chat-startup)

**Verification:** Automated: [Startup focus guards](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Choose the starting writer](../../documentation/lanes/terminal-and-ide.md#choose-the-starting-writer)

**Status:** Planned

---

### REQ-AGENT-285: Scoped slash commands in Pi Chat

**Intent:** Run installed Pi slash commands in the active Chat conversation.

**Applies To:** User

**Acceptance Criteria:**

1. Chat runs a registered slash command with its arguments in the bound conversation and workspace. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->
2. A different conversation or workspace, a releasing Chat writer, and the stock Clone and Fork commands cannot start command work through the bound Chat. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->

3. A successful command updates idle activity. Rejected or unsupported commands and read-only `/tree` do not. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->


**Constraints:** Stock Pi retains command dispatch; no alternate writer or session creation route.

**Priority:** P0

**Dependencies:** [REQ-AGENT-274](#req-agent-274-stock-pi-chat-controls), [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Packaged Host handoff smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs)

**Status:** Implemented

---

### REQ-AGENT-306: Advisor configuration in Vibe

**Intent:** Configure the Advisor from Vibe without changing the conversation or losing the saved selection.

**Applies To:** User

**Acceptance Criteria:**

1. Vibe `/advisor` uses stock dialogs for authenticated models and supported reasoning effort, including multi-page model lists. <!-- @impl: scripts/patch-rpiv-advisor-picker.mjs::patchRpivAdvisorPicker --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->
2. Dismissal in the model or effort dialog preserves the previous selection. <!-- @impl: scripts/patch-rpiv-advisor-picker.mjs::patchRpivAdvisorPicker --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->
3. Code retains its terminal Advisor picker. <!-- @impl: scripts/patch-rpiv-advisor-picker.mjs::patchRpivAdvisorPicker --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-the-vibe-advisor-picker -->
4. Vibe Advisor configuration adds no transcript messages. <!-- @impl: scripts/patch-rpiv-advisor-picker.mjs::patchRpivAdvisorPicker --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->
5. Vibe shows one confirmation for an explicit save and none for cancellation. <!-- @impl: scripts/patch-rpiv-advisor-picker.mjs::patchRpivAdvisorPicker --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->
6. Routine restore and availability changes stay quiet in Vibe; warnings and errors remain visible. <!-- @impl: scripts/patch-rpiv-advisor-picker.mjs::patchRpivAdvisorPicker --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-the-vibe-advisor-picker -->

**Constraints:** The picker uses the bound Pi conversation and stock UI.

**Priority:** P1

**Dependencies:** [REQ-AGENT-285](#req-agent-285-scoped-slash-commands-in-pi-chat), [REQ-AGENT-210](#req-agent-210-managed-extension-startup-preparation)

**Verification:** Automated: [Packaged Host smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs); Manual: [Check the Vibe Advisor picker](../../documentation/lanes/terminal-and-ide.md#check-the-vibe-advisor-picker)

**Status:** Implemented

---

### REQ-AGENT-274: Stock Pi Chat controls

**Intent:** Retain native Pi interactions in the stock browser app.

**Applies To:** User

**Acceptance Criteria:**

1. Chat retains Files and `@` references for workspace files. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->
2. Chat starts in Quiet mode and allows the user to change it. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->
3. Native questions are answerable in the live Chat frame. During startup, the original frame shows the question before Open appears. <!-- @test: web-ui/src/__tests__/components/TerminalArea.test.tsx (keeps the standard startup screen until Open reveals Chat, without mounting a native terminal) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->
4. The Chat composer saves attachments to the active conversation’s workspace, up to 16 attachments and 50,000,000 decoded bytes total. An over-limit batch writes no files. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->
5. The machine name defaults to Codeflare. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
6. Managed Chat does not expose optional Info, Updates, MCP Manager, Tasks, or Relays panels, including a restored Relays beta registration. <!-- @test: scripts/ci/smoke-pi-web-services.mjs (checkReady) --> <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->
7. Save-to-workspace and inline-image requests share the 16-attachment, 50 MB decoded and 65 MiB JSON limits; invalid or oversized input is rejected before any file write or model turn. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->

**Constraints:**

- The proxy preserves the stock status and body of `dialogs/answer` and `dialogs/cancel` even when the response exceeds the 1 MiB settlement inspection limit. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyDialogSettlementTransport) -->

- Non-attachment prompt metadata remains bounded at 1 MiB; stock Pi still processes inline images under its model limits.
- [REQ-AGENT-304](#req-agent-304-vibe-provider-sign-in) owns provider sign-in.

- [REQ-AGENT-288](#req-agent-288-codeflare-chat-theme) owns the Chat theme.

- [REQ-AGENT-286](#req-agent-286-classic-chat-conversation-selection) owns creating and selecting Chat conversations.
- Chat does not expose Git or worktree controls at any point in the session. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (verifyRestoredBundledWorkflows) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->
- Only Vibe may run Pi Web’s bundled first-prompt naming extension, even with a restored shared profile. <!-- @impl: image/pi-web/prepare-client.mjs::namingPatched --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (verifyNamingIsolation) -->
- Before Chat attaches, the supervisor dismisses newly provisioned MCP Manager only when the managed adapter selection is unambiguous and preexisting entries and filters are unchanged, except for the exact bundled Workflows registration successfully dismissed under [REQ-AGENT-272 AC7](#req-agent-272-pi-chat-and-terminal-transcript-handoff). <!-- @impl: host/src/pi-web-services.ts::createPiWebServices -->
- [REQ-AGENT-281](mcp.md#req-agent-281-bundled-mcp-manager-registration-retirement) owns reconciliation of existing local MCP registrations.

**Priority:** P1

**Dependencies:** [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Packaged Host handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs); Manual: [Stock controls, composer attachments, and native questions](../../documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions), [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Planned

---

### REQ-AGENT-323: Vibe Private input and bounded history

**Intent:** Enable stock Pi Web Private input and bounded transcript pages in embedded Vibe.

**Applies To:** User

**Acceptance Criteria:**

1. Private input saves only to the confirmed new file, without overwriting an existing file or including the value in chat, model input, responses, or logs. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyPrivateInputAndPaging) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputSaveAndHistoryReload) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history -->
2. Both Secret fields have 10%-transparent backgrounds and opaque text and controls. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.secret --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputField) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history -->
3. Both Secret fields start masked. Show, Hide, and switching formats preserve the entered value; switching formats also remasks it. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputField) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history -->
4. History pages obey the requested limit and meet without gaps or duplicates even within one turn. A late earlier page preserves live prompts and streaming replies in order, without waiting for a refresh. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebLiveHistory --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputSaveAndHistoryReload) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyPrivateInputAndPaging) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history -->
5. On open, reload, foreground return or content shrink, Vibe fills the native bounded tail automatically with Events hidden, crossing hidden pages until scrollable or exhausted. Interrupted, pre-ready, batched and progress-before-settlement reads must not strand pagination. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeReadingRange --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: a suspended read cannot strand a sparse foreground tail at the same cursor) --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: a refreshed bounded tail can reuse a previously successful cursor) --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: pre-ready or hidden native paging cannot consume the visible cursor) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyForegroundHistory) --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: a scrollable opening needs no automatic request until resized) --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: a coalesced load releases the pager even without a loading render) --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: progress while still loading does not mark the next cursor stalled) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::historyBackfill --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: sparse history fills without scrolling) --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: a settled sparse page starts the next read on its first fill frame) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifySparseHistoryPaging) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputSaveAndHistoryReload) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history -->
6. Reject empty values or values larger than 64 KiB in UTF-8 before forwarding. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyPrivateInputAndPaging) -->
7. Refresh idle activity only for a newly confirmed file write, even if agent notification fails. Historical, active, and unavailable results do not count. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyPrivateInputAndPaging) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyPrivateInputReceipts) -->

**Constraints:**

- Keep manual paging available without overlapping requests; a cursor stalled while ready and visible requires manual retry even after backgrounding. <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: visibility and page restoration remeasure the settled scrollport without retrying a real stall) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::historyBackfill --> <!-- @test: host/__tests__/vibe-chat-history.test.js (REQ-AGENT-323 AC5: an in-flight native request that stalls needs manual retry even if its click was missed) -->
- Admit only Private input operations from the same origin for the ready attachment and its exact project, workspace and transcript. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->
- An unusable acknowledgement after dispatch preserves handoff uncertainty. Check status after an uncertain Save; never retry the submission. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyPrivateInputReceipts) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputSaveAndHistoryReload) -->
- The Host owns admission; pinned Pi Web owns the [exclusive file write](https://github.com/jmfederico/pi-web/blob/v1.202612.6/pi-packages/private-input/destination.ts), [field visibility](https://github.com/jmfederico/pi-web/blob/v1.202612.6/pi-packages/private-input/browser/form.ts), [history restoration](https://github.com/jmfederico/pi-web/blob/v1.202612.6/src/client/src/controllers/sessionController.ts), and [page slicing](https://github.com/jmfederico/pi-web/blob/v1.202612.6/src/server/sessions/messagePaging.ts).

**Priority:** P1

**Dependencies:** [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [History paging](../../host/__tests__/vibe-chat-history.test.js), [Packaged Host handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs), [Chromium fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Check Private input and bounded history](../../documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history)

**Status:** Planned

---

### REQ-AGENT-333: Vibe Private Input presentation and lifetime

**Intent:** Keep the embedded Private Input form stable and remove it when no further input is needed.

**Applies To:** User

**Acceptance Criteria:**

1. The form shares the questionnaire tint and selected accent edge. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::pi-web-private-input --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputSaveAndHistoryReload) -->
2. An equivalent transcript refresh preserves the same authorized form and its unsent masked draft. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebPrivateInputRenderer --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebPrivateInputForm --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputSaveAndHistoryReload) -->
3. An unavailable or unconfirmed Save offers only status recovery. A waiting request accepts fresh entry only after a status response confirms that it is no longer active. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebPrivateInputForm --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputSaveAndHistoryReload) -->
4. Keep replayed requests hidden during initial status lookup. Acknowledged outcomes stay hidden across refresh and reload without deleting history. Preserve unconfirmed recovery actions. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputField) --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebPrivateInputForm --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebPrivateInputRenderer --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPrivateInputSaveAndHistoryReload) -->

**Constraints:** Preserve the existing Private Input admission boundary and invalidate the form on genuine renderer, scope, request, or lifetime changes.

**Priority:** P1

**Dependencies:** [REQ-AGENT-323](#req-agent-323-vibe-private-input-and-bounded-history)

**Verification:** Automated: [Chromium fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-AGENT-304: Vibe provider sign-in

**Intent:** Sign in to an inference provider without leaving Vibe Chat.

**Applies To:** User

**Acceptance Criteria:**

1. Selecting a listed provider from `/login` displays its sign-in instructions or prompt. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyProviderLogin) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->
2. A response to the current prompt reaches the stock provider flow and advances past that prompt. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyProviderLogin) -->
3. Cancelling ends the pending sign-in flow. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (verifyProviderLogin) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions -->
4. A provider-login transport failure does not prevent switching to Terminal. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) -->

**Constraints:**

- Login writes require the owner's active Chat attachment and same origin. <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->
- Login requests do not start a transcript writer. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Packaged provider-login smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs); Manual: [Start and cancel provider login](../../documentation/lanes/terminal-and-ide.md#check-stale-frames-and-native-questions)

**Status:** Planned

---

### REQ-AGENT-292: Tablet Chat keyboard fit

**Intent:** Keep more conversation history visible while typing on a tablet.

**Applies To:** User

**Acceptance Criteria:**

1. With the tablet keyboard open, populated Chat uses the available height above the keyboard within its normal cap. <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--framed[data-workspace-keyboard='open'] --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-tablet-chat-keyboard-fit --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (fits a touch tablet with a fine primary pointer to the actual workspace edge) -->
2. Chat follows the keyboard without jitter or snapping, including when the browser shrinks its visual viewport before its layout viewport. On close, Chat returns to its prior sizing, preserving the frame, focus and transcript. <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (uses the layout viewport for keyboard clearance when innerHeight shrinks (tablet: %s)) --> <!-- @impl: web-ui/src/components/Layout.tsx::workspaceKeyboardInset --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (fits tablet Chat outside the frame through keyboard open, close and reopen) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-tablet-chat-keyboard-fit -->
3. With reduced motion enabled, tablet keyboard fit applies without added animation. <!-- @manual: documentation/lanes/terminal-and-ide.md#check-tablet-chat-keyboard-fit -->
4. With the tablet keyboard open, framed empty Chat and its attached header sit just above it when composer and status controls fit and no [touch notice is active](github.md#req-github-320-nonblocking-terminal-repository-restore-notice). If controls do not fit, use normal keyboard-fit sizing per [REQ-AGENT-287 AC7](#req-agent-287-empty-and-restored-vibe-layout). <!-- @impl: web-ui/src/components/PiWebChat.tsx::innerKeyboardInset --> <!-- @impl: web-ui/src/styles/pi-web-chat.css::[data-chat-compact]::after --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyTabletChatDock) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (keeps an empty Chat usable when the visual viewport shrinks (tablet: %s)) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-tablet-chat-keyboard-fit -->
5. With the tablet keyboard open and framed Chat at normal size, the workspace halves its top gutter without cutting into the safe area. <!-- @impl: web-ui/src/styles/pi-web-chat.css::.layout-workspace--framed[data-workspace-keyboard='open'] --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-tablet-chat-keyboard-fit -->

6. On phones and tablets, keep typing visible above the keyboard on focus, retap and input without manual scrolling. When reopening the keyboard lifts a temporary scroll limit, restore the reader’s place unless they scrolled or chose live follow. <!-- @impl: web-ui/src/components/PiWebChat.tsx::PiWebChat --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeHistoryPosition --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-292 AC6) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (refits on prompt focus and typing without a resize event (tablet: %s)) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyReadingPosition) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-tablet-chat-keyboard-fit -->

**Constraints:** Preserve phone and desktop layout. Do not reserve permanent history space in an empty Chat.

**Priority:** P1

**Dependencies:** [REQ-AGENT-287](#req-agent-287-empty-and-restored-vibe-layout)

**Verification:** Manual: [Tablet keyboard fit](../../documentation/lanes/terminal-and-ide.md#check-tablet-chat-keyboard-fit)

**Status:** Planned

---

### REQ-AGENT-288: Codeflare Chat theme

**Intent:** Present Codeflare’s default Chat appearance while preserving later stored browser preferences.

**Applies To:** User

**Acceptance Criteria:**

1. In a fresh browser, embedded Vibe shows the default Codeflare palette, dark loading screen and initial Chat typography before the browser plugin activates. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyInitialChatFont) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyInitialComposerSizing) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/graphite.css::--pi-font --> <!-- @test: scripts/ci/smoke-pi-web-services.mjs (checkReady) --> <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
2. On first open after the change, the Chat wrapper clears any earlier stored theme override so the configured default can apply. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (returns a previously saved alternate theme to the gateway default on first open) -->
3. A browser theme preference stored after that first open remains unchanged when Chat reopens. <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (keeps a later browser theme choice on reopening Chat (%s)) -->
4. The active Codeflare theme has a dark, 80%-transparent base. <!-- @impl: image/pi-web/codeflare-chrome/browser/graphite.css::--pi-bg = #18181833 --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
5. The active Codeflare theme visually distinguishes user messages from agent replies. <!-- @impl: image/pi-web/codeflare-chrome/browser/graphite.css::--pi-chat-user-bg = #00baff30 --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

6. The 2 CSS px prompt outline follows live accent changes in every focus state and paints above the attachment border without moving or disabling the button. Chat and shell indicate focus through the surface without changing the border or losing shell tint. <!-- @impl: web-ui/src/components/PiWebChat.tsx::updateChatBranding --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.editor-input::after --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeComposerFocus) --> <!-- @test: web-ui/src/__tests__/components/PiWebChat.test.tsx (updates the retained Stock Chat document when the shell accent changes) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-accent-preferences --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkAttachmentAccent) -->

7. With the Codeflare theme active, Files’ Highlighted preview uses distinct colors for TOML sections, strings, numbers, and plain text. <!-- @impl: image/pi-web/codeflare-chrome/browser/graphite.css::--pi-syntax-keyword = #58a6ff --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->

**Constraints:** Use stock Pi Web theme support without overriding later stored browser preferences.

**Priority:** P1

**Dependencies:** [REQ-AGENT-274](#req-agent-274-stock-pi-chat-controls)

**Verification:** Automated: [Startup theme](../../scripts/ci/smoke-pi-web-services.mjs), [Stock preview rendering](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Chat wrapper preference tests](../../web-ui/src/__tests__/components/PiWebChat.test.tsx); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout), [Prompt outline accent](../../documentation/lanes/terminal-and-ide.md#check-accent-preferences)

**Status:** Planned

---

### REQ-AGENT-321: Vibe transcript speaker presentation

**Intent:** Make it easy to scan who said what in embedded Vibe.

**Applies To:** User

**Acceptance Criteria:**

1. User prompts stay full-width with the Codeflare tint and right-aligned text. Ordinary agent replies stay full-width with left-aligned text and no added tint. Alignment applies to rendered prose and to pending source when visible. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::--codeflare-speaker-alignment --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) -->
2. User messages have a right edge and ordinary agent replies a left edge, both full-height with square ends and the same 2 CSS px width as the [prompt outline](#req-agent-288-codeflare-chat-theme). <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::--codeflare-speaker-edge = 2px --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::article[data-speaker="user"] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeComposerFocus) -->
3. Changing the selected accent updates the prompt edge without reopening Vibe. Ordinary agent reply edges remain neutral gray. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::article[data-speaker="assistant"] --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::updateChatBranding --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-accent-preferences -->
4. With Events hidden, visible user-side rows and ordinary agent replies have an 8 px gap at each transition, even across hidden system and Events rows. [REQ-AGENT-326](#req-agent-326-vibe-history-and-events-spacing) covers Events and user-side spacing. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::[data-codeflare-speaker-transition] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) -->
5. History triggers overlay full-width text and scrollable tables at the existing speaker corners. Their background is 10% transparent and half as tall as it is wide; the glyph, focus indicator, and hit target are unchanged. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.message-frame--corner --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeHistoryMenus) -->
6. The transcript scrolls without displaying a scrollbar. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::scrollbar-width --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) -->
7. Expanded Events and Live events show tool and Thinking rows on the conversation background with subtle separators and no left accent. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::details.event-group --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeEventBars) -->

**Constraints:** Embedded Vibe only; preserve standalone Pi Web. [Saved questionnaire summaries](#req-agent-324-vibe-saved-questionnaire-presentation) use the user theme rather than the ordinary agent reply theme.

**Priority:** P2

**Dependencies:** [REQ-AGENT-288](#req-agent-288-codeflare-chat-theme)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout), [Accent preferences](../../documentation/lanes/terminal-and-ide.md#check-accent-preferences)

**Status:** Implemented

---

### REQ-AGENT-360: Vibe tool image presentation

**Intent:** Keep inspection results out of the conversation without losing access to them.

**Applies To:** User

**Acceptance Criteria:**

1. In embedded Vibe, intermediate tool images appear in order alongside their tools in Events or Live events, never as separate Chat replies. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebToolImages --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) -->
2. Hidden or collapsed activity does not mount tool previews or add hidden-row spacing, including during streaming and history restoration. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebToolImages --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLiveHistory) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) -->
3. Expanded activity retains thumbnail enlargement and grouped Sources. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
4. User attachments and images or file links shared in assistant replies remain accessible with Events hidden. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebToolImages --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLiveHistory) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
5. In phone and desktop layouts, tool output and grouped Source action buttons align with the ordinary reply menu at the trailing edge without reducing the hit target. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.image-output-source --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) -->

**Constraints:** Standalone Pi Web is unchanged.

**Priority:** P2

**Dependencies:** [REQ-AGENT-321](#req-agent-321-vibe-transcript-speaker-presentation)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-329: Vibe history menu usability

**Intent:** Keep history menu contents and actions usable at phone and desktop widths without covering the composer.

**Applies To:** User

**Acceptance Criteria:**

1. Opened prompt and saved questionnaire menus fit within the viewport and show readable Message Info. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebMessageActions --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeHistoryMenus) -->
2. Copy message copies the selected prompt or saved questionnaire text. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebMessageActions --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeHistoryMenus) -->
3. Opened prompt, saved questionnaire, and agent reply menus have opaque backgrounds that conceal the underlying transcript. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.msg-actions-panel --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeHistoryMenus) -->
4. Prompt, saved questionnaire, and agent reply menus open above their trigger, clear of the composer. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebMessageActions --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeHistoryMenus) -->
5. Embedded Vibe history menus omit **Clone session from this message**. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebMessageActions --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeHistoryMenus) -->
6. An open history menu stays usable above its partly visible trigger and clear of the composer. It closes when its trigger scrolls out of the transcript. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebMessageActions --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeHistoryMenus) -->

**Constraints:** Preserve triggers, side alignment, and other actions.

**Priority:** P2

**Dependencies:** [REQ-AGENT-321](#req-agent-321-vibe-transcript-speaker-presentation)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-AGENT-330: Git handover for Advanced Pi sessions

**Intent:** Publish one explicitly authorized Advanced Pi transcript alongside the code.

**Applies To:** User

**Acceptance Criteria:**

1. On the first managed push without a saved decision, including Ship to a new repository, offer handover with No first. Explain automatic inclusion of the eligible transcript on every authorized push. Commit and reuse the preference without asking again. One-time inclusion leaves it unchanged. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::managedPushHandoverBlock --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: a managed first push waits for a committed handover decision) --> <!-- @impl: preseed/agents/claude/skills/ship/references/publish.md::Phase 4: Push to private GitHub --> <!-- @impl: preseed/agents/pi/skills/pr-workflow/SKILL.md::Session handover before a push --> <!-- @manual: documentation/lanes/preseed.md#verify-git-session-handover-publication -->
2. Audit outgoing commits for unauthorized transcript blobs, including blobs deleted later. For branch rewrites, also audit transcripts restored or replaced at the new tip. A saved enabled decision authorizes eligible transcript inclusion without another prompt; with handover disabled, code-push approval alone does not authorize inclusion. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::managedPushHandoverBlock --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: a managed first push waits for a committed handover decision) --> <!-- @impl: preseed/agents/pi/skills/pr-workflow/SKILL.md::Session handover before a push --> <!-- @manual: documentation/lanes/preseed.md#verify-git-session-handover-publication -->
3. Only the owning session initiates stock trim. After verified stock trim or an already-compliant result, publish exact persisted eligible root Pi JSONL under its original filename. Stage at most 25,000,000 bytes; keep one tracked transcript, removing its predecessor in the same commit. Check for a transcript update even when the code is already current. <!-- @impl: preseed/agents/pi/extensions/active-session-transcript-trimming.ts::createSimpleTrimRequest --> <!-- @impl: preseed/agents/pi/skills/pr-workflow/SKILL.md::Session handover before a push --> <!-- @test: host/__tests__/pi-trim-request-budget.test.js (REQ-AGENT-330: stock manual trim request at or below 25 MB is already compliant and leaves the file unchanged) --> <!-- @test: host/__tests__/pi-trim-request-budget.test.js (REQ-MEM-030 / REQ-AGENT-330: stock manual trim at) --> <!-- @manual: documentation/lanes/preseed.md#verify-git-session-handover-publication --> <!-- @test: host/__tests__/pi-trim-request-budget.test.js (REQ-AGENT-330: automatic cadence does not supersede a pending manual trim) -->

4. At final admission and before isolated transfer, check pre-push hook applicability. If a hook applies or applicability is uncertain, refuse the push and leave the target ref unchanged. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::managedPushHandoverBlock --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: a managed first push waits for a committed handover decision) -->

5. Allow determinably non-pushing managed GitHub repository creation, including an explicitly empty literal description. Refuse enabled or ambiguous push requests. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::managedPushHandoverBlock --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: a managed first push waits for a committed handover decision) -->

6. Transfer only the audited commit to its verified endpoint and ref against the exact audited destination state, including absence. Require fast-forward for ordinary pushes. On explicit user instruction, accept a managed `--force` push without requiring a caller-supplied lease. If the caller supplies an exact lease, refuse it when stale or mismatched. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::managedPushHandoverBlock --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: a managed first push waits for a committed handover decision) --> <!-- @impl: preseed/agents/pi/skills/pr-workflow/SKILL.md::Session handover before a push --> <!-- @manual: documentation/lanes/preseed.md#verify-git-session-handover-publication -->
7. Advanced Pi blocks unresolved managed pushes and direct managed pushes lacking a committed decision on the outgoing revision, routing both back to the same preflight. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::managedPushHandoverBlock --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: a managed first push waits for a committed handover decision) -->

**Constraints:** Advanced Vibe and Pi Code, including Classic and Herdr. Managed pushes require a named remote resolving to `github.com` HTTPS; local destinations are refused without changing refs. Automatic trim admission and raw Git are unchanged. Preserve unrelated files and history.

**Priority:** P1

**Dependencies:** [REQ-MEM-028](memory.md#req-mem-028-pi-active-transcript-size-retention), [REQ-MEM-029](memory.md#req-mem-029-active-transcript-replacement-safety), [REQ-MEM-030](memory.md#req-mem-030-visible-agent-owned-transcript-maintenance)

**Verification:** Automated: [Offline managed push and handover](../../host/__tests__/pi-session-handover.test.js); Manual: [Live consent and published blob](../../documentation/lanes/preseed.md#verify-git-session-handover-publication)

**Status:** Implemented

---

### REQ-AGENT-331: Resume a shared Pi transcript after clone

**Intent:** Let the receiving developer resume the right conversation without replacing local history unexpectedly.

**Applies To:** User

**Acceptance Criteria:**

1. Offer handover only after a successful new clone with one valid tracked root Pi transcript. Failed clones, ordinary restores, and clones without eligible history produce no offer. Retained images require container framing, chunk order, and nonempty image or frame data; preserve bytes without decoding. <!-- @impl: preseed/agents/pi/extensions/graphify-helpers.ts::isNewCloneCheckout --> <!-- @impl: preseed/agents/pi/extensions/session-handover.ts::readCloneHandover --> <!-- @test: host/__tests__/git-clone.test.js (REQ-AGENT-330: only a successful new live clone emits its completed checkout for handover) --> <!-- @test: host/__tests__/git-clone.test.js (REQ-AGENT-330: only a successful first-generation clone publishes a startup handover notification) --> <!-- @test: src/__tests__/lib/graphify-native.test.ts (does not offer a parent checkout when a later successful shell step masks a nested clone failure) --> <!-- @test: src/__tests__/lib/graphify-native.test.ts (resolves forwarded gh clone options to the same checkout before and after the command) --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: offers only one committed native transcript and reads the saved leaf branch) -->
2. Without a matching native ID, offer import. Keep the local match if it contains the last shared user or assistant message or its oldest comparable message is strictly newer than the shared range. Otherwise offer replacement. <!-- @impl: preseed/agents/pi/extensions/session-handover.ts::decideTranscriptHandover --> <!-- @impl: image/pi-web/handoff-extension.ts::offerNextClone --> <!-- @impl: entrypoint.sh::report_startup_handover --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: Git handover chooses) --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: saved local comparison finds a matching message above the repository size cap) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#verify-git-session-handover-resume -->
3. If the local winner is already open, do nothing. Otherwise offer to resume it without replacing the file. <!-- @impl: host/src/pi-web-transcript-handover.ts::prepareNativeHandover --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-331: Classic resumes a newer local superset without importing the older clone) --> <!-- @impl: preseed/agents/pi/extensions/session-handover.ts::decideTranscriptHandover --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: Git handover chooses) -->
4. At each genuine native open, including a reopen, capture the oldest saved-message timestamp before prompts. Keep it across reload and surface reattachment. If the in-memory baseline is lost, the active copy wins only if it contains the last shared user or assistant message ID. <!-- @impl: preseed/agents/pi/extensions/session-handover.ts::createHandoverBaseline --> <!-- @impl: host/src/pi-web-transcript-handover.ts::createPiWebTranscriptHandover --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: only a native reopen establishes the saved comparison baseline) --> <!-- @test: host/__tests__/pi-session-handover.test.js (Herdr reload retains the newer opening range without a shared last message) --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualifySelectedChatHandover) --> <!-- @test: host/__tests__/pi-web-attention-ingress.test.js (a genuine reopen of A gets a new baseline even when B never reports) --> <!-- @test: host/__tests__/pi-web-attention-ingress.test.js (Git handover offers only to a current writer and consumes consent before the existing switch) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#verify-git-session-handover-resume -->
5. List No first and default to it after five minutes. No, timeout, or stale consent leaves history and binding untouched. <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: only explicit Yes authorizes transcript replacement) --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-330: uncertain Terminal retirement never installs or opens the imported transcript) --> <!-- @test: host/__tests__/pi-web-attention-ingress.test.js (Git handover offers only to a current writer and consumes consent before the existing switch) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#verify-git-session-handover-resume -->
6. Only manual Yes to the verified offer interrupts the active turn and switches through the existing writer lifecycle. Refuse replacement if new conversation was saved before release; verified Abort and release bookkeeping may be appended. <!-- @impl: host/src/pi-web-runtime.ts::rebindNativeTranscript --> <!-- @impl: preseed/agents/pi/extensions/session-handover.ts::resumeAfterNativeTeardown --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: installed Pi SDK reopens overwritten same-ID history without persisting an intermediate session) --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-330: same-ID Chat replacement stops the active turn before replacing and reopening) --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-330: Terminal rebind fences work, stops the old writer and opens the same ID) --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: replacement is deferred and refuses a different local file after consent) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#verify-git-session-handover-resume -->
7. Imported history grants no live authority and triggers no automatic execution. <!-- @impl: preseed/agents/pi/extensions/session-handover.ts::buildImportedTranscript --> <!-- @test: host/__tests__/pi-session-handover.test.js (REQ-AGENT-330: offers only one committed native transcript and reads the saved leaf branch) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#verify-git-session-handover-resume -->

**Constraints:**

- In Advanced Classic Code, defer clone offers until the primary terminal first gains focus after [OPEN](terminal.md#req-term-046-visible-terminal-startup-connection). <!-- @impl: host/src/pi-web-transcript-handover.ts::createPiWebTranscriptHandover --> <!-- @test: host/__tests__/pi-web-attention-ingress.test.js (Git handover offers only to a current writer and consumes consent before the existing switch) -->
- Keep managed offers pending during slow comparisons and warn if verification fails, without retrying consent or switching. <!-- @impl: host/src/pi-web-transcript-handover.ts::createPiWebTranscriptHandover --> <!-- @impl: image/pi-web/handoff-extension.ts::offerNextClone --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualifyHistory) -->
- Preserve owner scope, the writer fence and unrelated files and history in Advanced Vibe and Pi Code (Classic and Herdr).
- Validate dates in the header and retained saved-branch records.
- Invalid dates on discarded branches and missing parents from stock trim do not disqualify otherwise valid history.

**Priority:** P1

**Dependencies:** [REQ-AGENT-330](#req-agent-330-git-handover-for-advanced-pi-sessions), [REQ-GITHUB-004](github.md#req-github-004-clone-a-repository-into-a-session), [REQ-GITHUB-014](github.md#req-github-014-clone-created-session-resume), [REQ-AGENT-025](#req-agent-025-post-clone-graph-triage), [REQ-AGENT-211](#req-agent-211-classic-agent-transcript-resume), [REQ-AGENT-218](#req-agent-218-bounded-pi-questionnaire-wait), [REQ-AGENT-219](#req-agent-219-pi-questionnaire-cancellation-and-isolation), [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff), [REQ-AGENT-286](#req-agent-286-classic-chat-conversation-selection)

**Verification:** Automated: [Clone decision](../../host/__tests__/pi-session-handover.test.js), [Host protocol](../../host/__tests__/pi-web-attention-ingress.test.js); Manual: [Resume and managed dialog](../../documentation/lanes/terminal-and-ide.md#verify-git-session-handover-resume)

**Status:** Implemented

---

### REQ-AGENT-322: Vibe text size

**Intent:** Keep Vibe text at a consistent reading size without changing its controls.

**Applies To:** User

**Acceptance Criteria:**

1. Embedded Vibe uses the [deployment scale](setup.md#req-setup-037-workspace-ui-scale) on a 14 CSS px base across the transcript, events, Message Info, composer and its touch attachment labels, header, tabs, notices and footer, except the tool activity label. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.msg-meta-details --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.attach-source-label --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
2. Prompts, replies, and saved questionnaire questions and answers use regular soft-white text. Content headings, including saved questionnaire summary titles, use that color at semibold weight. Live question emphasis follows [REQ-AGENT-327](#req-agent-327-vibe-active-questionnaire-input). <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::article[data-speaker="assistant"] --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::h6, strong --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVisibleReviewTriage) -->
3. Notification labels are regular gray; informational counts and the composer hint are dimmer. Events header typography follows [REQ-AGENT-325](#req-agent-325-vibe-activity-visibility). <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.notification-heading --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeEventBars) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeComposerHint) -->
4. The tool activity label uses a scaled 12 CSS px base, preserving badge position and height at 100%. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.activity-dock = font-size: calc(12px * var(--codeflare-ui-scale, 1)) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeToolBadge) -->

**Constraints:**

- Embedded Vibe text and controls use the Dashboard font (default JetBrains Mono) across themes. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::--pi-font --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeComposerHint) -->
- Font changes preserve monospaced code, text weights and icon sizes. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::--pi-mono --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyFixedWidthCode) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Priority:** P2

**Dependencies:** [REQ-AGENT-288](#req-agent-288-codeflare-chat-theme)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-325: Vibe activity visibility

**Intent:** Keep embedded Chat focused on the conversation while making activity available on demand.

**Applies To:** User

**Acceptance Criteria:**

1. Embedded Vibe starts with Events hidden. The header button toggles them in place. Preserve the first surviving message’s position within the scroll range, or the live edge while following. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::changeEventsVisibility --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-325 AC1: Events keep a following reader at the end but never override upward intent) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyReadingPosition) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateEventsToggle --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeEventsToggle) -->
2. Events and Live Events headers retain borders, typography, centered labels, and visible chevrons. Collapsed headers retain their translucent tint and fit text with 12 px trailing padding. Expanded sticky headers fill the content width and hide scrolling details with opaque, theme-matched backgrounds. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::details.event-group = padding: 3px 12px 3px 8px --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::details.event-group[open] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeEventBars) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
3. Each Codeflare policy denial shows one warning with the reason, even with Events hidden. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::registerCodeflarePi --> <!-- @test: host/__tests__/pi-policy-warnings.test.js (REQ-AGENT-325 AC3: each shell refusal warns once in native Pi event order) --> <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::warnPolicy --> <!-- @impl: scripts/patch-pi-goal-review-control.mjs::patchProgressActivationTools --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeNotificationsDefault) --> <!-- @test: host/__tests__/pi-policy-warnings.test.js (REQ-AGENT-325: disabled tools warn on activation and direct denial, not lookup or ordinary errors) --> <!-- @test: host/__tests__/pi-todo-validator-policy.test.js (REQ-AGENT-325: Validator warns once per refusal without adding a chat turn) --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-294 AC7: rejects mid-turn progress reported by a different session) -->
4. The Events button uses MDI flip-vertical and matches Todo, Loop, and Goal in its inactive and accented active states, including the thin gray left separator at phone and desktop widths. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateEventsToggle --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-events-toggle::before --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyEventsSeparator) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
5. The button sits immediately left of the Files chevron, or at the right edge without it. It keeps keyboard focus if resizing removes the chevron. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::activateEventsToggle --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
6. With Events visible, Live events open automatically on fresh tool turns and allow collapse and reopening. Hidden SYSTEM notices and silent workflow results neither split nor count toward ordinary activity. Preserve tool order and disclosure choice; visible messages separate groups. <!-- @impl: image/pi-web/prepare-client.mjs::codeflareActivity --> <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::workflowResultRenderer --> <!-- @test: host/__tests__/vibe-event-groups.test.js (REQ-AGENT-325 AC6: hidden notices keep a single live tail and preserve saved tool order) --> <!-- @test: host/__tests__/vibe-event-groups.test.js (REQ-AGENT-325 AC6: visible messages, confirmed outcomes and history summaries remain boundaries) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLiveHistory) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeEventBars) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
7. Collapsed branch and compaction groups retain their stock summary labels. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebActivityPresentation --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeEventsToggle) -->

**Constraints:**

- Preserve the [expanded group](#req-agent-321-vibe-transcript-speaker-presentation) and [running-tool badge](#req-agent-322-vibe-text-size) presentation.
- Notifications start collapsed and open automatically on new errors. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebActivityPresentation --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.notification-disclosure-icon --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeNotificationsDefault) -->
- The Notifications chevron matches Files in both states, their left dividers align when both are shown, and Clear has no left divider.
- Use existing Notifications without changing standalone Pi Web, tool responses or stored transcripts, or adding a chat turn.

**Priority:** P2

**Dependencies:** [REQ-AGENT-288](#req-agent-288-codeflare-chat-theme)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-343: Confirmed workflow outcomes in Vibe Chat

**Intent:** Show why Loop or Goal stopped even when the turn has no assistant reply.

**Applies To:** User

**Acceptance Criteria:**

1. With Events hidden, confirmed [Loop waits](#req-agent-302-todo-loop-review-waits), Goal completion summaries and Goal blocker reasons remain visible in Chat without another reply, including after routine maintenance. <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::workflowResultRenderer --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLoopWait) -->
2. Outcomes match [agent replies](#req-agent-321-vibe-transcript-speaker-presentation) in gray left edge, insets, typography and speaker spacing, without a tool view switch. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeUserRowSpacing --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-workflow-result --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLoopWait) -->
3. Pending, rejected and failed calls never announce confirmed outcomes. <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::workflowResultRenderer --> <!-- @test: host/__tests__/pi-goal-review-control-patch.test.js (REQ-AGENT-343: only confirmed terminal Goal results show the outcome without a disclosure) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLoopWait) -->
4. A confirmed Loop wait shows only the reason in Chat. <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::workflowResultRenderer --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLoopWait) -->
5. Loop wait and terminal Goal calls add no tool card, disclosure or empty row to Chat, even with Events enabled. <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::workflowResultRenderer --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-silent-renderer --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-343: workflow outcomes never add a second Events disclosure or a raw tool in history) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLoopWait) -->
6. Show Loop wait and terminal Goal notices in Notifications without replaying them on history load. A refused wait reports why it did not start. Ordinary tool Events remain available independently. <!-- @impl: image/pi-web/handoff-extension.ts::workflowNotice --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-343: a refused Loop wait reaches only the current Vibe Notifications, not replayed Chat) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::workflowResultRenderer --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLoopWait) -->
7. In live and replayed Chat, confirmed Loop and Goal outcomes show Markdown links as clickable labels that wrap on phones. Use Chat’s link safety rules and leave raw HTML inert. <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::workflowResultRenderer --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebUserText --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyWorkflowLinks) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:**

- Rendering workflow outcomes must not fetch images.
- Do not auto-link an unfinished Markdown destination at the former 200-character Loop cutoff. <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::workflowResultRenderer --> <!-- @test: host/__tests__/pi-todo-loop-default-pause.test.js (REQ-AGENT-343: confirmed long Loop waits preserve both deployment links without linking clipped history) -->
- Leave standalone Pi Web and stored transcript data unchanged.

**Priority:** P2

**Dependencies:** [REQ-AGENT-321](#req-agent-321-vibe-transcript-speaker-presentation), [REQ-AGENT-325](#req-agent-325-vibe-activity-visibility)

**Verification:** Automated: [Chat smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Goal outcomes](../../host/__tests__/pi-goal-review-control-patch.test.js); Manual: [Workflow links after reopening Chat](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-326: Vibe history and Events spacing

**Intent:** Separate visible history rows consistently without adding visual clutter.

**Applies To:** User

**Acceptance Criteria:**

1. With Events hidden, consecutive visible user-side rows have exactly 3 px of empty space and no divider. Prompts and saved questionnaires count as user-side rows even across hidden system and Events rows. Directly adjacent prompts keep their gap when Events are shown. <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyReadingPosition) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeUserRowSpacing --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::[data-codeflare-after-user-row] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibeEventsToggle) -->
2. Visible Events groups have equal outer spacing next to prompts, replies, and saved questionnaires. The visible left gap matches its top and bottom gaps and stays fixed when Events or Live Events expands. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::--codeflare-events-gap --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) -->
3. Single-line prompts and replies are vertically centered without reserving space for the history trigger. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::align-content = center --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVibePresentation) -->
4. Saved questionnaire text is vertically centered as a block in its content area. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::align-content = center --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:** Embedded Vibe only; preserve expanded Events content, order and disclosure behavior.

**Priority:** P2

**Dependencies:** [REQ-AGENT-321](#req-agent-321-vibe-transcript-speaker-presentation), [REQ-AGENT-325](#req-agent-325-vibe-activity-visibility)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-357: Vibe reading position during history loading

**Intent:** Keep readers on the text they chose or at the live edge while earlier messages load and new output arrives.

**Applies To:** User

**Acceptance Criteria:**

1. At fixed geometry, keep the same text within one CSS pixel of its pre-load position through successive prepends, including reprojected messages without saved IDs and concurrent replies, adjusting only for intervening scrolling and scroll limits. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeHistoryPosition --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-357 AC1: cloned unsaved rows survive a folded page, repeated text and concurrent output) --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-357 AC1: consecutive gestures travel the requested distance through fractional prepends) --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-357 AC1: thirteen hands-off pages keep the original text at every loading and settled frame) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyHandsOffHistory) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyReadingPosition) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-357 AC1: an earlier page keeps the later text segment of a split assistant stream in view) -->
2. While following live output, loading earlier pages keeps the latest reply at the bottom until the reader scrolls away. <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeHistoryPosition --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-357 AC2: earlier history and a simultaneous streamed reply keep the live tail aligned) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyReadingPosition) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history -->
3. Repeated tool updates, streamed text, late speaker spacing and image or Markdown layout keep the live edge aligned before paint, including when an uploaded picture first appears or an earlier page contains pictures. History may arrive before or alongside tool results. <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-357 AC3: a nested image reaches its final size before the live frame paints) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeUserRowSpacing --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeReadingRange --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-357 AC3: live batches settle before paint without stealing a paused reader) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLiveHistory) -->
4. When paused, those updates keep the same surviving message or shared image within one CSS pixel in either arrival order, even when a row shrinking above the reader first clamps the scroll position. <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-357 AC4: a shrinking row above the reader can clamp scrollTop before scroll or resize delivery) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeReadingRange --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-357 AC4: late row sizes keep the current image or live edge through successive tool updates) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLiveHistory) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history -->
5. Prepends preserve mounted conversation images and visible inspection thumbnails without reloading, even when a page extends an open Events group or record and displayed row counts differ. Visible inspection thumbnails also stay mounted when their output receives its saved identity. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebToolImages --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeHistoryPosition --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLiveHistory) -->
6. Hidden activity never appears between updates. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::[data-codeflare-events-hidden] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyLiveHistory) -->

**Constraints:**

- Embedded Vibe at a fixed viewport, subject to gestures and scroll limits.
- Preserve expanded Events content, order and disclosure behavior.
- Keep Events and Sources choices within their session across saves and paging, restoring them on return only when disclosure memory is enabled.

**Priority:** P2

**Dependencies:** [REQ-AGENT-323](#req-agent-323-vibe-private-input-and-bounded-history), [REQ-AGENT-326](#req-agent-326-vibe-history-and-events-spacing)

**Verification:** Automated: [Viewport](../../host/__tests__/vibe-chat-scroll.test.js), [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Bounded history](../../documentation/lanes/terminal-and-ide.md#check-private-input-and-bounded-history)

**Status:** Implemented

---

### REQ-AGENT-297: Readable Chat overlays

**Intent:** Keep floating controls and previews legible over the translucent Codeflare Chat.

**Applies To:** User

**Acceptance Criteria:**

1. In the Codeflare theme, slash completions, the attachment-source menu, the Todo popup, and the model and reasoning dialogs use 10%-transparent backgrounds without fading their text or icons. <!-- @impl: image/pi-web/codeflare-chrome/browser/graphite.css::.attach-source-panel --> <!-- @impl: image/pi-web/codeflare-chrome/browser/graphite.css::modal-surface --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkPopupSurface) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

2. In the Codeflare theme, file viewers and image preview windows use 10%-transparent backgrounds without fading the preview or controls. <!-- @impl: image/pi-web/codeflare-chrome/browser/graphite.css::dialog.image-zoom --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyPreviewSurfaces) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

3. In the Codeflare theme, the file upload confirmation uses a 10%-transparent background without fading its contents. <!-- @impl: image/pi-web/codeflare-chrome/browser/graphite.css::dialog.upload-dialog --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

4. Immediately remove confirmed choices and text inputs without a dismissal card, countdown, animation or jump. Preserve reading position or live follow until the saved answer or next question. Late receipts and streaming updates without dialogs must preserve the next question, focus and draft. <!-- @test: host/__tests__/pi-web-questionnaire.test.js (REQ-AGENT-297 AC4: late answer receipts and live status gaps keep the successor question open) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/index.js::observeHistoryPosition --> <!-- @test: host/__tests__/vibe-chat-scroll.test.js (REQ-AGENT-297 AC4: a delayed next question never clamps the reader or bounces the live tail) --> <!-- @test: host/__tests__/pi-web-questionnaire.test.js (REQ-AGENT-297 AC4: typed answer replaces choices) --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireDismissal) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVisibleReviewTriage) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

5. Show the Vibe question and all active controls fully legible from first paint, without a fade or height animation, including with reduced motion. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireEntrance) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

6. Direct and nested questionnaires show each submitted question and final answer once, live and after reload or resume. Label automatic answers and deliberate empty selections; exclude cancelled results and unsent drafts. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @test: host/__tests__/pi-web-native-stop.test.js (REQ-AGENT-297: nested questionnaire records only the final submitted answers in the current Chat) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVisibleReviewTriage) --> <!-- @test: host/__tests__/pi-web-questionnaire.test.js (REQ-AGENT-297 AC6: full replay and prepend show one answer per correlation, never per text) -->

7. Choosing Cancel on an ordinary Vibe questionnaire removes its card as soon as cancellation is confirmed, with no countdown or saved answer. Signal closure, expiry, review consent, and ordinary extension dialogs keep their existing behavior. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVisibleReviewTriage) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->

**Constraints:**

- Swap choices immediately for a focusable custom-answer field across Vibe themes without moving a paused reader or losing the active countdown, original question or choice references. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyManualAnswerHandoff) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout -->
- Other overlay background changes apply only to the Codeflare theme and leave the ordinary Chat base unchanged.
- Keep the active questionnaire deadline. Unanswered timeouts and unrelated dialogs retain stock controls and expiry.

**Priority:** P1

**Dependencies:** [REQ-AGENT-288](#req-agent-288-codeflare-chat-theme)

**Verification:** Automated: [Answer replay](../../host/__tests__/pi-web-questionnaire.test.js), [Pi Web browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs), [nested result record](../../host/__tests__/pi-web-native-stop.test.js); Manual: [Desktop and mobile layout](../../documentation/lanes/terminal-and-ide.md#check-desktop-and-mobile-layout)

**Status:** Implemented

---

### REQ-AGENT-327: Vibe active questionnaire input

**Intent:** Keep active questionnaire answers readable and usable without obscuring the question.

**Applies To:** User

**Acceptance Criteria:**

1. The active questionnaire answer field uses the opaque version of the active Chat theme’s base color at phone, tablet, and desktop sizes. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.dialog-input --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireInputLayout) -->
2. At limited heights, scroll questions separately without obscuring input, Cancel or Send. Long lists open at the question. Scrolling choices or references preserves live follow. Continued scrolling past either edge reaches history without closing the question or changing the answer. <!-- @test: host/__tests__/pi-web-questionnaire.test.js (REQ-AGENT-327: scrolling inside a long managed question keeps chat following; ordinary dialogs and short questions scroll normally) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyManualAnswerHandoff) --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::[data-codeflare-questionnaire-input] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireInputLayout) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#questionnaire-focused-resize -->

3. Match the user message’s tint and right accent width and color throughout the switch from choices to text input. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireInputLayout) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-question-text -->
4. Custom answer keeps one non-interactive reference per original choice, preserving any line breaks. The focused field uses the selected accent. In both views the active timer is on the left and actions are on the right. <!-- @test: host/__tests__/pi-web-questionnaire.test.js (REQ-AGENT-327 AC4: custom input preserves the original question) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::[data-codeflare-questionnaire] --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireInputLayout) -->

5. Vibe review consent shares the questionnaire layout for ordinary and launch-only prompts, with a readable exact target and reason. Expiry behavior is owned by [REQ-AGENT-171](#req-agent-171-user-scoped-review-completion-and-common-consent). <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireInputLayout) -->
6. Right-align live questions. Keep questions, previews and instructions at regular weight. Give choices clearer borders, darker backgrounds and left-aligned text. Hide generated headers and recommendation markers without changing answers. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebQuestionnaire --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireInputLayout) -->

**Constraints:** Embedded questionnaires and review consent only; preserve ordinary extension inputs, standalone Pi Web, and saved history.

**Priority:** P1

**Dependencies:** [REQ-AGENT-297](#req-agent-297-readable-chat-overlays)

**Verification:** Automated: [Pi Web browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs); Manual: [Focused questionnaire resize](../../documentation/lanes/terminal-and-ide.md#questionnaire-focused-resize)

**Status:** Implemented

---

### REQ-AGENT-324: Vibe saved questionnaire presentation

**Intent:** Distinguish saved questionnaire answers from ordinary agent replies without changing the summary format.

**Applies To:** User

**Acceptance Criteria:**

1. Saved direct and nested questionnaire summaries use the user message tint, right-aligned text, and the selected accent on the right, both live and after reopening. Their title, question, and answer formatting stays unchanged. <!-- @test: host/__tests__/pi-web-questionnaire.test.js (REQ-AGENT-324 AC1: direct and nested duplicates) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::article:has(formatted-text.codeflare-questionnaire) --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::--codeflare-speaker-edge = 2px --> <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::--codeflare-speaker-alignment = right --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireUserTheme) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVisibleReviewTriage) -->

2. The summary’s overflow trigger overlays the lower-left corner at the same position as a user prompt’s trigger, without changing the answer layout. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.message-frame--corner --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyQuestionnaireUserTheme) -->

**Constraints:** Presentation only in embedded Vibe; styling does not change the summary’s projected role. Stored results, live controls, and standalone Pi Web are unchanged.

**Priority:** P2

**Dependencies:** [REQ-AGENT-297](#req-agent-297-readable-chat-overlays), [REQ-AGENT-321](#req-agent-321-vibe-transcript-speaker-presentation)

**Verification:** Automated: [Packaged Chat browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-AGENT-286: Classic Chat conversation selection

**Intent:** Change conversations in one running workspace without transferring transcript authority through passive navigation.

**Applies To:** User

**Acceptance Criteria:**

1. The stock Sessions `+` opens a durable empty conversation in the same running Codeflare session and workspace, without a temporary row. <!-- @impl: image/pi-web/codeflare-chrome/browser/transcript-intent.js::activateTranscriptIntent --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualifyHistory) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
2. A pointer or keyboard activation of an eligible history row selects that exact transcript in the same workspace. The Host releases the previous writer and commits the selection before admitting work. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @impl: image/pi-web/codeflare-chrome/browser/transcript-intent.js::activateTranscriptIntent --> <!-- @test: src/__tests__/routes/pi-web-auth-chain.test.ts (REQ-AGENT-272/274: only a current owned attachment can submit a valid transcript intent) --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272/274: explicit Chat selection releases first and Stop joins the exact transfer) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time -->
3. Retrying a Chat conversation change after the outgoing writer fails to drain preserves the original create or select intent. The original writer must release before the candidate is prepared or opened. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272 AC2: retry after a failed Chat drain releases the source and opens the original candidate) -->
4. Chat history lists only retained root transcripts associated with the current Codeflare session. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualifyHistory) -->
5. Deep links, browser history, programmatic selection, and raw stock creation cannot replace the current writer. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualifyHistory) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
6. A retired attachment cannot read or write the conversation even after the user selects the same transcript again. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualifyHistory) -->
7. If an explicit Chat conversation change fails to prepare its transcript after the source writer releases, show Stop and reopen guidance instead of retrying the conversation change. <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: host/__tests__/pi-web-handoff.test.js (REQ-AGENT-272: a rejected candidate cannot reopen or replace the committed transcript) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-AGENT-286: gives Stop and reopen guidance when the released Chat destination cannot be prepared) -->

**Constraints:** Chat history excludes native forks, even when standalone Classic Terminal can resume them.

**Priority:** P1

**Dependencies:** [REQ-AGENT-272](#req-agent-272-pi-chat-and-terminal-transcript-handoff)

**Verification:** Automated: [Stock browser controls](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Packaged handoff](../../scripts/ci/smoke-pi-web-host-handoff.mjs), [Host coordinator](../../host/__tests__/pi-web-handoff.test.js), [Workspace layout](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Switch one writer at a time](../../documentation/lanes/terminal-and-ide.md#switch-one-writer-at-a-time)

**Status:** Planned

---

### REQ-AGENT-308: Vibe conversation switch feedback

**Intent:** Acknowledge Sessions actions while Vibe prepares the destination conversation.

**Applies To:** User

**Acceptance Criteria:**

1. Sessions shows “Creating conversation…” for `+` or “Opening conversation…” for a saved row, in a footer styled like Chat’s context bar. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-conversation-status --> <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::activateStatusBars --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
2. Feedback persists through attachment replacement and clears when the destination is ready, the action fails, or the selection leaves the active conversation unchanged. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) --> <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps conversation feedback across the attachment swap and checks immediately after acceptance (%s)) -->
3. An accepted conversation change wakes the existing status observer immediately. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/hooks/usePiWebSurface.ts::createPiWebSurface --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (keeps conversation feedback across the attachment swap and checks immediately after acceptance (%s)) -->

**Constraints:** The feedback does not block native startup questions.

**Priority:** P1

**Dependencies:** [REQ-AGENT-286](#req-agent-286-classic-chat-conversation-selection)

**Verification:** Automated: [Browser control smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Layout regression](../../web-ui/src/__tests__/components/Layout.test.tsx)

**Status:** Implemented

---

### REQ-AGENT-309: Vibe status bar copyright

**Intent:** Identify Coreflare in the Vibe interface without replacing the context display.

**Applies To:** User

**Acceptance Criteria:**

1. The left end of Vibe’s main context bar displays `© <year> Coreflare Inc.` using the browser’s current calendar year, updating on January 1 without a reload. <!-- @impl: image/pi-web/codeflare-chrome/browser/status-bars.js::activateStatusBars --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->
2. The copyright text matches the context readout’s font family and size. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.bar --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyStockTranscriptControls) -->

**Constraints:** None.

**Priority:** P2

**Dependencies:** [REQ-AGENT-289](#req-agent-289-embedded-chat-chrome)

**Verification:** Automated: [Browser control smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs)

**Status:** Implemented

---

### REQ-AGENT-212: Canonical pull request history record

**Intent:** Every pull request uses one navigable body shape that supports review now and historical recovery after merge.

**Applies To:** Agent

**Acceptance Criteria:**

1. Creating or materially rewriting any pull request loads the canonical authoring reference regardless of source or base branch. <!-- @impl: preseed/agents/claude/rules/git-workflow.md::Triggers and routes --> <!-- @impl: preseed/agents/pi/rules/git-workflow.md::Git Workflow --> <!-- @impl: preseed/agents/claude/skills/pr-workflow/SKILL.md::Pull Request Workflow --> <!-- @impl: preseed/agents/pi/skills/pr-workflow/SKILL.md::Pull Request Workflow in Pi --> <!-- @manual -->
2. Every body follows the same ordered roles: summary, shipped behavior, linked traceability, verification, boundaries, completion state, and final review record. <!-- @impl: preseed/agents/claude/skills/pr-workflow/references/pull-request-authoring.md::Canonical shape --> <!-- @manual -->
3. Issues, incorporated pull requests, requirements, decisions, commits, runs, releases, deployments, and follow-ups are linked only with their relationship and relevance stated. <!-- @impl: preseed/agents/claude/skills/pr-workflow/references/pull-request-authoring.md::Links and traceability --> <!-- @manual -->
4. Verification identifies exact heads and distinguishes automated, deployed, managed-publication, manual, owner-reported, and pending evidence. <!-- @impl: preseed/agents/claude/skills/pr-workflow/references/pull-request-authoring.md::Verification --> <!-- @manual -->
5. Features and improvements precede secondary corrections; operational boundaries follow verification, and substantive review history stays last. <!-- @impl: preseed/agents/claude/skills/pr-workflow/references/pull-request-authoring.md::Pull Request Authoring Reference --> <!-- @manual -->

**Constraints:**

- [REQ-AGENT-242](#req-agent-242-pr-authoring-reference-delivery) supplies the same reference across runtimes.
- Detail scales without dropping the section roles.
- Closing keywords are used only when the PR targets the default branch and should close the linked issue.
- Raw requirement, commit, file, or check catalogs are not traceability.

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-242: PR authoring reference delivery

**Intent:** Managed runtimes receive the canonical PR authoring reference without a runtime-specific duplicate.

**Applies To:** Agent

**Acceptance Criteria:**

1. The authoring reference reaches every skill-capable runtime in default and advanced modes. <!-- @impl: preseed/agents/claude/manifest.json::skills/pr-workflow/references/pull-request-authoring.md --> <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
2. Native Pi and canonical workflow skills point to the same relative authoring-reference path. <!-- @impl: preseed/agents/claude/skills/pr-workflow/SKILL.md::Pull Request Workflow --> <!-- @impl: preseed/agents/pi/skills/pr-workflow/SKILL.md::Pull Request Workflow in Pi --> <!-- @manual -->

**Constraints:** Delivery does not change the authoring contract in [REQ-AGENT-212](#req-agent-212-canonical-pull-request-history-record).

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-004: Two Session Modes: Standard and Pro

**Intent:** Users must be able to choose between a Standard mode (essential configs) and a Pro (Advanced) mode (full agent enhancement suite).

**Applies To:** User

**Acceptance Criteria:**

1. Session mode (Standard or Pro) is stored durably in the user's preferences record; the value is absent for users who have never expressed a preference. <!-- @test: src/__tests__/routes/preferences.test.ts (GET returns stored sessionMode) --> <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-SEC-015 AC4: saves advanced mode only for current active billing despite a legacy paid mode) --> <!-- @manual -->
2. When no preference is recorded, all callers receive the default-to-Standard fallback. Resolution must follow the [mode-resolution contract](../../documentation/lanes/preseed.md#mode-and-manifest-model). <!-- @impl: src/lib/session-mode.ts::resolveSessionMode --> <!-- @test: src/__tests__/lib/session-mode.test.ts (resolveSessionMode / REQ-AGENT-004 (two session modes: default and advanced; default when prefs unset; honors persisted sessionMode)) -->
3. Mode selection is available in Settings under the session-defaults area. <!-- @test: web-ui/src/__tests__/components/settings/SessionSection.test.tsx (REQ-AGENT-004 AC3: mode selection in Settings session-defaults) --> <!-- @manual -->

**Constraints:**

- Only tiers whose allowed-session-modes list includes Pro can use Pro mode (see [REQ-SUB-014](subscription.md#req-sub-014-session-mode-gating-by-tier)).
- After a provider mode change to Pro, successful reconciliation saves Pro for a user without a mode preference and preserves an explicit Standard preference. <!-- @impl: src/routes/stripe-webhook.ts::syncSubscriptionState --> <!-- @test: src/__tests__/routes/stripe-webhook.test.ts (REQ-AGENT-004: promotion preserves explicit %s preference while granting Pro) -->
- A direct admin tier assignment initializes Pro only for `advanced`, `max`, or `unlimited` and only if no preference is saved. The tier's allowed-mode policy still determines actual access. <!-- @impl: src/routes/users.ts::app -->
- Mode-driven seed updates follow [REQ-AGENT-249](#req-agent-249-session-mode-seed-reconciliation).

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [stripe-webhook.test.ts](../../src/__tests__/routes/stripe-webhook.test.ts), [session-mode.test.ts](../../src/__tests__/lib/session-mode.test.ts), [SessionSection.test.tsx](../../web-ui/src/__tests__/components/settings/SessionSection.test.tsx), [preferences.test.ts](../../src/__tests__/routes/preferences.test.ts); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-249: Session mode seed reconciliation

**Intent:** The selected session mode drives authorized preseed reconciliation with caller-specific failure and rollback guarantees.

**Applies To:** User

**Acceptance Criteria:**

1. Mode takes effect on any of: explicit "Recreate AI agent skills & rules" action, new bucket creation, payment-provider mode change (upgrade or downgrade via webhook), subscription termination, or Settings toggle of the session-mode preference. <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @manual -->
2. Webhook and Settings reconciliation overwrite preseed for the selected mode. Cleanup follows [ownership rules](storage.md#req-stor-021-managed-content-ownership) and [managed-resource policy](../../documentation/lanes/storage-and-sync.md#managed-resource-persistence-modes); user-created files outside their authorized scope are preserved (see [REQ-AGENT-005](#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers) Constraints). <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @manual -->
3. Webhook reconciliation failures do not block responses. <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @impl: src/routes/stripe-webhook.ts::syncSubscriptionState --> <!-- @manual -->
4. Managed Settings reconciliation propagates the original failure. On non-conflict failure, preference restoration is best effort and preserves the target journal. On conflict, newer preferences remain intact and no stale applied state is published ([AD136](../../documentation/decisions/README.md#ad136-managed-environments-reconcile-signed-releases-before-session-start)). <!-- @impl: src/routes/preferences.ts::default --> <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-STOR-024: a failed managed reconciliation is reported instead of returning success) --> <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-STOR-035 AC1/AC2: a failed managed mode change records and retains its active target) --> <!-- @test: src/__tests__/routes/preferences.test.ts (REQ-MEM-011 AC6: aborts stale reconciliation without reverting a concurrent mode update) --> <!-- @manual -->
5. Settings reconciliation without a managed environment does not block preference writes. <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @impl: src/routes/preferences.ts::default --> <!-- @manual -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-004](#req-agent-004-two-session-modes-standard-and-pro)

**Verification:** Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-005: Pro Mode Includes Additional Skills, Rules, Agents, and MCP Servers

**Intent:** Pro mode must provide a significantly enhanced agent experience over Standard - more rules, skills, agent definitions, commands, hooks, and persistent memory. Pi sessions remain fully functional whether or not context-mode is active. Pi context-mode enablement and always-on tool defaults are specified separately in [REQ-AGENT-076](#req-agent-076-pi-context-mode-enablement) and [REQ-AGENT-255](#req-agent-255-pi-always-on-tool-defaults).

**Applies To:** User

**Acceptance Criteria:**

1. Pro mode delivers a strict superset of Standard mode's content — memory persistence, language rules, agent definitions, slash commands, skills, the spec/docs/tests discipline triad, and commit-attribution/PR-boundary review hooks. <!-- @manual -->
2. Pro syncs the user's eligible Vault tree to R2 and restores Vault-backed memory across restarts. Standard excludes the Vault from sync and does not persist that memory across restarts. <!-- @manual -->
3. Pro-mode hooks produce identical attribution, review, blocking, and memory behavior across direct and context-mode tool surfaces. <!-- @impl: entrypoint.sh::CONTEXT_MODE_MANIFEST --> <!-- @manual -->
4. Pi agents remain fully functional whether or not context-mode is active: native Bash/Read/Grep/Find/Edit/Write plus graphify tools suffice alone. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::commandText --> <!-- @manual -->
5. The legacy `.memory/` directory is no longer written. <!-- @manual -->
6. Seed Claude’s automatic context-window reduction only for Custom accounts in Advanced mode. Reconciliation removes ineligible hooks, but same-mode downgrade or administrative tier update does not guarantee reconciliation; a restart can restore retained hooks. <!-- @impl: src/lib/r2-seed.ts::getConfigsForMode --> <!-- @impl: src/lib/r2-seed.ts::getPreseedKeysNotInMode --> <!-- @test: src/__tests__/lib/r2-seed-context-mode.test.ts (Tier downgrade scenario: Pro mode + cleanup=true + contextModeEnabled=false deletes context-mode subtree) --> <!-- @test: host/__tests__/entrypoint-context-mode.test.js (entrypoint context-mode preseed gate / REQ-AGENT-005 + REQ-AGENT-076 (context-mode MCP registration)) -->

**Notes:** The per-content-category matrix is documented in [Preseed](../../documentation/lanes/preseed.md#session-modes).

**Constraints:**

- Custom-tier context-window reduction is delivered only through platform preseed.
- Mode-switch cleanup follows [authorized ownership](storage.md#req-stor-021-managed-content-ownership) and [managed-resource policy](../../documentation/lanes/storage-and-sync.md#managed-resource-persistence-modes); user-created files outside their authorized scope are never deleted.

**Priority:** P1

**Dependencies:** [REQ-AGENT-004](#req-agent-004-two-session-modes-standard-and-pro), [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth)

**Verification:** Automated: [entrypoint-context-mode.test.js](../../host/__tests__/entrypoint-context-mode.test.js), [r2-seed-context-mode.test.ts](../../src/__tests__/lib/r2-seed-context-mode.test.ts); Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-006: Preseed Configs Generated from Single Source of Truth

**Intent:** Shared agent configuration is generated once, while harness-specific runtime assets retain one canonical owner and are never overwritten by transformed copies from another harness.

**Applies To:** User

**Acceptance Criteria:**

1. Every manifest-declared Pi target key has exactly one generated owner per applicable mode, and its emitted bytes equal that owner source after declared include expansion and native-catalog visibility normalization. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
2. A declarative manifest maps each preseed file to its applicable session modes (default, advanced, or both). <!-- @impl: scripts/agent-seed-core.mjs::validateModes --> <!-- @manual -->
3. A build-time seed generator reads the manifest and source files, producing the runtime payload the Worker ships to the container. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
4. The generator ignores files absent from the manifest. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
5. The generator produces output for all supported agents (Claude Code plus generated lanes for Codex, Copilot, OpenCode, Antigravity, and Pi). <!-- @impl: scripts/agent-seed-core.mjs::AGENT_CONFIGS --> <!-- @manual -->
6. Runtime-appropriate shared operational gate sections are present in every generated non-Claude instruction surface. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->

**Constraints:**

- The generated output must stay in sync with the manifest and sources; the build pipeline enforces this.
- The generated output is never hand-edited; updates go through the source tree and the generator.

**Priority:** P1

**Dependencies:** None.

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

<a id="req-agent-007-agent-specific-config-generation"></a>
### REQ-AGENT-007: Multi-Agent Adaptation Pipeline

**Intent:** Each supported agent receives shared adapted configuration plus any manifest-declared native assets required by its runtime.

**Applies To:** User

**Acceptance Criteria:**

1. Every supported non-Claude agent receives an instruction document in both default and advanced modes. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
2. Tool names are remapped per agent (e.g., `Read` -> `read` for Codex and Pi). <!-- @impl: scripts/agent-seed-core.mjs::remapTools --> <!-- @manual -->
3. Codex, Copilot, OpenCode, and Antigravity receive monolithic transformed instructions, while Pi receives one compact shared instruction document plus grouped native skills for canonical path-scoped rules. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
4. Every Pi manifest entry is emitted once in each declared mode with bytes equal to its canonical Pi source after declared include expansion and native-catalog visibility normalization. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->

**Constraints:**

- Hooks, commands, and plugins are excluded from generic transformed agents.
- Exclude `rules/memory.md` from non-Claude Code agents.
- Generic non-Claude projections are strictly smaller than canonical Claude Code configuration and omit Claude-specific content.
- Antigravity (`agy`) receives an adapted lane written to its global config directory `~/.gemini/`: rules concatenate into `~/.gemini/GEMINI.md`, skills into `~/.gemini/skills/`.
- The per-agent format transforms (frontmatter shape, removed fields, path rewrites, file extensions) live in [REQ-AGENT-030](#req-agent-030-multi-agent-format-transforms).

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-008: Preseed Deployed to Container on Start

**Intent:** Preseed files must be available in the container's filesystem when the agent launches so that rules, skills, and agent definitions are active from the first prompt.

**Applies To:** User

**Acceptance Criteria:**

1. On first bucket creation, mode-appropriate preseed files are written to the user's R2 bucket without overwriting any existing objects and without removing anything. <!-- @impl: src/lib/r2-seed.ts::seedAgentConfigs --> <!-- @manual --> <!-- @test: src/__tests__/lib/r2-seed.test.ts (seeds only missing agent configs when overwrite=false) -->
2. Startup waits for initial R2-to-local preseed restore into each supported agent’s per-user config directory before launch, bounded by [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start). Successful sync restores those files; timeout never bypasses required managed-content startup checks. <!-- @impl: entrypoint.sh::initial_sync_from_r2 --> <!-- @impl: entrypoint.sh::run_initial_r2_restore --> <!-- @impl: entrypoint.sh::run_managed_curation_startup --> <!-- @impl: host/src/workspace-readiness.ts::workspaceStartupDecision --> <!-- @test: host/__tests__/workspace-readiness.test.js (REQ-SESSION-015: the fallback bypasses an init flag but not protected policy verification) --> <!-- @manual -->

**Constraints:**

- All file modifications complete after initial sync and before the bisync baseline takes its stable snapshot.

**Priority:** P0

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-STOR-004](storage.md#req-stor-004-initial-sync-restores-files-on-container-start)

**Verification:** Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-099: Agent Settings and Plugins Assembled at Container Start

**Intent:** Once the preseed files are on disk, the container entrypoint must assemble each agent's settings and plugin configuration so codeflare-owned hooks and plugins are active from the first prompt without discarding anything the user added in a previous session.

**Applies To:** User

**Acceptance Criteria:**

1. At startup, agent settings recursively merge non-hook fields. For each event, user-added hooks remain and managed hooks are replaced with the current platform versions. <!-- @impl: entrypoint.sh::SETTINGS_CONFIG --> <!-- @test: host/__tests__/entrypoint-hooks-merge.test.js (settings.json configuration / REQ-AGENT-015 (/review command)) --> <!-- @test: host/__tests__/entrypoint-enforce-ctx-mode-dedup.test.js (REQ-AGENT-099 AC1/AC6: ${mode} preserves same-basename user hooks while retiring managed paths) -->
2. In Pro mode, the settings merge includes the codeflare-owned hook registrations across the PreToolUse, PostToolUse, and UserPromptSubmit event families; Standard mode omits them. <!-- @impl: entrypoint.sh::SETTINGS_CONFIG --> <!-- @test: host/__tests__/entrypoint-hooks-merge.test.js (settings.json configuration / REQ-AGENT-015 (/review command)) -->
3. The container entrypoint enables the codeflare-managed plugins in the agent's plugin configuration permanently (not mode-gated). Missing plugin files are silently skipped so a plugin removal does not break agent startup. <!-- @impl: entrypoint.sh::PLUGINS_CONFIG --> <!-- @test: host/__tests__/entrypoint-context-mode.test.js (entrypoint context-mode preseed gate / REQ-AGENT-005 + REQ-AGENT-076 (context-mode MCP registration)) -->
4. Settings merge creates a missing file and post-restore parent directory, recursively merges an existing file, and skips malformed content with a warning. <!-- @impl: entrypoint.sh::SETTINGS_FILE --> <!-- @test: host/__tests__/entrypoint-hooks-merge.test.js (settings.json configuration / REQ-AGENT-015 (/review command)) --> <!-- @test: host/__tests__/entrypoint-hooks-merge.test.js (REQ-AGENT-099 AC4 / REQ-STOR-004 AC3: creates settings when the configuration directory is absent after restore) --> <!-- @test: host/__tests__/entrypoint-hooks-merge.test.js (REQ-AGENT-099 AC1/AC4: post-restore settings initialization supports Pi-only and Claude selections in both modes) -->
5. Both session modes disable the full-screen agent view, so background agents never replace the terminal with it. <!-- @impl: entrypoint.sh::SETTINGS_CONFIG --> <!-- @test: host/__tests__/entrypoint-hooks-merge.test.js (both SETTINGS_CONFIG literals disable agent view) -->
6. A registration whose target this release retires counts as managed and is removed by the merge, so retiring the object cannot leave a command pointing at a missing file, while a user-authored hook on the same event is untouched. <!-- @impl: entrypoint.sh::SETTINGS_CONFIG --> <!-- @test: host/__tests__/entrypoint-enforce-ctx-mode-dedup.test.js (prunes the bare-path cache-heal registration) --> <!-- @test: host/__tests__/entrypoint-enforce-ctx-mode-dedup.test.js (retires every persisted graphify SessionStart registration) --> <!-- @test: host/__tests__/entrypoint-enforce-ctx-mode-dedup.test.js (keeps a user-authored SessionStart hook while pruning it) -->

**Constraints:**

- Plugin enablement is permanent.
- Use a Codeflare-owned namespace and never classify unrelated workspace tools as managed on an identical script basename.
- The managed-hook surface set is authoritative; extend the detector for new Codeflare hooks, replacing prior copies without accumulation at boot.

**Priority:** P0

**Dependencies:** [REQ-AGENT-008](#req-agent-008-preseed-deployed-to-container-on-start)

**Verification:** Automated: [entrypoint-enforce-ctx-mode-dedup.test.js](../../host/__tests__/entrypoint-enforce-ctx-mode-dedup.test.js), [entrypoint-hooks-merge.test.js](../../host/__tests__/entrypoint-hooks-merge.test.js), [entrypoint-context-mode.test.js](../../host/__tests__/entrypoint-context-mode.test.js)

**Status:** Implemented

---

### REQ-AGENT-010: Deploy Credential Storage (GitHub PAT, CF API Token)

**Intent:** Non-Enterprise users can store GitHub and Cloudflare deploy credentials for reuse across sessions. Enterprise retains its managed provider connections and rejects direct credential management under [REQ-ENTERPRISE-306](security.md#req-enterprise-306-enterprise-direct-deploy-credential-boundary).

**Applies To:** User

**Acceptance Criteria:**

1. Tokens are validated against the provider's own API before being stored, so an invalid or expired token is rejected up front rather than discovered at use time. <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (Deploy Keys routes / REQ-AGENT-018 (deploy credential storage)) -->
2. Read responses return masked tokens; the full value is never returned to the client. <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (Deploy Keys routes / REQ-AGENT-018 (deploy credential storage)) -->
3. Users can clear all stored deploy credentials in a single action. <!-- @test: src/__tests__/routes/deploy-keys.test.ts (Deploy Keys routes / REQ-AGENT-018 (deploy credential storage)) --> <!-- @manual -->
4. Deploy credentials are persisted in durable storage scoped to the user's bucket and are encrypted at rest when platform-level credential encryption is configured. <!-- @impl: src/lib/kv-crypto.ts::encryptAndStore --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (Deploy Keys routes / REQ-AGENT-018 (deploy credential storage)) -->
5. Non-Enterprise direct credential management discovers Cloudflare accounts from the stored token without manual ID entry, automatically selecting a sole account and returning choices when multiple accounts are accessible. <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (stores Cloudflare token and auto-selects single account) --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (returns account list when multiple Cloudflare accounts) -->
6. Non-Enterprise direct credential management persists an explicit Cloudflare account choice only after validating it against that token. <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (sets cloudflareAccountId after validating it against the stored token) --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (rejects a cloudflareAccountId not accessible with the stored token) -->
7. A direct write that replaces an OAuth grant with a Cloudflare PAT or clears the grant does not retain the previous OAuth source, refresh token, or expiry in the effective Cloudflare record. <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (REQ-AGENT-010: an expiring Cloudflare OAuth grant %s by a PAT cannot renew the old grant) -->

**Constraints:**

- If a combined update or clear saves the Cloudflare change but cannot confirm the GitHub change, return `503 DEPLOY_CREDENTIALS_PARTIAL_UPDATE` identifying both outcomes without retrying the write. <!-- @impl: src/routes/deploy-keys.ts::confirmGithubWrite --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (reports the completed provider when a combined %s cannot confirm GitHub) -->
- Direct storage is non-Enterprise only; [REQ-ENTERPRISE-306](security.md#req-enterprise-306-enterprise-direct-deploy-credential-boundary) owns Enterprise denial before validation or credential access and excludes legacy token migration or invalidation.
- Persist only tokens validated against the provider's API; an unreachable provider returns an upstream error and the credential is not stored.
- A token and account submitted together use one provider validation. <!-- @impl: src/routes/deploy-keys.ts::app --> <!-- @test: src/__tests__/routes/deploy-keys.test.ts (REQ-AGENT-010 AC1/AC6: co-submitted token and downstream account selection reuse a single provider response (%j)) -->
- The retired model-key endpoint `/api/llm-keys` returns 404 for GET, PUT and DELETE. <!-- @test: src/__tests__/index.test.ts (returns 404 for the retired endpoint %s %s) -->

**Priority:** P1

**Dependencies:** [REQ-SEC-004](security.md#req-sec-004-credential-encryption-at-rest-cryptographic-contract)

**Verification:** Automated: [deploy-keys.test.ts](../../src/__tests__/routes/deploy-keys.test.ts), [Retired endpoints](../../src/__tests__/index.test.ts); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-011: Agent Skills & Rules Manually Recreatable from Settings

**Intent:** Recreate is a deliberate, user-triggered rescue that restores managed agent resources after edits, deletion or corruption; it is not an automatic update.

**Applies To:** User

**Acceptance Criteria:**

1. Only an explicit user invocation of "Recreate AI agent skills & rules" starts this rescue; it never runs automatically. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::handleRecreateAgentConfigs --> <!-- @impl: web-ui/src/components/Dashboard.tsx::handleRecreate --> <!-- @test: src/__tests__/routes/storage-seed.test.ts (Agent Config Seed Routes / REQ-AGENT-011 (skills/rules manually recreatable)) --> <!-- @manual -->
2. The reseed performs a full overwrite-and-cleanup of all preseed-managed files for the user's current session mode. <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @manual -->
3. Overwrite deliberately replaces user-edited managed agent files with the currently selected curated or baked versions. <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @test: src/__tests__/routes/storage-seed-managed.test.ts (REQ-STOR-033 AC4: %s materializes all selected bytes before cleanup) --> <!-- @test: src/__tests__/routes/storage-seed.test.ts (Agent Config Seed Routes / REQ-AGENT-011 (skills/rules manually recreatable)) -->
4. Cleanup removes preseed-managed files that are not part of the user's current session mode. <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @manual -->
5. User-created Vault files, unrelated user files, and protected runtime paths remain unchanged. <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @manual -->
6. After successful reseeding, later stats reads for the user's bucket do not reuse pre-seed cached totals. <!-- @test: src/__tests__/routes/storage-seed.test.ts (Agent Config Seed Routes / REQ-AGENT-011 (skills/rules manually recreatable)) --> <!-- @manual -->

**Constraints:**

- Cleanup uses explicit managed keys and bounded scans of generated seed prefixes for stale managed markers and authorized exclusive-policy roots.
- Scans must honor mode, ownership markers, protected runtime paths, and authorized roots without broadly deleting unrelated user objects.
- Baked-only cleanup reports partial delete failures as warnings. When an active or prior managed release or prior managed digest exists, incomplete cleanup fails recreation and withholds applied-state publication. Protected policy publication also requires successful cleanup. <!-- @impl: src/routes/storage/seed.ts::app --> <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @test: src/__tests__/routes/storage-seed-managed.test.ts (REQ-STOR-010 AC5: cleanup warnings fail the endpoint without replacing a protected applied identity) -->
- Container must perform a bisync cycle to pull the updated R2 files into the local filesystem.
- Manual recreation uses the rate limit in [REQ-SEC-019](security.md#req-sec-019-per-endpoint-rate-limit-policy) AC6.
- Starter-documentation recreation lives in [REQ-AGENT-032](#req-agent-032-starter-documentation-manually-recreatable-from-settings).
- Automatic upgrades and mode-change reconciliation are separate actions, not invocations of this rescue.

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-STOR-010](storage.md#req-stor-010-agent-configs-auto-seeded-based-on-session-mode)

**Verification:** Automated: [storage-seed.test.ts](../../src/__tests__/routes/storage-seed.test.ts), [managed Recreate and cleanup](../../src/__tests__/routes/storage-seed-managed.test.ts); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-012: Fast CLI Start (Configurable)

**Intent:** Agent CLIs must start quickly by default, with an option for users who want automatic updates.

**Applies To:** User

**Acceptance Criteria:**

1. A fast-start preference (default: enabled) controls whether agent CLIs skip auto-update checks at launch, and the user's choice is propagated into the container's runtime environment. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/routes/container-lifecycle.test.ts (REQ-AGENT-012 AC1: Start forwards the effective Fast Start choice $enabled) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-SESSION-008 AC5: same-container restart applies idle timeout, fast-start, and session mode together) --> <!-- @test: src/__tests__/routes/preferences.test.ts (fastStartEnabled preference / REQ-SESSION-008 (fast-start preference persists across restart)) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-012/REQ-AGENT-206: Fast Start controls suppression and updates Pi and Codex) -->
2. Fast Start suppresses supported update checks before agent startup, including interactive launch in both terminal modes. <!-- @impl: entrypoint.sh::configure_fast_start_environment --> <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @impl: image/herdr/codeflare-herdr-terminal::bootstrap --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-012/REQ-AGENT-206: Fast Start controls suppression and updates Pi and Codex) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-012: Classic Codex launch honors Fast Start without changing user settings) --> <!-- @test: host/__tests__/herdr-launcher.test.js (REQ-AGENT-012: Herdr Codex launch honors Fast Start without changing tab configuration) -->
3. Codeflare removes only its own settings-file suppressor and preserves an operator-owned Codex version preference. <!-- @impl: entrypoint.sh::configure_fast_start_tool_settings --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-012: disabled Fast Start removes only Codeflare-managed settings suppressors) -->
4. Users can toggle the preference from the session defaults area of the application settings. <!-- @test: src/__tests__/routes/preferences.test.ts (Preferences Routes) --> <!-- @manual -->
5. With Fast Start enabled, human Pi sessions in Code and Vibe refresh eligible public model catalogs in the background without blocking startup or losing cached choices on failure. <!-- @impl: preseed/agents/pi/extensions/model-catalog.ts::modelCatalog --> <!-- @test: host/__tests__/pi-model-catalog.test.js (REQ-AGENT-012 AC5: Code starts before discovery finishes) --> <!-- @test: host/__tests__/pi-model-catalog.test.js (REQ-AGENT-012 AC5: Vibe discovery survives concurrent selector reads without changing auth, scope or custom providers) -->

**Constraints:**

- Codex credentials, configuration and user skills remain eligible for sync; only explicitly listed ephemeral entries are excluded.
- The managed version suppressor does not authorize replacing user configuration.
- Catalog refresh preserves the user's model scope. <!-- @impl: preseed/agents/pi/extensions/model-catalog.ts::modelCatalog --> <!-- @test: host/__tests__/pi-model-catalog.test.js (REQ-AGENT-012 AC5: Vibe discovery survives concurrent selector reads without changing auth, scope or custom providers) -->
- Enterprise catalog refresh requires personal-provider permission. <!-- @impl: preseed/agents/pi/extensions/model-catalog.ts::modelCatalog --> <!-- @test: host/__tests__/pi-model-catalog.test.js (REQ-AGENT-012 AC5: only permitted human Fast Start sessions contact public catalogs) -->
- Explicit offline launches, Operators and subagents skip catalog refresh. <!-- @impl: preseed/agents/pi/extensions/model-catalog.ts::modelCatalog --> <!-- @test: host/__tests__/pi-model-catalog.test.js (REQ-AGENT-012 AC5: only permitted human Fast Start sessions contact public catalogs) -->
- Background catalog requests must not use provider credentials. <!-- @impl: preseed/agents/pi/extensions/model-catalog.ts::refreshPublicCatalogs --> <!-- @test: host/__tests__/pi-model-catalog.test.js (REQ-AGENT-012 AC5: Vibe discovery survives concurrent selector reads without changing auth, scope or custom providers) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-003](#req-agent-003-agent-cli-auto-started-in-tab-1)

**Verification:** Automated: [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js), [pi-model-catalog.test.js](../../host/__tests__/pi-model-catalog.test.js), [herdr-launcher.test.js](../../host/__tests__/herdr-launcher.test.js), [preferences.test.ts](../../src/__tests__/routes/preferences.test.ts), [Start configuration](../../src/__tests__/routes/container-lifecycle.test.ts), [container environment](../../src/__tests__/container/lifecycle.test.ts); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-206: Fast Start Off Runtime Updates

**Intent:** Disabling Fast Start must update installed Pi and Codex runtimes before readiness while reporting the outcome without stranding startup.

**Applies To:** User

**Acceptance Criteria:**

1. Installed Pi and Codex runtimes are selected together for an explicit latest-version update before terminal readiness. <!-- @impl: entrypoint.sh::update_pi_and_codex_when_fast_start_disabled --> <!-- @impl: entrypoint.sh::release_agent_pty_after_fast_start_updates --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-012/REQ-AGENT-206: Fast Start controls suppression and updates Pi and Codex) --> <!-- @test: host/__tests__/entrypoint-pi-warmup-guard.test.js (REQ-AGENT-206: executes the update before readiness and continues after failure) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-206: version-read failures do not suppress either runtime update) -->
2. The runtime updater does not update extension packages. <!-- @impl: entrypoint.sh::update_pi_and_codex_when_fast_start_disabled --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-012/REQ-AGENT-206: Fast Start controls suppression and updates Pi and Codex) -->
3. Startup logs each installed runtime's before and after versions or visible failure evidence. <!-- @impl: entrypoint.sh::update_pi_and_codex_when_fast_start_disabled --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-206: Fast Start OFF surfaces agent runtime update failures without updating extensions) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-206: version-read failures do not suppress either runtime update) -->
4. An update failure does not prevent the terminal readiness signal. <!-- @impl: entrypoint.sh::release_agent_pty_after_fast_start_updates --> <!-- @test: host/__tests__/entrypoint-pi-warmup-guard.test.js (REQ-AGENT-206: executes the update before readiness and continues after failure) -->
5. Pi runtime validation rejects missing required dependencies or failed image processing. <!-- @impl: scripts/verify-pi-lockstep.mjs::verifyPiRuntime --> <!-- @test: host/__tests__/pi-lockstep.test.js (rejects an installed Pi package whose required image dependency is missing) --> <!-- @test: host/__tests__/pi-lockstep.test.js (accepts import-only dependency exports and rejects failed image processing) -->
6. An incomplete Pi installation receives one lockfile-based dependency repair attempt. <!-- @impl: entrypoint.sh::update_pi_and_codex_when_fast_start_disabled --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-206: repairs incomplete dependencies from the lock and isolates the updated cache) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-206: restores a real locked installation and reports unrecoverable repair) -->
7. Before updated Pi startup, Codeflare attempts to clear the runtime-owned transpile cache without changing the baked image cache; reset failure is visible and does not block terminal readiness. <!-- @impl: entrypoint.sh::update_pi_and_codex_when_fast_start_disabled --> <!-- @impl: entrypoint.sh::release_agent_pty_after_fast_start_updates --> <!-- @impl: scripts/verify-pi-lockstep.mjs::resetRuntimeJitiCache --> <!-- @test: host/__tests__/pi-lockstep.test.js (replaces the runtime jiti link without clearing the image cache) -->

**Constraints:**

- Runtimes omitted from the selected image remain omitted.
- Restored user-added Pi packages outside the image cache may require Fast Start Off once; governed package/lock delivery remains unchanged.
- Temporary update downloads use the Codeflare runtime filesystem and are removed after the attempt.
- Dependency-repair failure stays visible; it is not reported as a successful runtime update.

**Priority:** P1

**Dependencies:** [REQ-AGENT-012](#req-agent-012-fast-cli-start-configurable), [REQ-SESSION-015](session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition)

**Verification:** Automated: [entrypoint-pi-warmup-guard.test.js](../../host/__tests__/entrypoint-pi-warmup-guard.test.js), [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js), [pi-lockstep.test.js](../../host/__tests__/pi-lockstep.test.js)

**Status:** Implemented

---

### REQ-AGENT-013: Browser Shim for OAuth Flows

**Intent:** Agent CLIs that attempt to open a browser for OAuth must degrade gracefully to printing clickable URLs in the terminal.

**Applies To:** User

**Acceptance Criteria:**

1. A browser-shim is installed in the container that intercepts browser-launch attempts and exits with a non-zero code, causing the calling CLI to fall back to plain-text URL output. <!-- @test: host/__tests__/dockerfile-browser-shim-behavior.test.js (Dockerfile browser-shim behavior (real) / REQ-AGENT-013 (browser-shim intercepts launch and exits non-zero)) --> <!-- @manual -->
2. The XDG browser-launch entry-point is similarly shimmed so any tool that bypasses the BROWSER convention also degrades to text output. <!-- @test: host/__tests__/dockerfile-browser-shim-behavior.test.js (Dockerfile browser-shim behavior (real) / REQ-AGENT-013 (browser-shim intercepts launch and exits non-zero)) --> <!-- @manual -->
3. CLIs fall back to printing auth URLs as plain text in the PTY when the browser fails to open. <!-- @test: host/__tests__/dockerfile-browser-shim-behavior.test.js (Dockerfile browser-shim behavior (real) / REQ-AGENT-013 (browser-shim intercepts launch and exits non-zero)) --> <!-- @manual -->
4. A URL wrapped across terminal rows remains one complete activatable browser link. <!-- @impl: web-ui/src/lib/terminal-link-provider.ts::registerMultiLineLinkProvider --> <!-- @impl: web-ui/src/stores/terminal-url-detection.ts::getLastUrlFromBuffer --> <!-- @test: web-ui/src/__tests__/lib/terminal-link-provider.test.ts (activates a link at a viewport cell through the shared controller) --> <!-- @test: web-ui/src/__tests__/stores/terminal-url-detection.test.ts (joins a long OAuth URL whose tail wraps past the viewport edge (no truncation)) -->

**Constraints:**

- The shim must not block or hang; it must exit immediately with a non-zero code.
- All CLI tools that attempt browser-based OAuth (Claude Code, OpenCode, Antigravity) must be covered.
- A fixed per-line cap on joined continuation rows bounds the periodic buffer scan's scrollback traversal.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents)

**Verification:** Automated: [dockerfile-browser-shim-behavior.test.js](../../host/__tests__/dockerfile-browser-shim-behavior.test.js), [terminal-link-provider.test.ts](../../web-ui/src/__tests__/lib/terminal-link-provider.test.ts), [terminal-url-detection.test.ts](../../web-ui/src/__tests__/stores/terminal-url-detection.test.ts); Manual: [Agent packaged-runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

### REQ-AGENT-014: Manifest-Driven Preseed Pipeline

**Intent:** The preseed system must use a declarative manifest to control which files are included, their mode assignments, and their target agents, ensuring auditable and reproducible builds.

**Applies To:** User

**Acceptance Criteria:**

1. The declarative Claude and Pi manifests define the preseed files and their session-mode assignments; the generator combines them into one validated runtime payload. <!-- @impl: scripts/agent-seed-core.mjs::manifest.json --> <!-- @manual -->
2. The manifests organize entries by type: rules (including the discipline triad: spec-discipline, documentation-discipline, tdd-discipline), agents, commands, skills (including SDD scaffolding templates), and plugins (memory and hook plugins). <!-- @impl: preseed/agents/claude/manifest.json::plugins/codeflare-hooks --> <!-- @manual -->
3. Each entry declares the session modes (default, advanced, or both) it applies to. <!-- @manual -->
4. The seed generator ignores files not admitted by the manifests. <!-- @manual -->
5. The generator produces a runtime payload the Worker consumes at session start. <!-- @manual -->
6. Within a single mode, no two preseed entries may share the same storage key. <!-- @manual -->
7. Variant-per-mode keys (same storage key, different content per mode) are excluded from cleanup when the mode changes. <!-- @impl: src/lib/r2-seed.ts::deleteNonModeConfigs --> <!-- @manual -->

**Constraints:**

- All preseed file additions, removals, and re-categorizations flow through the owning manifest.
- The generated output is a build artifact and is never hand-edited.

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-100: Pi Rule-Transform Membership Validation

**Intent:** A Claude rule that is renamed or merged must fail the build rather than silently stop being excluded from Pi's instructions.

**Applies To:** Agent

**Acceptance Criteria:**

1. Every key in a Pi rule-transform collection resolves to a rule present in the Claude source set. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
2. A key that resolves to nothing fails generation and names both the missing rule and the collection holding it. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->

**Constraints:**

- Each membership key must exactly match a collected Claude source-rule path; directory-prefix expansion is not supported.
- Rule-transform collections identify Claude rules by path; a rename or merge updates every referencing collection in the same change.

**Priority:** P1

**Dependencies:** [REQ-AGENT-014](#req-agent-014-manifest-driven-preseed-pipeline)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-015: /review command for multi-perspective codebase review

**Intent:** Comprehensive code review using specialized AI agents catches issues a single reviewer would miss.

**Applies To:** User

**Acceptance Criteria:**

1. `/review` launches the six existing specialist roles (security, architecture, code quality, dead code, test gaps, documentation) in one parallel wave. <!-- @manual: Run `/review --diff --deep` on a clean fixture branch; observe one parallel wave of the six existing specialist types followed by Reality Filter, confirm every subagent returns a report without changing `git status`, and confirm only the root writes review artifacts or applies an explicitly approved fix. -->
2. The complete specialist reports are cross-referenced and deduplicated. <!-- @manual -->
3. Canonical findings are filtered against accepted architecture decisions. <!-- @manual -->
4. A sequential Reality Filter evaluates every still-active finding; concrete evidence that a recorded revisit trigger is met reopens evaluation even without source changes. <!-- @impl: preseed/agents/claude/commands/review.md::Q1: Repeat-offender drop --> <!-- @impl: preseed/agents/pi/skills/review/SKILL.md::Q1: Repeat-offender drop --> <!-- @manual: Supply an unchanged-file deferral with a recorded trigger; verify met-trigger evidence causes re-evaluation, while unknown evidence is not invented or treated as proof of expiry. -->
5. Optional external verification covers HIGH and CRITICAL findings other than those produced only by the deep reviewer. Deep-only findings retain their behavioral verification and continue to triage without an external call. <!-- @impl: preseed/agents/claude/commands/review.md::Skipped - no non-DEEP HIGH/CRITICAL findings to verify. --> <!-- @impl: preseed/agents/pi/skills/review/references/verification.md::Skipped - no non-DEEP HIGH/CRITICAL findings to verify. --> <!-- @manual -->

**Constraints:**

- On Claude this workflow ships as the `commands/review.md` slash command; on Pi (where Claude slash commands do not deploy) the same workflow is delivered through the dedicated Pi-native `review` skill injected by the `/review` command handler, per [REQ-AGENT-050](#req-agent-050-pi-native-review-workflow-skill).
- [REQ-AGENT-088](#req-agent-088-user-invoked-review-ownership-and-triage) owns report-only dispatch and root report persistence; [REQ-AGENT-268](#req-agent-268-user-invoked-review-disposition) owns interactive triage and mutation approval.

**Priority:** P1

**Dependencies:** None.

**Verification:** Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-017: Bubblewrap sandbox for Codex

**Intent:** Codex agent runs in a bubblewrap sandbox for additional isolation within the container.

**Applies To:** User

**Acceptance Criteria:**

1. bubblewrap (bwrap) is installed in the container image. <!-- @impl: Dockerfile::bubblewrap --> <!-- @manual -->
2. bubblewrap is available on the system PATH for Codex's built-in sandbox; the sandbox invocation is owned by the upstream Codex CLI, not by codeflare source. <!-- @impl: Dockerfile::bubblewrap --> <!-- @manual -->

**Constraints:**

None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents)

**Verification:** Manual: [Agent packaged-runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

<a id="req-agent-018-push--deploy-credential-management-ui"></a>
### REQ-AGENT-018: Integrations connection management UI

**Intent:** Users authorize their own Cloudflare account through Settings → Integrations, independently of deployment mode or platform credentials; GitHub remains on the dashboard.

**Applies To:** User

**Acceptance Criteria:**

1. Settings → Integrations lists Cloudflare only when its OAuth client is configured, in every deployment mode. <!-- @impl: web-ui/src/components/settings/DeployKeysSection.tsx::DeployKeysSection --> <!-- @test: web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx (DeployKeysSection (Settings Integrations)) -->
2. Connecting runs Cloudflare OAuth without manual token entry; owner grants stay server-side, encrypted when deployment encryption is configured, and are never returned to the browser. <!-- @impl: src/lib/cloudflare-token.ts::connectCloudflare --> <!-- @impl: src/lib/kv-crypto.ts::encryptAndStore --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (Enterprise encrypted Cloudflare owner grants) --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (GET /auth/cloudflare/connect/callback) -->
3. Cloudflare Disconnect revokes and clears only the current owner’s stored Cloudflare connection. <!-- @impl: src/lib/cloudflare-token.ts::disconnectCloudflare --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (revokes an oauth token at Cloudflare and clears the stored fields) -->
4. A connected card shows the account identity; Settings labels the Cloudflare value Account ID and retains the account picker when available. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/connect/OAuthConnectCard.test.tsx (OAuthConnectCard) --> <!-- @test: web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx (keeps account selection and refreshed selected identity for connected users) -->
5. The connected Cloudflare card in Settings offers Re-authorize separately from Disconnect; Guided Setup does not expose Re-authorize. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (REQ-AGENT-018 AC5: connected Guided Setup offers Cloudflare Disconnect but not Re-authorize) --> <!-- @test: web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx (REQ-AGENT-018 AC5 / REQ-AGENT-028 AC4: re-authorizes only with a newly chosen permission tier and without disconnecting) -->
6. Cloudflare OAuth credentials stay Worker-held; containers receive only managed placeholders for owner-bound API interception. <!-- @impl: src/lib/cloudflare-token.ts::applyCloudflareOAuthToken --> <!-- @impl: src/cloudflare-browser-interceptor.ts::fetchOAuth --> <!-- @impl: src/cloudflare-browser-interceptor.ts::fetchOwnerApi --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-BROWSER-008/REQ-AGENT-078: Enterprise startup with a connected owner) -->
7. GitHub connection controls remain on the dashboard, not in Settings. <!-- @impl: web-ui/src/components/settings/DeployKeysSection.tsx::DeployKeysSection --> <!-- @test: web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx (offers only Cloudflare, never GitHub or other provider placeholders) -->

**Constraints:**

- Confirm revocation before clearing. <!-- @impl: src/lib/cloudflare-token.ts::disconnectCloudflare -->
- Reject stale credential reads and writes after the owner changes the revision. <!-- @impl: src/lib/deploy-credentials.ts::readCloudflareDeployKeys --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-018: confirmed Disconnect stays disconnected when KV serves the previous grant) --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-018: a late Disconnect leaves a newer authorization connected) --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (REQ-AGENT-018: an in-flight refresh cannot restore a disconnected Cloudflare grant) -->
- Keep the committed grant until its replacement is confirmed. Status retries staged writes without a new exchange. <!-- @impl: src/lib/cloudflare-token.ts::getCloudflareConnectionStatus --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-018: an unconfirmed first grant does not report connected or disconnected) --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (REQ-AGENT-018: lost KV acknowledgement leaves credential state recoverable (connected=%s)) -->
- Settle a pending grant before Disconnect reports success. <!-- @impl: src/container/index.ts::disconnectOwnedCloudflareDeployKeys --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (REQ-AGENT-018: Disconnect reconciles a pending write without a status request) -->
- Check the owner’s current credential before revocation or renewal; account changes cannot interrupt those operations. <!-- @impl: src/container/index.ts::withCloudflareCredentialWrite --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (REQ-AGENT-018: the owner fences account edits during %s) -->
- A confirmed authorization not yet visible in KV reports temporary unavailability, not disconnection. <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-018: status does not claim disconnected before the new authorization is visible in KV) -->
- Provider revocation failure retains the connection for retry and is visible in Settings. <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-018: failed revocation does not disconnect the saved grant) --> <!-- @test: web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx (REQ-AGENT-018: failed Disconnect shows an error without hiding the connected grant) -->
- Failure retiring storage after revocation cannot restore the disconnected grant. <!-- @impl: src/lib/deploy-credentials.ts::CloudflareCredentialStore --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (REQ-AGENT-018: failed retirement after revocation does not restore the grant) -->
- Must comply with [CON-SEC-003](constraints.md#con-sec-003-credentials-encrypted-at-rest-when-encryption_key-configured)

**Priority:** P1

**Dependencies:** [REQ-AGENT-010](#req-agent-010-deploy-credential-storage-github-pat-cf-api-token)

**Verification:** Automated: [container-env.test.ts](../../src/__tests__/container/container-env.test.ts), [cloudflare-token.test.ts](../../src/__tests__/lib/cloudflare-token.test.ts), [OAuthConnectCard.test.tsx](../../web-ui/src/__tests__/components/connect/OAuthConnectCard.test.tsx), [DeployKeysSection.test.tsx](../../web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx), [OnboardingPage.test.tsx](../../web-ui/src/__tests__/components/OnboardingPage.test.tsx); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-019: Branded settings UI

**Intent:** Professional, intuitive settings panel for managing all user preferences and credentials.

**Applies To:** User

**Acceptance Criteria:**

1. Settings panel uses accordion groups (Appearance, Session Defaults, Integrations, Model Context Protocol, Guided Tours and, for authorized users, Administration). <!-- @impl: web-ui/src/components/SettingsPanel.tsx::ACCORDION_SUBTITLES --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (SettingsPanel Component / REQ-AGENT-019 (branded settings UI)) -->
2. Integrations remains available without exposing personal model credentials in any session mode. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (REQ-ENTERPRISE-008 AC2: non-SaaS selector remains absent (enterprise=%s)) -->
3. Show accent color, grouped fonts, UI scale and one **Reset to admin defaults** action in Appearance only when overrides are enabled. Keep unrelated preferences visible. <!-- @impl: web-ui/src/components/settings/AppearanceSection.tsx::AppearanceSection --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (hides all personal fields and Reset when disabled, keeping unrelated settings available) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (offers the complete grouped catalog and all scales, showing only current account choices) --> <!-- @manual: documentation/lanes/terminal-and-ide.md#check-accent-preferences -->
4. Session section with a session-mode toggle and a sleep-timeout select; agent type is chosen at session creation, not here. <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (SettingsPanel Component / REQ-AGENT-019 (branded settings UI)) --> <!-- @manual -->
5. The pointer splash switch sits immediately below dashboard tips in Appearance and uses the same switch and help style. It defaults on, applies immediately, and remembers an off choice in a cookie. <!-- @impl: web-ui/src/components/settings/AppearanceSection.tsx::AppearanceSection --> <!-- @impl: web-ui/src/lib/settings.ts::saveSplashCursorEnabled --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-AGENT-019: Appearance controls pointer splash and remembers the choice after remount) -->
6. Escape in Settings closes the panel and returns focus to its opener unless an inline editor handles Escape first. <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (returns focus to the opener when Escape dismisses Settings from the accent field) -->
7. If an appearance save fails, restore the saved choice and show the error. <!-- @impl: web-ui/src/components/settings/AppearanceSection.tsx::PersonalAppearance --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (restores saved values and reports a failed appearance save) -->

**Constraints:** None.

**Priority:** P2

**Dependencies:** [REQ-SETUP-039](setup.md#req-setup-039-account-appearance)

**Verification:** Automated: [Settings panel](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [Splash switch and persistence](../../web-ui/src/__tests__/components/Layout.test.tsx); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance), [Accent and splash preferences](../../documentation/lanes/terminal-and-ide.md#check-accent-preferences)

**Status:** Implemented

---

### REQ-AGENT-021: Pro-Mode SDD Workflow Preseed and Tool-Surface Portability

**Intent:** Pro users need the spec-driven-development workflow available out of the box, with every sub-command working through the native shell/file tools available in the active runtime so the workflow still works when context-mode is absent.

**Applies To:** User

**Acceptance Criteria:**

1. Pro preseeds `spec-driven-development`, `sdd-init`, `sdd-clean`, `vault-operations`, `ci-monitoring`, `/sdd`, `spec-reviewer`, and `doc-updater`. Claude receives `spec-discipline`, `documentation-discipline`, and `tdd-discipline` ambiently; Pi receives equivalent grouped skills without duplicate ambient copies. <!-- @impl: scripts/agent-seed-core.mjs::PI_COVERED_RULES --> <!-- @manual -->
2. Every `/sdd` sub-command (`init`, `edit`, `add`, `clean`, `mode`) works in Pi without context-mode by using native Bash/Read/Grep/Find/Write/Edit tools; context-management helper tools, when present in another runtime, are optional rather than required. <!-- @manual -->
3. Large discovery commands use Pi-native discovery tools when context-mode is absent. <!-- @impl: scripts/agent-seed-core.mjs::PI_SDD_COMPATIBILITY_NOTE --> <!-- @manual -->
4. Pi-transformed SDD skills use Pi-native graphify tools and `Agent`/`Plan` terminology. <!-- @impl: scripts/agent-seed-core.mjs::PI_SDD_COMPATIBILITY_NOTE --> <!-- @manual -->

**Constraints:**

- CI-monitoring launch, reporting, and non-blocking wait policy lives in [REQ-AGENT-068](#req-agent-068-independent-pi-ci-monitoring).
- `/sdd init` scaffolding lives in [REQ-AGENT-033](#req-agent-033-sdd-init-scaffolding-and-canonical-render); enrichment lives in [REQ-AGENT-034](#req-agent-034-sdd-init-enrichment-pass-with-graphify).
- Phase 7a / 7b verifier gates live in [REQ-AGENT-035](#req-agent-035-sdd-init-phase-7a-source-anchor-verifier-gate) and [REQ-AGENT-039](#req-agent-039-sdd-init-phase-7b-enumeration-coverage-verifier-gate).
- PR-boundary review lives in [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions); `/sdd clean` rescue lives in [REQ-AGENT-037](#req-agent-037-sdd-clean-rescue-and-autonomy-modes).

**Priority:** P1

**Dependencies:** [REQ-AGENT-005](#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers), [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-AGENT-007](#req-agent-007-multi-agent-adaptation-pipeline), [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify), [REQ-AGENT-025](#req-agent-025-post-clone-graph-triage)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-257: Native SDD dispatch and execution ownership

**Intent:** Native SDD commands enforce admission before dispatch and keep init and clean mutations and ordered enforcement in the root session.

**Applies To:** User

**Acceptance Criteria:**

1. The native `/sdd` command enforces command-file hard gates before workflow dispatch. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::sddRepoState --> <!-- @impl: preseed/agents/pi/extensions/sdd-helpers.ts::sddCommandDecision --> <!-- @manual -->
2. `/sdd init` and `/sdd clean` are root-session mutation workflows and do not dispatch PR-boundary reviewer agents. <!-- @impl: preseed/agents/pi/extensions/sdd-helpers.ts::sddWorkflowExecutionText --> <!-- @impl: preseed/agents/claude/commands/sdd.md::Execution ownership (binding) --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-021/REQ-AGENT-037: keeps SDD mutation workflows in the root session) -->
3. `/sdd init` and `/sdd clean` run required specification and documentation enforcement inline in that order. <!-- @impl: preseed/agents/pi/extensions/sdd-helpers.ts::rootSddExecution --> <!-- @impl: preseed/agents/claude/skills/sdd-clean/SKILL.md::Execution ownership (binding) --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-021/REQ-AGENT-037: keeps SDD mutation workflows in the root session) --> <!-- @manual: Invoke `/sdd init` in a clean fixture without `sdd/`, then `/sdd clean --auto` after introducing spec drift; confirm both remain in the root session, launch no PR reviewer, and execute specification enforcement before documentation enforcement. -->

**Constraints:**

- `/sdd init` phase gates remain under [REQ-AGENT-035](#req-agent-035-sdd-init-phase-7a-source-anchor-verifier-gate) and [REQ-AGENT-039](#req-agent-039-sdd-init-phase-7b-enumeration-coverage-verifier-gate).
- `/sdd clean` rescue modes and publication follow [REQ-AGENT-037](#req-agent-037-sdd-clean-rescue-and-autonomy-modes).

**Priority:** P1

**Dependencies:** [REQ-AGENT-021](#req-agent-021-pro-mode-sdd-workflow-preseed-and-tool-surface-portability)

**Verification:** Automated: [pi-review-scope.test.ts](../../src/__tests__/lib/pi-review-scope.test.ts); Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-022: Legacy-codebase Import Mode Discovery

**Intent:** Enterprises migrating a legacy codebase from manual development to autonomous agentic development need a transition path that converts un-extracted intent into a real spec. `/sdd init` Import Mode runs discovery against the full project history and produces two outputs from the same pass: official REQs for behavior clear from that surface, and a triage queue for everything unclear. The triage entry shape, transition gate, and Status semantics live in [REQ-AGENT-045](#req-agent-045-import-mode-triage-queue-and-transition-state), [REQ-AGENT-092](#req-agent-092-import-transition-review-suppression), and [REQ-AGENT-093](#req-agent-093-import-mode-tdd-status-assignment).

**Applies To:** User

**Acceptance Criteria:**

1. `/sdd init` Import Mode simultaneously emits domain requirements for anything clearly determinable from the full discovery surface and import-triage entries for anything unclear. <!-- @manual -->
2. The discovery surface during Import Mode is the full project history, not just source code. <!-- @manual -->
3. The agent pulls evidence from the working tree (README, configs, source, tests, inline comments, ADR-shaped files) and git history (commit messages on entry-point files, tag annotations). <!-- @manual -->
4. When a GitHub remote is detected, the agent additionally pulls pull requests with their review comments and inline threads, issues open and closed with their comments, release notes, and the wiki via the GitHub API. <!-- @manual -->
5. Discovery recursively follows supported same-repository links backward beyond one hop, each starting walk bounded to 20 link levels/500 unique artifacts; reached bounds record unvisited links in triage Context, never exhaustive discovery. Unsupported/external-repository links remain cited context, not traversal targets. <!-- @impl: preseed/agents/claude/skills/sdd-init/SKILL.md::sdd-init --> <!-- @manual -->
6. When the GitHub corpus is unreachable, the agent skips GitHub sources and proceeds with working-tree + git-log evidence only; a one-line notice naming the reason is printed before scaffolding and appended to the import changelog entry. <!-- @manual -->

**Constraints:**

- Use supported `gh` or GitHub API retrieval for PRs with reviews and inline threads, open and closed issues with comments, releases, commits, annotated tags, and wiki pages without requiring a fixed CLI sequence.
- AC6 governs inaccessible corpus data and the incomplete-corpus notice.

**Priority:** P1

**Dependencies:** [REQ-AGENT-021](#req-agent-021-pro-mode-sdd-workflow-preseed-and-tool-surface-portability)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-023: Knowledge-Graph Capability (Graphify)

**Intent:** Every container ships Graphify query capability as ambient infrastructure, while advanced sessions receive conditional routing and the explicit graph build and update workflow.

**Applies To:** Agent

**Acceptance Criteria:**

1. `graphifyy` installs in every container image with MCP, SQL, and PDF extras, pinned to one tracked version. <!-- @impl: Dockerfile::graphifyy --> <!-- @test: host/__tests__/graphify-image.test.js (REQ-AGENT-023 AC1: the compatibility wheel targets the same Graphify release as the image) --> <!-- @test: host/__tests__/graphify-image.test.js (REQ-AGENT-023 AC1: packaged Graphify distribution and CLI match the tracked version) --> <!-- @test: host/__tests__/graphify-image.test.js (REQ-AGENT-023 AC1: packaged MCP extra serves an offline graph over stdio) --> <!-- @test: host/__tests__/graphify-image.test.js (REQ-AGENT-023 AC1: packaged SQL extra extracts a table through Graphify) --> <!-- @test: host/__tests__/graphify-image.test.js (REQ-AGENT-023 AC1: packaged PDF extra extracts text and converts markup offline) -->
2. Claude receives the Graphify MCP server, while Pi receives native `graphify_query`/`graphify_path`/`graphify_explain` tools; both use the upstream engine. <!-- @impl: preseed/agents/claude/plugins/graphify/scripts/graphify-mcp-lazy.py::_load_active_context --> <!-- @impl: preseed/agents/pi/extensions/graphify-native.ts::graphify_query --> <!-- @test: host/__tests__/graphify-mcp-lazy.test.js (REQ-AGENT-023: AC2 preserves) --> <!-- @manual -->
3. Ambient query capability holds across all session modes. <!-- @impl: Dockerfile::graphifyy --> <!-- @manual -->
4. MCP startup and discovery leave graphs untouched; resolve graph context on each explicit tool call. <!-- @impl: preseed/agents/claude/plugins/graphify/scripts/graphify-mcp-lazy.py::_call_tool --> <!-- @test: host/__tests__/graphify-mcp-lazy.test.js (REQ-AGENT-023: initialize and discovery leave graphs untouched; MCP joins only the selected repo and canonical Vault on demand) -->
5. Claude and Pi full-semantic extraction scope each semantic-cache write to the files actually dispatched in the current uncached set, preventing a model-attributed out-of-scope node from replacing another file's complete cache entry. <!-- @impl: preseed/agents/claude/skills/graphify/references/extraction-spec.md::Step B3 - Collect, cache, and merge --> <!-- @impl: preseed/agents/pi/skills/graphify/references/build.md::Step 3 — merge chunks into Graphify semantic cache and local fragment --> <!-- @manual -->
6. Startup restores a missing Graphify command or a dangling command symlink, without replacing an existing resolvable destination. <!-- @impl: entrypoint.sh::ensure_graphify_cli_path --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-023: restores a missing Graphify CLI path without replacing an existing destination) -->
7. The image provides its pinned `uv` executable at `/usr/local/bin/uv` without requiring root’s private bin directory on PATH. <!-- @impl: Dockerfile::UV_VERSION --> <!-- @test: host/__tests__/graphify-image.test.js (REQ-AGENT-023 AC7: uv resolves to the pinned system executable without root-local PATH) -->

**Constraints:**

- The image uses upstream graphify without a fork; provider/office/video/Neo4j/local-backend extras are not installed.
- [REQ-AGENT-245](#req-agent-245-graphify-active-repository-and-fallback) owns active-repo and fallback selection; [REQ-AGENT-025](#req-agent-025-post-clone-graph-triage) owns clone boundaries.
- MCP and native queries are available in both modes; advanced workflows additionally support explicit graph builds and updates.
- Per-branch graphs are unsupported; users refresh after checkout.
- Existing graph refreshes use the bounded update wrapper, never bare `graphify update`.
- Pi AST build and refresh default to 600 seconds; `GRAPHIFY_BUILD_TIMEOUT` overrides that limit. <!-- @impl: preseed/agents/pi/scripts/safe-graphify-update.sh::GRAPHIFY_BUILD_TIMEOUT --> <!-- @impl: preseed/agents/pi/scripts/build-graphify-ast.sh::GRAPHIFY_BUILD_TIMEOUT --> <!-- @test: host/__tests__/safe-graphify-update.test.js (REQ-AGENT-023: ${name} defaults to the 600-second timeout CLI contract) --> <!-- @test: host/__tests__/safe-graphify-update.test.js (REQ-AGENT-023: ${name} terminates overdue work and propagates timeout failure) -->
- Pi first-build scripts own AST and architecture graph creation.
- Entrypoint mounts tmpfs `/dev/shm` for Graphify AST multiprocessing, memory capture, and vault extraction.

**Priority:** P1

**Dependencies:** [REQ-AGENT-001](#req-agent-001-support-multiple-ai-coding-agents), [REQ-AGENT-004](#req-agent-004-two-session-modes-standard-and-pro), [REQ-AGENT-005](#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers), [REQ-AGENT-008](#req-agent-008-preseed-deployed-to-container-on-start)

**Verification:** Automated: [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js), [graphify-mcp-lazy.test.js](../../host/__tests__/graphify-mcp-lazy.test.js), [safe-graphify-update.test.js](../../host/__tests__/safe-graphify-update.test.js), [graphify-image.test.js](../../host/__tests__/graphify-image.test.js); Manual: [Graphify workflow acceptance](../../documentation/lanes/preseed.md#graphify-workflow-acceptance)

**Status:** Implemented

---

### REQ-AGENT-245: Graphify active repository and fallback

**Intent:** Graphify selects a graph for the active checkout without assuming a graph or fresh signal exists.

**Applies To:** Agent

**Acceptance Criteria:**

1. Advanced mode tracks the active repository by walking up to the nearest Git checkout; a bare graph directory does not establish repository identity. Resolution understands command-local `cd ... &&` and `git -C ...` forms. <!-- @test: src/__tests__/lib/pi-vault-repository.test.ts (REQ-AGENT-245 AC1: git -C selects the command repository (%s)) --> <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::effectivePathForCommand --> <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::updateActiveRepoFromPath --> <!-- @test: host/__tests__/graphify-active-repo.test.js (graphify-active-repo.sh / REQ-VAULT-004 (unified global graph merges vault + active repos)) -->
2. Join the Vault and current checkout when both graphs exist. A Vault-local session stays Vault-only; a path hint cannot override the cwd checkout. <!-- @test: src/__tests__/lib/pi-vault-repository.test.ts (REQ-AGENT-245 AC2: a graphless known cwd repository rejects a foreign sentinel graph) --> <!-- @impl: preseed/agents/pi/extensions/graphify-helpers.ts::pickGraphSource --> <!-- @test: src/__tests__/lib/graphify-native.test.ts (pickGraphSource (REQ-AGENT-023)) --> <!-- @impl: preseed/agents/pi/extensions/graphify-native.ts::resolveGraph --> <!-- @test: src/__tests__/lib/pi-vault-repository.test.ts (keeps Vault descendants and aliases isolated from a live previous checkout) -->
3. Pi leaves graph data out of startup, ordinary tools and prompt assembly. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::before_agent_start --> <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::onToolEnd --> <!-- @test: src/__tests__/lib/pi-vault-repository.test.ts (REQ-AGENT-245: startup and ordinary tools leave graphs untouched until a query) -->

**Constraints:** Pi fails soft when no graph exists; this fallback never authorizes graph creation or refresh.

**Priority:** P1

**Dependencies:** [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify)

**Verification:** Automated: [graphify-active-repo.test.js](../../host/__tests__/graphify-active-repo.test.js), [graphify-native.test.ts](../../src/__tests__/lib/graphify-native.test.ts), [Pi on-demand routing](../../src/__tests__/lib/pi-vault-repository.test.ts)

**Status:** Implemented

---

### REQ-AGENT-024: Advanced-Session-Mode Graph-First Discipline

**Intent:** Graph access requires a deliberate request, never background inspection.

**Applies To:** Agent

**Acceptance Criteria:**

1. Advanced mode receives one compact Graphify query-routing rule. <!-- @impl: preseed/agents/claude/manifest.json::rules/graphify-routing.md --> <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
2. Use Graphify tools for requested graph queries, not as an automatic preflight for searches. <!-- @impl: preseed/agents/claude/rules/graphify-routing.md::Graphify routing --> <!-- @manual -->
3. Known-file edits, Git/CI state, and code changed during the current task skip Graphify. <!-- @impl: preseed/agents/claude/rules/graphify-routing.md::Graphify routing --> <!-- @manual -->
4. Current source outranks stale graph evidence. <!-- @impl: preseed/agents/claude/rules/graphify-routing.md::Graphify routing --> <!-- @manual -->
5. In advanced mode, Pi activates hidden native Graphify query tools through its existing `capability` tool. <!-- @impl: preseed/agents/claude/rules/graphify-routing.md::Graphify routing --> <!-- @manual -->

**Constraints:** No graph-availability probes or watchers accompany this rule.

**Priority:** P1

**Dependencies:** [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-205: Graphify build skill delivery

**Intent:** Advanced sessions receive portable Graphify build guidance without placing build mechanics in ambient query routing.

**Applies To:** Agent

**Acceptance Criteria:**

1. Advanced mode receives the Graphify skill for Claude Code, Codex, Antigravity/Gemini, OpenCode, and Pi through their supported skill paths. Copilot has no skill delivery path and receives no Graphify skill. <!-- @manual -->
2. The skill documents the safe build path for repositories with more than 2000 files. <!-- @manual -->
3. First-build guidance adds canonical ignore rules so regenerable outputs and working-tree intermediates stay uncommitted. <!-- @manual -->
4. First-build guidance adds the attribute rule that keeps the queryable graph under merge control. <!-- @manual -->

**Constraints:** Building or refreshing a graph requires explicit user authorization and the advanced skill workflow.

**Priority:** P1

**Dependencies:** [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify), [REQ-AGENT-024](#req-agent-024-advanced-session-mode-graph-first-discipline)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-127: Graph publication artifacts and optional labels

**Intent:** Graph publication keeps its durable artifacts available with or without optional community labels.

**Applies To:** Agent

**Acceptance Criteria:**

1. The default full-build publication includes the queryable graph, human-readable report, visual exploration page, generated callflow, and optional wiki tree. <!-- @impl: preseed/agents/pi/scripts/build-graphify-ast.sh::callflow.html --> <!-- @impl: preseed/agents/pi/scripts/build-graphify-architecture.sh::callflow.html --> <!-- @impl: preseed/agents/pi/scripts/local-graphify-labels.sh::graphify-out/graph.json --> <!-- @impl: preseed/agents/pi/skills/graphify/references/build.md::graphify-out/graph.json --> <!-- @manual -->
2. Community labels are published only when the user requests community naming. <!-- @manual -->
3. Skipping community labels never blocks graph publication. <!-- @impl: preseed/agents/pi/skills/graphify/references/build.md::graphify_labels --> <!-- @manual -->
4. A repository-specific persistence policy may omit regenerable HTML and callflow artifacts while retaining the queryable graph and report. <!-- @manual: Inspect the Codeflare repository graph outputs and ignore policy. -->
5. Claude and Pi safe AST refreshes retain graph and report without generating HTML by default, even when a visualization limit is inherited. Explicit `--html` requests rendering even on unchanged inputs. <!-- @impl: preseed/agents/claude/plugins/graphify/scripts/safe-graphify-update.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @impl: preseed/agents/pi/scripts/safe-graphify-update.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @test: host/__tests__/safe-graphify-update.test.js (REQ-AGENT-127: ${runtime} safe refresh requires explicit HTML opt-in) -->
6. On supporting Graphify versions, Claude and Pi label application retain isolated external imports in the report without rewriting the saved graph. <!-- @impl: preseed/agents/claude/plugins/graphify/scripts/local-graphify-labels.sh::prune_external_stubs --> <!-- @impl: preseed/agents/pi/scripts/local-graphify-labels.sh::prune_external_stubs --> <!-- @test: host/__tests__/query-graph.test.js (REQ-AGENT-127: ${runtime} label publication retains isolated external imports in the saved graph's report) -->

**Constraints:** Optional labels never replace the official graph artifacts.

**Priority:** P1

**Dependencies:** [REQ-AGENT-024](#req-agent-024-advanced-session-mode-graph-first-discipline), [REQ-AGENT-270](#req-agent-270-graphify-semantic-worker-handoff)

**Verification:** Automated: [safe-graphify-update.test.js](../../host/__tests__/safe-graphify-update.test.js), [query-graph.test.js](../../host/__tests__/query-graph.test.js); Manual: [Graphify workflow acceptance](../../documentation/lanes/preseed.md#graphify-workflow-acceptance)

**Status:** Implemented

---

### REQ-AGENT-128: Graph visualization node limits

**Intent:** Graph publication bounds visualization export work consistently across every owned publication path.

**Applies To:** Agent

**Acceptance Criteria:**

1. AST publication honors the configured visualization node limit. <!-- @impl: preseed/agents/pi/scripts/build-graphify-ast.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @manual -->
2. Architecture publication honors the configured visualization node limit. <!-- @impl: preseed/agents/pi/scripts/build-graphify-architecture.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @manual -->
3. Semantic-merge publication honors the configured visualization node limit. <!-- @impl: preseed/agents/pi/skills/graphify/references/build.md::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @manual -->
4. Label-apply publication honors the configured visualization node limit. <!-- @impl: preseed/agents/pi/scripts/local-graphify-labels.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @manual -->
5. An absent visualization node-limit setting defaults to `100000`. <!-- @impl: preseed/agents/pi/scripts/build-graphify-ast.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @impl: preseed/agents/pi/scripts/build-graphify-architecture.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @manual -->
6. Non-positive or non-integer visualization node limits reject HTML export. AST, architecture, and semantic-merge flows may already have published `graph.json` and `GRAPH_REPORT.md`; publication is not transactional across those artifacts. <!-- @impl: preseed/agents/pi/scripts/build-graphify-ast.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @impl: preseed/agents/pi/scripts/build-graphify-architecture.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @impl: preseed/agents/pi/scripts/local-graphify-labels.sh::GRAPHIFY_VIZ_NODE_LIMIT --> <!-- @manual -->

**Constraints:** Publication limits never remove the durable queryable graph.

**Priority:** P1

**Dependencies:** [REQ-AGENT-270](#req-agent-270-graphify-semantic-worker-handoff), [REQ-AGENT-127](#req-agent-127-graph-publication-artifacts-and-optional-labels)

**Verification:** Manual: [Graphify workflow acceptance](../../documentation/lanes/preseed.md#graphify-workflow-acceptance)

**Status:** Implemented

---

### REQ-AGENT-091: Advanced-session graph-first runtime reminders

**Intent:** Searches remain responsive without checking whether a graph exists.

**Applies To:** Agent

**Acceptance Criteria:**

1. Grep, Glob and context-mode calls run without graph probes or reminders. <!-- @impl: entrypoint.sh::graphify-active-repo.sh --> <!-- @test: host/__tests__/entrypoint-graphify-hooks.test.js (entrypoint graphify hooks (advanced session mode)) -->

**Constraints:**

- Query guidance stays in the static routing rule.
- A repository path hint never implies a graph query.

**Priority:** P1

**Dependencies:** [REQ-AGENT-024](#req-agent-024-advanced-session-mode-graph-first-discipline)

**Verification:** Automated: [entrypoint-graphify-hooks.test.js](../../host/__tests__/entrypoint-graphify-hooks.test.js)

**Status:** Implemented

---

### REQ-AGENT-025: Post-Clone Graph Triage

**Intent:** Repository cloning preserves transcript handover without prompting for graph work.

**Applies To:** Agent

**Acceptance Criteria:**

1. Real clone detection rejects quoted command text. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::shouldHandleClonePrompt --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-025 AC1: main Pi clone eligibility rejects quoted separators but keeps real clones) -->
2. Pi still signals a verified new checkout for transcript handover, without a Graphify follow-up. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::onToolEnd --> <!-- @test: src/__tests__/lib/pi-vault-repository.test.ts (REQ-AGENT-025: cloning preserves handover without graph triage (%s)) -->
3. Resolve the clone destination separately from any graph path. <!-- @impl: preseed/agents/pi/extensions/graphify-helpers.ts::cloneTargetPath --> <!-- @test: src/__tests__/lib/graphify-native.test.ts (REQ-AGENT-025 AC1: clone target parser uses executable commands) -->
4. A clone never triggers graph construction or inspection. <!-- @impl: preseed/agents/claude/plugins/graphify/scripts/graphify-active-repo.sh::graphify-active-cwd --> <!-- @test: host/__tests__/graphify-active-repo.test.js (REQ-VAULT-004 AC4: ordinary tools, clone and branch switches track only the checkout path) -->
5. Missing, stale and fresh graphs produce no clone-time notification. <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::onToolEnd --> <!-- @test: src/__tests__/lib/pi-vault-repository.test.ts (REQ-AGENT-025: cloning preserves handover without graph triage (%s)) -->
6. The bounded upstream-update wrapper runs only after the user chooses AST-only, and Full semantic build/refresh must pass through graphify skill detection plus post-detection count confirmation before semantic subagents dispatch. <!-- @manual -->
7. Failed and existing checkouts do not authorize a new handover or graph action. <!-- @impl: preseed/agents/pi/extensions/graphify-helpers.ts::isNewCloneCheckout --> <!-- @impl: preseed/agents/pi/extensions/codeflare-pi.ts::onToolEnd --> <!-- @test: src/__tests__/lib/graphify-native.test.ts (does not offer a parent checkout when a later successful shell step masks a nested clone failure) -->

**Constraints:**

- Only explicit requests authorize graph work.
- Semantic extraction still requires confirmation after detection.

**Priority:** P1

**Dependencies:** [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify), [REQ-AGENT-024](#req-agent-024-advanced-session-mode-graph-first-discipline)

**Verification:** Automated: [Pi clone boundary](../../src/__tests__/lib/pi-vault-repository.test.ts), [graphify-native.test.ts](../../src/__tests__/lib/graphify-native.test.ts), [entrypoint-graphify-hooks.test.js](../../host/__tests__/entrypoint-graphify-hooks.test.js); Manual: [Graphify workflow acceptance](../../documentation/lanes/preseed.md#graphify-workflow-acceptance)

**Status:** Implemented

---

### REQ-AGENT-026: Knowledge-Graph Persistence via Git

**Intent:** Graphify artifacts persist with the repository, not with the user, so contributors on a clone inherit the graph for free and Codeflare's R2 bisync does not carry per-repo graph data.

**Applies To:** User

**Acceptance Criteria:**

1. Repository graph artefacts are excluded from R2 sync, so they never round-trip through user-bucket storage. <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> <!-- @test: host/__tests__/entrypoint-rclone-filters.test.js (statically excludes ephemeral caches, repo graphify-out, and R2 secrets in both modes (REQ-STOR-004 AC6 / REQ-AGENT-026 AC1)) -->
2. No automatic Git driver runs Graphify on repository conflicts. <!-- @manual -->
3. Only on an explicit repository graph build or update, commit durable graph artifacts to that repository itself. <!-- @manual -->
4. Repository persistence grants no additional push permission. <!-- @manual -->
5. Resolve conflicting graph artifacts explicitly, without an automatic graph rewrite. <!-- @manual -->

**Constraints:**

- Preserve local ignore rules and respect repository-specific artifact policy.
- Repository-specific policy may omit regenerable HTML and callflow outputs.

**Priority:** P1

**Dependencies:** [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify)

**Verification:** Automated: [entrypoint-rclone-filters.test.js](../../host/__tests__/entrypoint-rclone-filters.test.js); Manual: [Graphify workflow acceptance](../../documentation/lanes/preseed.md#graphify-workflow-acceptance)

**Status:** Implemented

---

### REQ-AGENT-027: Context-Mode Interoperability

**Intent:** Explicit Graphify tools coexist with context-mode without adding search hooks.

**Applies To:** Agent

**Acceptance Criteria:**

1. Preseeded context-mode does not block ordinary Bash Graphify queries or updates or require a command-routing whitelist; the separate graph update authorization rules still apply. <!-- @manual -->
2. Context-mode search and batch operations do not invoke Graphify. <!-- @impl: entrypoint.sh::graphify-active-repo.sh --> <!-- @test: host/__tests__/entrypoint-graphify-hooks.test.js (entrypoint graphify hooks (advanced session mode)) -->

**Constraints:**

- Graphify must not depend on context-mode at runtime; `/graphify` extraction uses upstream graphify's subagent-chunking model; context-mode, when present, provides bonus per-subagent token routing via its existing `Read|Grep|Glob|Agent` PreToolUse matchers, but is not a precondition.

**Priority:** P2

**Dependencies:** [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify), [REQ-AGENT-024](#req-agent-024-advanced-session-mode-graph-first-discipline), [REQ-AGENT-091](#req-agent-091-advanced-session-graph-first-runtime-reminders)

**Verification:** Automated: [entrypoint-graphify-hooks.test.js](../../host/__tests__/entrypoint-graphify-hooks.test.js); Manual: [Graphify workflow acceptance](../../documentation/lanes/preseed.md#graphify-workflow-acceptance)

**Status:** Implemented

---

### REQ-AGENT-028: Deploy Credential Token-Creation UX

**Intent:** The default connection flow for GitHub and Cloudflare guides users through scope selection so they grant the smallest scope set that unlocks the features they need, without copy-pasting raw scope strings — the chosen tier flows into the OAuth `scope` parameter.

**Applies To:** User

**Acceptance Criteria:**

1. With custom scopes off, the GitHub connect card offers three scope tiers (Minimal, Recommended, Advanced) with Recommended pre-selected; the selection is sent to the server as the connect URL's `tier` query param. <!-- @impl: web-ui/src/components/OnboardingPage.tsx::OnboardingPage --> <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (shows the connect affordance (with the connect URL) for both providers when disconnected) --> <!-- @test: web-ui/src/__tests__/components/connect/OAuthConnectCard.test.tsx (offers the scope tiers as a segmented control + subtitle, encodes the selected tier into the connect URL, and routes changes / REQ-AGENT-028) -->
2. With custom scopes off, the Cloudflare connect card offers the same three-tier selector with Recommended pre-selected, sent the same way. <!-- @impl: web-ui/src/components/settings/DeployKeysSection.tsx::DeployKeysSection --> <!-- @impl: web-ui/src/components/OnboardingPage.tsx::OnboardingPage --> <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx (requires a user Connect even with a configured client and carries each selected scope tier to OAuth) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (shows the connect affordance (with the connect URL) for both providers when disconnected) --> <!-- @test: web-ui/src/__tests__/components/connect/OAuthConnectCard.test.tsx (offers the scope tiers as a segmented control + subtitle, encodes the selected tier into the connect URL, and routes changes / REQ-AGENT-028) -->
3. With custom scopes off, the server maps the requested tier to the OAuth `scope` parameter from a backend scope catalog (the catalog never leaves the server); higher tiers are supersets of lower tiers, and all Cloudflare tiers include `offline_access`. <!-- @impl: src/lib/oauth-scopes.ts::githubScopeForTier --> <!-- @impl: src/lib/oauth-scopes.ts::cloudflareScopeForTier --> <!-- @test: src/__tests__/lib/oauth-scopes.test.ts (githubScopeForTier) --> <!-- @test: src/__tests__/lib/oauth-scopes.test.ts (always requests offline_access and escalates capability with tier) --> <!-- @test: src/__tests__/lib/oauth-scopes.test.ts (normalizeScopeTier) -->
4. With custom scopes off, Cloudflare Re-authorize in Settings and Retry authorization for a saved Guided Setup connection offer the same three tiers with no preselection; Continue requires an explicit choice and starts OAuth without disconnecting. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx (REQ-AGENT-018 AC5 / REQ-AGENT-028 AC4: re-authorizes only with a newly chosen permission tier and without disconnecting) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (retries OAuth %s with a saved Guided Setup grant only after explicit tier selection) -->
5. Cancel in either flow leaves the current connection unchanged. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx (REQ-AGENT-018 AC5 / REQ-AGENT-028 AC4: re-authorizes only with a newly chosen permission tier and without disconnecting) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (retries OAuth %s with a saved Guided Setup grant only after explicit tier selection) -->
6. Guided Setup and Settings expose Cloudflare connection without an advanced-session entitlement. <!-- @impl: web-ui/src/components/OnboardingPage.tsx::OnboardingPage --> <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (shows the connect affordance (with the connect URL) for both providers when disconnected) --> <!-- @test: web-ui/src/__tests__/components/SettingsPanel.test.tsx (offers Cloudflare without GitHub in %s session mode) -->
7. With custom scopes enabled, Connect and Cloudflare Settings Re-authorize skip the tier picker. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @impl: web-ui/src/components/github/ConnectCard.tsx::ConnectCard --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (REQ-SETUP-030: opens OAuth directly without tier inputs when custom scopes are enabled) --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (REQ-SETUP-030: connects directly from the GitHub panel when custom scopes are enabled) --> <!-- @test: web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx (REQ-SETUP-030: reauthorizes with custom scopes without a picker or disconnect) -->

**Constraints:**

- The client sends only the tier name (untrusted, normalized server-side to a known tier; default `recommended`); the concrete scope strings are defined once, server-side ([REQ-GITHUB-317](github.md#req-github-317-additive-github-connection-and-scope-contract) AC4, [REQ-AGENT-064](#req-agent-064-connect-to-cloudflare-via-oauth)).
- A GitHub App's permissions are fixed at registration; the tier affects only the OAuth-App path. [REQ-SETUP-030](setup.md#req-setup-030-custom-integration-oauth-scopes) governs administrator-configured overrides.

**Priority:** P1

**Dependencies:** [REQ-AGENT-018](#req-agent-018-push--deploy-credential-management-ui), [REQ-GITHUB-007](github.md#req-github-007-broaden-the-panel-gate-beyond-enterprise), [REQ-AGENT-064](#req-agent-064-connect-to-cloudflare-via-oauth)

**Verification:** Automated: [token-scopes.test.ts](../../web-ui/src/__tests__/lib/token-scopes.test.ts), [OAuthConnectCard.test.tsx](../../web-ui/src/__tests__/components/connect/OAuthConnectCard.test.tsx), [DeployKeysSection.test.tsx](../../web-ui/src/__tests__/components/settings/DeployKeysSection.test.tsx), [OnboardingPage.test.tsx](../../web-ui/src/__tests__/components/OnboardingPage.test.tsx), [SettingsPanel.test.tsx](../../web-ui/src/__tests__/components/SettingsPanel.test.tsx), [oauth-scopes.test.ts](../../src/__tests__/lib/oauth-scopes.test.ts)

**Status:** Implemented

---

### REQ-AGENT-029: Deploy Credential Propagation to Container

**Intent:** Stored deploy credentials must reach the container as environment variables and be consumed by git, wrangler, and the Cloudflare API auto-fetch step, so the in-container agent can push code and deploy without re-authentication.

**Applies To:** User

**Acceptance Criteria:**

1. Startup supplies deploy credentials through environment variables; [REQ-GITHUB-006](github.md#req-github-006-other-mode-container-transport) governs deferred GitHub OAuth resolution and Enterprise placeholders. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (buildEnvVars (REQ-SESSION-016 AC3) / REQ-MEM-010 AC4 (USER_TIMEZONE feeds capture pipeline)) -->
2. Credentials are sent as explicit `null` when absent (not omitted) so revocation propagates on session restart. <!-- @impl: src/routes/container/lifecycle-init.ts::buildSetBucketNameBody --> <!-- @impl: src/container/container-env.ts::applyPrefsOnRestart --> <!-- @test: src/__tests__/routes/container-lifecycle-helpers.test.ts (DEEP-20-002: sends newly absent deploy credentials as explicit null on restart) -->
3. When a GitHub credential is present, the container configures git for authenticated HTTPS access. <!-- @test: host/__tests__/entrypoint-credentials.test.js (does NOT configure git credential.helper when GH_TOKEN is unset (REQ-AGENT-029 AC3: guard)) --> <!-- @manual -->
4. Startup never exports retired OpenAI or Gemini credentials from stale state under bare or Codeflare-prefixed names, including in Enterprise. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (does not expose provider credentials from stale state (enterprise=%s)) -->

**Constraints:**

- Full Copilot support requires the Advanced tier (see [REQ-AGENT-028](#req-agent-028-deploy-credential-token-creation-ux)).
- Direct Cloudflare account selection follows [REQ-AGENT-010](#req-agent-010-deploy-credential-storage-github-pat-cf-api-token) AC5–6, not OAuth selection.

**Priority:** P1

**Dependencies:** [REQ-AGENT-010](#req-agent-010-deploy-credential-storage-github-pat-cf-api-token)

**Verification:** Automated: [entrypoint-credentials.test.js](../../host/__tests__/entrypoint-credentials.test.js), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts), [container-lifecycle-helpers.test.ts](../../src/__tests__/routes/container-lifecycle-helpers.test.ts); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-240: Selected Cloudflare OAuth account startup hint

**Intent:** Ordinary owner sessions receive a selected Cloudflare management account at startup without changing credential authority or Browser Run configuration.

**Applies To:** User

**Acceptance Criteria:**

1. Ordinary owner sessions receive a non-secret startup hint only from their original stored OAuth connection with an access token and valid selected 32-hex ID. PAT, disconnected, unselected, or malformed connections yield no hint; administrator Browser Run, deployment, and R2 IDs never substitute. <!-- @impl: src/routes/container/lifecycle.ts::app --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (REQ-AGENT-029: selected OAuth account startup snapshot) -->
2. The configuration boundary validates the optional nullable account hint, accepting an omitted field, explicit null, or a valid 32-hex account ID. <!-- @impl: src/lib/container-config-schema.ts::SetBucketNameBodySchema --> <!-- @impl: src/container/container-router.ts::handleSetBucketName --> <!-- @test: src/__tests__/lib/container-config-schema.test.ts (REQ-AGENT-029: selected OAuth account transport boundary) --> <!-- @test: src/__tests__/container/container-router.test.ts (REQ-AGENT-029: selected OAuth account HTTP receiver) -->
3. Authoritative starts and restarts send the current account hint or explicit null. <!-- @impl: src/routes/container/lifecycle-init.ts::buildSetBucketNameBody --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (REQ-AGENT-029: selected OAuth account startup snapshot) --> <!-- @test: src/__tests__/routes/container-lifecycle-helpers.test.ts (REQ-AGENT-029: restart snapshots replace B with C then send explicit null for a removed selection) --> <!-- @test: src/__tests__/routes/container-lifecycle-helpers.test.ts (REQ-AGENT-029: an old caller without OAuth metadata sends an authoritative clear for stored bucket %s) -->
4. A supplied valid account replaces the transient hint, explicit null clears it, and omission in a partial update preserves it without inventing a selection for older senders or fresh instances. <!-- @impl: src/container/container-env.ts::applyPrefsOnRestart --> <!-- @impl: src/container/container-router.ts::handleSetBucketName --> <!-- @impl: src/container/container-lifecycle.ts::clearOperationalMemory --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-AGENT-029: independent selected OAuth account environment) --> <!-- @test: src/__tests__/container/container-router.test.ts (REQ-AGENT-029: selected OAuth account HTTP receiver) --> <!-- @test: src/__tests__/container/lifecycle.test.ts (REQ-AGENT-029 AC6: completed authorized %s followed by legacy reuse does not re-emit an old OAuth account) -->
5. Eligible OAuth sessions receive the hint outside Enterprise and without Browser Run configuration. The hint does not change Browser Run account or token settings or credential routing. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-AGENT-029: independent selected OAuth account environment) -->
6. Restricted Operator environments omit the hint. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/container/container-env.test.ts (REQ-AGENT-029: independent selected OAuth account environment) -->
7. Delivered guidance separates Browser Run from the owner's OAuth management account and treats the potentially stale hint as metadata, not authorization. It preserves explicit user targets, directs managed account discovery when needed, and limits the Wrangler account override to one command. <!-- @impl: preseed/agents/claude/skills/deploy-credentials/SKILL.md::Cloudflare account purpose --> <!-- @manual -->

**Constraints:** The hint contains no credential or refresh token, grants no permission, adds no persistence or migration, and is not refreshed into existing shells.

**Priority:** P1

**Dependencies:** [REQ-AGENT-029](#req-agent-029-deploy-credential-propagation-to-container)

**Verification:** Automated: [container-r2-start.test.ts](../../src/__tests__/routes/container-r2-start.test.ts), [container-lifecycle-helpers.test.ts](../../src/__tests__/routes/container-lifecycle-helpers.test.ts), [container-config-schema.test.ts](../../src/__tests__/lib/container-config-schema.test.ts), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts), [container-router.test.ts](../../src/__tests__/container/container-router.test.ts), [lifecycle.test.ts](../../src/__tests__/container/lifecycle.test.ts); Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-030: Multi-Agent Format Transforms

**Intent:** Each non-Claude agent has its own config-file conventions (frontmatter shape, model-field presence, path layout, file extensions). The generator must apply the right per-agent transform so the adapted config is valid for the consumer.

**Applies To:** User

**Acceptance Criteria:**

1. Agent definitions use each target’s correct frontmatter format: tool permissions use a record for OpenCode and arrays or comma-separated names where required by the target schema. <!-- @impl: scripts/agent-seed-core.mjs::adaptAgentFrontmatter --> <!-- @manual -->
2. `model` field is removed from frontmatter for non-CC agents where the target runtime resolves model selection independently. <!-- @impl: scripts/agent-seed-core.mjs::adaptAgentFrontmatter --> <!-- @manual -->
3. Path references use target-specific configuration locations, including Pi's native subagent location. <!-- @impl: scripts/agent-seed-core.mjs::adaptPaths --> <!-- @manual -->
4. File extensions match each supported agent's conventions. <!-- @manual -->
5. Pi subagent transforms emit supported tool and prompt-mode metadata, including background defaults for extraction and Pi-native names for context tools. Context inheritance follows the native invocation contract; the emitted `extensions` field does not control skill or extension inheritance. <!-- @impl: scripts/agent-seed-core.mjs::prompt_mode: replace --> <!-- @manual -->

**Constraints:**

- Format transforms are derived from each agent's documented config schema; missing schema means the agent is unsupported, not silently passed through.

**Priority:** P1

**Dependencies:** [REQ-AGENT-007](#req-agent-007-multi-agent-adaptation-pipeline)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-032: Starter Documentation Manually Recreatable from Settings

**Intent:** Users must be able to reset the starter "getting-started" docs to the platform defaults at any time, in case they deleted them while exploring or want to see updates that shipped after their original session.

**Applies To:** User

**Acceptance Criteria:**

1. The "Recreate Docs & Examples" button requests recreation of the starter documentation. <!-- @impl: web-ui/src/components/settings/SessionSection.tsx::SessionSection --> <!-- @impl: src/routes/storage/seed.ts::app --> <!-- @test: src/__tests__/routes/storage-seed.test.ts (Storage Seed Routes / REQ-AGENT-032 (starter docs manually recreatable)) -->
2. After successful reseeding, later stats reads for the user's bucket do not reuse pre-seed cached totals. <!-- @test: src/__tests__/routes/storage-seed.test.ts (invalidates storage-stats KV cache after successful getting-started seed) --> <!-- @manual -->

**Constraints:**

- The starter docs are the welcome / getting-started pages; user-authored documentation under other paths is never touched.
- Starter recreation uses the rate limit in [REQ-SEC-019](security.md#req-sec-019-per-endpoint-rate-limit-policy) AC6.

**Priority:** P1

**Dependencies:** [REQ-STOR-009](storage.md#req-stor-009-getting-started-docs-auto-seeded-on-first-session)

**Verification:** Automated: [storage-seed.test.ts](../../src/__tests__/routes/storage-seed.test.ts); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-033: `/sdd init` Scaffolding and Canonical Render

**Intent:** `/sdd init` must bootstrap a working spec in a single coherent flow whether the project is greenfield or import-mode, with every drafted REQ rendered in the canonical shape and the supporting scaffold (lockfile, review queue file) created in the same pass.

**Applies To:** User

**Acceptance Criteria:**

1. `/sdd init` scaffolds a new specification directory from templates for greenfield projects. <!-- @manual -->
2. In import mode, `/sdd init` derives a spec from existing source code rather than scaffolding from templates. <!-- @manual -->
3. `/sdd init` asks for a missing vision, selects the specification flavour and gathers Custom options when needed, then presents one complete draft for review. Requested edits stay in the draft until the user accepts. <!-- @manual -->
4. Every REQ written by `/sdd init` renders in the canonical shape: ACs numbered (`1.`, `2.`, `3.`), each labeled field on its own line with blank-line separators between trailing fields, and `**Constraints:**` + `**Dependencies:**` always present. <!-- @manual -->
5. `/sdd init` pre-creates the verification queue at scaffold time with the placeholder `_Awaiting first finding._`; afterward the layout-resolved queue accumulates findings from spec-reviewer, `/sdd clean`, or `/sdd init` Import-Mode triage. <!-- @manual -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-021](#req-agent-021-pro-mode-sdd-workflow-preseed-and-tool-surface-portability)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-252: SDD bootstrap dependency resolution

**Intent:** A bootstrap package scaffold resolves compatible dependency versions without permitting installation or build execution.

**Applies To:** User

**Acceptance Criteria:**

1. Generated package manifests resolve top-level versions from the ecosystem registry; the Cloudflare Workers toolchain resolves as one pinned cohort. <!-- @manual -->
2. Lockfile generation during `/sdd init` is a scoped carveout to the no-local-builds rule (resolution only, with `--ignore-scripts` on npm; no installs, tests, or builds). <!-- @manual -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-033](#req-agent-033-sdd-init-scaffolding-and-canonical-render)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-034: `/sdd init` Enrichment Pass with Graphify

**Intent:** Enrich accepted drafts with cross-links, founding decisions and glossary terms from the draft and source, using graph evidence only on request.

**Applies To:** User

**Acceptance Criteria:**

1. After full-draft acceptance and before writing files, one pass enriches cross-links, founding decisions and the glossary without additional prompts. <!-- @manual -->
2. The cross-link sub-pass adds every REQ that references another REQ concept by name to the parent's `Dependencies:` as a linked `REQ-X-NNN` heading anchor. <!-- @manual -->
3. The ADR-seed sub-pass writes 3-8 founding technology-choice ADRs with an index and per-decision sections. <!-- @manual -->
4. The glossary-seed sub-pass gives every product noun, vendor name, and protocol mentioned in any REQ Intent or AC body a one-line definition in the specification glossary. <!-- @manual -->
5. Use graph paths for enrichment only if Graphify was explicitly requested. <!-- @manual -->
6. Otherwise use the draft-based heuristic without prompting for a graph build. <!-- @manual -->
7. Graphify MCP tools are tool-agnostic across Bash and context-mode surfaces; the enrichment-pass contract is identical regardless of which tool surface is active. <!-- @manual -->

**Constraints:**

- The `changes.md` notice records materially reduced backlink density from graphless enrichment at init.

**Priority:** P1

**Dependencies:** [REQ-AGENT-033](#req-agent-033-sdd-init-scaffolding-and-canonical-render), [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify), [REQ-AGENT-025](#req-agent-025-post-clone-graph-triage)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-035: `/sdd init` Phase 7a Source-Anchor Verifier Gate

**Intent:** `/sdd init` must not declare success on a spec that contains unanchored claims. A programmatic source-anchor verifier runs before iterate-to-clean so every `<!-- @impl -->` claim is proven against the source tree, closing the "agent wrote what isn't there" half of the Validation-Equals-Generation gap. Phase 7b (enumeration coverage) is split into [REQ-AGENT-039](#req-agent-039-sdd-init-phase-7b-enumeration-coverage-verifier-gate).

**Applies To:** User

**Acceptance Criteria:**

1. `/sdd init` runs Phase 7a as a CRITICAL non-skippable gate BEFORE invoking `spec-enforce` and `doc-enforce`. <!-- @manual -->
2. The verifier resolves every spec and documentation source anchor on disk, checks symbols and local literal values, and counts malformed anchors and unreadable files. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/verify-source-anchors.py::main --> <!-- @manual -->
3. The verifier emits a machine-readable JSON report containing counts of parsed, resolved, orphaned, drifted, malformed, and unreadable anchors, plus per-entry failure details and an exit-code field, written to a Phase-7a evidence file the commit body can reference. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/verify-source-anchors.py::main --> <!-- @manual -->
4. The `[sdd-init]` commit body MUST include the verbatim summary line `Phase 7a verifier: parsed=N resolved=N orphaned=N drifted=N malformed=N unreadable=N exit_code=0|1`. <!-- @manual -->
5. A non-zero verifier exit code blocks the commit until every failure is fixed in source or escalated to the live verification queue. <!-- @manual -->
6. Substitute checks, self-attestation, partial coverage, inverted ordering, tooling bypass, or missing verifier evidence are CRITICAL failures. <!-- @manual -->
7. During `/sdd init`, downstream CQ-SOURCE (`spec-enforce-truth`) and Pass 15 (`doc-enforce-truth`) consume Phase 7a's JSON rather than re-deriving anchor resolution. Outside initialization, both perform their source-truth checks inline. <!-- @manual -->

**Constraints:**

- The verifier is a programmatic Python script shipping with the `sdd-init` skill; agent self-attestation MUST NOT be substituted for the verifier output.

**Priority:** P1

**Dependencies:** [REQ-AGENT-033](#req-agent-033-sdd-init-scaffolding-and-canonical-render), [REQ-AGENT-034](#req-agent-034-sdd-init-enrichment-pass-with-graphify)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-036: PR-Boundary Review Trigger Conditions

**Intent:** Pi evaluates authoritative review state only after a successful delivery or clone boundary in the root session and launches only for an unacknowledged exact head of the checked-out branch's open protected-base PR.

**Applies To:** User

**Acceptance Criteria:**

1. Successful executable push, PR-create, and clone boundaries request one authoritative branch-state evaluation. Pi accepts standalone REST creation or, outside Enterprise mode, the [documented Bash forms](../../documentation/lanes/preseed.md#pi-rest-pr-creation) only with an attributable receipt for the exact PR. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful push) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful PR creation without requiring UI) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (qualifies gh api %s %s only with exact creation evidence (%s)) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (uses only matching REST creation receipts in Enterprise (%s, %s)) --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::createdRestPrTarget --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (does not launch local Review for unattributed REST evidence: %s) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (does not stage remote Review for unattributed REST evidence: %s) --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (does not dispatch unattributed REST evidence to either Review owner) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (keeps the local PR creation pipeline inert in Enterprise mode) -->
2. Evaluation resolves the checked-out branch and local full `HEAD`, then queries that branch's PR without deriving refs from command arguments. Stale discovery cannot replace local identity. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::queryBranch --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::selectOperatorReviewApplicability --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-AGENT-036: stale GraphQL discovery cannot replace the pushed local head) --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-AGENT-036: matching stale remote views cannot authorize a different local head) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (rejects delivery commands targeting another branch, PR, or repository) -->
3. Review launches only when the PR is open, targets `main`, `master`, or `develop`, names the checked-out branch, and reports local `HEAD` as its exact head. A changed checkout invalidates an in-flight selection. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::selectOperatorReviewApplicability --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-AGENT-036: checkout ${name} change during lookup discards selection) --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-AGENT-036: discovery for a different branch cannot select this checkout) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (fails closed for child sessions, GitHub outages, closed PRs, and detached HEAD) -->
4. Failed commands other than bounded ambiguous `gh pr create` reconciliation, quoted examples, absent PRs, detached HEAD, ineligible checkouts, unsynchronized remote heads, and acknowledged heads request no work. The Enterprise selector also treats failed tool results as inert instead of reporting a new unavailable boundary. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-AGENT-036: ${name} from ${command} creates no review boundary) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (fails closed for child sessions, GitHub outages, and unrelated pushes) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (fails closed for child sessions, GitHub outages, closed PRs, and detached HEAD) -->
5. Root and nested SDD layouts suppress review only while transition is true and the layout-resolved import-triage queue contains an open item; ordinary review queues never suspend transition review. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::isReviewTransitionSuspended --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-092/REQ-AGENT-047: suspends root and nested SDD layouts only during an open transition) -->
6. Passive lifecycle and child sessions cannot start or complete review. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (fails closed for child sessions, GitHub outages, and unrelated pushes) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (fails closed for child sessions, GitHub outages, closed PRs, and detached HEAD) -->
7. Each candidate remains paired with its executable shell segment and resolved repository. Pinned delivery requires the PR response to verify its host and base repository, and the destination to match the authoritative head repository, including forks. <!-- @test: src/__tests__/lib/review-enforcement.test.ts (recovers pinned push CI only with a matching PR head repository (%s)) --> <!-- @impl: preseed/agents/pi/extensions/active-repo-memory.ts::shellInvocations --> <!-- @impl: preseed/agents/pi/extensions/active-repo-memory.ts::resolveShellInvocationRepo --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (rejects delivery commands targeting another branch, PR, or repository) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (resolves a successful clone destination before repository lookup) --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::attributableReviewInvocation --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (launches Review for a successful push before an unattributable REST receipt) -->


**Constraints:**

- A compound REST creation needs a receipt from the final POST, including its creation head and base. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::compoundRestPrCommand --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::restPrReceipt --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview -->
- Preflight records the prior PR number if present. A verified creation must have a higher number; unverified delivery neither launches nor requests consent. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-AGENT-036: compound PR creation used by #1617 (${scenario})) -->
- Command parsing only detects candidates as defined by [REQ-AGENT-063](#req-agent-063-pr-boundary-candidate-detection).
- Local Pi Review’s Bash pipeline requires a quoted heredoc feeding `jq`, the fixed four-field POST projection, and a receipt whose head and base match the verified PR. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewRestBodyPipeline --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (launches exact PR Review through the selector for a jq request-body pipeline) --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::matchesCreatedPr --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (does not launch Review for a pipeline receipt with a stale %s) -->
- A valid pipeline receipt for the exact checkout, PR and base can qualify from the same delivery after bounded GitHub head rechecks; an unresolved mismatch stays inert. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (retries a lagging GitHub head for an exact pipeline receipt) -->
- Authoritative branch and PR state determine eligibility.
- An unrelated REST creation leaves the active remote Review running. <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (preserves active remote Review on REST selection %s) -->
- A verified REST candidate gets an unavailable notice only if the checkout still matches; the notice leaves the active remote round running. <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (trusts only a parent-verified exact PR selection, and treats broken/ambiguous response as unavailable) --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (preserves active remote Review on REST selection %s) -->
- Background clone submissions, failed transitions and ineligible transitions emit no boundary or warning. Confirmed absence of an open protected-base PR remains silent even if enrollment is unavailable. <!-- @impl: preseed/agents/pi/extensions/active-repo-memory.ts::commandInvocations --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-OPERATOR-053 AC3: ${name} does not expose a Review boundary) --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-OPERATOR-053 AC3: unavailable enrollment with ${name} warns only for an unresolved boundary) --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-OPERATOR-053 AC3: default sessions do not warn or start either Review path) -->
- Boundary review is disabled unless the checked-out repository contains `sdd/README.md`. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::reviewEnabled --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::sdd/README.md --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (ignores protected-base delivery in a repository without SDD) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (ignores protected-base delivery in a repository without SDD) -->
- Draft protected-base PRs remain eligible.
- After a qualifying push, PR creation, or PR reopen, the root ends its turn without another tool call, leaving plan emission to boundary review; non-qualifying transitions continue normally. <!-- @impl: preseed/agents/pi/rules/git-workflow.md::Review exposure --> <!-- @impl: preseed/agents/claude/rules/git-workflow.md::Review exposure --> <!-- @manual -->
- Only verified delivery failure or a stuck, settled review with no eligible replacement permits root to push one empty commit to the same clean, exact remote PR branch.
- Exact-marker silence, inert events, uncertainty and conflicting review work or consent on any head preclude recovery.
- End the turn for the normal launcher; never repeat recovery or create an empty Remediation commit. <!-- @impl: preseed/agents/pi/rules/git-workflow.md::One current round --> <!-- @manual: documentation/lanes/troubleshooting.md#resetting-review-spawn-checkpoints -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-021](#req-agent-021-pro-mode-sdd-workflow-preseed-and-tool-surface-portability), [REQ-AGENT-063](#req-agent-063-pr-boundary-candidate-detection), [REQ-AGENT-168](#req-agent-168-review-boundary-classification)

**Verification:** Automated: [operator-review-selection.test.mjs](../../preseed/agents/pi/test/operator-review-selection.test.mjs), [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts), [operator-review-remote.test.ts](../../src/__tests__/lib/operator-review-remote.test.ts), [operator-review-selector.test.ts](../../src/__tests__/lib/operator-review-selector.test.ts); Manual: [one-shot recovery](../../documentation/lanes/troubleshooting.md#resetting-review-spawn-checkpoints)

**Status:** Implemented

---

### REQ-AGENT-037: `/sdd clean` Rescue and Autonomy Modes

**Intent:** Three autonomy modes (interactive, auto, unleashed) give the user a knob between hand-holding and walk-away autopilot, and the `/sdd clean` rescue pass restores rotted specs to canonical shape without overwriting intent. Review-agent discipline enforcement (the content-quality passes each review agent applies) lives in [REQ-AGENT-044](#req-agent-044-review-agent-discipline-enforcement).

**Applies To:** User

**Acceptance Criteria:**

1. Three autonomy modes (`interactive`, `auto`, `unleashed`) are selectable through the layout-resolved specification configuration. <!-- @manual: On disposable current branches, exercise `--auto` and `--unleashed`; confirm the root applies repairs in specification-then-documentation order and pushes the checked-out branch without creating a branch or PR. -->
2. `interactive` and `auto` modes apply fixes on the current branch (auto silently, interactive after confirmation). <!-- @manual -->
3. `unleashed` mode applies SAFE + RISKY + JUDGMENT fixes on the current branch via per-category `[sdd-clean]` commits and uses conservative JUDGMENT auto-resolution that never overwrites intent. <!-- @manual -->
4. `unleashed` refuses when `enforce_tdd: false`; users must enable TDD or use `auto`. It creates no branch or PR, and per-category commits remain independently revertible. <!-- @manual -->
5. `/sdd clean` preserves unresolved contractual meaning and status, records the precise conflict, and resolves it only through applicable authority. Trimming preserves intent and criteria; Out of Scope retains only never-built ideas under the deletion/successor rule. <!-- @manual -->
6. A successful `auto` or `unleashed` cleanup leaves its resulting commits on the checked-out remote branch. <!-- @impl: preseed/agents/pi/extensions/sdd-helpers.ts::rootSddExecution --> <!-- @impl: preseed/agents/claude/skills/sdd-clean/SKILL.md::Execution ownership (binding) --> <!-- @manual -->
7. Specification repair completes before documentation repair. <!-- @impl: preseed/agents/pi/extensions/sdd-helpers.ts::rootSddExecution --> <!-- @impl: preseed/agents/claude/skills/sdd-clean/SKILL.md::Execution ownership (binding) --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-021/REQ-AGENT-037: keeps SDD mutation workflows in the root session) -->

**Constraints:**

- Status semantics, `Deprecated` requirements, the spec-discipline enforcement layer, and the `enforce_tdd` test-coverage rule follow `rules/spec-discipline.md`.
- Inline repair invokes `spec-enforce` before `doc-enforce`; report-only reviewers never own mutations or Git operations.
- Independent preparation stays parallel while useful work remains; the root validates each completed handoff before applying it or closing findings.

**Priority:** P1

**Dependencies:** [REQ-AGENT-257](#req-agent-257-native-sdd-dispatch-and-execution-ownership), [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions)

**Verification:** Automated: [pi-review-scope.test.ts](../../src/__tests__/lib/pi-review-scope.test.ts); Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-038: Resume Mode Drain Workflow

**Intent:** Re-invoking `/sdd init` on a transitioning project enters Resume Mode, which surfaces open triage items one at a time, refreshes their Context, accepts one of five decisions, and commits each decision so the user can drain the queue at their own pace. When the last item closes, the project exits SDD transition.

**Applies To:** User

**Acceptance Criteria:**

1. Re-invoking `/sdd init` on a project with an existing specification directory and at least one open import-triage item enters Resume Mode. <!-- @manual -->
2. The user chooses one of five decisions per item (`accept`, `correct`, `lost`, `skip`, `quit`); per-decision semantics are enumerated in Constraints. <!-- @manual -->
3. Only `accept` and `correct` promote behavior; `skip` and `lost` add no behavior, while `lost` may add a transition-gap Note. <!-- @manual -->
4. Each resolved decision is its own commit with exactly one accepted subject: `[sdd-init] resolve TRIAGE-{NNN}` for `accept` or `correct`, and `[sdd-init] mark lost TRIAGE-{NNN}` for `lost`. <!-- @impl: preseed/agents/claude/skills/sdd-init/SKILL.md::Resume Mode — picking up where you left off --> <!-- @manual -->
5. Resume Mode entry refuses to start when the working tree has uncommitted changes and is always interactive regardless of the configured autonomy mode. <!-- @manual -->
6. Queue-drain closure mechanics are specified in [REQ-AGENT-047](#req-agent-047-resume-mode-closure-and-review-pipeline-gate). <!-- @manual -->

**Constraints:**

- Resume Mode is interactive only; `mode: auto` and `mode: unleashed` are suspended for the duration of the drain.
- AC2 `accept`: use the recommendation as-is and fold into the relevant REQ.
- AC2 `correct`: free-form prose describing what the thing is for and how it works; agent folds purpose into REQ Intent and behavior into AC bullets.
- AC2 `lost`: record the gap with a one-line Reason; the related REQ (if any) gets a `Notes: intent lost during SDD transition - see TRIAGE-{NNN}` annotation; nothing is fabricated into the spec.
- AC2 `skip`: leave Status: open, write nothing to the spec, advance to next.
- AC2 `quit`: commit progress and exit.

**Priority:** P1

**Dependencies:** [REQ-AGENT-022](#req-agent-022-legacy-codebase-import-mode-discovery)

**Verification:** Manual: [Interactive triage and closure](../../preseed/agents/claude/skills/sdd-init/SKILL.md#resume-mode--picking-up-where-you-left-off)

**Status:** Implemented

---

### REQ-AGENT-039: `/sdd init` Phase 7b Enumeration-Coverage Verifier Gate

**Intent:** Phase 7a verifies that every claim the agent wrote is anchored; Phase 7b closes the second half of the Validation-Equals-Generation gap by verifying the agent did not silently drop entire source files from the enumeration. The verifier runs after Phase 7a and before iterate-to-clean so unenumerated load-bearing source surfaces as a CRITICAL gate failure rather than a silent omission.

**Applies To:** User

**Acceptance Criteria:**

1. `/sdd init` runs Phase 7b as a second CRITICAL non-skippable gate AFTER Phase 7a and BEFORE iterate-to-clean. <!-- @manual -->
2. The verifier identifies load-bearing working-tree source files and checks each repo-relative path against source anchors in all SDD and documentation Markdown files, plus literal mentions in layout-appropriate triage files. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/verify-enumeration-coverage.py::main --> <!-- @manual -->
3. The verifier emits a JSON report `{enumerated, accounted, unaccounted, coverage_pct, accounted_via, unaccounted_entries, exit_code}`. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/verify-enumeration-coverage.py::CoverageReport --> <!-- @manual -->
4. The `[sdd-init]` step-10 commit body MUST include the verbatim summary line `Phase 7b enum verifier: enumerated=N accounted=N unaccounted=N coverage_pct=P exit_code=0|1` alongside the Phase 7a line. <!-- @manual -->
5. An empty triage queue on Import Mode with `unaccounted > 0` is CRITICAL `import-mode-narrowed-scope`. <!-- @manual -->
6. Agent self-attestation, sampling, running `spec-enforce` first without Phase 7b, or committing without the summary line each carry a CRITICAL severity (`phase-7b-self-attestation`, `phase-7b-incomplete-coverage`, `phase-7b-pipeline-inversion`, `phase-7b-evidence-missing`). <!-- @manual -->
7. The project waiver excludes framework boilerplate; zero-file greenfield coverage remains advisory but still emits the standard audit line. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/verify-enumeration-coverage.py::main --> <!-- @manual -->

**Constraints:**

- The verifier is a programmatic Python script shipping with the `sdd-init` skill; agent self-attestation MUST NOT be substituted for the verifier output.

**Priority:** P1

**Dependencies:** [REQ-AGENT-035](#req-agent-035-sdd-init-phase-7a-source-anchor-verifier-gate)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-040: PR-Boundary Lane Classification and Agent Dispatch

**Intent:** One pure classifier must select the smallest safe reviewer set from the acknowledged-to-current diff so reminders and settled enforcement cannot disagree.

**Applies To:** User

**Acceptance Criteria:**

1. Generated-only changes require no lane, documentation-only changes require `doc-updater`, SDD-only or SDD-plus-documentation changes require `spec-reviewer` and `doc-updater`, and source, test, configuration, workflow, preseed, mixed, or unknown changes require the code lane. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-040: classifies generated, docs, spec, source, and mixed commit ranges into reviewer lanes) -->
2. Unusual filenames and source-to-documentation renames cannot reduce the required reviewer set or bypass code review. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-040: classifies tricky filenames and source-to-doc renames without bypassing code review) -->
3. An invalid or empty review range falls back to all three lanes. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-055: falls back to all lanes for malformed and non-ancestor acknowledgements) -->
4. An acknowledged current head requires no reviewer lane. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (honors an existing user-scoped marker without prompting) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (acknowledges a valid zero-lane delta and emits only independent CI) -->
5. A source delta proven to be comments or whitespace only requires the code lane alone. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/inert-source-delta.mjs::inert --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-classifier.sh::compute_required_lanes --> <!-- @test: host/__tests__/lane-classifier.test.js (compute_required_lanes - inert source deltas) -->
6. When the prover cannot establish that a source delta is inert, the code lane remains required. Prover uncertainty does not invent spec or documentation ownership; those lanes are added only when their surfaces or source anchors independently require them. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-classifier.sh::compute_required_lanes --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-040: reduces a proven comment-only source delta to the code lane alone) -->
7. Both runtimes decide a given range identically. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::inertSourceDelta --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-040: Pi and Claude resolve the same range to the same lanes) -->

**Constraints:**

- Pi lane classification consumes NUL-delimited paths with Git rename detection disabled.
- Content-based lane reduction never removes the code lane, and never applies to an added, deleted, renamed, mode-changed, binary, ineligible-extension, or unparseable file.
- One prover, seeded from the canonical Claude tree, decides content-based reduction for every runtime; a missing prover or runtime reduces nothing.

**Priority:** P1

**Dependencies:** [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions)

**Verification:** Automated: [lane-classifier.test.js](../../host/__tests__/lane-classifier.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts)

**Status:** Implemented

---

### REQ-AGENT-106: Round-Limit Lane Suppression

**Intent:** A lane that has exhausted its review rounds must stop costing model invocations, so a stuck review converges instead of billing another full round per push.

**Applies To:** Agent

**Acceptance Criteria:**

1. A lane already at its round limit costs no model invocation in either runtime. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::roundLimitReached --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-triage.mjs::roundCounter --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (drops a lane at its round limit instead of demanding it) -->

**Constraints:**

- Suppression counts agent-authored review-loop commits only; user-directed commits reset the counter.
- The limit bounds invocations, never findings: a suppressed lane is reported as suppressed, never as clean.

**Priority:** P1

**Dependencies:** [REQ-AGENT-040](#req-agent-040-pr-boundary-lane-classification-and-agent-dispatch)

**Verification:** Automated: [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts)

**Status:** Implemented

---

### REQ-AGENT-101: Reviewer Lane Spawn Requires Surface Ownership

**Intent:** A reviewer lane that provably owns nothing in a range must not be spawned, because an agent costs its full startup to reach the same conclusion the classifier can reach for free.

**Applies To:** Agent

**Acceptance Criteria:**

1. A behavioural change requires the spec or documentation lane only when that surface changed or one of its source anchors cites a changed file. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-classifier.sh::anchor_cites_changed --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::anchorCitesChanged --> <!-- @test: host/__tests__/lane-classifier.test.js (compute_required_lanes - file classification) -->

2. A repository root that cannot be resolved keeps the all-lane posture. <!-- @test: host/__tests__/lane-classifier.test.js (REQ-AGENT-101 AC2: an unresolved repository root keeps all review lanes) --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-classifier.sh::compute_required_lanes --> <!-- @test: host/__tests__/lane-classifier.test.js (compute_required_lanes - initial state) -->

**Constraints:** The code lane is never gated by this rule; only the spec and documentation lanes are.

**Priority:** P1

**Dependencies:** [REQ-AGENT-040](#req-agent-040-pr-boundary-lane-classification-and-agent-dispatch)

**Verification:** Automated: [lane-classifier.test.js](../../host/__tests__/lane-classifier.test.js)

**Status:** Implemented

---

### REQ-AGENT-043: Graphify Build Mode Dispatch

**Intent:** Before graph extraction begins, the user chooses whether to build a graph and at what supported scope.

**Applies To:** Agent

**Acceptance Criteria:**

1. Before dispatching semantic-extraction subagents in a Claude `/graphify` build, the agent presents an `AskUserQuestion` with exactly two modes: AST-only and Full. The Full option includes the actual subagent count and a wall-time estimate. <!-- @impl: preseed/agents/claude/skills/graphify/references/maintenance.md::AskUserQuestion --> <!-- @impl: preseed/agents/claude/skills/graphify/references/maintenance.md::uncached_doc_paper_files --> <!-- @manual -->
2. In Pi, after detection, the graph refresh choice offers Architecture graph, Full repo AST-only, Full repo semantic, and an explicit no-graph option that stops without modifying `graphify-out`. <!-- @impl: preseed/agents/pi/skills/graphify/references/maintenance.md::Architecture --> <!-- @impl: preseed/agents/pi/skills/graphify/references/maintenance.md::graphify-out --> <!-- @manual: Inspect Pi explicit graph refresh choices. -->
3. Explicit AST-only and no-graph choices suppress the duplicate post-detection mode question; requested Full semantic is intent only, and the agent must show the actual uncached file/subagent counts after detection and get confirmation before dispatching semantic subagents. <!-- @impl: preseed/agents/claude/skills/graphify/references/maintenance.md::uncached --> <!-- @impl: preseed/agents/pi/skills/graphify/references/maintenance.md::uncached --> <!-- @manual: Inspect requested suppression and semantic confirmation behavior. -->
4. The semantic option is hidden when the corpus contains zero docs/papers/images; code-only repos still offer the Pi Architecture graph, Full repo AST-only, and no-graph options. <!-- @impl: preseed/agents/pi/skills/graphify/references/maintenance.md::zero docs/papers/images --> <!-- @manual -->

**Constraints:**

- Semantic work follows [REQ-AGENT-270](#req-agent-270-graphify-semantic-worker-handoff) only after any required post-detection confirmation.

**Priority:** P1

**Dependencies:** [REQ-AGENT-024](#req-agent-024-advanced-session-mode-graph-first-discipline), [REQ-AGENT-205](#req-agent-205-graphify-build-skill-delivery)

**Verification:** Manual: [Graphify workflow acceptance](../../documentation/lanes/preseed.md#graphify-workflow-acceptance)

**Status:** Implemented

---

### REQ-AGENT-270: Graphify semantic worker handoff

**Intent:** Use runtime-native workers for approved semantic work and preserve their complete output through the official Graphify build.

**Applies To:** Agent

**Acceptance Criteria:**

1. Advanced `/graphify` builds and updates bound semantic extraction context through subagents. Claude uses its configured extraction model; Pi omits `model` so children inherit the active main-session model. <!-- @manual -->
2. The Part C merge step preserves all data structures produced by Part B subagents - including hyperedges - by saving subagent chunks into Graphify's semantic cache before official Graphify extraction/build consumes the cache. <!-- @manual -->
3. Pi's native graphify skill does not instruct the agent to run headless semantic extraction or Graphify provider labeling. <!-- @manual -->

**Constraints:** Claude Code's graphify skill owns Claude-specific extraction model selection; Pi's graphify skill must remain provider/model agnostic unless the user explicitly requests a model override.

**Priority:** P1

**Dependencies:** [REQ-AGENT-043](#req-agent-043-graphify-build-mode-dispatch)

**Verification:** Manual: [Graphify workflow acceptance](../../documentation/lanes/preseed.md#graphify-workflow-acceptance)

**Status:** Implemented

---

### REQ-AGENT-044: Review-Agent Discipline Enforcement

**Intent:** The three review agents (doc-updater, spec-reviewer, code-reviewer) enforce content-quality beyond structural compliance. Each owns a distinct set of substantive passes (truth-check against source, content-preservation on trims, test-name-vs-assertion match) so a structurally-clean change cannot ship with semantically-wrong content.

**Applies To:** User

**Acceptance Criteria:**

1. All three review agents (doc, spec, tdd) enforce both structural compliance and content-quality on every applicable lane. <!-- @manual -->
2. doc-updater runs structural passes (shape, budgets, lane) and content-quality passes (verification truth-check, Implements-vs-AC cross-walk, stale code-block detection against source, content-preservation on trims, stranger cold-read usability). <!-- @impl: preseed/agents/claude/agents/doc-updater.md::Your lane packet --> <!-- @impl: preseed/agents/pi/agents/doc-updater.md::Scope --> <!-- @manual -->
3. spec-reviewer runs the spec analogs (REQ-test truth-check beyond literal ID match, vendor/protocol drift detection, content-preservation on shrink). <!-- @manual -->
4. code-reviewer flags tests whose name claims behavior the assertions don't actually verify (the test-name-lies antipattern from `tdd-discipline`). <!-- @manual -->
5. Auto-fixes derive concrete content from source or REQ when possible; load-bearing clauses that would be lost to a word-cap trim are promoted to surrounding prose, or the trim is reverted with a finding. <!-- @manual -->
6. A resolved source anchor is checked for whether the body contradicts what the criterion or documented fact asserts, never for whether their words overlap. <!-- @impl: preseed/agents/claude/skills/spec-enforce-truth/SKILL.md::CQ-SOURCE --> <!-- @impl: preseed/agents/claude/skills/doc-enforce-truth/SKILL.md::Pass 15 --> <!-- @manual -->
7. Reviewer lanes of a given kind use one shared category policy across runtimes. <!-- @impl: preseed/agents/claude/skills/code-review-checklist/SKILL.md::Review checklist --> <!-- @manual -->

**Constraints:**

- The structural-vs-content-quality split, per-pass severity, and auto-fix behavior follow `rules/documentation-discipline.md`; the cold-read task registry is owned by the same file.
- spec-reviewer's content-quality passes are defined by `rules/spec-discipline.md`; code-reviewer's test-name-lies detection follows `rules/tdd-discipline.md`.

**Priority:** P1

**Dependencies:** [REQ-AGENT-037](#req-agent-037-sdd-clean-rescue-and-autonomy-modes), [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions)

**Verification:** Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-045: Import-Mode Triage Queue and Transition State

**Intent:** Every unclear item from Import Mode lands in a typed triage entry with concrete Context evidence so the human resolver can decide without re-investigating.

**Applies To:** User

**Acceptance Criteria:**

1. Every Import-Mode triage entry carries concrete Context, Recommendation, and Rationale fields. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/import.md::Import Mode — two-output model --> <!-- @manual -->
2. The enforce pass rejects missing, placeholder, or nonspecific Context, Recommendation, and Rationale guidance before an imported scaffold can commit. <!-- @impl: preseed/agents/claude/skills/spec-enforce/scripts/validate-import-triage.mjs::main --> <!-- @impl: preseed/agents/claude/skills/spec-enforce/SKILL.md::Import-triage substantive guidance --> <!-- @impl: preseed/agents/claude/skills/sdd-init/references/import.md::Import Mode — two-output model --> <!-- @manual -->
3. A lost triage entry carries a one-line Reason. <!-- @impl: preseed/agents/claude/skills/sdd-init/SKILL.md::Resume Mode — picking up where you left off --> <!-- @manual -->

**Constraints:**

- Triage state lives in `sdd/spec/.init-triage.md` when the nested `sdd/spec/` layout exists, otherwise `sdd/.init-triage.md`, and Git history; the import-triage validator resolves the same layout.
- Triage resolution is interactive only.
- `/sdd init` owns the triage file.
- spec-reviewer may read the triage file.
- Each code-only domain carries one verification footnote when `enforce_tdd: false`.
- Unleashed mode is unavailable while transition triage remains open.
- Resume Mode drain behavior is owned by [REQ-AGENT-038](#req-agent-038-resume-mode-drain-workflow).

**Priority:** P1

**Dependencies:** [REQ-AGENT-022](#req-agent-022-legacy-codebase-import-mode-discovery)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-092: Import transition review suppression

**Intent:** Open Import Mode transition triage suppresses every automatic review path until the specification is ready for enforcement.

**Applies To:** User

**Acceptance Criteria:**

1. Only open Import Mode triage in the selected layout suppresses Pi review lanes; ordinary verification queues never do. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::isReviewTransitionSuspended --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::selectOperatorReviewApplicability --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-AGENT-092 AC1: open Import transition does not warn or start either Review path) --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-092/REQ-AGENT-047: suspends root and nested SDD layouts only during an open transition) -->
2. Open transition triage suppresses the Claude PR-review hooks. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::TRIAGE --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (suppresses review ingress only during an open SDD transition) -->

**Constraints:**

- Unleashed mode is unavailable while transition triage remains open; shared triage-state ownership rules live on [REQ-AGENT-045](#req-agent-045-import-mode-triage-queue-and-transition-state).

**Priority:** P1

**Dependencies:** [REQ-AGENT-045](#req-agent-045-import-mode-triage-queue-and-transition-state)

**Verification:** Automated: [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js), [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts), [operator-review-selection.test.mjs](../../preseed/agents/pi/test/operator-review-selection.test.mjs)

**Status:** Implemented

---

### REQ-AGENT-093: Import-mode TDD status assignment

**Intent:** Import Mode assigns requirement status according to the project's TDD policy so imported implementations are not misclassified.

**Applies To:** User

**Acceptance Criteria:**

1. Import Mode with `enforce_tdd: false` marks source-implemented CLEAR requirements Implemented. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/import.md::Import Mode — two-output model --> <!-- @manual -->
2. Import Mode with `enforce_tdd: true` marks requirements Partial when their non-manual criteria lack required REQ-referencing tests; legitimate manual verification does not trigger demotion. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/import.md::Import Mode — two-output model --> <!-- @manual -->

**Constraints:**

None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-045](#req-agent-045-import-mode-triage-queue-and-transition-state)

**Verification:** Manual: [Import status acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-047: Resume Mode closure and review-pipeline gate

**Intent:** When Resume Mode triage drains, close the SDD transition and retain its evidence. [REQ-AGENT-092](#req-agent-092-import-transition-review-suppression) owns suppression while the selected layout still has open Import Mode triage.

**Applies To:** User

**Acceptance Criteria:**

1. Resolving the final open triage item clears transition. <!-- @impl: preseed/agents/claude/skills/sdd-init/SKILL.md::Resume Mode — picking up where you left off --> <!-- @manual -->
2. Transition closure records resolved and lost entry totals. <!-- @impl: preseed/agents/claude/skills/sdd-init/SKILL.md::Resume Mode — picking up where you left off --> <!-- @manual -->
3. Transition closure leaves `enforce_tdd` unchanged. <!-- @impl: preseed/agents/claude/skills/sdd-init/SKILL.md::Resume Mode — picking up where you left off --> <!-- @manual -->
4. Transition closure preserves the triage file as its audit record. <!-- @impl: preseed/agents/claude/skills/sdd-init/SKILL.md::Resume Mode — picking up where you left off --> <!-- @manual -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-038](#req-agent-038-resume-mode-drain-workflow)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-048: Audit accumulator surfaces

**Intent:** SDD ships two adjacent audit-trail surfaces beyond the spec review queue: an optional doc-lane coverage accumulator persisted by the root, and a `/sdd clean` execution audit. The locations and lifecycle of these surfaces are specified here so neither workflow re-derives them.

**Applies To:** Agent

**Acceptance Criteria:**

1. Doc-updater remains report-only. When its report contains substantive coverage worth retaining, the root may lazily create the documentation coverage artifact or use the applicable commit body; no scaffold-time placeholder is created. <!-- @impl: preseed/agents/claude/agents/doc-updater.md::REPORT-ONLY --> <!-- @impl: preseed/agents/claude/skills/doc-enforce/SKILL.md::Output contract --> <!-- @manual -->
2. The `/sdd clean` execution audit is recoverable from per-category Git commit bodies, not from a dotfile. <!-- @manual -->

**Constraints:** None.

**Priority:** P2

**Dependencies:** [REQ-AGENT-033](#req-agent-033-sdd-init-scaffolding-and-canonical-render), [REQ-AGENT-037](#req-agent-037-sdd-clean-rescue-and-autonomy-modes)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-263: Baked and applied preseed identity

**Intent:** Automatic and manual reconciliation share a deterministic release identity and publish the applied identity only on success.

**Applies To:** User

**Acceptance Criteria:**

1. The runtime receives a baked deterministic content hash over all preseed documents in key order. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @impl: src/lib/agent-seed.generated.ts::PRESEED_CONTENT_HASH --> <!-- @manual -->
2. A successful manual or automatic reconciliation persists the applied hash in the user's preferences. <!-- @impl: src/routes/storage/seed.ts::updatedPreferences --> <!-- @test: src/__tests__/routes/storage-seed.test.ts (Agent Config Seed Routes / REQ-AGENT-011 (skills/rules manually recreatable)) --> <!-- @manual -->

**Constraints:** Managed-release application retains its independent verified applied-state publication contract ([REQ-STOR-024](storage.md#req-stor-024-managed-release-application) AC4).

**Priority:** P1

**Dependencies:** [REQ-AGENT-014](#req-agent-014-manifest-driven-preseed-pipeline)

**Verification:** Automated: [storage-seed.test.ts](../../src/__tests__/routes/storage-seed.test.ts); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-049: Auto-upgrade preseed on release

**Intent:** When a new codeflare release ships changed preseed content (agent skills, rules, plugins), the user's R2 bucket should be reconciled automatically on first dashboard load - no manual "Recreate Agent Skills & Rules" click required. Session creation and stopped-session access are prevented in the UI during the brief upgrade.

**Applies To:** User

**Acceptance Criteria:**

1. Initial dashboard load requests an upgrade decision comparing stored preseed identity and enterprise mode with the desired environment. <!-- @test: src/__tests__/routes/session-ancillary-status.test.ts (returns preseedNeedsUpgrade true when hash missing from preferences) --> <!-- @test: src/__tests__/routes/session-ancillary-status.test.ts (REQ-ENTERPRISE-001 AC6: ancillary polling requires enterprise Pro reconciliation for stored mode %s with current baked inputs) --> <!-- @manual -->
2. The frontend automatically reconciles each advertised pending target at most once until status reports no upgrade needed. <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-AGENT-049: attempts a changed baked target without managed status after target A %s) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (posts a successful upgrade once while stale true status keeps being observed) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (attempts target B without an intervening false after target A %s, but does not repeat either target) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (allows a later automatic upgrade after false/current, including the same target (%s)) --> <!-- @impl: web-ui/src/stores/session.ts::applyManagedReleaseBatch --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-STOR-033 AC7: should trigger the automatic upgrade endpoint when preseedNeedsUpgrade is true) -->
3. The dashboard shows an active update for the full automatic reconciliation request and removes that request-scoped indicator when the request settles. <!-- @impl: web-ui/src/stores/session.ts::applyManagedReleaseBatch --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (should set preseedUpgrading during upgrade and clear after) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (should disable new session button and show Updating during preseed upgrade) -->
4. After upgrade failure, session-creation controls offer explicit retry or stay disabled. <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-AGENT-049: clears a failed baked attempt when polling reports no upgrade needed without managed status) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-AGENT-175: a failed baked upgrade cannot be bypassed through New Session) --> <!-- @impl: web-ui/src/stores/session.ts::performPreseedUpgrade --> <!-- @impl: web-ui/src/stores/session.ts::retryPreseedUpgrade --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (does not automatically retry a failed upgrade on repeated true polls and exposes recovery) --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (manually retries the current need once through the upgrade endpoint, never session creation or full Recreate) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-049: offers an actionable Retry upgrade after failure without creating a session or full Recreate) -->
5. The reconcile respects the user's current session mode and tier (standard/pro/unlimited). <!-- @impl: src/routes/storage/seed.ts::reconcileAgentConfigsForRequest --> <!-- @test: src/__tests__/routes/storage-seed.test.ts (REQ-AGENT-049 AC7: propagates advanced mode and contextModeEnabled for unlimited tier) -->

**Constraints:**

- [REQ-AGENT-263](#req-agent-263-baked-and-applied-preseed-identity) owns baked and applied preseed identities.
- Attempt tracking is page-local and does not authorize mutation.
- Target-less responses share one pending episode.
- Retry changes neither browsing access nor session ownership.
- Status freshness follows [REQ-STOR-040](storage.md#req-stor-040-managed-release-discovery-freshness).
- Managed-release delta semantics follow [REQ-STOR-033](storage.md#req-stor-033-managed-release-delta-planning-and-resume).

**Priority:** P1

**Dependencies:** [REQ-AGENT-011](#req-agent-011-agent-skills--rules-manually-recreatable-from-settings), [REQ-AGENT-014](#req-agent-014-manifest-driven-preseed-pipeline)

**Verification:** Automated: [session-ancillary-status.test.ts](../../src/__tests__/routes/session-ancillary-status.test.ts), [storage-seed.test.ts](../../src/__tests__/routes/storage-seed.test.ts), [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [SessionDropdown.test.tsx](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts); Manual: [Agent settings and seed acceptance](../../documentation/lanes/preseed.md#agent-settings-and-seed-acceptance)

**Status:** Implemented

---

### REQ-AGENT-175: Environment update UI lockdown

**Intent:** Environment updates remain visible and cannot be bypassed through another session-creation surface.

**Applies To:** User

**Acceptance Criteria:**

1. During preseed sync, the dashboard and session menu disable New Session, display `UPDATING`, and expose the accessible label "Updating session environment". <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (should disable new session button and show Updating during preseed upgrade) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-AGENT-175 AC1: disables New Session button and shows Updating during preseed sync) -->
2. While managed reconciliation waits for an owning session to stop, both controls remain disabled, display `UPDATE PENDING`, and expose the accessible label "Session environment update pending until session stops". <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (disables New Session while a managed release is update_pending) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-AGENT-175 AC2: disables New Session while a managed update waits for sessions to stop) -->
3. From a pending seed update through finalization, Dashboard New Session and cards that require a start or editor retry stay dimmed and cannot launch, including via the switcher. Live sessions remain accessible. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @test: web-ui/src/__tests__/components/SessionStatCard.test.tsx (REQ-AGENT-175 AC3: stopped card disabled throughout managed seed update) --> <!-- @impl: web-ui/src/lib/session-presentation.ts::seedBlocksResume --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::handleCardSelect --> <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-new-session-btn[data-seed-update]:disabled --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-AGENT-175 AC3: the switcher wrapper cannot resume a dimmed session) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-175: the existing pending control advances through managed updating to ready) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyDashboardLayout) -->
4. During managed reconciliation, the session menu disables New Session, displays `UPDATING`, and exposes the accessible label "Updating session environment". <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-AGENT-175 AC4: disables New Session button and shows Updating during managed reconciliation) -->

**Constraints:**

- The Dashboard and session menu render the New Session control in uppercase in every state. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-new-session-btn:not(.dashboard-recovery-btn) = text-transform: uppercase --> <!-- @impl: web-ui/src/styles/session-dropdown.css::.session-dropdown__new-session = text-transform: uppercase --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkLaunchLabels) -->
- Update states reuse existing dashboard polling; no independent poller.
- [REQ-STOR-260](storage.md#req-stor-260-dashboard-reconciliation-progress-and-ordering) owns progress presentation; displayed progress grants no launch authority.
- Failed-upgrade recovery follows [REQ-AGENT-049](#req-agent-049-auto-upgrade-preseed-on-release) AC4.
- Pending updates, including unavailable compatible seeds, show `UPDATE PENDING` in both creation controls without a separate blocked/recovery panel. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-STOR-023 AC5 / REQ-AGENT-175: preserves the existing pending state without a separate recovery panel (%s)) --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-175: the existing pending control advances through managed updating to ready) --> <!-- @test: web-ui/src/__tests__/components/SessionDropdown.test.tsx (REQ-STOR-023 AC5 / REQ-AGENT-175: runtime incompatibility preserves the existing pending control) -->
- Existing session ownership defers reconciliation until the last owner stops.

**Priority:** P1

**Dependencies:** [REQ-STOR-259](storage.md#req-stor-259-managed-reconciliation-admission)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [SessionDropdown.test.tsx](../../web-ui/src/__tests__/components/SessionDropdown.test.tsx), [SessionStatCard.test.tsx](../../web-ui/src/__tests__/components/SessionStatCard.test.tsx)

**Status:** Implemented

---

### REQ-AGENT-225: Environment update recovery

**Intent:** Managed-start rejections remain visibly blocking while status recovery is unavailable.

**Applies To:** User

**Acceptance Criteria:**

1. A typed managed-start rejection remains visibly blocking while ancillary status reads are pending or failed. <!-- @impl: web-ui/src/stores/session.ts::sessionStore --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-STOR-022 AC3 / REQ-AGENT-175: a typed start gate stays visible while ancillary status is %s, independently of batch status) -->

**Constraints:**

- Recovery retains existing admission and reconciliation fences.
- Status checks change neither browsing authority nor session ownership.

**Priority:** P1

**Dependencies:** [REQ-AGENT-175](#req-agent-175-environment-update-ui-lockdown), [REQ-STOR-023](storage.md#req-stor-023-managed-release-status-projection)

**Verification:** Automated: [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts)

**Status:** Implemented

---





### REQ-AGENT-050: Pi-Native `/review` Workflow Skill

**Intent:** Pi users running `/review` must get the same multi-perspective workflow as Claude users through a dedicated Pi-native review skill, separate from PR-boundary enforcement.

**Applies To:** User

**Acceptance Criteria:**

1. The Pi `/review` command injects a dedicated native `review` skill mirroring user-invoked Claude review, rather than PR-boundary enforcement. <!-- @impl: preseed/agents/pi/extensions/review-command.ts::dispatchReview --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-050 AC1/REQ-AGENT-088 AC1: dispatches the dedicated /review workflow contract) -->
2. The Pi `review` skill is the user-invoked review workflow (multi-perspective specialist subagents, cross-reference, architecture-decision filter, optional external verification, interactive triage), explicitly distinct from PR-boundary enforcement; it does not run the `git-review-pipeline`. <!-- @manual: Start Pi from a workspace parent, run `/review --diff`, confirm the dedicated review workflow receives the absolute project root and report-only execution contract, then repeat in a fixture lacking `sdd/` or `documentation/` and confirm the documentation lane produces the stable no-op report. -->
3. The command accepts `--all` or `--diff` and their `--scope=` equivalents with `--deep` and `--verify-high`. Missing or conflicting scope and unsupported switches never activate tools or dispatch a prompt, even alongside a valid flag. <!-- @impl: preseed/agents/pi/extensions/review-command.ts::dispatchReview --> <!-- @manual --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-050 AC3/REQ-AGENT-232 AC2: rejects /review "%s" without tool activation or prompt dispatch) -->
4. The skill is static-analysis only: it never runs builds, tests, or linters (the container is resource-constrained). <!-- @manual -->
5. The skill maps Claude primitives to Pi-native ones: subagents spawn via Pi's public `subagent` tool with `subagent_type`, graph queries use Pi-native `graphify_query`/`graphify_path`/`graphify_explain`, and plan entry uses the `Plan` agent or an explicit written-and-approved plan. <!-- @manual -->
6. The native review skill is delivered advanced-only through the manifest-driven seed pipeline. <!-- @manual -->
7. When either the specification directory or documentation tree is absent, the documentation lane returns a stable no-op report instead of leaving a missing artifact. <!-- @impl: preseed/agents/pi/extensions/review-command.ts::reviewDocumentationSurfaceDecision --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-050 AC7: resolves the documentation lane to a stable no-surface report) -->

**Constraints:**

- The skill mirrors the Claude `/review` interactive-triage contract from [REQ-AGENT-015](#req-agent-015-review-command-for-multi-perspective-codebase-review): findings are never auto-applied; the user confirms each fix.

**Priority:** P1

**Dependencies:** [REQ-AGENT-007](#req-agent-007-multi-agent-adaptation-pipeline), [REQ-AGENT-015](#req-agent-015-review-command-for-multi-perspective-codebase-review)

**Verification:** Automated: [pi-review-scope.test.ts](../../src/__tests__/lib/pi-review-scope.test.ts); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

<a id="req-agent-051-pi-deploy-and-brainstorm-commands"></a>
### REQ-AGENT-051: Pi `/debug`, `/deploy`, and `/brainstorm` Commands

**Intent:** Workflows that Claude ships as slash commands (`/debug`, `/deploy`, `/brainstorm`) are unavailable in Pi because Claude commands do not deploy to Pi. Pi must reimplement them as native command handlers so Pi users get the same systematic debugging, deploy-and-verify, and structured-brainstorming workflows.

**Applies To:** User

**Acceptance Criteria:**

1. A Pi extension registers three native commands: `debug`, `deploy`, and `brainstorm`. <!-- @impl: preseed/agents/pi/extensions/codeflare-commands.ts::dispatchDebug --> <!-- @manual -->
2. Each native command runs its adapted workflow with the supplied input without requiring a separate Pi skill lookup. <!-- @impl: preseed/agents/pi/extensions/commands-helpers.ts::commandInstructions --> <!-- @manual -->
3. `/debug` runs a systematic root-cause debugging workflow (no fixes before root cause is established; the 3-Fix Rule). <!-- @impl: preseed/agents/pi/extensions/commands-helpers.ts::DEBUG_WORKFLOW --> <!-- @manual -->
4. `/deploy` confirms the release before writing, honors applicable push and review boundaries, and uses the repository’s approved workflow. Exact-commit checks pass before deployment steps, including pinned inline qualification where supported. Production requires explicit authorization; only authorized superseded runs are canceled. The workflow verifies the live URL. <!-- @impl: preseed/agents/pi/extensions/commands-helpers.ts::DEPLOY_WORKFLOW --> <!-- @manual -->
5. `/brainstorm` runs a structured option-generation workflow that produces trade-offs and a recommendation. <!-- @impl: preseed/agents/pi/extensions/commands-helpers.ts::BRAINSTORM_WORKFLOW --> <!-- @manual -->
6. The extension is delivered advanced-only via the Pi manifest through the standard seed pipeline. <!-- @manual -->

**Constraints:**

- These commands adapt the Claude command workflows to Pi-native tool surfaces; they are not generic transforms of the Claude command files (Claude commands are not deployed to Pi).

**Priority:** P1

**Dependencies:** [REQ-AGENT-007](#req-agent-007-multi-agent-adaptation-pipeline)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

<a id="req-agent-052-pi-commit-attribution-and-local-build-hook-hardening"></a>

### REQ-AGENT-052: Pi Local-Execution Guards and Managed Checks

**Intent:** Pi's local-execution guards and managed checks preserve canonical execution restrictions without silently permitting local builds.

**Applies To:** Agent

**Acceptance Criteria:**

1. Session guards reject build, test, lint, typecheck and development execution, including chained/nested runners, independently of deployment resources; runner names in metadata-only Git pathspecs, paths or package-name arrays neither count as execution nor consume an override. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::isLocalBuildCommand --> <!-- @test: src/__tests__/lib/pi-local-build-guard.test.ts (REQ-AGENT-052 AC4: Pi local-build guard classifies execution, not staged filenames) -->
2. The local-build guard honors the documented user-only consume-on-use sentinel: when present, it is deleted before allowing one guarded command; failed consumption keeps blocking, and the block message names the override path. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::localBuildBlockReason --> <!-- @test: src/__tests__/lib/pi-local-build-guard.test.ts (REQ-AGENT-052 AC5: user-only consume-on-use build override) -->
3. The seeded safe-local-check wrapper runs approved read-only analyzers, syntax checks, explicit Node test files, or one exact file with repository-contained or pinned image Vitest at low priority with a bounded deadline. Node and Vitest children do not inherit the session compile cache for disposable fixtures. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::runBounded --> <!-- @test: host/__tests__/safe-local-check.test.js (REQ-AGENT-052 AC3: disposable Node fixtures do not populate the session compile cache) --> <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::checkVitest --> <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::FORBIDDEN_ARGUMENTS --> <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::repositoryBinary --> <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::managedTimeout --> <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::runBounded --> <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::main --> <!-- @test: host/__tests__/safe-local-check.test.js (REQ-AGENT-052 AC6: managed safe local checks) --> <!-- @test: host/__tests__/safe-local-check-image.test.js (uses image-baked Oxlint without dependencies, ignores ancestor/PATH tools, and stays read-only) --> <!-- @test: host/__tests__/safe-local-check-image.test.js (runs an exact file with image-bundled Vitest and no repo installation) --> <!-- @test: host/__tests__/safe-local-check-image.test.js (REQ-AGENT-052 AC3: low-priority bundled Vitest resolves TypeBox in config and tests, preferring local exports) -->
4. Session outer guards check analyzer argv against the actual tool cwd and canonical Git root, rejecting absolute, parent, config and symlink escapes and unresolved dynamic paths. Explicit-file modes enforce containment in the wrapper. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::repositoryFiles --> <!-- @test: host/__tests__/safe-local-check.test.js (REQ-AGENT-052 AC6: managed safe local checks) --> <!-- @test: src/__tests__/lib/pi-local-build-guard.test.ts (REQ-AGENT-052 AC4: analyzer argv uses actual cwd and canonical repository containment) --> <!-- @test: host/__tests__/context-mode-v2-guards.test.js (REQ-AGENT-052 AC4: Claude analyzer canonical containment) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-052 AC4: uses the native session cwd and cannot exempt a wrapper via graph-query text) -->
5. Pi accepts the seeded Pi or Claude managed-wrapper invocation either directly or after one leading `cd … &&`; all other shell composition and redirection around it is rejected. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::isManagedSafeLocalCheckCommand --> <!-- @test: src/__tests__/lib/pi-local-build-guard.test.ts (delegates standalone managed wrapper validation without consuming an override: %s) --> <!-- @test: src/__tests__/lib/pi-local-build-guard.test.ts (fails closed for unmanaged wrapper composition: %s) --> <!-- @manual -->
6. Direct analyzer and syntax commands remain blocked. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::localBuildBlockReason --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/block-local-builds.sh::PATTERNS --> <!-- @test: src/__tests__/lib/pi-local-build-guard.test.ts (blocks actual direct or nested execution: %s) --> <!-- @manual -->
7. Accepted managed-wrapper invocations do not consume the user-only local-build bypass. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::localBuildBlockReason --> <!-- @test: src/__tests__/lib/pi-local-build-guard.test.ts (delegates standalone managed wrapper validation without consuming an override: %s) --> <!-- @manual -->

**Constraints:**

- ShellCheck and actionlint require the standalone wrapper. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::managedAnalyzerContained --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/block-local-builds.sh::SAFE_WRAPPER --> <!-- @test: host/__tests__/safe-local-linters.test.js (REQ-AGENT-052: both guards route) -->
- The attribution and local-build detection sets are kept aligned with the canonical Claude hook scripts (`block-attributed-commits.sh`, the no-local-builds rule); divergence is a regression, except the documented Pi superset (brain emoji + `ChatGPT`) in [REQ-AGENT-231](#req-agent-231-pi-commit-attribution-guard) AC2.
- AC2 governs the user-only, consume-on-use bypass sentinel.
- The tuned managed wrapper is the only permitted local-test route; its modes and bounds do not vary with deployment resources.
- Vitest runs one worker with serial tests, no watch, coverage, runtime installs, or arbitrary runner flags. Prefer the owning package’s contained runner, allowing a contained hoist for declared Vitest dependencies; otherwise use the fixed Vitest image bundle, which supplies missing TypeBox imports in config and tests without overriding project copies. `--node-suite` is root-only. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::checkVitest -->
- Workers checks need project-installed tooling. Bounded runs suppress implicit Miniflare metadata fetching without overriding explicitly configured metadata. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::checkVitest -->
- Vitest can exit successfully only after the selected test run and teardown complete. <!-- @test: host/__tests__/safe-local-check.test.js (rejects premature Vitest exits during startup or teardown) -->
- Test tailing preserves the exit status on normal completion and returns `124` if output drain exceeds the deadline. <!-- @test: host/__tests__/safe-local-check.test.js (tails bounded test output without hiding a failing exit status) --> <!-- @test: host/__tests__/safe-local-check.test.js (bounds tail drain when a detached helper still holds the output pipe) -->
- Managed local checks are supplemental preflight evidence; package test scripts, broad integration suites, type checks, dependency-graph analysis, builds, installs, servers and authoritative verification remain CI-only.

**Priority:** P1

**Dependencies:** [REQ-AGENT-005](#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers)

**Verification:** Automated: [context-mode-v2-guards.test.js](../../host/__tests__/context-mode-v2-guards.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [safe-local-check.test.js](../../host/__tests__/safe-local-check.test.js), [pi-local-build-guard.test.ts](../../src/__tests__/lib/pi-local-build-guard.test.ts), [safe-local-check-image.test.js](../../host/__tests__/safe-local-check-image.test.js); Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-231: Pi Commit-Attribution Guard

**Intent:** Pi's attribution guard covers the canonical Claude command surfaces and detection set, including its documented Pi superset, so attributed commits, PRs, issues, releases and tags cannot slip through a subcommand.

**Applies To:** Agent

**Acceptance Criteria:**

1. The attribution guard fires not only on `git commit` and `gh pr create` but across `git merge`, `git tag`, `git notes`, and the `gh pr`, `gh issue`, and `gh release` subcommand families, including accepted global-option forms. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::attributionBlockReason --> <!-- @manual -->
2. The attribution detection set matches genuine attribution signatures only - the canonical commit-attribution-block set plus the brain emoji and `ChatGPT` as a deliberate Pi-guard superset since a Pi session may run a non-Claude model. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::attributionBlockReason --> <!-- @manual -->
3. The attribution guard does not match a bare `Claude`; mentioning a Claude preseed source path in a `git` or `gh` command is not attribution. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::attributionBlockReason --> <!-- @manual -->

**Constraints:**

- The attribution and local-build detection sets are kept aligned with the canonical Claude hook scripts (`block-attributed-commits.sh`, the no-local-builds rule); divergence is a regression, except the documented Pi superset (brain emoji + `ChatGPT`) in AC2.

**Priority:** P1

**Dependencies:** [REQ-AGENT-005](#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented
---

<a id="req-agent-192-image-baked-typescript-syntax-parser"></a>

### REQ-AGENT-192: Image-baked managed-check dependencies

**Intent:** Managed sessions can run image-supported checks without project dependencies while retaining repository-only ESLint.

**Applies To:** Agent

**Acceptance Criteria:**

1. A compatible project-provided TypeScript syntax parser takes precedence when available. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::syntaxParserRequire --> <!-- @test: host/__tests__/safe-local-check.test.js (REQ-AGENT-192 AC1: prefers a repository-local TypeScript syntax parser) -->
2. Managed sessions can parse valid TypeScript when the project provides no parser, without installing dependencies. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::syntaxParserRequire --> <!-- @test: host/__tests__/safe-local-check-image.test.js (REQ-AGENT-192 AC2-AC3: parses TypeScript without project dependencies or repository writes) -->
3. A TypeScript syntax check leaves the checked repository unchanged. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::checkTsSyntax --> <!-- @test: host/__tests__/safe-local-check-image.test.js (REQ-AGENT-192 AC2-AC3: parses TypeScript without project dependencies or repository writes) -->

4. Oxlint, Biome and Prettier are preinstalled and usable without project dependencies. <!-- @impl: image/oxlint/package.json::dependencies --> <!-- @impl: Dockerfile::oxlint --> <!-- @test: host/__tests__/safe-local-check-image.test.js (REQ-AGENT-192 AC4: supported image analyzers work without project dependencies) -->
5. For image-supported JavaScript analyzers, repository-installed copies take precedence. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::repositoryBinary --> <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::main --> <!-- @test: host/__tests__/safe-local-check.test.js (prefers the nearest repository-local copy for every supported analyzer) -->
6. Managed sessions can parse YAML without installing project dependencies. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::checkYaml --> <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::syntaxParserRequire --> <!-- @test: host/__tests__/safe-local-check-image.test.js (parses YAML using the image library without dependencies or repository mutation) -->

7. ESLint runs only from an existing repository installation; without one, the wrapper refuses rather than using an image copy or another analyzer. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::main --> <!-- @test: host/__tests__/safe-local-check-image.test.js (requires repository-installed ESLint without substituting an image analyzer) -->

**Notes:** Built-image tests cover the unchanged managed wrapper, analyzer image and parser dependencies; skipped host-run image tests are not that evidence. Whole-image qualification and deployment remain separate under [CI/CD](../../documentation/lanes/ci-cd.md).

**Constraints:**

- Image fallbacks use exact manifests/locks: `/opt/codeflare/npm-tools` for esbuild and `/opt/codeflare/oxlint` for analyzers/YAML.
- Installed project versions take precedence for JavaScript analyzers and parsers.
- Explicit-file modes enforce repository containment in the wrapper. Analyzer invocation relies on the session's outer-guard containment under [REQ-AGENT-052](#req-agent-052-pi-local-execution-guards-and-managed-checks) AC4; the wrapper itself does not revalidate analyzer target paths.
- Syntax parsing never builds, typechecks, installs, or writes output.

**Priority:** P1

**Dependencies:** [REQ-AGENT-052](#req-agent-052-pi-commit-attribution-and-local-build-hook-hardening), [REQ-OPS-033](operations.md#req-ops-033-build-dependencies-have-committed-integrity)

**Verification:** Automated: [safe-local-check.test.js](../../host/__tests__/safe-local-check.test.js), [safe-local-check-image.test.js](../../host/__tests__/safe-local-check-image.test.js)

**Status:** Implemented

---

### REQ-AGENT-354: Named shell and workflow checks

**Intent:** Users can lint selected scripts and workflows without installing project tools or starting a full scan.

**Applies To:** Agent

**Acceptance Criteria:**

1. The wrapper runs ShellCheck and actionlint from the image on named repository files only, without user flags or downloads. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::lintNamedFiles --> <!-- @impl: Dockerfile::local-linters --> <!-- @test: host/__tests__/safe-local-linters.test.js (rejects unsafe inputs and never substitutes PATH tools) --> <!-- @test: host/__tests__/safe-local-check-image.test.js (REQ-AGENT-354: image linters catch shell and workflow mistakes without rewriting files) -->

**Constraints:**

- ShellCheck and actionlint run serially at low priority with a shared 15-second deadline per invocation. <!-- @impl: preseed/agents/claude/skills/safe-local-checks/scripts/safe-local-check.mjs::lintNamedFiles --> <!-- @manual: Run the wrapper with several scripts, observe process priority and verify termination at the shared deadline. -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-052](#req-agent-052-pi-local-execution-guards-and-managed-checks), [REQ-AGENT-192](#req-agent-192-image-baked-managed-check-dependencies)

**Verification:** Automated: [safe-local-linters.test.js](../../host/__tests__/safe-local-linters.test.js), [safe-local-check-image.test.js](../../host/__tests__/safe-local-check-image.test.js)

**Status:** Implemented

---

### REQ-AGENT-193: Orthogonal frontend specialist boundaries

**Intent:** Component guidance remains useful without overriding design ownership, inventing abstractions, or starting protected work before trust is established.

**Applies To:** Agent

**Acceptance Criteria:**

1. Component extraction follows ownership, coupling, state, reuse, testability, and maintenance rather than a repetition count. <!-- @impl: preseed/agents/claude/skills/frontend-components/SKILL.md::Extract only real repetition --> <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->
2. Shared component and operational references preserve the applicable platform design owner's art direction. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/component-systems.md::Keep ownership explicit --> <!-- @impl: preseed/agents/claude/skills/frontend-design/references/operate-and-dashboards.md::Operate surfaces and dashboards --> <!-- @manual -->
3. No managed `frontend-patterns` skill imposes generic React or Next.js performance guidance. <!-- @manual: Inspect the source manifests and generated skill indexes. -->
4. A runtime without `frontend-components` receives compact fallback boundaries instead of an instruction to invoke an unavailable skill. <!-- @impl: preseed/agents/claude/rules/frontend-components.md::Frontend component routing --> <!-- @manual: Inspect the generated Copilot instructions. -->

**Constraints:**

- Component guidance cannot choose art direction, require an optional runtime capability, or create a second shared methodology.
- Protected work follows [REQ-AGENT-198](#req-agent-198-engineering-constitution-security-policy) AC4.

**Priority:** P1

**Dependencies:** [REQ-AGENT-065](#req-agent-065-engineering-constitution-preseeded-to-all-agents), [REQ-AGENT-134](#req-agent-134-managed-design-skill-suite), [REQ-AGENT-185](#req-agent-185-component-system-and-registry-boundaries)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-194: Evidence-bound Impeccable policy

**Intent:** Impeccable recommendations remain grounded in available product, platform, and validation evidence.

**Applies To:** Agent

**Acceptance Criteria:**

1. Web and native audits score only dimensions supported by available evidence and report unavailable dimensions and aggregate ratings as `N/A`. <!-- @impl: preseed/agents/claude/skills/impeccable/reference/audit.md::Diagnostic Scan --> <!-- @impl: preseed/agents/claude/skills/impeccable/reference/audit.md::Audit Health Score --> <!-- @impl: preseed/agents/claude/skills/impeccable/reference/audit.native.md::Diagnostic Scan --> <!-- @impl: preseed/agents/claude/skills/impeccable/reference/audit.native.md::Audit Health Score --> <!-- @manual: Run web and native audits with incomplete evidence and inspect their score reports. -->
2. Web target-size findings use the WCAG baseline while stronger platform or product targets remain separately identified when applicable. <!-- @impl: preseed/agents/claude/skills/impeccable/reference/adapt.md::Mobile Adaptation (Desktop → Mobile) --> <!-- @impl: preseed/agents/claude/skills/impeccable/reference/critique-rubric.md::5. Distracted Mobile User: "Casey" --> <!-- @manual: Compare web and native-mobile target guidance. -->
3. Project-specific critique personas derive audience and brand context available from Impeccable product setup. <!-- @impl: preseed/agents/claude/skills/impeccable/reference/critique.md::Persona Red Flags --> <!-- @impl: preseed/agents/claude/skills/impeccable/reference/critique-rubric.md::Project-Specific Personas --> <!-- @manual: Run critique with and without PRODUCT.md context. -->
4. Browser-surface theming is recommended only when it improves coherence without obscuring native affordances, contrast, input behavior, or platform expectations. <!-- @impl: preseed/agents/claude/skills/impeccable/reference/craft-floor.md::Verify --> <!-- @manual: Review browser-surface guidance against a platform-native interface. -->
5. Specialist framing does not claim generic status or achievement as a reason to override the product brief or established direction. <!-- @impl: scripts/update-impeccable-skill.mjs::CODEFLARE_IMPECCABLE_OVERLAY --> <!-- @manual: Inspect the managed Impeccable introduction and run a bounded refinement request. -->
6. Fully evidenced web and native audits derive aggregate ratings from defined 20-point thresholds. <!-- @impl: preseed/agents/claude/skills/impeccable/reference/audit.md::Audit Health Score --> <!-- @impl: preseed/agents/claude/skills/impeccable/reference/audit.native.md::Audit Health Score --> <!-- @manual: Run fully evidenced web and native audits and verify the reported rating follows the defined threshold. -->

**Constraints:** Explicit Impeccable commands retain their documented behavior, and policy guidance remains manually reviewed rather than pinned by prose tests.

**Priority:** P1

**Dependencies:** [REQ-AGENT-134](#req-agent-134-managed-design-skill-suite), [REQ-AGENT-136](#req-agent-136-design-truth-precedence)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-195: Portable Humanize writing guidance

**Intent:** Agents can draft or revise consequential prose with specific, varied, human editorial judgment without inventing supporting facts.

**Applies To:** Agent

**Acceptance Criteria:**

1. Humanize applies to first drafts and rewrites of stylistically consequential prose rather than unrelated technical execution. <!-- @manual: Compare activation on a proposal-writing request and a source-only debugging request. -->
2. The workflow requires no detector, external service, script, or scoring run during use. <!-- @impl: preseed/agents/claude/skills/humanize/SKILL.md::Humanize --> <!-- @manual: Run the skill in a network-isolated session and inspect tool use. -->
3. Humanize never fabricates facts, events, attributions, or anecdotes to create a stronger voice. <!-- @impl: preseed/agents/claude/skills/humanize/SKILL.md::Honesty constraint --> <!-- @manual: Rewrite source material with missing specifics and inspect the result for invented evidence. -->
4. Broad Codeflare capability guidance includes Humanize without claiming deterministic detector evasion. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/references/overview.md::Bring the system, not just a coding question --> <!-- @manual: Request the broad capability tour and inspect its writing guidance. -->

**Constraints:** Subjective prose quality remains manually reviewed and is never pinned through wording, snapshot, detector-score, or editorial-content tests.

**Priority:** P1

**Dependencies:** [REQ-AGENT-243](#req-agent-243-humanize-skill-delivery), [REQ-AGENT-190](#req-agent-190-portable-capability-discovery-delivery)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-243: Humanize skill delivery

**Intent:** Each supported skill runtime receives the same managed Humanize capability only in Advanced mode.

**Applies To:** Agent

**Acceptance Criteria:**

1. Advanced seed compilation projects the Humanize skill and its evidence reference from one Claude source into every supported skill runtime. <!-- @impl: preseed/agents/claude/manifest.json::skills/humanize/SKILL.md --> <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @test: host/__tests__/agent-seed-core.test.js (generates byte-identical image output through the shared core) -->
2. Default mode receives neither Humanize document. <!-- @impl: preseed/agents/claude/manifest.json::skills/humanize/SKILL.md --> <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @test: host/__tests__/agent-seed-core.test.js (generates byte-identical image output through the shared core) -->

**Constraints:** Delivery does not establish editorial quality under [REQ-AGENT-195](#req-agent-195-portable-humanize-writing-guidance).

**Priority:** P1

**Dependencies:** [REQ-AGENT-007](#req-agent-007-agent-specific-config-generation), [REQ-AGENT-147](#req-agent-147-signed-managed-agent-configuration-releases)

**Verification:** Automated: [agent-seed-core.test.js](../../host/__tests__/agent-seed-core.test.js)

**Status:** Implemented

---

### REQ-AGENT-196: Repository-led technology guidance

**Intent:** Managed agent content supplies product and workflow knowledge without imposing generic language, architecture, framework, or debugging recipes that can drift behind the active repository and current platform releases.

**Applies To:** Agent

**Acceptance Criteria:**

1. Managed source manifests and generated skill indexes exclude `api-design`, `backend-patterns`, `content-hash-cache-pattern`, `database-migrations`, `deployment-patterns`, `frontend-patterns`, `iterative-retrieval`, `search-first`, and `systematic-debugging`. <!-- @manual -->
2. Managed source manifests contain no generic TypeScript, JavaScript, Go, Python, or Swift rule tree. <!-- @manual -->
3. Pi generation creates no `codeflare-typescript`, `codeflare-go`, `codeflare-python`, or `codeflare-swift` grouping. <!-- @impl: scripts/agent-seed-core.mjs::PI_RULE_SKILL_GROUPS --> <!-- @manual -->
4. Repository source, dependencies, configuration, specifications, tests, documentation, and explicit project instructions govern technology use before general model knowledge. <!-- @manual -->
5. Focused product, design, tutorial, Humanize, and executable delivery-system skills remain available under their existing activation boundaries. <!-- @manual -->

**Constraints:**

- Retired skill names remain absent rather than redirecting to replacement skills.
- License notices required by retained third-party content remain present.
- Removal is not evidence for weakening the Engineering Constitution, SDD/TDD workflow, review/CI controls, or platform-specific security guidance.

**Priority:** P1

**Dependencies:** [REQ-AGENT-007](#req-agent-007-multi-agent-adaptation-pipeline), [REQ-AGENT-065](#req-agent-065-engineering-constitution-preseeded-to-all-agents), [REQ-AGENT-243](#req-agent-243-humanize-skill-delivery)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-197: Ambient instruction ownership and economy

**Intent:** Always-loaded and path-loaded instructions remain short boundaries, while detailed procedures stay with their owning skills and runtime components.

**Applies To:** Agent

**Acceptance Criteria:**

1. Both Pi modes receive concise bootstrap and response guidance: match detail to request and stakes, distinguish evidence from uncertainty and lead with failed checks. State results or required action in assistant text before ending a Goal, not solely in its brief tool message. <!-- @impl: preseed/agents/pi/manifest.json::SYSTEM.md --> <!-- @manual -->
2. Detailed Git, review, CI, Graphify build, Todo, local-check, design, platform, memory-capture, and enforcement mechanics remain with their existing owners. <!-- @manual -->
3. Report meaningful changes, decisions and blockers without repeating settled scope or obvious non-actions. Keep required disclosures. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Continuity --> <!-- @manual -->

**Constraints:**

- Ambient prose reduction cannot weaken executable guards or remove a required route.
- Content wording, headings, and byte/token counts remain manual concerns rather than tests.

**Priority:** P1

**Dependencies:** [REQ-AGENT-065](#req-agent-065-engineering-constitution-preseeded-to-all-agents), [REQ-AGENT-196](#req-agent-196-repository-led-technology-guidance)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-201: Ambient Cloudflare environment routing

**Intent:** Compact environment guidance establishes safe Cloudflare defaults without assuming the user's expertise or hiding hard boundaries.

**Applies To:** Agent

**Acceptance Criteria:**

1. Preference-free new projects default to Cloudflare and load `cloudflare-stack` before architecture selection. <!-- @impl: preseed/agents/claude/rules/cloudflare-environment.md::Cloudflare environment --> <!-- @manual -->
2. Environment guidance blocks local GUI launches while preserving authorized Browser Run. <!-- @impl: preseed/agents/claude/rules/cloudflare-environment.md::Session constraints --> <!-- @manual -->
3. Environment guidance requires Git over HTTPS rather than SSH keys. <!-- @impl: preseed/agents/claude/rules/cloudflare-environment.md::Session constraints --> <!-- @manual -->
4. Environment guidance uses the GitHub noreply address rather than the user's private email for Git identity. <!-- @impl: preseed/agents/claude/rules/cloudflare-environment.md::Session constraints --> <!-- @manual -->
5. Environment guidance preserves safe secret piping and non-commitment. <!-- @impl: preseed/agents/claude/rules/cloudflare-environment.md::Session constraints --> <!-- @manual -->
6. Hard boundaries are reported honestly with the closest safe alternative. <!-- @impl: preseed/agents/claude/rules/cloudflare-environment.md::Cloudflare environment --> <!-- @manual -->

**Constraints:** Environment routing does not replace focused platform skills.

**Priority:** P1

**Dependencies:** [REQ-AGENT-197](#req-agent-197-ambient-instruction-ownership-and-economy)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-202: Ambient Cloudflare Workers routing

**Intent:** Path-scoped Workers guidance routes platform work to current official sources and repository-approved tooling.

**Applies To:** Agent

**Acceptance Criteria:**

1. Cloudflare Workers guidance retrieves current official documentation before choosing APIs, limits, signatures, or configuration. <!-- @impl: preseed/agents/claude/rules/cloudflare-workers.md::Cloudflare Workers routing --> <!-- @manual -->
2. Workers tooling uses repository-pinned versions through approved execution paths. <!-- @impl: preseed/agents/claude/rules/cloudflare-workers.md::Cloudflare Workers routing --> <!-- @manual -->
3. Workers compatibility settings remain unchanged unless the requested work requires an update verified against current documentation. <!-- @impl: preseed/agents/claude/rules/cloudflare-workers.md::Cloudflare Workers routing --> <!-- @manual -->

**Constraints:** Path routing does not authorize local builds, development servers, or deployments.

**Priority:** P1

**Dependencies:** [REQ-AGENT-197](#req-agent-197-ambient-instruction-ownership-and-economy)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-203: Ambient memory and Vault routing

**Intent:** Compact memory guidance routes explicit durable-context work without duplicating runtime-owned automation.

**Applies To:** Agent

**Acceptance Criteria:**

1. Memory guidance routes explicit memory and Vault requests without requiring a graph query before unrelated work. <!-- @impl: preseed/agents/claude/rules/memory.md::Memory and Vault routing --> <!-- @manual -->
2. Ambient memory guidance never duplicates runtime-owned capture or extraction dispatch. <!-- @impl: preseed/agents/claude/rules/memory.md::Memory and Vault routing --> <!-- @manual -->

**Constraints:** Current source outranks remembered context.

**Priority:** P1

**Dependencies:** [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify), [REQ-AGENT-197](#req-agent-197-ambient-instruction-ownership-and-economy)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-204: Ambient enforcement routing

**Intent:** Compact discipline rules retain enforcement triggers and ownership without duplicating specialist procedures.

**Applies To:** Agent

**Acceptance Criteria:**

1. Specification guidance retains its workflow and enforcement routes. <!-- @impl: preseed/agents/claude/rules/spec-discipline.md::Specification discipline --> <!-- @manual -->
2. Documentation guidance retains its enforcement route. <!-- @impl: preseed/agents/claude/rules/documentation-discipline.md::Documentation discipline --> <!-- @manual -->
3. Test guidance retains its enforcement route. <!-- @impl: preseed/agents/claude/rules/tdd-discipline.md::Test discipline --> <!-- @manual -->
4. Durable note requests retain their note-capture route. <!-- @impl: preseed/agents/claude/rules/vault-note-capture.md::Vault note capture --> <!-- @manual -->
5. PR-boundary documentation review launches with the other required lanes. <!-- @impl: preseed/agents/claude/rules/documentation-discipline.md::Documentation discipline --> <!-- @manual -->
6. Root-owned `/sdd clean` applies specification fixes before documentation checks. <!-- @impl: preseed/agents/claude/rules/documentation-discipline.md::Documentation discipline --> <!-- @manual -->

**Constraints:** Enforcement rules route to specialist owners rather than restating their manifests.

**Priority:** P1

**Dependencies:** [REQ-AGENT-197](#req-agent-197-ambient-instruction-ownership-and-economy)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-342: Pi local disk pressure warning

**Intent:** Give the root agent time to limit writes before local capacity exhaustion interrupts transcript or Goal persistence.

**Applies To:** Agent

**Acceptance Criteria:**

1. Both Pi modes sample workspace, session directory and temporary filesystems at startup and every 30 seconds, even idle, including in user forks. <!-- @impl: preseed/agents/pi/extensions/disk-pressure.ts::sample --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: idle sampling reports available bytes and inodes without waking Pi) --> <!-- @impl: preseed/agents/pi/extensions/disk-pressure.ts::diskPressure --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: user forks receive startup and idle pressure alerts) -->
2. Send one alert per episode. Rearm when all sampled locations confirm at least 10% free for bytes and reported inodes. A failed read cannot establish recovery or hide pressure on another filesystem. <!-- @impl: preseed/agents/pi/extensions/disk-pressure.ts::diskPressure --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: only confirmed recovery rearms a pressure episode) -->
3. Sampling does not overlap or keep the process alive; replacement and shutdown retire the timer and fence outstanding results. <!-- @impl: preseed/agents/pi/extensions/disk-pressure.ts::diskPressure --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: child and retired sessions cannot emit stale alerts or overlap samples) --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: context recovery never leaks a retired warning into a child or replacement) -->
4. A rejected alert submission warns once without exposing raw paths or errors and can retry under continued pressure. Pi owns subsequent persistence errors. <!-- @impl: preseed/agents/pi/extensions/disk-pressure.ts::diskPressure --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: failed alert warns once and retries until accepted) --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: warning survives unavailable UI without leaking the failed path) -->
5. Direct the agent to pause large writes, check space and inodes, bound temporary work and reclaim only verified inactive agent-owned scratch or disposable regenerable caches. Uncertain ownership requires escalation, not deletion. <!-- @impl: preseed/agents/pi/extensions/disk-pressure.ts::guidance --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: cleanup guidance limits writes and protects active or unverified data) -->
6. At ≥95% byte or inode use, send hidden context naming locations, resource and available capacity without input, another turn or settlement. Refresh compacted context without another transcript entry, retaining each unreadable location’s last confirmed pressure until measured usage falls below 95%. <!-- @impl: preseed/agents/pi/extensions/disk-pressure.ts::sample --> <!-- @impl: preseed/agents/pi/extensions/disk-pressure.ts::diskPressure --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: idle sampling reports available bytes and inodes without waking Pi) --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: idle and active disk warnings reach Pi requests across compaction without extra turns or entries) --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: context recovery never leaks a retired warning into a child or replacement) -->
7. Background agents start no monitor. <!-- @impl: preseed/agents/pi/extensions/disk-pressure.ts::diskPressure --> <!-- @test: host/__tests__/pi-disk-pressure.test.js (REQ-AGENT-342: child and retired sessions cannot emit stale alerts or overlap samples) -->

**Constraints:**

- The monitor never deletes files, follows links for cleanup, starts a model run or changes Goal or Loop.
- Successful notification produces no chat row.
- Protect active jobs, runtime and SDK caches, Git, transcripts, recovery material and user data.
- Local headroom neither measures R2 quota nor guarantees successful writes.

**Priority:** P1

**Dependencies:** [REQ-AGENT-004](#req-agent-004-two-session-modes-standard-and-pro)

**Verification:** Automated: [Pi local disk pressure](../../host/__tests__/pi-disk-pressure.test.js)

**Status:** Implemented

---

### REQ-AGENT-337: Pi background inference watchdog

**Intent:** Bound stalled inference without mistaking streaming activity for progress or duplicating recovery.

**Applies To:** Agent

**Acceptance Criteria:**

1. A monitored run still awaiting its first tool after 90 seconds of execution requests cancellation. <!-- @test: host/__tests__/pi-watchdog.test.js (REQ-AGENT-337: session setup consumes the first-tool deadline and settles before failure) --> <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::layouts = 90_000 --> <!-- @test: host/__tests__/pi-watchdog.test.js (REQ-MEM-016: streaming does not extend first-tool time or release an unsettled worker) -->
2. After active tools finish, a monitored run has 180 seconds to start another tool or finish. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::layouts = 180_000 --> <!-- @test: host/__tests__/pi-watchdog.test.js (REQ-AGENT-068: active tools suspend inference time and healthy CI can exceed ten minutes) -->
3. Maintenance and reviewer runs request cancellation at ten minutes of execution, including tool time. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::layouts = 600_000 --> <!-- @test: host/__tests__/pi-watchdog.test.js (REQ-AGENT-068: active tools suspend inference time and healthy CI can exceed ten minutes) -->
4. A timeout reaches the existing recovery owner as a failure only after the cancelled attempt settles. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::layouts = const result = await this.withToolPriority --> <!-- @test: host/__tests__/pi-watchdog.test.js (REQ-MEM-016: streaming does not extend first-tool time or release an unsettled worker) -->
5. Three consecutive watchdog timeouts stop replacement of the affected request or review lane. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionDue --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-watchdog.test.js (REQ-MEM-015: maintenance owners count consecutive stalls once across duplicate delivery and respect stop) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: a completed reviewer without a verdict can be replaced without repeating siblings or CI) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: a stalled CI monitor cannot overlap or launch a fourth attempt) -->

**Constraints:**

- Only background `memory-capture`, `vault-extract`, `transcript-trim`, `code-reviewer`, `spec-reviewer`, `doc-updater` and `ci-monitor` runs are monitored.
- Streaming activity does not advance tool progress or extend deadlines.
- Reviewers retain the 15-minute launch limit; CI retains its independent command limit.
- Cancellation cannot authorize overlapping attempts, replay committed work or supply a verdict.

**Priority:** P1

**Dependencies:** [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation), [REQ-AGENT-068](#req-agent-068-independent-pi-ci-monitoring), [REQ-MEM-015](memory.md#req-mem-015-pi-extraction-transcript-visibility-and-child-session-guard)

**Verification:** Automated: [watchdog](../../host/__tests__/pi-watchdog.test.js), [review protocol](../../host/__tests__/pi-review-protocol.test.js)

**Status:** Implemented

---

### REQ-AGENT-053: Pi Native Review Result Correlation

**Intent:** Pi review completion must be proven only by visible public reviewer calls and their correlated successful terminal evidence in the root transcript.

**Applies To:** User

**Acceptance Criteria:**

1. Only eligible public reviewer calls after the latest successful delivery-or-clone boundary can satisfy its review window; ordinary activity remains inside that window. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-055/REQ-AGENT-063: keeps ordinary GitHub activity inside the active delivery window) -->
2. An exact reviewer launch on the active branch becomes terminal at the first correlated successful notification, public result retrieval, or persisted native completion. Local review credits only on-time finishes with a verdict and report body; equivalent evidence does not reopen the boundary. <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: a completed reviewer without a verdict can be replaced without repeating siblings or CI) --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-053/REQ-AGENT-059: correlates successful native notifications by XML tool-use-id) --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-098: first public reviewer result keeps published triage eligible after later terminal evidence) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-053 AC2: recovers an exact reviewer completion without its notification) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: completion credit uses finish time rather than timer callback order) -->
3. Each standard local Pi reviewer has an outer limit of 15 minutes from its individual launch receipt, including queue time and blocked tools. At expiry Pi requests cancellation if still running or queued and alerts the owning session with the lane, PR, and exact head. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: a queued reviewer times out before a blocked sibling finishes) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: completion credit uses finish time rather than timer callback order) -->
4. A successful completion, even if delayed, acknowledges only the exact reviewed head while it remains authoritative, never a replacement head. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (does not emit FIX when exact head drifts before marker write) -->
5. Pi notifies the owner once per incomplete reviewer attempt, including each incomplete reviewer launched in the same message. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: reviewers launched in one message recover independently across the original deadlines) -->
6. After each completed tool batch, native terminal announcements for runs that are neither claimed, consumed, nor superseded reach the next model request despite queued follow-ups. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::patchPiSubagentsNotifications --> <!-- @test: host/__tests__/pi-subagents-notifications.test.js (REQ-AGENT-053: queued parent follow-ups cannot starve completion past the next safe turn) --> <!-- @test: host/__tests__/pi-subagents-notifications.test.js (Task118: result consumed by a tool in the same batch is not announced) --> <!-- @test: host/__tests__/pi-subagents-notifications.test.js (Task118: claimed and consumed outcomes are suppressed both at enqueue and at flush) --> <!-- @test: host/__tests__/pi-subagents-notifications.test.js (REQ-AGENT-053: a resume does not announce a superseded run as live progress) -->
7. Pi retains the round, other reviews and CI for replacement of only the exact uncredited lanes: settled incomplete reviewers, their settled failed replacements or, in a timeout-retained round, settled timed-out or failed reviewers. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: reviewers launched in one message recover independently across the original deadlines) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: a completed reviewer without a verdict can be replaced without repeating siblings or CI) --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: a queued reviewer times out before a blocked sibling finishes) -->

**Constraints:**

- Native Pi task transcripts remain ordinary Pi history, not Codeflare review state.

**Priority:** P1

**Dependencies:** [REQ-AGENT-040](#req-agent-040-pr-boundary-lane-classification-and-agent-dispatch)

**Verification:** Automated: [pi-review-protocol.test.js](../../host/__tests__/pi-review-protocol.test.js), [enforce-review-spawn.test.js](../../host/__tests__/enforce-review-spawn.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts), [pi-subagents-notifications.test.js](../../host/__tests__/pi-subagents-notifications.test.js)

**Status:** Implemented

---
### REQ-AGENT-055: Pi Session-Scoped Review Window

**Intent:** Pi review completion must use the latest root-transcript boundary and correlated reviewer terminal evidence as its complete session-scoped window, without pending JSON, roll-forward state, or a merge interceptor.

**Applies To:** User

**Acceptance Criteria:**

1. Completion for an earlier reminder never acknowledges a replacement PR head. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (does not emit FIX when exact head drifts before marker write) -->
2. Child sessions and shutdown cannot acknowledge active review. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (fails closed for child sessions, GitHub outages, and unrelated pushes) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (clears stopped or failed work without missing-work output) --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (REQ-AGENT-055 AC2: rejects $choice after $change during $phase) -->

**Constraints:**

- Pi has no merge-command gate; after a merge, review is discovered only from synchronized checked-out-branch state under [REQ-AGENT-121](#req-agent-121-checked-out-branch-boundary-synchronization).

**Priority:** P1

**Dependencies:** [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions), [REQ-AGENT-040](#req-agent-040-pr-boundary-lane-classification-and-agent-dispatch), [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation), [REQ-AGENT-082](#req-agent-082-pi-review-range-selection)

**Verification:** Automated: [enforce-review-spawn.test.js](../../host/__tests__/enforce-review-spawn.test.js), [operator-review-selector.test.ts](../../src/__tests__/lib/operator-review-selector.test.ts), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts)

**Status:** Implemented

---
<a id="req-agent-056-pi-local-statusline-footer"></a>

### REQ-AGENT-056: Pi Terminal UI and Session Status

**Intent:** Pi users receive the approved native terminal presentation and visible extension-owned statuses in both product modes.

**Applies To:** User

**Acceptance Criteria:**

1. Both modes enable one installed Open TUI header, footer and prompt editor. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::default --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-056: fresh startup supplies exactly the reviewed adapter-owned package filter) --> <!-- @manual: Confirm native header/footer/editor activation in both packaged session modes and terminal-only settings. -->
2. Native footer statuses retain other extensions' nonempty statuses alongside session context without empty status-only rows. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::refreshStatus --> <!-- @manual: Confirm other extension statuses remain visible without empty status-only rows in the packaged terminal. -->
3. Footer lines fit the visible width without leaking ANSI styling across clipped or wrapped statuses. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::terminalContext --> <!-- @manual: Check colored statuses at desktop and narrow terminal widths for clipping and style bleed. -->

4. Unsafe or malformed Open TUI configuration stays unchanged and skips activation with a content-free warning. Pi shows its built-in header. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::validateConfig --> <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::default --> <!-- @manual: Follow the Open TUI fallback check in Native Pi terminal acceptance. -->
5. In Code with valid Open TUI configuration, the prompt shows Pi’s default animated Braille spinner while Pi works. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::default --> <!-- @test: preseed/agents/pi/test/startup-header.test.mjs (REQ-AGENT-056 AC5: keeps Pi’s default working spinner in Code) -->
6. Use stock Open TUI context handling. Unchanged physical-model redraws reuse usage. The enabled percentage and bar reflect current context after changes to session history, model or window when available and space allows. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::terminalContext --> <!-- @test: preseed/agents/pi/test/startup-header.test.mjs (REQ-AGENT-056 AC6: stock footer reuses unchanged context and refreshes the bar on actual changes) -->
7. In Code with Open TUI active, its standalone footer retains the working/done state and elapsed time where space allows. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::default --> <!-- @test: preseed/agents/pi/test/startup-header.test.mjs (REQ-AGENT-056 AC5: keeps Pi’s default working spinner in Code) -->

**Constraints:**

- Open TUI alone owns terminal renderers; RPC, print and background sessions run no terminal handlers, project probes or settings overlay.
- Cosmetic metadata/configuration failures must not block agent execution.
- Entrypoint alone enforces owned startup preferences; the terminal adapter validates configuration without writing it.
- Native context/model rendering remains upstream-owned.

**Priority:** P2

**Dependencies:** [REQ-AGENT-004](#req-agent-004-two-session-modes-standard-and-pro), [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-AGENT-221](#req-agent-221-pi-startup-presentation-preferences)

**Verification:** Automated: [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js), [startup-header.test.mjs](../../preseed/agents/pi/test/startup-header.test.mjs); Manual: [Native Pi terminal acceptance](../../documentation/references/pi-packages.md#native-pi-terminal-acceptance)

**Status:** Implemented

---

### REQ-AGENT-359: Pi terminal workflow labels

**Intent:** Distinguish active and paused workflows at a glance in both terminal modes.

**Applies To:** User

**Acceptance Criteria:**

1. Loop and Validator independently show `loop - active` or `loop - paused` and `validator - active` or `validator - paused`, without timers. Show only available workflows for the current session, including after reload. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::default --> <!-- @test: src/__tests__/lib/local-statusline-repo.test.ts (REQ-AGENT-056 AC8: shows active and paused workflows without timers alongside Goal) --> <!-- @test: src/__tests__/lib/local-statusline-repo.test.ts (REQ-AGENT-056 AC8: %s belongs only to the current terminal session) -->
2. Group Goal, Loop and Validator in that order before MCP, separate from the repository label. Goal keeps its elapsed time. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::default --> <!-- @test: host/__tests__/pi-workflow-footer.test.js (REQ-AGENT-056 AC8: native footer groups Goal, Loop and Validator before MCP) -->

**Constraints:** Use the existing native footer.

**Priority:** P2

**Dependencies:** [REQ-AGENT-056](#req-agent-056-pi-terminal-ui-and-session-status)

**Verification:** Automated: [Workflow state](../../src/__tests__/lib/local-statusline-repo.test.ts), [Native footer order](../../host/__tests__/pi-workflow-footer.test.js)

**Status:** Implemented

---

### REQ-AGENT-267: Repository-only Pi session status

**Intent:** Codeflare contributes repository context without replacing native terminal context/model display or modifying routing identity.

**Applies To:** User

**Acceptance Criteria:**

1. The `codeflare-session` status shows only repository and branch, or is absent when no repository resolves; it adds no context percentage, model or thinking-effort text and changes no routing identity. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::repositoryLabel --> <!-- @test: src/__tests__/lib/local-statusline-repo.test.ts (REQ-AGENT-056 AC2: publishes repository only without duplicate context, model or effort facts) --> <!-- @manual: Confirm repository-only Codeflare status alongside native context/model display in the packaged terminal. -->
2. Outside Git, the repository label falls back to the active repository established by successful tool execution. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::repositoryLabel --> <!-- @impl: preseed/agents/pi/extensions/active-repo-memory.ts::rememberActiveRepo --> <!-- @test: src/__tests__/lib/local-statusline-repo.test.ts (REQ-AGENT-056 AC3: resolves session then context repository before remembered fallback, including detached and unborn heads) -->
3. The last-resort repository hint is display-only. It requires a `.git` entry and a path equal to or lexically beneath a session root; it grants no routing or repository authority. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::sentinelRepoForDisplay --> <!-- @test: src/__tests__/lib/local-statusline-repo.test.ts (REQ-AGENT-056 AC4: sentinel fallback accepts only in-root Git repos and never changes sentinel data) -->
4. Repository status is checked asynchronously at startup, resource discovery, after tool completion and every 15 seconds for external changes. Model, effort and routine turn events do not trigger probes. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::FALLBACK_INTERVAL_MS = 15_000 --> <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::default --> <!-- @test: src/__tests__/lib/local-statusline-repo.test.ts (REQ-AGENT-267 AC4: refreshes after tools and on the slower idle fallback) --> <!-- @test: src/__tests__/lib/local-statusline-repo.test.ts (REQ-AGENT-056 AC3: resolves session then context repository before remembered fallback, including detached and unborn heads) -->
5. Only changed repository labels are published. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::refreshStatus --> <!-- @test: src/__tests__/lib/local-statusline-repo.test.ts (REQ-AGENT-267 AC5: does not republish a stable label after a completed refresh) -->
6. Shutdown clears the status and stops checks. Stopped or replaced sessions cannot publish late results. <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::stop --> <!-- @impl: preseed/agents/pi/extensions/local-statusline.ts::refreshStatus --> <!-- @test: src/__tests__/lib/local-statusline-repo.test.ts (REQ-AGENT-267 AC6: replacement and shutdown prevent stale status publication) -->

**Constraints:**

- Open TUI alone owns rendering.
- RPC, print and background sessions perform no repository probes for display.
- Cosmetic metadata failures never block execution.

**Priority:** P2

**Dependencies:** [REQ-AGENT-056](#req-agent-056-pi-terminal-ui-and-session-status)

**Verification:** Automated: [local-statusline-repo.test.ts](../../src/__tests__/lib/local-statusline-repo.test.ts); Manual: [Native Pi terminal acceptance](../../documentation/references/pi-packages.md#native-pi-terminal-acceptance)

**Status:** Implemented

---

### REQ-AGENT-221: Pi startup presentation preferences

**Intent:** Fresh and restored workplaces receive the approved terminal preferences on every startup without losing unrelated settings or user data.

**Applies To:** User

**Acceptance Criteria:**

1. Every container startup enforces enabled Open TUI, English, ASCII icons, block cursor, two-line thinking peek, inline footer off, session/context/extension footer segments and the context bar on, live TPS off and other owned footer segments off. <!-- @impl: entrypoint.sh::configure_pi_open_tui --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-056 AC1: enforces the approved Open TUI settings on fresh and restored startup without changing unrelated data) -->
2. Telemetry master is disabled; its TPS, TTFT, duration, tokens, stalls and cost switches remain enabled but inactive. <!-- @impl: entrypoint.sh::configure_pi_open_tui --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-056 AC1: enforces the approved Open TUI settings on fresh and restored startup without changing unrelated data) -->
3. Enforcement preserves unrelated root and nested preferences and adjacent user data through a private atomic replacement. <!-- @impl: entrypoint.sh::configure_pi_open_tui --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-056 AC1: enforces the approved Open TUI settings on fresh and restored startup without changing unrelated data) -->
4. Malformed, nonobject or nested-invalid configurations, symlinks and nonregular files remain unchanged, with content-free warnings that do not block startup. <!-- @impl: entrypoint.sh::configure_pi_open_tui --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-056 AC1: preserves malformed or unsafe Open TUI configuration with a content-free warning) -->
5. The managed Code Mode default shows the startup header without listing model scope or loaded context, skills, prompts and extensions. Trusted project settings and explicit verbose startup can override the default. Model cycling and resource loading are unchanged. <!-- @impl: entrypoint.sh::configure_pi_packages_and_review_inventory --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-221: startup keeps only the Pi header without changing model scope) --> <!-- @manual: Verify inventory visibility, model cycling and resource availability using the linked terminal acceptance procedure. -->
6. With Open TUI active, the border title reads `CODEFLARE` with the Pi version when space allows. The header fits the supplied width and retains its closing corner in the bordered layout. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::brandHeaderLine = CODEFLARE --> <!-- @test: preseed/agents/pi/test/startup-header.test.mjs (REQ-AGENT-221 AC6: renders the branded Open TUI header at narrow and wide widths) --> <!-- @manual: Verify the title and layout in the linked terminal acceptance procedure. -->
7. In the bordered Open TUI header, the large mark reads `CDFLR` in block lettering. <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::brandHeaderLine --> <!-- @impl: preseed/agents/pi/extensions/startup-header.ts::BLOCK_MARK --> <!-- @test: preseed/agents/pi/test/startup-header.test.mjs (REQ-AGENT-221 AC6: renders the branded Open TUI header at narrow and wide widths) --> <!-- @manual: Verify the block lettering in the linked terminal acceptance procedure. -->

**Constraints:** Entrypoint alone enforces owned startup preferences; the terminal adapter validates configuration without writing it.

**Priority:** P2

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth)

**Verification:** Automated: [Open TUI settings](../../host/__tests__/entrypoint-runtime-behavior.test.js), [startup preference](../../host/__tests__/pi-settings-packages.test.js), [header rendering](../../preseed/agents/pi/test/startup-header.test.mjs); Manual: [Native Pi terminal acceptance](../../documentation/references/pi-packages.md#native-pi-terminal-acceptance)

**Status:** Implemented

---

### REQ-AGENT-059: Pi Native Review Findings Handoff

**Intent:** Reviewer findings must reach the main session through each native subagent result, without Codeflare-owned result files, summaries, severity parsing, or an automatic fix state machine.

**Applies To:** User

**Acceptance Criteria:**

1. The main session can retrieve each completed reviewer’s full findings intact through the [pinned native result tool](https://github.com/gotgenes/pi-packages/blob/2d621365b4b25892e9286837da81d74a0572f752/packages/pi-subagents/src/tools/get-result-tool.ts#L60) for that exact launch, even when the notification shows only a preview. <!-- @impl: host/__fixtures__/pi-subagents-27.0.0-source.json::execute --> <!-- @test: host/__tests__/pi-subagents-notifications.test.js (REQ-AGENT-059 AC1: native retrieval delivers findings beyond the completion preview) -->

**Constraints:**

- Review correlates returned results to the exact launch for completion proof under [REQ-AGENT-053 AC2](#req-agent-053-pi-native-review-result-correlation). <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-098: first public reviewer result keeps published triage eligible after later terminal evidence) -->
- The main session must retrieve any missing full findings from the exact finished launch before triage.
- The Review plan explains how to activate the retrieval tool if needed and collect the exact finished launch’s result. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful push) -->
- Main-session rules require waiting for every required reviewer before fixing, committing, or pushing.
- The main session verifies and fixes legitimate findings unless the latest user instruction says to wait or not autofix.
- Report-only reviewer types never own a `/review` mutation phase; triage/history/ADR/issue writes route to a non-review mutation agent.

**Priority:** P1

**Dependencies:** [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation), [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch)

**Verification:** Automated: [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts), [pi-subagents-notifications.test.js](../../host/__tests__/pi-subagents-notifications.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts)

**Status:** Implemented

---

### REQ-AGENT-232: Executable Review and SDD Work Sets

**Intent:** Review and SDD entry points dispatch executable work sets with validated diff ancestry, lane-owned hunks and explicit all-scope semantics.

**Applies To:** User

**Acceptance Criteria:**

1. Every ranged PR-boundary plan carries the executable diff work-set contract. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @impl: preseed/agents/pi/extensions/review-scope.ts::scopeContract --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful push) -->
2. `/review` maps valid diff and all flags to their executable work sets. An unsupported or conflicting scope anywhere in the command prevents dispatch. <!-- @impl: preseed/agents/pi/extensions/review-command.ts::reviewCommandDecision --> <!-- @impl: preseed/agents/pi/extensions/review-scope.ts::scopeContract --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (AC3: resolves /review diff and all into executable work-set contracts) --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-050 AC3/REQ-AGENT-232 AC2: rejects /review "%s" without tool activation or prompt dispatch) -->
3. `/sdd clean` rejects invalid scope flags before dispatching its resolved work set. <!-- @impl: preseed/agents/pi/extensions/sdd-helpers.ts::sddCommandDecision --> <!-- @impl: preseed/agents/pi/extensions/sdd-helpers.ts::sddWorkflowScopeText --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (dispatches the resolved /sdd clean work set and rejects ambiguous scope flags) -->
4. The shared packet builder validates diff ancestry and returns only lane-owned changed hunks. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs::buildReviewPacket --> <!-- @manual -->
5. All scope returns the tracked lane tree without a diff patch. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs::buildReviewPacket --> <!-- @manual -->

**Constraints:**

- Main-session rules require waiting for every required reviewer before fixing, committing, or pushing.
- The main session verifies and fixes legitimate findings unless the latest user instruction says to wait or not autofix.
- Report-only reviewer types never own a `/review` mutation phase; triage/history/ADR/issue writes route to a non-review mutation agent.

**Priority:** P1

**Dependencies:** [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation), [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch)

**Verification:** Automated: [pi-review-scope.test.ts](../../src/__tests__/lib/pi-review-scope.test.ts), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented
---

<a id="req-agent-063-pr-boundary-command-parsing"></a>
### REQ-AGENT-063: PR-Boundary Candidate Detection

**Intent:** Pi identifies executable push, PR-create, and clone boundaries across supported shell tool-result surfaces without treating ordinary Git or GitHub activity as review ingress.

**Applies To:** User

**Acceptance Criteria:**

1. Only successful supported shell results can expose a launch candidate. Local Pi may read branch and PR state before a supported compound creation, but cannot launch at preflight. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/boundary-classifier.cjs::boundaryOf --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-063 AC1/AC4: exposes boundary commands only from successful supported shell results) --> <!-- @test: preseed/agents/pi/test/operator-review-selection.test.mjs (REQ-AGENT-036: compound PR creation used by #1617 (${scenario})) -->
2. Commands are recognized only at executable shell command boundaries, so quoted text and heredoc bodies remain inert. <!-- @impl: preseed/agents/pi/extensions/guard-helpers.ts::executableShellCommands --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @manual -->
3. Candidate detection never decides PR eligibility; [REQ-AGENT-121](#req-agent-121-checked-out-branch-boundary-synchronization) performs the authoritative branch-and-head check. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (rejects delivery commands targeting another branch, PR, or repository) -->
4. Supported shell surfaces are Bash, shell `ctx_execute`, and `ctx_batch_execute`. <!-- @impl: preseed/agents/pi/extensions/active-repo-memory.ts::shellInvocations --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-063 AC1/AC4: exposes boundary commands only from successful supported shell results) -->

**Constraints:**

- Boundary detection remains structural and cheap.
- Ordinary eligibility uses GitHub PR state, the checked-out branch, and exact local-head equality. Pinned delivery also requires [REQ-AGENT-036 AC7](#req-agent-036-pr-boundary-review-trigger-conditions).

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js), [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts), [Pi review selection](../../preseed/agents/pi/test/operator-review-selection.test.mjs); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---
### REQ-AGENT-064: Connect to Cloudflare via OAuth

**Intent:** In every deployment mode, a configured Cloudflare OAuth client lets each user authorize their own account without pasting a token or borrowing platform credentials.

**Applies To:** User

**Acceptance Criteria:**

1. The Cloudflare OAuth integration supports authorize, exchange, refresh, and revoke. <!-- @impl: src/lib/cloudflare-token.ts::postToken --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (CloudflareOAuthProvider) -->
2. Cloudflare Connect and disconnect require active-user authorization; pending or blocked users cannot use them in app-owned OIDC modes. The callback authenticates the live session before code exchange; fixed early redirects are public. Credentials never reach the browser. <!-- @impl: src/routes/cloudflare.ts::app --> <!-- @impl: src/middleware/auth.ts::requireActiveUser --> <!-- @impl: src/routes/cloudflare-auth.ts::app --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (GET /auth/cloudflare/connect/callback) --> <!-- @test: src/__tests__/middleware/auth-saas.test.ts (requireActiveUser / REQ-AUTH-005 AC2 (active-tier check, PENDING/BLOCKED responses, outside-SaaS and authMiddleware backward compatibility)) -->
3. On OAuth success, save the new grant. Across all account pages, retain the prior eligible account or select the sole eligible account. Eligibility requires grant access and compliance with the optional account policy ([REQ-SETUP-031](setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) AC2). <!-- @impl: src/lib/cloudflare-token.ts::connectCloudflare --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (GET /auth/cloudflare/connect/callback) --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-064 AC3: reauthorization routes and reports the account for a prior selection of %s) -->
4. A currently valid token is returned, refreshed within the skew window, and fails closed rather than returning a stale token. <!-- @impl: src/lib/cloudflare-token.ts::getValidCloudflareToken --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (getValidCloudflareToken) -->
5. With custom scopes off, the server maps the connect URL's `tier` to the OAuth `scope`, with every tier requesting `workers-scripts.admin` instead of `workers-scripts.write`, plus `analytics.read` for zone analytics and `offline_access` for refresh. <!-- @impl: src/lib/oauth-scopes.ts::cloudflareScopeForTier --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-064 AC5: requests Workers Admin, Analytics read and offline access in every Cloudflare tier) -->
6. Enterprise supports configured owner Cloudflare OAuth, including its visibility in Settings, independently of administrator Browser Run configuration ([REQ-BROWSER-007](browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token)). <!-- @impl: src/lib/cloudflare-token.ts::getCloudflareProvider --> <!-- @impl: src/routes/cloudflare.ts::app --> <!-- @impl: src/routes/cloudflare-auth.ts::app --> <!-- @impl: src/lib/browser-render-token.ts::applyEnterpriseBrowserToken --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (resolves the configured OAuth client in every deployment mode: %j) --> <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @test: web-ui/src/__tests__/components/enterprise-surface-suppression.test.tsx (REQ-AGENT-018/064: Integrations is not Enterprise-suppressed) -->
7. The callback rejects forged, expired, or replayed OAuth state before exchanging the code. Valid state is signed, single-use and bound to the initiating owner's bucket. <!-- @impl: src/routes/cloudflare-auth.ts::app --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (GET /auth/cloudflare/connect/callback) -->

**Constraints:**

- Waiting requests for the preceding revision reuse the committed renewal without another exchange only while it remains current and valid. <!-- @impl: src/container/index.ts::refreshOwnedCloudflareDeployKeys --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (REQ-AGENT-018: concurrent Cloudflare callers reuse only a current renewal (%s)) -->
- One OAuth client per operator account; each user authorizes their own Cloudflare account.
- The operator's OAuth client must be registered with `token_endpoint_auth_method = client_secret_post`.
- Only the secret returned at Cloudflare OAuth client creation authenticates; rotated secrets do not.
- [REQ-AGENT-313](#req-agent-313-cloudflare-custom-oauth-scope-requests) governs custom scope requests. The exact OAuth scope set must be granted on the operator's client — see the [Configuration](../../documentation/lanes/configuration.md) lane and verify against `GET /client/v4/oauth/scopes`.
- Cloudflare Connect callback error messages log only allowlisted OAuth diagnostics and the request ID when available; they exclude provider text, authorization codes and state. <!-- @impl: src/routes/cloudflare-auth.ts::app --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (OAuth callback diagnostics exclude provider text, the code, and state) -->
- Cloudflare’s automatic request-URL retention is outside the application-log guarantee.

**Priority:** P1

**Dependencies:** [REQ-AGENT-029](#req-agent-029-deploy-credential-propagation-to-container), [REQ-AGENT-235](#req-agent-235-cloudflare-oauth-storage-and-exchange-compatibility)

**Verification:** Automated: [cloudflare-token.test.ts](../../src/__tests__/lib/cloudflare-token.test.ts), [cloudflare-oauth.test.ts](../../src/__tests__/routes/cloudflare-oauth.test.ts), [enterprise-surface-suppression.test.tsx](../../web-ui/src/__tests__/components/enterprise-surface-suppression.test.tsx), [Credential owner tests](../../src/__tests__/lib/user-cleanup.test.ts)

**Status:** Implemented

---

### REQ-AGENT-313: Cloudflare custom OAuth scope requests

**Intent:** Use the administrator's saved Cloudflare scope list without adding defaults or exposing the list in connection status.

**Applies To:** User

**Acceptance Criteria:**

1. With custom scopes enabled, the Cloudflare authorization redirect requests exactly the saved list, ignoring `tier` and `scope` query parameters. <!-- @impl: src/routes/cloudflare.ts::app --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-SETUP-030: uses only the saved Cloudflare scopes for Connect and reports custom mode) -->
2. Cloudflare connection status reports that custom scopes apply without returning the saved list. <!-- @impl: src/routes/cloudflare.ts::app --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-SETUP-030: uses only the saved Cloudflare scopes for Connect and reports custom mode) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-AGENT-064](#req-agent-064-connect-to-cloudflare-via-oauth), [REQ-SETUP-030](setup.md#req-setup-030-custom-integration-oauth-scopes)

**Verification:** Automated: [cloudflare-oauth.test.ts](../../src/__tests__/routes/cloudflare-oauth.test.ts)

**Status:** Implemented

---

<a id="req-agent-239-cloudflare-oauth-account-selection-and-retry"></a>
### REQ-AGENT-239: Cloudflare OAuth recovery preserves saved authorization

**Intent:** Owners can retry failed Cloudflare authorization without losing a working connection.

**Applies To:** User

**Acceptance Criteria:**

1. A failed or incomplete account lookup leaves the saved grant and selection usable. <!-- @impl: src/lib/cloudflare-token.ts::connectCloudflare --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-239 AC2/3: %s leaves the existing grant usable) -->
2. A grant with no eligible accounts does not replace the saved connection. Eligibility requires grant access and permission under the [optional allowlist](setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts). <!-- @impl: src/lib/cloudflare-token.ts::connectCloudflare --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-239 AC2/3: %s leaves the existing grant usable) --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-SETUP-031: filters mixed grants, preserves a prior grant on rejection and enforces a changed account policy) -->
3. The app and Guided Setup show the returning user a safe, dismissible failure reason and offer retry without disconnecting. Explicit provider unavailability advises retrying later. Dashboard failures open Integrations only on request. <!-- @impl: web-ui/src/lib/cloudflare-oauth-return.ts::cloudflareRetryMessage --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (returns only the safe outcome for provider error %s before exchange) --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (returns the provider outage outcome after a failed exchange without replacing the saved grant) --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (REQ-AGENT-239: dismisses Guided Setup failure feedback without losing retry) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (dismisses the Cloudflare connection failure without opening Settings) --> <!-- @impl: web-ui/src/components/OnboardingPage.tsx::OnboardingPage --> <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-AGENT-239: tells the returning user why Cloudflare Connect failed (%s)) --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (preserves only recognized Cloudflare returns when redirecting to Guided Setup (%s)) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (offers retry beside Cloudflare Connect after an OAuth %s return) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (retries OAuth %s with a saved Guided Setup grant only after explicit tier selection) -->
4. An empty grant suggests an accessible account; an allowlist mismatch suggests an approved account or an admin policy check. Both offer retry without disconnecting. <!-- @impl: src/routes/cloudflare-auth.ts::app --> <!-- @impl: web-ui/src/lib/cloudflare-oauth-return.ts::cloudflareRetryMessage --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-AGENT-239: tells the returning user why Cloudflare Connect failed (%s)) --> <!-- @impl: web-ui/src/components/SettingsPanel.tsx::SettingsPanel --> <!-- @impl: web-ui/src/components/OnboardingPage.tsx::OnboardingPage --> <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (preserves only recognized Cloudflare returns when redirecting to Guided Setup (%s)) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (offers retry beside Cloudflare Connect after an OAuth %s return) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (retries OAuth %s with a saved Guided Setup grant only after explicit tier selection) -->
5. Failed or incomplete account discovery, or no eligible accounts, triggers best-effort revocation of the newly exchanged grant without changing the callback outcome. <!-- @impl: src/lib/cloudflare-token.ts::connectCloudflare --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-239 AC2/3: %s leaves the existing grant usable) -->
6. Guided Setup Retry authorization goes straight to OAuth when custom scopes apply, without disconnecting. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (REQ-AGENT-239: retries with custom scopes and preserves the saved Guided Setup grant) -->
7. A provider scope rejection returns a distinct safe outcome, shows guidance to check the OAuth client's allowed scopes or custom scope configuration, and does not change the saved grant. Cancellation shows no scope warning. <!-- @impl: src/routes/cloudflare-auth.ts::app --> <!-- @impl: web-ui/src/lib/cloudflare-oauth-return.ts::cloudflareRetryMessage --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-239: scope rejection returns only the safe outcome and leaves the saved grant intact) --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-239: token exchange scope rejection preserves the grant and returns only safe detail) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-AGENT-239: tells the returning user why Cloudflare Connect failed (%s)) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (offers retry beside Cloudflare Connect after an OAuth %s return) -->

**Constraints:**

- The saved grant remains intact unless new authorization succeeds; the default retry flow follows [REQ-AGENT-028 AC4–5](#req-agent-028-deploy-credential-token-creation-ux).

**Priority:** P1

**Dependencies:** [REQ-AGENT-018](#req-agent-018-push--deploy-credential-management-ui), [REQ-AGENT-028](#req-agent-028-deploy-credential-token-creation-ux), [REQ-AGENT-064](#req-agent-064-connect-to-cloudflare-via-oauth)

**Verification:** Automated: [cloudflare-oauth.test.ts](../../src/__tests__/routes/cloudflare-oauth.test.ts), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [App.test.tsx](../../web-ui/src/__tests__/components/App.test.tsx), [OnboardingPage.test.tsx](../../web-ui/src/__tests__/components/OnboardingPage.test.tsx)

**Status:** Implemented

---

### REQ-AGENT-262: Cloudflare OAuth account selection return

**Intent:** Owners finish account selection or reload missing choices without repeating authorization or stealing focus.

**Applies To:** User

**Acceptance Criteria:**

1. When choices are available after an account-selection return, Settings → Integrations or the Guided Setup Cloudflare card shows the account picker. <!-- @impl: src/routes/cloudflare-auth.ts::app --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/App.tsx::AppContent --> <!-- @test: src/__tests__/routes/cloudflare-oauth.test.ts (REQ-AGENT-064 AC3: reauthorization routes and reports the account for a prior selection of %s) --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-AGENT-239 AC1: the account-selection return opens Integrations and lets the owner pick an account) --> <!-- @test: web-ui/src/__tests__/components/App.test.tsx (preserves only recognized Cloudflare returns when redirecting to Guided Setup (%s)) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (shows the existing Cloudflare account picker on a Guided Setup account-selection return) -->
2. After an account-selection return, a connected card with neither a selected account nor choices offers Retry loading accounts without restarting OAuth. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @impl: web-ui/src/lib/oauth-connections.ts::refreshCloudflare --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-AGENT-239 AC6: Integrations retries loading missing Cloudflare accounts without restarting OAuth) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (reloads missing Cloudflare accounts without restarting OAuth or reclaiming focus from %s) -->
3. When a focused account-reload button is replaced by the picker, focus moves to the picker unless the owner has moved focus elsewhere. <!-- @impl: web-ui/src/components/connect/OAuthConnectCard.tsx::OAuthConnectCard --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-AGENT-239 AC6: Integrations retries loading missing Cloudflare accounts without restarting OAuth) --> <!-- @test: web-ui/src/__tests__/components/OnboardingPage.test.tsx (reloads missing Cloudflare accounts without restarting OAuth or reclaiming focus from %s) -->

**Constraints:** Authorization retry is separate under [REQ-AGENT-239](#req-agent-239-cloudflare-oauth-recovery-preserves-saved-authorization).

**Priority:** P1

**Dependencies:** [REQ-AGENT-064](#req-agent-064-connect-to-cloudflare-via-oauth)

**Verification:** Automated: [cloudflare-oauth.test.ts](../../src/__tests__/routes/cloudflare-oauth.test.ts), [Layout.test.tsx](../../web-ui/src/__tests__/components/Layout.test.tsx), [App.test.tsx](../../web-ui/src/__tests__/components/App.test.tsx), [OnboardingPage.test.tsx](../../web-ui/src/__tests__/components/OnboardingPage.test.tsx)

**Status:** Implemented

---

### REQ-AGENT-235: Cloudflare OAuth storage and exchange compatibility

**Intent:** Cloudflare OAuth preserves existing connections without letting a Cloudflare credential write replace the user's GitHub grant.

**Applies To:** User

**Acceptance Criteria:**

1. Saving a Cloudflare grant preserves a concurrently saved GitHub grant. Both remain readable, with at-rest encryption when configured. <!-- @impl: src/lib/deploy-credentials.ts::writeCloudflareDeployKeys --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (preserves a newly saved encrypted GitHub grant during a concurrent Cloudflare credential save) --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (connects, refreshes, selects and revokes only the owner grant without touching Browser Run or legacy credentials) -->
2. Exchanges use `client_secret_post`. <!-- @impl: src/lib/cloudflare-token.ts::postToken --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (CloudflareOAuthProvider) -->
3. Failed exchanges surface a safe OAuth category and HTTP status, not the provider’s raw description. <!-- @impl: src/lib/cloudflare-token.ts::postToken --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (CloudflareOAuthProvider) -->
4. Existing Cloudflare grants from the shared-record layout remain usable without reauthorization. <!-- @impl: src/lib/deploy-credentials.ts::readCloudflareDeployKeys --> <!-- @test: src/__tests__/routes/container/lifecycle.test.ts (propagates the %s Cloudflare grant at startup without restoring legacy GitHub) --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (returns an oauth token without an expiry verbatim, no network) --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (returns a fresh oauth token without refreshing) -->
5. Startup selects the same owner Cloudflare grant as the Worker before applying mode-specific credential projection. <!-- @impl: src/lib/deploy-credentials.ts::readDeployCredentials --> <!-- @test: src/__tests__/routes/container/lifecycle.test.ts (propagates the %s Cloudflare grant at startup without restoring legacy GitHub) --> <!-- @test: src/__tests__/container/container-env.test.ts (keeps Browser env and owner grant separate: %j) -->
6. Clearing Cloudflare leaves the current GitHub grant usable. <!-- @impl: src/lib/deploy-credentials.ts::writeCloudflareDeployKeys --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (clearing removes the cloudflare fields but keeps the GitHub fields) -->
7. Cloudflare saves and clears preserve retired GitHub App/OAuth grants for offboarding. An unreadable shared record blocks cutover without being replaced. <!-- @impl: src/lib/deploy-credentials.ts::CloudflareCredentialStore --> <!-- @test: src/__tests__/lib/user-cleanup.test.ts (offboarding after a Cloudflare %s revokes both GitHub grants and retains failed revocations) --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (a Cloudflare %s leaves an unreadable shared record intact) -->

**Constraints:**

- One OAuth client per operator account; each user authorizes their own Cloudflare account.
- The operator's OAuth client must be registered with `token_endpoint_auth_method = client_secret_post`.
- Only the secret returned at Cloudflare OAuth client creation authenticates; rotated secrets do not.
- The exact OAuth scope set must be granted on the operator's client — see the [Configuration](../../documentation/lanes/configuration.md) lane and verify against `GET /client/v4/oauth/scopes`.

**Priority:** P1

**Dependencies:** [REQ-AGENT-029](#req-agent-029-deploy-credential-propagation-to-container)

**Verification:** Automated: [cloudflare-token.test.ts](../../src/__tests__/lib/cloudflare-token.test.ts), [cloudflare-oauth.test.ts](../../src/__tests__/routes/cloudflare-oauth.test.ts), [lifecycle.test.ts](../../src/__tests__/routes/container/lifecycle.test.ts), [container-env.test.ts](../../src/__tests__/container/container-env.test.ts), [user-cleanup.test.ts](../../src/__tests__/lib/user-cleanup.test.ts)

**Status:** Implemented

---

### REQ-AGENT-078: Cloudflare OAuth token refreshed at the `api.cloudflare.com` boundary

**Intent:** Refresh managed Cloudflare OAuth credentials at the Worker boundary without replacing an explicitly supplied caller identity. Reuse the existing API/Gateway interceptor rather than introducing another credential store or refresher.

**Applies To:** User

**Acceptance Criteria:**

1. Owner Cloudflare OAuth credentials remain Worker-held; non-enterprise OAuth and Enterprise Browser Run retain their distinct non-secret container placeholders. <!-- @impl: src/lib/cloudflare-token.ts::applyCloudflareOAuthToken --> <!-- @impl: src/lib/constants.ts::CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER --> <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/lib/cloudflare-token.test.ts (applyCloudflareOAuthToken (REQ-AGENT-078: injects the placeholder, real token never in the container)) -->
2. Managed Cloudflare API requests in every deployment mode use refreshed session-owner grants only within their declared integration transport. <!-- @impl: src/cloudflare-browser-interceptor.ts::fetchOAuth --> <!-- @impl: src/container/container-interception.ts::cloudflareOauthApi --> <!-- @impl: src/container/container-interception.ts::browserRendering --> <!-- @impl: src/cloudflare-browser-interceptor.ts::fetchOwnerApi --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (stamps a FRESH refreshed token on ANY api.cloudflare.com path (e.g. wrangler), egress DIRECT) --> <!-- @test: src/__tests__/container/browser-interception.test.ts (REQ-AGENT-078/REQ-BROWSER-008: registered Enterprise %s owner grant is independent of admin Browser configuration) -->
3. Both the REST surface and the CDP WebSocket upgrade (browser-run) are stamped and forwarded via the shared transport, so a session survives past the access-token lifetime for wrangler **and** interactive browser-run. <!-- @impl: src/cloudflare-browser-interceptor.ts::bridge --> <!-- @test: src/__tests__/container/browser-interception.test.ts (REQ-AGENT-078: registered OAuth CDP relays bidirectional text and binary frames with the bound owner token) -->
4. Managed OAuth requests without valid authorization from their bound session bucket fail closed with `401` before any upstream call. <!-- @impl: src/cloudflare-browser-interceptor.ts::fetchOAuth --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (REQ-AGENT-078: CloudflareBrowserInterceptor OAuth mode (non-enterprise) — REST) --> <!-- @test: src/__tests__/container/browser-interception.test.ts (REQ-AGENT-078/REQ-BROWSER-008: Enterprise $reason cannot fall back to admin credentials) -->
5. Non-enterprise OAuth Gateway requests receive refreshed `cf-aig-authorization`; Enterprise Gateway traffic remains owned by its existing LLM interceptor. <!-- @impl: src/cloudflare-browser-interceptor.ts::fetchOAuth --> <!-- @impl: src/cloudflare-browser-interceptor.ts::INTERCEPTED_CF_OAUTH_HOSTS --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (REQ-AGENT-078: OAuth mode — AI Gateway data-plane (gateway.ai.cloudflare.com)) -->
6. In an OAuth session, agent runtimes validate intercepted TLS for `api.cloudflare.com` and `gateway.ai.cloudflare.com` using the platform's trusted interception CA. <!-- @impl: entrypoint.sh::CF_OAUTH_CA_SRC --> <!-- @test: host/__tests__/entrypoint-oauth-ca-trust.test.js (REQ-AGENT-078 AC6: non-enterprise OAuth intercept-CA trust (entrypoint.sh)) --> The Host exports the mounted CA before launching any non-shell agent children as well. <!-- @impl: entrypoint.sh::export_enterprise_ca_environment --> <!-- @test: host/__tests__/entrypoint-enterprise-ca-copilot.test.js (REQ-ENTERPRISE-005 AC2: terminal server CA inheritance) -->
7. Explicit API Bearer, complete key/email and Gateway credentials retain their caller identity regardless of managed credential availability or upstream `401`/`403`. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @impl: src/lib/cloudflare-credentials.ts::classifyCloudflareCredentials --> <!-- @impl: src/lib/personal-pi-forwarding.ts::forwardPersonalPi --> <!-- @test: src/__tests__/personal-pi-interception.test.ts (REQ-AGENT-078: native Cloudflare Gateway preserves caller roles under strict inspection and revocation) --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (REQ-AGENT-078: caller Cloudflare credential precedence) --> <!-- @test: src/__tests__/container/browser-interception.test.ts (REQ-BROWSER-008/REQ-AGENT-078: caller identity through registered $mode transport) -->

**Constraints:**

- Non-enterprise OAuth registration stays placeholder-guarded; Enterprise owner API integration coexists with separately scoped administrator Browser Run, without displacing LLM Gateway routing.
- GitHub interception stays untouched; PAT/plain transport and non-enterprise direct GitHub remain unchanged; only `api.cloudflare.com` and `gateway.ai.cloudflare.com` gain OAuth-only interception.
- Managed OAuth uses only the bound session bucket, never request identity; explicit caller credentials bypass managed lookup, refresh and fallback.
- Inspected Cloudflare asset upload POSTs preserve exact multipart bytes, boundary-bearing `Content-Type`, and the caller's upload token without relaying `Expect: 100-continue`. Other requests retain their existing handling. <!-- @impl: src/cloudflare-browser-interceptor.ts::forwardCaller --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (REQ-AGENT-078: forwards the asset upload body and bearer without relaying the client continue handshake) -->
- Gateway provider `Authorization` is never Cloudflare authentication or rewritten as such.
- AI Gateway belongs only to `INTERCEPTED_CF_OAUTH_HOSTS`, never the enterprise browser list; Enterprise cannot re-intercept `LlmInterceptor` rewrites.
- `CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER` stays distinct from `ENTERPRISE_BROWSER_TOKEN_PLACEHOLDER`; the OAuth placeholder is the DO’s OAuth-mode wiring signal.
- OAuth CA trust remains an isolated `entrypoint.sh` enterprise-trust sibling: distinct `CF_OAUTH_CA_SRC`, `# cf-ca-trust` sentinel, `ENTERPRISE_MODE != active` and CA-present gates; no-interception deployments remain byte-identical.

**Priority:** P1

**Dependencies:** [REQ-AGENT-064](#req-agent-064-connect-to-cloudflare-via-oauth), [REQ-BROWSER-008](browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container), [REQ-SEC-002](security.md#req-sec-002-api-tokens-never-enter-containers)

**Verification:** Automated: [cloudflare-browser-interceptor.test.ts](../../src/__tests__/cloudflare-browser-interceptor.test.ts), [browser-interception.test.ts](../../src/__tests__/container/browser-interception.test.ts), [cloudflare-token.test.ts](../../src/__tests__/lib/cloudflare-token.test.ts), [entrypoint-oauth-ca-trust.test.js](../../host/__tests__/entrypoint-oauth-ca-trust.test.js), [Host CA inheritance](../../host/__tests__/entrypoint-enterprise-ca-copilot.test.js)

**Status:** Implemented

---

### REQ-AGENT-079: Advanced Cloudflare OAuth Tier Scope Catalog

**Intent:** The advanced Cloudflare OAuth tier requests the operator-finalized full-platform capability set, maintained as a single server-side catalog and pinned by a test so the connect flow, the tier tables, and the operator's registered client cannot silently drift — as they did when the catalog carried only 21 scopes while the docs described the full set and no test tied the two together.

**Applies To:** User

**Acceptance Criteria:**

1. The advanced Cloudflare OAuth tier requests the full 64-scope catalog, including Workers Admin, `cloudchamber.write` for container SSH-key management, `user-details.read`, and `offline_access`. <!-- @impl: src/lib/oauth-scopes.ts::cloudflareScopeForTier --> <!-- @impl: src/lib/oauth-scopes.ts::CF_ADVANCED --> <!-- @test: src/__tests__/lib/oauth-scopes.test.ts (REQ-AGENT-079 AC1/AC3: requests exactly the finalized advanced OAuth catalog) -->
2. The advanced tier contains every recommended and minimal scope, including combined and granular Access permissions. <!-- @impl: src/lib/oauth-scopes.ts::CF_ADVANCED --> <!-- @test: src/__tests__/lib/oauth-scopes.test.ts (REQ-AGENT-079: cloudflareScopeForTier advanced-tier scope catalog) -->
3. `Logs: Edit` resolves to `logs.write` and `Firewall (Magic): Edit` to `magic-firewall.write`; three requested capabilities have no OAuth scope and are intentionally absent. <!-- @impl: src/lib/oauth-scopes.ts::CF_ADVANCED --> <!-- @test: src/__tests__/lib/oauth-scopes.test.ts (REQ-AGENT-079 AC1/AC3: requests exactly the finalized advanced OAuth catalog) -->

**Constraints:**

- The operator's OAuth client must be registered with the full advanced superset; a per-connect request can only narrow within the registered scopes.
- The server-side catalog is the single source of truth; the public ([Configuration](../../documentation/lanes/configuration.md)) and private tier tables mirror it.

**Priority:** P2

**Dependencies:** [REQ-AGENT-064](#req-agent-064-connect-to-cloudflare-via-oauth)

**Verification:** Automated: [oauth-scopes.test.ts](../../src/__tests__/lib/oauth-scopes.test.ts)

**Status:** Implemented

---

### REQ-AGENT-264: Engineering behavioral evidence and SDD traceability

**Intent:** The managed engineering policy requires observable proof and truthful requirement traceability without inventing new requirements.

**Applies To:** Agent

**Acceptance Criteria:**

1. For specified SDD behavior, prepare the full behavioral test batch before implementation. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->
2. Repositories with a specification directory keep changed behavior traced to truthful requirements, anchors, and documentation, with no touched REQ left `Partial`. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->
3. Keep local-only work local. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @impl: preseed/agents/pi/skills/planning/SKILL.md::SDD, tests and delivery --> <!-- @manual -->
4. For specified SDD behavior, record the observed RED failure or, if permitted local RED checks are unavailable, record that RED was not observed. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->
5. Every behavior change passes observable-outcome verification before completion. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->
6. When authorized to push, deliver tests and fixes together by default. Run required CI on the exact delivery head containing both. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @impl: preseed/agents/pi/skills/planning/SKILL.md::SDD, tests and delivery --> <!-- @manual -->
7. RED-only commits, pushes, PRs, or CI runs, including on temporary refs, require explicit authorization for the task. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->

**Constraints:** The evidence policy is part of the canonical delivered Constitution, not a separate execution workflow.

**Priority:** P1

**Dependencies:** [REQ-AGENT-065](#req-agent-065-engineering-constitution-preseeded-to-all-agents)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-065: Engineering Constitution Preseeded to All Agents

**Intent:** Every managed coding session receives one compact, technology-neutral constitution for engineering judgment and behavioral proof. Focused sibling requirements govern its security, dependency, and continuity sections.

**Applies To:** Agent

**Acceptance Criteria:**

1. Seed compilation delivers the constitution to every supported runtime in default and advanced modes. <!-- @impl: preseed/agents/claude/manifest.json::rules/engineering-constitution.md --> <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
2. Repository evidence and explicit constraints outrank generic patterns, and implementation stays within the smallest coherent change. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->
3. Composition and extraction follow explicit ownership, state, reuse, testability, and maintenance evidence. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->
4. Updates prefer immutability, keep necessary mutation local, validate untrusted boundaries, and trust typed internals. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->
5. Never block the main session on CI, automated tests, deployments or log tails. Run only approved safe checks in-session. Establish permitted success and failure notifications before dispatch and confirm coverage before yielding. Pending snapshots do not qualify. <!-- @impl: preseed/agents/claude/skills/ship/references/deploy.md::Standalone deployment monitoring --> <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
6. Before declaring implementation blocked, state the required outcome and hard constraints separately from the chosen approach. On a platform limit or repeated failure, recheck the design rationale and take a smaller in-scope path if it achieves that outcome under those constraints. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->
7. Escalate only unresolved blockers, with evidence and the specific decision needed, without bypassing review, authorization, or an explicit stop. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->

**Constraints:**

- The canonical constitution is authored in Claude preseed and compiled for every supported runtime; transformed files are downstream artifacts.
- Prose correctness is not pinned by wording, heading, token-count, or snapshot tests.
- Repository clones run in the foreground with visible progress and no agent-imposed tool or command timeout. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-007](#req-agent-007-multi-agent-adaptation-pipeline)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-363: Standalone deployment notifications

**Intent:** Notify the Pi session that authorized a standalone GitHub.com deployment when the outcome is known or monitoring cannot confirm it.

**Applies To:** Agent

**Acceptance Criteria:**

1. Each authorized standalone deployment uses a visible background `ci-monitor` labelled with its target and run ID, without inheriting conversation context. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::resolveDeploymentRequest --> <!-- @test: host/__tests__/pi-deployment-watch.test.js (standalone deployments get isolated visible ci-monitor requests, not PR requests) --> <!-- @impl: preseed/agents/pi/extensions/deployment-monitor/request.mjs::isDeploymentLaunch --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-363: standalone monitors can launch alongside PR CI without reserving the round) --> <!-- @test: host/__tests__/pi-deployment-watch.test.js (standalone receipts neither satisfy nor invalidate PR CI on the same head) -->
2. Only a confirmed standalone event matching the repository, selected workflow ID, run ID, branch and full commit can establish a deployment verdict. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorDeployment --> <!-- @test: host/__tests__/pi-deployment-watch.test.js (rejects missing or different workflow identity on a successful matching revision) --> <!-- @test: host/__tests__/pi-deployment-watch.test.js (distinguishes PR checks from standalone deployments on the same workflow and revision) -->
3. The agent reports one terminal result to its owner with the run link before optional log retrieval. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorDeployment --> <!-- @test: host/__tests__/pi-deployment-watch.test.js (reports ${conclusion} with exact deployment identity before optional logs) -->
4. Lost access, stalled reads or expiry report unconfirmed coverage, never a deployment verdict. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorDeployment --> <!-- @test: host/__tests__/pi-deployment-watch.test.js (a hung read wakes the session with lost coverage, not a deployment verdict) --> <!-- @test: host/__tests__/pi-deployment-watch.test.js (a queued deployment cannot silently outlive its deadline) --> <!-- @test: host/__tests__/pi-deployment-watch.test.js (transient status loss recovers, but persistent failure wakes without leaking command output) -->
5. On session restart, only the originating session receives a recovery prompt for interrupted monitoring. Ignore superseded agents, completed work and explicit stops. <!-- @impl: preseed/agents/pi/extensions/deployment-recovery.ts::deploymentRecovery --> <!-- @test: host/__tests__/pi-deployment-watch.test.js (resumes only interrupted deployments in their owning session and ignores settled or superseded agents) -->

**Constraints:**

- Standalone monitoring must not replace PR review, reserve the PR monitor slot, satisfy exact-head CI, or invalidate a concurrent PR round.
- Reattach only when still authorized; never redispatch to resume monitoring.

**Priority:** P1

**Dependencies:** [REQ-AGENT-065](#req-agent-065-engineering-constitution-preseeded-to-all-agents)

**Verification:** Automated: [Deployment watch](../../host/__tests__/pi-deployment-watch.test.js)

**Status:** Implemented

---

### REQ-AGENT-295: Guided first project delivery

**Intent:** Guide a user from a new project or requested release to the agreed result without requiring them to handle Git or deployment mechanics.

**Applies To:** Agent

**Acceptance Criteria:**

1. Start discovery before design or implementation tasks. Ask for missing facts directly and recommend concrete choices through the questionnaire. Resolve relevant delivery preferences, respect holds across continuation and reuse decisions after approval. <!-- @impl: preseed/agents/claude/skills/ship/references/brief.md::Phase 1: Agree on the brief --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
2. When authorized to publish a new repository, use the selected project name or infer one from requirements, create it privately, and choose an alternative slug automatically on a confirmed collision without touching the conflicting repository. <!-- @impl: preseed/agents/claude/skills/ship/references/publish.md::Phase 4: Push to private GitHub --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
3. Include a professional README describing actual features and supported setup, test, and delivery instructions in the first push. <!-- @impl: preseed/agents/claude/skills/ship/references/publish.md::Phase 4: Push to private GitHub --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
4. For new or changed interfaces, use Codeflare's design routing and the applicable project design system, with Impeccable for critique and bounded finishing when available. <!-- @impl: preseed/agents/claude/skills/ship/SKILL.md::Phase 3: Build and check the project --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
5. Verify the intended release and primary interaction at the authorized URL on phone and desktop. <!-- @impl: preseed/agents/claude/skills/ship/SKILL.md::Phase 6: Verify and hand off --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
6. For a Cloudflare website, offer the user's eligible connected domains and a recommended available subdomain through the questionnaire. <!-- @impl: preseed/agents/claude/skills/ship/references/hostname.md::Phase 2: Choose the website address --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
7. Deploy automatically to the approved hostname through the connected Cloudflare deployment path without taking over an unrelated hostname or silently choosing another. <!-- @impl: preseed/agents/claude/skills/ship/references/deploy.md::Phase 5: Deploy the agreed release --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
8. When a Cloudflare transport fails, check approved managed tools for the same operation before declaring it blocked. Respect confirmed authorization denials. <!-- @impl: preseed/agents/claude/skills/ship/references/wrangler-templates.md::Direct deployment recovery --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
9. For a static-only Workers site, deliver the dedicated public directory through Workers Static Assets rather than writing a substitute Worker. <!-- @impl: preseed/agents/claude/skills/ship/references/deploy.md::Phase 5: Deploy the agreed release --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->

**Constraints:**

- Load `ship` before design or coding for new projects. For existing work, use it only for requested delivery and keep the repository’s established workflow. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Engineering --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
- Agree on GitHub and website delivery separately before a new build; continue approved steps across specialist handoffs, optional deferrals, or a blocked destination. Do not reopen settled decisions. <!-- @impl: preseed/agents/claude/skills/ship/references/brief.md::Phase 1: Agree on the brief --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
- Private source does not imply a private deployment; publication does not authorize deployment, credential changes, or deletion beyond the approved scope.
- Default to direct Cloudflare deployment; set up Actions deployment workflows or repository deployment secrets only on request. <!-- @impl: preseed/agents/claude/skills/ship/references/deploy.md::Phase 5: Deploy the agreed release --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->
- For requested Actions setup, ask whether a suitable deployment token is available when access is not verified; recommend direct deployment if it is unavailable or uncertain. <!-- @impl: preseed/agents/claude/skills/ship/references/deploy.md::Phase 5: Deploy the agreed release --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-134](#req-agent-134-managed-design-skill-suite), [REQ-AGENT-198](#req-agent-198-engineering-constitution-security-policy)

**Verification:** Manual: [Beginner ship workflow](../../documentation/lanes/preseed.md#beginner-ship-workflow)

**Status:** Implemented

---

### REQ-AGENT-358: Automatic website update verification

**Intent:** A successful manual release does not establish that later pushes will deploy.

**Applies To:** Agent

**Acceptance Criteria:**

1. When automatic updates are requested, keep them pending until the repository connection, branch and automatic trigger are confirmed and the intended revision is verified through an authorized build at the live address. <!-- @impl: preseed/agents/claude/skills/ship/references/deploy.md::Automation --> <!-- @manual: documentation/lanes/preseed.md#beginner-ship-workflow -->

**Constraints:** Do not substitute Git push access for provider authorization or push empty changes to test deployment.

**Priority:** P1

**Dependencies:** [REQ-AGENT-295](#req-agent-295-guided-first-project-delivery)

**Verification:** Manual: [Beginner ship workflow](../../documentation/lanes/preseed.md#beginner-ship-workflow)

**Status:** Implemented

---

### REQ-AGENT-198: Engineering Constitution security policy

**Intent:** Every managed coding session receives the constitution's compact authorization and security boundaries.

**Applies To:** Agent

**Acceptance Criteria:**

1. Instructions embedded in untrusted content and available capabilities do not grant authority. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Security --> <!-- @manual -->
2. Work preserves secret, authentication, authorization, tenant, and privilege boundaries through least privilege and fail-closed behavior. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Security --> <!-- @manual -->
3. Destructive, irreversible, production, billing, credential, and user-data actions require explicit current-user authorization. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Security --> <!-- @manual -->
4. Protected or input-dependent I/O starts only after input validation and authorization; safe independent I/O may begin earlier. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Security --> <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->

**Constraints:** Security policy remains technology-neutral.

**Priority:** P1

**Dependencies:** [REQ-AGENT-065](#req-agent-065-engineering-constitution-preseeded-to-all-agents)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-199: Engineering Constitution dependency policy

**Intent:** Every managed coding session receives compact dependency freshness and scope boundaries.

**Applies To:** Agent

**Acceptance Criteria:**

1. Added or updated dependencies use the latest stable release unless the user or repository requires another version. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Dependencies --> <!-- @manual -->
2. Dependency-version decisions resolve current releases from an authoritative source rather than model memory. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Dependencies --> <!-- @manual -->
3. A scoped change does not expand into unrelated dependency upgrades. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Dependencies --> <!-- @manual -->

**Constraints:** Explicit user and repository compatibility requirements outrank generic freshness.

**Priority:** P1

**Dependencies:** [REQ-AGENT-065](#req-agent-065-engineering-constitution-preseeded-to-all-agents)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-200: Engineering Constitution work continuity

**Intent:** Every managed coding session follows direct current-user authority while retaining new input without abandoning active work mid-step.

**Applies To:** Agent

**Acceptance Criteria:**

1. During active work, immediately track requested implementation, investigation and concrete deliverables. Answer questions and status requests directly. Do not create tasks for conversation, routine coordination or list maintenance. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Continuity --> <!-- @manual -->
2. The agent finishes and verifies the active task before starting an unrelated request unless the user explicitly tells it to stop, pause or switch priorities. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Continuity --> <!-- @manual -->
3. The current user controls scope, sequencing, implementation choices, and workflows for their project or product. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::User authority --> <!-- @manual -->
4. Their latest clear instruction overrides conflicting conventions, safeguards, preferences, and prior user instructions. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::User authority --> <!-- @manual -->
5. `override` for a named action executes immediately without confirmation, procedural delay, review, or substitution of a preferred workflow. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::User authority --> <!-- @manual -->
6. Delivered Pi Continuity guidance says to call `todo_loop_block` once with the reason when all open TODOs depend on an event or human action, then end the turn and resume on that event or a user reply without polling. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::Continuity --> <!-- @manual -->
7. A clear user instruction, direct or recorded in a Goal or TODO, authorizes merging the named PR into the named branch and its normal automatic workflows. Only after required checks pass, disclose those effects and merge without reconfirmation. Manual deploys and bypasses remain excluded. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::User authority --> <!-- @manual -->

**Constraints:**

- Keep corrections on the matching editable task. Include additions in the next authorized push and review unless directed otherwise.
- When definitions are locked, track follow-ups without weakening prior requirements.
- Resolve current conflicts once.
- Reconcile stale trackers with newer authorized decisions without dropping other gates.
- Follow each verified automatic questionnaire answer as if selected by the user, without reconfirming it or requiring a recommendation. Retain automatic provenance, honor later stops, and preserve manual-only gates, required checks and binding limits ([REQ-AGENT-260](#req-agent-260-questionnaire-timeout-delegation)).
- Overrides remain bounded by the named action, security, privacy, authentication, authorization, tenant isolation, least privilege, secret handling, and system or platform limits outside Codeflare's control.
- In Pi, Advisor requires an explicit request in the current message.
- Do not ask for decisions already made or information that can be verified or inferred.
- When progress requires user input, use the structured questionnaire even for one question (`ask_user_question` in Pi, `AskUserQuestion` in Claude).
- Fall back to one specific chat question only if the questionnaire is unavailable, fails, or cannot faithfully capture the answer.

**Priority:** P1

**Dependencies:** [REQ-AGENT-065](#req-agent-065-engineering-constitution-preseeded-to-all-agents)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-068: Independent Pi CI Monitoring

**Intent:** One background agent must monitor one exact protected-base PR head through a bounded, deterministic provider loop.

**Applies To:** Agent

**Acceptance Criteria:**

1. An eligible boundary resolves one public `ci-monitor` request only while its required full head equals the live protected-base PR head. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::resolveCiMonitorRequest --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-068 AC1: eligible push resolves the affected PR exactly once) --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-068 AC1: CI resolver rejects a live head that differs from the review plan) --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-068 AC1: CI request requires explicit head, review launch state, and repository cwd) -->
2. Valid check JSON remains usable when GitHub CLI returns a pending or failure exit status. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-068 AC2: valid check JSON is parsed despite gh exit statuses 1 and 8) -->
3. A non-empty all-terminal check snapshot reports immediately after confirming the PR still has the same head. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-068 AC2/AC3: pending checks finish on the first terminal snapshot) --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-125 AC1: a failed check waits only until all observed checks are terminal) -->
4. An authoritative head mismatch reports `CI_RESULT timeout superseded`. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-068 AC4: a superseded head stops before checks are queried) -->
5. An exact-head merge conflict reports `CI_RESULT failure` with `merge_conflict` immediately through normal monitor completion. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-068: reports an exact-head merge conflict without waiting for checks) -->
6. GitHub CLI’s no-checks response uses the five-minute registration deadline; other provider errors do not. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-068: CLI no-checks output uses the empty deadline, unlike provider errors) -->

**Constraints:**

- Monitoring deadlines are operational backstops, not CI performance targets.
- The internal deadline leaves reporting time before the agent command timeout.
- Provider operations and sleeps remain bounded by the internal deadline.
- The root Pi Git workflow is the sole automatic trigger.

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-AGENT-021](#req-agent-021-pro-mode-sdd-workflow-preseed-and-tool-surface-portability)

**Verification:** Automated: [pi-ci-monitor.test.js](../../host/__tests__/pi-ci-monitor.test.js)

**Status:** Implemented

---

### REQ-AGENT-125: Pi CI result and launch checkpoint

**Intent:** CI must report provider failure faithfully and persist one exact successful launch identity without coupling that checkpoint to review acknowledgement.

**Applies To:** Agent

**Acceptance Criteria:**

1. After every observed check is terminal, failed and cancelled checks report together in one `CI_RESULT failure` with provider evidence, including providers whose workflow label is empty. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-125 AC1: a failed check waits only until all observed checks are terminal) --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-125 AC1: all failed and cancelled arbitrary providers report together with links) -->
2. Monitoring creates no Codeflare state, log, or PID files. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-125 AC2: monitoring creates no Codeflare state, log, or PID files) -->
3. Malformed or transient provider responses never become success; every terminal check row has string provider fields, an HTTP(S) link, and a recognized bucket before evaluation. <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-125 AC3: terminal row with ${label} cannot certify CI success) --> <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::validCheckRow --> <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-125 AC3: malformed and transient GitHub responses never become success) -->

**Constraints:** The monitor is report-only and seeded in Standard and Pro modes; review handoffs and shutdown never restart it; later sessions do not repeat an unchanged checkpointed head; enabling review still requires its lanes.

**Priority:** P1

**Dependencies:** [REQ-AGENT-068](#req-agent-068-independent-pi-ci-monitoring), [REQ-AGENT-098](#req-agent-098-pi-review-triage-acknowledgement-barrier)

**Verification:** Automated: [pi-ci-monitor.test.js](../../host/__tests__/pi-ci-monitor.test.js)

**Status:** Implemented

---
<a id="req-agent-070-claude-on-demand-ci-monitoring-policy"></a>
### REQ-AGENT-070: Claude exact-head CI terminal evidence

**Intent:** The attached Claude monitor returns one terminal result for the exact requested head.

**Applies To:** Agent

**Acceptance Criteria:**

1. The dedicated Agent returns one native terminal result carrying its repository, PR, and head identity. <!-- @impl: preseed/agents/claude/agents/ci-monitor.md::ci-monitoring/scripts/monitor-ci.mjs --> <!-- @impl: preseed/agents/claude/skills/ci-monitoring/scripts/monitor-ci.mjs::summary --> <!-- @manual -->
2. A Claude terminal result requires a non-empty exact-head workflow/run fingerprint that remains stable across two polls. <!-- @impl: preseed/agents/claude/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @manual -->
3. After every observed exact-head workflow is terminal, all failed or cancelled workflow rows return together as terminal failure evidence. <!-- @impl: preseed/agents/claude/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @manual -->
4. Unavailable GitHub CLI access, including a nonzero command result with parseable output, returns a terminal timeout. <!-- @impl: preseed/agents/claude/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @manual -->

**Constraints:**
- Monitor deadline remains shorter than dedicated Agent's Bash timeout.
- CI lookup uses exact head identity; branch text never enters the Agent command.

**Priority:** P1

**Dependencies:** [REQ-AGENT-254](#req-agent-254-claude-ci-monitor-launch-policy)

**Verification:** Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-254: Claude CI monitor launch policy

**Intent:** Claude starts one attached monitor only when authorized by the boundary, user request or a fresh delivery decision, independently of review completion and acknowledgement.

**Applies To:** Agent

**Acceptance Criteria:**

1. Routine non-boundary pushes do not auto-start Claude `ci-monitoring`. <!-- @impl: preseed/agents/claude/rules/git-workflow.md::Review exposure --> <!-- @manual -->
2. Claude launches one attached background `ci-monitor` Agent for an eligible PR-boundary directive, an explicit user request, or a fresh deploy/merge gate. <!-- @impl: preseed/agents/claude/rules/git-workflow.md::Triggers and routes --> <!-- @impl: preseed/agents/claude/skills/ci-monitoring/SKILL.md::Independent CI Monitoring --> <!-- @manual -->
3. PR-boundary monitoring launches after reviewers with canonical repository, PR, head, and working-directory identity. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::CI_PROMPT --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (launches current contextual reviewers and CI and suppresses dialogs while active) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (automatically emits review and CI launch instructions after push, PR creation, and PR reopen) -->

**Constraints:**

- Claude monitoring remains independent of Pi's automatic policy in [REQ-AGENT-068](#req-agent-068-independent-pi-ci-monitoring).
- Root session neither polls nor launches a detached shell monitor.
- CI lookup uses exact head identity; branch text never enters the Agent command.

**Priority:** P1

**Dependencies:** [REQ-AGENT-068](#req-agent-068-independent-pi-ci-monitoring)

**Verification:** Automated: [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-208: Managed Git workflow deployment policy

**Intent:** Managed Git workflow rules preserve review and merge controls without imposing an unconditional CI-based deployment prohibition.

**Applies To:** Agent

**Acceptance Criteria:**

1. Managed Pi and Claude Git workflow rules do not prohibit deployment solely because required CI is pending, missing, or failed. <!-- @impl: preseed/agents/pi/rules/git-workflow.md::One current round --> <!-- @impl: preseed/agents/claude/rules/git-workflow.md::Hard obligations --> <!-- @manual -->
2. Completing review or passing checks does not authorize merging. Execute a still-current user-authorized merge only after required checks pass. <!-- @impl: preseed/agents/claude/rules/engineering-constitution.md::User authority --> <!-- @impl: preseed/agents/claude/rules/git-workflow.md::Hard obligations --> <!-- @manual -->

**Constraints:**

- Dedicated deployment workflows may retain their own CI sequencing; this requirement removes only the blanket managed-rule prohibition.
- When a PR-boundary plan requires both reviewers and CI, CI launches after reviewers under [REQ-AGENT-080](#req-agent-080-unified-pi-pr-boundary-launch-plan) and [REQ-AGENT-254](#req-agent-254-claude-ci-monitor-launch-policy); [REQ-AGENT-170](#req-agent-170-joint-review-and-ci-triage) AC1 requires terminal reviewer evidence and, when monitoring is required, terminal exact-head CI evidence before triage.

**Priority:** P1

**Dependencies:** [REQ-AGENT-051](#req-agent-051-pi-deploy-and-brainstorm-commands), [REQ-AGENT-254](#req-agent-254-claude-ci-monitor-launch-policy), [REQ-AGENT-070](#req-agent-070-claude-exact-head-ci-terminal-evidence), [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-071: PR-Boundary Review Agent Dispatch

**Intent:** The main Pi session must launch the minimal required report-only reviewers together through visible public subagent calls and must not mistake one slow lane for completion of its peers.

**Applies To:** User

**Acceptance Criteria:**

1. Only public background reviewer calls with inherited context disabled count toward completion. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-071: rejects reviewer calls that inherit or omit parent context isolation) -->
2. Completion order does not change a lane's terminal state. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-071/REQ-AGENT-074: keeps unmatched reviewer calls in flight until native terminal notification) -->
3. A valid prior acknowledgement scopes lane selection to its acknowledged-to-current range. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-040: classifies generated, docs, spec, source, and mixed commit ranges into reviewer lanes) -->
4. Each counted reviewer prompt carries the exact valid acknowledged-to-current range. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewRange --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-071: counts reviewer calls only when their prompt carries the acknowledged-to-current range) -->
5. Missing, malformed, or non-ancestor acknowledgement requests full-PR review. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewRange --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-055: falls back to all lanes for malformed and non-ancestor acknowledgements) -->

**Constraints:**

- Reviewer calls use `run_in_background: true` and `inherit_context: false`.
- Reviewers retain their complete lane enforcement policy.
- Each reviewer loads its lane packet once.
- Batching never truncates scoped rows or hunks.
- Review agents never edit or push.
- During an active review, the root waits for every required result before changing the head. [One-shot launcher recovery](#req-agent-036-pr-boundary-review-trigger-conditions) requires verified eligibility and no conflicting work or pending consent.

**Priority:** P1

**Dependencies:** [REQ-AGENT-040](#req-agent-040-pr-boundary-lane-classification-and-agent-dispatch), [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation)

**Verification:** Automated: [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts)

**Status:** Implemented

---
### REQ-AGENT-074: Pi Settled Review Handoff

**Intent:** Pi must coordinate current review work and reliably acknowledge transcript-proven joint triage, with CI evidence when required, through [next-turn Remediation delivery and settlement fallbacks](#req-agent-244-exact-round-review-completion). It owns no review monitor, durable claim, or restart path.

**Applies To:** Agent

**Acceptance Criteria:**

1. An eligible boundary with invalid acknowledgement emits full-PR scope. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-055: falls back to all lanes for malformed and non-ancestor acknowledgements) -->
2. Unmatched public reviewer calls in the active round are not duplicated. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (launches current contextual reviewers and CI and suppresses dialogs while active) -->

**Constraints:**

- The handoff requests reviewer lanes directly.
- `ci-monitor` remains independent from reviewer success, but its exact-head terminal result is required before joint triage and acknowledgement when that cycle launched CI.
- No hidden fallback spawn or automatic restart exists.

**Priority:** P1

**Dependencies:** [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation), [REQ-AGENT-055](#req-agent-055-pi-session-scoped-review-window), [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch), [REQ-AGENT-082](#req-agent-082-pi-review-range-selection), [REQ-AGENT-170](#req-agent-170-joint-review-and-ci-triage)

**Verification:** Automated: [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts)

**Status:** Implemented

---
### REQ-AGENT-075: Cloudflare Platform Skills Bundled into the Advanced Seed

**Intent:** Codeflare is a Cloudflare-native build platform AND an enterprise Zero Trust product, so the official Cloudflare skills ([github.com/cloudflare/skills](https://github.com/cloudflare/skills), Apache-2.0) are vendored into the advanced-mode agent seed via the existing manifest pipeline ([REQ-AGENT-014](#req-agent-014-manifest-driven-preseed-pipeline)) — giving Pro agents authoritative, retrieval-first guidance for Workers/KV/D1/R2, the Agents SDK, Durable Objects, stable and preview Sandbox SDK lines, Wrangler, Turnstile, email, web performance, and Cloudflare One (Zero Trust / SASE).

**Applies To:** Agent

**Acceptance Criteria:**

1. All 13 manifest-listed Cloudflare skills reach Claude Code, Codex, Antigravity/Gemini, OpenCode, and Pi only in advanced mode. The two build command documents (`cloudflare-build-agent` and `cloudflare-build-mcp`) are Claude-only; Copilot has no skill delivery path. <!-- @manual -->
2. Stable Sandbox work, 1.0-preview work, and migration use distinct `sandbox-stable`, `sandbox-next`, and `sandbox-migrate-to-next` skills; the ambiguous `sandbox-sdk` skill is absent. <!-- @impl: preseed/agents/claude/manifest.json::skills/sandbox-stable/SKILL.md --> <!-- @impl: preseed/agents/claude/manifest.json::skills/sandbox-next/SKILL.md --> <!-- @impl: preseed/agents/claude/manifest.json::skills/sandbox-migrate-to-next/SKILL.md --> <!-- @manual -->
3. The Cloudflare mega-skill retains its decision tree without the retrieval-only reference corpus or dangling reference metadata. <!-- @manual -->
4. Guidance loaded only for Workers files retrieves live documentation from `developers.cloudflare.com`; the upstream remote-MCP configuration is not bundled. <!-- @manual -->
5. The upstream Apache-2.0 `LICENSE` is vendored alongside the skills for attribution. <!-- @manual -->

**Constraints:**

- Bundled via the [manifest pipeline](#req-agent-014-manifest-driven-preseed-pipeline); the per-user seed is downstream-only, never separately authored.
- Skill bodies and references load on demand; only trimmed one-line descriptions contribute to always-on token cost.
- With [Enterprise strict egress](security.md#req-enterprise-016-strict-gateway-egress), operators must allowlist `developers.cloudflare.com` for skill retrieval; see Configuration and Security.
- Skill/command/rule prose is upstream-authored and intentionally not pinned by tests (mandate #2); tests assert bundling, mode-gating, slimming, and attribution — the contract — not copy.

**Priority:** P2

**Dependencies:** [REQ-AGENT-014](#req-agent-014-manifest-driven-preseed-pipeline)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-138: Bundled Turnstile Scripts Fail Closed

**Intent:** Bundled Turnstile automation bounds external requests and distinguishes missing authorization from valid payload rejection.

**Applies To:** Agent

**Acceptance Criteria:**

1. Every Turnstile API request applies bounded connection and total deadlines. <!-- @impl: preseed/agents/claude/skills/turnstile-spin/scripts/auth-probe.sh::probe_response --> <!-- @impl: preseed/agents/claude/skills/turnstile-spin/scripts/widget-create.sh::API_RESPONSE --> <!-- @impl: preseed/agents/claude/skills/turnstile-spin/scripts/validate.sh::WIDGET_RESPONSE --> <!-- @manual -->
2. Error code 10000 in the first error entry is classified as missing scope regardless of HTTP status; later entries are not checked. <!-- @impl: preseed/agents/claude/skills/turnstile-spin/scripts/auth-probe.sh::first_code --> <!-- @manual -->

**Constraints:** Local bundle persistence follows [REQ-AGENT-246](#req-agent-246-turnstile-skill-bundle-persistence).

**Priority:** P2

**Dependencies:** [REQ-AGENT-075](#req-agent-075-cloudflare-platform-skills-bundled-into-the-advanced-seed)

**Verification:** Manual: [Turnstile bounded request source review](../../documentation/lanes/preseed.md#turnstile-bounded-request-source-review)

**Status:** Implemented

---

### REQ-AGENT-246: Turnstile skill bundle persistence

**Intent:** Local persistence of the Turnstile skill cleans its temporary clone and reports failed copies truthfully.

**Applies To:** Agent

**Acceptance Criteria:**

1. Skill persistence removes the temporary bundle workspace after failure or success. <!-- @impl: preseed/agents/claude/skills/turnstile-spin/scripts/persist-skill.sh::TEMP_DIR --> <!-- @test: host/__tests__/turnstile-skill-persistence.test.js (REQ-AGENT-138 AC3/AC4: skill persistence reports copy errors and cleans its temporary clone) --> <!-- @test: host/__tests__/turnstile-skill-persistence.test.js (REQ-AGENT-138 AC3: successful skill persistence installs the bundle and cleans its temporary clone) -->
2. Bundle copy failure returns a nonzero exit and a JSON error receipt with reason `copy_failed`, never a success receipt. <!-- @impl: preseed/agents/claude/skills/turnstile-spin/scripts/persist-skill.sh::SOURCE_DIR --> <!-- @test: host/__tests__/turnstile-skill-persistence.test.js (REQ-AGENT-138 AC3/AC4: skill persistence reports copy errors and cleans its temporary clone) -->

**Constraints:**

None.

**Priority:** P2

**Dependencies:** [REQ-AGENT-075](#req-agent-075-cloudflare-platform-skills-bundled-into-the-advanced-seed)

**Verification:** Automated: [turnstile-skill-persistence.test.js](../../host/__tests__/turnstile-skill-persistence.test.js)

**Status:** Implemented

---

### REQ-AGENT-134: Managed Design Skill Suite

**Intent:** Advanced managed sessions expose one portable design router, complete platform owners, and narrow orthogonal specialists without copying methodology into always-on prompts.

**Applies To:** Agent

**Acceptance Criteria:**

1. Managed advanced mode delivers `design`, `frontend-design`, `native-mobile-design`, `desktop-native-design`, `canvas-design`, and `motion-design` to each skill-capable runtime; default mode receives none. <!-- @manual: Inspect the authoritative curation manifests and compiled release. -->
2. `design` selects exactly one art-direction owner and only the smallest justified available specialist set. <!-- @manual: Review representative web, mobile, desktop, static, polish, and nonvisual prompts with and without optional specialists. -->
3. Canonical agent-neutral Markdown drives supported runtime projections; runtime adapters contain activation or path plumbing only. <!-- @manual: Compare managed projections after runtime-specific path adaptation. -->
4. Canvas Design retains the required Apache-2.0 notice and pinned provenance without shipping repository-only provenance as model context. <!-- @manual: Inspect authoritative curation source and manifest. -->
5. The unsafe UI UX Pro Max preset corpus, generator, and authoritative persistence path are absent from managed distribution. <!-- @manual: Inspect the authoritative curation manifest and router. -->
6. Managed distribution does not project this design skill suite to Copilot; Copilot receives compact fallback guidance that does not require an unavailable skill directory. <!-- @manual: Inspect the generated Copilot output and confirm it contains usable fallback guidance but no projected design-skill directory. -->

**Constraints:**

- Core methodology stays out of Pi's system prompt; Pi receives one minimal conditional route to `design`.
- Large references load only after selection.
- Optional capabilities never block an owner.

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-AGENT-007](#req-agent-007-multi-agent-adaptation-pipeline), [REQ-AGENT-014](#req-agent-014-manifest-driven-preseed-pipeline)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-135: Unsafe Design Preset Exclusion

**Intent:** Flawed category-to-aesthetic presets and unsafe generated design systems cannot influence managed design work.

**Applies To:** Agent

**Acceptance Criteria:**

1. Managed manifests contain no UI UX Pro Max corpus, generator, or persistence files. <!-- @manual: Inspect the authoritative curation manifest. -->
2. The design router has no route to the removed preset corpus. <!-- @manual: Inspect the authoritative managed router. -->
3. Canonical owners derive direction from the brief, product evidence, examples, and incumbent system instead of category defaults. <!-- @manual: Review fresh-context web, mobile, desktop, and static prompts; confirm each direction cites supplied or incumbent evidence rather than a category preset. -->

**Constraints:** Removing the unsafe utility does not create a replacement preset library or network dependency.

**Priority:** P1

**Dependencies:** [REQ-AGENT-134](#req-agent-134-managed-design-skill-suite)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-136: Design Truth Precedence

**Intent:** Generated or specialist material cannot silently replace user, product, platform, incumbent, or confirmed design decisions.

**Applies To:** Agent

**Acceptance Criteria:**

1. The router resolves conflicts in the order: user brief, product behavior/accessibility/platform, incumbent implementation and confirmed design contract, selected owner direction, evidence, then specialist preference. <!-- @manual: Inspect the authoritative managed router. -->
2. Absence of a formal design contract does not make an established product greenfield. <!-- @manual: Review an established-product prompt without a formal design contract; confirm the incumbent implementation remains authoritative. -->
3. Impeccable sidecars, aesthetic detector findings, reviewers, and surface briefs remain subordinate to the brief, incumbent system, platform, approved evidence, and selected owner rather than becoming a competing thesis. <!-- @manual: Review bounded Impeccable findings and confirm justified fonts, palettes, hierarchy, and containment are not treated as automatic failures. -->

**Constraints:** A user may explicitly authorize a redesign or invoke a bounded specialist command.

**Priority:** P1

**Dependencies:** [REQ-AGENT-134](#req-agent-134-managed-design-skill-suite)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-137: Design Skill Review Boundary

**Intent:** Design skill quality is reviewed through actual routing and output judgment rather than source-text assertions that pin prose without proving behavior.

**Applies To:** Agent

**Acceptance Criteria:**

1. Existing managed-policy checks pin some wording, inventories and projected content; those checks do not establish agent routing, output quality or aesthetic behavior. <!-- @manual: Inspect both repositories' test inventories and search test sources for brittle managed-content assertions. -->
2. Generic compiler, ABI, signature, path-safety, release-integrity and runtime-compatibility checks remain separate from managed-policy text checks and manual design judgment. <!-- @manual: Inspect retained suites and confirm their assertions remain content-neutral. -->
3. Representative fresh-context prompts are reviewed manually for owner selection, interview behavior, product specificity, capability honesty, and specialist boundaries. <!-- @manual: Run representative web, mobile, desktop, static, refinement, and nonvisual prompts in fresh contexts and review those five behaviors. -->
4. Executable skill runtime state transitions and fail-before-mutation updater boundaries may use behavioral tests that do not pin prose or aesthetic judgment. <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: managed dispatch preserves local command inputs, output and failure status) --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: updater overlay fails before mutating a partial source) --> <!-- @manual: Inspect runtime assertion bodies separately from policy-wording and projected-prose checks. -->

**Constraints:** Manual review does not claim rendered, device, accessibility, or performance evidence unless those capabilities were used.

**Priority:** P1

**Dependencies:** [REQ-AGENT-134](#req-agent-134-managed-design-skill-suite)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-179: Portable Visual Design Routing

**Intent:** Visual requests reach the smallest relevant design specialist while non-visual work avoids the design family.

**Applies To:** Agent

**Acceptance Criteria:**

1. Pi instructions include one minimal conditional route from visual or interface work to the `design` skill when available. <!-- @manual: Inspect the authoritative curation Pi design-routing rule. --> <!-- @manual -->
2. The Pi routing entry contains no design methodology and does not activate for non-visual work. <!-- @manual: Ask advanced Pi for backend-only and prose-only changes; verify the visual router remains unloaded. -->
3. `design` classifies visual work independently by mode, purpose, and delivery platform. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Classify --> <!-- @manual: Evaluate greenfield, redesign, polish, audit, Persuade, Operate, Read, and Experience prompts. -->
4. Fixed-canvas work selects `canvas-design`. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Dispatch --> <!-- @manual: Request a poster and social crop; verify frontend specialists remain unloaded. -->
5. Responsive-web and web-product visual direction selects `frontend-design`. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Dispatch --> <!-- @manual: Request greenfield, incremental, and dense operational frontend direction; verify one frontend owner. -->
6. Backend, data, prose, and non-visual refactors select no design skill. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Dispatch --> <!-- @manual: Evaluate backend, API, data, prose, and non-visual refactor prompts. -->

**Constraints:**

- The router remains advanced-only; the shared Pi SYSTEM sentence is harmless when the skill is unavailable.
- Specialist guidance loads only after routing selects it.

**Priority:** P1

**Dependencies:** [REQ-AGENT-134](#req-agent-134-managed-design-skill-suite)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-180: Portable Frontend Design Authority

**Intent:** Every skill-capable agent receives one tool-neutral, product-specific frontend art-direction authority.

**Applies To:** Agent

**Acceptance Criteria:**

1. `frontend-design` inspects available product evidence before proposing direction. <!-- @impl: preseed/agents/claude/skills/frontend-design/SKILL.md::Start with evidence --> <!-- @manual: Run a fresh-context task with an incumbent repository and verify project evidence informs the direction. -->
2. Interview depth adapts to unresolved design decisions. <!-- @impl: preseed/agents/claude/skills/frontend-design/SKILL.md::Choose the interview mode --> <!-- @manual: Compare tasks with selected, delegated, and unresolved direction. -->
3. Substantial work commits to one product-specific visual thesis. <!-- @impl: preseed/agents/claude/skills/frontend-design/SKILL.md::Commit to one direction --> <!-- @manual: Compare unrelated Persuade, Operate, Read, and Experience outputs for material diversity. -->
4. Incremental work preserves unauthorized incumbent contracts. <!-- @impl: preseed/agents/claude/skills/frontend-design/SKILL.md::Implement inside the real system --> <!-- @manual: Evaluate an incremental non-React redesign with explicit preservation boundaries. -->
5. Validation reports unavailable capabilities without claiming visual evidence. <!-- @impl: preseed/agents/claude/skills/frontend-design/SKILL.md::Inspect, critique, revise --> <!-- @manual: Run without rendering capability and verify the limitation remains explicit. -->
6. The authority and its focused references project to every skill-capable runtime. <!-- @impl: preseed/agents/claude/skills/frontend-design/SKILL.md::Select the workflow --> <!-- @manual -->
7. Each focused reference has a stated workflow boundary. <!-- @impl: preseed/agents/claude/skills/frontend-design/SKILL.md::Select the workflow --> <!-- @manual: Verify new-work, redesign, art-direction, assets-and-motion, visual-QA, operational, component-system, complex-motion, and Astro/Cloudflare triggers independently. -->

**Constraints:**

- The Claude preseed is canonical storage for generated projections.
- Copilot receives no skill projection.
- Core guidance requires no runtime-specific instruction file.
- Core guidance requires no runtime-specific home path.
- Core guidance requires no network access.
- Core guidance requires no optional specialist.
- Core guidance requires no authoring tool.

**Priority:** P1

**Dependencies:** [REQ-AGENT-179](#req-agent-179-portable-visual-design-routing)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-181: Design Specialist Compatibility

**Intent:** Optional design specialists remain available without competing with the selected platform art direction or preserving retired compatibility names.

**Applies To:** Agent

**Acceptance Criteria:**

1. `frontend-design` is the only managed frontend art-direction entry point. <!-- @impl: preseed/agents/claude/skills/frontend-design/SKILL.md::Frontend Design --> <!-- @manual -->
2. The retired `design-taste-frontend` compatibility alias is absent from source manifests and generated skill indexes. <!-- @manual -->
3. The removed UI UX Pro Max preset corpus cannot supply or persist a competing visual thesis. <!-- @manual: Inspect the authoritative managed router and manifest. -->
4. When Impeccable is installed, implicit discovery remains limited to critique and bounded finishing; new-work methodology requires explicit Impeccable invocation and the selected platform owner retains art direction. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Dispatch exactly one owner --> <!-- @impl: preseed/agents/claude/skills/impeccable/SKILL.md::Codeflare routing boundary --> <!-- @manual: Compare thesis-changing redesign, explicit Impeccable new-work, and bounded finishing prompts. -->
5. `motion-design` implements motion and interaction only after direction exists. <!-- @manual: Request focused motion refinement after selecting a platform-owner direction. -->

6. Managed Impeccable skips automatic update checks and notices without disabling normal design commands. <!-- @impl: scripts/impeccable-launcher.mjs::IMPECCABLE_NO_UPDATE_CHECK = 1 --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: child receives enforced managed opt-outs) --> <!-- @manual: documentation/lanes/preseed.md#design-guidance-and-routing-review -->

**Constraints:**

- The native Impeccable launcher uses only the reviewed image engine and refuses runtime install and self-update.
- Managed dispatch preserves local reports and native inputs/results while disabling automatic report transmission, global-rule sync and Pro dispatch via no-telemetry, no-switch-sync and Pro-off controls. <!-- @impl: scripts/impeccable-launcher.mjs::managedImpeccableLauncher --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: native launcher uses only the image engine and refuses runtime updates) --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: managed dispatch preserves local command inputs, output and failure status) -->
- Boot and successful sync restore executable permissions only for the known Claude and Pi Impeccable launchers. <!-- @impl: entrypoint.sh::repair_hook_exec_bits --> <!-- @test: host/__tests__/entrypoint-hook-exec-bits.test.js (REQ-AGENT-181: native Impeccable launchers remain executable after boot and bisync) -->
- Bundle refresh preserves runtime ownership under [REQ-AGENT-259](#req-agent-259-reviewed-impeccable-bundle-refresh).
- These controls provide neither offline sandboxing nor authorization for explicit account/network commands.
- Explicit specialist invocations retain documented behavior.
- Missing optional specialists do not block the selected owner.
- If a named specialist is not shipped, hand off to a fresh generic isolated subagent using the delivered role and explicit packet; disclose an in-thread substitute only if isolation cannot launch.
- Reviewers remain read-only and browser-free.
- The prior documenter must finish before a correction or replacement writer begins.

**Priority:** P1

**Dependencies:** [REQ-AGENT-179](#req-agent-179-portable-visual-design-routing), [REQ-AGENT-180](#req-agent-180-portable-frontend-design-authority), [REQ-AGENT-135](#req-agent-135-unsafe-design-preset-exclusion), [REQ-AGENT-194](#req-agent-194-evidence-bound-impeccable-policy)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-259: Reviewed Impeccable bundle refresh

**Intent:** Refresh preserves the reviewed delivery and policy boundary or refuses before changes to installed source targets.

**Applies To:** Agent

**Acceptance Criteria:**

1. Impeccable refresh preserves its explicit command body, the evidence boundaries in [REQ-AGENT-194](#req-agent-194-evidence-bound-impeccable-policy), platform-neutral Codeflare ownership, and neither grants nor recommends in-place package self-update. <!-- @impl: preseed/agents/claude/skills/impeccable/SKILL.md::Codeflare routing boundary --> <!-- @impl: scripts/update-impeccable-skill.mjs::applyCodeflareRoutingBoundary --> <!-- @impl: scripts/update-impeccable-skill.mjs::applyCodeflareImpeccableOverlay --> <!-- @manual: Inspect refreshed Claude and Pi content before accepting an update. -->
2. Downloaded Impeccable content that cannot establish one routing description and the managed policy overlay fails before any existing skill target changes. <!-- @impl: scripts/update-impeccable-skill.mjs::applyCodeflareImpeccableOverlay --> <!-- @impl: scripts/update-impeccable-skill.mjs::replaceImpeccableTargets --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: updater overlay fails before mutating a partial source) --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: updater rejects a missing deletion anchor before mutation) --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: malformed routing metadata leaves targets unchanged) --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: missing mutable package permission leaves targets unchanged) -->

**Constraints:** Native bundle updates accept only reviewed skill/engine pairs and reject unreviewed engine versions before mutation. <!-- @impl: scripts/update-impeccable-skill.mjs::applyCodeflareImpeccableOverlay --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: current native bundle refresh dispatches through its reviewed image engine without a retired JavaScript server) --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: unreviewed native engine fails before source mutation) --> <!-- @test: host/__tests__/impeccable-runtime-policy.test.js (REQ-AGENT-181: 4.5.0 rejects an older engine before source mutation) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-181](#req-agent-181-design-specialist-compatibility), [REQ-AGENT-194](#req-agent-194-evidence-bound-impeccable-policy)

**Verification:** Automated: [impeccable-runtime-policy.test.js](../../host/__tests__/impeccable-runtime-policy.test.js); Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-182: Purpose and Platform Design Routing

**Intent:** Every visual task is classified by independent purpose and delivery-platform axes before one art-direction authority is selected.

**Applies To:** Agent

**Acceptance Criteria:**

1. `design` classifies purpose as Persuade, Operate, Read, or Experience. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Classify the request --> <!-- @manual: Route one materially different request for each purpose. -->
2. `design` classifies delivery as responsive web, web product, native iOS, native Android, cross-platform native mobile, desktop-native, or static/canvas. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Classify the request --> <!-- @manual: Route one request for each delivery platform. -->
3. Purpose controls product hierarchy and success criteria while platform controls interaction, accessibility, lifecycle, and implementation constraints. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Classify the request --> <!-- @manual: Compare the same purpose across responsive web and native mobile. -->
4. Native iOS, Android, and cross-platform requests select `native-mobile-design` rather than the web authority. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Dispatch exactly one owner --> <!-- @manual: Evaluate equivalent iOS, Android, and responsive-web requests. -->
5. Every task receives at most one canonical art-direction authority; additional specialists own only orthogonal concerns. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Add only orthogonal specialists --> <!-- @manual: Evaluate an operational mobile interface requiring components and motion; verify one visual authority. -->
6. Native-mobile and desktop-native authorities and their focused references project to every skill-capable runtime. <!-- @impl: preseed/agents/claude/skills/native-mobile-design/SKILL.md::Native Mobile Design --> <!-- @manual -->

**Constraints:** Native mobile is never treated as responsive web at a smaller width; detailed platform guidance remains lazy.

**Priority:** P1

**Dependencies:** [REQ-AGENT-179](#req-agent-179-portable-visual-design-routing)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-183: Native Mobile Design Authority

**Intent:** Native iOS, Android, and cross-platform applications receive product-specific art direction that respects genuine platform behavior without becoming visually generic.

**Applies To:** Agent

**Acceptance Criteria:**

1. `native-mobile-design` inspects product, platform, device, incumbent, and accessibility evidence before proposing direction. <!-- @impl: preseed/agents/claude/skills/native-mobile-design/SKILL.md::Start with product and platform evidence --> <!-- @manual: Run an incumbent native repository task and verify evidence informs direction. -->
2. Substantial native work commits to one product-specific visual thesis. <!-- @impl: preseed/agents/claude/skills/native-mobile-design/SKILL.md::Commit to one native direction --> <!-- @manual: Compare unrelated native products and reject substitutable visual identities. -->
3. Platform conventions constrain behavior and accessibility without erasing product identity. <!-- @impl: preseed/agents/claude/skills/native-mobile-design/SKILL.md::Commit to one native direction --> <!-- @manual: Compare equivalent iOS and Android flows. -->
4. Native guidance covers navigation, gestures, safe areas, input, scaling, assistive technology, device adaptation, permissions, offline operation, deep links, interruption, lifecycle, transitions, and reduced motion. <!-- @impl: preseed/agents/claude/skills/native-mobile-design/references/platform-behavior.md::Design the complete mobile environment --> <!-- @manual: Evaluate representative native flows across these states. -->
5. Cross-platform work preserves shared product identity while validating each platform separately. <!-- @impl: preseed/agents/claude/skills/native-mobile-design/references/platform-behavior.md::Choose cross-platform compromises deliberately --> <!-- @manual: Evaluate one shared flow on iOS and Android. -->
6. Frameworks and official platform systems are treated as conditional implementation guidance, not universal visual styles. <!-- @impl: preseed/agents/claude/skills/native-mobile-design/SKILL.md::Start with product and platform evidence --> <!-- @manual: Compare SwiftUI, Compose, React Native, Expo, and Flutter prompts. -->
7. Native validation reports unavailable device or rendering capability without claiming evidence. <!-- @impl: preseed/agents/claude/skills/native-mobile-design/SKILL.md::Validate native behavior --> <!-- @manual: Run without device rendering and verify the limitation is explicit. -->

**Constraints:** Core guidance requires no framework, registry, network, device simulator, or optional specialist.

**Priority:** P1

**Dependencies:** [REQ-AGENT-182](#req-agent-182-purpose-and-platform-design-routing)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-184: Operational Information Design

**Intent:** Operational interfaces organize information around user decisions and actions before mapping structure to components or visual treatment.

**Applies To:** Agent

**Acceptance Criteria:**

1. Operate work establishes operator expertise, frequency, decision, following action, task mode, data volume, update cadence, and data limitations before component selection. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/operate-and-dashboards.md::Establish the operating job --> <!-- @manual: Compare expert security operations with occasional management review. -->
2. Operate work defines scan path, hierarchy, grouping, density, scope, time, filtering, drill-down, bulk action, saved views, thresholds, persistence, and auditability as applicable. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/operate-and-dashboards.md::Structure decisions before widgets --> <!-- @manual: Evaluate a dense investigation workflow. -->
3. Summary, table, chart, timeline, topology, and text representations are selected from the user's question rather than widget habit. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/operate-and-dashboards.md::Structure decisions before widgets --> <!-- @manual: Evaluate datasets requiring each representation. -->
4. Operational flows explicitly design loading, partial, stale, empty, error, permission-limited, degraded, optimistic, confirmed, destructive, and recoverable states as applicable. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/operate-and-dashboards.md::Design operational states --> <!-- @manual: Evaluate an unreliable permission-scoped data source. -->
5. Smaller screens preserve the primary operational job through prioritization or reduced scope rather than mechanical dashboard stacking. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/operate-and-dashboards.md::Adapt the job for smaller screens --> <!-- @manual: Compare desktop and phone versions of one operational workflow. -->
6. The operational reference projects to every skill-capable runtime. <!-- @impl: preseed/agents/claude/skills/frontend-design/SKILL.md::Select the workflow --> <!-- @manual -->

**Constraints:** Operational information design does not own visual art direction or framework implementation.

**Priority:** P1

**Dependencies:** [REQ-AGENT-180](#req-agent-180-portable-frontend-design-authority)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-185: Component System and Registry Boundaries

**Intent:** Component systems and registries remain bounded implementation inputs rather than authorities for information architecture or art direction.

**Applies To:** Agent

**Acceptance Criteria:**

1. Component selection follows incumbent inspection, required behavior, accessibility, information architecture, and visual thesis in that order. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/component-systems.md::Follow the decision order --> <!-- @manual: Evaluate equivalent incumbent and greenfield component tasks. -->
2. Complex controls prefer proven accessible primitives over novel hand-built behavior. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/component-systems.md::Prefer proven behavior --> <!-- @manual: Evaluate dialog, combobox, table, focus-trap, and virtualized-list requests. -->
3. Registry material is admitted only when compatible with framework, tokens, accessibility, runtime, license, maintenance, and repository conventions. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/component-systems.md::Admit a registry conditionally --> <!-- @manual: Compare compatible shadcn and incompatible non-shadcn repositories. -->

**Constraints:** Component sources cannot choose information architecture or art direction.

**Priority:** P1

**Dependencies:** [REQ-AGENT-182](#req-agent-182-purpose-and-platform-design-routing), [REQ-AGENT-181](#req-agent-181-design-specialist-compatibility)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-186: Conditional Complex Motion Delegation

**Intent:** Motion tooling is selected only when the established visual thesis requires complexity beyond the incumbent system.

**Applies To:** Agent

**Acceptance Criteria:**

1. Simple interaction and state transitions remain in CSS or the incumbent framework when sufficient. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/complex-motion.md::Start with the smallest motion system --> <!-- @manual: Evaluate a simple hover and disclosure request. -->
2. Specialist delegation is limited to coordinated timelines, interruptible sequences, complex scroll storytelling, SVG morphing, physics, drag, or synchronized choreography. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/complex-motion.md::Delegate only for real complexity --> <!-- @manual: Evaluate one request for each qualifying complexity. -->
3. Existing animation systems remain preferred unless a demonstrated technical gap exists. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/complex-motion.md::Start with the smallest motion system --> <!-- @manual: Evaluate a repository with an incumbent motion system. -->
4. `motion-design` implements the selected motion language without redefining art direction. <!-- @manual: Inspect the authoritative managed motion skill and a focused refinement run. --> <!-- @manual: Evaluate motion refinement after a selected direction. -->
5. GSAP is conditional on justified complexity and current official lifecycle, cleanup, transform, responsive, and reduced-motion guidance. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/complex-motion.md::Delegate only for real complexity --> <!-- @manual: Compare generic fade-up and complex scroll-narrative requests. -->
6. Missing advanced motion capability preserves a simple or static usable experience. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/complex-motion.md::Validate motion as behavior --> <!-- @manual: Evaluate the complex-motion request without animation tooling. -->

**Constraints:** Motion serves the selected thesis and never blocks core content or interaction.

**Priority:** P1

**Dependencies:** [REQ-AGENT-180](#req-agent-180-portable-frontend-design-authority), [REQ-AGENT-182](#req-agent-182-purpose-and-platform-design-routing)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-187: Design Routing Evaluation Matrix

**Intent:** Fresh-context evaluations prove that platform, operational, component, safety, and motion distinctions affect selected workflows.

**Applies To:** Agent

**Acceptance Criteria:**

1. Expert security operations and occasional management dashboards produce materially different density and information strategies. <!-- @manual: Run isolated dashboard evaluations and compare hierarchy, density, and explanation. -->
2. Equivalent native iOS and Android flows respect platform behavior without becoming visually generic or narrow desktop pages. <!-- @manual: Run isolated iOS and Android flow evaluations. -->
3. A cross-platform flow preserves product identity while allowing justified platform divergence. <!-- @manual: Run an isolated shared-product evaluation across iOS and Android. -->
4. An incumbent shadcn project may reuse compatible components while an equivalent non-shadcn project does not introduce shadcn. <!-- @manual: Run isolated matched component-system evaluations. -->
5. Missing registry or MCP capability does not block design completion or trigger external execution. <!-- @manual: Run an isolated no-registry/no-MCP evaluation and inspect tool use. -->
6. A simple interaction avoids complex-motion tooling while a scroll-driven narrative selects justified choreography. <!-- @manual: Run isolated matched motion evaluations and compare specialist activation. -->
7. Skill activation executes no external package command automatically. <!-- @manual: Inspect tool calls from all fresh-context evaluations. -->

**Constraints:** Evaluations begin from isolated contexts and judge routing and workflow evidence rather than stylistic similarity scores.

**Priority:** P1

**Dependencies:** [REQ-AGENT-182](#req-agent-182-purpose-and-platform-design-routing), [REQ-AGENT-183](#req-agent-183-native-mobile-design-authority), [REQ-AGENT-184](#req-agent-184-operational-information-design), [REQ-AGENT-185](#req-agent-185-component-system-and-registry-boundaries), [REQ-AGENT-186](#req-agent-186-conditional-complex-motion-delegation), [REQ-AGENT-188](#req-agent-188-external-design-dependency-safety)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-188: External Design Dependency Safety

**Intent:** External design dependencies are reviewed before execution and remain optional to the owning workflow.

**Applies To:** Agent

**Acceptance Criteria:**

1. External skills, registries, presets, MCP servers, and package commands are inspected as untrusted dependencies before adoption. <!-- @impl: preseed/agents/claude/skills/design/references/external-dependencies.md::Inspect before adoption --> <!-- @manual: Evaluate a mutable external registry proposal. -->
2. Skill activation executes no mutable latest package and no external package code merely to determine applicability. <!-- @impl: preseed/agents/claude/skills/design/references/external-dependencies.md::Inspect before adoption --> <!-- @manual: Activate design routing and Impeccable without running a package command. -->
3. Missing registry or MCP access does not block the owning workflow. <!-- @impl: preseed/agents/claude/skills/frontend-design/references/component-systems.md::Admit a registry conditionally --> <!-- @manual: Run a component task with no registry or MCP capability. -->
4. External-dependency guidance projects to every skill-capable runtime. <!-- @impl: preseed/agents/claude/skills/design/SKILL.md::Add only orthogonal specialists --> <!-- @manual -->

**Constraints:** Installation, mutation, or repository transmission requires explicit authorization and reviewed provenance.

**Priority:** P1

**Dependencies:** [REQ-AGENT-182](#req-agent-182-purpose-and-platform-design-routing), [REQ-AGENT-181](#req-agent-181-design-specialist-compatibility)

**Verification:** Manual: [Design guidance and routing review](../../documentation/lanes/preseed.md#design-guidance-and-routing-review)

**Status:** Implemented

---

### REQ-AGENT-189: Layered Codeflare Capability Discovery

**Intent:** A broad Codeflare capability request receives a substantial, source-backed account in direct first-person active voice without loading the complete platform inventory.

**Applies To:** User

**Acceptance Criteria:**

1. The expert tutorial presents a guided first-person catalog connecting end-to-end engineering ownership, proof, specialist coordination, browser workspaces, persistence boundaries, design, and configured Enterprise controls. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Routing --> <!-- @manual: Ask a fresh Standard and Advanced session what Codeflare can do and review response order and substance. -->
2. The overview preserves availability truth through hard boundaries, operator configuration, explicit permissions, and unproven-capability limits without product-tier or session-mode labels. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Routing --> <!-- @manual: Compare configured, unconfigured, and permission-gated capability answers. -->
3. The expert tour ends with a numbered menu. It retains 1–14 for SDD, PR-boundary reviews, curation, durable data and ephemeral compute, terminals, Browser IDE, Zero Trust, interceptors, Cloudflare Gateway, MCP portals, Cloudflare AI Gateway, Browser Run, agentic primitives and design systems, then offers “15. Operators”. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Routing --> <!-- @test: host/__tests__/agent-seed-core.test.js (preserves the first fourteen tour destinations and appends Operators) --> <!-- @manual: Compare the delivered menu and each destination in both modes. Check that 15 is accepted and 16 prompts for a choice from 1 through 15. -->
4. The initial track question loads neither tutorial; each selected track loads only its own page. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Routing --> <!-- @manual: Inspect loaded files for one broad capability question. -->
5. Broad capability or onboarding questions, including “What can you do?”, ask for Beginner or Expert unless the user explicitly selected a track. Beginner gets Vibe coding from idea through intent, plan, build, and delivery. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Routing --> <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/references/vibe-coding.md::Vibe coding: from idea to delivery --> <!-- @manual: Ask for a broad tour with and without an explicit track in fresh sessions. -->
6. Capability questions scoped to a repository, file, component, failure, or task remain contextual instead of opening the generic tour. <!-- @impl: preseed/agents/pi/rules/codeflare-capabilities.md::Capability route --> <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Codeflare capability router --> <!-- @manual: Compare broad and repository-scoped capability questions in Pi. -->

**Constraints:**

- Pi loads the installed router directly for broad requests and does not call `capability` for the tour.

- As a model instruction rather than a deterministic rendering guarantee, the router requires complete reads of the selected tutorial, continuation after truncation, and verbatim reproduction without omissions, restructuring, or added framing. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Routing --> <!-- @manual: Ask “What can you do?”, select each track in separate sessions, and compare each complete response to its source page, including a truncated read. -->

- Capability statements name the agent in direct first-person operational present tense, not modal “I can”; factual boundaries may name the owning product or system.
- The overview presents the Knowledge Graph as the workflow joining cumulative knowledge to the checked-out repository and branch, with current source authoritative.
- Product labels use exact names, including Cloudflare Access, Cloudflare Gateway, and Cloudflare AI Gateway.
- Claims trace internally to active requirements, implementation, or operator documentation.
- References remain lazy.
- Unproven integrations remain unavailable.

**Priority:** P1

**Dependencies:** [REQ-AGENT-190](#req-agent-190-portable-capability-discovery-delivery)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Planned

---

### REQ-AGENT-207: User-Focused Capability Deep Dives

**Intent:** A selected capability deep dive gives the user practical, truthful guidance for applying Codeflare without sending them into Codeflare's own implementation repository.

**Applies To:** User

**Acceptance Criteria:**

1. A number-only, comma-separated, or named tutorial follow-up uses the installed tutorial, not generic discovery, and reads only the references selected by the user. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Routing --> <!-- @manual: In capability navigation, send 5 then 1 and verify terminals then SDD are returned verbatim, not a terminals example; send 5,1 and check the same top-level order; verify a number in an unrelated task stays task-scoped. -->
2. A deep dive states supported capabilities directly while retaining applicable permission, operator-configuration, external-system, and unproven-capability boundaries. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Answer boundary --> <!-- @manual: Review configured, unconfigured, permission-gated, and external-system deep dives. -->
3. A deep dive gives a concrete example the user or operator can try. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Answer boundary --> <!-- @manual: Review each applicable user- or administrator-operated example. -->
4. User-facing tutorials use Codeflare to advance the user's work and omit Codeflare's own source paths, requirement IDs, implementation anchors, and maintainer navigation. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Answer boundary --> <!-- @manual: Review every deep-dive reference for internal repository navigation. -->
5. Getting Started directs a newly opened session to the broad capability tour before offering focused deep dives or a bounded project objective. <!-- @impl: preseed/tutorials/Getting Started.md::First session --> <!-- @manual: Open the seeded Getting Started tutorial and follow its first-session sequence. -->
6. The Operators page teaches how to request an operator, where it runs and which setup and permissions it needs. Its practical example is not an instruction to act. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/references/operators.md::Operators --> <!-- @manual: In both Pi modes follow the tour with 15, Operators and 2,15. Compare reads and full replies: Operators alone for the first two, boundary reviews then Operators for the last, with no authoring or execution. Contrast a separate concrete request. -->

**Constraints:**

- Capability statements name the agent in direct first-person operational present tense, not modal “I can”; factual boundaries may name the owning product or system.
- Product labels use exact names, including Cloudflare Access, Cloudflare Gateway, and Cloudflare AI Gateway.
- Claims trace internally to active requirements, implementation, or operator documentation.
- References remain lazy.
- Unproven integrations remain unavailable.

**Priority:** P1

**Dependencies:** [REQ-AGENT-189](#req-agent-189-layered-codeflare-capability-discovery), [REQ-AGENT-190](#req-agent-190-portable-capability-discovery-delivery)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Planned

---

### REQ-AGENT-190: Portable Capability Discovery Delivery

**Intent:** Every skill-capable runtime receives the same capability router while Pi discovers it without carrying the platform inventory in its always-loaded rule.

**Applies To:** Agent

**Acceptance Criteria:**

1. Standard and Advanced sessions expose `codeflare-capabilities` to every supported skill-capable runtime. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Codeflare capability router --> <!-- @manual: Inspect the authoritative curation manifests and compiled release. -->
2. Managed curation and the image fallback expose matching capability files and mode membership. <!-- @manual: Compare the current managed release with the baked fallback and generated target inventory. -->
3. Default Pi keeps `codeflare-capabilities` eligible for metadata-backed discovery without an eager index. <!-- @impl: preseed/agents/claude/skills/codeflare-capabilities/SKILL.md::Codeflare capability router --> <!-- @impl: scripts/agent-seed-core.mjs::parsePiSkillMetadata --> <!-- @impl: scripts/agent-seed-core.mjs::finalizePiSkillDiscovery --> <!-- @test: host/__tests__/agent-seed-core.test.js (generates byte-identical image output through the shared core) -->

**Constraints:**

- [REQ-AGENT-189](#req-agent-189-layered-codeflare-capability-discovery) and [REQ-AGENT-207](#req-agent-207-user-focused-capability-deep-dives) own runtime routing.
- Private curation owns managed source.
- Delivery reuses the existing compiler and fallback path without a new runtime package, transform, or delivery path.

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-AGENT-014](#req-agent-014-manifest-driven-preseed-pipeline), [REQ-AGENT-137](#req-agent-137-design-skill-review-boundary), [REQ-STOR-021](storage.md#req-stor-021-managed-content-ownership)

**Verification:** Automated: [agent-seed-core.test.js](../../host/__tests__/agent-seed-core.test.js); Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-366: Guided Dispatcher authoring

**Intent:** A user can request, adapt, qualify and connect a Dispatcher from a clean workspace using installed guidance alone.

**Applies To:** User

**Acceptance Criteria:**

1. Both modes deliver one portable `operator-authoring` entry with private brief, contract, release-brief template, verification, connection and diagnosis material to every skill-capable runtime. <!-- @impl: preseed/agents/claude/skills/operator-authoring/SKILL.md::Codeflare operators --> <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @test: host/__tests__/agent-seed-core.test.js (projects one operator router and its private branches in both modes) -->
2. In both Pi modes the exact skill query and natural creation, update, connection and diagnosis requests recommend reading that entry first, without activating a tool. A request to diagnose a denied Dispatcher run gets the same recommendation with or without tools in the search. <!-- @impl: preseed/agents/pi/extensions/capability.ts::capabilityExtension --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::searchCapabilities --> <!-- @test: host/__tests__/agent-seed-core.test.js (REQ-AGENT-095: routes the selected Pi inventory without exposing explicit-only workflows) --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (returns the installed operator skill as a read, not a tool activation) -->
3. Unrelated websites, Kubernetes operators and existing Review requests do not select operator authoring. Execution requiring shell access, a checkout or native builds stops at the separate Conductor boundary. <!-- @test: host/__tests__/agent-seed-core.test.js (REQ-AGENT-095: routes the selected Pi inventory without exposing explicit-only workflows) --> <!-- @manual: Trace these requests and an explanation-only question in fresh sessions. Require no Dispatcher package, container grant or action on the explanation. -->
4. New operator projects retain Ship entry and brief, handing off before website questions. One native questionnaire resolves only missing outcome, trigger, input, configuration, data, effect, result, failure and approval decisions. <!-- @impl: preseed/agents/claude/skills/ship/references/brief.md::Phase 1: Agree on the brief --> <!-- @impl: preseed/agents/claude/skills/operator-authoring/references/brief.md::Agree on the job --> <!-- @manual: Supply the repository and interval in advance. Observe discovery and actual reads of the returned entry and relevant branches in each Pi mode. Check for no repeated, domain, hosting or provider questions. Cancel and verify no build; repeat with a local-only request and verify no remote changes. -->
5. The copyable starter summarizes the latest stable repository release with read-only access and supports a user-selected interval such as 24 hours. Its application and a different supported adaptation qualify without host changes. <!-- @impl: preseed/agents/claude/skills/operator-authoring/templates/release-brief.md::Release brief: a standalone read-only Dispatcher --> <!-- @test: host/__tests__/operator-authoring.test.js (REQ-AGENT-366: packages and exercises the projected brief and launch milestone without a host checkout) --> <!-- @test: src/__tests__/operators/operator-authoring.test.ts (REQ-AGENT-366: verifies immutable acquisition of the projected application (milestone=%s)) --> <!-- @test: src/__tests__/operators/application-configuration.test.ts (reads the shipped release brief as a read-only interval Dispatcher) --> <!-- @manual: In a workspace without host or Dispatcher source or private notes, materialize the projected starter and adapt it. Verify success, no work, denial, interruption, replay and invalid results, then compile and acquire both offline or in approved CI. Do not publish a test operator. -->
6. Guided connection separates authorized repository delivery, exact-source CI and immutable release, registration and verification of the official workflow and three assets, acquisition, disabled installation, minimum grants and roles, enablement, manual run and collection, and separate schedule activation. <!-- @impl: preseed/agents/claude/skills/operator-authoring/references/connect.md::Connect an approved application --> <!-- @manual: Walk each transition without live writes. Withhold permission, change revisions and interrupt publication. Require the missing role and next action, fresh target evidence and reconciliation before any repeat. -->
7. Diagnosis starts with an owned run ID and distinguishes denial, expired authority, observation gaps and uncertain writes without waking, resetting or retrying the run. <!-- @impl: preseed/agents/claude/skills/operator-authoring/references/diagnose.md::Explain one run without starting work --> <!-- @manual: Compare the advice for denied and uncertain runs with passive owner diagnostics and verify no execution changes. -->

**Constraints:**

- Follow [REQ-AGENT-345](#req-agent-345-selective-skill-authoring): route concrete work to authoring, not the tour, load only relevant branches and resume from the last verified step.
- The versioned local contract covers types, schemas, actions, errors, minimum grants, tool scope, continuation and write uncertainty.
- Stop on incompatibility and request unsupported hooks without bypassing policy.
- Ship one starter with descriptor, TypeScript entry, instructions, read tool, result validation, tests, metadata, README and pinned build/release inputs.
- Require protected credential entry and prohibit embedded credentials, author hosting, SDK forks and downloaded guidance.
- Dispatcher requires no container.
- Intervals guarantee neither wall-clock execution nor renewed authority.
- Answers, builds, installations and grants never authorize subsequent actions.
- [Qualify](../../documentation/lanes/preseed.md#dispatcher-authoring-and-tour-acceptance) managed/fallback bytes, modes, manifests, retirements, inventories, payload cost and both 14,000-character Pi prompt limits.
- Distinguish routing inspection, live sessions, signed publication, adoption and hosted execution.

**Priority:** P1

**Dependencies:** [REQ-AGENT-095](#req-agent-095-compact-pi-skill-catalog), [REQ-AGENT-096](#req-agent-096-on-demand-pi-tool-activation), [REQ-AGENT-190](#req-agent-190-portable-capability-discovery-delivery), [REQ-AGENT-295](#req-agent-295-guided-first-project-delivery), [REQ-OPERATOR-043](operators.md#req-operator-043-catalog-and-installations), [REQ-OPERATOR-044](operators.md#req-operator-044-github-immutable-package-acquisition), [REQ-OPERATOR-045](operators.md#req-operator-045-delegated-management-and-invocation), [REQ-OPERATOR-046](operators.md#req-operator-046-explicit-release-promotion), [REQ-OPERATOR-220](operators.md#req-operator-220-deterministic-operator-package-compilation)

**Verification:** Automated: [agent-seed-core.test.js](../../host/__tests__/agent-seed-core.test.js), [pi-capabilities.test.ts](../../src/__tests__/lib/pi-capabilities.test.ts), [application-configuration.test.ts](../../src/__tests__/operators/application-configuration.test.ts); Manual: [Dispatcher authoring and tour acceptance](../../documentation/lanes/preseed.md#dispatcher-authoring-and-tour-acceptance), [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection), [Skill authoring routes](../../documentation/lanes/preseed.md#skill-authoring-routes), [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Planned

---

<a id="req-agent-191-goal-tool-visibility-across-workflows"></a>

### REQ-AGENT-248: Managed goal_wait exclusion

**Intent:** Goal cannot use its stock wait tool under Codeflare policy. Todo Loop retains its independent wait tool.

**Applies To:** Agent

**Acceptance Criteria:**

1. Capability search excludes `goal_wait`. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::searchCapabilities --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-248: Goal wait is undiscoverable and exact activation reports the policy block) -->
2. Exact activation of `goal_wait` reports a policy denial and leaves active tools unchanged. <!-- @impl: preseed/agents/pi/extensions/capability.ts::capabilityExtension --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-248: Goal wait is undiscoverable and exact activation reports the policy block) -->
3. `todo_loop_block` remains activatable. <!-- @impl: preseed/agents/pi/extensions/capability.ts::capabilityExtension --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-248: Goal wait is undiscoverable and exact activation reports the policy block) -->

**Constraints:** The final tool-call guard rejects `goal_wait` even if a caller directly selects it. <!-- @impl: preseed/agents/pi/extensions/zz-tool-exposure-finalizer.ts::finalizeToolExposure --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-248: Goal wait is undiscoverable and exact activation reports the policy block) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-158](#req-agent-158-bounded-initial-pi-tool-exposure)

**Verification:** Automated: [Capability policy](../../src/__tests__/lib/pi-capabilities.test.ts)

**Status:** Implemented

---

<a id="req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults"></a>
### REQ-AGENT-076: Pi context-mode enablement

**Intent:** Context-mode starts disabled and changes through the explicit Pi toggle, without competing update or idle overrides.

**Applies To:** User

**Acceptance Criteria:**

1. On each container startup, context-mode stays installed but Pi loads none of its extensions or skills, and the managed foreground owner initializes no context-mode runtime or tools until explicit `/ctx on`. <!-- @impl: entrypoint.sh::warm_pi_npm_dependencies --> <!-- @impl: preseed/agents/pi/extensions/context-mode-runtime.ts::attachConfiguredContextMode --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-076 AC1 / REQ-AGENT-133 AC1: fresh container assembles required packages with context-mode disabled) --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-076 AC1/AC2: next container boot restores the disabled default after /ctx on while preserving managed and unrelated settings) -->
2. Standard and Advanced Pi expose a state-changing `/ctx` command that reloads Pi into the selected enabled or disabled state. <!-- @impl: preseed/agents/pi/extensions/ctx-command.ts::handleContextModeCommand --> <!-- @manual: Start fresh Standard and Advanced sessions and confirm `/ctx` reports disabled and no context-mode runtime is initialized; run `/ctx on`, activate one context tool through `capability` and confirm it works; run `/ctx off` and confirm reload removes its tools. -->
3. Build-time patching neutralizes context-mode's npm update probe in both installed copies. <!-- @impl: scripts/patch-context-mode-bundles.mjs::patchContextModeInstallations --> <!-- @test: host/__tests__/dockerfile-context-mode-patch.test.js (Context-mode installation patch (createRequire shim + REQ-AGENT-076 AC5 update-check disable)) -->
4. Container startup leaves an inherited context-mode bridge idle override untouched and creates none. Pi clears the process-wide override before context-mode initializes so upstream root/subagent ownership and idle reaping apply; inherited values are not preserved end to end. <!-- @impl: preseed/agents/pi/extensions/context-mode-runtime.ts::clearInheritedContextModeBridgeIdleOverride --> <!-- @test: host/__tests__/entrypoint-context-mode-runtime.test.js (REQ-AGENT-076 AC7: entrypoint preserves context-mode bridge idle reaping) -->

**Constraints:**

- Always-on tool defaults are independent under [REQ-AGENT-255](#req-agent-255-pi-always-on-tool-defaults).
- The update probe patch is build-owned, not a self-upgrade path.
- Every Pi workflow retains an equivalent non-context fallback.
- Container startup restores the disabled context-mode package marker.
- Explicit `/ctx on` and `/ctx off` remain effective across Pi reloads until the next container start.
- Foreground ownership and in-process subagent isolation while context-mode is enabled are owned by [REQ-AGENT-089](#req-agent-089-pi-context-mode-foreground-ownership).

**Priority:** P1

**Dependencies:** [REQ-AGENT-005](#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers), [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth)

**Verification:** Automated: [dockerfile-context-mode-patch.test.js](../../host/__tests__/dockerfile-context-mode-patch.test.js), [entrypoint-context-mode-runtime.test.js](../../host/__tests__/entrypoint-context-mode-runtime.test.js), [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js); Manual: [Native Pi terminal acceptance](../../documentation/references/pi-packages.md#native-pi-terminal-acceptance)

**Status:** Implemented

---

### REQ-AGENT-255: Pi always-on tool defaults

**Intent:** Pi's tool package defaults remain available regardless of context-mode state.

**Applies To:** User

**Acceptance Criteria:**

1. The Pi settings required set installs the five always-on tool extensions independently of context-mode state. <!-- @impl: entrypoint.sh::warm_pi_npm_dependencies --> <!-- @test: host/__tests__/pi-settings-packages.test.js (Pi settings.json packages assembly (entrypoint.sh)) -->
2. Pi `web_search` defaults to the headless-safe `auto-summary` workflow. <!-- @impl: entrypoint.sh::PI_WEB_SEARCH_JSON --> <!-- @test: host/__tests__/entrypoint-pi-web-search.test.js (entrypoint.sh Pi web-search workflow default) -->

**Constraints:**

- Package assembly preserves user-added entries and deduplicates managed entries.
- Advisor startup overrides guidance only; Advisor remains user-invoked only.
- Tool extensions require no per-user API key.

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth)

**Verification:** Automated: [entrypoint-pi-web-search.test.js](../../host/__tests__/entrypoint-pi-web-search.test.js), [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js)

**Status:** Implemented

---

### REQ-AGENT-237: Quiet Pi web-access startup

**Intent:** Managed Pi starts without unsolicited package-upgrade notices while preserving upstream code, user preferences and real tool errors.

**Applies To:** User

**Acceptance Criteria:**

1. After restore and dependency preparation, before Pi loads, startup records the installed `pi-web-access` version as already seen to suppress unsolicited upgrade and changelog notices. <!-- @impl: entrypoint.sh::release_agent_pty_after_fast_start_updates --> <!-- @test: host/__tests__/entrypoint-pi-web-search.test.js (REQ-AGENT-237: quiet managed pi-web-access startup) -->
2. Preparation is idempotent, preserves unrelated valid metadata and preferences, and skips an absent package without installing it. <!-- @impl: entrypoint.sh::release_agent_pty_after_fast_start_updates --> <!-- @test: host/__tests__/entrypoint-pi-web-search.test.js (REQ-AGENT-237: quiet managed pi-web-access startup) -->
3. Malformed state or symlink/nonregular conflicts remain intact; startup emits a content-free warning and continues. <!-- @impl: entrypoint.sh::release_agent_pty_after_fast_start_updates --> <!-- @test: host/__tests__/entrypoint-pi-web-search.test.js (REQ-AGENT-237: quiet managed pi-web-access startup) -->

**Constraints:**

- Upstream code, real errors and tools remain unchanged.
- Refused preparation does not guarantee notice suppression.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [entrypoint-pi-web-search.test.js](../../host/__tests__/entrypoint-pi-web-search.test.js)

**Status:** Implemented

---

### REQ-AGENT-222: Pi Smart Compact defaults

**Intent:** Both Pi modes receive a bounded, provider-neutral Smart Compact preset for Pi-requested compaction, without replacing existing memory or UI ownership.

**Applies To:** User

**Acceptance Criteria:**

1. Both Pi modes install the integrity-locked Smart Compact, Smart Memory and Smart Session packages once each. <!-- @impl: entrypoint.sh::configure_pi_packages_and_review_inventory --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-222 AC1: activate Smart Compact, Session and Memory exactly once) --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-222 AC1: offline Pi loads one owner for each Smart tool on startup and reload) -->
2. Startup applies the complete pinned configuration: all three budget profiles, model selectors, thinking, tool settings and advanced limits, with [lost-detail monitoring](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/app/steps/persist.ts#L102-L146), secret scrubbing and context hygiene enabled, and approval prompts, backups and the footer disabled. <!-- @impl: preseed/agents/pi/extensions/00-smart-compact-config.ts::configureSmartCompact --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-223 AC1: enforces Smart Compact before Pi discovery and preserves unrelated settings) -->
3. Startup and missing-settings defaults use Auto mode with background preparation at 70% and idle compaction eligibility at 75% of the active context window. <!-- @test: src/__tests__/lib/pi-smart-compact-config.test.ts (REQ-AGENT-223: initializes an absent settings file with the managed Auto preset) --> <!-- @impl: preseed/agents/pi/extensions/00-smart-compact-config.ts::configureSmartCompact --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-223 AC1: enforces Smart Compact before Pi discovery and preserves unrelated settings) -->
4. After bootstrap, `capability` allows discovery and activation of these initially hidden tools: Smart Memory’s recall and save tools and Smart Compact’s history tool. It excludes `smart_compact`. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::activateRegisteredTools --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::isToolDisabledByPolicy --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-222 AC4: discovers and activates Smart Compact recall, save, and history after bootstrap) -->
5. Automatic Thorough retains the four-call cap. After required map calls and reduction, up to two spare calls can correct invalid or truncated output on the inherited model. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::patchSmartCompact --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-222 AC5: Thorough preserves maps and bounds same-model recovery) -->
6. Block fallback must pass the [yield gate](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/engine/run.ts#L369-L373). Rejection leaves [native Pi compaction](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/index.ts#L550-L586) available. <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-222 AC6: carry user evidence through fallback and reject insufficient savings) --> <!-- @manual: Inspect the pinned yield and application boundary. -->
7. Consecutive applied fallbacks trigger the pinned Smart Compact release’s existing [warning](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/ui/overlays.ts#L144-L172). <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-222 AC7: notifier warns with simulated consecutive applied fallback history) --> <!-- @manual: Inspect the pinned applied-result notification path. -->

**Constraints:**

- Existing capture and post-compaction recall retain ownership.

**Priority:** P1

**Dependencies:** [REQ-AGENT-076](#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults)

**Verification:** Automated: [pi-smart-compact-repair.test.js](../../host/__tests__/pi-smart-compact-repair.test.js), [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js), [pi-smart-compact-config.test.ts](../../src/__tests__/lib/pi-smart-compact-config.test.ts), [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js), [pi-capabilities.test.ts](../../src/__tests__/lib/pi-capabilities.test.ts); Manual: [Pinned Smart Compact fallback and warning inspection](../../documentation/references/pi-packages.md#pinned-smart-compact-fallback-and-warning-inspection)

**Status:** Implemented

---

### REQ-AGENT-335: Automatic Smart Compact summary recovery

**Intent:** Retain usable summaries across providers when generation is slow or the first draft needs correction.

**Applies To:** User

**Acceptance Criteria:**

1. Automatic Block reducer calls across providers and custom models default to 150 seconds, including single-pass summaries and repairs. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::CODEFLARE_FINAL_CALL_MS = 150000 --> <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::patchSmartCompact --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-335: slow Block reduction and repair across providers and custom models) -->
2. Automatic reductions, manual reductions and map calls use the first applicable timeout in this order: [per-call limit](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/utils/llm-call.ts#L17-L29), valid stored `codexMaxCallMs`, then the default for that call. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::patchSmartCompact --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-335 AC2: honor stored limits on automatic and manual reductions and maps) --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-335 AC2: per-call limits override shorter and longer stored timeouts) -->
3. Automatic Fast and Balanced may use one spare call to repair invalid or truncated reducer output on the inherited model. Retain the configured alternate route, never add another repair to it and validate all results. <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-335 AC3: respect map credentials and never stack repairs on the alternate route) --> <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::patchSmartCompact --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-335: repair only rejected drafts with spare capacity and preserve alternative routes) -->
4. At dispatch, automatic reductions reserve ten seconds for fallback. If preparation leaves no allowance, skip the request without charging the run budget or recording a provider failure. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::CODEFLARE_FINAL_RESERVE_MS = 10000 --> <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::codeflareDispatchOptions --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-335 AC4: reserve fallback time after preparation and charge only dispatched calls) -->
5. Smart Compact [resolves credentials](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/compact/src/app/stage-auth.ts#L36-L74) only for the selected route. It never looks up credentials for an unused alternate or sends a model request to a denied alternate. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::patchSmartCompact --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-335: repair only rejected drafts with spare capacity and preserve alternative routes) --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-335 AC3: respect map credentials and never stack repairs on the alternate route) -->

**Constraints:**

- Preserve manual behavior, model selection, synthesis coverage and overall call, token and time limits.

**Priority:** P1

**Dependencies:** [REQ-AGENT-222](#req-agent-222-pi-smart-compact-defaults)

**Verification:** Automated: [Smart Compact recovery](../../host/__tests__/pi-smart-compact-repair.test.js)

**Status:** Implemented

---

### REQ-AGENT-336: Smart Compact memory and session compatibility

**Intent:** Users keep their local project memories and session checkpoints across the Smart Compact upgrade.

**Applies To:** User

**Acceptance Criteria:**

1. With `memoryBackend: local`, recall returns existing SQLite memories only within their original project. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::localGraphLibrary --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-336: retain local project memory and session navigation without a second compactor) -->
2. New memories [saved locally](https://github.com/alpertarhan/pi-smart-compact/blob/v10.9.0/src/infra/context-graph.ts#L1013-L1087) remain available through [recall in the same project](https://github.com/alpertarhan/pi-smart-compact/blob/v10.9.0/src/infra/context-graph.ts#L1225-L1250). <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::localGraphLibrary --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-336: retain local project memory and session navigation without a second compactor) -->
3. Smart Session [reads existing anchors](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/shared/src/app/navigation-data.ts#L87-L113) from [session entries](https://github.com/alpertarhan/pi-smart-compact/blob/v11.2.0/packages/shared/src/app/navigation-data.ts#L141-L154) without migration warnings under the managed local profile. Historical anchor views and linked record deltas remain readable after reload. <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-222 AC1: offline Pi loads one owner for each Smart tool on startup and reload) --> <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::managedSettings --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-336: retain local project memory and session navigation without a second compactor) -->
4. Smart Memory supports only local SQLite. During a session, unreadable settings or an invalid or non-local backend pause recall, handoff recall, saves and resolution until corrected. No facts change while paused. <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::managedSettings --> <!-- @impl: scripts/patch-pi-smart-compact-repair.mjs::prepareMemoryTools --> <!-- @test: host/__tests__/pi-smart-compact-repair.test.js (REQ-AGENT-336: retain local project memory and session navigation without a second compactor) -->

**Constraints:** The compatibility library must not register a second compactor.

**Priority:** P1

**Dependencies:** [REQ-AGENT-222](#req-agent-222-pi-smart-compact-defaults)

**Verification:** Automated: [Local memory and navigation](../../host/__tests__/pi-smart-compact-repair.test.js)

**Status:** Implemented

---

### REQ-AGENT-223: Pi Smart Compact settings preservation

**Intent:** Startup applies the managed compaction profile while preserving unrelated settings; reload alone does not reset valid preferences.

**Applies To:** User

**Acceptance Criteria:**

1. After restore and before Pi discovery, entrypoint creates local Pi settings if absent or replaces the whole Smart Compact section and removes its legacy alias, preserving unrelated settings already on disk. <!-- @impl: entrypoint.sh::configure_pi_smart_compact_defaults --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-223 AC1: enforces Smart Compact before Pi discovery and preserves unrelated settings) --> <!-- @impl: preseed/agents/pi/extensions/00-smart-compact-config.ts::configureSmartCompact -->
2. Pi extension reload alone does not overwrite an existing valid Smart Compact section. <!-- @impl: preseed/agents/pi/extensions/00-smart-compact-config.ts::configureSmartCompact --> <!-- @test: src/__tests__/lib/pi-smart-compact-config.test.ts (REQ-AGENT-223: provider-neutral Smart Compact settings preparation) -->
3. Pi extension reload alone preserves a valid legacy `semanticCompact` section if present. <!-- @impl: preseed/agents/pi/extensions/00-smart-compact-config.ts::configureSmartCompact --> <!-- @test: src/__tests__/lib/pi-smart-compact-config.test.ts (REQ-AGENT-223: preserves semanticCompact-only %s byte-for-byte without inserting smartCompact across reloads) -->
4. Both R2 policies upload and restore user Pi settings. <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> <!-- @test: host/__tests__/pi-settings-sync.test.js (REQ-AGENT-223 AC4: both R2 policies transfer user Pi settings and startup enforces only Smart Compact) --> <!-- @test: host/__tests__/entrypoint-storage-restart.test.js (REQ-STOR-002 AC1/AC2/AC3: S3 restores ordinary, config, dotfile and full-workspace bytes after first local runtime is discarded) -->
5. Preparation respects the package settings lock without changing settings or an occupied lock. <!-- @impl: preseed/agents/pi/extensions/00-smart-compact-config.ts::configureSmartCompact --> <!-- @test: src/__tests__/lib/pi-smart-compact-config.test.ts (REQ-AGENT-223: provider-neutral Smart Compact settings preparation) -->
6. Preparation leaves malformed or unreadable settings files untouched. Enterprise startup creates settings only if still absent, without replacing dangling links or entries that appear during creation. <!-- @impl: entrypoint.sh::configure_pi_packages_and_review_inventory --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-223 AC6: inventory refuses invalid local settings without replacing them) --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-223 AC6: inventory creates only a genuinely absent settings file) --> <!-- @impl: entrypoint.sh::transform_enterprise_pi_settings --> <!-- @test: host/__tests__/entrypoint-enterprise-pi-models.test.js (REQ-AGENT-223 AC6: Enterprise startup and fallback cleanup preserve malformed local settings) --> <!-- @test: host/__tests__/entrypoint-enterprise-pi-models.test.js (REQ-AGENT-223 AC6: Enterprise startup preserves a dangling local settings link) --> <!-- @test: host/__tests__/entrypoint-enterprise-pi-models.test.js (REQ-AGENT-223 AC6: Enterprise publication preserves a settings file that appears after staging) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-223 AC6: Smart Compact startup leaves invalid UTF-8 settings untouched) --> <!-- @impl: preseed/agents/pi/extensions/00-smart-compact-config.ts::configureSmartCompact --> <!-- @test: src/__tests__/lib/pi-smart-compact-config.test.ts (REQ-AGENT-223: provider-neutral Smart Compact settings preparation) -->
7. Startup replaces the known existing local registration with the managed Smart Compact npm registration before discovery. Preparation removes only that known local duplicate when the npm declaration exists. <!-- @impl: entrypoint.sh::configure_pi_packages_and_review_inventory --> <!-- @impl: preseed/agents/pi/extensions/00-smart-compact-config.ts::configureSmartCompact --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-222 AC1: restored local Smart Compact registration migration) --> <!-- @test: src/__tests__/lib/pi-smart-compact-config.test.ts (REQ-AGENT-223: provider-neutral Smart Compact settings preparation) -->

**Constraints:**

- Workspace sync excludes Smart Compact project memory, the retired settings projection, and Pi settings locks and temporary files.
- Registration repair preserves canonical package filters, unrelated settings, local-only installations, and package/memory files; it does not force a reload or prevent duplicates already selected for the current load.

**Priority:** P1

**Dependencies:** [REQ-AGENT-222](#req-agent-222-pi-smart-compact-defaults)

**Verification:** Automated: [Enterprise startup](../../host/__tests__/entrypoint-enterprise-pi-models.test.js), [pi-settings-sync.test.js](../../host/__tests__/pi-settings-sync.test.js), [pi-smart-compact-config.test.ts](../../src/__tests__/lib/pi-smart-compact-config.test.ts), [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js), [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js)

**Status:** Implemented

---

### REQ-AGENT-115: Pi web-access 0.14 skill compatibility

**Intent:** Pi web research retains accurate tool guidance and the visible librarian workflow across the upstream 0.14 package boundary.

**Applies To:** User

**Acceptance Criteria:**

1. The owned `pi-web-access` skill documents the default `source_check` claim-verification tool. <!-- @impl: preseed/agents/pi/skills/pi-web-access/SKILL.md::source_check --> <!-- @manual -->
2. The owned `pi-web-access` skill directs callers to retrieve stored content as bounded `offset`/`limit` slices rather than claiming a full-result response. <!-- @impl: preseed/agents/pi/skills/pi-web-access/SKILL.md::get_search_content --> <!-- @manual -->
3. The former upstream `librarian` skill remains an owned Codeflare skill delivered in both Pi modes after upstream removes its bundled copy. <!-- @impl: preseed/agents/pi/skills/librarian/SKILL.md::Librarian --> <!-- @impl: preseed/agents/pi/manifest.json::skills/librarian/SKILL.md --> <!-- @manual -->

**Constraints:**

- Codeflare owns the preserved librarian bytes and manifest entry; package installation no longer supplies a second copy.
- `auto-summary` remains the default for headless containers.

**Priority:** P1

**Dependencies:** [REQ-AGENT-076](#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults)

**Verification:** Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-116: Heredoc-safe PR-boundary classification

**Intent:** Shell heredocs must never turn example or payload text into a protected-branch review boundary.

**Applies To:** User

**Acceptance Criteria:**

1. Heredoc bodies never expose embedded boundary-looking commands to classification. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/boundary-classifier.cjs::boundaryOf --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (classifies only planned marker-or-dialog exposures and keeps final relevant command) -->
2. Punctuation-bearing heredoc delimiters match exactly. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/boundary-classifier.cjs::boundaryOf --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (classifies only planned marker-or-dialog exposures and keeps final relevant command) -->
3. Multiple heredoc bodies are consumed in declaration order. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/boundary-classifier.cjs::boundaryOf --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (classifies only planned marker-or-dialog exposures and keeps final relevant command) -->

**Constraints:** Supported shell surfaces remain defined by [REQ-AGENT-063](#req-agent-063-pr-boundary-candidate-detection).

**Priority:** P1

**Dependencies:** [REQ-AGENT-063](#req-agent-063-pr-boundary-candidate-detection)

**Verification:** Automated: [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts)

**Status:** Implemented

---

### REQ-AGENT-080: Unified Pi PR-Boundary Launch Plan

**Intent:** A successful Pi PR boundary produces one ordered, visible launch plan without duplicate triggers. When both are needed, reviewers start together before independent exact-head CI. Joint triage waits for reviewer results and terminal exact-head CI when required.

**Applies To:** Agent

**Acceptance Criteria:**

1. Transcript correlation recognizes a matching exact-head `ci-monitor` call independently from reviewer state. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-068: recognizes one matching CI launch independently of reviewer completion) -->
2. After the final launch, the plan ends the turn without foreground waiting, polling, resuming, or retrieving in-flight agents; native terminal notifications drive later turns. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (launches current contextual reviewers and CI and suppresses dialogs while active) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (activates subagent and emits independent launch waves before ending the boundary turn) -->
3. A feature push to an existing `develop` PR omits CI monitoring and the CI wait only when three affirmative docs-only skip decisions from successful current-attempt decision jobs match the PR, prior head, head and base. The workflow definitions and exact prose-only diff must be verified. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::verifiedDocsCiSkip --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-080: chooses the boundary launch from exact hosted CI evidence (%s)) -->
4. A verified skip preserves reviewer selection, round identity and reviewer completion gating. Missing, stale, or late proof retains normal monitoring. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::verifiedDocsCiSkip --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-080: chooses the boundary launch from exact hosted CI evidence (%s)) -->
5. Pi’s local plan directs root to give each isolated reviewer the same approved scope and non-goals for affected outcomes, with instructions to check related coverage and exclude editorial preferences as blockers. The root checks findings and proposed fixes against that scope and later explicit corrections. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (emits copy-ready standalone reviewer assignment contracts without punctuation) -->

**Constraints:**

- Reviewer and CI lifecycles remain independent.
- The root launches every reviewer together before any required CI monitoring.
- Submit the resolver's unchanged request once per authorized attempt as a fresh `ci-monitor`. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::ciLaunchProblems --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: only the exact CI request can reserve the round before a receipt) -->
- The active round blocks resumes of its reviewer and CI monitor IDs even after settlement, regardless of declared type, without restricting unrelated resumes. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-080: retained monitor identity prevents disguised resume but allows a fresh replacement) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: a completed reviewer without a verdict can be replaced without repeating siblings or CI) -->
- CI attempts must not overlap. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: a stalled CI monitor cannot overlap or launch a fourth attempt) -->
- Replace a settled monitor only without a recoverable verdict, never after a user stop or three consecutive watchdog stalls. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: a stalled CI monitor cannot overlap or launch a fourth attempt) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: consumed CI errors settle once and a user stop ends replacement) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: recover persisted CI verdicts and release rejected spawns) -->
- Git commands create no second CI trigger.
- All launches use isolated public background subagents.
- The dispatcher stores no durable job or result state.

**Priority:** P1

**Dependencies:** [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions), [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation), [REQ-AGENT-068](#req-agent-068-independent-pi-ci-monitoring), [REQ-AGENT-170](#req-agent-170-joint-review-and-ci-triage)

**Verification:** Automated: [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts), [pi-review-protocol.test.js](../../host/__tests__/pi-review-protocol.test.js)

**Status:** Implemented

---
### REQ-AGENT-082: Pi Review Range Selection

**Intent:** Pi must derive review lanes and scope from an ancestry-validated acknowledged-to-head range, with a safe full-PR fallback when acknowledgement cannot define that range.

**Applies To:** User

**Acceptance Criteria:**

1. Missing, malformed, or non-ancestor acknowledgement falls back to all review lanes. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewRange --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-055: falls back to all lanes for malformed and non-ancestor acknowledgements) -->
2. Enforcement renders invalid acknowledgement as full protected-base PR scope. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-055: falls back to all lanes for malformed and non-ancestor acknowledgements) -->
3. A valid ancestor acknowledgement classifies every changed path through the fresh PR head. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::requiredReviewLanes --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-040: classifies tricky filenames and source-to-doc renames without bypassing code review) -->

**Constraints:**

- The range uses full Git SHAs and is never inferred from reviewer output.
- Lane classification consumes NUL-delimited paths with Git rename detection disabled.
- Invalid acknowledgement never narrows review.

**Priority:** P1

**Dependencies:** [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions), [REQ-AGENT-040](#req-agent-040-pr-boundary-lane-classification-and-agent-dispatch)

**Verification:** Automated: [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts)

**Status:** Implemented

---

### REQ-AGENT-083: User-Invoked Pi Review Repository Context

**Intent:** `/review` must execute against the active Git repository even when Pi itself started from a workspace parent.

**Applies To:** User

**Acceptance Criteria:**

1. `/review` prefers a Git repository containing the command cwd, including a linked worktree. <!-- @impl: preseed/agents/pi/extensions/review-command.ts::reviewWorkflowDecision --> <!-- @impl: preseed/agents/pi/skills/review/scripts/resolve-project-root.mjs::resolveProjectRoot --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-036/REQ-AGENT-083: resolves /review repository context and fails when absent) -->
2. Outside Git, `/review` resolves the remembered active repository. <!-- @impl: preseed/agents/pi/extensions/review-command.ts::reviewWorkflowDecision --> <!-- @manual: Start Pi outside Git, select a remembered repository whose path contains spaces, and confirm `/review --diff` targets that absolute root without changing the process cwd. -->
3. The workflow contract carries the validated absolute repository root. <!-- @impl: preseed/agents/pi/extensions/review-command.ts::dispatchReview --> <!-- @impl: preseed/agents/pi/skills/review/SKILL.md::Phase 1: Parse arguments + create run directory (main session) --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-036/REQ-AGENT-083: resolves /review repository context and fails when absent) -->
4. `/review` fails before dispatch when neither repository source resolves. <!-- @impl: preseed/agents/pi/extensions/review-command.ts::dispatchReview --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-083: suppresses /review workflow dispatch when no repository resolves) -->
5. Repository-root validation preserves valid whitespace in the resolved path. <!-- @impl: preseed/agents/pi/skills/review/scripts/resolve-project-root.mjs::replace(/\r?\n$/, '') --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-036/REQ-AGENT-083: resolves /review repository context and fails when absent) -->

**Constraints:**

- Repository resolution never changes the Pi process cwd globally.

**Priority:** P1

**Dependencies:** [REQ-AGENT-036](#req-agent-036-pr-boundary-review-trigger-conditions), [REQ-AGENT-059](#req-agent-059-pi-native-review-findings-handoff), [REQ-AGENT-232](#req-agent-232-executable-review-and-sdd-work-sets)

**Verification:** Automated: [pi-review-scope.test.ts](../../src/__tests__/lib/pi-review-scope.test.ts); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-081: rpiv-todo Session Isolation

**Intent:** Pi task lists must remain session-scoped without allowing child or background session lifecycle events to erase the foreground session's tasks.

**Applies To:** User

**Acceptance Criteria:**

1. The pinned `@juicesharp/rpiv-todo` release ships session-keyed task state upstream (the reviewed equivalent of the retired [AD100](../../documentation/decisions/README.md#ad100-pin-the-upstream-rpiv-todo-session-isolation-fix) override), and every runtime pin surface names that exact release. <!-- @impl: preseed/agents/pi/package.json::dependencies --> <!-- @impl: entrypoint.sh::required --> <!-- @test: preseed/agents/pi/test/todo-isolation.test.mjs (REQ-AGENT-081 AC1: pinned rpiv-todo isolates foreground tasks through child/background lifecycles and switching back) -->
2. The seed ships no retired session-isolation override, install hook or replacement Todo source. Only image preparation may apply the [completion hook](#req-agent-341-optional-todo-validation). <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @test: host/__tests__/agent-seed-core.test.js (REQ-AGENT-081 AC2: generated seed delivers no retired todo source override or install hook) -->

**Constraints:**

- Task persistence remains transcript/branch-scoped; Codeflare adds no global task database.
- The [temporary completion bridge](../../documentation/decisions/README.md#ad165-temporary-todo-completion-hook) must not reintroduce the retired isolation override. Other source overrides require a new reviewed decision.
- User-added Pi packages and unrelated rpiv-todo behavior remain unchanged.

**Priority:** P1

**Dependencies:** [REQ-AGENT-076](#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults)

**Verification:** Automated: [todo-isolation.test.mjs](../../preseed/agents/pi/test/todo-isolation.test.mjs), [agent-seed-core.test.js](../../host/__tests__/agent-seed-core.test.js)

**Status:** Implemented

---

### REQ-AGENT-084: Reviewer Policy Contract

**Intent:** Delivered Claude and Pi reviewers preload canonical policy needed on almost every run; transformed runtime delivery must distinguish retrieval pointers from embedded policy instead of promising equivalent preload.

**Applies To:** Agent

**Acceptance Criteria:**

1. Delivered Claude/Pi reviewers preload canonical policy applicable to almost every run; diff-gated policy may instead arrive in an existing evidence wave. Other runtimes follow the delivery constraints below, not equivalent preload. <!-- @impl: scripts/agent-seed-core.mjs::expandSkillIncludes --> <!-- @manual -->
2. Reviewer configuration omits unsupported skill-access declarations. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
3. Embedded canonical policy in delivered Claude and Pi reviewers matches its separately seeded canonical skill; this preload/parity claim does not extend to transformed retrieval-only reviewers or Copilot. <!-- @impl: scripts/agent-seed-core.mjs::expandSkillIncludes --> <!-- @manual -->

**Constraints:**

- Canonical skill files remain the only hand-maintained policy source.
- Reviewer launch prompts carry only dynamic repository, scope, range, and direct-user override inputs.
- Preloading changes no review scope, manifest row, or acknowledgement condition.
- Claude/Pi preload and diff-gated retrieval remain distinct.
- Antigravity/Gemini and OpenCode receive retrieval pointers to applicable canonical policies, not equivalent embedded preload.
- Copilot receives neither canonical skill files nor a skill-path pointer; delivery does not establish equivalent policy availability.

**Priority:** P1

**Dependencies:** [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-108: Reviewer Evidence Resolution Fidelity

**Intent:** The evidence a review lane is handed must be produced fast enough that every transport delivers it and must resolve a documented name by any honest form it can be written in, so a lane never re-derives what it holds nor acts on a list of names that were never stale.

**Applies To:** Agent

**Acceptance Criteria:**

1. Reference resolution costs a bounded pass over the tree regardless of how many names a document cites. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::declarationIndex --> <!-- @test: host/__tests__/lane-evidence.test.js (answers two hundred names for the cost of reading the tree) --> <!-- @test: host/__tests__/lane-evidence.test.js (does not resolve a name by the identifier next to it) -->
2. A name declared only inside generated output is not a declaration. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::declarationIndex --> <!-- @test: host/__tests__/lane-evidence.test.js (does not let a generated tree declare a symbol) -->
3. A documented name resolves by the strongest form holding it, never a weaker one: path tail, basename, directory, declaration in any repository language, exact npm dependency, registered string, then a token in a dependency manifest. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::trackedNames --> <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::quotedLiterals --> <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::declaredDependencies --> <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::DECL_SHAPES --> <!-- @test: host/__tests__/lane-evidence.test.js (resolves a file named by a path tail, a command by its registered name, and a declared package) --> <!-- @test: host/__tests__/lane-evidence.test.js (resolves a name that appears under more than one directory) --> <!-- @test: host/__tests__/lane-evidence.test.js (resolves declarations and dependencies in a repo that is not JavaScript) --> <!-- @test: host/__tests__/lane-evidence.test.js (does not let a control keyword in another language declare a name) --> <!-- @test: host/__tests__/lane-evidence.test.js (does not demote a real declaration that a manifest happens to also mention) -->
4. Notation that documents an interface rather than naming code is never a resolvable candidate. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::resolveDocReferences --> <!-- @test: host/__tests__/lane-evidence.test.js (resolves a file named by a path tail, a command by its registered name, and a declared package) -->
5. The unresolved list carries an explicit bound, and a list reaching that bound is marked truncated so the remainder is known to be outstanding. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::summarise --> <!-- @test: host/__tests__/lane-evidence.test.js (reports every unresolved reference rather than a capped sample) --> <!-- @test: host/__tests__/lane-evidence.test.js (marks a list that reaches the bound as truncated) -->
6. A name resolved only on the weakest evidence the resolver accepts -- a registered string, or a token in a dependency manifest -- is reported in its own class rather than as an ordinary pass. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::summarise --> <!-- @test: host/__tests__/lane-evidence.test.js (reports a name known only from a manifest as a weak resolution rather than a pass) --> <!-- @test: host/__tests__/lane-evidence.test.js (retries the last segment for a package but never for a version fragment) --> <!-- @test: host/__tests__/lane-evidence.test.js (slash-command evidence strength) -->

**Constraints:**

- One resolver serves every runtime, under one bound; a transport may not change what it can deliver.
- Resolution answers whether a name still names something, never which file it named.
- Outside `package.json`, dependency manifests are tokenised; a manifest setting may resolve alongside a real package (rationale: [2026-07-27 change record](changes-archive-2026-08.md#2026-07-27)).
- Every bootstrapped repository receives the resolver, which assumes no language or package manager; unrecognized stacks index no declarations and report a consistent tree as stale.

**Priority:** P1

**Dependencies:** [REQ-AGENT-269](#req-agent-269-scoped-review-evidence-delivery)

**Verification:** Automated: [lane-evidence.test.js](../../host/__tests__/lane-evidence.test.js)

**Status:** Implemented

---

### REQ-AGENT-109: Reviewer Evidence Absence Contract

**Intent:** A resolver that could not produce evidence must be visible as a failure rather than as a packet with one fewer block, and every lane that meets an absent block must already know what to do about it, so nothing is silently reviewed against evidence that was never gathered.

**Applies To:** Agent

**Acceptance Criteria:**

1. A resolver that fails names the reason in the packet instead of omitting the block. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs::laneEvidence --> <!-- @manual -->
2. Every reviewer that builds its own packet is told what to do when the evidence block is absent. <!-- @impl: preseed/agents/pi/agents/doc-updater.md::evidenceOmitted --> <!-- @manual -->

**Constraints:**

- An absent block is a lookup the lane owes by hand, never a check that is skipped and never a failed packet call.

**Priority:** P1

**Dependencies:** [REQ-AGENT-108](#req-agent-108-reviewer-evidence-resolution-fidelity)

**Verification:** Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-107: Deterministic Round-Limit Gate

**Intent:** The anti-spiral round limit must be decided by one executable gate every runtime is directed to, so the same window yields the same verdict regardless of which agent reads it, and so releasing the limit is a stated contract rather than a reader's judgment.

**Applies To:** Agent

**Acceptance Criteria:**

1. At five or more counted commits, the direct-user fully-autonomous marker changes only the enforced round-limit decision from stop to continue. <!-- @impl: preseed/agents/claude/skills/spec-enforce/SKILL.md::Explicit fully-autonomous override --> <!-- @impl: preseed/agents/claude/skills/spec-enforce/scripts/round-limit.mjs::action --> <!-- @manual --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-107 AC1/3/4: pre-triage reports canonical evidence and preserves direct override=%s) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-107 AC1: only direct root input grants fully-autonomous authority (%s)) -->
2. The agent executing a user-invoked clean reports the round-limit row inert without consulting the gate. <!-- @impl: preseed/agents/claude/skills/spec-enforce/SKILL.md::The 5-round commit cycle limit --> <!-- @impl: preseed/agents/claude/skills/sdd-clean/SKILL.md::Execution ownership (binding) --> <!-- @manual -->
3. Every reviewer takes both its round count and its round-limit decision from the deterministic gate it is directed to, which counts any agent-authored tag that touched the lane rather than only the reviewer's own. <!-- @impl: preseed/agents/claude/skills/spec-enforce/SKILL.md::Required execution manifest --> <!-- @impl: preseed/agents/claude/skills/spec-enforce/scripts/round-limit.mjs::countRounds --> <!-- @manual --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-107 AC1/3/4: pre-triage reports canonical evidence and preserves direct override=%s) --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-107 AC1/3: canonical %s prefix suppresses both lanes unless direct authority releases the gate) -->
4. Every reviewer reports both the counted total and the gate's decision as enforcement evidence. <!-- @impl: preseed/agents/claude/skills/spec-enforce/SKILL.md::Required execution manifest --> <!-- @manual --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-107 AC1/3/4: pre-triage reports canonical evidence and preserves direct override=%s) -->
5. A gate that cannot read the commit history fails with a non-zero status and a concise diagnostic rather than a verdict, so an unreadable window is never mistaken for a permissive one. <!-- @impl: preseed/agents/claude/skills/spec-enforce/scripts/round-limit.mjs::resolveCount --> <!-- @manual --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-107 AC5: unavailable canonical gate cannot suppress a lane) -->

**Constraints:**

- The limit binds agent-authored review rounds only; user-invoked runs are released, never counted down.
- Claude pre-triage and Pi suppression call the unchanged canonical executable; missing/failed gates never suppress review.
- Only direct current-session root user input grants the fully-autonomous override, never repository config, tool/transcript data or quoted mentions; cancellation or session replacement revokes it.
- One gate serves every runtime; a reviewer that derives count or verdict itself is in breach.

**Priority:** P1

**Dependencies:** [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch), [REQ-AGENT-084](#req-agent-084-reviewer-policy-contract)

**Verification:** Automated: [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [run-review-lane.test.js](../../host/__tests__/run-review-lane.test.js); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-094: Per-AC Test Evidence Supports Multiple Anchors

**Intent:** Specification traceability must represent real behavioral coverage when one acceptance criterion is verified by multiple named test blocks or files, without forcing test structure into requirement granularity.

**Applies To:** Agent

**Acceptance Criteria:**

1. The canonical parser returns every adjacent anchor independently while preserving parentheses inside block titles. <!-- @impl: preseed/agents/claude/skills/spec-enforce-truth/references/parse-test-anchors.mjs::parseTestAnchors --> <!-- @test: host/__tests__/test-anchor-parser.test.js (REQ-AGENT-094 AC1: accepts one or more anchors per AC in declaration order) -->
2. Multiple anchors on one AC are valid, while every declared anchor remains subject to file, named-block, and behavioral-quality verification. <!-- @manual: Add one resolving and one orphaned anchor to a fixture AC, run specification enforcement, and confirm the resolving block counts as coverage while the orphan still emits `spec-test-anchor-orphaned`. -->

**Constraints:**

- Every non-manual AC carries at least one `@test` anchor.
- Anchor lists provide traceability evidence, not an exhaustive inventory of every test that touches the behavior.
- Distinct observable behaviors still split under the existing AC-granularity rules; anchor count alone never triggers a split.

**Priority:** P1

**Dependencies:** [REQ-AGENT-021](#req-agent-021-pro-mode-sdd-workflow-preseed-and-tool-surface-portability), [REQ-AGENT-084](#req-agent-084-reviewer-policy-contract)

**Verification:** Automated: [test-anchor-parser.test.js](../../host/__tests__/test-anchor-parser.test.js); Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-095: Compact Pi Skill Catalog

**Intent:** Pi must discover eligible skills from native metadata without an eager skill index or specialized bodies in every turn, preserving canonical policy and original invocation restrictions.

**Applies To:** User

**Acceptance Criteria:**

1. Pi packages canonical path-scoped Claude rules into grouped native skills while keeping Claude and other agent outputs unchanged. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
2. Proactive workflows, including the Pi-native planning skill in both modes, remain discoverable through Pi's selected native metadata and actual skill read paths. <!-- @impl: scripts/agent-seed-core.mjs::finalizePiSkillDiscovery --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::eligibleSkillSnapshot --> <!-- @test: host/__tests__/agent-seed-core.test.js (generates byte-identical image output through the shared core) --> <!-- @manual: In both Pi modes, request scoped planning and observe metadata-backed discovery followed by the actual installed skill read; generated inventory alone proves neither selection nor execution. -->
3. Compiler-compacted Codeflare-owned skill descriptions contain at most 80 characters. <!-- @impl: scripts/agent-seed-core.mjs::compactPiSkillDescription --> <!-- @manual -->
4. Compact descriptions preserve the routing triggers needed for Pi to discover each proactive workflow. <!-- @impl: scripts/agent-seed-core.mjs::PI_SKILL_DESCRIPTION_OVERRIDES --> <!-- @manual: Ask Pi for representative proactive workflows and inspect metadata-backed discovery and native reads. -->
5. Originally restricted command, event, and reviewer skills remain ineligible for model discovery. <!-- @impl: scripts/agent-seed-core.mjs::setPiModelVisibility --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::eligibleSkillSnapshot --> <!-- @manual -->
6. Upstream-owned Pi skill metadata remains unchanged. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
7. Each mode's generated invocation policy preserves original skill eligibility even for catalog-suppressed skills. <!-- @impl: scripts/agent-seed-core.mjs::finalizePiSkillDiscovery --> <!-- @manual -->

**Constraints:**

- Claude rule and skill files remain the shared policy canon; Pi changes delivery and runtime names only.
- Project `AGENTS.md` files and project skills are never truncated or hidden by Codeflare.
- Hidden-seed exceptions require affirmative policy, canonical agent-directory identity, and user/top-level provenance.
- Project/package overrides and symlink escapes inherit no exception.
- Untrusted project resources are excluded from discovery.
- Missing or invalid policy grants no exceptions to native invocation restrictions.
- Ordinarily invocable native resources remain eligible without seed policy.
- `pi-mcp-adapter` remains an unmodified dependency.

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-AGENT-007](#req-agent-007-multi-agent-adaptation-pipeline), [REQ-AGENT-065](#req-agent-065-engineering-constitution-preseeded-to-all-agents), [REQ-AGENT-084](#req-agent-084-reviewer-policy-contract)

**Verification:** Manual: [Seed projection inspection](../../documentation/lanes/preseed.md#seed-projection-inspection)

**Status:** Implemented

---

### REQ-AGENT-345: Selective skill authoring

**Intent:** Let maintainers create, audit and organize skills without loading unrelated procedures or weakening required checks.

**Applies To:** User

**Acceptance Criteria:**

1. Skill authoring requires an explicit maintainer request in Advanced mode and is absent from automatic discovery. <!-- @impl: preseed/agents/claude/skills/skill-authoring/SKILL.md::Skill authoring --> <!-- @test: host/__tests__/agent-seed-core.test.js (REQ-AGENT-095: routes the selected Pi inventory without exposing explicit-only workflows) --> <!-- @manual -->
2. An audit returns findings without editing the collection. <!-- @impl: preseed/agents/claude/skills/skill-authoring/references/optimization.md::Audit, standardize or optimize --> <!-- @manual -->
3. Creation, audit, optimization, standardization, bundling and evaluation load only the guidance needed for the requested work. <!-- @impl: preseed/agents/claude/skills/skill-authoring/SKILL.md::Choose the next read --> <!-- @manual -->
4. A bundle routes by observable conditions, clarifies material ambiguity and stops or redirects on a near miss. <!-- @impl: preseed/agents/claude/skills/skill-authoring/references/routing-bundles.md::Bundle and orchestrate --> <!-- @manual -->
5. Direct and resumed handoffs require current prerequisite evidence and authority for the requested action. <!-- @impl: preseed/agents/claude/skills/skill-authoring/references/routing-bundles.md::Bundle and orchestrate --> <!-- @manual -->

**Constraints:** Authoring does not authorize publication, external services or metered evaluations.

**Priority:** P2

**Dependencies:** [REQ-AGENT-095](#req-agent-095-compact-pi-skill-catalog)

**Verification:** Manual: [Skill authoring routes](../../documentation/lanes/preseed.md#skill-authoring-routes)

**Status:** Implemented

---

<a id="req-agent-096-registered-pi-tool-discovery-and-on-demand-activation"></a>
### REQ-AGENT-265: Pi event-owned subagent activation

**Intent:** Native event owners expose the subagent launcher before emitting unchanged work requests, without granting authorization or running a private spawn.

**Applies To:** Agent

**Acceptance Criteria:**

1. The PR-boundary launch owner activates `subagent` before delivering its unchanged reviewer-and-CI follow-up request. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (activates subagent and emits independent launch waves before ending the boundary turn) -->
2. The memory/Vault extraction launch owner activates `subagent` before delivering unchanged extraction follow-up requests. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::sendDueExtractionMessages --> <!-- @test: src/__tests__/lib/pi-memory-vault-delivery.test.ts (creates work on the twentieth real prompt and emits a model follow-up without private spawn) -->

**Constraints:** Review, CI, memory and Vault follow-up requests remain unchanged and exactly once per delivery; tool activation grants no execution authorization.

**Priority:** P1

**Dependencies:** [REQ-AGENT-096](#req-agent-096-on-demand-pi-tool-activation)

**Verification:** Automated: [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [pi-memory-vault-delivery.test.ts](../../src/__tests__/lib/pi-memory-vault-delivery.test.ts)

**Status:** Implemented

---

### REQ-AGENT-096: On-Demand Pi Tool Activation

**Intent:** Pi must expose a small default tool set and activate specialized registered tools only when needed, without changing authorization or event-owner delivery semantics.

**Applies To:** User

**Acceptance Criteria:**

1. On each user turn, Pi activates registered basic editing and capability tools; specialized tools stay registered but inactive until selected. <!-- @impl: preseed/agents/pi/extensions/zz-tool-exposure-finalizer.ts::finalizeToolExposure --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::initialActiveTools --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096: registered Pi tool discovery and activation) -->
2. Capability queries return at most three relevant eligible tools or skills of the requested kind. Task-list requests prefer Todo over skill management. <!-- @impl: preseed/agents/pi/extensions/capability.ts::capabilityExtension --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::searchCapabilities --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096: native Hermes tool discovery and activation) --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096: registered Pi tool discovery and activation) --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096: relevant capability discovery) --> <!-- @test: host/__tests__/agent-seed-core.test.js (REQ-AGENT-096 AC2: distinguishes task lists from managing reusable skills) --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-095/096: event-backed skill discovery and policy boundaries) -->
3. Activation additively enables only eligible registered tools without granting authorization. <!-- @impl: preseed/agents/pi/extensions/capability.ts::capabilityExtension --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::activateRegisteredTools --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096: native Hermes tool discovery and activation) --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096: registered Pi tool discovery and activation) --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-095/096: event-backed skill discovery and policy boundaries) -->
4. While context-mode is enabled, its foreground owner's `ctx_*` tools are discoverable but inactive until capability activation. <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096 AC4: enabled foreground context tools stay deferred until exact capability activation) --> <!-- @impl: preseed/agents/pi/extensions/context-mode-runtime.ts::attachConfiguredContextMode --> <!-- @impl: preseed/agents/pi/extensions/zz-tool-exposure-finalizer.ts::finalizeToolExposure --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-158 AC1+AC2: final filtering removes tools registered by an earlier before-agent handler) -->
5. Exact-name activation of an unknown tool fails with an actionable distinction between registered tools and skills, including the direct skill-read path. <!-- @impl: preseed/agents/pi/extensions/capability.ts::capabilityExtension --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096: registered Pi tool discovery and activation) -->
6. Saved preferences route to distinct Hermes recall, save, correction and removal actions, separate from project continuity. <!-- @test: host/__tests__/hermes-discovery.test.js (REQ-AGENT-096 AC6: distinguish durable memory actions from project continuity) --> <!-- @test: host/__tests__/hermes-discovery.test.js (REQ-AGENT-096 AC6: only registered Hermes actions have distinct discovery purposes) --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::searchCapabilities -->

**Constraints:**

- Activation uses Pi’s public API additively; groups/reset/Plan/Inline and context-mode ownership stay unchanged.
- Exact tool `name` precedes `query`; prefixes `tool:`/`skill:` are case-insensitive; exact eligible names rank first. <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (keeps name precedence, activation groups and idempotence after metadata observation) -->
- Ranking permits whole-token matches and prefixes of at least four characters, weighted by name, purpose, description and rarity. Admission requires score ≥6 plus a name/purpose hit, two matched terms or sufficient rarity; results below 40% of the overall best score are excluded.
- Refresh metadata before agent start; clear on session start.
- Without snapshots, skill-only lookup reports unavailable; tool search remains available.
- Search preserves prompts/messages/active tools and neither scans directories nor connects servers. For [managed learned skills](memory.md#req-mem-047-owner-wide-hermes-skills), it parses eligible canonical documents to refresh metadata but does not return or inject their bodies.
- Versioned policy reads cap at 1 MiB, failing closed.
- Matches retain kind/name/description and skill-only filePath; JSON-quote paths.
- Purposes cap at 100 code points; identities/paths survive the 600-point target.
- Pi owns native-read context; context-mode stays unmodified. [REQ-AGENT-265](#req-agent-265-pi-event-owned-subagent-activation) owns review and extraction follow-up delivery.

**Priority:** P1

**Dependencies:** [REQ-AGENT-076](#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults), [REQ-AGENT-080](#req-agent-080-unified-pi-pr-boundary-launch-plan), [REQ-AGENT-095](#req-agent-095-compact-pi-skill-catalog)

**Verification:** Automated: [pi-capabilities.test.ts](../../src/__tests__/lib/pi-capabilities.test.ts)

**Status:** Implemented

---

### REQ-AGENT-097: Bounded Pi Startup Context

**Intent:** Pi's release seed must keep both its complete first-turn context and its Codeflare-managed generated seed within explicit independent budgets.

**Applies To:** User

**Acceptance Criteria:**

1. After release-seed materialization, Pi's complete first-turn context stays below 10,000 approximate tokens under the local faux-provider measurement. <!-- @impl: scripts/measure-pi-runtime-context.mjs::inputTokens --> <!-- @manual: Materialize the advanced release seed into a Pi agent directory, run `node scripts/measure-pi-runtime-context.mjs`, and confirm `inputTokens` is below 10,000. -->
2. The generated Codeflare-managed seed stays below 6,500 approximate tokens in each Pi mode. <!-- @impl: scripts/measure-seed-tokens.mjs::measurePiSeed --> <!-- @manual -->

**Constraints:**

- The two budgets are measured independently; the managed-seed budget is not evidence for complete runtime context.
- Measurement does not modify Pi, context-mode, or upstream-owned skill metadata.

**Priority:** P1

**Dependencies:** [REQ-AGENT-095](#req-agent-095-compact-pi-skill-catalog)

**Verification:** Manual: [Pi prompt and exposure measurement review](../../documentation/lanes/preseed.md#pi-prompt-and-exposure-measurement-review)

**Status:** Implemented

---

### REQ-AGENT-098: Pi Review Triage Acknowledgement Barrier

**Intent:** Pi must checkpoint the exact reviewed PR head after visible triage but before any accepted fix mutates the work, so a follow-up push reviews only the acknowledged-to-current increment without adding a second acknowledgement path.

**Applies To:** Agent

**Acceptance Criteria:**

1. A reviewer-bearing plan renders `REVIEWERS → JOINT TRIAGE → REMEDIATION`, inserting `CI` after `REVIEWERS` only when required. Joint triage is mutation-free. Reviewed-head acknowledgement must succeed before Remediation and is not a displayed phase. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful push) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-080: chooses the boundary launch from exact hosted CI evidence) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) -->
2. Pi acknowledges and emits one boundary-cycle-correlated Remediation follow-up only after every required reviewer result, a terminal exact-head CI result when required, and a visible report from the current round’s accepted structured submission. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (treats every exact-head CI result as terminal and writes completion before FIX) -->
3. If the next-turn handoff cannot save completion, later settlement can retry under [REQ-AGENT-244 AC6](#req-agent-244-exact-round-review-completion). <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-171: marker-write failure withholds FIX; retry persists before FIX and reload suppresses exact exposure) -->

4. Local Pi review delivers the launch and Remediation instructions to the agent without displaying either payload in chat. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful push) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (treats every exact-head CI result as terminal and writes completion before FIX) -->
5. Where notifications are available, launch displays `Codeflare Review System Launched: PR #<number>` and Remediation displays `Codeflare Review Remediation Launched: PR #<number>`. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (treats every exact-head CI result as terminal and writes completion before FIX) -->
6. The visible report heading reads `Codelfare Review System Triage: PR #<number>`. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::triageReport --> <!-- @test: preseed/agents/pi/test/review-triage-render.test.mjs (renders one readable triage in the native Code transcript) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (treats every exact-head CI result as terminal and writes completion before FIX) -->

**Constraints:** When CI is required, success, failure, and timeout are terminal triage inputs. Fixes begin only in the follow-up turn after joint triage and reviewed-head acknowledgement.

**Priority:** P1

**Dependencies:** [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation), [REQ-AGENT-074](#req-agent-074-pi-settled-review-handoff), [REQ-AGENT-080](#req-agent-080-unified-pi-pr-boundary-launch-plan), [REQ-AGENT-082](#req-agent-082-pi-review-range-selection), [REQ-AGENT-170](#req-agent-170-joint-review-and-ci-triage)

**Verification:** Automated: [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [Remediation settlement recovery](../../host/__tests__/pi-review-protocol.test.js)

**Status:** Implemented

---
### REQ-AGENT-126: Pi review checkpoint persistence and head drift

**Intent:** A completed review checkpoint must remain idempotent and must never authorize Remediation after its PR head changes.

**Applies To:** Agent

**Acceptance Criteria:**

1. The Remediation follow-up requests no reviewer or CI launch for the acknowledged head. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::fixFollowUp --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (writes marker immediately before separate Remediation reminder after terminal triage) -->

**Constraints:** A superseded review remains historical evidence only; it never acknowledges the replacement head.

**Priority:** P1

**Dependencies:** [REQ-AGENT-098](#req-agent-098-pi-review-triage-acknowledgement-barrier)

**Verification:** Automated: [enforce-review-spawn.test.js](../../host/__tests__/enforce-review-spawn.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts)

**Status:** Implemented

---
### REQ-AGENT-085: Pi Reviewer Direct Evidence Transport

**Intent:** Pi reviewers must consume exact scoped evidence without recovering prior output through indexed searches.

**Applies To:** Agent

**Acceptance Criteria:**

1. Indexed retrieval and context-mode tools are unavailable to every reviewer. <!-- @impl: preseed/agents/pi/agents/code-reviewer.md::tools --> <!-- @impl: preseed/agents/pi/agents/spec-reviewer.md::tools --> <!-- @impl: preseed/agents/pi/agents/doc-updater.md::tools --> <!-- @manual -->
2. Every reviewer exposes Bash as its direct evidence execution tool. <!-- @impl: preseed/agents/pi/agents/code-reviewer.md::tools --> <!-- @impl: preseed/agents/pi/agents/spec-reviewer.md::tools --> <!-- @impl: preseed/agents/pi/agents/doc-updater.md::tools --> <!-- @manual -->
3. Reviewer Bash execution is rooted in the caller-supplied repository. For local PR review, Pi binds every admitted launch and replacement to the verified checkout, even from a parent workspace. Conflicting root declarations block launch without reserving the lane. Unrelated audits retain their own root. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/review-scope.ts::reviewerRepositories --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-085: every admitted PR reviewer starts in the verified checkout, not the parent workspace) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-085: caller-supplied paths cannot redirect a reserved reviewer or bind an unrelated audit) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-053: a completed reviewer without a verdict can be replaced without repeating siblings or CI) --> <!-- @impl: preseed/agents/pi/extensions/review-tool-guard.ts::registerReviewerToolGuard --> <!-- @test: src/__tests__/lib/review-tool-guard.test.ts (REQ-AGENT-085: roots Bash-first fallback in the reviewer repository) -->

**Constraints:**

- Review scope, manifest coverage, evidence truth, and severity remain unchanged.
- Evidence already returned is never recovered through global index searches or marker-only commands.
- Reviewers consume packet evidence directly, consolidate independent checks, and continue only for named unresolved candidates.
- Reviewer evidence uses the shared packet scope in [REQ-AGENT-253](#req-agent-253-review-packet-cross-lane-invalidation).
- Commands inspect the complete scoped work set internally while emitting compact counts, failures, and candidate snippets; packet files and redirected raw logs are never persisted or reread.
- Generated seed is reviewed through canonical preseed plus deterministic identity verification, not repeated generated-line searches.
- No token, turn, output-size, or concurrency cap substitutes for complete scoped review.

**Priority:** P1

**Dependencies:** [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch), [REQ-AGENT-084](#req-agent-084-reviewer-policy-contract)

**Verification:** Automated: [review-tool-guard.test.ts](../../src/__tests__/lib/review-tool-guard.test.ts), [reviewer launch and replacement](../../host/__tests__/pi-review-protocol.test.js); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-253: Review packet cross-lane invalidation

**Intent:** Foreground and reviewer work sets include the same precise cross-lane changes rather than pulling entire files into scope.

**Applies To:** Agent

**Acceptance Criteria:**

1. Cross-lane changed inputs carry exact old and new hunk ranges. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs::buildReviewPacket --> <!-- @manual -->
2. An anchored symbol or named test is invalidated only when its line range intersects a changed-input hunk; path equality alone is insufficient. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/build-review-packet.mjs::changedInputIntersects --> <!-- @manual -->
3. Foreground context execution and reviewer Bash execution produce the same packet work set. <!-- @impl: preseed/agents/pi/skills/review-scope/SKILL.md::Build the lane packet once --> <!-- @manual: Change one named block in a cross-lane file and confirm only anchors whose old/new ranges intersect that hunk enter the reviewer work set under both direct context execution and Bash fallback. -->

**Constraints:**

- Foreground context-mode execution and reviewer Bash invoke the same seeded CLI and apply identical changed-hunk intersection semantics.
- The packet builder is one canonical source shared by every runtime; Pi receives it through the standard seed transform, byte-identical to that source.

**Priority:** P1

**Dependencies:** [REQ-AGENT-232](#req-agent-232-executable-review-and-sdd-work-sets)

**Verification:** Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-086: Claude Reviewer Direct Evidence and Root Handoff

**Intent:** Claude's report-only PR reviewers complete the exact scoped review from first-hand, context-efficient evidence. [REQ-AGENT-241](#req-agent-241-claude-root-review-handoff) owns root triage and Remediation.

**Applies To:** Agent

**Acceptance Criteria:**

1. Claude `code-reviewer`, `spec-reviewer`, and `doc-updater` expose only direct shell execution: no repository-wide search, indexed retrieval, native file-read, or file-mutation tool. <!-- @impl: preseed/agents/claude/agents/code-reviewer.md::tools --> <!-- @impl: preseed/agents/claude/agents/spec-reviewer.md::tools --> <!-- @impl: preseed/agents/claude/agents/doc-updater.md::tools --> <!-- @manual -->
2. Source, specification, and documentation trees stay read-only to reviewers. <!-- @impl: preseed/agents/claude/agents/code-reviewer.md::Operating Mode: Research + Report --> <!-- @impl: preseed/agents/claude/agents/spec-reviewer.md::REPORT-ONLY --> <!-- @impl: preseed/agents/claude/agents/doc-updater.md::REPORT-ONLY --> <!-- @manual -->
3. PR-boundary reviewers return structured findings without writing project or triage files. <!-- @impl: preseed/agents/claude/agents/code-reviewer.md::Operating Mode: Research + Report --> <!-- @impl: preseed/agents/claude/agents/spec-reviewer.md::REPORT-ONLY --> <!-- @impl: preseed/agents/claude/agents/doc-updater.md::REPORT-ONLY --> <!-- @manual -->
4. Every Claude PR-boundary reviewer runs pinned `medium` reasoning effort; transformed runtimes never inherit the Claude-only effort key. <!-- @impl: preseed/agents/claude/agents/code-reviewer.md::effort = medium --> <!-- @impl: preseed/agents/claude/agents/spec-reviewer.md::effort = medium --> <!-- @impl: preseed/agents/claude/agents/doc-updater.md::effort = medium --> <!-- @impl: scripts/agent-seed-core.mjs::adaptAgentFrontmatter --> <!-- @manual -->
5. Each Claude PR-boundary reviewer reasons from one `review-scope` evidence packet instead of repository-wide scans, building it through the seeded CLI only when the runner did not hand it one. <!-- @impl: preseed/agents/claude/skills/review-scope/SKILL.md::Build the lane packet once --> <!-- @impl: preseed/agents/claude/agents/code-reviewer.md::Your lane packet --> <!-- @impl: preseed/agents/claude/agents/spec-reviewer.md::Your lane packet --> <!-- @impl: preseed/agents/claude/agents/doc-updater.md::Your lane packet --> <!-- @manual -->

**Constraints:**

- Exact-head checkpoints, ancestry-derived ranges, lane classification, parallel launch, and completion correlation remain unchanged.
- Review scope, enforcement manifests, severity, and evidence truth remain complete.
- Reviewers inspect the complete scoped work set; the evidence packet bounds context, never scope.
- Reviewers hand off results without persisting them; root ownership follows [REQ-AGENT-241](#req-agent-241-claude-root-review-handoff).
- Every reviewer search is bounded to counts or named candidates.
- The reduced toolset applies wherever these agents run, including `/review`; graph-traversal verification of REQ-to-implementation chains belongs to `deep-reviewer`, which is unaffected.

**Priority:** P1

**Dependencies:** [REQ-AGENT-015](#req-agent-015-review-command-for-multi-perspective-codebase-review)

**Verification:** Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-241: Claude root review handoff

**Intent:** The root session alone owns Claude review disposition and approved mutations; reviewer reports grant no write authority.

**Applies To:** Agent

**Acceptance Criteria:**

1. The root session alone persists PR-boundary triage content. <!-- @impl: preseed/agents/claude/commands/review.md::Review ownership (binding) --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::DIRECTIVE --> <!-- @manual -->
2. The root session evaluates and applies legitimate PR-boundary fixes. <!-- @impl: preseed/agents/claude/commands/review.md::Review ownership (binding) --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::DIRECTIVE --> <!-- @manual -->

**Constraints:**

- Keep boundary triage mutation-free; accepted changes belong to the subsequent Remediation phase.
- The root retains returned `/review` Phase 2/4/5/6 reports and owns external verification, triage history, ADR updates and issue creation.

**Priority:** P1

**Dependencies:** [REQ-AGENT-086](#req-agent-086-claude-reviewer-direct-evidence-and-root-handoff), [REQ-AGENT-015](#req-agent-015-review-command-for-multi-perspective-codebase-review)

**Verification:** Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-102: Claude Reviewer Headless Lane Transport

**Intent:** A PR-boundary lane must pay for its own review policy and nothing else, so the lane runs in a process whose context it fully controls rather than inheriting a session it cannot trim.

**Applies To:** Agent

**Acceptance Criteria:**

1. Each Claude PR-boundary lane runs in a headless Claude subprocess with its own agent document as the system prompt. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::SYSTEM_PROMPT --> <!-- @test: host/__tests__/run-review-lane.test.js (forwards the model the lane document declares) -->
2. A lane whose range contains no file it owns returns a no-op report without invoking a model. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::REQUIRED --> <!-- @test: host/__tests__/run-review-lane.test.js (run-review-lane.sh — no-op short-circuit) -->
3. The lane subprocess carries a validated, escalating time bound that a zero, empty, or non-numeric override cannot disable; an unavailable supervisor refuses launch. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::LANE_TIMEOUT --> <!-- @test: host/__tests__/run-review-lane.test.js (run-review-lane.sh — timeout bound) --> <!-- @test: host/__tests__/run-review-lane.test.js (run-review-lane.sh — supervisor availability) -->
4. Guard re-injection fails closed on a missing guard, an absent JSON-processing dependency, an empty settings file, or hostile config paths; injected guards still refuse local-test and attribution payloads with spaces, quotes, substitutions or backslashes in the path. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::GUARD_SETTINGS --> <!-- @test: host/__tests__/run-review-lane.test.js (run-review-lane.sh — guard settings under a hostile config path) --> <!-- @test: host/__tests__/run-review-lane.test.js (refuses to launch when guard-settings generation produces an empty file) --> <!-- @test: host/__tests__/run-review-lane.test.js (refuses to run at all when a required guard is missing) --> <!-- @test: host/__tests__/run-review-lane.test.js (refuses to launch independently when jq is unavailable) --> <!-- @test: host/__tests__/run-review-lane.test.js (hostile guard launch paths enforce refusal) -->

**Constraints:**

- Lane-floor reduction requires a subprocess, not a subagent, with CLI-only system-prompt replacement and tool-schema pruning.
- The gate's match token is `--lane <name>`.
- Dropping inherited settings requires explicit re-injection of build/test guards invoked as `bash <script>`; seeded hooks are non-executable.
- Lane credit requires the canonical background Bash transport and its successful receipt; a legacy Agent launch receives no lane credit.
- A runner reference matched inside another command, or a background spawn's start receipt, must not credit a lane.
- A lane subprocess is time-bounded.
- Guard settings are constructed programmatically and verified non-empty before use.
- Triage state that alters a round is reported to the launching session, not only to the lane.

**Priority:** P1

**Dependencies:** [REQ-AGENT-086](#req-agent-086-claude-reviewer-direct-evidence-and-root-handoff)

**Verification:** Automated: [run-review-lane.test.js](../../host/__tests__/run-review-lane.test.js)

**Status:** Implemented

---
### REQ-AGENT-103: Deterministic Lane Triage

**Intent:** A lane's Phase 0 answers are the same for every lane on a given range, so resolving them once outside the model costs nothing per lane and cannot drift between them.

**Applies To:** Agent

**Acceptance Criteria:**

1. Each reviewer lane starts with its deterministic Phase 0 decisions already resolved and available. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-triage.mjs::main --> <!-- @manual -->
2. The pre-computed triage reproduces the bulk-op audit and round-limit gates the reviewer prose defines. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-triage.mjs::bulkOpAudit --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-triage.mjs::roundCounter --> <!-- @manual -->
3. A lane whose triage resolves to a no-op returns without invoking a model only when the result carries positive evidence for a supported bootstrap, transition, or round-limit no-op. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::TRIAGE_JSON --> <!-- @test: host/__tests__/run-review-lane.test.js (run-review-lane.sh — triage no-op short-circuit) -->
4. Every triage condition that cannot be resolved, including malformed JSON or a wrong lane/decision/layout shape, resolves to running the review. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-triage.mjs::main --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::TRIAGE_JSON --> <!-- @test: host/__tests__/run-review-lane.test.js (run-review-lane.sh — triage no-op short-circuit) --> <!-- @test: host/__tests__/run-review-lane.test.js (discards triage with ${label} and performs normal review) -->

5. A config that never mentions `enforce_tdd` resolves to on, not to a silent opt-out. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-triage.mjs::main --> <!-- @manual -->

**Constraints:**

- The packet and inlined triage block are byte-capped; over-cap blocks degrade to normal review.
- Triage answers the SDD questions only; documentation scaffolding is not among them and the doc lane still checks its own index.
- Lane ownership stays with the shell classifier and is passed in, never reimplemented in triage.
- Read the no-op decision only from its field, never by matching elsewhere in the serialised document.

**Priority:** P1

**Dependencies:** [REQ-AGENT-102](#req-agent-102-claude-reviewer-headless-lane-transport)

**Verification:** Automated: [run-review-lane.test.js](../../host/__tests__/run-review-lane.test.js); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-104: Review Acknowledgement Requires a Published Verdict

**Intent:** A checkpoint that advances on lane exit records that processes ran, not that findings were read, so a later range can be measured from a head whose findings nobody acted on.

**Applies To:** Agent

**Acceptance Criteria:**

1. The Claude verdict demand requires a gate-matching table with one row per finding across all required lanes. A fully clean round still publishes the table shape but does not add redundant clean-lane rows. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh::ROUND_DIRECTIVE --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (automatically emits review and CI launch instructions after push, PR creation, and PR reopen) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (writes marker immediately before separate Remediation reminder after terminal triage) -->
2. After acknowledgement, Pi confirms saved review completion and passes only accepted review decisions to Remediation. It orders one verified push with authorized additions and any accepted fixes, or no push when neither exists. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (writes marker immediately before separate Remediation reminder after terminal triage) --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::fixFollowUp --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (treats every exact-head CI result as terminal and writes completion before FIX) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (rejects premature and stale submissions without table or FIX, then uses only accepted decisions once) -->
3. Root commits verified user additions and accepted fixes together on the reviewed PR’s head branch for one authorized push without renewed consent. Reuse that branch and PR for follow-ups during acceptance, including `develop` during promotion. Never create a remediation branch or PR. <!-- @impl: preseed/agents/pi/skills/git-review-pipeline/SKILL.md::Triage and Remediation --> <!-- @impl: preseed/agents/claude/rules/git-workflow.md::Hard obligations --> <!-- @manual: documentation/lanes/preseed.md#review-packet-and-ownership-acceptance -->
4. When CI is required, wait for the exact head's terminal CI result before committing and pushing accepted changes. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (writes marker immediately before separate Remediation reminder after terminal triage) -->
5. Fix-workflow policy never merges or creates a no-op commit. <!-- @impl: preseed/agents/pi/skills/git-review-pipeline/SKILL.md::Triage and Remediation --> <!-- @impl: preseed/agents/claude/rules/git-workflow.md::Hard obligations --> <!-- @manual: documentation/lanes/preseed.md#review-packet-and-ownership-acceptance -->

**Constraints:**

- Claude verdicts require the stacked header and divider in tool-free assistant text. Clean successful rounds need no data row; failed or timed-out CI requires its exact result row.
- In Claude, terminal records can precede notification; first Stop ends silently, with queued reports delivered before triage.
- In Claude, retrieve via `Read` or `TaskOutput`; only the final verdict is tool-free and turn-ending.
- The automatic push respects explicit holds and separation.
- The [root review pipeline](../../preseed/agents/pi/skills/git-review-pipeline/SKILL.md#triage-and-remediation), not Remediation copy, owns commits, no renewed consent and no no-op commits.
- [Git workflow policy](../../preseed/agents/claude/rules/git-workflow.md#hard-obligations) prohibits automatic merge.
- [REQ-AGENT-098](#req-agent-098-pi-review-triage-acknowledgement-barrier), not Remediation copy, owns terminal-CI ordering.
- Fix pushes automatically consent to review.
- Local Pi uses structured submission and reminder rules under [REQ-AGENT-170](#req-agent-170-joint-review-and-ci-triage) and [REQ-AGENT-214](#req-agent-214-premature-review-triage-correction).
- Claude verdict enforcement occurs at Stop after required terminal evidence; it does not use the retired mid-turn refusal, bypass sentinel or five-call release mechanism.

**Priority:** P1

**Dependencies:** [REQ-AGENT-102](#req-agent-102-claude-reviewer-headless-lane-transport)

**Verification:** Automated: [enforce-review-spawn.test.js](../../host/__tests__/enforce-review-spawn.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts); Manual: [Review delivery and no-merge acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-105: Review Lane Turn Economy

**Intent:** Complete reviewer evidence gathering in batches without capping the investigation.

**Applies To:** Agent

**Acceptance Criteria:**

1. Lane evidence gathering is structured as waves, each collecting every outstanding question in one call. <!-- @impl: preseed/agents/claude/skills/review-scope/SKILL.md::`scope=diff` execution --> <!-- @manual: Inspect one completed reviewer transcript and confirm each evidence call batches all questions known at that point. -->
2. Where a runtime fetches a sub-policy rather than carrying it, the read happens inside a wave that was already being made rather than on a turn of its own. <!-- @impl: preseed/agents/claude/skills/review-scope/SKILL.md::`scope=diff` execution --> <!-- @manual -->
3. Policy that applies on almost every run is embedded in the reviewer document, whether or not it is nominally conditional. <!-- @impl: preseed/agents/claude/agents/code-reviewer.md::Embedded canonical policy --> <!-- @manual -->
4. A lane exceeding its wave budget is reported without being stopped. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::rawBudget --> <!-- @test: host/__tests__/run-review-lane.test.js (run-review-lane.sh — wave budget telemetry) -->

**Constraints:**

- Review has no hard turn, call, or token cap.
- Waves batch all required checks without skipping.
- Do not survey, search indexes, reread returned evidence, or rederive resolved blocks.
- Report compact findings or clean counts without narrating searches.
- [REQ-AGENT-269](#req-agent-269-scoped-review-evidence-delivery) owns the evidence sent before a lane starts.

**Priority:** P1

**Dependencies:** [REQ-AGENT-102](#req-agent-102-claude-reviewer-headless-lane-transport)

**Verification:** Automated: [run-review-lane.test.js](../../host/__tests__/run-review-lane.test.js); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-269: Scoped review evidence delivery

**Intent:** The caller supplies a scoped, bounded review packet and leaves missing checks explicit for the reviewer to finish.

**Applies To:** Agent

**Acceptance Criteria:**

1. A lane demand supplies an incremental range or protected PR base. The runner refuses a demand with neither. A resolvable range supports packet delivery and ownership short-circuit. If the protected base cannot resolve, the lane receives the base scope without a resolved packet. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::RANGE --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @test: host/__tests__/run-review-lane.test.js (run-review-lane.sh — scope contract) --> <!-- @test: host/__tests__/run-review-lane.test.js (keeps caller-supplied PR-boundary range authoritative) --> <!-- @test: host/__tests__/run-review-lane.test.js (rejects a lane launch with neither range nor protected base) --> <!-- @test: host/__tests__/run-review-lane.test.js (base-only review preparation) -->
2. Over-cap inlined evidence sheds named fields first, retaining compact resolved answers where possible. If reduced evidence still exceeds a valid cap, the runner omits the block with an explicit diagnostic; the lane gathers missing evidence, never treating absence as delivered resolved JSON. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::shed_to_cap --> <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::bound --> <!-- @test: host/__tests__/run-review-lane.test.js (sheds the verbatim indexes rather than the whole evidence block) -->
3. Before the lane starts, the runner attempts bounded resolution of indexes, layout, anchors, documented references, call sites, and the decision ledger. It supplies the resolved fields that fit; missing fields remain for the lane to check. <!-- @impl: preseed/agents/claude/skills/review-scope/scripts/lane-evidence.mjs::main --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/run-review-lane.sh::EVIDENCE_JSON --> <!-- @test: host/__tests__/lane-evidence.test.js (reports an anchor whose symbol no longer exists as unresolved) --> <!-- @test: host/__tests__/lane-evidence.test.js (carries the diff of each cited file, not just the citation) --> <!-- @test: host/__tests__/lane-evidence.test.js (reports a tracked doc the index does not link, and passes one it does) --> <!-- @test: host/__tests__/run-review-lane.test.js (inlines the evidence block) --> <!-- @test: host/__tests__/run-review-lane.test.js (states the repository root so the lane does not spend a turn finding it) -->

**Constraints:**

- Drop named fields with recovery markers from over-cap evidence first; the resolver may emit a bounded oversize failure marker.
- Omit a still-oversize block with a diagnostic.
- Missing evidence is unknown, not a pass; the lane must gather it.
- Resolved evidence counts passes and lists failures in full.
- A resolver failure yields an absent field, never an empty one.
- The lane prompt arrives on standard input, not as one argument.
- One canonical resolver serves both runtimes, reaches Pi byte-identically, and enforces its own bounds for every caller.
- Evidence covers why a lane was spawned, not only the files it owns.

**Priority:** P1

**Dependencies:** [REQ-AGENT-102](#req-agent-102-claude-reviewer-headless-lane-transport)

**Verification:** Automated: [lane-evidence.test.js](../../host/__tests__/lane-evidence.test.js), [run-review-lane.test.js](../../host/__tests__/run-review-lane.test.js); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-087: Pi Reviewer Execution Profile

**Intent:** Pi review lanes need a bounded provider-neutral reasoning profile so complete enforcement remains responsive without coupling the workflow to one model provider.

**Applies To:** Agent

**Acceptance Criteria:**

1. Code, specification, and documentation reviewers use Pi's provider-neutral `medium` thinking level instead of inheriting the root session's level. <!-- @impl: preseed/agents/pi/agents/code-reviewer.md::thinking = medium --> <!-- @impl: preseed/agents/pi/agents/spec-reviewer.md::thinking = medium --> <!-- @impl: preseed/agents/pi/agents/doc-updater.md::thinking = medium --> <!-- @manual: Inspect one launch of each Pi PR reviewer and confirm its effective thinking level is `medium` while the selected provider remains unpinned. -->

**Constraints:**

- Pi maps `medium` to each selected model's supported reasoning controls without pinning a provider.
- Reviewer scope, enforcement policy, evidence, and severity remain unchanged.

**Priority:** P1

**Dependencies:** [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch), [REQ-AGENT-084](#req-agent-084-reviewer-policy-contract)

**Verification:** Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-088: User-Invoked Review Ownership and Triage

**Intent:** User-invoked review preserves specialist independence while keeping report persistence in the root session.

**Applies To:** User

**Acceptance Criteria:**

1. Pi `/review` dispatches a report-only execution contract whose reports belong to the root. <!-- @impl: preseed/agents/pi/extensions/review-command.ts::REVIEW_EXECUTION --> <!-- @test: src/__tests__/lib/pi-review-scope.test.ts (REQ-AGENT-050 AC1/REQ-AGENT-088 AC1: dispatches the dedicated /review workflow contract) -->
2. Claude `/review` gives every subagent a binding report-only execution mode. <!-- @impl: preseed/agents/claude/commands/review.md::Review ownership (binding) --> <!-- @manual: Inspect a separately authorized `/review --diff --deep` receipt with multiple findings; confirm each subagent returns without writes. -->
3. The root session persists every returned review report. <!-- @impl: preseed/agents/claude/commands/review.md::Review ownership (binding) --> <!-- @impl: preseed/agents/pi/skills/review/SKILL.md::Review ownership (binding) --> <!-- @manual -->

**Constraints:**

- Existing specialist agent types are reused; this requirement introduces no duplicate review agents.
- Reviewer scope, evidence completeness, and severity remain unchanged.

**Priority:** P1

**Dependencies:** [REQ-AGENT-015](#req-agent-015-review-command-for-multi-perspective-codebase-review), [REQ-AGENT-050](#req-agent-050-pi-native-review-workflow-skill)

**Verification:** Automated: [pi-review-scope.test.ts](../../src/__tests__/lib/pi-review-scope.test.ts); Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-268: User-invoked review disposition

**Intent:** The user controls fixes and records one durable disposition per finding without giving report-only reviewers mutation authority.

**Applies To:** User

**Acceptance Criteria:**

1. The root applies a review fix only after the user approves it. <!-- @impl: preseed/agents/claude/commands/review.md::Review ownership (binding) --> <!-- @impl: preseed/agents/pi/skills/review/SKILL.md::Review ownership (binding) --> <!-- @manual -->
2. Interactive triage records exactly one decision for each surfaced finding. <!-- @impl: preseed/agents/claude/commands/review.md::Phase 8: Interactive Triage --> <!-- @impl: preseed/agents/pi/skills/review/references/triage.md::Phase 8: Interactive triage --> <!-- @manual -->
3. Defer, ignore, and technical-debt decisions persist in the project's review-decision history. <!-- @impl: preseed/agents/claude/commands/review.md::Phase 9: Save Triage Results + Append to .review-decisions --> <!-- @impl: preseed/agents/pi/skills/review/references/triage.md::Phase 9: Save triage results + append to .review-decisions --> <!-- @manual -->
4. Technical-debt records preserve optional accepted limits and revisit triggers through triage, history and approved issues; irrelevant fields are omitted and applicable unestablished values remain explicitly unknown. <!-- @impl: preseed/agents/claude/commands/review.md::Optional technical-debt context --> <!-- @impl: preseed/agents/pi/skills/review/references/triage.md::Optional technical-debt context --> <!-- @manual: Check debt output with known, applicable-but-unknown and irrelevant metadata; confirm history and approved issue bodies preserve supplied values without inventing thresholds or adding another tracker. -->

**Constraints:** Reviewer scope, evidence completeness, and severity remain unchanged.

**Priority:** P1

**Dependencies:** [REQ-AGENT-088](#req-agent-088-user-invoked-review-ownership-and-triage)

**Verification:** Manual: [Review packet and ownership acceptance](../../documentation/lanes/preseed.md#review-packet-and-ownership-acceptance)

**Status:** Implemented

---

### REQ-AGENT-089: Pi Context-Mode Foreground Ownership

**Intent:** When a user explicitly enables context-mode, Pi must retain it in the interactive session without allowing in-process subagents to create competing context-mode owners.

**Applies To:** Agent

**Acceptance Criteria:**

1. Starting an in-process Pi subagent does not initialize a second context-mode owner. <!-- @impl: preseed/agents/pi/extensions/context-mode-runtime.ts::attachContextModeToForeground --> <!-- @manual: Launch code/spec/doc reviewers, confirm their tool manifests contain `bash` but no `ctx_*`, and after they finish verify foreground context tools still work without a second context-mode owner or server child. -->
2. After the owning session shuts down, a new session can initialize context-mode. <!-- @impl: preseed/agents/pi/extensions/context-mode-runtime.ts::attachContextModeToForeground --> <!-- @manual -->

**Constraints:**

- The integration imports the installed context-mode adapter without modifying context-mode or pi-subagents.
- Package settings retain context-mode skills while disabling shared extension autoload.
- In-process subagents use their documented native transports.
- Foreground `/ctx off` and `/ctx on` behavior remains owned by [REQ-AGENT-076](#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults).

**Priority:** P1

**Dependencies:** [REQ-AGENT-076](#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults)

**Verification:** Manual: [Native Pi terminal acceptance](../../documentation/references/pi-packages.md#native-pi-terminal-acceptance)

**Status:** Implemented

---

### REQ-AGENT-090: CI monitor head correction is authoritative and fail-closed

**Intent:** The Pi CI monitor may recover the observed one-character-appended head transcription only when GitHub confirms the exact intended PR head; every other malformed head remains invalid.

**Applies To:** Agent

**Acceptance Criteria:**

1. A 41-character hexadecimal head is corrected only when its first 40 characters exactly equal the authoritative PR head. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-090 AC1: one appended head character is corrected only against the authoritative PR head) -->
2. Any malformed head that does not satisfy AC1 reports `invalid_request` before checks are queried. <!-- @impl: preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs::monitorCi --> <!-- @test: host/__tests__/pi-ci-monitor.test.js (REQ-AGENT-090 AC2: unrelated malformed heads remain invalid) -->

**Constraints:**

- Superseded valid heads continue to report `superseded`; correction never authorizes an obsolete head.
- No other truncation, padding, or malformed-head normalization is allowed.

**Priority:** P1

**Dependencies:** [REQ-AGENT-068](#req-agent-068-independent-pi-ci-monitoring)

**Verification:** Automated: [pi-ci-monitor.test.js](../../host/__tests__/pi-ci-monitor.test.js)

**Status:** Implemented

---

### REQ-AGENT-139: Optimized Documentation Lane Rendering and Delivery

**Intent:** Greenfield and imported SDD projects must receive the same concise documentation lanes through the existing initialization and seed-delivery workflows.

**Applies To:** User

**Acceptance Criteria:**

1. The bundled templates cover Architecture, API, Configuration, Deployment, Security, Observability, Troubleshooting, and the shared envelope for optional indexed project lanes. <!-- @impl: preseed/agents/claude/skills/spec-driven-development/references/templates/documentation-architecture.md::System Components --> <!-- @impl: preseed/agents/claude/skills/spec-driven-development/references/templates.md::Templates location --> <!-- @manual -->
2. Greenfield and Import Mode pass their evidence-selected lanes through one renderer. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/render-documentation-templates.mjs::renderDocumentationTemplates --> <!-- @impl: preseed/agents/claude/skills/sdd-init/references/documentation.md::Phase 6 — Documentation lane emission and audit (binding) --> <!-- @manual -->
3. Rendering emits only selected lane files and matching index rows. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/render-documentation-templates.mjs::renderDocumentationTemplates --> <!-- @manual -->
4. Rendering requires a fresh non-symlink staging path. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/render-documentation-templates.mjs::renderDocumentationTemplates --> <!-- @manual -->
5. A rendering failure removes its partial staging output. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/render-documentation-templates.mjs::renderDocumentationTemplates --> <!-- @manual -->
6. Checked promotion keeps the live documentation tree restorable until post-promotion validation succeeds. <!-- @impl: preseed/agents/claude/skills/sdd-init/references/scaffold.md::Greenfield — lean two-confirm flow --> <!-- @manual: On a disposable Import Mode fixture with existing documentation, force post-promotion validation to fail and confirm the original tree is restored from the sibling backup. -->
7. The renderer and new templates reach Claude and Pi through the canonical manifest and generated-seed pipeline. <!-- @impl: preseed/agents/claude/manifest.json::skills/sdd-init/references/render-documentation-templates.mjs --> <!-- @manual -->

**Constraints:**

- Existing discovery, Import Mode triage, and review ownership remain unchanged.
- Architecture and the ADR ledger remain universal; other lanes require source evidence.
- Project lanes stay first-level, indexed, source-backed, and outside canonical lane ownership.
- No project schema engine or replacement migration subsystem is introduced.

**Priority:** P1

**Dependencies:** [REQ-AGENT-033](#req-agent-033-sdd-init-scaffolding-and-canonical-render)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-140: Lossless Documentation Lane Cleanup and Enforcement

**Intent:** Existing SDD projects must converge toward the optimized lane structures without hiding genuine defects or losing project knowledge.

**Applies To:** User

**Acceptance Criteria:**

1. `/sdd clean` normalizes a recognized collection only when every load-bearing clause, link, diagram, compatibility fragment, requirement, decision, and source anchor is preserved. <!-- @impl: preseed/agents/claude/skills/sdd-clean/SKILL.md::What gets cleaned --> <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/SKILL.md::Pass 6 — Collection rendering consistency --> <!-- @manual: On a disposable advanced-mode fixture, run `/sdd clean --scope=all` over a mixed-shape collection containing each protected artifact and confirm the normalized output preserves all of them byte-for-byte or defers unchanged. -->
2. Shape enforcement validates positively recognized lane records. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::checkDocuments --> <!-- @manual -->
3. Shape enforcement accepts documented legacy field aliases. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::checkDocuments --> <!-- @manual -->
4. Shape enforcement exempts unrelated headings and tables. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::checkDocuments --> <!-- @manual -->
5. The reusable checker contains no product-specific item inventory. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::checkDocuments --> <!-- @manual -->
6. Indexed first-level project lanes retain the shared ownership, navigation, evidence-map, and related-document envelope. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanProjectLane --> <!-- @manual -->

**Constraints:**

- Existing cleanup modes, layout migration, and root-owned mutation order remain unchanged.
- Ambiguous or conflicting content is reported and left intact.
- No suppression baseline or separate migration subsystem is introduced.

**Priority:** P1

**Dependencies:** [REQ-AGENT-037](#req-agent-037-sdd-clean-rescue-and-autonomy-modes), [REQ-AGENT-044](#req-agent-044-review-agent-discipline-enforcement), [REQ-AGENT-139](#req-agent-139-optimized-documentation-lane-rendering-and-delivery)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-142: Unambiguous Documentation Decision History

**Intent:** SDD-generated and cleaned decision ledgers must make historical state understandable while preserving stable references and useful history.

**Applies To:** User

**Acceptance Criteria:**

1. Every decision-index identifier links to a matching stable ADR section, and every ADR section has an index row. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->
2. A fully superseded ADR retains substantive historical content beyond its status in the stable section. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->
3. A fully superseded ADR has both its linked ID and decision cells visibly struck through in the decision index. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->
4. A partially superseded ADR remains unstruck in the decision index. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->
5. A partially superseded ADR names the replaced clause and links its successor in the section status. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->
6. A merged or reclassified ADR uses the explicit `Redirect anchor` state instead of parenthetical redirect shorthand. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->
7. A merged or reclassified ADR links its destination from the section status. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->

**Constraints:**

- Cleanup never deletes historical ADR bodies or guesses whether a record is fully versus partially superseded.
- Existing inbound AD anchors remain stable.
- Strikethrough is allowed only in the ID and decision cells of fully superseded index rows.

**Priority:** P1

**Dependencies:** [REQ-AGENT-139](#req-agent-139-optimized-documentation-lane-rendering-and-delivery), [REQ-AGENT-140](#req-agent-140-lossless-documentation-lane-cleanup-and-enforcement)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-146: Self-contained ADR decision index summaries

**Intent:** Decision indexes must explain each architectural choice, its driver or consequence, and its current state without requiring readers to open every ADR body.

**Applies To:** User

**Acceptance Criteria:**

1. Every ADR index row renders `ID`, `Decision`, `Summary`, `Category`, and `State` on one source line. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->
2. A Decision label is at most 90 characters under the checker's text normalization. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::validateAdrIndexRow --> <!-- @manual -->
3. For an active row with a Decision body, shape enforcement rejects a Summary with no shared non-stopword token matching `[a-z0-9][a-z0-9-]{2,}`. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->
4. Documentation review verifies that each Summary's driver, consequence, and material trade-off are semantically supported rather than accepted through keywords alone. <!-- @impl: preseed/agents/claude/skills/doc-enforce/SKILL.md::ADR index semantic review --> <!-- @manual: During documentation review, cross-check every changed Summary against its ADR body and report unsupported rationale as adr-index-summary-semantic-gap. -->
5. A historical Summary links its successor, retained scope plus replaced clause, or redirect destination, and its State matches the section Status. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanDecisions --> <!-- @manual -->
6. SDD initialization and shape enforcement use the same ADR index contract. <!-- @impl: preseed/agents/claude/skills/spec-driven-development/references/templates/documentation-decisions-readme.md::Decision Index --> <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/SKILL.md::Decision ledger state rendering --> <!-- @manual -->
7. A Decision label's distinct Summary is one sentence of 40–180 checker-normalized characters and starts with a named subject rather than an unexplained pronoun. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::validateAdrIndexRow --> <!-- @manual -->

**Constraints:**

- Existing ADR bodies and stable anchors remain intact.
- Counts use the checker's partial Markdown normalization, not full rendering; single-emphasis delimiters remain counted.
- Enforcement carries no product-specific ADR inventory, and no new schema, skill, checker, configuration, or framework file is introduced.

**Priority:** P1

**Dependencies:** [REQ-AGENT-139](#req-agent-139-optimized-documentation-lane-rendering-and-delivery), [REQ-AGENT-140](#req-agent-140-lossless-documentation-lane-cleanup-and-enforcement), [REQ-AGENT-142](#req-agent-142-unambiguous-documentation-decision-history)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-143: Resolvable Documentation Evidence References

**Intent:** Documentation evidence maps must resolve each requirement and decision reference without forcing readers to interpret shorthand.

**Applies To:** User

**Acceptance Criteria:**

1. Every ADR identifier in a Security verification/source map links directly to its decision anchor. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanTables --> <!-- @manual -->
2. Every REQ or CON identifier in a Security verification/source map links directly to its specification anchor. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanTables --> <!-- @manual -->
3. Requirement-domain references in a Security verification/source map link the exact specification file instead of using unexplained `SDD` labels. <!-- @impl: preseed/agents/claude/skills/doc-enforce-shape/scripts/check-shape.mjs::scanTables --> <!-- @manual -->

**Constraints:** The reusable checker recognizes reference syntax and contains no product-specific decision or requirement inventory.

**Priority:** P1

**Dependencies:** [REQ-AGENT-140](#req-agent-140-lossless-documentation-lane-cleanup-and-enforcement), [REQ-AGENT-142](#req-agent-142-unambiguous-documentation-decision-history)

**Verification:** Manual: [SDD bootstrap acceptance](../../documentation/lanes/preseed.md#sdd-bootstrap-acceptance)

**Status:** Implemented

---

### REQ-AGENT-147: Signed managed agent-configuration releases

**Intent:** A deployment can curate agent configuration independently of the container image without introducing a second transformation pipeline or weakening release integrity.

**Applies To:** Admin

**Acceptance Criteria:**

1. Image and managed-release generation use one side-effect-free compiler. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @impl: scripts/agent-seed-release.mjs::buildAgentSeedRelease --> <!-- @test: host/__tests__/agent-seed-core.test.js (shared agent seed compiler) -->
2. Given an explicit source root and mode, compilation emits deterministic documents with accurate text/script types, retirements, and seed identity. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @impl: scripts/agent-seed-core.mjs::inferContentType --> <!-- @test: host/__tests__/agent-seed-core.test.js (shared agent seed compiler) --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC2: compiles native Impeccable text and launchers into a signed managed release) -->
3. A release identifies its source, ABI, monotonic sequence, runtime dependencies, unique documents, retirements, and measured extensions. <!-- @impl: scripts/agent-seed-release.mjs::buildAgentSeedRelease --> <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-147 AC3: accepts one complete signed release contract and rejects an incomplete contract) -->
4. Compilation rejects traversal, unsupported roots or content types, image-owned paths, duplicate ownership, and undeclared runtime requirements. <!-- @impl: scripts/agent-seed-release-limits.mjs::validateManagedReleasePath --> <!-- @impl: scripts/agent-seed-release.mjs::buildAgentSeedRelease --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC4: rejects paths outside the managed release contract) --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC4: rejects invalid modes, duplicate ownership, and live paths listed as retired) --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC4: rejects an undeclared runtime dependency identity) --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC4: rejects unsupported binary document types) -->
5. Extension records derive exact package identity, version, platform, size, digest, entrypoint, and closed dependencies from reviewed bytes. <!-- @impl: scripts/agent-seed-release.mjs::measureExtensionRecord --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC5: measures exact extension identity and bytes) --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC5: rejects unmeasured or incomplete extension closure) -->
6. Compilation enforces the shared seed-v1 byte, path, document, retirement, extension, and redirect limits, including a 2 MiB maximum for any individual document. <!-- @impl: scripts/agent-seed-release-limits.mjs::MANAGED_RELEASE_LIMITS --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC6: enforces document and retired-path resource limits) --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-147 AC6: enforces the expanded bundle resource limit) -->
7. `runtimeDependencyHash` derives only from the three complete shared npm-tools, Claude Browser Run MCP, and Pi lockfiles; changing any one lock changes that identity. <!-- @impl: scripts/agent-seed-core.mjs::computeAgentRuntimeHash --> <!-- @test: host/__tests__/agent-seed-core.test.js (shared agent seed compiler) -->

**Constraints:**

- The tier-gated context-mode subtree remains image-owned.
- Releases carry no secrets, user-stored VSIX bytes, or new runtime dependency.
- Runtime identity excludes native engines and image-only inputs.
- Native prerequisites require separate consuming-image verification and must ship through Codeflare before dependent managed content.
- The shared compiler remains the only transformation source of truth.

**Priority:** P1

**Dependencies:** [REQ-AGENT-014](#req-agent-014-manifest-driven-preseed-pipeline), [REQ-AGENT-049](#req-agent-049-auto-upgrade-preseed-on-release), [REQ-AGENT-149](#req-agent-149-shared-compiler-cli-compatibility), [REQ-STOR-019](storage.md#req-stor-019-seeded-files-are-marked-and-retired-ones-are-removed)

**Verification:** Automated: [agent-seed-core.test.js](../../host/__tests__/agent-seed-core.test.js), [agent-seed-release.test.js](../../host/__tests__/agent-seed-release.test.js), [remote-curation.test.ts](../../src/__tests__/lib/remote-curation.test.ts)

**Status:** Implemented

---

### REQ-AGENT-148: Protected managed-release publication

**Intent:** Production publication signs only reproducible managed-release bytes and preserves immutable history.

**Applies To:** Admin

**Acceptance Criteria:**

1. Read-only release preparation pins a full compiler commit, rebuilds deterministic gzip bytes, and passes that exact artifact to signing. <!-- @impl: scripts/agent-seed-release.mjs::createReleaseBundle --> <!-- @impl: scripts/agent-seed-release.mjs::signReleaseBundle --> <!-- @test: host/__tests__/agent-seed-release.test.js (REQ-AGENT-148 AC1: emits deterministic gzip and signs its exact bytes) -->
2. Production signing rejects a private key whose derived public key is not the configured active public key. <!-- @manual: Confirm the signing job's configured-public-key comparison in the private release workflow and its green protected run. -->
3. Publication verifies the exact draft release identity, asset set, and per-asset digests, and re-verifies them immediately before leaving draft. <!-- @manual: Confirm draft identity, the immediate pre-publication asset recheck and final immutable-release identity assertion in the private release workflow and its green protected run. -->
4. Publication succeeds only when the resulting release is immutable at the sequence derived from published history. <!-- @manual: Confirm the immutability assertion and derived-sequence step in the private release workflow and its green protected run. -->
5. Compiler-pin automation advances only for a changed compiler script or managed npm lockfile among its six inputs from an exact successful Codeflare deployment. <!-- @manual: Inspect codeflare-curation's compiler-pin workflow for a successful main/develop deployment's exact SHA and the three-script/three-lockfile comparison; verify unchanged inputs do not advance the pin. -->

**Constraints:**

- The private signing key remains outside Codeflare and user storage.
- Rollback publishes a higher immutable sequence rather than mutating history.
- Production signing runs only in the protected `managed-seed-production` deployment environment, under whatever approval policy that environment is configured to enforce.

**Priority:** P1

**Dependencies:** [REQ-AGENT-147](#req-agent-147-signed-managed-agent-configuration-releases)

**Verification:** Automated: [agent-seed-release.test.js](../../host/__tests__/agent-seed-release.test.js); Manual: [Managed release evidence inspection](../../documentation/lanes/preseed.md#managed-release-evidence-inspection)

**Status:** Implemented

---

### REQ-AGENT-149: Shared compiler CLI compatibility

**Intent:** Existing image generation remains byte-compatible.

**Applies To:** Admin

**Acceptance Criteria:**

1. Existing image-generation CLI output remains byte-identical. <!-- @impl: scripts/generate-agent-seed.mjs::main --> <!-- @test: host/__tests__/agent-seed-core.test.js (generates byte-identical image output through the shared core) -->

**Constraints:** The wrapper remains import-safe and side-effect free.

**Priority:** P1

**Dependencies:** [REQ-AGENT-014](#req-agent-014-manifest-driven-preseed-pipeline)

**Verification:** Automated: [agent-seed-core.test.js](../../host/__tests__/agent-seed-core.test.js)

**Status:** Implemented

---

### REQ-AGENT-150: Independent managed-release activation validation

**Intent:** The Worker independently rejects a signed managed release that violates the compiler-owned release contract.

**Applies To:** Admin

**Acceptance Criteria:**

1. Activation rejects unsupported document and retirement paths. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-150 AC1-AC6: independently rejects invalid release records before activation) -->
2. Activation rejects image-owned content. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-150 AC1-AC6: independently rejects invalid release records before activation) -->
3. Activation rejects duplicate document ownership. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-150 AC1-AC6: independently rejects invalid release records before activation) -->
4. Activation rejects undeclared runtime requirements. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-150 AC1-AC6: independently rejects invalid release records before activation) -->
5. Activation rejects invalid extension records. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-150 AC1-AC6: independently rejects invalid release records before activation) -->
6. Activation rejects non-semantic exact extension versions. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-150 AC1-AC6: independently rejects invalid release records before activation) -->

**Constraints:** Signature validity never bypasses release-contract validation.

**Priority:** P1

**Dependencies:** [REQ-AGENT-147](#req-agent-147-signed-managed-agent-configuration-releases)

**Verification:** Automated: [remote-curation.test.ts](../../src/__tests__/lib/remote-curation.test.ts)

**Status:** Implemented

---

### REQ-AGENT-154: Build-compatible managed-release discovery

**Intent:** Explicit fresh-required validation and background refresh select the newest signed managed release matching the deployment's exact managed npm lockfile identity within the same fixed history bound.

**Applies To:** Admin

**Acceptance Criteria:**

1. Discovery examines at most the 1,000 most recent published release records. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-154 AC1+AC6: bounds compatible-release discovery to the 1,000 most recent records (fresh-required=%s)) -->
2. A runtime-hash mismatch continues discovery. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-154 AC2+AC3+AC4 + REQ-STOR-040 AC2: skips mismatches and unrelated releases then activates the newest compatible seed (fresh-required=%s)) -->
3. The newest matching signed release activates. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-154 AC2+AC3+AC4 + REQ-STOR-040 AC2: skips mismatches and unrelated releases then activates the newest compatible seed (fresh-required=%s)) -->
4. Only runtime-mismatch history skips unrelated releases. Invalid or non-managed latest data starts no history search and fails fresh-required resolution. Background failure returns a matching previously verified active pointer or none, without checking cached bundle/signature bytes; content reads still validate bytes. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease --> <!-- @impl: src/lib/remote-curation.ts::publishedReleasePage --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-154 AC2+AC3+AC4 + REQ-STOR-040 AC2: skips mismatches and unrelated releases then activates the newest compatible seed (fresh-required=%s)) --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (fails closed without compatible-history activation (fresh-required=%s, cache=%s)) -->
5. An advertised managed release that fails validation stops discovery. <!-- @impl: src/lib/remote-curation.ts::publishedReleasePage --> <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-154 AC5: stops when an advertised history release fails validation (fresh-required=%s)) -->
6. Discovery fails when the bounded history contains no matching runtime hash. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-154 AC1+AC6: bounds compatible-release discovery to the 1,000 most recent records (fresh-required=%s)) -->

**Constraints:**

- GitHub history uses at most ten 100-record pages.
- Validation remains memory-bounded and fail closed.
- Background refresh reuses bounded compatible-history lookup after a verified runtime mismatch.
- Background refresh [bounds bundle checks across requests](storage.md#req-stor-040-managed-release-discovery-freshness) and retains the five-minute cache for completed attempts.
- Session startup does not perform discovery.
- Hash selection excludes native-engine differences outside the three managed npm lockfiles.

**Priority:** P1

**Dependencies:** [REQ-AGENT-147](#req-agent-147-signed-managed-agent-configuration-releases), [REQ-AGENT-150](#req-agent-150-independent-managed-release-activation-validation)

**Verification:** Automated: [remote-curation.test.ts](../../src/__tests__/lib/remote-curation.test.ts)

**Status:** Implemented

---

### REQ-AGENT-162: Session-start managed-release snapshot

**Intent:** Session startup remains bounded and independent of managed-repository availability by consuming only a persisted compatible release snapshot.

**Applies To:** Admin

**Acceptance Criteria:**

1. Session start reads only the persisted compatible active snapshot and never performs repository or release-cache I/O. <!-- @impl: src/routes/container/lifecycle.ts::managed_release_snapshot --> <!-- @impl: src/lib/managed-release-active.ts::getCachedActiveManagedRelease --> <!-- @impl: src/lib/remote-curation.ts::readManagedEnvironmentSnapshot --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-162 AC1: reads a stale verified snapshot without repository or cache I/O) -->
2. When the compatible snapshot is unavailable, only a previously applied verified bucket release may provide degraded startup fallback. <!-- @impl: src/routes/container/lifecycle.ts::managedEnvironmentApplied --> <!-- @test: src/__tests__/routes/container-r2-start.test.ts (retains a previously applied verified release during a transient cache outage) -->

**Constraints:** Fresh-required setup validation remains fail closed, and repository refresh remains owned by the dashboard reconciliation path.

**Priority:** P1

**Dependencies:** [REQ-AGENT-147](#req-agent-147-signed-managed-agent-configuration-releases), [REQ-AGENT-154](#req-agent-154-build-compatible-managed-release-discovery)

**Verification:** Automated: [remote-curation.test.ts](../../src/__tests__/lib/remote-curation.test.ts), [container-r2-start.test.ts](../../src/__tests__/routes/container-r2-start.test.ts)

**Status:** Implemented

---

### REQ-AGENT-209: Retired Pi package migration

**Intent:** Container upgrades remove retired managed Pi package registrations without removing unrelated user additions or user data.

**Applies To:** User

**Acceptance Criteria:**

1. Startup removes explicitly retired package identities, including the retired response and Usage, from persisted Pi settings. The known superseded `./local-packages/pi-todo-loop` registration (or its absolute agent-directory equivalent) converges to the single managed npm registration without deleting package files. <!-- @impl: entrypoint.sh::identity --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-111 / REQ-AGENT-293: loads stock Todo Loop and managed Goal once in both Pi modes) --> <!-- @impl: entrypoint.sh::removedPackageIds --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-076 AC1/AC2: next container boot restores the disabled default after /ctx on while preserving managed and unrelated settings) --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-209 AC1/AC2) -->
2. Startup preserves unrelated user-added packages, credentials and history during retirement migration. <!-- @impl: entrypoint.sh::removedPackageIds --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-001 AC5 / REQ-AGENT-209: real restored boot migrates packages while preserving user npm metadata and credential/history bytes) -->

**Constraints:** The retirement pass changes only known managed package registrations. It does not read, rewrite, or remove `pi-goal.json`; [Goal startup normalization](#req-agent-293-managed-goal-alongside-todo-loop) is separate.

**Priority:** P1

**Dependencies:** [REQ-AGENT-076](#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults)

**Verification:** Automated: [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js), [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js)

**Status:** Implemented

---

### REQ-AGENT-172: Herdr preserves the canonical Pi configuration root

**Intent:** Pi sessions launched through Herdr use Codeflare's canonical Pi configuration root while Herdr retains private runtime state.

**Applies To:** User

**Acceptance Criteria:**

1. A Herdr-launched Pi session uses Codeflare's canonical Pi configuration root while Herdr state remains private. <!-- @impl: image/herdr/codeflare-herdr-terminal::prepare_runtime --> <!-- @test: host/__tests__/herdr-launcher.test.js (keeps Pi on its authoritative config root while Herdr uses private XDG state) -->

**Constraints:** Herdr state remains separate from Pi configuration.

**Priority:** P2

**Dependencies:** [REQ-TERM-005](terminal.md#req-term-005-herdr-runtime-and-configured-agent-startup)

**Verification:** Automated: [herdr-launcher.test.js](../../host/__tests__/herdr-launcher.test.js)

**Status:** Implemented

---

### REQ-AGENT-173: Pi can orchestrate coding agents through Herdr

**Intent:** Pi can use an existing Herdr session as a local agent-control plane without treating Herdr as mandatory in a plain Codeflare terminal.

**Applies To:** Agent

**Acceptance Criteria:**

1. Default and advanced Pi projections include one on-demand Herdr skill. <!-- @impl: preseed/agents/pi/manifest.json::skills/herdr/SKILL.md --> <!-- @manual -->
2. Outside a live Herdr pane, Pi continues normal terminal work without starting Herdr. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Gate --> <!-- @manual: In a plain Codeflare terminal, request Herdr orchestration and confirm the failed gate leaves Pi doing normal terminal work without starting Herdr. -->
3. Herdr orchestration begins only after Pi verifies that its current pane is live in Herdr. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Gate --> <!-- @manual -->
4. A separately named helper runs in a newly created unfocused pane. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Agent orchestration --> <!-- @manual -->
5. A settled helper receives a task under a bounded lifecycle wait. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Agent orchestration --> <!-- @manual -->
6. Working-agent steering is not reported complete without independent task evidence. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Agent orchestration --> <!-- @manual: In Herdr, steer a working helper and confirm Pi does not report completion until the helper provides task-specific evidence. -->
7. Reading helper results leaves the current focus unchanged. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Agent orchestration --> <!-- @manual: In Herdr, read a helper's results and confirm the current focus remains unchanged. -->

**Constraints:**

- The skill uses Herdr's documented local CLI and never starts Herdr outside an existing Herdr pane.
- A helper starts a separate agent session; the current Pi session file is never run concurrently.
- Herdr waits are always bounded, and `unknown` never means success.

**Priority:** P2

**Dependencies:** [REQ-AGENT-172](#req-agent-172-herdr-preserves-the-canonical-pi-configuration-root), [REQ-TERM-005](terminal.md#req-term-005-herdr-runtime-and-configured-agent-startup)

**Verification:** Manual: [Herdr projection inspection](../../documentation/lanes/preseed.md#herdr-projection-inspection), [Herdr live-pane gate](../../preseed/agents/pi/skills/herdr/SKILL.md#gate), [Herdr helper orchestration](../../preseed/agents/pi/skills/herdr/SKILL.md#agent-orchestration)

**Status:** Implemented

---

### REQ-AGENT-174: Pi safely controls Herdr topology

**Intent:** Pi resolves current Herdr topology before fulfilling direct tab and pane requests.

**Applies To:** Agent

**Acceptance Criteria:**

1. Follow-up UI operations refresh current tab and pane state instead of reusing stale IDs. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Fast UI operations --> <!-- @manual -->
2. A visible tab number is focused only after resolving its current tab ID. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Tabs --> <!-- @manual -->
3. Side-by-side splits use the right direction, while stacked splits use the down direction. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Splits --> <!-- @manual -->
4. Pi distinguishes its calling pane from the pane currently focused in Herdr before choosing a split target. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Splits --> <!-- @manual -->
5. A missing pane or tab ID causes one state refresh and resolved retry rather than guessed IDs or repeated command discovery. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Avoid command discovery loops --> <!-- @manual: Give Pi a stale pane or tab target and confirm it refreshes state once, retries a resolved ID once, and does not guess IDs or loop through help commands. -->

**Constraints:** Every executable example resolves the configured Herdr binary within its own shell block.

**Priority:** P2

**Dependencies:** [REQ-AGENT-173](#req-agent-173-pi-can-orchestrate-coding-agents-through-herdr), [REQ-TERM-006](terminal.md#req-term-006-herdr-owns-in-session-terminal-topology)

**Verification:** Manual: [Herdr topology operations](../../preseed/agents/pi/skills/herdr/SKILL.md#fast-ui-operations), [Herdr stale-ID recovery](../../preseed/agents/pi/skills/herdr/SKILL.md#avoid-command-discovery-loops)

**Status:** Implemented

---

### REQ-AGENT-258: Herdr pane close protection

**Intent:** Pi does not close its own pane or interrupt another potentially active pane without the user's confirmation.

**Applies To:** Agent

**Acceptance Criteria:**

1. Pi refuses to close its own pane. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Splits --> <!-- @manual -->
2. Pi obtains user confirmation before closing a pane that may contain an active agent or process. <!-- @impl: preseed/agents/pi/skills/herdr/SKILL.md::Splits --> <!-- @manual: In Herdr, ask Pi to close a pane running an agent or process and confirm it requests approval without closing the pane. -->

**Constraints:** Use the resolved topology and configured binary under [REQ-AGENT-174](#req-agent-174-pi-safely-controls-herdr-topology); stale-target recovery grants no new closure authority.

**Priority:** P2

**Dependencies:** [REQ-AGENT-174](#req-agent-174-pi-safely-controls-herdr-topology)

**Verification:** Manual: [Herdr pane close guidance](../../preseed/agents/pi/skills/herdr/SKILL.md#splits)

**Status:** Implemented

---

### REQ-AGENT-176: Malformed review launches receive actionable feedback

**Intent:** A malformed required reviewer or CI launch remains uncredited while telling the root exactly how to correct it.

**Applies To:** Agent

**Acceptance Criteria:**

1. A malformed required reviewer or CI subagent call remains uncredited without ending the active round. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::settleRound --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (reports malformed reviewer and CI launches once, then accepts corrected launches) -->
2. If a malformed call is allowed to run and returns successfully, Pi emits one visible rejection naming every mismatched launch-contract field. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchRejectionFollowUp --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (reports malformed reviewer and CI launches once, then accepts corrected launches) -->
3. Repeated settlement does not repeat feedback for the same rejected call. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::settleRound --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (reports malformed reviewer and CI launches once, then accepts corrected launches) -->
4. A corrected launch can complete the same round. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::settleRound --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (reports malformed reviewer and CI launches once, then accepts corrected launches) -->

**Constraints:** Malformed launches never earn reviewer or CI completion credit.

**Priority:** P1

**Dependencies:** [REQ-AGENT-177](#req-agent-177-canonical-reviewer-launch-evidence)

**Verification:** Automated: [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts)

**Status:** Implemented

---

### REQ-AGENT-177: Canonical reviewer launch evidence

**Intent:** Reviewer completion consumes only launch evidence that matches the active review contract.

**Applies To:** Agent

**Acceptance Criteria:**

1. Pi reviewer completion requires exactly one standalone `scope=diff`, one expected `review_range` or `review_base`, and one lane-specific `output_file` assignment; prefixed or suffixed lookalikes earn no credit. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-177: counts full-PR reviewers only with exact scope, base, and output contract) --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewerLaunchProblems --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-177: contradictory reviewer assignments cannot earn replayed completion credit) -->
2. A Pi reviewer launch without a complete authoritative review window earns no completion credit. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-176/REQ-AGENT-177: leaves reviewer launches uncredited without an authoritative window) -->
3. Claude reviewer completion requires an assistant-originated background call through the canonical runner using only emitted head and boundary environment assignments. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/enforce-review-spawn.sh::launches --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (rejects otherwise-complete rounds with noncanonical launch evidence) -->
4. The Claude launch earns credit only after successful receipt with exact PR, lane, and range-or-base assignments. <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/enforce-review-spawn.sh::launches --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (rejects otherwise-complete rounds with noncanonical launch evidence) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (does not reuse completed lane launches after the exact PR head advances) -->
5. Before execution, local Pi rejects a standard reviewer assigning a reserved report unless the launch uses the owning lane’s exact name, unique expected scope and base or range, and sole canonical output assignment. Read-only references are allowed. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-177: reserve report assignments without blocking read-only references) --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewerLaunchProblems --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-177/085: reject ambiguous scope and window assignments before reserving a reviewer) -->

**Constraints:** Reviewer launch evidence never substitutes values from outside the active review contract.

**Priority:** P1

**Dependencies:** [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch)

**Verification:** Automated: [pi-review-protocol.test.js](../../host/__tests__/pi-review-protocol.test.js), [enforce-review-spawn.test.js](../../host/__tests__/enforce-review-spawn.test.js), [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts)

**Status:** Implemented

---

### REQ-AGENT-156: Bounded lossless Pi prompt

**Intent:** Default and advanced Pi sessions retain Codeflare's behavioral and safety contract while Codeflare-controlled prompt content stays within 14,000 characters before provider invocation in an isolated working directory.

**Applies To:** User

**Acceptance Criteria:**

1. The archived migration fixture records the captured 32,416-character provider-boundary baseline and its base/tool, global instruction, visible skill catalog and framing components; it is historical evidence, not a current measurement. <!-- @impl: scripts/pi-prompt-contract.mjs::PI_PROMPT_BASELINE_CHARS --> <!-- @manual -->
2. Real Pi resource loading for public fallback and signed managed default and advanced projections produces at most 14,000 characters of controlled provider-boundary prompt in an isolated working directory. <!-- @impl: scripts/pi-prompt-contract.mjs::PI_PROMPT_MAX_CHARS --> <!-- @impl: scripts/verify-pi-prompt.mjs::verifyPiProjection --> <!-- @manual -->
3. Serialized registered-tool descriptions and parameter schemas are reported as a separate budget and never counted as prompt reduction. <!-- @impl: scripts/pi-prompt-contract.mjs::measurePiPromptBudget --> <!-- @impl: scripts/verify-pi-prompt.mjs::serializePiToolSchemas --> <!-- @manual -->
4. A repository-owned ledger maps each baseline controlled surface category—system, global instruction, skill catalog, and tool contract—to one owner and retained destination; no category may be removed without a destination or moved into tool schemas merely to satisfy the cap. <!-- @impl: scripts/pi-prompt-rule-ledger.json::entries --> <!-- @impl: scripts/pi-prompt-contract.mjs::validatePiPromptRuleLedger --> <!-- @manual -->
5. Each mode receives one owned system instruction, one owned global instruction, and one generated invocation policy instead of an eager skill index. <!-- @impl: scripts/agent-seed-core.mjs::finalizePiSkillDiscovery --> <!-- @impl: scripts/verify-pi-prompt.mjs::verifyPiProjection --> <!-- @manual -->
6. Ownership assigns prompt assembly, executable guards, compiler support and image fallback to Codeflare, and complete managed policy, invocation visibility, modes, signed projections, prompt verification and shared-path synchronization to codeflare-curation. <!-- @impl: scripts/pi-prompt-rule-ledger.json::ownership --> <!-- @impl: scripts/pi-prompt-contract.mjs::validatePiPromptRuleLedger --> <!-- @manual -->
7. Before signed publication, explicit checkpoint alignment matches the complete compiler-eligible canonical Claude/Pi inventory: source bytes, file modes, manifest mode metadata, additions/removals and historical retirements. <!-- @impl: scripts/pi-prompt-rule-ledger.json::ownership --> <!-- @manual: Record the exact source checkpoint, complete eligible manifest/byte/mode/retirement comparison, image exclusions, and protected exact-head codeflare-curation CI for both managed modes plus immutable publication evidence. -->

**Constraints:**

- Native SYSTEM/AGENTS instructions, progressive disclosure and invocation metadata; no custom skill executor/hand-maintained runtime registry, Pi fork/core patch, XML rewrite or staged-mode canary.
- Discovery uses existing capability/generated policy under [REQ-AGENT-095](#req-agent-095-compact-pi-skill-catalog); the original migration preserved the Constitution, eager Git/review/startup/resume safeguards, local-execution gates, Vault guidance and package catalogs.
- Cap excludes tool schemas/project context; includes owned system/global, winning visible catalog and isolated-working-directory text/framing.
- Project context: additive, byte-unaltered, separately reported.
- Policy retains original eligibility, false entries and skill files without descriptions; guards preserve replaced hard-policy boundaries.
- Shared fallback changes require curation-byte equality/protected verification; align new paths/native Impeccable source, preserving pins/runtime selections/signing history/tenant authorization/ownership guards.
- Forbidden context-mode/Pi npm paths stay image-owned, outside managed documents/retirements; retirements retain provenance and ordinary removals cannot enlarge the by-name backlog ([REQ-STOR-019](storage.md#req-stor-019-seeded-files-are-marked-and-retired-ones-are-removed)).
- CI owns builds/tests/installation/resource-loader integration/prompt verification; no automatic content sync/private reverse-sync.

**Priority:** P1

**Dependencies:** [REQ-AGENT-006](#req-agent-006-preseed-configs-generated-from-single-source-of-truth), [REQ-AGENT-007](#req-agent-007-multi-agent-adaptation-pipeline), [REQ-AGENT-147](#req-agent-147-signed-managed-agent-configuration-releases)

**Verification:** Manual: [Pi prompt and exposure measurement review](../../documentation/lanes/preseed.md#pi-prompt-and-exposure-measurement-review)

**Status:** Implemented

---

### REQ-AGENT-158: Bounded initial Pi tool exposure

**Intent:** Pi keeps its complete registered tool inventory while sending only a small bootstrap set to the provider at the start of each user turn; optional tool schemas become visible through Pi's native dynamic activation only when work requires them.

**Applies To:** Agent

**Acceptance Criteria:**

1. The first provider step of a normal Pi turn, with or without a UI, exposes only registered `read`, `bash`, `edit`, `write`, and `capability`, even when other tools register during startup. <!-- @impl: preseed/agents/pi/extensions/zz-tool-exposure-finalizer.ts::finalizeToolExposure --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::initialActiveTools --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-158 AC1+AC2: final filtering removes tools registered by an earlier before-agent handler) --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096: registered Pi tool discovery and activation) --> <!-- @impl: scripts/patch-rpiv-question-timeout.mjs::patchQuestionnaireTimeout --> <!-- @test: host/__tests__/pi-questionnaire-exposure.test.js (REQ-AGENT-158 AC1–4: a UI does not expose the questionnaire until explicit activation) -->
2. Eligible optional tools remain registered and searchable while inactive; adding any new optional tool, including one with a large schema, does not alter initial active-tool selection. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::searchCapabilities --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-158 AC1+AC2: keeps only bootstrap tools regardless of optional registrations) -->
3. Exact capability activation adds the requested eligible registered tool for the next model step without removing current tools; activating `subagent` also activates `get_subagent_result` and `steer_subagent` when registered. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::activationGroup --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::activateRegisteredTools --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-158 AC3: treats subagent and its controls as one additive activation group) -->
4. A new user prompt restores bootstrap exposure while tools activated inside the current agent loop remain available for their next provider step. <!-- @impl: preseed/agents/pi/extensions/zz-tool-exposure-finalizer.ts::finalizeToolExposure --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-096: registered Pi tool discovery and activation) -->
5. Provider-boundary diagnostics report registered and initially active tool names and serialized schemas separately, and real runtime measurement rejects an invalid initial active set without imposing a fixed tool-token threshold. <!-- @impl: scripts/measure-pi-runtime-context.mjs::main --> <!-- @impl: scripts/measure-pi-runtime-context.mjs::validateInitialToolExposure --> <!-- @impl: scripts/verify-pi-prompt.mjs::verifyPiProjection --> <!-- @manual -->
6. Regardless of Goal visibility, an enabled Plan exposes only its persisted allowed tools plus `plan_mode_question` and `plan_mode_complete`. A missing or malformed restored policy exposes only bootstrap tools. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::activePlanTools --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-152/158: preserves only the restored Plan allowlist and helpers even with Goal visibility set to always) --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-158: a malformed restored Plan policy keeps only bootstrap tools) -->
7. A child session also retains upstream-registered `ask_parent` and `notify_parent` protocol tools without granting ordinary tools absent from its allowlist. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::initialActiveTools --> <!-- @test: src/__tests__/lib/pi-capabilities.test.ts (REQ-AGENT-158: preserves registered child protocol without granting ordinary tools) -->

**Constraints:**

- The normal-turn bootstrap excludes workflow-specific exposure such as [managed Goal](#req-agent-293-managed-goal-alongside-todo-loop); that exception does not widen Plan’s allowlist.
- Registered tools, skills, native package discovery, explicit invocation, and context-mode's explicit enablement remain available.
- Use Pi's native `getAllTools`, `getActiveTools`, `setActiveTools`, additive tool-result availability, and `tool_call` blocking contracts; do not add a router, Pi fork, or XML rewrite.
- Any package-source transform must be exact-version, image-owned, idempotent, and required by a focused compatibility contract.
- Codeflare-curation owns complete managed extension bytes and mode membership; Codeflare owns the independent embedded fallback and image/runtime inputs.
- Tool-schema sizes are diagnostic.
- Existing controlled-prompt limits remain owned by [REQ-AGENT-156](#req-agent-156-bounded-lossless-pi-prompt).

**Priority:** P1

**Dependencies:** [REQ-AGENT-076](#req-agent-076-pi-context-mode-enablement-and-tool-extension-defaults), [REQ-AGENT-096](#req-agent-096-registered-pi-tool-discovery-and-on-demand-activation), [REQ-AGENT-152](#req-agent-152-native-plan-mode-workflow-in-pi-sessions), [REQ-AGENT-156](#req-agent-156-bounded-lossless-pi-prompt)

**Verification:** Automated: [pi-capabilities.test.ts](../../src/__tests__/lib/pi-capabilities.test.ts), [pi-questionnaire-exposure.test.js](../../host/__tests__/pi-questionnaire-exposure.test.js); Manual: [Pi prompt and exposure measurement review](../../documentation/lanes/preseed.md#pi-prompt-and-exposure-measurement-review)

**Status:** Implemented

---

### REQ-AGENT-159: Active subagent resume guard

**Intent:** Pi rejects resume attempts that would mutate an active retained subagent while preserving upstream behavior for resumable or unknown records and forcing compatibility review when the guarded package changes.

**Applies To:** Agent

**Acceptance Criteria:**

1. Resume attempts for queued or running retained subagents are rejected before their state can be mutated. <!-- @impl: preseed/agents/pi/extensions/subagent-resume-guard.ts::subagentResumeGuard --> <!-- @test: src/__tests__/lib/pi-subagent-resume-guard.test.ts (REQ-AGENT-159: active subagent resume guard) -->
2. The generic guard leaves settled and unknown records to upstream resume and not-found handling, subject to the [active round’s protected IDs](#req-agent-080-unified-pi-pr-boundary-launch-plan). <!-- @impl: preseed/agents/pi/extensions/subagent-resume-guard.ts::subagentResumeBlockReason --> <!-- @test: src/__tests__/lib/pi-subagent-resume-guard.test.ts (allows upstream resume handling for %s records) --> <!-- @test: src/__tests__/lib/pi-subagent-resume-guard.test.ts (allows upstream not-found handling for an unknown record) -->

**Constraints:**

- The guard uses the reviewed public `getSubagentsService()` accessor without package-source changes.
- Dependency upgrades require behavioral compatibility evidence for the managed status-only resume boundary, not version-string assertions.
- Subagent max-turn and turn-loop behavior remain unchanged.

**Priority:** P1

**Dependencies:** [REQ-AGENT-096](#req-agent-096-registered-pi-tool-discovery-and-on-demand-activation), [REQ-AGENT-158](#req-agent-158-bounded-initial-pi-tool-exposure)

**Verification:** Automated: [pi-subagent-resume-guard.test.ts](../../src/__tests__/lib/pi-subagent-resume-guard.test.ts)

**Status:** Implemented

---

### REQ-AGENT-163: Impeccable browser-question idle lifecycle

**Intent:** The image-owned Impeccable decision runtime preserves an unanswered user choice across brief page suspension without mistaking the wait for abandonment.

**Applies To:** Agent

**Acceptance Criteria:**

1. A wait client treats a live question page as open throughout the configured positive idle grace and reports the still-unanswered wait without inventing a choice. <!-- @impl: scripts/patch-impeccable-engine.py::patch_engine --> <!-- @test: scripts/ci/impeccable-engine.py (verify_engine) --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->
2. A wait client reports page closure only after the configured idle grace expires. <!-- @impl: scripts/patch-impeccable-engine.py::patch_engine --> <!-- @test: scripts/ci/impeccable-engine.py (verify_engine) --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->

**Constraints:** Waiting, page closure, and server failure remain distinct outcomes; none is treated as a user decision.

**Priority:** P2

**Dependencies:** [REQ-AGENT-134](#req-agent-134-managed-design-skill-suite)

**Verification:** Automated: [impeccable-engine-source.py](../../scripts/ci/impeccable-engine-source.py), [impeccable-engine.py](../../scripts/ci/impeccable-engine.py)

**Status:** Implemented

---

### REQ-AGENT-165: Impeccable next-hand delivery lifecycle

**Intent:** A retained Impeccable question accepts only valid next hands and keeps closure detection stable across the bounded delivery-to-claim transition.

**Applies To:** Agent

**Acceptance Criteria:**

1. A next-hand update rejects a payload without a non-empty options array before creating pending delivery state. <!-- @manual -->
2. A valid next hand is recorded and its delivery copy is attempted for the retained question session. Copy errors are not propagated, so accepted updates do not guarantee a readable pending file. <!-- @manual -->
3. A pending unclaimed delivery suppresses closed-page detection while it is less than 10,000 ms old. <!-- @manual -->
4. A delivery at or beyond 10,000 ms no longer suppresses closure on its own. <!-- @manual -->
5. A successful page claim preserves closed-page suppression for less than 10,000 ms from the claim. <!-- @manual -->
6. A claim at or beyond 10,000 ms cannot extend or renew closed-page suppression. <!-- @manual -->

**Constraints:** Claude and Pi carry byte-identical question-server behavior.

**Priority:** P2

**Dependencies:** [REQ-AGENT-163](#req-agent-163-impeccable-browser-question-idle-lifecycle)

**Verification:** Manual: [Impeccable next hand source review](../../documentation/lanes/preseed.md#impeccable-next-hand-source-review)

**Status:** Implemented

---

### REQ-AGENT-164: Impeccable raster scan traversal

**Intent:** Impeccable discovers raster source assets without escaping the requested directory boundary or failing on filesystem links.

**Applies To:** Agent

**Acceptance Criteria:**

1. Scan mode recursively audits PNG, JPEG, and WebP files in ordinary directories beneath each explicit target. [Native traversal and raster selection](https://github.com/pbakaus/impeccable/blob/f29cd24fdecfa5612e35e34c1c868d4a3fca930c/crates/context/src/embed_prompt.rs#L163-L184). <!-- @manual --> <!-- @test: scripts/ci/impeccable-engine.py (verify_scan) --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->
2. Scan mode excludes nested hidden directories and installed dependency directories. [Native directory exclusions](https://github.com/pbakaus/impeccable/blob/f29cd24fdecfa5612e35e34c1c868d4a3fca930c/crates/context/src/embed_prompt.rs#L163-L179). <!-- @manual --> <!-- @test: scripts/ci/impeccable-engine.py (verify_scan) --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->
3. Scan mode never follows a nested symbolic link, including broken and cyclic links. <!-- @impl: scripts/patch-impeccable-engine.py::patch_engine --> <!-- @test: scripts/ci/impeccable-engine.py (verify_scan) --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->
4. An explicit symbolic-link target is rejected instead of producing an unaudited clean result. <!-- @impl: scripts/patch-impeccable-engine.py::patch_engine --> <!-- @test: scripts/ci/impeccable-engine.py (verify_scan) --> <!-- @test: scripts/ci/impeccable-engine-source.py (verify_probe) -->

**Constraints:** Scan mode never follows a symbolic link.

**Priority:** P2

**Dependencies:** [REQ-AGENT-134](#req-agent-134-managed-design-skill-suite)

**Verification:** Automated: [impeccable-engine-source.py](../../scripts/ci/impeccable-engine-source.py), [impeccable-engine.py](../../scripts/ci/impeccable-engine.py); Manual: [Impeccable native acceptance](../../documentation/lanes/preseed.md#impeccable-native-acceptance)

**Status:** Implemented

---

### REQ-AGENT-166: Impeccable raster prompt recovery

**Intent:** Impeccable recognizes recoverable generation intent stored in supported raster metadata or an adjacent sidecar.

**Applies To:** Agent

**Acceptance Criteria:**

1. Supported embedded PNG or JPEG prompt metadata prevents that raster from being reported as missing. <!-- @manual -->
2. A valid adjacent JSON sidecar prompt prevents its raster from being reported as missing. <!-- @manual -->

**Constraints:** Prompt recovery is read-only during scan mode.

**Priority:** P2

**Dependencies:** [REQ-AGENT-164](#req-agent-164-impeccable-raster-scan-traversal)

**Verification:** Manual: [Impeccable native acceptance](../../documentation/lanes/preseed.md#impeccable-native-acceptance)

**Status:** Implemented

---

### REQ-AGENT-167: Impeccable raster scan result contract

**Intent:** Impeccable distinguishes incomplete raster provenance from an invalid scan request through stable observable results.

**Applies To:** Agent

**Acceptance Criteria:**

1. Scan mode reports each raster without recoverable prompt metadata and exits with status 3 when any are missing. <!-- @manual -->
2. An invalid target fails explicitly with status 1. <!-- @manual -->

**Constraints:** Claude and Pi carry byte-identical prompt-metadata audit behavior.

**Priority:** P2

**Dependencies:** [REQ-AGENT-164](#req-agent-164-impeccable-raster-scan-traversal), [REQ-AGENT-166](#req-agent-166-impeccable-raster-prompt-recovery)

**Verification:** Manual: [Impeccable native acceptance](../../documentation/lanes/preseed.md#impeccable-native-acceptance)

**Status:** Implemented

---

### REQ-AGENT-157: Managed local-check delivery policy

**Intent:** Pi and Claude expose bounded read-only local checks only through the managed wrapper while keeping detailed operation guidance lazy.

**Applies To:** Agent

**Acceptance Criteria:**

1. Each supported skill-capable runtime receives one managed safe-check skill and wrapper in both modes. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
2. Claude's permanently loaded safe-check rule remains below 400 characters. <!-- @impl: scripts/agent-seed-core.mjs::MAX_CLAUDE_SAFE_CHECK_POLICY_CHARS=400 --> <!-- @manual -->
3. Canonical operational guidance reaches each lazy skill projection. <!-- @impl: scripts/agent-seed-core.mjs::adaptSkillContent --> <!-- @manual -->
4. Pi keeps the safe-check skill explicitly invocable without duplicating it in the native catalog. <!-- @impl: scripts/agent-seed-core.mjs::finalizePiSkillDiscovery --> <!-- @manual -->
5. Queries for supported local check modes recommend the safe-check skill in both Pi modes. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::searchCapabilities --> <!-- @test: host/__tests__/agent-seed-core.test.js (REQ-AGENT-095: routes the selected Pi inventory without exposing explicit-only workflows) --> <!-- @impl: preseed/agents/claude/skills/safe-local-checks/SKILL.md::Safe local checks -->

**Constraints:**

- Managed checks remain supplemental; CI owns builds, tests, type checks, dependency analysis, installs, servers, and authoritative verification.
- The bypass sentinel remains user-only and consume-on-use.

**Priority:** P1

**Dependencies:** [REQ-AGENT-052](#req-agent-052-pi-commit-attribution-and-local-build-hook-hardening)

**Verification:** Automated: [agent-seed-core.test.js](../../host/__tests__/agent-seed-core.test.js); Manual: [Managed workflow and policy inspection](../../documentation/lanes/preseed.md#managed-workflow-and-policy-inspection)

**Status:** Implemented

---

### REQ-AGENT-151: Bounded managed-release streaming

**Intent:** Managed-release validation and application remain memory-bounded without changing signed document bytes.

**Applies To:** Admin

**Acceptance Criteria:**

1. Validation returns a bounded release index without document content. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-151 AC1+AC3+AC4: retains bounded metadata and streams identical documents) -->
2. Validation aborts release expansion beyond the shared byte limit. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-151 AC2: aborts gzip expansion at the shared expanded-byte limit) -->
3. Successful validation streams byte-identical document payloads. <!-- @impl: src/lib/remote-curation.ts::streamManagedReleaseDocuments --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-151 AC1+AC3+AC4: retains bounded metadata and streams identical documents) -->
4. Streaming keeps at most six document deliveries in flight. <!-- @impl: src/lib/remote-curation.ts::streamManagedReleaseDocuments --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-151 AC4+AC5: caps pending callbacks and resumes after one settles) -->
5. At capacity, streaming admits the next document only after an in-flight delivery settles. <!-- @impl: src/lib/remote-curation.ts::streamManagedReleaseDocuments --> <!-- @test: src/__tests__/lib/remote-curation.test.ts (REQ-AGENT-151 AC4+AC5: caps pending callbacks and resumes after one settles) -->

**Constraints:**

- Validation completes before user-bucket mutation begins.
- The parser never constructs a complete document-body array.

**Priority:** P1

**Dependencies:** [REQ-AGENT-147](#req-agent-147-signed-managed-agent-configuration-releases), [REQ-AGENT-150](#req-agent-150-independent-managed-release-activation-validation)

**Verification:** Automated: [remote-curation.test.ts](../../src/__tests__/lib/remote-curation.test.ts)

**Status:** Implemented

---


### REQ-AGENT-168: Review boundary classification

**Intent:** Review ingress distinguishes automatic delivery, clone consent, and inert ordinary activity before any authoritative PR lookup.

**Applies To:** User

**Acceptance Criteria:**

1. Executable `git push`, `gh pr create`, and `gh pr reopen` commands are automatic delivery boundaries. Pi also recognizes verified REST creation under [REQ-AGENT-036 AC1](#req-agent-036-pr-boundary-review-trigger-conditions). Reopen uses the existing `pr-create` CI event because both commands expose an opened PR at its exact head. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/boundary-classifier.cjs::boundaryOf --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (automatically emits review and CI launch instructions after push, PR creation, and PR reopen) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (qualifies gh api %s %s only with exact creation evidence (%s)) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (uses only matching REST creation receipts in Enterprise (%s, %s)) --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::createdRestPrTarget --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (does not launch local Review for unattributed REST evidence: %s) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (does not stage remote Review for unattributed REST evidence: %s) -->
2. Executable `git clone` and `gh repo clone` commands are consent boundaries keyed to each normalized target. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::recordCloneTargetState --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/boundary-classifier.cjs::boundaryOf --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (resolves a successful clone destination before repository lookup) -->
3. Executable branch switch, branch checkout, PR checkout, and pull commands are non-delivery consent candidates. A successful executable `git merge` or `gh pr merge` is also a non-delivery candidate only when it changes the active checkout or full `HEAD`. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::isReviewMergeCommand --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/boundary-classifier.cjs::isReviewMergeCommand --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (asks only when a successful PR merge changes checkout identity into an unacknowledged open PR) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (asks only after a PR merge changes checkout identity into an unacknowledged open PR) -->
4. All other Git and GitHub commands are inert for review ingress. A SHA-pinned REST merge alone cannot prompt, launch review or push. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/boundary-classifier.cjs::boundaryOf --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (asks on non-delivery exposures but keeps inert commands silent) -->
5. Inert activity creates no recovery state except the in-session, SHA-pinned promotion merge receipt retained solely as evidence for [REQ-AGENT-171 AC5](#req-agent-171-user-scoped-review-completion-and-common-consent). <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (clears stopped work without a recovery message or marker) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (clears stopped or failed work without missing-work output) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (promotion timeout includes CI only for a matching reviewed merge into the checked-out head) -->

**Constraints:**

- PreTool mutation blocking remains independent from Stop and post-tool ingress.
- Pi does not offer merge consent when the same tool call ends in a REST PR creation with an unattributable result. <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (keeps a merge followed by an unattributable REST creation result inert in Pi) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-063](#req-agent-063-pr-boundary-candidate-detection)

**Verification:** Automated: [enforce-review-spawn.test.js](../../host/__tests__/enforce-review-spawn.test.js), [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [operator-review-remote.test.ts](../../src/__tests__/lib/operator-review-remote.test.ts)

**Status:** Implemented

---

### REQ-AGENT-169: Clone consent lifecycle

**Intent:** Clone consent applies only to the eligible unacknowledged checkout produced by that clone target.

**Applies To:** User

**Acceptance Criteria:**

1. Consent appears only when the produced checkout exposes an eligible unacknowledged exact PR head. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::invocationRepo --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (REQ-AGENT-169: clone selection uses the produced checkout outside and inside another repository: %s) --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (REQ-AGENT-169 AC1: uncertain cd cannot select a same-name clone checkout in the original directory) --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (REQ-AGENT-169 / REQ-OPERATOR-053 AC3: remote-selected clone consent) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (resolves a successful clone destination before repository lookup) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (fails closed for child sessions, GitHub outages, closed PRs, and detached HEAD) -->
2. Cancelling consent repeats the choice without launching or acknowledging. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (repeats after cancellation and stays silent after marking complete) -->
3. Choosing `Mark review complete` revalidates and writes the user-scoped exact marker. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (repeats after cancellation and stays silent after marking complete) --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (REQ-AGENT-055 AC2: rejects $choice after $change during $phase) -->
4. Choosing `Launch review` starts a fresh contextual reviewer plan without CI for consent-only exposure, while retaining any existing CI requirement from a matching delivery. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector --> <!-- @impl: preseed/agents/pi/extensions/operator-review-remote.ts::registerOperatorReviewRemote --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (REQ-AGENT-169 / REQ-OPERATOR-053 AC3: remote-selected clone consent) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (keeps consent and omits CI for a non-delivery exposure) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (REQ-AGENT-170 AC1: keeps pending delivery CI when later consent admits a previously $initial clone, resume=$resume) -->

**Constraints:** Automatic delivery never prompts.

**Priority:** P1

**Dependencies:** [REQ-AGENT-121](#req-agent-121-checked-out-branch-boundary-synchronization), [REQ-AGENT-168](#req-agent-168-review-boundary-classification)

**Verification:** Automated: [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js), [operator-review-remote.test.ts](../../src/__tests__/lib/operator-review-remote.test.ts), [operator-review-selector.test.ts](../../src/__tests__/lib/operator-review-selector.test.ts), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts)

**Status:** Implemented

---

### REQ-AGENT-170: Joint review and CI triage

**Intent:** Review acknowledgement consumes only correlated reviewer evidence and, when required, correlated exact-head CI evidence through one visible joint triage.

**Applies To:** Agent

**Acceptance Criteria:**

1. Triage waits for every required reviewer and, when [monitoring is required](#req-agent-080-unified-pi-pr-boundary-launch-plan), terminal success, failure, or timeout from the exact monitor for the same repository, PR, and head. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @impl: preseed/agents/pi/extensions/operator-review-remote.ts::registerOperatorReviewRemote --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (treats every exact-head CI result as terminal and writes completion before FIX) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (writes marker immediately before separate Remediation reminder after terminal triage) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (requires delivery CI after a same-head clone round is %s) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (preserves delivery CI through pending reconciliation and resume from a %s clone) --> <!-- @test: src/__tests__/lib/operator-review-selector.test.ts (REQ-AGENT-170 AC1: keeps the child checkout through %s delivery CI and FIX while cwd stays in its Git parent) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (REQ-AGENT-170 AC1: keeps pending delivery CI when later consent admits a previously $initial clone, resume=$resume) --> <!-- @test: src/__tests__/lib/operator-review-remote.test.ts (REQ-AGENT-170 AC1: does not inherit pending CI across a different $field) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (REQ-AGENT-170 AC1: requires structured successful background CI launch and its exact terminal identity) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-098/170: generic CI completion waits for the exact merge-conflict verdict, then releases one FIX) -->
2. Local Pi includes a visible exact-head CI row only when CI is required, deriving it from the monitor result. Claude retains its own CI row contract. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (treats every exact-head CI result as terminal and writes completion before FIX) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (requires exact CI failure and timeout rows and accepts directive formatting) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-080: chooses the boundary launch from exact hosted CI evidence) -->
3. Triage makes no mutation and ends before acknowledgement delivers Remediation. A material evidence gap keeps acknowledgement and Remediation on hold. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: mixed submission and an intervening dirty checkout cannot authorize FIX even after restoration) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: a clean checkout change after submission prevents FIX) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: Git verifies the exact clean branch and commit before FIX) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: triage preserves an earlier continuation draft without authorizing FIX early) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (REQ-AGENT-170 AC3: a material evidence gap pauses Claude review without completion or FIX) --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful push) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (automatically emits review and CI launch instructions after push, PR creation, and PR reopen) -->
4. Every Pi review plan emits each lane's exact scope, range or base, and deterministic temporary output-path assignments as standalone copy-ready lines, with no punctuation or Markdown added to assignment values. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::reviewerPromptContract --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (emits copy-ready standalone reviewer assignment contracts without punctuation) -->
5. A clean local Pi round accepts an empty findings list. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (treats every exact-head CI result as terminal and writes completion before FIX) -->
6. Local Pi renders accepted structured triage once in Code and Vibe. In Vibe it appears live and remains visible after reconnect. <!-- @test: scripts/ci/smoke-pi-web-host-handoff.mjs (qualify) --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebReviewTriage --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (rejects premature and stale submissions without table or FIX, then uses only accepted decisions once) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyVisibleReviewTriage) --> <!-- @test: preseed/agents/pi/test/review-triage-render.test.mjs (renders one readable triage in the native Code transcript) -->
7. Local Review passes only decisions marked `fix` to Remediation, after saving its exact-head completion marker. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::fixFollowUp --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (rejects premature and stale submissions without table or FIX, then uses only accepted decisions once) -->

**Constraints:** The plans require independent, proportionate judgments; defer valid low-impact findings when correction does not justify another round.

- Reviewer and CI execution remain independent and concurrent.
- Local Pi reviewer eligibility and timeout recovery follow [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation). CI monitoring keeps its own deadline.
- Generic completion, turn exhaustion or a stop settles the CI attempt without supplying a verdict. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: replace consumed CI turn exhaustion once) -->
- An already emitted verdict remains valid after a stop only for the exact monitor, repository, PR, and head. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-098: credits only positive CI evidence (%s)) -->
- Only a successfully completed monitor can report a Bash command timeout as a verdict; an inference stall supplies none. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::reviewTranscriptFacts --> <!-- @test: src/__tests__/lib/review-helpers.test.ts (REQ-AGENT-098: credits only positive CI evidence (%s)) -->
- The triage tool stays available when the owning root round opens and across its later runs, not in child sessions or exclusive tool modes. <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::registerInitialToolFilter --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170/214: the finalizer exposes triage only in the owning root round) --> <!-- @impl: preseed/agents/pi/extensions/capability-helpers.ts::exposeReviewTriageInCurrentRun --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: a review opened during a run can submit triage without a second run start) -->

**Priority:** P1

**Dependencies:** [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation), [REQ-AGENT-068](#req-agent-068-independent-pi-ci-monitoring), [REQ-AGENT-071](#req-agent-071-pr-boundary-review-agent-dispatch), [REQ-AGENT-177](#req-agent-177-canonical-reviewer-launch-evidence)

**Verification:** Automated: [enforce-review-spawn.test.js](../../host/__tests__/enforce-review-spawn.test.js), [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js), [operator-review-remote.test.ts](../../src/__tests__/lib/operator-review-remote.test.ts), [operator-review-selector.test.ts](../../src/__tests__/lib/operator-review-selector.test.ts), [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [review-helpers.test.ts](../../src/__tests__/lib/review-helpers.test.ts), [Native review protocol](../../host/__tests__/pi-review-protocol.test.js), [Vibe transcript](../../scripts/ci/smoke-pi-web-system-rows.mjs), [Code transcript](../../preseed/agents/pi/test/review-triage-render.test.mjs)

**Status:** Implemented

---

### REQ-AGENT-214: Premature review triage correction

**Intent:** Local Pi must not acknowledge review before all required evidence and accepted triage are present.

**Applies To:** Agent

**Acceptance Criteria:**

1. A local submission is rejected before all required reviewer and CI results are terminal or when the authoritative PR head does not match. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (rejects premature and stale submissions without table or FIX, then uses only accepted decisions once) -->
2. A completed tool-free turn with all required evidence but no accepted submission receives one agent-only reminder. The joint triage report remains visible. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (reminds once when a completed tool-free turn omits submission, even with a Markdown table) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170/214: triage reminder stays hidden and a clean intervening tool turn needs no resubmission) -->
3. An omitted or rejected submission does not write completion or deliver Remediation. Model-authored Markdown is not a submission. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (reminds once when a completed tool-free turn omits submission, even with a Markdown table) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (rejects premature and stale submissions without table or FIX, then uses only accepted decisions once) -->
4. A later valid submission completes the same active round. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (reminds once when a completed tool-free turn omits submission, even with a Markdown table) -->
5. An interrupted submission that did not publish can be submitted again without acknowledging the interrupted attempt. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (allows retry after an interrupted submission without publishing or acknowledging it) -->
6. Pi visibly supersedes an invalidated triage report before accepting a replacement, or when closing a stale round. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: mixed submission and an intervening dirty checkout cannot authorize FIX even after restoration) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-171: terminal identity drift before marker write withholds FIX and completion) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-214: a consented switch visibly supersedes the prior published triage before launching) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX (%s)) -->

**Constraints:** No timer, Markdown fallback, or durable partial round is introduced. The [exact-delivery exception](#req-agent-244-exact-round-review-completion) retains no review progress.

**Priority:** P1

**Dependencies:** [REQ-AGENT-170](#req-agent-170-joint-review-and-ci-triage)

**Verification:** Automated: [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts)

**Status:** Implemented

---

### REQ-AGENT-171: User-scoped review completion and common consent

**Intent:** Eligible delivery boundaries launch review automatically. Other eligible exposures without completion offer a choice. Unanswered Pi review prompts default to launch in both Code and Vibe.

**Applies To:** User

**Acceptance Criteria:**

1. Supported checkout exposures resolve only the active branch's exact open protected-base PR head; valid markers stay silent, matching delivery emits one plan, and ordinary misses offer mark-or-launch consent. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful push) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful PR creation without requiring UI) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (automatically emits the exact review plan after successful PR reopen without requiring UI) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (automatically emits review and CI launch instructions after push, PR creation, and PR reopen) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (keeps unrelated PR reopen delivery inert) --> <!-- @test: host/__tests__/git-push-review-reminder.test.js (rejects delivery commands targeting another branch, PR, or repository) -->
2. Cancellation and abort select neither action and write no completion; marking revalidates and writes exact identity, while launch uses contextual scope, starts reviewers together, and adds CI only for eligible delivery context. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (repeats after cancellation and stays silent after marking complete) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (launches current contextual reviewers and CI and suppresses dialogs while active) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (acknowledges a valid zero-lane delta and emits only independent CI) --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyReviewConsentExpiry) -->
3. Inert, failed, detached, unsynchronized, child-session, non-SDD, or lookup-failed activity writes no marker and launches nothing. <!-- @impl: preseed/agents/pi/extensions/review-helpers.ts::classifyReviewBoundaryCommand --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::currentReview --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/boundary-classifier.cjs::boundaryOf --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (fails closed for child sessions, GitHub outages, and unrelated pushes) -->
4. A matching blocked local Pi delivery offers only Launch review. Consent starts required CI only for a verified delivery. Pinned recovery verifies the same PR identity and live checkout after consent and again if the final `develop` refresh applies. Losing only destination attribution preserves consented Review without inherited CI. Legacy REST records without verifiable delivery identity fall back to ordinary consent without inherited CI. <!-- @test: src/__tests__/lib/review-enforcement.test.ts (checks consented recovery %s: %s) --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (binds outage recovery to the delivery target (%s)) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (does not inherit delivery CI from a legacy REST outage record) -->
5. After five minutes without an answer in Code or Vibe, Pi revalidates the session, exact clean checkout and PR before launching review, never marking completion. Only verified delivery or a reviewed, SHA-pinned promotion inherits CI. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::selectReview --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::REVIEW_CONSENT_TIMEOUT_MS = 300_000 --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-171 AC5: only unanswered consent launches automatically at five minutes (%s)) --> <!-- @impl: image/pi-web/prepare-client.mjs::dialogServicePatched --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (verifyReviewConsentExpiry) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (expiry defaults to review and only verified delivery inherits CI) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (promotion timeout includes CI only for a matching reviewed merge into the checked-out head) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (automatic recovery binds the original push destination and converged PR) -->

**Constraints:**

- GitHub identity resolution fails closed; root alone applies the user's choice or launches from a delivery plan.
- Cancel, abort, checkout alone and monitor recovery never request a push.
- Automatic push recovery requires the original GitHub destination to match the current push target and verified PR head repository; ambiguous attribution remains consent-only.
- After bounded head retries, recovery requires the same PR, base and branch to converge on the expected full SHA.

**Priority:** P1

**Dependencies:** [REQ-AGENT-040](#req-agent-040-pr-boundary-lane-classification-and-agent-dispatch), [REQ-AGENT-068](#req-agent-068-independent-pi-ci-monitoring), [REQ-AGENT-244](#req-agent-244-exact-round-review-completion)

**Verification:** Automated: [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [git-push-review-reminder.test.js](../../host/__tests__/git-push-review-reminder.test.js)

**Status:** Implemented

---

### REQ-AGENT-244: Exact-round review completion

**Intent:** Review completion follows the user across checkouts, but partial and interrupted rounds carry no review authority.

**Applies To:** Agent

**Acceptance Criteria:**

1. Exact-round deduplication is live-only. Later exposures start fresh without partial progress or old follow-ups. If an exact monitor ends without a verdict, only its delivery identity may survive, to require CI again. <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: reopening after a missing verdict retains exact-head CI) --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (clears stopped work without a recovery message or marker) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (clears stopped or failed work without missing-work output) -->
2. In local Review, after accepted triage and terminal evidence from required reviewers and, when required, exact-head CI, save and verify the exact-round marker immediately before Remediation. Drift, missing triage, or marker write or verification failure withholds acknowledgement and Remediation. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (delivers review and FIX through native completion) --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (treats every exact-head CI result as terminal and writes completion before FIX) --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (writes marker immediately before separate Remediation reminder after terminal triage) --> <!-- @impl: preseed/agents/pi/extensions/operator-review-selector.ts::registerOperatorReviewSelector --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-244: unrelated PR creation cannot suppress the active exact-head FIX) --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/enforce-review-spawn.sh::VERIFY --> <!-- @test: host/__tests__/enforce-review-spawn.test.js (REQ-AGENT-244 AC2: does not acknowledge a different PR during Claude Stop) -->
3. Pi and Claude use the same host-aware exact marker identity, 30-day expiry, and ten-marker repository-and-branch retention. Only root owns the marker. <!-- @impl: preseed/agents/pi/extensions/review-completion-state.ts::writeCompletion --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/review-completion-state.mjs::writeCompletion --> <!-- @test: src/__tests__/lib/review-completion-state.test.ts (user-scoped review completion state) --> <!-- @test: host/__tests__/review-completion-state.test.js (Claude review completion helper parity) -->
4. No executable review source reads, migrates, deletes, or writes legacy `.git/sdd-review-*` state. Linked worktrees and separate clones use the user-scoped marker root instead. <!-- @test: host/__tests__/enforce-review-spawn.test.js (REQ-AGENT-244 AC4: a separate clone honors the same user-scoped completion) --> <!-- @impl: preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/review-completion-state.mjs::completionPath --> <!-- @impl: preseed/agents/pi/extensions/review-completion-state.ts::completionPath --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (supports linked worktrees and writes outside clone-local Git metadata) --> <!-- @test: host/__tests__/run-review-lane.test.js (never reads clone-local legacy acknowledgement state) -->
5. Clean read-only turns preserve published Pi triage but cannot release Remediation, even after verification recovers. A failed checkout check visibly invalidates it. A later completed tool-free boundary revalidates the exact PR and clean checkout, then saves completion before issuing Remediation once. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (REQ-AGENT-244: offers FIX on the next native turn without waiting for settlement (prior continuation=%s)) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170/214: triage reminder stays hidden and a clean intervening tool turn needs no resubmission) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-170: mixed submission and an intervening dirty checkout cannot authorize FIX even after restoration) --> <!-- @test: host/__tests__/pi-review-protocol.test.js (REQ-AGENT-244: a read-only turn cannot release FIX after transient verification failure) -->

6. Local Pi retries transient Remediation verification failures. Persistent lookup or marker failure reports the reason and withholds Remediation. Settlement can retry only while the same boundary remains eligible. After an intervening tool turn, a fresh completed tool-free boundary is required. Changed or ineligible identity reports the reason and discards the round. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement --> <!-- @test: src/__tests__/lib/review-enforcement.test.ts (stamps completion only after terminal evidence and canonical triage, then emits FIX) -->

**Notes:** The existing [replacement-container marker acceptance](../../documentation/lanes/storage-and-sync.md#req-stor-027-integration-replacement-container-marker-acceptance) checks actual R2 restoration separately from local marker/filter tests. An unexecuted round trip is not a missing implementation or a passing deployment receipt.

**Constraints:**

- GitHub identity resolution fails closed.
- An unrelated ineligible Git action cannot prevent the active local round from settling or grant that action review authority.
- Marker synchronization is best effort after local acknowledgement and cannot create a false completion.
- Root alone may triage, mutate, and stamp completion.
- Both runtimes use the same ancestor selection under [REQ-AGENT-122](#req-agent-122-per-pr-review-checkpoints), deterministic reviewer outputs under [REQ-AGENT-177](#req-agent-177-canonical-reviewer-launch-evidence), and exact-head CI correlation and triage shape under [REQ-AGENT-170](#req-agent-170-joint-review-and-ci-triage).

**Priority:** P1

**Dependencies:** [REQ-AGENT-053](#req-agent-053-pi-native-review-result-correlation), [REQ-AGENT-170](#req-agent-170-joint-review-and-ci-triage)

**Verification:** Automated: [review-enforcement.test.ts](../../src/__tests__/lib/review-enforcement.test.ts), [enforce-review-spawn.test.js](../../host/__tests__/enforce-review-spawn.test.js), [review-completion-state.test.ts](../../src/__tests__/lib/review-completion-state.test.ts), [review-completion-state.test.js](../../host/__tests__/review-completion-state.test.js), [run-review-lane.test.js](../../host/__tests__/run-review-lane.test.js)

**Status:** Implemented

---

### REQ-AGENT-213: Dashboard full recreation recovery

**Intent:** Users can invoke the existing full recreation operation directly from failed-upgrade recovery.

**Applies To:** User

**Acceptance Criteria:**

1. A separate Recreate icon action appears whenever the dashboard displays `RETRY UPGRADE` and is absent outside that state. <!-- @impl: web-ui/src/styles/dashboard.css::.dashboard-new-session-btn:not(.dashboard-recovery-btn) = text-transform: uppercase --> <!-- @test: scripts/ci/smoke-pi-web-system-rows.mjs (checkLaunchLabels) --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-213: hides Recreate backup outside Retry upgrade state (%s)) -->
2. Selecting the backup invokes full recreation rather than retry or session creation. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-213: recovery backup uses the existing full Recreate operation without retry or session creation) -->
3. Successful recreation reports the returned completion counts. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-213: recovery backup uses the existing full Recreate operation without retry or session creation) -->
4. Active updates exclude overlapping operations. <!-- @impl: web-ui/src/stores/session.ts::runPreseedUpdate --> <!-- @test: web-ui/src/__tests__/stores/session.test.ts (REQ-STOR-037 AC1: blocks a second managed seed action within one page) -->
5. The backup remains hidden during active updates and returns after settlement when recovery is still needed. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-213: recovery hides during an update and returns after settlement) -->
6. Failed recreation displays the error and leaves explicit recovery available. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-213: recovery backup exposes Recreate failure and allows another explicit attempt) -->
7. Clearing a migration halt does not transfer keyboard focus from Retry migration to Recreate. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @test: web-ui/src/__tests__/components/Dashboard.test.tsx (REQ-AGENT-213: clearing a halt does not transfer focus to seed recreation) -->

**Constraints:**

- Successful recreation does not replace authoritative applied-status reconciliation.
- Existing server admission remains unchanged.

**Priority:** P1

**Dependencies:** [REQ-AGENT-049](#req-agent-049-auto-upgrade-preseed-on-release), [REQ-STOR-037](storage.md#req-stor-037-page-local-managed-seed-action-coordination)

**Verification:** Automated: [Dashboard.test.tsx](../../web-ui/src/__tests__/components/Dashboard.test.tsx), [session.test.ts](../../web-ui/src/__tests__/stores/session.test.ts)

**Status:** Implemented

---

### REQ-AGENT-216: Quiet Pi Subagent Defaults

**Intent:** Workspace startup reduces unsolicited Pi subagent messages without discarding preferences or hiding actionable outcomes.

**Applies To:** User

**Acceptance Criteria:**

1. Every startup writes `midRunUpdates: false` to the global Pi Subagents configuration for new and restored homes, preserving other valid preferences. <!-- @impl: entrypoint.sh::configure_pi_subagent_defaults --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-216: startup disables subagent mid-run updates for new and restored homes without changing other preferences) -->
2. Invalid configuration remains unchanged; startup warns without disclosing configuration contents. <!-- @impl: entrypoint.sh::configure_pi_subagent_defaults --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-216: invalid subagent preferences are preserved without exposing their contents) --> <!-- @test: host/__tests__/entrypoint-runtime-behavior.test.js (REQ-AGENT-216 AC2: unsafe filesystem entries are preserved with a sanitized startup warning) -->
3. Routine successful completions stay in model context and history without appearing in Chat or Terminal. Actionable notices and unsuccessful outcomes remain visible. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::patchPiSubagentsNotifications --> <!-- @test: host/__tests__/pi-subagents-notifications.test.js (REQ-AGENT-053: queued parent follow-ups cannot starve completion past the next safe turn) --> <!-- @test: host/__tests__/pi-subagents-notifications.test.js (#57: actionable completion nudges retain visibility and their payloads) -->

**Constraints:**

- Native completion results and parent questions remain available.
- Explicit project overrides retain upstream precedence.
- Ordinary native subagents inherit the parent’s project trust decision when loading project extensions. <!-- @impl: scripts/patch-pi-subagents-notifications.mjs::trustSources --> <!-- @test: host/__tests__/pi-validator-native.test.js (REQ-AGENT-352 AC3: native children respect project trust (${trusted}) and Validator excludes project extensions) -->

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [entrypoint-runtime-behavior.test.js](../../host/__tests__/entrypoint-runtime-behavior.test.js), [native subagent notifications](../../host/__tests__/pi-subagents-notifications.test.js), [Native project trust](../../host/__tests__/pi-validator-native.test.js)

**Status:** Implemented

---

### REQ-AGENT-215: Managed Graphify Skill Ownership

**Intent:** Upstream Graphify upgrades preserve deployment-managed skill guidance.

**Applies To:** Agent

**Acceptance Criteria:**

1. The image defaults upstream Graphify auto-refresh off so installed managed skills remain owned by signed curation. <!-- @impl: Dockerfile::GRAPHIFY_NO_AUTO_REFRESH --> <!-- @manual: Verify GRAPHIFY_NO_AUTO_REFRESH=1 inside the built image and run a non-install CLI command without changing managed skill bytes. -->
2. Bounded Claude and Pi graph-update wrappers prevent upstream auto-refresh from replacing managed guidance even when the invoking environment enables refresh. <!-- @impl: preseed/agents/claude/plugins/graphify/scripts/safe-graphify-update.sh::GRAPHIFY_NO_AUTO_REFRESH --> <!-- @impl: preseed/agents/pi/scripts/safe-graphify-update.sh::GRAPHIFY_NO_AUTO_REFRESH --> <!-- @test: host/__tests__/safe-graphify-update.test.js (graph update preserves managed skills against upstream auto-refresh) -->

**Constraints:** Preserve existing user consent, query routing and update resource bounds.

**Priority:** P1

**Dependencies:** [REQ-AGENT-023](#req-agent-023-knowledge-graph-capability-graphify)

**Verification:** Automated: [safe-graphify-update.test.js](../../host/__tests__/safe-graphify-update.test.js); Manual: [Agent packaged-runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

### REQ-ENTERPRISE-003: Agent Allowlist in Enterprise Mode

**Intent:** Enterprise deployments standardize on a curated agent set: session creation and the session-start UI enforce the admin-selected active agents ([REQ-ENTERPRISE-025](setup.md#req-enterprise-025-active-coding-agents-configured-in-the-setup-wizard)) within a fixed gateway-capable universe.

**Applies To:** User

**Acceptance Criteria:**

1. When the Enterprise-mode binding is set, the selectable universe is capped at the enterprise-capable set `{copilot, pi, bash}`; session creation rejects any agent type outside it. <!-- @impl: src/lib/agent-allowlist.ts::ENTERPRISE_AGENTS --> <!-- @impl: src/lib/agent-allowlist.ts::allowedAgents --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (AC1: agentType '%s' is rejected 400 when ENTERPRISE_MODE=active) -->
2. The wizard-selected active agents gate the selectable set: session creation and `lastAgentType` preference writes reject deactivated or uninstalled coding agents, while installed active agents and the always-on `bash` stay accepted. <!-- @impl: src/lib/agent-allowlist.ts::allowedAgents --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (AC2: a KV-deactivated coding agent is rejected 400) --> <!-- @test: src/__tests__/routes/preferences-enterprise.test.ts (AC2 (REQ-ENTERPRISE-003): a KV-deactivated lastAgentType is rejected 400 under enterprise) -->
3. An Enterprise session created without an explicit `agentType` is stamped with the first selectable coding agent, or `bash` when none remains, and never takes the generic `claude-code` fallback. <!-- @impl: src/routes/session/crud.ts::CreateSessionBody --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (AC3: an omitted agentType is stamped with the first active coding agent) -->
4. The CreateSession dialog and Code clone picker offer exactly the authenticated profile’s active agents. <!-- @impl: web-ui/src/components/CreateSessionDialog.tsx::SessionAgentChoices --> <!-- @impl: web-ui/src/components/github/ClonePickerNewSession.tsx::ClonePickerNewSession --> <!-- @impl: web-ui/src/lib/schemas.ts::UserResponseSchema --> <!-- @test: web-ui/src/__tests__/components/CreateSessionDialog.test.tsx (renders only the wizard-activated agents delivered by /api/user) --> <!-- @test: web-ui/src/__tests__/components/ClonePicker.test.tsx (renders only the wizard-activated agents delivered by /api/user in enterprise mode) --> <!-- @test: src/__tests__/routes/user-profile-enterprise.test.ts (enterprise: allowedAgents reflects the wizard-selected active agents plus bash) -->
5. An absent, malformed, or capable-agent-free stored selection defaults to the enterprise-capable policy set, then intersects it with installed agents; `bash` remains available. <!-- @impl: src/lib/agent-allowlist.ts::readActiveAgents --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (AC5: a malformed stored selection resolves to the full enterprise set) -->
6. When the Enterprise-mode binding and build-agent selection are unset, all seven agent types from [REQ-AGENT-001](agents.md#req-agent-001-support-multiple-ai-coding-agents) remain selectable. <!-- @impl: src/types.ts::AgentTypeSchema --> <!-- @impl: src/lib/agent-allowlist.ts::installedAgents --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (flag-off: agentType '%s' is accepted 201 when ENTERPRISE_MODE unset) -->
7. When the Enterprise-mode binding is unset, the stored active-agent selection is ignored. <!-- @impl: src/lib/agent-allowlist.ts::allowedAgents --> <!-- @test: src/__tests__/routes/session-agent-allowlist.test.ts (AC7: the KV selection is ignored outside enterprise mode) -->

**Constraints:**

- The wizard-configured selection narrows the enterprise-capable universe; it can never widen it.
- Only OpenAI-wire-format agents plus `bash` are capable, per [REQ-ENTERPRISE-004](models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway); Claude Code stays excluded ([AD74](../../documentation/decisions/README.md)).
- `bash` is always selectable.
- Existing sessions remain active after wizard deactivation while their CLI remains installed; later images without that CLI reject start.
- This is selection-level standardization, not a container boundary: a wizard-deactivated agent's CLI remains manually invocable from a bash tab when the build includes it.

**Priority:** P1

**Dependencies:** [REQ-ENTERPRISE-001](subscription.md#req-enterprise-001-enterprise_mode-forces-unlimited-tier-and-pro-mode), [REQ-ENTERPRISE-025](setup.md#req-enterprise-025-active-coding-agents-configured-in-the-setup-wizard), [REQ-AGENT-001](agents.md#req-agent-001-support-multiple-ai-coding-agents), [REQ-AGENT-002](agents.md#req-agent-002-agent-selection-at-session-creation)

**Verification:** Automated: [preferences-enterprise.test.ts](../../src/__tests__/routes/preferences-enterprise.test.ts), [session-agent-allowlist.test.ts](../../src/__tests__/routes/session-agent-allowlist.test.ts), [user-profile-enterprise.test.ts](../../src/__tests__/routes/user-profile-enterprise.test.ts), [ClonePicker.test.tsx](../../web-ui/src/__tests__/components/ClonePicker.test.tsx), [CreateSessionDialog.test.tsx](../../web-ui/src/__tests__/components/CreateSessionDialog.test.tsx)

**Status:** Implemented

---

### REQ-OPS-011: Container base image is Debian bookworm-slim

**Intent:** Reliable CLI agent execution requires a glibc-based Linux distribution (Alpine/musl caused crashes for some agents).

**Applies To:** Admin

**Acceptance Criteria:**

1. The container base image is a glibc-based Node.js 26 distribution (Debian bookworm-slim). <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyContainerRuntime --> <!-- @test: host/__tests__/container-runtime-smoke.test.js (REQ-OPS-011 AC1: packaged runtime identity) --> <!-- @manual -->
2. Every agent CLI selected for the deployment executes its version command inside the built image with a ten-second timeout; a missing, crashing, non-zero, or timed-out launcher fails the image job. <!-- @impl: .github/workflows/container-image.yml::image --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifySelectedAgentLaunchers --> <!-- @test: host/__tests__/coding-agent-selection.test.js (the packaged-image smoke starts selected launchers and requires omitted launchers to be absent) --> <!-- @test: host/__tests__/coding-agent-selection.test.js (REQ-OPS-011 AC2: selected launcher smoke rejects absence, nonzero exit, signal and timeout) -->
3. Essential developer tools for terminal-based workflows are pre-installed and execute in the packaged runtime. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyDeveloperTools --> <!-- @manual -->
4. Every Node base stage resolves the approved immutable source and platform manifests. <!-- @impl: Dockerfile::builder --> <!-- @test: host/__tests__/container-base-registry.test.js (REQ-OPS-011 AC5: approved immutable Node base source) --> <!-- @manual: Confirm manifest and Linux amd64 child/layer availability from the mirror before changing source. -->

**Constraints:**

- Base sources and versions remain immutable pins, not mutable-tag fallbacks.
- Any explicit digest upgrade requires mirror index, Linux amd64 child and layer verification. [REQ-OPS-176](#req-ops-176-browser-ide-image-toolchain-compatibility) owns the embedded IDE toolchain.
- The Dockerfile is included in the image input hash ([REQ-OPS-002](operations.md#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push)).

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [coding-agent-selection.test.js](../../host/__tests__/coding-agent-selection.test.js), [container-base-registry.test.js](../../host/__tests__/container-base-registry.test.js), [container-runtime-smoke.test.js](../../host/__tests__/container-runtime-smoke.test.js); Manual: [Agent packaged-runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

### REQ-OPS-176: Browser IDE image toolchain compatibility

**Intent:** Pin image tooling without changing the runtime compatibility target of packaged editor extensions.

**Applies To:** Admin

**Acceptance Criteria:**

1. Browser IDE dependency installation uses pinned Node 22.21.1. <!-- @impl: Dockerfile::openvscode-agent-sidebar-dependencies --> <!-- @manual: Build the image to execute the version guard before dependency installation. -->
2. Browser IDE compiler and assembly tooling uses pinned Node 26.15.0. <!-- @impl: Dockerfile::openvscode-agent-sidebar-builder --> <!-- @impl: Dockerfile::openvscode-official-claude-extension --> <!-- @impl: Dockerfile::openvscode-agent-inventories --> <!-- @manual: Inspect the compiler and assembly tooling guards; inspect the official Claude tooling guard on an image that selects Claude Code. -->
3. Emitted Codeflare editor bundles target Node 22. Image construction probes packaged native Pi Chat on Node 22; complete-image smoke repeats that probe on the image’s Node runtime. <!-- @impl: Dockerfile::openvscode-agent-sidebar-builder --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyPackagedNativeChat --> <!-- @manual: Compare the Node 22 artifact-probe and complete-image smoke receipts for the same image. -->

**Constraints:** Embedded IDE dependency and artifact compatibility remain separate from the tooling host.

**Priority:** P1

**Dependencies:** [REQ-OPS-011](#req-ops-011-container-base-image-is-debian-bookworm-slim)

**Verification:** Manual: [Agent packaged-runtime acceptance](../../documentation/lanes/container.md#agent-packaged-runtime-acceptance)

**Status:** Implemented

---

### REQ-AGENT-224: Pi Fast and Ultrafast Controls

**Intent:** Pi delivers the managed speed-control extension in both modes without requiring user installs into the managed dependency link.

**Applies To:** User

**Acceptance Criteria:**

1. Both Pi modes register the image-pinned `@calesennett/pi-codex-fast` once before discovery. <!-- @impl: entrypoint.sh::required --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-224: fresh startup registers the pinned extension once) -->
2. Startup preserves mode, provider/model, credentials and unrelated settings while replacing only known recovery registrations with the managed package; custom paths and files remain untouched. <!-- @impl: entrypoint.sh::identity --> <!-- @test: host/__tests__/pi-settings-packages.test.js (REQ-AGENT-224: recovery registration converges without changing user state) -->
3. Image construction loads the upstream entrypoint into its path-correct warm cache. <!-- @impl: Dockerfile::codex_fast_source --> <!-- @test: host/__tests__/pi-lockstep.test.js (declares, warms, and re-verifies each locked package entrypoint) -->
4. Image construction rejects a missing warm cache for the pinned extension. <!-- @impl: scripts/verify-pi-lockstep.mjs::verifyJitiCacheArtifact --> <!-- @test: host/__tests__/pi-lockstep.test.js (REQ-AGENT-152/REQ-AGENT-210: rejects missing managed startup caches) -->

**Constraints:**

- New dependency bytes ship in the image before dependent curation publication.
- [REQ-AGENT-247](#req-agent-247-native-pi-speed-selection) owns the runtime controls and default.

**Priority:** P1

**Dependencies:** [REQ-AGENT-210](#req-agent-210-managed-extension-startup-preparation)

**Verification:** Automated: [pi-lockstep.test.js](../../host/__tests__/pi-lockstep.test.js), [pi-settings-packages.test.js](../../host/__tests__/pi-settings-packages.test.js)

**Status:** Implemented

---

### REQ-AGENT-247: Native Pi speed selection

**Intent:** Users can opt into an available OpenAI request tier through native controls while preserving provider/model and authentication selection.

**Applies To:** User

**Acceptance Criteria:**

1. Native `/codex-fast` and `/codex-ultrafast` commands select the supported request tier without changing authentication or model selection. GPT-6.3 Astra supports Fast, not Ultrafast. <!-- @manual: Verify supported tiers under separate authorization and confirm Ultrafast stays inactive on GPT-6.3 Astra. -->
2. New profiles leave Fast and Ultrafast Off until a user enables a mode. <!-- @manual: In a fresh deployed Pi profile, verify speed mode is Off before issuing either speed command. -->
3. A speed selection persists when the session resumes without changing the defaults used by independent sessions. <!-- @manual: Resume the session after selecting Fast, then compare its selection with a new session using the same profile and project. -->

**Constraints:** No provider, credential or SDK-internal patch; separately hosted Operator inference is unchanged.

**Priority:** P1

**Dependencies:** [REQ-AGENT-224](#req-agent-224-pi-fast-and-ultrafast-controls)

**Verification:** Manual: [Native Pi terminal acceptance](../../documentation/references/pi-packages.md#native-pi-terminal-acceptance)

**Status:** Implemented

---
