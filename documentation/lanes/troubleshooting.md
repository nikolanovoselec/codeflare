# Troubleshooting

Diagnostic boundaries, common failures, and bounded recovery.

**Audience:** Operators

**Owns:** symptom, diagnosis, likely cause, corrective action, verification, and escalation. **Does not own:** canonical endpoint contracts, configuration definitions, implementation composition, or private runbooks.

## Contents

- [Start Here](#start-here)
- [Troubleshooting Recipes](#troubleshooting-recipes)
- [Failure Index](#failure-index)
- [Detailed Recovery Notes](#detailed-recovery-notes)
- [GitHub Integration](#github-integration)
- [Browser Run](#browser-run)
- [Diagnostic Command Reference](#diagnostic-command-reference)
- [Related Documentation](#related-documentation)
- [Requirement and Source Map](#requirement-and-source-map)

---

## Start Here

1. **Classify the boundary.** If login, setup, or every route fails, check public `/api/health`, provider discovery, Worker logs, and [Authentication](authentication.md). If only one session fails, continue with its owner-scoped D1 lifecycle/generation projection and container evidence, not stale KV list metadata.
2. **Classify lifecycle versus transport.** Persisted D1 lifecycle and generation are durable signals; terminal or IDE failure while a workload remains owned is a transport/readiness problem, not proof of exit. Do not rewrite lifecycle state from a single failed probe.
3. **Correlate the shared runtime.** Terminal, Browser IDE, `/activity`, and private host `/health` share the container listener. A multi-surface failure points below the client; a single-surface failure points to that proxy or client path.
4. **Separate persistence from presentation.** Vault or workspace content errors require the R2/bisync evidence in [Storage & Sync](storage-and-sync.md); editor readiness alone does not prove persistence completed.
5. **Verify the correction.** Capture request/session identifiers, the failing step, relevant Worker and container logs, and the observable expected result. Escalate only after the corrective action below fails with that evidence.

Every recipe inherits this record contract unless it overrides a field: **Symptom** is the heading/first paragraph; **Diagnose** uses the named boundary and correlated evidence; **Cause** and **Fix** are explicit; **Verify** repeats the exact failing path and confirms the stated expected result; **Escalate** attaches identifiers/logs when the verified fix fails. State-changing or destructive actions require current authorization and a resource/data-compatible recovery plan. Diagnostic prose does not authorize deletion, credential changes, deployment, or graph refresh. Prefer read-only evidence and sanitized logs; never expose credential bodies.

<a id="common-issues"></a>
## Troubleshooting Recipes

- [Browser IDE](#browser-ide)
- [Container Image and Startup Compatibility](#container-image-and-startup-compatibility)
- [Authentication and Setup](#authentication-and-setup)
- [Terminal and Mobile](#terminal-and-mobile)
- [Session and Container Lifecycle](#session-and-container-lifecycle)
- [Storage and Vault](#storage-and-vault)
- [Agent Runtime, Review, and CI](#agent-runtime-review-and-ci)

<a id="browser-ide"></a>
**Browser IDE**

### VS Code session stays on Preparing or opens another tab ([REQ-IDE-049](../../sdd/spec/browser-ide.md#req-ide-049-dashboard-vs-code-startup-and-recovery), [REQ-IDE-050](../../sdd/spec/browser-ide.md#req-ide-050-browser-ide-status-and-ownership), [REQ-IDE-054](../../sdd/spec/browser-ide.md#req-ide-054-browser-ide-card-activation))

**Symptom:** A ready VS Code card never opens its editor, a failed card never retries, the session enters a terminal view, or activating the ready card creates another editor tab.

**Cause:** The stored session workspace may not have reached `CODEFLARE_SESSION_WORKSPACE`, host editor readiness may have timed out, or the browser may have blocked the stable named window. Terminal panes or WebSockets for that session indicate stale frontend routing rather than an editor problem.

**Fix:** Keep the session on the dashboard. Activate the failed card to retry, then activate the ready card to open the editor; allow pop-ups for the Codeflare origin if the dashboard reports blocking. Inspect the session record, container environment, private host `/health`, code-server supervisor log, and the `Codeflare Session Agent` integrated terminal. Do not convert the session by changing **Default workspace**, create a fallback host PTY, attach the editor to terminal tab 1, or force-close the retained browser tab. Stop and delete remain available throughout recovery.

### Browser IDE Repeatedly Disconnects with WebSocket Code 1009

**Symptom:** The Browser IDE connects successfully, then the Management and Extension Host connections immediately close with code `1009` and enter a reconnect loop. Repeated reconnects can eventually receive `429` because they consume the shared WebSocket connection budget.

**Cause:** The host bridge reused the terminal protocol's 64 KiB WebSocket message limit. VS Code sends protocol messages around 256 KiB, so the `ws` receiver classified normal IDE traffic as too large and closed the connection ([REQ-IDE-001](../../sdd/spec/browser-ide.md#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy) AC6).

**Fix:** Deploy a host build where `createVscodeWebSocketServer` gives the IDE its dedicated bounded payload limit. Do not raise `WS_MAX_PAYLOAD`; that 64 KiB limit still protects terminal and Vault traffic.

**Verify:** In the browser console, the IDE's Management and Extension Host sockets remain connected without recurring code-`1009` close events. CI's `openvscode-proxy.test.js` also sends and echoes a 256 KiB binary protocol message through the real `ws` endpoint.

### Browser IDE URL exposes or accepts a workspace selector ([REQ-IDE-012](../../sdd/spec/browser-ide.md#req-ide-012-fixed-clean-browser-ide-workspace-selection), [REQ-IDE-015](../../sdd/spec/browser-ide.md#req-ide-015-clean-browser-ide-url-and-private-workspace-selection), [REQ-IDE-035](../../sdd/spec/browser-ide.md#req-ide-035-canonical-browser-ide-workspace-projection))

**Symptom:** The browser lands on `?folder=/home/user/workspace`, a public `folder`, `workspace`, or `ew` query changes the opened workspace, or the clean URL opens an empty window whose manual folder selection is rejected.

**Cause:** The deployment predates clean fixed-workspace routing, only one defense-in-depth check was updated, or the pinned Code OSS workbench meta-element drifted. A private upstream query alone is insufficient because Code OSS reads the browser location or server-provided `folderUri`.

**Fix:** Use a fresh session on an image where Worker and host reject decoded selector keys, the private root hop injects the fixed folder, and the host projects its equivalent `folderUri` into the root workbench configuration. The normal public location is `/api/vscode/<sessionId>/`. A projection mismatch returns `VSCODE_WORKBENCH_CONFIGURATION_INVALID`; deployment image smoke must validate the packaged root HTML before deployment. This is not an OS sandbox; terminals, trusted extensions, and agents retain container filesystem access.

### Browser IDE theme, keyboard layout, Explorer state, or open files do not persist ([REQ-IDE-002](../../sdd/spec/browser-ide.md#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-016](../../sdd/spec/browser-ide.md#req-ide-016-bounded-ide-state-capture-and-restore-ordering), [REQ-IDE-057](../../sdd/spec/browser-ide.md#req-ide-057-browser-ide-state-capture-at-editor-exit))

**Symptom:** A fresh session returns to the default theme or keyboard layout, loses Explorer/open-file state, or unexpected IDE databases appear in persistent storage.

**Cause:** code-server may not have been reaped before final sync, `~/.codeflare/ide-ui-state.json` may be absent or invalid, or the snapshot/filter allowlist may have drifted.

**Fix:** Confirm capture runs after generation cleanup, the snapshot is a mode-0600 JSON file no larger than 1 MiB, and only `ide-ui-state.json` and `ide-extensions.json` are admitted as Browser IDE continuity files under `~/.codeflare/**` (see the [shared rclone filter](../../entrypoint.sh#L617-L642)). Theme values and string-valued `keyboard.layout` are the only allowlisted User settings in the UI snapshot. Never sync `/run/codeflare/openvscode/data`, `workspaceStorage`, `globalStorage`, SecretStorage, authentication, chat history, logs, WAL, or SHM. Allowlisted workspace rows must match their key-specific canonical-resource schemas; unknown fields and opaque strings are invalid. Managed inventory settings must be reapplied after restore. <!-- @impl: scripts/browser-ide-ui-state.py::capture --> <!-- @impl: scripts/browser-ide-ui-state.py::restore -->

### User-installed Browser IDE extensions do not return or uninstall ([REQ-IDE-036](../../sdd/spec/browser-ide.md#req-ide-036-persistent-user-managed-extensions), [REQ-IDE-037](../../sdd/spec/browser-ide.md#req-ide-037-lazy-extension-restoration), [REQ-IDE-038](../../sdd/spec/browser-ide.md#req-ide-038-extension-warning-acknowledgement), [REQ-IDE-040](../../sdd/spec/browser-ide.md#req-ide-040-user-extension-allowance-policy))

**Symptom:** An Open VSX extension installed through the native Extensions view disappears in a fresh session, an uninstalled extension returns, restore shows one failure warning, or the arbitrary-code warning repeats.

**Cause:** `~/.codeflare/ide-extensions.json` may be absent, invalid, over 64 KiB, redirected, or excluded by rclone; the selected version may no longer exist in Open VSX; the session registry or `.obsolete` marker may not have reached the debounced/post-reap capture; or the warning acknowledgement may not have completed before the session closed. Gallery and warning failures deliberately preserve intent rather than rewriting the manifest.

**The extension capture handoff could not be verified** is not a gallery error. During preparation, it means ambiguous replacements are skipped. During final publication, installs may already have run. The warning alone does not distinguish the two phases. Independent restoration can continue; leave the 64 KiB synced manifest and the 256 KiB local `.codeflare-extension-capture.json` in the extension registry directory intact. The metadata checks below cannot identify which phase failed. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest -->

**Fix:** Inspect metadata only; never log setting values. The mode-0600 manifest requires version 1, lowercase IDs, at most 50 entries, and 32 KiB of bounded settings. Confirm code-server uses `/run/codeflare/openvscode/data/extensions`, with fixed inventory symlinks and real user directories. Check `extensions.json` and bounded `.obsolete` identities; absence alone preserves intent, and a platform-specific marker cannot remove another platform’s pin. <!-- @impl: entrypoint.sh::_openvscode_seed_extension_layer --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence -->

Verify `extensions.allowed` retains `"*": true` plus the Codeflare entry. The welcome builtin must activate on `onStartupFinished`, capture setting-only changes, flush pending capture during deactivation, and signal `/run/codeflare/sync/sync-daemon.pid` after changed atomic writes. Never sync VSIX files, extension directories, `User` data, SecretStorage, or Accounts. Exact-version not-found receives one unpinned fallback; other failures wait for a fresh activation. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @impl: entrypoint.sh::_openvscode_capture_extensions -->

### Welcome to Codeflare opens blank or beside code-server Welcome ([REQ-IDE-024](../../sdd/spec/browser-ide.md#req-ide-024-codeflare-browser-ide-welcome))

**Symptom:** **Welcome to Codeflare** is blank, or a completely fresh browser opens both the owned editor and code-server's default Welcome editor.

**Cause:** A blank owned editor means the renderer rejected the host's unused multi-source `webview.cspSource` after creating the panel. Two welcome editors mean the fresh browser retained code-server's default startup editor in addition to the owned extension timer.

**Fix:** Use the owned renderer's self-contained nonce-bound HTML and manage `workbench.startupEditor` to `none` for every inventory before launch. Do not widen CSP, add external resources, or patch code-server. A completely fresh browser remains the single-editor evidence boundary. <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::renderWelcomeHtml --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-009 + REQ-IDE-021 + REQ-IDE-024: base settings suppress the legacy startup editor) -->

### Native Browser IDE agent is missing ([REQ-IDE-005](../../sdd/spec/browser-ide.md#req-ide-005-selected-native-ide-agent), [REQ-IDE-011](../../sdd/spec/browser-ide.md#req-ide-011-file-review-with-codeflare), [REQ-IDE-013](../../sdd/spec/browser-ide.md#req-ide-013-account-backed-code-review-suppression), [REQ-IDE-014](../../sdd/spec/browser-ide.md#req-ide-014-active-editor-review-with-codeflare))

**Symptom:** A Pi session shows Copilot setup instead of Codeflare in the main Chat, an editor right-click shows upstream **Code Review** but not **Review with Codeflare**, a Claude session has no Anthropic Spark panel, or an unsupported agent unexpectedly has an agent extension.

**Cause:** The session may be non-advanced, tab 1 may not contain an exact supported command, the wrong immutable inventory may be selected, Pi's extension-qualified proposal may be absent, or the official Claude package may have failed identity/host validation. A container already running during image deployment keeps its old filesystem and menu contributions until that session restarts.

**Fix:** Reproduce in a fresh or restarted session, then inspect tab 1, `CODEFLARE_SIDEBAR_AGENT`, `/opt/codeflare/openvscode/extensions/{pi,claude,none}`, and `/opt/code-server/lib/vscode/extensions/copilot`. Pi must contain only `codeflare-agent-sidebar` and launch with `--enable-proposed-api codeflare.codeflare-agent-sidebar`; the bundled Copilot directory must be absent; Claude must contain only `anthropic.claude-code` when selected and be empty otherwise; `none` must be empty. Do not sign into Copilot. The [CI image qualification](ci-cd.md#image-acceptance-record-inspection) requires `host_discovery`, `DEFAULT_NATIVE_PI_OK`, cold readiness, process count, and RSS. Require `OFFICIAL_CLAUDE_OK` when Claude Code is selected; otherwise require `claude:empty`.

### Pi native Chat fails or lacks editor context ([REQ-IDE-006](../../sdd/spec/browser-ide.md#req-ide-006-ide-conversation-context-and-credential-isolation), [REQ-IDE-007](../../sdd/spec/browser-ide.md#req-ide-007-ide-guarded-approval), [REQ-IDE-019](../../sdd/spec/browser-ide.md#req-ide-019-codeflare-eligibility-in-editor-inline-chat), [REQ-IDE-020](../../sdd/spec/browser-ide.md#req-ide-020-native-pi-editor-proposal-execution), [REQ-IDE-025](../../sdd/spec/browser-ide.md#req-ide-025-shared-ide-pi-surface-isolation), [REQ-IDE-026](../../sdd/spec/browser-ide.md#req-ide-026-native-inline-chat-edit-validation), [REQ-IDE-041](../../sdd/spec/browser-ide.md#req-ide-041-native-chat-coordinate-representation), [REQ-IDE-043](../../sdd/spec/browser-ide.md#req-ide-043-native-pi-provider-history-isolation), [REQ-IDE-030](../../sdd/spec/browser-ide.md#req-ide-030-native-inline-chat-result-envelope), [REQ-IDE-033](../../sdd/spec/browser-ide.md#req-ide-033-controller-owned-inline-review-lifecycle), [REQ-IDE-034](../../sdd/spec/browser-ide.md#req-ide-034-bounded-inline-lifecycle-diagnostics), [REQ-IDE-021](../../sdd/spec/browser-ide.md#req-ide-021-account-free-browser-ide-chrome), [REQ-IDE-022](../../sdd/spec/browser-ide.md#req-ide-022-native-pi-blocking-ui-protocol))

**Symptom:** Codeflare reports `Language model unavailable`, editor Inline Chat shows only a Copilot login, cannot identify the active file/selection, reports `UNSUPPORTED_UI_REQUEST` for a Pi question, never settles, or rejects a guarded operation.

**Cause:** `Language model unavailable` means the pinned Code OSS host rejected the request before entering the participant because the hidden `copilot` fallback was missing from absent-request-model resolution. A Copilot-only Models control means the owned extension did not activate before initial picker resolution, or the visible `codeflare` model was missing, was not panel/editor default, or did not satisfy the editor tool-calling filter. Other failures can mean the active URI is outside the canonical workspace or uses a symbolic-link alias, editor context exceeds its bound, or the fixed RPC child emitted invalid JSONL.

**Silent inline wait:** First confirm either a matching `command:codeflare-inline-edit` error or the nested dispatch's `<runtime>` `send_user_message` error retires the backend immediately before investigating proposal validation. The dated deployment failure remains [immutable historical evidence](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/troubleshooting.md#pi-native-chat-fails-or-lacks-editor-context-req-ide-006-req-ide-007-req-ide-019-req-ide-020-req-ide-025-req-ide-026-req-ide-041-req-ide-043-req-ide-030-req-ide-033-req-ide-034-req-ide-021-req-ide-022), not a current runtime verdict.

**Fix:** For model-boundary or editor-picker errors, verify the packaged Pi manifest enables `chatParticipantAdditions`, `chatParticipantPrivate`, `chatProvider`, and `defaultChatParticipant`, contributes `codeflare.pi` at panel and editor locations, publishes a hidden panel-default `copilot` fallback, and publishes a selectable panel/editor-default model under the distinct `codeflare` vendor with tool calling and no authorization. Generation through either adapter must still reject while participant requests use local Pi RPC. If custom agents appear twice, verify Pi User settings contain `"chat.agentFilesLocations": { "~/.claude/agents": false }`; retain `~/.copilot/agents` and do not remove Pi's own `~/.pi/agent/agents`. Do not sign into Copilot.

For request failures, confirm the file is under `/home/user/workspace`, the participant is `codeflare.pi`, and Pi uses the fixed RPC/no-session flags. Code OSS editor Inline Chat does not render ordinary unrestricted-participant output. [AD127](../decisions/README.md#ad127-native-inline-chat-uses-proposal-only-pi-turns-and-host-owned-text-edits) records host-owned edit execution, [AD128](../decisions/README.md#ad128-inline-review-lifecycle-belongs-to-the-pinned-controller) records controller ownership, and [AD135](../decisions/README.md#ad135-inline-chat-requires-one-host-correlated-result) records the mandatory edit-or-no-change result. A healthy editor request stays in Inline Chat, immediately shows bounded progress and native reasoning, emits start/edit/done parts for the invoking document, and leaves visible Keep/Close actions to the native controller. `noChange` is reserved for an already-satisfied request or one with no valid safe edit; use Panel Chat for informational explanations. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode -->

`Invalid Inline Chat edit range` only when text is selected indicates a coordinate-contract regression: editor selection and whole-range context must remain zero-based UTF-16 positions because Pi's result tool and the host validator use that exact basis. Panel Chat keeps one-based coordinates for human-readable context. Do not weaken document-bound validation to accept shifted ranges; that turns a visible adapter bug into edits against the wrong text. <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-native-chat.ts::snapshotActiveEditor -->

The managed `accessibility.openChatEditedFiles: false` disables only the configuration-gated opener; a different edit/session URI still activates the controller's unconditional side-group path. It never opens panel Chat, directly writes the file, shows a notification review action, invokes a Chat Editing command, or reopens the document. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode -->

If an edit opens another tab or the Inline widget lacks Keep/Close, open **View: Toggle Output**, select **Codeflare Inline Chat**, reproduce once, and copy the activation, request, stream, `tabsChanged`, and snapshot lines. The revision and settings distinguish stale rollout; request admission distinguishes the wrong surface. Matching sanitized scheme, authority, and basename is not proof of one resource because different directories can contain the same basename. An ordinary duplicate file tab in a new side group still points to hidden renderer/edit URI divergence.

On pinned code-server, verify the root workbench projection gives `folderUri.authority` the canonical public browser host rather than the server's `remote` placeholder. Do not add confirmation UI, reopen the editor, or invoke Chat Editing commands to mask this identity defect. The bounded channel retains scheme, authority without userinfo, basename, and input type; it excludes directory paths, query, fragment, tab labels, and document content. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::createInlineDiagnostics --> <!-- @impl: host/src/vscode-proxy.ts::projectVscodeWorkbenchWorkspace -->

If the inline widget remains blank, verify `codeflare-inline-edit` dispatches through `ExtensionAPI.sendUserMessage`, not `ExtensionCommandContext`, then inspect private `location2` admission, the final OpenAI Chat Completions or Responses payload's exact `codeflare_submit_inline_result` choice, active-generation ownership, and document-version/range validation.

Compare the trace with [proposal validation](../../sdd/spec/browser-ide.md#req-ide-026-native-inline-chat-edit-validation) and the [result envelope](../../sdd/spec/browser-ide.md#req-ide-030-native-inline-chat-result-envelope): fixed target despite focus, invalid-result refusal, at most three total attempts, invalid-only category, and one to 64 edits for `edit` versus none for `noChange`. Check exact [panel tool restoration](../../sdd/spec/browser-ide.md#req-ide-025-shared-ide-pi-surface-isolation) after settlement.

A healthy child may remain after completion but never serves terminal Pi. A matching command-attributed or nested runtime dispatch error must retire the backend immediately; unrelated extension errors must not discard a valid result. Inspect RPC events for queue ordering, cancellation or failure retirement, and cold replacement hydration. The required lifecycle outcomes are defined by [REQ-IDE-008](../../sdd/spec/browser-ide.md#req-ide-008-ide-agent-process-lifecycle). <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @impl: openvscode/agent-sidebar/src/pi/inline-edit-validation.ts::validateInlineTextEdits --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime -->

A long panel turn should stream provider reasoning through the native thinking presentation and show each argument-free activity category once. OpenAI Responses models such as GPT-5.6 Sol receive `detailed` provider-summary requests because `auto` may remain silent until answer text; Qwen keeps its direct thinking-delta path. If reasoning remains blank or progress accumulates repeated `Running read…` or `Running bash…` rows, verify the packaged Pi extension contains the REQ-IDE-027 provider hook, backend, and participant adapters. Tool arguments, file contents, and hidden raw chain-of-thought must never be projected into the UI. <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::requestSidebarReasoningSummary --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::PiRpcBackend --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @test: host/__tests__/pi-inline-edit-mode.test.js (REQ-IDE-027: sidebar panel requests ask OpenAI Responses models for visible reasoning summaries) --> <!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-027: a native Pi panel turn streams reasoning, bounds tool progress, and settles with its answer) -->

### Official Claude panel fails ([REQ-IDE-005](../../sdd/spec/browser-ide.md#req-ide-005-selected-native-ide-agent), [REQ-IDE-006](../../sdd/spec/browser-ide.md#req-ide-006-ide-conversation-context-and-credential-isolation))

**Symptom:** Anthropic's Spark panel is absent, asks for a second login, reports an unsupported platform, cannot connect to editor context, or code-server's unrelated native Chat/Copilot setup appears in a Claude session.

**Cause:** The exact official extension or bundled linux-x64 binary may be missing, the temporary config/settings preparation may have failed, approved credentials/routing may be unavailable, or Anthropic's loopback IDE MCP lock directory may have been rejected. Anthropic's package contributes a separate Claude Code webview rather than a native Chat participant, so a visible native Chat setup means the managed `chat.disableAIFeatures` setting was not restored before launch.

**Fix:** First check that the image selects `claude-code`; an editor-only fallback is expected otherwise. If selected, verify `extensions/claude/anthropic.claude-code/package.json` is the pinned publisher/name/version and its bundled binary is executable. Confirm `/run/codeflare/openvscode/sidebar/claude/config/settings.json` resolves to `/etc/codeflare/claude-sidebar/settings.json`, code-server User settings contain `chat.disableAIFeatures: true`, the isolated `CLAUDE_CONFIG_DIR`, unrestricted `bypassPermissions` mode, dangerous permission skipping, and `disableLoginPrompt`, and `$CLAUDE_CONFIG_DIR/ide` remains private. Use the Claude Code panel with a selection or an `@` reference. The Accounts control is hidden, but authentication APIs remain outside the Claude integration; Codeflare adds no credential bridge. Keep the approved `bypassPermissions` configuration internal to the isolated session, and never expose the MCP port. <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::writeOpenVscodeProfileState -->

### Browser IDE agent leaves a duplicate or orphaned process ([REQ-IDE-008](../../sdd/spec/browser-ide.md#req-ide-008-ide-agent-process-lifecycle))

**Symptom:** A Pi request child or official Claude bundled process remains after cancellation, editor restart, or shutdown.

**Cause:** Shared-backend or launch-generation cleanup did not converge before replacement. A single healthy IDE-owned Pi child after normal settlement is expected and is not an orphan.

**Fix:** Do not delete pidfiles first. Cancel the active request or restart the Browser IDE and inspect `/run/codeflare/openvscode/generation.pid`; cleanup sweeps the recorded token even when leader metadata is stale, while processes carrying another token remain untouched. Deactivation blocks queued and new spawns. Use deployment container-image evidence for package identity, process count, and RSS. <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/process-generation.ts::reapSidebarGeneration -->

If a normal Pi question fails, inspect the emitted `extension_ui_request`: only bounded `select` and `input` dialogs with bounded optional timeouts are supported in addition to the manifest-backed `confirm` contract; malformed, `editor`, and unknown blocking methods intentionally stop generation. <!-- @impl: openvscode/agent-sidebar/src/pi/approval-bridge.ts::ApprovalBridge --> <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-approval-host.ts::VsCodeApprovalHost -->

The bottom-right provider **Sign In** control is `chat.statusBarEntry`, not the Accounts icon. In Code OSS its visibility lives in browser IndexedDB, so writing `workbench.statusbar.hidden` to server-side `User/State/storage.json` is not evidence that it disappeared. Pi sets `chat.disableAIFeatures: true` and reasserts `chatSetupHidden` before refreshing its account-free models; Claude and unsupported inventories retain the same managed disablement. `workbench.activity.showAccounts=false` remains the separate left-side Accounts preference. None of these paths patches code-server or disables authentication. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildPiOpenVscodeSettings --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildUnsupportedOpenVscodeSettings --> <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::writeOpenVscodeProfileState -->

See [`openvscode/README.md`](../../openvscode/README.md), [REQ-IDE-002](../../sdd/spec/browser-ide.md#req-ide-002-session-isolated-ide-not-bucket-stable), [REQ-IDE-005](../../sdd/spec/browser-ide.md#req-ide-005-selected-native-ide-agent), [REQ-IDE-006](../../sdd/spec/browser-ide.md#req-ide-006-ide-conversation-context-and-credential-isolation), [REQ-IDE-007](../../sdd/spec/browser-ide.md#req-ide-007-ide-guarded-approval), and [REQ-IDE-008](../../sdd/spec/browser-ide.md#req-ide-008-ide-agent-process-lifecycle).

<a id="container-image-and-startup-compatibility"></a>
**Container Image and Startup Compatibility**

### Enterprise Containers Won't Start / Crash-Loop (Terminal Reconnect Storm)

**Symptom:** In Enterprise Mode, sessions never reach a usable terminal. Worker logs (`codeflare-enterprise-<env>`) show a rapid terminal-WebSocket reconnect storm (~10+ per minute), `Error proxying request to container`, and teardown `Final sync did NOT complete on teardown … The container is not running` — i.e. the container's PID 1 keeps exiting. Plain (non-enterprise) sessions on the same image are unaffected.

**Cause:** Historically, an unguarded failing command in the `ENTERPRISE_MODE=active` block of `entrypoint.sh` aborted the script under `set -euo pipefail` and killed PID 1. The first instance used `jq --arg def …`/`$def`; `def` is a reserved jq keyword and a compile error on the bookworm image's jq (see the [reserved-keyword regression test](../../host/__tests__/entrypoint-enterprise-pi-models.test.js)). Current provider-building substitutions set `PI_GATEWAY_CONFIG_OK=0` on failure and warn instead of terminating the container.

**Diagnose:** Container stdout/stderr is not shipped to Workers logs, so reproduce the enterprise block locally with the same env the Worker fans (`ENTERPRISE_ROUTE_CATALOG`, `ENTERPRISE_DEFAULT_ROUTE`, `ENTERPRISE_DEFAULT_REASONING`) under `set -euo pipefail` and watch for the first non-zero exit. The configured route catalog/default live in the env KV under `setup:dynamic_routes` / `setup:default_route`.

**Fix:** Correct the failing entrypoint command and redeploy the enterprise image. Keep enterprise-block `jq` calls either guarded (`if jq …; then … else warn; fi`) or free of reserved-keyword `--arg` names; `entrypoint-enterprise-pi-models.test.js` now runs the real models.json build and forbids reserved-keyword jq args.

<a id="authentication-and-setup"></a>
**Authentication and Setup**

### New User Has Preseed Configs but No "Docs & Examples"

**Symptom:** A newly provisioned user's R2 bucket contains the agent-config preseed files, but the getting-started Docs & Examples are missing. Clicking **Recreate Docs & Examples** in Settings creates them.

**Cause:** Getting-started docs were seeded only by the one-shot bucket-creation gate, and a freshly created bucket is not always immediately writable on the R2 data plane. That single attempt could fail and be swallowed, and because the create-only gate never re-fired, the docs stayed missing. Agent configs survived because they have other reseed paths (the Recreate button, mode-change reconcile, and the preseed-hash upgrade) that getting-started docs lacked.

**Fix:** Under [REQ-STOR-009](../../sdd/spec/storage.md#req-stor-009-getting-started-docs-auto-seeded-on-first-session) AC5, the seed self-heals on every session start until a `gettingStartedSeeded` user-preference marker is set, so simply starting (or restarting) a session re-seeds the docs without the manual button.

**Verify** in Workers logs by querying the worker for:

- `Seeded getting-started docs` — the self-heal succeeded.
- `Failed to seed getting-started docs; will retry next session` — a transient failure that will retry on the next session start.

### `/api/*` Returns HTML (SPA Swallow)

**Symptom:** An API request returns the SPA's HTML shell instead of JSON.

**Cause:** Static Assets handled the request before Worker routing, so the edge served the SPA fallback instead of the Worker-owned route.

**Fix:** Ensure `run_worker_first = true` is present in the `[assets]` section of `wrangler.toml`. Authentication, control-plane routes, security headers, cache policy and SPA fallback are all Worker-owned; selective routing can leave a deployed route at the asset layer even when its source handler is correct.

### `/setup` Shows "Access Denied"

**Symptom:** Opening `/setup` displays an Access Denied response instead of the setup flow.

**Cause:** Setup status is not reaching the Worker as JSON, or KV already marks setup complete.

**Fix:** Check that `GET /api/setup/status` returns JSON and inspect completion state. First-time setup requires incomplete configuration; do not reset an initialized deployment to manufacture first-run access.

### Auth Error After Successful Access Login

**Symptom:** Cloudflare Access login succeeds, but Codeflare rejects the resulting authenticated request.

**Cause:** `setup:auth_domain` or `setup:access_aud` is stale, causing JWT verification drift, or a stored user key has noncanonical email casing.

**Fix:** Correct the intended auth domain/audience through authenticated Administration and verify canonical identity keys. Do not weaken issuer/audience verification or reset Setup.

### HTTP 500 After Login

**Symptom:** The login flow returns HTTP 500 after the identity provider redirects to Codeflare.

**Cause:** The failure may be in request handling, the deployed OAuth callback may not match the provider registration, or session signing may lack `OAUTH_JWT_SECRET`.

**Fix:** Take the `X-Request-ID` value from the 500 response and match it to the `requestId` field on the `Unexpected error` line in `wrangler tail codeflare --status error`. <!-- @impl: src/index.ts::requestId --> Then check the callback the deployment actually redirects to (the `redirect_uri` test under [Onboarding GitHub Sign-in Bounces to the Landing](#onboarding-github-sign-in-bounces-to-the-landing--app-shows-authentication-required)), and confirm `OAUTH_JWT_SECRET` is listed by `wrangler secret list`. These checks separate the three causes without rotating credentials blindly.

### "Unable to find your Access application!"

**Symptom:** Cloudflare reports that it cannot find the Access application for the Codeflare destination.

**Cause:** The browser retained a stale Access session, or the managed application no longer has the correct destination.

**Fix:** Test in an incognito window, clear Cloudflare Access cookies, and confirm exactly one managed application has the correct destinations.

### Onboarding GitHub Sign-in Bounces to the Landing / `/app` Shows "Authentication required"

**Symptom:** In onboarding mode (`ONBOARDING_LANDING_PAGE=active`, `SAAS_MODE=inactive`), clicking "Continue with GitHub" lands the user back on the marketing landing, and visiting `/app` shows "Authentication Error: Authentication required. Please refresh the page." `/auth/github/login` itself 302s to GitHub correctly.

**Cause:** Two independent failure modes apply:

**App-owned session not trusted in onboarding (code).** The onboarding GitHub callback issues a `codeflare_session` cookie. The access layer (`getUserFromRequest` / `validateSessionOidc`), the session-refresh in `src/index.ts`, and the `requireActiveUser` tier gate honour that cookie only in an *app-owned OIDC mode* (`isSessionOidcMode` = `SAAS_MODE` active OR `ONBOARDING_LANDING_PAGE` active; [REQ-AUTH-021](../../sdd/spec/authentication.md#req-auth-021-onboarding-mode-sign-in-choices-and-access-request-flow) AC4).

If a deployment somehow runs the callback without onboarding/SaaS being active at the access layer, `/app` rejects the session and the SPA bounces to the landing. <!-- @impl: src/lib/onboarding.ts::isSessionOidcMode -->

**GitHub OAuth App callback domain mismatch (config).** The OAuth App's authorization callback URL must equal `https://<this-domain>/auth/github/callback`. If it points at a different domain (e.g. a production App's credentials reused on a non-production deployment domain), GitHub bounces sign-in back to the *registered* domain.

A classic OAuth App allows one callback URL, so each deployment domain needs its own App (see `OAUTH_CLIENT_ID` in [configuration.md](./configuration.md)).

**Fix:** (1) is fixed in code (onboarding is included in `isSessionOidcMode`). For (2), point the deployment's `OAUTH_CLIENT_ID`/`OAUTH_CLIENT_SECRET` at an OAuth App whose callback is this domain. Quick check: `curl -sI https://<domain>/auth/github/login` should 302 to `github.com/login/oauth/authorize` with `redirect_uri=https://<domain>/auth/github/callback`; that `redirect_uri` host must match the OAuth App's registered callback.

### "Connect to Cloudflare" Fails with `401 invalid_client` Even After Re-saving / Rotating the Secret

**Symptom:** In a non-enterprise mode, "Connect to Cloudflare" ([REQ-AGENT-064](../../sdd/spec/agents.md#req-agent-064-connect-to-cloudflare-via-oauth)) never completes. The consent screen works and Cloudflare returns a real authorization code, but the server-side token exchange fails with `401 invalid_client` , surfaced as a safe category and HTTP status in the connect logs ([REQ-AGENT-235 AC3](../../sdd/spec/agents.md#req-agent-235-cloudflare-oauth-storage-and-exchange-compatibility)). Re-entering the secret in the Setup wizard, or rotating it in the Cloudflare dashboard, does not help — it stays unconnected.

**Cause:** Two independent failure modes apply:

<a id="client-authentication-method-invalid-client-gotcha"></a>
**Wrong token-endpoint auth method (config).** Codeflare uses `client_secret_post` (client id and secret in the form body); `none` or `client_secret_basic` registration can cause `401 invalid_client`. Check the registered method against [Configuration](configuration.md#cloudflare-connect-oauth), not client visibility.

**Known rotation limitation.** [REQ-AGENT-230](../../sdd/spec/setup.md#req-agent-230-administrator-cloudflare-oauth-client-configuration) records creation-secret authentication and failed rotated secrets. That limitation does not establish permanent global client bricking or irreversible public visibility.

**Diagnose:** Use the callback outcome and request ID when available. Token-endpoint errors also include an allowlisted OAuth category and provider HTTP status. <!-- @impl: src/routes/cloudflare-auth.ts::app --> <!-- @impl: src/lib/cloudflare-token.ts::CloudflareTokenEndpointError --> Codeflare does not log the provider’s raw error description. Cloudflare’s automatic request metadata can still contain the callback query; do not copy it into tickets or diagnostics. Successful consent alone is not exchange evidence.

**Fix:** Correct the method through an authorized operator; do not switch methods or replay real codes as a probe. For the known rotation case, use the approved provider recovery/client-replacement procedure and save the intended client id/creation secret in admin Setup. Credential replacement and leaked-secret incident handling require explicit authorization, not repeated rotation as a presumed fix. Visibility/publisher changes belong to current provider documentation.

**Verify:** On the next authorized normal connect flow, confirm exchange and persisted per-user OAuth connection status without reading credential values. The former production/integration success claim lacks a target/head-bound receipt here and is unverified for the current build; observations remain in [original history](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/troubleshooting.md#connect-to-cloudflare-fails-with-401-invalid_client-even-after-re-saving--rotating-the-secret).

<a id="error-recovery"></a>
<a id="setup-retry-and-lock-recovery"></a>
### Setup configure fails or appears locked

The [API Reference](api-reference.md#error-recovery) owns request/completion/failure wire fields. This procedure concerns legacy `POST /api/setup/configure`, not permission to reconfigure resources.

**Symptom:** Setup configure fails or appears locked.

**Cause:** Partial KV/provider effects survive failure: a failure message neither rolls them back nor clears a previously complete deployment.

**Diagnose:** Correlate the failed step and terminal message. Calls actually wrapped in `withSetupRetry` get up to three attempts, exponential backoff and a 1-second base; an open circuit is not retried. Not every API operation is necessarily wrapped.

The existing `setup:configuration` Container DO owns admission, not the `setup:configuring` KV status timestamp. Live work excludes overlapping configure calls through settlement of started sibling operations. A durable token/input fingerprint survives interruption or uncertain provider/transport failure; it has no TTL takeover or reset endpoint. Do not erase status or durable authority to force overlap.

**Fix:** Wait for live work to settle and inspect partial effects and completion state. After a fresh definite terminal `ValidationError` (for example, confirmed absent zone) or a known pre-provisioning refusal because an Environment run is active, admission releases after started operations settle; correct the validated input or wait for that run to finish, then resubmit. After uncertainty or interruption, recover with the original validated configuration until successful convergence before changing input; a later validation error or pre-provisioning refusal cannot clear retained uncertainty. Finalization alone writes completion; catch preserves an existing completion value. Existing create/update steps support retry, not universal harmless replay or exclusion of external provider changes.

**Verify:** Require intended step outcomes, final completion/status and resource state, not just HTTP success or stream closure. Missing provider readback remains unverified; escalate with sanitized step evidence.

<a id="terminal-and-mobile"></a>
**Terminal and Mobile**

### SPA Shows a Blank/White Page on Return from Background (Mobile App-Switch)

**Symptom:** After backgrounding the browser (mobile app-switch, tab eviction, bfcache) and returning, the loaded app is blank, partly unstyled, or stuck on its redirecting/loading shell. Reloading immediately repairs the styling or opens Cloudflare Access sign-in.

**Cause:** The Access session expired while the browser retained the live document. Workers Static Assets made Vite's fingerprinted CSS/JS revalidate on every use, so Access could answer those subresource requests with login HTML instead of the asset. Samsung can surface a manual Access redirect as a basic status-zero response rather than `opaqueredirect`; that shape bypassed the auth redirect. Separately, mobile GPU eviction can lose the decorative WebGL context and leave its canvas composited as a persistent bright layer over the otherwise healthy dark page. ([REQ-AUTH-022](../../sdd/spec/authentication.md#req-auth-022-session-expiry-on-resume-produces-a-clean-sign-in-redirect-never-a-blank-page), [REQ-MOB-018](../../sdd/spec/terminal.md#req-mob-018-decorative-webgl-canvas-retirement), [REQ-LANDING-009](../../sdd/spec/landing.md#req-landing-009-decorative-flare-failure-fallback))

**Fix:** Explicit 401, Access 3xx, opaque/status-zero redirects, and HTML login responses (including successful `text/html`) all use `location.replace('/')` plus a settling `authRedirect` error; bootstrap handling also starts navigation for an untagged 401. The authenticated app revalidates on hidden-to-visible and persisted bfcache restoration. The [Worker asset policy](../../sdd/spec/operations.md#req-ops-175-worker-served-build-asset-caching) marks successful non-HTML Vite `/assets/*` and Astro `/_astro/` build assets immutable. HTML and missing-asset fallback retain revalidation; a session-renewal response is never cached. Coarse-pointer backgrounding or WebGL context loss retires the app and public-landing canvases so the stable dark CSS background remains visible. Redeploy the Worker, web UI, and landing build to pick up the fix.

### Terminal Stuck on "Connecting" After a Mobile App-Switch

**Symptom:** After backgrounding the browser on mobile (app-switch) and returning, one or more terminal panes sit on the connecting state indefinitely and never recover on their own.

**Cause:** When the network is still re-establishing right after the foreground return, the new WebSocket can sit in `CONNECTING` without ever emitting a close or error event, so the close-code reconnect path never runs and the pane is stranded mid-handshake. The previous reconnect also used a flat retry delay with no watchdog for a socket that simply hangs while opening.

**Fix:** A connect-timeout watchdog force-closes any socket still in `CONNECTING` after `WS_CONNECT_TIMEOUT_MS` and schedules a reconnect. Reconnect now uses equal-jitter exponential backoff (`reconnectBackoffMs`, base 500ms, capped at 15000ms) that resets to attempt 1 on a successful open, and is paused while the tab is hidden — the visibility-return handler restarts it at attempt 1 so a backgrounded pane burns no battery or connect budget. Redeploy the web-ui build to pick up the fix. ([REQ-TERM-003](../../sdd/spec/terminal.md#req-term-003-automatic-websocket-reconnection-on-transient-failures))

### Pi Terminal Flicker or Scrollback Snaps to an Edge

**Symptom:** Pi output no longer flickers at the 1000-line scrollback cap, but a user reading or navigating older output is pulled either toward the live prompt or abruptly to the top while Pi continues writing.

**Cause:** Three stacked failures. Codeflare's original write-side distance restoration and scroll-event reset correction overrode xterm's native full-buffer anchor, then reacted to the programmatic scroll events they generated, causing repeated edge snaps. Removing those corrections exposed a second problem: at the 1000-line cap, every output line trims the top of the buffer, so xterm's content anchor drags any scrolled-up reader to `viewportY = 0` within seconds and then destroys the content beneath them ([REQ-TERM-014](../../sdd/spec/terminal.md#req-term-014-terminal-scroll-anchoring-under-scrollback-trimming) AC2/AC3).

Third and independent of output rate: xterm's public scroll APIs apply deltas relative to the viewport's DOM scroll state, which can silently desync from the buffer during refits that pass through zero height — the next swipe tick then resolves the full divergence as one giant scroll straight to the top of scrollback (see [Viewport DOM Desync](terminal-and-ide.md#viewport-dom-desync-instant-yank-to-top)).

**Fix:** Batched writes are deferred while the user owns the viewport in the normal buffer — the display freezes under the reader, so no trimming can move them. On bottom return the hold releases in bounded whole-chunk slices (65,536-character target; the last whole unit can exceed it), re-checking ownership between ticks so scrolling up mid-release re-defers the remainder; past the 2M-character cap the OLDEST held chunks are dropped instead of being written through the reader. Writes never alter viewport position.

Every scroll route is buffer-authoritative — touch gestures, mouse wheel (capture-phase interception), floating page controls, app-initiated bottom anchors (`scrollBufferToBottom()`), and keystroke re-anchoring (`scrollOnUserInput` disabled, `onData`-owned) — so each tick moves by exactly the requested delta and re-commands the DOM scroll state absolutely, repairing any desync instead of amplifying it; refits that do not re-anchor call `resyncViewportScrollState()`. Correlated user intent (refreshed on every `touchmove`/held-button `pointermove` during a drag) establishes manual ownership until bottom return; touch-keyboard mode remains the explicit bottom-anchored exception. ([AD105](../decisions/README.md#ad105-streamed-output-defers-while-the-user-reads-scrollback-keyboard-open-swipes-are-always-terminal-input), [AD110](../decisions/README.md#ad110-terminal-scrolling-is-buffer-authoritative-on-every-route-held-output-ring-drops))

**Verify:** Scroll up during dense output: the reading position must not move at all — even minutes past the held-output cap — and scrolling back to the bottom must reveal the retained output. CI's `terminal.test.ts` drives the WebSocket batching path and verifies output defers for an owned normal-buffer viewport (full, partial, and at-top), flushes without correction for a bottom follower or an alternate-buffer application, releases in bounded slices that re-defer mid-release, and drops oldest held chunks past the cap without ever writing through a reader; `terminal-wheel.test.ts` verifies wheel deltas scroll the buffer service with alternate-buffer and zoom passthrough.

### Terminal Flashes Through Entire Scrollback During Pi Output

**Symptom:** While Pi regular-mode output is streaming — even with the viewport parked at the live bottom — the terminal intermittently jumps to older content and visibly scrolls through the transcript back to the prompt within a split second.

**Cause:** Pi regular mode authors every redraw as a DEC 2026 synchronized frame, and a full replay (`CSI 2J`/`CSI H`/`CSI 3J` + the whole transcript) spans hundreds of kilobytes across ~100 WebSocket messages. The host forwards raw PTY chunks and the frontend fed them to `terminal.write()` incrementally, so xterm's 1,000 ms synchronized-output safety timeout (armed at the first buffered row) measured network arrival plus batching. When it expired mid-frame, xterm abandoned atomicity and painted the partially rebuilt transcript, then walked through it as later chunks parsed. Independently, the scrollback wipe (`CSI 3J`) leaves xterm's internal user-scroll lock stale (upstream xterm.js#6046), which can pin the regrowing buffer at the top until an anchor clears it.

**Fix:** The write path reassembles synchronized frames at ingest (`web-ui/src/lib/terminal-frames.ts`): everything from `ESC[?2026h` to the first `ESC[?2026l` reaches xterm as exactly one write, which parses in one synchronous task — the timeout can never fire mid-frame. When Fullscreen is selected in Herdr Pi, Pi owns transcript history and viewport anchoring. Ordinary output keeps the 33 ms batching; malformed frames fail open within fixed bounds; the read-hold releases whole frames; and the zero-delta bottom anchor clears the stale scroll lock and re-commands the DOM position. ([REQ-TERM-021](../../sdd/spec/terminal.md#req-term-021-synchronized-output-frame-atomicity), [AD111](../decisions/README.md#ad111-synchronized-output-frames-are-delivered-atomically-at-the-write-boundary))

**Verify:** Run a long Pi session past one screen of transcript and trigger full replays (resize the terminal, or let above-viewport widgets update mid-stream): the screen must change old → new in one paint with no intermediate partial transcript. CI's `terminal-frames.test.ts` verifies frame assembly across split chunks, split markers, nesting, and fail-open bounds; `terminal.test.ts` verifies a split frame reaches xterm as exactly one write and that a held frame releases whole; `xterm-internals.test.ts` uses a fake core to assert zero-delta buffer/viewport dispatch and no repaint, not real stale-lock repair or resumed output-follow. Actual xterm stale-lock repair and subsequent output-follow remain unverified by the fake-core test.

### Claude Fullscreen TUI Does Not Scroll on Mobile

**Symptom:** After `/tui fullscreen`, desktop wheel scrolling works but a vertical swipe on mobile does not move through Claude's conversation history.

**Cause:** Fullscreen renders in xterm's alternate buffer, which has no terminal scrollback; Claude owns the history and consumes mouse-wheel reports. Codeflare's mobile gesture handler intercepted the touch first and called `terminal.scrollLines()` or sent arrow keys, while its tap-to-keyboard shield prevented xterm's native touch handler from forwarding a wheel report ([REQ-MOB-017](../../sdd/spec/terminal.md#req-mob-017-fullscreen-application-touch-scrolling) AC1).

**Fix:** Deploy a web UI where `attachSwipeGestures()` (`web-ui/src/lib/touch-gestures.ts`) detects an alternate buffer with wheel-capable mouse tracking and — while the keyboard is closed — dispatches line-mode `WheelEvent`s through xterm via its `scrollTouchLines()` helper, and where the floating page controls (`FloatingTerminalButtons.tsx`) also detect the alternate buffer and send PageUp/PageDown input instead of calling xterm scrollback APIs. With the keyboard open, vertical swipes deliberately send arrow keys instead of scrolling (the typing-mode scroll-lock, [REQ-MOB-005](../../sdd/spec/terminal.md#req-mob-005-swipe-gestures-send-arrow-keys-or-scroll) AC7). Keep the Gesture shield enabled so tapping the terminal still opens the mobile keyboard. `/tui default` remains an immediate workaround on older builds. ([REQ-MOB-017](../../sdd/spec/terminal.md#req-mob-017-fullscreen-application-touch-scrolling) AC1, [REQ-MOB-001](../../sdd/spec/terminal.md#req-mob-001-terminal-fully-usable-on-mobile-devices) AC7)

**Verify:** Enter `/tui fullscreen` on mobile and swipe vertically with the keyboard closed, then use both floating arrow controls. Conversation history should move in each direction while horizontal swipes still navigate the prompt; with the keyboard open, vertical swipes send arrow keys rather than scrolling. CI's `touch-gestures.test.ts` verifies keyboard-closed wheel routing and the keyboard-open arrow-key lock, and `FloatingTerminalButtons.test.tsx` verifies PageUp/PageDown input replaces normal-buffer scrolling only in the alternate screen.

### Agent Browser Notifications Never Appear

**Symptom:** The notification control is absent, enabling notifications in Settings shows no browser permission prompt (mobile), or Pi/Claude terminal activity produces no notification even after the permission is granted ([REQ-TERM-023](../../sdd/spec/terminal.md#req-term-023-away-only-agent-notification-delivery), [REQ-TERM-025](../../sdd/spec/terminal.md#req-term-025-per-device-notification-enrollment), [REQ-TERM-027](../../sdd/spec/terminal.md#req-term-027-service-worker-notification-display-and-navigation), [REQ-TERM-024](../../sdd/spec/terminal.md#req-term-024-pi-native-terminal-notification-producer), [REQ-TERM-026](../../sdd/spec/terminal.md#req-term-026-claude-native-terminal-notification-producer)).

**Cause:** Split by surface. (1) iOS exposes the Notification API only inside an installed Home Screen web app, never in a Safari tab, so a tab can neither prompt nor display. (2) On builds before the event-time session fix, a terminal that mounted before the sessions store populated never registered its OSC 777 handler, so no notification could fire for that terminal's lifetime. (3) Right after enabling, a still-installing service worker rejects `showNotification`, dropping the first notifications.

(4) A returning user's first session after a deploy could restore an extension tree that predates `native-notifications.ts`, because the relay only overwrote files already present and the Worker-side R2 seed of missing keys races the boot sync. (5) The authenticated notification config route can be unavailable, or the browser can hold no current Push subscription or a subscription that was never re-registered after server cleanup or VAPID rotation. (6) Claude and Pi emit immediate input-needed signals, but completion comes only from Herdr after every recognized Pi or Claude pane stays `idle` or `done` for ten minutes after work. Classic deliberately has no completion producer ([REQ-TERM-029](../../sdd/spec/terminal.md#req-term-029-herdr-status-gated-terminal-completion), [REQ-TERM-038](../../sdd/spec/terminal.md#req-term-038-herdr-semantic-status-owns-completion-readiness), [REQ-TERM-039](../../sdd/spec/terminal.md#req-term-039-herdr-completion-delivery-is-readiness-oriented)).

(7) Push display is best effort: OS focus modes, permission revocation, offline duration, battery policy, or a killed PWA can prevent presentation.

(8) If Settings stays on “Enabling notifications…”, check the browser’s address bar for a quiet permission prompt. Permission is requested directly on the click, before any network or worker wait. A successful config request alone does not establish where enrollment stopped: worker lookup, subscription lookup and worker registration can all stall before activation starts.

**Fix:** An absent control means sender configuration could not be loaded or Web Push is not configured ([REQ-TERM-025](../../sdd/spec/terminal.md#req-term-025-per-device-notification-enrollment)). Add the complete optional VAPID sender group and redeploy if Push delivery is wanted ([REQ-OPS-173](../../sdd/spec/operations.md#req-ops-173-deployment-notification-sender-validation)). On iOS, add Codeflare to the Home Screen (Share → Add to Home Screen), open it from there, and enable notifications in Settings — the hint marks this state.

For configured deployments, confirm `/api/notifications/config` succeeds for the authenticated user and enabling sends the current subscription to `/api/notifications/subscription`, without copying keys or subscription data into logs. Enable retries registration for an inactive worker and repairs stale local capability state in one explicit gesture. Settings shows Enabling/Disabling while ignoring duplicate gestures, reports enabled only after authenticated save, and retains the displayed enrollment if disabling fails. Retry after an error.

An unanswered permission prompt releases the switch after one minute. A late grant changes browser permission only; retry **Notify this device** to finish enrollment. During enable, configuration, worker lookup, subscription lookup, worker registration and activation each allow ten seconds. Activation follows the returned registration’s lifecycle and retains an active worker while an update waits. These deadlines do not cancel native subscription creation or authenticated writes, which can take longer. No service worker is unregistered and no global skip-waiting or claim is used.

The web UI registers the OSC 777 handler unconditionally and resolves the session at event time; without active signed curation, the baked-fallback relay backfills missing managed extensions from the mode-filtered image ([REQ-STOR-256](../../sdd/spec/storage.md#req-stor-256-image-seed-relay-cache-reuse-and-prewarm-priority) AC3–AC4). With signed curation active, inspect the installed compatible release; the relay restores only declared image companions. An authorized fresh session picks up the current image.

**Verify:** First keep the document visible, window focused, terminal view visible, originating session active, and terminal-one pane focused; the event must be suppressed. Then make at least one of those five predicates false on every connected client. Trigger a reviewed input-needed event, or let every recognized Herdr agent pane remain `idle` or `done` for ten minutes after work; exactly one local display or the bounded Push fallback is expected. Confirm permission is granted, a valid local subscription exists, and the authenticated config/subscription requests succeed.

`useTerminal.test.ts` covers five-factor disposition and late suppression. `agent-notifications.test.ts` includes native-boundary inactive repair, globally pending readiness with an active returned registration, activation transitions, active-plus-waiting updates, redundant/stalled failures, no writes after late activation, and save/rollback ordering. `SettingsPanel.test.tsx` includes deferred enable/disable outcomes, duplicate gestures and retries.

These cases do not establish device acceptance. Manually verify pending status, successful one-gesture enrollment, retry after activation failure, and retained enrollment after a failed disable on target devices. `herdr-agent-status.test.js` covers semantic-status timing and reconnects, and `entrypoint-governed-sync.test.js` covers bake backfill. End-to-end delivery and the observed Samsung failure remain unverified by these unit cases.

<a id="session-and-container-lifecycle"></a>
**Session and Container Lifecycle**

### Container start is rejected or returns to stopped

**Symptom:** Create/start returns a policy error, or start is accepted but `/api/container/startup-status` returns to `stopped` before services become ready.

**Cause:** Creation can reject the Enterprise agent allowlist or SaaS storage quota. Start can reject migration, an agent absent from the image, concurrent-session policy, or compute quota. The owner-scoped D1 query counts workload-owning transitional states before later admission, without an atomic reservation; simultaneous starts can exceed the nominal limit. Deployment `max_instances` is a separate platform ceiling. After acceptance, asynchronous startup failure must converge through confirmed, generation-fenced lifecycle evidence, never an inferred KV rollback.

**Fix:** Read the original response before retrying. Correct the named agent, migration, storage, session-policy, or compute-quota condition. After an accepted Start, a bare `stage: stopped` or an unconfirmed attempt does not confirm exit. Check the authoritative session list first. Then inspect startup logs (including `Failed to start container`) and confirm the deployment’s `MAX_INSTANCES` and resource profile. [Startup status](api-reference.md#container-lifecycle) describes the confirmation fields. Retry only after policy or platform capacity is available and owner-scoped lifecycle evidence permits admission. A confirmed stopped state is not evidence that startup reached readiness.

### Container Stuck at "Waiting for Services"

**Symptom:** Container startup remains on the Waiting for Services screen and never reports ready.

**Cause:** Initial R2 sync or PTY pre-warm has not completed; missing credentials, an unavailable bucket, or an entrypoint failure can keep the initialization flag absent.

**Fix:** Check `GET /api/container/startup-status?sessionId=xxx`, inspect `details.syncError`, verify the terminal process and R2 credentials, and inspect `/run/codeflare/sync/sync.log` plus container warnings.

The loading screen waits for both R2 sync and PTY pre-warm to complete before signalling ready.

**Port-wait timeout (container killed before reaching the loading screen):** Cloudflare kills a container that does not bind port 8080 within ~10-15s. Since PR #364 the terminal server binds port 8080 at the very start of `entrypoint.sh` - before R2 sync - so this should no longer occur. If it does, check that `node dist/server.js` in `/app/host` exits cleanly: `cat /run/codeflare/services/terminal.pid` then `kill -0 $(cat /run/codeflare/services/terminal.pid)`.

**Loading screen hangs after port binds:** If required R2 restore fails or times out, startup is blocked. Check `details.syncError` and `/run/codeflare/sync/sync.log` for the restore error. If required restore and managed policy are verified but `/run/codeflare/services/init-complete` is late, degraded PTY prewarm is eligible after 130 seconds (`PREWARM_INIT_WAIT_MS`).

### Dashboard metrics look stale or CPU exceeds 100%

**Symptom:** A running session's `metrics.updatedAt` is older than the normal 60-second publication cycle, or dashboard CPU is above 100%.

**Cause:** `updatedAt` advances only while the Container DO metrics alarm completes, so it can freeze during hibernation or a wedged alarm path and is not itself a liveness signal. CPU is normalized one-minute load average (`loadavg[0] / cpu count`), not sampled utilization; queued or uninterruptible work can validly exceed 100%.

**Fix:** Treat owner-scoped D1 lifecycle/generation as persisted authority, not KV metadata or metrics timestamps. While the session remains workload-owning, query `/api/container/startup-status`, inspect the authenticated no-start [runtime observation](api-reference.md#private-runtime-observation) through correlated Worker logs, and use `wrangler tail` to find timeout or `recoveryAttemptId` evidence. Treat CPU above 100% as pressure only when it remains elevated across samples and coincides with slow terminal/IDE responses, sync contention, or memory pressure; then identify the active build, agent, or sync workload before changing the resource tier.

### New Session Button Stuck on "Migrating" (Governed Mode)

**Symptom:** After toggling Governed Mode, the New Session button is disabled and labelled "MIGRATING" or "MIGRATING N%" when progress is known. In older builds it stayed that way for minutes even after the re-encryption had finished, clearing only on a manual page reload.

**Cause:** Governed Mode changes the target regime. Dashboard `ancillary-status` drives resumable work on eligible objects and verifies before committing the new regime. Workload ownership can defer it, and oversized objects can be skipped. Neither object count nor bytes establishes a completion time ([REQ-ENTERPRISE-020](../../sdd/spec/storage.md#req-enterprise-020-governed-mode-re-encrypt-migration-engine)).

While a migration is in progress the button can show `MIGRATING N%`. The Dashboard schedules `batch-status` after the previous lifecycle read settles: normally five seconds during migration, or one second during observed shutdown or pending Retry ([REQ-SESSION-244](../../sdd/spec/session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling)). A successful lifecycle read can trigger a separate `ancillary-status` refresh. Only that response updates migration progress; a lifecycle poll does not guarantee a new progress sample.

**Diagnose:** With authorization, use the Cloudflare dashboard’s Workers KV viewer for the deployment’s bound namespace to read `r2-regime:<bucket>` for the same bucket. Record only the status, `halted` flag, regime, generation, and `updatedAt`. A verified policy transition returns to `ready` at the target regime with an advanced generation ([REQ-ENTERPRISE-020 AC5](../../sdd/spec/storage.md#req-enterprise-020-governed-mode-re-encrypt-migration-engine)). Verified mixed recovery returns to `ready` at the original regime and generation. <!-- @impl: src/lib/r2-migration.ts::advanceMigrationChunk -->

For `migrating` or `mixed-recovery`, compare phase, cursor, progress counters, and `updatedAt` across observations. Check `lastError`, retry count, and the lease if work stops advancing. After the verification retry ceiling or detected key rotation, `halted: true` suppresses the percentage. Dashboard polling still reports the halt but no longer schedules migration work ([halt projection and scheduling](../../src/routes/session/lifecycle.ts), [migration driver](../../src/lib/r2-migration.ts)). <!-- @impl: src/routes/session/lifecycle.ts::app.get --> <!-- @impl: src/lib/r2-migration.ts::advanceMigrationChunk -->

**Fix:** Let active work finish; an interrupted but non-halted chunk can resume after its lease expires. When the dashboard says **MIGRATION HALTED**, use [Retry migration and refusal guidance](storage-and-sync.md#retry-a-halted-storage-migration). Lease expiry alone does not clear a halt. The [migration acceptance check](storage-and-sync.md#req-enterprise-021-migration-progress-acceptance) distinguishes a UI update from verified completion.

<a id="storage-and-vault"></a>
**Storage and Vault**

### R2 Sync Issues

See [Storage & Sync - Troubleshooting](storage-and-sync.md#troubleshooting).

### Zombie Container

`collectMetrics` detects idle expiry and handles ordinary idle teardown. For an enrolled Hermes generation, verify acceptance in the same-generation D1 shutdown job, then check the bucket queue alarm for progress. The alarm can be armed before acceptance. See [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) and [Teardown orchestration](container.md#teardown-orchestration). <!-- @impl: src/container/index.ts::enqueueHermesShutdown --> SDK expiry is only a fallback; `onStop()` is not native exit proof. After owner/generation checks, confirmed or explicitly fenced states retire schedules; uncertain stops re-arm `collectMetrics` at 5 seconds for automatic-stop recovery or 60 seconds otherwise. Alarm failure is logged/propagated without releasing D1 ownership. Correlate generation, shutdown fence, D1 state and retry-alarm evidence; never infer cessation from an absent alarm or clear ownership to repair it ([REQ-SESSION-018](../../sdd/spec/session-lifecycle.md#req-session-018-d1-lifecycle-evidence-is-generation-fenced) AC7; `src/container/container-lifecycle.ts::onStop`).

### Secrets Lost After Worker Deletion

**Symptom:** A recreated Worker starts without credentials that were configured before deletion.

**Cause:** `wrangler delete` removes the Worker's secrets with the deployment.

**Fix:** Restore each required secret with `wrangler secret put` before using the recreated Worker.

### R2 Bucket Cleanup on User Deletion

Follow the [Authentication offboarding contract](authentication.md#offboarding-handoff) for explicit user removal, ordering and retained retry authority. Setup reconfiguration never invokes this destructive workflow. Ordinary GitHub disconnect is best effort; strict offboarding is not. Provider credentials are stored in KV, not R2; encryption applies only when the platform key is configured.

For bucket-specific diagnosis, `cleanupUserData()` reads encrypted `r2token:{email}` through `getAndDecrypt()`; raw `KV.get('json')` fails on the `v1:...` ciphertext prefix when `ENCRYPTION_KEY` is set. Bucket emptying uses worker-level R2 credentials with S3 `ListObjectsV2` + `DeleteObjects`, then Cloudflare API deletion. Deletion gets one attempt if no objects were deleted, or up to three after deleting objects. Only `BucketNotEmpty`/“not empty” responses are retried, with 2-second then 3-second waits, not exponential/general-error retries.

If worker-level R2 credentials are missing, emptying is skipped; an emptying error is logged and deletion is still attempted. Unconfirmed bucket deletion blocks cleanup with `503 user_cleanup_incomplete`, retaining scoped-token identity and user/control KV for authorized retry. Inspect partial effects before retry: scoped-token revocation may already have succeeded. A warning or session count is not complete teardown evidence.

<a id="agent-runtime-review-and-ci"></a>
**Agent Runtime, Review, and CI**

<a id="preseed-common-issues"></a>
### Preseed common issues

Delivery, manifest, compiler and mode ownership remain in [Agent Environment](preseed.md#troubleshooting); symptom-led correction lives here. Do not modify runtime policy or user settings merely to manufacture a verification result.

- **Attribution blocking not working:** inspect `~/.claude/settings.json` PreToolUse entries for `block-attributed-commits.sh`, its installed script under `~/.claude/plugins/codeflare-hooks/scripts/`, and the startup `SETTINGS_CONFIG` merge.
  - Two matcher entries cover Bash and the pipe-alternated `mcp__context-mode__ctx_execute|mcp__context-mode__ctx_batch`; Bash predicates cover `Bash(git *)` and `Bash(gh *)`.
  - If `gh pr create` bypasses attribution in context-mode, correct managed delivery through authorized startup and verify that same path.
- **Review-spawn enforcement not firing:** use [review completion recovery](#review-completion-prompt-or-fix-is-missing), never recreate retired checkpoint files.
- **Default mode has Advanced-only managed hooks:** inspect active `SESSION_MODE`, manifest membership and image-owned settings assembly. Core/user-owned hooks may legitimately remain.
  - Restore only current Codeflare-owned entries through managed startup; never delete `.hooks` or unrelated custom settings. Verify the resulting mode-scoped managed entries.
- **`/dev/fd/63: No such file or directory` from a custom hook:** process substitution can fail when `/proc/self/fd` is unavailable.
  - Most hooks use here-strings; the shared `scripts/lib/lane-classifier.sh::compute_required_lanes` deliberately retains `done < <(git diff -z ...)` with `read -d ''` to preserve NUL delimiters.
  - For a custom hook, assess a here-string alternative and its NUL-stripping tradeoff before changing it; command substitution cannot preserve those delimiters. Verify with that custom runner, not by weakening the managed lane classifier.
- **Stop hook spawns all three lanes on doc-only work:** both `enforce-review-spawn.sh` and `git-push-review-reminder.sh` source `scripts/lib/lane-classifier.sh` relative to the hooks plugin.
  - Source is `preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/lane-classifier.sh`; inspect the matching installed path.
  - A conservative/empty classification can select `code-reviewer spec-reviewer doc-updater`; a missing helper must not be treated as proof of successful classification (the current Stop hook exits if sourcing fails).
  - Restore the complete plugin payload through authorized startup/full sync, then verify lane selection.

<a id="resetting-review-spawn-checkpoints"></a>
<a id="review-completion-prompt-or-fix-is-missing"></a>
### Review completion prompt or Remediation is missing

Check an advanced SDD checkout whose local branch and full `HEAD` exactly match an open PR to `main`, `master` or `develop`. GitHub lookup failure, detached state, unrelated push ref and other bases fail closed. Completion lives under `~/.codeflare/review-state/v1`, not `.git`; do not repair legacy acknowledgement/plan/CI/count/bypass/cache files. An exact valid marker suppresses the dialog. Invalid/expired markers act as absent; first root startup prunes them and retains ten per repository/branch.

Pi uses SessionStart and supported shell-result exposure. Claude registers `git-push-review-reminder.sh` for SessionStart, PreToolUse, PostToolUse and PostToolUseFailure. Inspect all four entries, helper/classifier under `scripts/lib/`, and writable `${CODEFLARE_REVIEW_SESSION_DIR:-/run/codeflare/review-session}`. PreToolUse snapshots merge state; failure clears the failed snapshot. The retired review mutation gate stays absent; attribution/local-build guards remain.

A Pi Web review prompt that times out defaults to **Launch review**, never **Mark review complete**. Cancel and abort do nothing. Pi revalidates the clean checkout and exact PR before launching. Only verified delivery inherits CI. For a missed `develop` promotion, the SHA-pinned GitHub REST merge receipt, merged PR, source completion and promotion head must agree. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

For a missed push, verify that one push produced one successful update to the PR branch. Match Git’s reported destination to the current push URL and the verified PR head repository, even for a pinned URL. A destination header alone or an up-to-date ref proves no update. Stop if evidence is missing, ambiguous or changed. If GitHub lagged, wait until the same repository, PR, base and branch show the expected full SHA. The reviewed promotion above uses its merge receipt instead. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::updatedRepository --> <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::samePushDestination -->

Confirm that an eligible automatic delivery failed or its review is stuck. For a failed review, use any eligible lane replacement first. Only recover after all workers have settled, no replacement can proceed and no user stop or prior recovery applies. An exact completion marker or an event that never triggers review is not a failure. If uncertain, wait. Verify the clean, exact PR checkout and confirm no conflicting review work or consent is pending, including for another head.

Push one empty commit to the same PR branch and end the turn for the ordinary launcher. Recovery succeeds only when the launcher delivers one ordinary review boundary plan for the new exact head. If no eligible plan appears, stop: do not push again or launch reviewers manually. This is launcher recovery, not an empty Remediation commit. See [REQ-AGENT-036](../../sdd/spec/agents.md#req-agent-036-pr-boundary-review-trigger-conditions).

A Claude round runs headless lanes through `run-review-lane.sh`; caller `--range`/`--base` is authoritative and the runner does not read completion state. Stop reads only transcript bytes after current SessionStart offset. Failed/stopped lanes advance the offset without emitting completion; use the next supported exposure. Pi reload discards the active round: delayed persisted notifications cannot recover partial completion. A fresh review round uses the current exact identity, terminal reviewer evidence, terminal exact-head CI when required, and canonical mutation-free triage ([REQ-AGENT-244](../../sdd/spec/agents.md#req-agent-244-exact-round-review-completion)).

If an active local Pi round reports a finished monitor without a verified verdict, retrieve that completed launch’s full result. If no exact-head verdict is recoverable, wait for settlement before replacing only that monitor through the original plan’s CI resolver. After a user stop or three consecutive watchdog timeouts, hold triage without retrying or repeating reviewers. Generic completion cannot authorize triage or Remediation ([REQ-AGENT-170](../../sdd/spec/agents.md#req-agent-170-joint-review-and-ci-triage)). Reopening instead starts a fresh round. Include CI only if the saved delivery still verifies and CI is required. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::registerReviewEnforcement -->

CI monitors wait for all observed exact-head terminal checks/workflows, then the complete terminal fingerprint across two polls, rather than returning on the first failed row. Failure evidence includes all failed/cancelled rows ([REQ-AGENT-068](../../sdd/spec/agents.md#req-agent-068-independent-pi-ci-monitoring), [REQ-AGENT-070](../../sdd/spec/agents.md#req-agent-070-claude-on-demand-ci-monitoring-policy), [REQ-AGENT-125](../../sdd/spec/agents.md#req-agent-125-pi-ci-result-and-launch-checkpoint)).

A CI-only plan has neither joint triage nor Remediation. <!-- @impl: preseed/agents/pi/extensions/review-enforcement.ts::sendLaunchMessage -->

If Remediation is absent from a local review round, verify every required reviewer result. For required CI, recover the exact monitor launch’s full result and match the `CI_RESULT` against the repository, PR, and head. Local Pi accepts a Bash watchdog timeout only in the exact launch’s successful native notification and only if the result has no `CI_RESULT` marker. A completed or stopped badge alone is not a verdict. A stopped monitor can still supply an already emitted `CI_RESULT` with the exact identity. If neither qualifying result is present, report missing evidence without submitting triage ([REQ-AGENT-170](../../sdd/spec/agents.md#req-agent-170-joint-review-and-ci-triage)).

In a local Pi review round, `submit_review_triage` posts the table even when CI is skipped. It fills the CI row only when CI is required. Pi can issue Remediation at a later completed tool-free boundary after revalidating the exact PR and clean checkout. Clean read-only inspection does not require resubmission. A table typed into chat does not unlock Remediation ([REQ-AGENT-214](../../sdd/spec/agents.md#req-agent-214-premature-review-triage-correction)). In [Claude](../../sdd/spec/agents.md#req-agent-104-review-acknowledgement-requires-a-published-verdict), include one row per finding across required lanes and omit filler for clean lanes. Keep the table shape for a clean round, and include the exact CI failure or timeout row when applicable.

At Remediation delivery, Pi warns about PR revalidation or marker write/verification failures when UI notifications are available ([REQ-AGENT-244 AC6](../../sdd/spec/agents.md#req-agent-244-exact-round-review-completion)). If GitHub verification or marker storage recovers, settlement can retry only while the same boundary remains eligible. After an intervening tool turn, end a fresh completed tool-free turn; clean published triage stays valid. A changed or no longer eligible PR closes the round. If a report is superseded, follow [local Remediation recovery](preseed.md#local-pi-fix-delivery) for an open or closed round. Verify completion separately.

Marker writes acknowledge locally before ordinary R2 cadence/final sync, with no review-specific sync. Another clone/device may ask again before convergence; that is safer than claiming undurable completion ([REQ-STOR-027](../../sdd/spec/storage.md#req-stor-027-review-completion-marker-sync)).

<a id="chrome-in-ci-ubuntu-2204"></a>
### Chrome in CI

**Symptom:** Chromium installation exits successfully, but CI has no usable browser executable.

**Cause:** On Ubuntu runners where Chromium is supplied through Snap, `apt install chromium-browser` installs a snap wrapper; GitHub Actions runners do not provide the snapd environment it needs.

**Fix:** Install Chrome through Puppeteer, then install its required shared libraries individually.

```bash
npx puppeteer browsers install chrome
sudo apt-get install -yqq --no-install-recommends \
  libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
  libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 \
  libgbm1 libpango-1.0-0 libcairo2 libasound2 libxshmfence1 \
  libxfixes3 libx11-xcb1 libxext6 libxi6 libxtst6 libxcursor1 \
  fonts-liberation
```

**Note:** Package names differ between Ubuntu releases. Use the packages for the runner image pinned in the owning workflow.

### Pi Extension Packages Missing After Restart

**Symptom:** A Pi package installed during a session is missing after container restart.

**Cause:** Fast Start ON sets Pi offline, preventing installation of configured user-added packages absent from the image cache ([REQ-AGENT-012](../../sdd/spec/agents.md#req-agent-012-fast-cli-start-configurable)).

**Fix:** Disable Fast Start and restart the session so Pi can restore missing configured packages, then re-enable Fast Start if desired. This permits missing-package installation, not a forced bulk extension update. Do not change image-owned managed package pins.

### Managed Environment Is Stale, Degraded, or Update Pending

**Requirements:** [REQ-SETUP-013](../../sdd/spec/setup.md#req-setup-013-managed-environment-configuration), [REQ-SETUP-014](../../sdd/spec/setup.md#req-setup-014-managed-repository-credential-boundary), [REQ-STOR-020](../../sdd/spec/storage.md#req-stor-020-managed-environment-reconciliation), [REQ-STOR-259](../../sdd/spec/storage.md#req-stor-259-managed-reconciliation-admission), [REQ-STOR-023](../../sdd/spec/storage.md#req-stor-023-managed-release-status-projection), [REQ-STOR-040](../../sdd/spec/storage.md#req-stor-040-managed-release-discovery-freshness), [REQ-STOR-024](../../sdd/spec/storage.md#req-stor-024-managed-release-application)

**Symptom:** Setup or the dashboard reports stale, degraded, or update-pending managed curation, or a published private change does not appear.

**Cause:** Stale means no GitHub freshness check completed inside the five-minute window. Degraded means GitHub, PAT decryption, release validation, or the deployment cache was unavailable. Update pending means persisted container state still owns the user bucket, state lookup failed closed, or no compatible verified active release exists—even when an older protected release remains applied. KV status and LIST metadata alone do not decide ownership. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease --> <!-- @impl: src/lib/session-helpers.ts::hasOwningSessionContainer --> <!-- @impl: src/routes/session/lifecycle.ts::app -->

**Fix:** For stale or degraded state, leave the dashboard open through later background refreshes. Foreground validation and background resolution can both search compatible immutable history after a latest-release runtime mismatch, bounded to ten pages of 100 records (1,000 total). `requireFresh` changes cache freshness and error propagation, not history eligibility. Discovery stays off the D1-only batch-status hot path; normal freshness caching avoids repeated scans. Confirm repository access, signer identity, R2 credentials, and the exact two managed assets with GitHub SHA-256 digests. <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease -->

For update pending, stop every session for that user; reconciliation requires no D1 workload owner: `starting`, `running`, `unreachable` and `stopping` retain ownership, while `stopped` is terminal. `stopped_with_code` is an SDK alias, not a persisted D1 state; stale KV metadata is not authority. If it remains pending, inspect persisted-state lookup failures before changing KV—unknown state deliberately blocks mutation. For a missing private change, confirm the latest immutable non-draft release matches the deployed runtime hash, Setup repository, and signer. Discovery uses dashboard refresh, not image deployment or container restart. <!-- @impl: src/lib/session-helpers.ts::hasOwningSessionContainer --> <!-- @impl: src/lib/remote-curation.ts::resolveManagedEnvironmentRelease -->

During a pending managed update, ordinary-file uploads and deletions outside managed namespaces remain available. Requests that may affect managed resources, including ancestor-prefix deletions and mixed selections, remain blocked until reconciliation completes. Browsing and downloads continue subject to administrator restrictions; encryption-migration locks still apply to mutations. Retry blocked requests after reconciliation completes. <!-- @impl: src/lib/managed-storage-guard.ts::guardManagedStorageMutation -->

If the dashboard continuously returns to `Upgrading` and Workers Observability shows automatic requests using `POST /api/storage/seed/agent-configs`, the deployment still has the old full-overwrite path. Deploy the version with `POST /api/storage/seed/agent-configs/upgrade`; do not remove release files, change modes, rotate the signer, or republish the same release. <!-- @impl: src/routes/storage/seed.ts::default -->

The corrected route compares the target and, when available, applied cached bundles. Missing valid applied history uses marker-resumable full-target planning. Otherwise, it mutates added or release-changed paths and repairs release-identical paths only when they retain an interrupted-target marker. Manual Recreate still rewrites every desired object through `/api/storage/seed/agent-configs`. A successful final applied stamp ends `UPGRADING` on the next status poll. <!-- @impl: src/lib/remote-curation.ts::verifyManagedReleaseStream --> <!-- @impl: src/lib/r2-seed.ts::reconcileAgentConfigs --> <!-- @impl: src/routes/storage/seed.ts::reconcileAgentConfigsForRequest -->

**Immutable-resource requirements:** [REQ-SETUP-015](../../sdd/spec/setup.md#req-setup-015-managed-resource-persistence-controls), [REQ-SETUP-016](../../sdd/spec/setup.md#req-setup-016-managed-resource-policy-safety), [REQ-STOR-029](../../sdd/spec/storage.md#req-stor-029-managed-resource-reconciliation), [REQ-STOR-030](../../sdd/spec/storage.md#req-stor-030-managed-resource-policy-loading), [REQ-STOR-031](../../sdd/spec/storage.md#req-stor-031-managed-resource-container-sync), [REQ-STOR-032](../../sdd/spec/storage.md#req-stor-032-exclusive-managed-resource-boundaries), [REQ-ENTERPRISE-027](../../sdd/spec/security.md#req-enterprise-027-managed-resource-admission-and-transport), [REQ-ENTERPRISE-028](../../sdd/spec/security.md#req-enterprise-028-managed-resource-request-classification), [REQ-ENTERPRISE-029](../../sdd/spec/security.md#req-enterprise-029-managed-resource-egress-enforcement), [REQ-ENTERPRISE-030](../../sdd/spec/storage.md#req-enterprise-030-managed-resource-storage-enforcement)

For immutable-resource update pending, confirm Enterprise mode, Strict Gateway Egress, the `EGRESS` binding, the applied `resourcePolicy` and `managedPathsDigest`, and the exact `.codeflare/managed-paths.json` object. Do not hand-edit its bytes or applied stamp. Policy changes roll out per user without draining the deployment: existing sessions retain their applied policy, while new starts and potentially managed Storage mutations wait until that user's sessions stop and managed reconciliation completes ([REQ-SETUP-232](../../sdd/spec/setup.md#req-setup-232-managed-resource-policy-rollout-admission)).

Switching from `exclusive` to `immutable`, or from protected mode to `mutable`, takes effect only after reconciliation stamps the weaker policy; deleting the index first leaves session starts and potentially managed Storage mutations fail-closed. Filter tampering inside a container can cause repeated bisync `403` failures but cannot persist protected mutations; replace the container or restore the filter rather than weakening Worker enforcement ([REQ-STOR-029](../../sdd/spec/storage.md#req-stor-029-managed-resource-reconciliation), [REQ-STOR-031](../../sdd/spec/storage.md#req-stor-031-managed-resource-container-sync), [REQ-ENTERPRISE-029](../../sdd/spec/security.md#req-enterprise-029-managed-resource-egress-enforcement), [REQ-ENTERPRISE-030](../../sdd/spec/storage.md#req-enterprise-030-managed-resource-storage-enforcement)).

### Pi Todo Tasks Disappear After Subagent Activity

**Symptom:** The foreground `/todos` list resets to `No tasks` after a background reviewer or other child session starts, compacts, changes tree, or shuts down, even though an earlier valid todo snapshot remains in the foreground transcript.

**Cause:** Images predating the upstream `@juicesharp/rpiv-todo` session-isolation fix use one module-level task cell for every Pi session unless the retired [AD100](../decisions/README.md#ad100-pin-the-upstream-rpiv-todo-session-isolation-fix) override patched it. A child lifecycle replay can overwrite the foreground cell with the child's empty list.

**Fix:** Redeploy an image containing [REQ-AGENT-081](../../sdd/spec/agents.md#req-agent-081-rpiv-todo-session-isolation)'s reviewed rpiv-todo pin, which ships session-keyed task state upstream. The [temporary completion guard](../references/pi-packages.md#todo-validation) does not replace that store.

### Validator is unavailable or a task returns to pending

**Symptom:** The Validator button stays disabled, or a completed task returns to pending.

**Cause:** [Validator](../../sdd/spec/agents.md#req-agent-341-optional-todo-validation) requires the image's completion hook and background queue. Vibe also needs a current workflow snapshot for the Chat writer. A task can return to pending because the reviewer found a gap or could not verify the work.

**Fix:** Run `/validator` in the affected conversation.

- If it reports unavailable, verify the image revision and loaded seed separately. Deploy a compatible image and matching seed; a seed update alone cannot install the hook or queue. Do not edit the installed npm tree.
- If the command works but Vibe is disabled, reconnect the writing Chat and wait for fresh workflow state. Compare the button with the command again.
- For a pending task, use `todo get` on the same ID. If `reopened`, fix the reported gap. If `unverified`, resolve the evidence or review failure without assuming a product defect. Rerun the named checks before resubmitting.
- `Review cited unknown evidence` means the reviewer used an ID missing from this packet. References like `result/0` apply only to this review. Don’t change requirements or repeatedly resubmit unchanged work to bypass the error.

Verify with [task validation acceptance](preseed.md#task-validation-acceptance).

### Pi Web Search Crashed the Session

**Symptom:** Asking Pi to search the web killed the whole session (process exited) on an older image.

**Cause:** Images predating the upstream `pi-web-access` curator fix combined the default interactive `summary-review` workflow with a headless container and an upstream fallback error, so failure to open the curator browser could crash Pi.

**Fix:** Redeploy an image with [the upstream web-access fix](https://github.com/nicobailon/pi-web-access/releases/tag/v0.14.0) or later, which fixes the fallback error. Codeflare still creates `~/.pi/web-search.json` with `{"workflow": "auto-summary"}` when absent because browser approval cannot function headlessly; an existing user choice remains untouched.

<a id="common-failure-modes"></a>
## Failure Index

| Symptom | Cause | Fix |
|---------|-------|-----|
| Container won't start | Missing R2 credentials | `wrangler secret list` then `wrangler secret put` |
| `403 Forbidden` on R2 | Expired credentials | Regenerate in CF dashboard |
| Container killed before loading screen | Port 8080 did not bind in time | Check `/run/codeflare/services/terminal.pid`; verify `node dist/server.js` started |
| Loading screen hangs indefinitely | `/run/codeflare/services/init-complete` never written (sync stalled or pre-flag entrypoint step crashed) | Check `/run/codeflare/sync/sync.log`; verify R2 credentials; check container logs for `[entrypoint] WARNING:` lines. See [REQ-SESSION-015](../../sdd/spec/session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition). |
| WebSocket fails with close code 4503 (`container-stopped`) | Owner-scoped D1 session lifecycle is `stopping` or `stopped` | A confirmed session stop does not count against the WS rate-limit budget (see [WebSocket Rate Limit](security.md#websocket-rate-limit-req-sec-007)). A D1-owning session returns retryable 1013 if no-start health verification fails; a verified survivor may forward despite stale SDK state. |
| WebSocket fails with close code 1013 (`container-warming-up` or `container-unreachable`) | Readiness is unverified, or a forward to the existing container failed after a successful health probe | See [note](#websocket-fails-with-close-code-1013) for separate diagnostics. |
| Session stays `running` but terminal, `/activity`, and `/health` all stop responding, or the SDK monitor reports `Network connection lost` | Both routes share port 8080 and one Node event loop. Failure may be the DO attachment, container network, listener, CPU starvation, host wedge, or a vanished container; `running`, `ptyAlive`, and a WebSocket `101` alone do not prove a functioning workload. | [REQ-SESSION-021](../../sdd/spec/session-lifecycle.md#req-session-021-unreachable-container-transport-initiates-coordinator-reconstruction) and [REQ-SESSION-022](../../sdd/spec/session-lifecycle.md#req-session-022-transport-recovery-is-confirmed-and-bounded) permit at most two coordinator resets. Monitor loss enters recovery immediately; failed probes require three confirmations. Correlate `recoveryAttemptId` across logs. Exhaustion retains D1 workload ownership without billing or inferred stop; probe existing runtime through no-start. Confirm termination only through resolved low-level exit monitoring or awaited destroy. |
| Session shows `stopped` on the dashboard but container is actually running | `onError` fired on a transient platform event (deploy-roll, monitor blip) and a prior clobber-race guard prevented `collectMetrics` from correcting the status | See [note](#session-shows-stopped-on-the-dashboard-but-container-is-actually-running). |
| Session remains `stopping` after a stop request | `stopping` can describe queued save or merge work, not just native teardown. | Wait for an active phase to settle. If it does not, follow [Stop and save diagnostics](#stop-and-save-diagnostics). |
| Zombie restarts | Stale DO state | Self-terminates via missing-identifiers guard |
| Stop/delete loses the session's recent edits — the next session restores stale or empty state (transcripts, credentials, config missing) | See note below. | See [note](#stop-delete-loses-the-session-s-recent-edits-the-next-session-restores). |
| Deleted session reappears | Lifecycle projection or deletion/recovery evidence disagrees | Correlate owner-scoped D1 row, generation and termination intent. `confirmMonitoredExit` confirms generation-bound stop after intent/boundary fencing. SDK `onStop` only reads D1 and adjusts schedules; it never confirms exit or inserts a session. Clearing operational identifiers in `destroy` is not persistence authority. |
| Container dies during active use | Auth issue on internal paths | Verify `/activity` in `AUTH_EXEMPT_PATHS` in `host/src/auth-check.ts` |
| Container sleeps before configured timeout | Persisted preference or tick resolution differs from expectation | Each tick resolves fresh `sleepAfter` from DO storage ([REQ-OPS-017](../../sdd/spec/operations.md#req-ops-017-sleepafter-fail-safe-invariants) AC2). Missing values, unsupported strings, and failed reads select the 12h fail-safe rather than a stale shorter value. Compare the warning and resolved tick policy with the saved Settings preference; malformed non-string storage is a separate validation gap. |
| Container sleeps later than its configured timeout | The idle check may have selected the 12h fail-safe | Check the resolved policy and provenance in the idle decision log. Settings saves the account preference; the next Start transfers it to the Durable Object. Saving Settings alone does not immediately update a running container's timeout ([REQ-SESSION-014](../../sdd/spec/session-lifecycle.md#req-session-014-user-configurable-auto-sleep-timeout-in-settings) AC4). |
| Claude Code reports "Settings Error: matcher Expected string, but received null" | `settings.json` hook entry has `matcher: null` (written by Claude Code's own self-install for `context-mode-cache-heal`); old entrypoint versions passed it through unchanged | Fixed automatically by entrypoint.sh since PR #299. Redeploy (re-run `entrypoint.sh`) to pick up the fix. |
| Claude Code reports a "SessionStart hook error" with "Permission denied" in container logs | A hook in `~/.claude/hooks/` is registered by bare path and spawned through its shebang, but R2 carries object content and modification time, not POSIX modes, so the sync that restored or rewrote it dropped the exec bit | Repaired automatically. entrypoint.sh restores the bit at startup and after every successful bisync ([REQ-STOR-002](../../sdd/spec/storage.md#req-stor-002-file-persistence-across-sessions) AC4). A running session recovers within seconds; no redeploy is needed. |
| The hook named in that error is `context-mode-cache-heal.mjs` | An older context-mode self-installed it to repair symlinks under `~/.claude/plugins/cache/`. This product installs context-mode from npm and registers it as an MCP server directly, so that cache is never populated and the hook is inert here | Removed, not repaired: the object is retired from the bucket and the registration is pruned from `settings.json` on the next container start ([REQ-STOR-019](../../sdd/spec/storage.md#req-stor-019-seeded-files-are-marked-and-retired-ones-are-removed) AC6, [REQ-AGENT-099](../../sdd/spec/agents.md#req-agent-099-agent-settings-and-plugins-assembled-at-container-start) AC6). |
| A Pi skill requests a missing `ctx_*` tool after `/ctx off` or inside a subagent | Context-mode is optional in the root and intentionally absent from in-process subagents. | Use the documented native fallback. Reviewers consume the same packet through Bash/Node; web retrieval falls back to `fetch_content`/`get_search_content`. The work set must not narrow. |
| Pi memory climbs while many `context-mode/server.bundle.mjs` children remain under one Pi PID | The Pi process predates the foreground-owner guard, or settings still autoload context-mode as a bare package extension so in-process subagents initialize competing bridges. | Deploy the corrected seed, confirm the context-mode package entry is `{ "source": "npm:context-mode@<pinned>", "extensions": [] }`, then fully restart Pi once to reap already-orphaned helpers. `/reload` alone cannot reclaim bridge handles lost before the guard loaded. |
| Container start rejects with 500: sleepAfter required | `buildSetBucketNameBody` missing value | The `/start` route failed to resolve the user's effective `sleepAfter` before calling the internal setup helper. Check that Start passed the saved value or its 1h default into the configuration helper. The timeout no longer depends on tier ([REQ-SESSION-014](../../sdd/spec/session-lifecycle.md#req-session-014-user-configurable-auto-sleep-timeout-in-settings)). |
| Phantom container on session switch | Reconnect scope issue | Ensure `activeSessionId` filter passed to `reconnectDisconnectedTerminals()` |
| Character doubling in terminal | Handler not disposed on reconnect | Dispose `inputDisposable` before creating new handler in `connect()` |
| Container returns 503 on all authenticated endpoints | `CONTAINER_AUTH_TOKEN` not set | Security default-deny. Token is set automatically by the DO via `crypto.randomUUID()` on lifecycle start. If missing, verify DO `updateEnvVars()` runs before `startAndWaitForPorts()` |
| `graphify: command not found` in terminal ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify)) | System-PATH symlink absent in the image, or entrypoint self-heal did not run | See [note](#graphify-command-not-found-in-terminal). |
| Enterprise Mode: LLM calls fail with TLS certificate errors | Cloudflare containers CA not found or not trusted | See [note](#enterprise-mode-llm-calls-fail-with-tls-certificate-errors). |
| Enterprise Mode: agent fails with opaque "Connection error" but `curl https://api.openai.com` from the same container succeeds | See note below. | See [note](#enterprise-mode-agent-fails-with-opaque-connection-error-but-curl-http). |
| Enterprise Mode: LLM calls return 503 / 401 / authentication errors | Missing or invalid `AIG_GATEWAY_URL`, or missing/incorrect `AIG_TOKEN` | A missing/malformed URL now returns bounded 503 through the always-wired interceptor; it never falls through direct. (1) Check Setup and deploy secrets for `AIG_GATEWAY_URL` and `AIG_TOKEN`. (2) `wrangler tail` must show the pre-start registration; a registration exception aborts startup. (3) Verify the account/gateway path and required token scopes. |
| Enterprise Mode: agent hits a non-OpenAI provider error (e.g. Pi → AWS Bedrock `UnrecognizedClientException`), uses the wrong model, or **no request reaches the AI Gateway** (empty gateway logs) | Pi auto-bound a built-in provider (amazon-bedrock, falsely "authenticated" by R2 keys exported as `AWS_*`) instead of the gateway, signing a SigV4 call to AWS that never hit `api.openai.com`; or the dynamic-route catalog/default is unconfigured in Setup | See [note](#enterprise-mode-agent-hits-a-non-openai-provider-error-uses-the-wrong). |
| Enterprise Mode: agent retries every streamed reply and token usage multiplies (Pi logs `Stream ended without finish_reason`) | The AI Gateway dynamic route ends streaming responses with `finish_reason: null` then `[DONE]`, omitting the terminal `stop`/`tool_calls` chunk that OpenAI-wire agents require; the agent treats the stream as truncated and retries (≈3×), multiplying token cost | See [note](#enterprise-mode-agent-retries-every-streamed-reply-and-token-usage-mul). |
| Enterprise Mode: the Vault editor never loads / SilverBullet service worker fails to register (browser console shows a redirect on `service_worker.js`, 302 to `*.cloudflareaccess.com`) | The host-wide Cloudflare Access app 302s the credential-less `service_worker.js` registration fetch to the IdP login before the Worker's [REQ-VAULT-017](../../sdd/spec/vault.md#req-vault-017-silverbullet-native-service-worker) short-circuit can run | See [note](#enterprise-mode-the-vault-editor-never-loads-silverbullet-service-work). |
| `mcp__graphify__*` tools not visible in Claude Code ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify)) | Plugin manifest absent or `~/.claude.json` malformed | Check plugin delivery and the lazy MCP wrapper path; see [MCP configuration](#graphify-command-not-found-in-terminal). |
| `mcp__graphify__*` tools return empty results on a fresh session ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify)) | Neither the current checkout nor the Vault supplies a graph, or the available evidence has no match | Check the [query sources](vault.md#graph-publication-and-merge-req-vault-004) on an explicit tool call. A graphless checkout can still return Vault results. Startup and clones never probe or build graphs. |
| `mcp__graphify__*` returns answers from the wrong repo ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify)) | The request targets another checkout or Claude has an outdated checkout hint | See [note](#mcp-graphify-returns-answers-from-the-wrong-repo). |
| Pi emits no review request after expected PR-boundary work ([REQ-AGENT-036](../../sdd/spec/agents.md#req-agent-036-pr-boundary-review-trigger-conditions), [REQ-AGENT-171](../../sdd/spec/agents.md#req-agent-171-user-scoped-review-completion-and-common-consent), [AD98](../decisions/README.md#ad98-pi-pr-review-uses-visible-session-scoped-agents)) | The command failed or is unsupported, the session is a child, SDD is absent or transitioning, the fresh PR is not open against `main`/`master`/`develop`, GitHub has not yet reported the exact local head, or the [pipeline receipt](preseed.md#pi-rest-pr-creation) no longer matches the PR base. | If the warning offers recovery, re-expose the same checkout and head, then choose **Launch review**. CI requires verified delivery and applies only when required ([REQ-AGENT-171 AC4](../../sdd/spec/agents.md#req-agent-171-user-scoped-review-completion-and-common-consent)). Retargets or unverifiable REST records can offer ordinary consent only for eligible, unmarked heads, without recovered CI. Generic warnings don’t offer recovery. For pinned pushes, check [PR head repository attribution](preseed.md#pi-pinned-push-review). |
| Claude suppresses a fresh exact-head review or its Stop hook cannot find the live round | The ingress and Stop hooks resolved different or unwritable review-session directories. | Confirm both hooks resolve `${CODEFLARE_REVIEW_SESSION_DIR:-/run/codeflare/review-session}` to the same writable directory. The default is `/run/codeflare/review-session`; override it only for an isolated runtime or test. |
| Default-mode Pi emits no CI-only plan after `cd <repo> && git push` from the workspace parent | An older default seed did not remember the repository from the successful shell boundary because the advanced main extension was absent. | Reload the corrected seed. The default active-repository extension now resolves `cd` and tool-level cwd before CI eligibility. |
| A Pi reviewer’s completion notification is missing ([REQ-AGENT-053](../../sdd/spec/agents.md#req-agent-053-pi-native-review-result-correlation)) | Exact-launch notification, public retrieval, or a persisted native completion can supply evidence. Local Pi counts only an on-time finish, even if observed later. | Don’t poll active reviewers. Follow [same-lane timeout recovery](preseed.md#pi-review-findings-retrieval) after a timeout; otherwise [retrieve missing findings](preseed.md#pi-review-findings-retrieval) from the exact finished launch before triage. Interrupted rounds need fresh exposure. Acknowledgement still requires exact review identity, terminal reviewer and required CI evidence, and canonical triage. |
| Pi repeats an already completed review range after newer local work was committed but not pushed | The final native reviewer notification arrived after local `HEAD` advanced, and an older runtime required local and PR heads to match before writing acknowledgement. | Reload the corrected runtime. It requires a current round, exact current review identity, terminal evidence and triage. An interrupted/reloaded round needs fresh exposure; persisted notifications alone cannot acknowledge it. |
| Pi CI resolver returns no request ([REQ-AGENT-068](../../sdd/spec/agents.md#req-agent-068-independent-pi-ci-monitoring), [AD99](../decisions/README.md#ad99-pi-ci-monitoring-uses-one-attached-native-background-subagent)) | The boundary head, repository cwd, or review launch state was omitted or invalid; the live PR head differs from the boundary head; the Git action was unchanged/unsupported; or no open PR targets `main`/`master`/`develop`. | Run from the affected repository after required reviewer calls with explicit `head`, `cwd`, and `reviewState`. A live-head mismatch supersedes that plan; do not launch its CI request or acknowledge its review. |
| Pi CI monitor times out ([REQ-AGENT-068](../../sdd/spec/agents.md#req-agent-068-independent-pi-ci-monitoring) AC2-AC3; [REQ-AGENT-125](../../sdd/spec/agents.md#req-agent-125-pi-ci-result-and-launch-checkpoint) AC3) | Check rows stayed empty or pending beyond the bounded wait, or GitHub responses remained malformed/transient. | Inspect the PR checks in GitHub and fix the provider issue. Do not relaunch automatically; use an explicit user request or a later eligible Git action if monitoring is still needed. |
| Pi CI monitor reports the head as superseded ([REQ-AGENT-068](../../sdd/spec/agents.md#req-agent-068-independent-pi-ci-monitoring) AC4) | The PR `headRefOid` changed before terminal reporting, so the old monitor refused to report stale status. | No recovery is needed for the old head. The successful newer push runs the root resolver once for the new head. |
| Pi review or CI work disappears after reload ([AD98](../decisions/README.md#ad98-pi-pr-review-uses-visible-session-scoped-agents), [AD99](../decisions/README.md#ad99-pi-ci-monitoring-uses-one-attached-native-background-subagent)) | Both flows use session-scoped native background tasks; reload intentionally aborts active work and fabricates no completion proof. Persisted reviewer notifications remain valid transcript evidence, but CI has no equivalent acknowledgement. | Reload discards the active round. Use fresh supported exposure; persisted notifications alone cannot acknowledge an interrupted round, even at an unchanged PR head. Completion requires exact current identity, terminal evidence and triage. For CI, wait for a later eligible Git action or request monitoring; neither restarts automatically. |
| Pi memory/Vault extraction repeats reminders, reaches GIVEUP, or reports Done without advancing state | Delivery lacks an exact public call/result, or required post-commit artifacts are absent. | See [note](#pi-memory-vault-extraction-repeats-reminders-reaches-giveup-or-reports-done-without-advancing-state). |
| Graph stale after recent code edits ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify)) | AST portion of the graph was not refreshed since the edits | Only with explicit user authorization, use the runtime's [bounded AST-only refresh](preseed.md#graphify-workflow-acceptance) from the project root, not bare `graphify update`. Commit the refreshed `graphify-out/graph.json` in that repository. Queries and switches never refresh it. |
| Onboarding mode: the Vault editor never loads / SilverBullet service worker fails to register (browser console shows `script resource is behind a redirect`, 302 to `*.cloudflareaccess.com`) | An onboarding-mode deployment (`ONBOARDING_LANDING_PAGE=active` + `OAUTH_CLIENT_ID`, non-enterprise) ran setup with the old SaaS-only guard, provisioning a stray host-wide CF Access app that 302s the credential-less `service_worker.js` registration before the Worker's [REQ-VAULT-017](../../sdd/spec/vault.md#req-vault-017-silverbullet-native-service-worker) short-circuit runs | See [note](#onboarding-mode-the-vault-editor-never-loads-silverbullet-service-work). |
| Vault sync stuck / unhealthy and the browser console spams `t.forEach is not a function` (or `o.map is not a function`) from the SilverBullet service worker | See note below. | See [note](#vault-sync-stuck-unhealthy-and-the-browser-console-spams-t-foreach-is). |
| Vault readiness button never goes ready and the SilverBullet service worker never registers (browser console shows a `SyntaxError` from `service_worker.js`, e.g. `Identifier 'o' has already been declared`) | Duplicate `o=` declarator in the served worker's sync-cycle declaration list, so the browser refuses to register the SW. | See [note](#vault-readiness-button-never-goes-ready-and-the-silverbullet-service-w). |
| Vault re-indexes from scratch on every new session open (SilverBullet shows "Syncing…" for several minutes and re-downloads all notes each session) | The bucket-stable IndexedDB persistence from [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key) has broken: SilverBullet is being served under a different `location.href` per session, so its `sb_data_*`/`sb_files_*` IDB names differ and the prior store is unreachable | See [note](#vault-re-indexes-from-scratch-on-every-new-session-open). |
| Vault button repeatedly breathes without reaching green, or an old Vault worker still controls requests after the v3 deployment | A stale `/api/vault/*` registration survived cleanup, or the new canonical worker/sync/index/content proof failed. | See [note](#vault-button-re-indexes-on-every-click-after-the-first-then-returns-gr). |
| Vault first/cold open bounces to `/.auth` and shows "Authentication not enabled" (403); closing and reopening loads cleanly. SW log shows "No more clients, flushing encryption key" then "Recovered encryption key from codeflare" just before the 403 | SilverBullet's native worker wipes the in-memory key 5s after the last client disconnects; the bootstrap-hop's brief 0-client gap during its editor redirect can land in that window, wiping the key before `__cfRecover` re-fetches it ([AD84](../decisions/README.md#ad84-retain-the-vault-sw-encryption-key-in-memory-neuter-the-proactive-flush-and-open-a-green-vault-button-directly), [REQ-VAULT-024](../../sdd/spec/vault.md#req-vault-024-vault-bootstrap-hop-key-arming-and-service-worker-retention) AC4/AC5) | Fixed: a graft neuters the proactive flush (`ANCHOR_PROACTIVE_FLUSH` in `src/routes/vault/native-sw.ts`, [REQ-VAULT-025](../../sdd/spec/vault.md#req-vault-025-silverbullet-native-service-worker-runtime-graft) AC4), retaining the key for the worker's lifetime. If it recurs after a re-vendor, re-verify the flush anchor and that the served worker parses. |
| Enterprise Mode: Strict Gateway Egress ON and a container network call is denied / times out (some hosts reachable, others not) | Egress now rides the account's existing Cloudflare (Zero Trust) Gateway policies on `cf1:network`; a block / isolate / DLP rule is dropping the destination ([REQ-ENTERPRISE-016](../../sdd/spec/security.md#req-enterprise-016-strict-gateway-egress)) | Codeflare never modifies Gateway policies — curate them in the customer's Zero Trust dashboard so required destinations are allowed. Cross-check `wrangler tail` against the Gateway activity log for the matching block rule. This is policy enforcement, not a bug. |
| Enterprise Governed Mode: after flipping the R2 SSE-C toggle, R2 sync fails and the vault never becomes ready (some objects 400 on read) | The bucket is **mixed** — objects exist in both regimes after an opposite-regime write or partial migration. | See [note](#enterprise-governed-mode-after-flipping-the-r2-sse-c-toggle-r2-sync-fa). |
| Enterprise Governed Mode: the New Session button is stuck on "MIGRATING" / a flip never starts | A flip waits for all D1 workload ownership to clear (no force-kill); the separate `ancillary-status` owner reports `bucketMigrationPending` while a workload is owned ([REQ-ENTERPRISE-020](../../sdd/spec/storage.md#req-enterprise-020-governed-mode-re-encrypt-migration-engine) AC4, [REQ-ENTERPRISE-021](../../sdd/spec/storage.md#req-enterprise-021-governed-mode-migration-safety-and-access-boundary) AC4) | With authorization, stop owning sessions and keep the dashboard open. Dashboard ancillary refresh can advance migration; `batch-status` and container start do not. Interrupted work can resume after lease expiry; a halt needs [Retry migration or administrator escalation](storage-and-sync.md#retry-a-halted-storage-migration). |
| Enterprise Mode: Strict Gateway Egress ON and Browser REST/CDP, direct-internet or GitHub calls fail with 503 `EGRESS_UNAVAILABLE`, while own R2 sync / LLM keep working | See [note](#enterprise-mode-strict-gateway-egress-on-and-direct-internet-container). | Expected when `EGRESS` is absent: Browser no longer has an own-account bypass ([REQ-ENTERPRISE-016](../../sdd/spec/security.md#req-enterprise-016-strict-gateway-egress)). Restore the authorized binding or follow the linked managed-resource-safe rollback procedure ([REQ-SETUP-016](../../sdd/spec/setup.md#req-setup-016-managed-resource-policy-safety)). |
| Enterprise Mode: container traffic goes out directly (not through the Gateway) when you expected it routed | See note below. | See [note](#enterprise-mode-container-traffic-goes-out-directly-when-you-expected). |
| Enterprise Mode: Strict Gateway Egress ON and the session hangs on "Syncing…" / R2 persistence (vault & workspace bisync) stalls or times out | Older builds routed rclone's per-file R2 traffic through `env.EGRESS`/`cf1:network`; rclone's many short-lived R2 connections caused a TLS-handshake storm on the shared, rate-limited Gateway egress path and hit account-wide connection/rate limits at fleet scale ([AD86](../decisions/README.md#ad86-platform-native-cloudflare-primitives-bypass-strict-gateway-egress-only-direct-internet-egress-takes-cf1network)) | See [note](#enterprise-mode-strict-gateway-egress-on-and-the-session-hangs-on-sync). |
| Sync is slow (bisync takes far longer than expected even with high concurrency) on any deployment mode | rclone was forcing **multipart** uploads for every file via `--s3-upload-cutoff 0`, so each tiny agent file (e.g. sub-KB `telemetry_state.json`) cost 3–4 R2 round-trips (initiate + part + complete) instead of one `PutObject` | Fixed: `--s3-upload-cutoff 0` was removed from both bisync invocations in `entrypoint.sh` (`establish_bisync_baseline` + `bisync_with_r2`); small files use one `PutObject`, rclone's default 200 MiB cutoff keeps multipart for large files, and `--transfers 32 --checkers 32` is unchanged. |
| Enterprise Mode: Strict Gateway Egress ON and interactive browser-run (Chrome DevTools / Pi `chrome-devtools`) fails with `400` "Could not connect to Chrome" / the CDP WebSocket handshake dies (`Network connection lost`), while non-interactive browser REST calls work | The `EgressController`'s generic request path strips the `Upgrade`/`Connection` hop-by-hop headers and rebuilds the response without its `webSocket`, killing the CDP WebSocket upgrade to `…/browser-rendering/devtools/…` | See [note](#enterprise-mode-strict-gateway-egress-on-and-interactive-browser-run-f). |
| Enterprise Mode: Strict Gateway Egress ON and container logs show `[entrypoint] WARNING: R2_ACCESS_KEY_ID contains unexpected characters (expected hex)` (and the same for `R2_SECRET_ACCESS_KEY`) | Expected under strict egress: the container holds only the non-secret placeholder R2 key (`codeflare-enterprise`, not hex), so entrypoint.sh's hex-format heuristic warns ([REQ-ENTERPRISE-023](../../sdd/spec/security.md#req-enterprise-023-strict-gateway-egress-controller-transport) AC4, [AD87](../decisions/README.md#ad87-egresscontroller-re-signs-own-account-r2-container-holds-a-placeholder-key-bridges-websocket-upgrades-and-resolves-strict-via-props)) | Not a bug — rclone signs with the placeholder and `EgressController` re-signs only the bound bucket with its Worker-held user-scoped key, discarding the placeholder signature ([REQ-ENTERPRISE-026](../../sdd/spec/security.md#req-enterprise-026-strict-r2-interception-preserves-user-bucket-authority), [AD143](../decisions/README.md#ad143-strict-r2-interception-signs-only-with-the-bound-users-scoped-credential)). Only strict egress warns; non-enterprise / strict-off carries the real hex key. |

<a id="notes-on-common-failure-modes"></a>
## Detailed Recovery Notes

These notes hold details moved out of long table cells above; the table keeps the symptom/cause/fix scanable.

#### Stop and save diagnostics

Check `shutdownPhase` and `lifecycle` in the [session status API](api-reference.md#queued-hermes-shutdown). **Final save unconfirmed** can appear during recovery. The queue retries known refusals or terminal save failures within the shared budget. An ambiguous save is not replayed; the queue checks saved R2 memory instead. Neither a stopped card nor a merge receipt proves that the final save succeeded.

After formal teardown begins, use Retry Stop if exit is unconfirmed. Do not start a replacement until exit is confirmed. See [REQ-SESSION-035](../../sdd/spec/session-lifecycle.md#req-session-035-stale-stopping-retains-ownership-until-confirmed-exit).

<a id="websocket-fails-with-close-code-1013"></a>
#### WebSocket fails with close code 1013 (`container-warming-up` or `container-unreachable`)

**Fix detail:**

`container-warming-up` is normal during the ~10s cold-start window. Failed no-start health verification or terminal-not-ready returns retryable 1013 before rate limiting; a port-verified survivor can forward despite stale or unavailable SDK state under normal WS rate limits.

If 1013 persists beyond 30 seconds, check the close reason and Worker logs:

1. For `container-warming-up`, check `/run/codeflare/sync/sync.log` for stalled R2 sync. If sync is healthy, locate the last startup log before the missing flag. Guarded warnings are non-fatal; inspect the next step. See [REQ-SESSION-015](../../sdd/spec/session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition).
2. For `container-unreachable`, check Worker `Container WS forward failed` reason/error and `Existing container port unavailable` logs. A successful health probe does not prove the upgrade succeeded; investigate private-port availability instead of assuming stalled startup or R2 sync.

A container that actively **rejects** the WebSocket forward — rather than hanging — maps onto retryable 1013 instead of falling through to the route's generic 500 ([REQ-TERM-022](../../sdd/spec/terminal.md#req-term-022-an-unreachable-container-ends-the-upgrade-instead-of-escaping-it)). A failed no-start `/health` probe closes 1013 as `container-warming-up` before forwarding; a rejected, timed-out, or 503 forward after a successful probe closes 1013 as `container-unreachable`. Other non-101 handshakes may reach the browser as retryable 1006 without establishing a socket. A 101/1013 close establishes the socket but does not guarantee increasing reconnect delays: the client resets its attempt count on open.

<a id="session-shows-stopped-on-the-dashboard-but-container-is-actually-runni"></a>
#### Session shows `stopped` on the dashboard but container is actually running

**Fix detail:**

Inspect owner-scoped D1 lifecycle, generation and revision alongside the live transport. Current hydration and polling use ordered D1 projections, not eventually consistent KV metadata. Terminal admission returns definitive 4503 only for persisted `stopping` or `stopped`; failed no-start health/readiness returns retryable 1013 before rate limiting. A verified surviving runtime may forward despite stale SDK flags.

A live socket, retry loop, metrics timestamp, or SDK flag cannot overwrite generation-fenced lifecycle authority or confirm exit. Correlate the accepted D1 projection, shutdown fence and recovery evidence. The former KV reassert-running diagnosis remains [immutable history](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/troubleshooting.md#session-shows-stopped-on-the-dashboard-but-container-is-actually-runni), not the current state model. See [REQ-SESSION-010](../../sdd/spec/session-lifecycle.md#req-session-010-session-lifecycle-is-observable-from-one-d1-projection) AC2, [REQ-SESSION-243](../../sdd/spec/session-lifecycle.md#req-session-243-ordered-lifecycle-presentation-and-read-availability) AC1, [REQ-SESSION-012](../../sdd/spec/session-lifecycle.md#req-session-012-transport-retry-never-invents-lifecycle-state) AC2, [REQ-SEC-020](../../sdd/spec/security.md#req-sec-020-ws-upgrade-rate-limit-short-circuits) AC1-AC4 and AC7, and [REQ-SESSION-018](../../sdd/spec/session-lifecycle.md#req-session-018-d1-lifecycle-evidence-is-generation-fenced) AC4-AC7.

<a id="stop-delete-loses-the-session-s-recent-edits-the-next-session-restores"></a>
#### Stop/delete loses the session's recent edits — the next session restores stale or empty state (transcripts, credentials, config missing)

**Cause detail:**

The DO-side final-sync drain was rejected by the in-container auth gate (HTTP 401) before the bisync ever triggered: the drains' raw `port.fetch` bypasses the DO's auth-injecting public fetch override, and on delete `destroy()` wiped `containerAuthToken` before the drain fired. A working storage-panel Sync-now path does not prove the raw teardown drain authenticates. The dated incident remains [immutable history](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/troubleshooting.md#stop-delete-loses-the-session-s-recent-edits-the-next-session-restores).

**Fix detail:**

Current contract ([REQ-SEC-022](../../sdd/spec/security.md#req-sec-022-container-proxy-bearer-validation) AC5): both drains send `Authorization: Bearer` with the token captured before the storage clear. If it recurs, query Workers logs for `Final sync did NOT complete on teardown` — `httpStatus:401` means the auth regression is back; `504`/timeout means the budget path; then check the in-container daemon (`/run/codeflare/sync/sync-daemon.pid`, `/run/codeflare/sync/sync.log`). A healthy delete logs `Final sync audit (teardown)` at info with `outcome:completed`.

<a id="graphify-command-not-found-in-terminal"></a>
#### `graphify: command not found` in terminal ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify))

**Fix detail:**

Run `which graphify`; the canonical answer is `/usr/local/bin/graphify` (symlink to `/root/.local/share/uv/tools/graphifyy/bin/graphify`). The Dockerfile creates it; if missing, the image predates `283fc8e` and needs a redeploy. The entrypoint self-heal recreates the symlink on every boot if the source binary exists, so a clean redeploy is sufficient. Graphify commands use the system PATH, not `/root/.local/bin/`.

For Claude MCP visibility, check `~/.claude/plugins/graphify/.claude-plugin/plugin.json` exists. Then run `jq '.mcpServers.graphify' ~/.claude.json`; it should point at `/root/.local/share/uv/tools/graphifyy/bin/python` with args containing `<plugin-dir>/graphify/scripts/graphify-mcp-lazy.py`. If it is null or points at `python3 -m graphify.serve`, inspect managed delivery and use separately authorized normal session startup to reinitialize it. Do not rerun the entrypoint in place: it also starts services and initial sync.

<a id="enterprise-mode-llm-calls-fail-with-tls-certificate-errors"></a>
#### Enterprise Mode: LLM calls fail with TLS certificate errors

**Fix detail:**

Check container logs for `[entrypoint] WARNING: /etc/cloudflare/certs/cloudflare-containers-ca.crt not found` or `WARNING: could not install Cloudflare containers CA`. The CA is mounted by the platform at container start; its absence indicates a platform configuration issue, not an application bug. Verify that `ENTERPRISE_MODE=active` is set and that the container image is current (predates CA-trust block if missing).

<a id="enterprise-mode-agent-fails-with-opaque-connection-error-but-curl-http"></a>
#### Enterprise Mode: agent fails with opaque "Connection error" but `curl https://api.openai.com` from the same container succeeds

**Cause detail:**

A running Node process can lack trust for the interception CA even when `curl` uses it through the system trust store. On older images, the terminal server started without the CA exports; a Pi process launched before `.bashrc` setup then kept the old environment. When the interception CA is mounted, startup exports its settings before launching the terminal server, in both Enterprise and OAuth-intercepted containers. This also covers Pi Web and its MCP children, which do not source `.bashrc`. See [REQ-AGENT-078 AC6](../../sdd/spec/agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary). <!-- @impl: entrypoint.sh::export_enterprise_ca_environment -->

**Fix detail:**

In an authorized Bash tab, check `NODE_EXTRA_CA_CERTS` and verify the mounted certificate is readable. If a fresh Node TLS handshake succeeds but an existing Pi process lacks the variable, launch Pi from that working shell and resume the transcript. `/reload` does not reload Node’s trust store. If a fresh Node handshake fails too, check the boot warnings and mounted CA rather than disabling TLS verification.

<a id="enterprise-mode-agent-hits-a-non-openai-provider-error-uses-the-wrong"></a>
#### Enterprise Mode: agent hits a non-OpenAI provider error (e.g. Pi → AWS Bedrock `UnrecognizedClientException`), uses the wrong model, or **no request reaches the AI Gateway** (empty gateway logs)

**Fix detail:**

Check that `~/.pi/agent/models.json` registers the expected slash-free Dynamic Route or opaque `cf-native-<uuid>` handle under `codeflare-gateway`. For managed-only startup, check the corresponding pin in `settings.json`. For a managed launch that permits personal providers, check the implicit selection in a fresh conversation and leave the saved preferences alone. Permitted `pi-native` startup uses the saved native selection and removes an obsolete managed pin. See [REQ-ENTERPRISE-089](../../sdd/spec/models-and-routing.md#req-enterprise-089-human-native-pi-startup). <!-- @impl: entrypoint.sh::ENTERPRISE_ROUTE_CATALOG --> <!-- @impl: image/pi-web/enterprise-pi-startup.ts::enterprisePiStartup -->

Do not use a slash-bearing model ID: Pi parses `a/b` as `provider/model`.

Startup leaves malformed, invalid UTF-8, or unreadable Pi settings untouched, including any stale pin ([REQ-AGENT-223 AC6](../../sdd/spec/agents.md#req-agent-223-pi-smart-compact-settings-preservation)). A failed nonempty-catalog publication warns that managed Pi routes are unavailable; empty-catalog cleanup can clear managed models without rewriting invalid settings ([REQ-ENTERPRISE-058 AC2–3](../../sdd/spec/models-and-routing.md#req-enterprise-058-native-model-container-publication)).

The `LlmInterceptor` maps an authorized Dynamic Route handle to `dynamic/<route>` and an authorized opaque native handle to the Worker-held `<provider>/<exact-model>` or `custom-<slug>/<exact-model>` selector ([REQ-ENTERPRISE-049](../../sdd/spec/models-and-routing.md#req-enterprise-049-unified-enterprise-model-authorization), [REQ-ENTERPRISE-050](../../sdd/spec/models-and-routing.md#req-enterprise-050-native-provider-compat-dispatch)). Verify that AI Routing can read the gateway catalog, the intended default is assigned, and its exact immutable profile or native/custom target has current verification. New discovered compatibility contracts explicitly bind `/compat/chat/completions`; historical Dynamic assignments retain REST-first/404 fallback. Native/custom-provider targets retain their saved compat or Bedrock Runtime transport. Discovered compat contracts include narrow complete-tool-name repair; historical provider-specific adapters retain Bedrock tool-name repair and Gemini thought-signature replay ([REQ-ENTERPRISE-059](../../sdd/spec/models-and-routing.md#req-enterprise-059-native-provider-wire-adaptation)). (Claude Code is not in the enterprise agent set; only Copilot, Pi, and Bash run under `ENTERPRISE_MODE=active`.)

**Transport contract:** [REQ-ENTERPRISE-035](../../sdd/spec/models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection), [REQ-ENTERPRISE-077](../../sdd/spec/models-and-routing.md#req-enterprise-077-provider-native-bedrock-transport-dispatch). <!-- @impl: src/llm-interceptor.ts::LlmInterceptor --> <!-- @impl: src/lib/ai-capability-discovery/index.ts::capabilityCandidates -->

<a id="enterprise-ai-routing-cannot-load-routes-or-inventory"></a>
#### Enterprise AI Routing cannot load routes or inventory

**Symptom:** Administration shows that Dynamic Routes could not be read, the catalog reports `routeCatalogStatus: unavailable`, or inventory returns `inventory_unavailable` while inference may still work.

**Cause:** The configured Worker-side AI Gateway token may have Workers AI and AI Gateway Run for the REST/compat data planes but lack **AI Gateway Read** for route listing and active-version retrieval. A malformed active graph also fails closed rather than returning a partial inventory.

**Fix:** Reissue the saved `setup:aig_token`/`AIG_TOKEN` with Workers AI, AI Gateway Run, and AI Gateway Read; save it through Administration and reload AI Routing. If listing succeeds but one inventory fails, correct duplicate node IDs, a missing start, cycles, unresolved non-terminal edges, or malformed nodes in that route, then redeploy its active version. Verify all reachable conditional and fallback legs appear.

#### Discovery does not confirm a profile

Normal **Discover** selects and verifies one shared contract; review Tool calling, Reasoning, Streaming and Input caching, assign access and Save. Complete tools/replay and exact server receipt authority are required; caching is optional, and administrator confirmation cannot invent missing verification. See [Models & Routing](models-and-routing.md#evidence-and-qualification) and [REQ-ENTERPRISE-035](../../sdd/spec/models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection). The instructions below apply to retained **Advanced** workflows, not normal Discover. <!-- @impl: src/lib/ai-capability-discovery/index.ts::discoverTargetCapabilities --> <!-- @impl: web-ui/src/components/admin/AiRoutingFields.tsx::AiRoutingFields -->

**Check the outcome before changing configuration:** Discover Profile lists every compatible existing revision in named rows; choose **Assign profile**, Verify the selected draft, assign group access, then confirm Save. Several passing profiles, even with different mappings, are not an error. Their names do not identify the gateway-selected model. The Kimi preset supports non-off levels and can fit Kimi-compatible behavior without creating a new profile. ([REQ-ENTERPRISE-035](../../sdd/spec/models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection))

`completion_limit` means a reasoning observation, tool call, or replay exhausted the fixed 4,096-token UI budget. That mode is incomplete, not proven incompatible; other passed modes may still yield a match or custom draft. There is no token control or secondary Check button. Discover Profile runs once when opened; another run requires explicit reopening. It shows rate-limit notices beside retained matches and a result explanation when no match or custom draft is available; it does not show candidate diagnostic panels. Verify Profile is a separate explicit action with **Technical check details** for selected-profile failures. Neither automatically retries nor escalates. The API still accepts 32–16,384 with a 4,096 default, independently of the UI. ([REQ-ENTERPRISE-034](../../sdd/spec/setup.md#req-enterprise-034-enterprise-pi-route-administration), [REQ-ENTERPRISE-035](../../sdd/spec/models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection))

If no existing revision fits but a unique subset passes, name it and choose Create & Assign, live-verify or explicitly confirm the draft, assign group access, then confirm Save. Failed modes are excluded. Conflicting partial mappings produce no custom draft; this does not suppress independently passing existing profiles. Authentication, rate-limit, provider-server, transport, and malformed-stream failures stop the whole scan. Fix that boundary before another run. Unknown provider request properties cannot be discovered by the finite protocol bank; do not invent mapping values to bypass a failure. ([REQ-ENTERPRISE-035](../../sdd/spec/models-and-routing.md#req-enterprise-035-enterprise-pi-protocol-match-selection))

#### Verify Profile is disabled or does not stay green

**Diagnose:** Detected models load automatically through read-only inventory; this is not a compatibility check. Choose a saved or canonical draft revision. Verify Profile is optional: use it for a live check, or choose Mark as verified to confirm your own assessment without paid model probes. Neither multiple models nor missing custom-backend descriptions disables these actions. A ready connection, loaded inventory, and selected profile are still required. Assign group access and confirm Save afterward. Global and group reasoning selectors show only the assigned profile's supported levels; loading, unassigned, and single-mode helpers explain disabled choices. One-mode values are still retained for Save. ([REQ-ENTERPRISE-038](../../sdd/spec/models-and-routing.md#req-enterprise-038-enterprise-pi-selected-profile-verification))

**Interpret:** The selected-profile table labels Compatibility, Tool call, and Tool replay per level as green Passed, red Failed, or orange Unclear. These observations do not prove increasing reasoning effort. Orange **Observed path passed** on a multi-model route is expected: one gateway-selected path cannot certify every backend. Technical check details describe the selected profile's check, not another discovery match. ([REQ-ENTERPRISE-038](../../sdd/spec/models-and-routing.md#req-enterprise-038-enterprise-pi-selected-profile-verification))

**Verify:** Live Verified status requires complete current tool/replay evidence, exact profile identity, and matching fresh single-model inventory. Administrator-confirmed is a separate status and supplies no live-check results. Missing inventory or changes to version, node, provider, model, or backend description prevent it. Profile changes invalidate evidence even when switching back; starting a recheck invalidates earlier evidence so failure cannot retain green. A successful unchanged single-model check attaches evidence only to the draft. Confirm Save to retain it across reload, including any recomputed warnings at the same `baseRevision`; reload and preview again after a revision conflict. ([REQ-ENTERPRISE-038](../../sdd/spec/models-and-routing.md#req-enterprise-038-enterprise-pi-selected-profile-verification), [REQ-ENTERPRISE-040](../../sdd/spec/models-and-routing.md#req-enterprise-040-enterprise-pi-check-lifecycle))

<a id="enterprise-reasoning-migration-or-activation-is-blocked"></a>
#### Enterprise reasoning migration or activation is blocked

**Symptom:** A legacy route has no executable profile, GPT-OSS cannot be selected, a Kimi default at `off` is rejected, or Save asks for warning confirmation.

**Cause:** GLM 5.3 and Kimi K2.6 are migration proposals only; GPT-OSS tool replay remains a nonassignable unresolved notice. Kimi's built-in has no `off` mapping. Missing or stale server-owned verification or administrator confirmation, including changed route identity, blocks activation. A successful observed-path check can instead carry a warning that other backends remain untested.

**Fix:** Select the proposed GLM/Kimi profile and a supported default, or another executable built-in or bounded custom revision for GPT-OSS. Inspect the active inventory, then Verify Profile or explicitly Mark as verified before assigning group access and confirming Save. Both alternatives require a matching server-issued receipt or retained current authority; warning acknowledgement alone cannot replace that explicit action. For a successful observed-path check, acknowledge the untested-backend warning without treating it as whole-route certification. Reload and preview again if the `baseRevision` changed. ([REQ-ENTERPRISE-043](../../sdd/spec/models-and-routing.md#req-enterprise-043-enterprise-pi-verified-route-activation))

<a id="enterprise-mode-agent-retries-every-streamed-reply-and-token-usage-mul"></a>
#### Enterprise Mode: agent retries every streamed reply and token usage multiplies (Pi logs `Stream ended without finish_reason`)

**Fix detail:**

Handled in-product by the unchanged `LlmInterceptor` `ensureStreamTerminator` shim ([REQ-ENTERPRISE-097](../../sdd/spec/models-and-routing.md#req-enterprise-097-intercepted-chat-stream-terminator-repair) AC1–AC3), which synthesizes the missing terminator on streaming `/chat/completions`. `/responses` remains passthrough. If the loop persists: confirm the deploy includes the shim (`[LlmInterceptor]` present in `wrangler tail`); confirm the response is actually `text/event-stream` on `/chat/completions` (the shim is bypassed for non-streaming and `/responses`); and confirm the resolved dynamic route is an OpenAI-wire model — a non-conformant backend can emit a stream the shim cannot repair. Note the gateway's stored response log is normalized and shows `finish_reason: stop` even when the live wire omits it; trust `wrangler tail`, not the stored log.

<a id="enterprise-mode-the-vault-editor-never-loads-silverbullet-service-work"></a>
#### Enterprise Mode: the Vault editor never loads / SilverBullet service worker fails to register (browser console shows a redirect on `service_worker.js`, 302 to `*.cloudflareaccess.com`)

**Fix detail:**

The setup wizard auto-provisions a higher-precedence Access **bypass** app (`decision: bypass`, include everyone) scoped to `/api/vault/*/service_worker.js` ([REQ-ENTERPRISE-313](../../sdd/spec/setup.md#req-enterprise-313-enterprise-access-application-scope) AC2). If the SW still 302s: confirm setup completed under `ENTERPRISE_MODE=active`, check an Access app `codeflare-vault-sw-bypass` exists with a bypass policy at higher precedence than the host-wide app, and re-run setup to re-provision (provisioning is best-effort and emits a `logger.warn` if it failed).

<a id="mcp-graphify-returns-answers-from-the-wrong-repo"></a>
#### `mcp__graphify__*` returns answers from the wrong repo ([REQ-AGENT-023](../../sdd/spec/agents.md#req-agent-023-knowledge-graph-capability-graphify))

**Fix detail:**

Check the explicit call’s `project_path` first. Without one, Claude checks the path-only hint in `~/.cache/codeflare-hooks/graphify-active-cwd` before its working directory. Compare that hint with the intended Git checkout or worktree. If stale, check `graphify-active-repo.sh` registration in `hooks.PostToolUse` and use the correct absolute `project_path` for the next query. A hint says nothing about graph availability.

Verify that a fresh query returns evidence from the intended checkout and the Vault when both exist. Pi native tools and Claude MCP use `scripts/query_graph.py` for a private, temporary join. With only one source, they read it directly; neither searches other clones for a newer graph. A Vault result mentioning another project is not by itself evidence that the wrong checkout was selected.

<a id="pi-memory-vault-extraction-repeats-reminders-reaches-giveup-or-reports-done-without-advancing-state"></a>
#### Pi memory/Vault extraction repeats reminders, reaches GIVEUP, or reports Done without advancing state

**Symptom:** The durable root transcript shows repeated extraction attempts, a visible `background-extraction-giveup` notice appears, or a completion is recorded without advancing the memory counter or Vault manifest.

**Cause:** Pi treats the durable root transcript as delivery truth, not the UI ([REQ-MEM-002](../../sdd/spec/memory.md#req-mem-002-capture-triggers-every-20-user-messages-and-on-resume), [REQ-VAULT-027](../../sdd/spec/vault.md#req-vault-027-pi-vault-extraction-delivery-is-visible-and-transactional)). Clients that honor `display: false` hide routine launches, retries, and successful notifications. The absence of a visible success is not evidence of failure. [Actionable notices and GIVEUP](vault.md#public-pi-delivery-and-publication) remain visible.

Memory capture counts each failed exact call. For Vault, count only the first exact `subagent` call after each root launch ([REQ-VAULT-027 AC2](../../sdd/spec/vault.md#req-vault-027-pi-vault-extraction-delivery-is-visible-and-transactional)). Ignore pre-launch matches and replays. Vault GIVEUP follows six distinct failed deliveries or three consecutive settled watchdog timeouts ([REQ-VAULT-038](../../sdd/spec/vault.md#req-vault-038-bounded-pi-vault-extraction-evidence)). <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionTranscriptFacts -->

An unmatched delivery stays pending. A terminal notification cannot advance state without the required post-commit artifacts. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionTranscriptFacts --> <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::memorySuccessQualifies --> <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::vaultSuccessQualifies -->

**Fix:** In the durable root JSONL, find the `background-extraction-launch` and match its `<extraction-items-json>` request to the exact public `subagent` call. Match the `<tool-use-id>` in `subagent-notification` to that call's `id`. If the notification is absent, [check for a consumed result](vault.md#public-pi-delivery-and-publication) before deciding whether the attempt settled. Memory capture requires only the nonempty regular note at `/home/user/Vault/Raw/Sessions/<captureFilename>`. Nonempty Vault extraction separately requires the post-merge chunk covering all frozen paths and a matching staged manifest hash. Do not delete counters or manifests manually.

Current Pi workers expose only Bash and use medium reasoning. New memory capture has ten turns including reserved native completion; Vault extraction seven. Legacy in-flight seven-turn memory calls remain correlatable ([REQ-MEM-016 AC3–5](../../sdd/spec/memory.md#req-mem-016-pi-extraction-requests-have-a-bounded-execution-profile)). `VARS_FILE.transcript` is memory capture's complete input; `invalid INPUT_FILE: missing` identifies a stale mirror.

A memory result reporting `VARS_FILE` missing while the root can see the file under `/tmp/.memory-counter` identifies the legacy temp-backed snapshot visibility race. Reload a seed with the [home-backed extraction data flow](architecture.md#pi-memory-and-vault-extraction-data-flow); the root migrates an active legacy snapshot before retry.

A successful capture need not appear in graph results yet. Check the next eligible content-hash scan for the individual note, then the semantic extraction result. Only extraction writes `Vault/graphify-out/vault-graph.json`. A writer-lock timeout leaves extraction progress unchanged, not the capture counter. `Archive.md` is never an extraction input.

**Verification:** Compare the public calls and their terminal evidence against [REQ-MEM-015 AC5–AC7](../../sdd/spec/memory.md#req-mem-015-pi-extraction-transcript-visibility-and-child-session-guard). Settlements without a matching public call emit no duplicate or GIVEUP. <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionTranscriptFacts -->

Confirmed missing sources [pause Vault indexing](vault.md#recover-a-failed-extraction). Each retryable failure advances at most one reminder. After six retryable failures or three consecutive watchdog timeouts, the GIVEUP message names the job, unchanged committed state and its next automatic opportunity. <!-- @impl: preseed/agents/pi/extensions/memory-vault.ts::sendDueExtractionMessages --> <!-- @impl: preseed/agents/pi/extensions/memory-vault-helpers.ts::extractionDue -->

<a id="onboarding-mode-the-vault-editor-never-loads-silverbullet-service-work"></a>
#### Onboarding mode: the Vault editor never loads / SilverBullet service worker fails to register (browser console shows `script resource is behind a redirect`, 302 to `*.cloudflareaccess.com`)

**Fix detail:**

Fixed by the `isSessionOidcMode` gate in `src/routes/setup/index.ts` ([REQ-SETUP-003](../../sdd/spec/setup.md#req-setup-003-three-deployment-modes)): setup now skips CF Access provisioning in any session-OIDC mode (SaaS OR onboarding) with `OAUTH_CLIENT_ID`. If a stale Access app was created by a manual or pre-fix run, delete it in the CF dashboard and clear the `setup:access_app_id` KV key, then re-run setup.

<a id="vault-sync-stuck-unhealthy-and-the-browser-console-spams-t-foreach-is"></a>
#### Vault sync stuck / unhealthy and the browser console spams `t.forEach is not a function` (or `o.map is not a function`) from the SilverBullet service worker

**Cause detail:**

Older sync consumers assumed `fetchFileList()` returned an array and threw on parsed non-array JSON, such as a 404/409 routing-error object. The retry loop could repeat that failure while the invalid response persisted. HTTP 5xx, authentication redirects/denials and invalid JSON fail upstream rather than becoming parsed non-array listings.

**Fix detail:**

[`graftVaultKeyRecovery`](../../src/routes/vault/native-sw.ts) rejects every non-array remote list, including on an empty local store. Valid empty arrays also abort before deletion when the local store or snapshot has browser-sync files. Old excluded agent-memory copies do not count; see [the not-ready sync guard](vault.md#vault-not-ready-sync-guard). The sync loop reports the error and retries later ([REQ-VAULT-025](../../sdd/spec/vault.md#req-vault-025-silverbullet-native-service-worker-runtime-graft) AC2/AC5-AC7).

If it recurs, verify the proxy's file-list endpoint returns JSON arrays and is not behind an unexpected redirect. For unintended Access redirects, see the `isSessionOidcMode` setup fix above; listing validation does not replace authentication.

<a id="vault-readiness-button-never-goes-ready-and-the-silverbullet-service-w"></a>
#### Vault readiness button never goes ready and the SilverBullet service worker never registers (browser console shows a `SyntaxError` from `service_worker.js`, e.g. `Identifier 'o' has already been declared`)

**Fix detail:**

The SilverBullet graft wraps the single `s=await this.secondary.fetchFileList()` initializer without adding another lexical binding. Non-array responses always abort; valid empty arrays abort before deletion when the persistent local store or snapshot contains files. Only a valid empty array with both stores empty remains a safe no-op.

`vault-native-sw-direct.test.ts` positively parses the served worker and checks authentic worker SHA-256 identity. There is no executable duplicate-`let` negative control; historical comments are not an assertion. The historical `o` error above illustrates that failure class, not the current variable name. After a re-vendor, verify the graft anchors, parsing and populated-store deletion protection; do not restore an array-only coercion.

<a id="vault-re-indexes-from-scratch-on-every-new-session-open"></a>
#### Vault re-indexes from scratch on every new session open (SilverBullet shows "Syncing…" for several minutes and re-downloads all notes each session)

**Fix detail:**

(1) DevTools → Application → Cookies: confirm the `cf_vault_sid` HttpOnly cookie is set after visiting `/api/vault/<sid>/`. (2) Confirm the redirect lands on `/api/vault/<token>/` where `<token>` is the same 32-hex value across sessions for the same user and bucket. The stable scope and bucket-derived key allow the same browser cache to survive session replacement; they do not provide deployment-key recovery.

`ENCRYPTION_KEY` is immutable within a deployment. There is no supported rotation or key migration: a different master changes the Vault HKDF output and does not recover existing encrypted KV/R2 data. Re-indexing is not a remedy for that ciphertext. If the secret was accidentally misconfigured, an authorized operator must restore the original deployment secret without exposing its value; intentional replacement requires the separately authorized wipe/redeployment boundary. Do not rotate the key, clear browser data or redeploy as a speculative routine fix. Preserve the existing key and investigate the observed cookie, scope and readiness failure ([REQ-SEC-004](../../sdd/spec/security.md#req-sec-004-credential-encryption-at-rest-cryptographic-contract), [REQ-VAULT-021](../../sdd/spec/vault.md#req-vault-021-bucket-stable-vault-url-and-bucket-derived-key)).

<a id="vault-button-re-indexes-on-every-click-after-the-first-then-returns-gr"></a>
#### Vault button "re-indexes" on every click, returns green, but does not open (historical); v3 preparation does not converge

**Historical cause and fix:** Older builds embedded a session id in SilverBullet's precached shell and used session-keyed localStorage markers as readiness proof. A later session could read proof for another shell generation and re-run preparation despite a healthy store. The direct-green open fix removed that per-click re-verification; v3 removes shell session metadata entirely.

**Current timeout/error case:** A bounded preparation attempt failed; the UI reports only generic timeout or failure and never retries in the background. Open DevTools Network and Console: confirm `/api/vault/<sid>/status` returns `200` with `vaultReady: true`, then inspect the bootstrap navigation, service-worker registration, and `/.fs/` requests. A successful `/.fs/` response must be an array containing `CONFIG.md`, `Index.md`, and `STYLES.md`; HTTP 200 with any required file absent is still incomplete readiness.

If no request fails, start one new attempt and select the hidden Vault iframe's execution context while the button breathes. Confirm `window.sbRuntime?.ready`, `window.client?.systemReady`, `window.client?.pageListLoaded`, and `window.client?.clientSystem?.scriptsLoaded` are true, and confirm `window.client?.objectIndex?.hasFullIndexCompleted` exists and returns true.

`window.client?.fullSyncCompleted` alone cannot certify sync because SilverBullet accepts unscoped broadcasts. During the current attempt, observe a new `space-sync-complete` message whose source is exactly `navigator.serviceWorker.controller`; that worker must be activated and its script URL must equal `new URL('service_worker.js', document.baseURI).href` under the canonical same-origin Vault scope. Inspect only message type and worker identity, never message bodies or keys. Earlier closure-local completion evidence is not retrospectively observable; controller changes invalidate it, the readiness streak and in-flight proof reads. See [`VAULT_PREWARM_BRIDGE_SOURCE`](../../src/lib/vault-browser-scripts.ts).

For the index queue, when `getQueueStats` is a function, `await window.client.mq.getQueueStats('indexQueue')` must report `queued`, `processing`, and `dlq` all zero; otherwise, when `isQueueEmpty` is a function, `await window.client.mq.isQueueEmpty('indexQueue')` must return true. If neither API is callable, runtime performs no queue-specific check.

Finally, confirm key recoverability without exposing key bytes: request `/api/vault/<sid>/.vault-key` with authenticated credentials and verify only its HTTP status; `200` follows successful key derivation. Do not open the request's Response or Preview, parse its JSON, or print or copy its body. Correct the observed condition, then click Vault once to retry. With no other Vault preparing on the Dashboard, verify that the button turns green only after two complete checks and opens on the following click ([REQ-VAULT-018](../../sdd/spec/vault.md#req-vault-018-vault-control-gating-and-on-demand-prewarm-trigger) AC3/AC6, [REQ-VAULT-019](../../sdd/spec/vault.md#req-vault-019-vault-key-recoverable-open-gate) AC1-AC3, [REQ-VAULT-022](../../sdd/spec/vault.md#req-vault-022-vault-armed-state-open-flow-and-persistence) AC4).

**Current stale-worker case:** The first v3 prepare unregisters every stale same-origin `/api/vault/` worker and fails before canonical registration when re-enumeration still finds one ([REQ-VAULT-029](../../sdd/spec/vault.md#req-vault-029-canonical-browser-state-cutover-and-future-worker-safety) AC3/AC7). In DevTools → Application → Service Workers, confirm whether an old Vault scope remains. Close tabs still using that scope, unregister the stale Vault worker, reload the dashboard, and click Vault once; do not delete IndexedDB. Verify that only the current 32-hex Vault scope remains, unrelated workers are unchanged, and preparation reaches green. Wait until the card’s waiting label clears and the green control is enabled, then click again to open Vault ([REQ-VAULT-037 AC5](../../sdd/spec/vault.md#req-vault-037-vault-on-vs-code-dashboard-cards)).

For [REQ-VAULT-029 AC6](../../sdd/spec/vault.md#req-vault-029-canonical-browser-state-cutover-and-future-worker-safety), use an authorized disposable session in a browser profile with a confirmed stale same-origin Vault worker. Leave it registered before the first click. Verify the app removes it and registers the canonical worker before counting the control checks as cutover evidence. With reduced motion enabled, verify the available control is neutral at rest before the click, then shows accent preparation and green readiness without animation. When enabled, click again and verify the Vault tab opens. Record an observed replacement failure as a failure, not a pass. Mark the cutover check unexercised only if the fixture or observation is unavailable.

<a id="enterprise-governed-mode-after-flipping-the-r2-sse-c-toggle-r2-sync-fa"></a>
#### Enterprise Governed Mode: after flipping the R2 SSE-C toggle, R2 sync fails and the vault never becomes ready (some objects 400 on read)

**Fix detail:**

Reads can fall back once to the opposite regime, preserving mixed-bucket readability. Opportunistic `mixed-recovery` scheduling requires `ready` state and no healthy owning container; a dashboard read cannot force it. Even an unhealthy D1 workload owner blocks unsafe drain/mutation: ownership is rechecked before and after bounded best-effort drain, with no forced kill. Writers remain migration-gated. Use authorized lifecycle recovery/Stop and later ancillary scheduling; independent authorized verification remains necessary ([REQ-ENTERPRISE-021](../../sdd/spec/storage.md#req-enterprise-021-governed-mode-migration-safety-and-access-boundary) AC4/6/7). Preserve the immutable deployment key; rotation/reindex is not ciphertext recovery.

<a id="enterprise-mode-strict-gateway-egress-on-and-direct-internet-container"></a>
#### Enterprise Mode: Strict Gateway Egress ON and Browser REST/CDP, direct-internet or GitHub calls fail with 503 `EGRESS_UNAVAILABLE`, while own R2 sync / LLM keep working

**Cause detail:**

The `[[vpc_networks]]` `EGRESS` binding is unbound, so strict direct-internet, GitHub and Browser REST/CDP fail closed without direct fallback. Own R2, unrelated own-account Cloudflare APIs and separate LLM routing retain their existing direct paths; both Browser namespaces are excluded from that exemption ([AD86](../decisions/README.md#ad86-platform-native-cloudflare-primitives-bypass-strict-gateway-egress-only-direct-internet-egress-takes-cf1network)). The binding remains enterprise-only ([REQ-ENTERPRISE-016](../../sdd/spec/security.md#req-enterprise-016-strict-gateway-egress)).

**Fix detail:**

Redeploy to Enterprise so `EGRESS` is bound. To restore direct egress instead, transition protected managed-resource policy to mutable in the same Setup update that turns Strict Gateway Egress OFF, or make that transition first. Setup rejects OFF while protected policy remains active ([REQ-SETUP-016](../../sdd/spec/setup.md#req-setup-016-managed-resource-policy-safety)).

<a id="enterprise-mode-container-traffic-goes-out-directly-when-you-expected"></a>
#### Enterprise Mode: container traffic goes out directly (not through the Gateway) when you expected it routed

**Cause detail:**

Either Strict Gateway Egress is OFF (the default) or the deployment is non-enterprise, so the catch-all is not wired; alternatively, own R2 and unrelated own-account Cloudflare APIs retain the generic direct exemption, and the LLM interceptor retains its separate direct AI Gateway path ([AD86](../decisions/README.md#ad86-platform-native-cloudflare-primitives-bypass-strict-gateway-egress-only-direct-internet-egress-takes-cf1network), [REQ-ENTERPRISE-023](../../sdd/spec/security.md#req-enterprise-023-strict-gateway-egress-controller-transport) AC2, [REQ-ENTERPRISE-024](../../sdd/spec/security.md#req-enterprise-024-strict-gateway-egress-host-specific-interceptor-routing) AC2). Both own Browser namespaces and other accounts require Gateway when strict is active.

**Fix detail:**

For unexpected direct-internet traffic, verify the authorized Enterprise deployment and existing `setup:strict_egress` state. Direct own R2/unrelated own-account API/LLM traffic is intentional; direct Browser REST/CDP with strict ON is not. Check the exact deployed source and resolved strict state rather than weakening policy or substituting credentials.

<a id="enterprise-mode-strict-gateway-egress-on-and-the-session-hangs-on-sync"></a>
#### Enterprise Mode: Strict Gateway Egress ON and the session hangs on "Syncing…" / R2 persistence (vault & workspace bisync) stalls or times out

**Fix detail:**

Fixed: this account's own R2 (`<accountId>.r2.cloudflarestorage.com`) is account-scoped-exempt and egresses **direct** (never `cf1:network`), so bisync no longer depends on the Gateway path. Update the deploy to the build with the `isAccountScopedDestination()` exemption (`src/lib/controller-egress.ts`). The separate managed LLM AI Gateway path remains direct; Browser REST/CDP and caller-owned Cloudflare requests require Gateway when strict is enabled.

<a id="enterprise-mode-strict-gateway-egress-on-and-interactive-browser-run-f"></a>
#### Enterprise Mode: Strict Gateway Egress ON and interactive browser-run (Chrome DevTools / Pi `chrome-devtools`) fails with `400` "Could not connect to Chrome" / the CDP WebSocket handshake dies (`Network connection lost`), while non-interactive browser REST calls work

**Fix detail:**

Fixed: the `EgressController` detects an `Upgrade: websocket` request and **bridges a fresh `WebSocketPair`** to the upstream socket (accept both ends, forward frames/close/error both ways), returning a `101` carrying the client end. Browser-run's CDP WS is now claimed by the per-host `CloudflareBrowserInterceptor` ([REQ-BROWSER-008](../../sdd/spec/browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container)), which bridges the upgrade the same way and injects the real Browser Rendering token worker-side — the container carries only the non-secret placeholder; the generic `EgressController` bridge also serves Browser upgrades if the specialized handler is absent. Both paths require Gateway under strict mode, without direct fallback; non-101 refusals remain refusals and missing binding returns 503. Real Gateway-routed navigation, inspection and closure still require authorized live compatibility evidence, not just socket fixtures.

Returning the upstream `101`+`webSocket` *as-is* (an earlier build) does **not** hand the socket back to the container — it stalls and is `canceled`; the bridge is what makes it work ([REQ-ENTERPRISE-023](../../sdd/spec/security.md#req-enterprise-023-strict-gateway-egress-controller-transport) AC3, [AD87](../decisions/README.md#ad87-egresscontroller-re-signs-own-account-r2-container-holds-a-placeholder-key-bridges-websocket-upgrades-and-resolves-strict-via-props)).

Update the deploy to the build with the WebSocket-**bridge** path (`src/egress-controller.ts`).

**If browser-run still `canceled`s after this deploy** (the open point on whether an *outbound* interceptor propagates a returned `101`): the per-host `CloudflareBrowserInterceptor` already claims `api.cloudflare.com` ahead of the `'*'` catch-all and bridges the CDP WS itself, injecting the real token at that boundary while the container carries only the placeholder ([REQ-BROWSER-008](../../sdd/spec/browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container)).

#### Managed interactive browser returns `503 BROWSER_UNAVAILABLE`

This differs from a Gateway or WebSocket bridge failure. The managed browser reference must still match its owner, session, lifecycle generation and relevant configuration; authority is checked again after provider attachment. An acquisition with an unknown outcome leaves a durable uncertainty marker, so reconnect cannot blindly create another browser. A transport error retains the known reference and is not proof of provider expiry ([REQ-BROWSER-011](../../sdd/spec/browser-run.md#req-browser-011-owner-bound-interactive-browser-continuity), [REQ-BROWSER-012](../../sdd/spec/browser-run.md#req-browser-012-managed-browser-attachment-authorization)).

Check current session authority, the transport error and any unresolved mutation first. A `503` alone does not justify replacement. Do not loop reconnects, export cookies, replay a timed-out mutation, list account-wide sessions or switch identity. For a separate persistent pre-navigation WebSocket handshake `404`, follow [Browser Run recovery](../../preseed/agents/pi/skills/browser-run/SKILL.md#enterprise-browser-replacement) only if the current user has explicitly authorized replacement and loss of access to the retained tabs and sign-in. Reconnect alone never replaces a browser. Use the site's normal authorized login if needed after replacement. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor -->

#### Caller-owned Cloudflare credentials

- `400 CF_CREDENTIALS_INVALID` is a local selection refusal: check malformed Bearer syntax, incomplete key/email pairs, conflicting identities or the wrong mode's reserved placeholder. Do not substitute a managed token.
- An upstream `401`/`403` remains the caller credential's result, even when a managed connection exists. Native-provider and Operator policy refusals remain distinct and authoritative.
- `503 EGRESS_UNAVAILABLE` means required strict inspection is unavailable. Restore the binding rather than bypassing inspection; caller credentials never inherit the administrator Browser backend exemption.

## GitHub Integration

When the GitHub card appears disconnected, note the time and the affected request’s `X-Request-ID` if available. On the affected Worker, search Info and Warn for **GitHub panel outcome** and match its `requestId` when available. An absent event does not establish whether the grant is healthy or deleted. <!-- @impl: src/routes/github.ts::logGithubPanelOutcome -->

Compare `operation`, `outcome`, and `upstreamStatus` when present. `grant_unavailable` means the step found no usable grant. `credential_rejected` records a GitHub `401`; `upstream_http_error` records a different non-success HTTP status. `upstream_transport_error` means the request failed before a reply. `upstream_response_error` means a reply was unusable even if its status was `200`. <!-- @impl: src/routes/github.ts::app -->

Match `operation: repos` events by `requestId` before deciding how to recover. `refreshTrigger` distinguishes proactive renewal from renewal after rejection. The renewal event's `upstreamStatus`, when present, is from the token exchange, not the repository request. `alreadyRenewed: true` on the rejection explains why there was no second exchange. <!-- @impl: src/routes/github.ts::app --> <!-- @impl: src/lib/github-token.ts::resolveGithubToken -->

- `refresh_skipped_non_app`: unsupported token source (for example PAT). `refresh_skipped_no_expiry`: no recorded expiry. `refresh_token_missing`: no stored refresh token. None of these outcomes attempts an exchange.
- `grant_changed` describes the different grant found on reread, not the rejected grant; reactive renewal does not replay under it. `refresh_grant_unavailable` (including a readable record with a non-string bearer) and `refresh_storage_read_error` omit grant metadata. Reactive rereads may report these before or after exchange; proactive rereads report them only after a successful exchange. No reread confirms a write. <!-- @impl: src/lib/github-token.ts::resolveGithubToken -->
- `refresh_rejected`, `refresh_unavailable`, or `refresh_invalid_response`: the exchange did not return a usable replacement. `refresh_storage_error`: the exchange succeeded, but the replacement write was not confirmed. Its metadata describes the final checked grant, not the unconfirmed replacement.
- `refresh_persisted`: KV accepted the replacement; this does not prove the bearer was sent or that GitHub accepted it. `refresh_reused_concurrent` means proactive renewal used a qualifying reread grant; it proves neither rotation nor a write by this request.

`grantSource`, `hasRefreshToken`, and `hasExpiry` describe the grant without exposing its credentials. Match `grantRevision` on a rejection to **GitHub grant persisted** or the request's `refresh_persisted` event. `grantRevisionPresent: false` means no revision was available; it does not prove that the grant was stale. These logs explain Codeflare's decision, not GitHub's reason for rejecting a token. Collect request IDs and fixed diagnostic fields only, never response bodies, headers, or credentials. ([REQ-GITHUB-002](../../sdd/spec/github.md#req-github-002-github-panel-and-repository-listing)) <!-- @impl: src/lib/github-token.ts::writeDeployKeys -->

| Symptom | Cause | Fix |
|---------|-------|-----|
| GitHub panel not visible while `GET /api/github/status` returns `{ enabled: true }` | The current Dashboard renders the GitHub face whenever GitHub is enabled, with no session-tier gate ([REQ-GITHUB-002](../../sdd/spec/github.md#req-github-002-github-panel-and-repository-listing), [REQ-GITHUB-007](../../sdd/spec/github.md#req-github-007-broaden-the-panel-gate-beyond-enterprise)). A missing face indicates stale frontend assets/state rather than Standard versus Advanced mode. | Reload the current deployment assets and reopen the session/dashboard. Verify the deployed head contains the current GitHub panel and that the backend remains enabled; changing session tier is not a fix. |
| `GET /api/github/connect` returns `503 GITHUB_NOT_CONFIGURED` | No provider is available. Every mode resolves the admin Setup KV provider first, then falls back to environment GitHub App or OAuth credentials when KV is unconfigured. | Configure the GitHub App or OAuth App in the admin Setup wizard. Environment credentials remain a fallback; a configured GitHub App takes precedence over OAuth. |
| `/api/github/repos` returns `409 NOT_CONNECTED` or `502 GITHUB_CREDENTIAL_REJECTED` | `409` means no usable credential before the repository request. `502` here means a final GitHub `401`, including when the grant is missing, unreadable, unusable, or changed during recovery. Neither is a Codeflare sign-in failure. | Correlate `operation: repos` logs by request ID before reconnecting. Reconnecting replaces the grant under investigation; a missing revision alone is not a reason to reconnect. |
| `/api/github/repos` logs `grant_lookup_failed` and returns `500`, or returns `502 UPSTREAM_ERROR` | `500` here means the initial credential lookup threw. `502 UPSTREAM_ERROR` can mean an unexpected credential-read exception before or after a reactive exchange, or another upstream failure. A read exception stops recovery without replay or writing credentials. | Correlate logs by request ID and investigate the failing stage. Do not reconnect for these errors. See the [API contract](api-reference.md#github-integration). |
| `/api/github/repos` returns `503 GITHUB_REFRESH_UNAVAILABLE` | A temporary renewal failure with no usable grant recovered takes precedence over a prior GitHub `401`; optional counts never start their own renewal ([REQ-GITHUB-324](../../sdd/spec/github.md#req-github-324-dashboard-repository-loading-during-github-token-renewal)). <!-- @impl: src/lib/github-token.ts::resolveGithubToken --> | Allow the Vibe Dashboard to retry an initial listing that has no loaded results. For other lists, retry the listing rather than reconnecting. |
| Enterprise GitHub egress returns `401 GITHUB_NOT_CONNECTED` | The interceptor found no valid token; this is distinct from lookup or upstream failures. <!-- @impl: src/github-interceptor.ts::GitHubInterceptor --> | This response is sent before forwarding ([REQ-GITHUB-003 AC3](../../sdd/spec/github.md#req-github-003-enterprise-egress-injected-github-credentials)). If `/api/github/status` still reports connected, wait briefly and retry once. Reconnect if the connection is absent or renewal still fails. |
| Clone fails with "already exists" / `409 CLONE_TARGET_EXISTS` | `$USER_WORKSPACE/<repo-name>` already exists; clone refuses to overwrite it | Choose a different target or new session. Existing-folder rename/deletion requires separate authorization. |
| Clone returns `503 NOT_RUNNING` | The target session's container is asleep, so `POST /api/github/clone` (running-session path) cannot reach it | Start/wake the session first, or use the new-session clone (`POST /api/sessions` with a `clone` field), which clones before the agent starts ([REQ-GITHUB-004](../../sdd/spec/github.md#req-github-004-clone-a-repository-into-a-session)). |
| The clone picker is still open and reports failure after you stop a new session before it is ready | Stop cancelled startup after creation. The [picker alert](../../sdd/spec/github.md#req-github-322-clone-launch-recovery) does not confirm a GitHub error or rollback. <!-- @impl: web-ui/src/stores/session.ts::createSessionWithClone --> | Reopen the same repository picker if dismissed. Use Code to retry a saved Code clone; Vibe does not offer it. For availability and cleanup, see [saved clone retry](#saved-clone-retry). |
| `429` from connect / repos / clone | Per-user rate limits: connect/disconnect 20/min, repos 60/min, clone 20/min | Wait for the window — the `Retry-After` and `X-RateLimit-*` response headers give the retry delay and the ceiling/remaining count — then retry. |
| In enterprise, the in-session `GH_TOKEN` env shows `codeflare-enterprise` instead of a real token | By design — the container holds only a non-secret placeholder; the real token is injected at the egress boundary ([REQ-GITHUB-003](../../sdd/spec/github.md#req-github-003-enterprise-egress-injected-github-credentials)) | Not a bug. git/`gh`/API calls to github.com still authenticate because injection happens at egress. For an interceptor `401 GITHUB_NOT_CONNECTED`, see the Enterprise row above. |

The refresh fixtures cover a known expiry, stored rotation, and a missing or failed refresh. An App token without a recorded expiry is used without renewal ([REQ-GITHUB-333](../../sdd/spec/github.md#req-github-333-github-app-tokens-without-recorded-expiry)). A successful lookup or connected panel does not prove that a token has expiry metadata or that renewal works. <!-- @impl: src/lib/github-token.ts::resolveGithubToken -->

### Saved clone retry

**Retry Start** keeps the original launch surface. Pending Stop, Kill, or temporary absence disables it. Confirmed Delete or accepted Running clears [saved recovery](../../sdd/spec/github.md#req-github-322-clone-launch-recovery). If Running, open the existing session from Dashboard. <!-- @impl: web-ui/src/components/github/ClonePicker.tsx::ClonePicker --> <!-- @impl: web-ui/src/stores/session.ts::retryCloneStart -->

**Retry Start** clears that session’s previous Vibe Start warning. If a Vibe retry is also unconfirmed, it shows the new warning ([REQ-AGENT-279 AC7](../../sdd/spec/agents.md#req-agent-279-direct-vibe-session-launch)).

## Browser Run

| Symptom | Cause | Fix |
|---------|-------|-----|
| In an advanced session the browser tools (`browser_markdown` / `chrome-devtools`) are missing and the `browser-run` / `browser-e2e` skills are absent | No Cloudflare Browser Rendering token is configured, so the whole browser-run surface is withheld — the MCP servers and the Pi extension self-gate, and the skills are stripped ([REQ-BROWSER-007](../../sdd/spec/browser-run.md#req-browser-007-enterprise-admin-configured-browser-rendering-token)) | Enterprise: an admin sets the Browser Rendering token (+ account id) in the Setup wizard. Other modes: paste a Cloudflare token carrying `Browser Rendering - Edit` in Push & Deploy settings. Takes effect on the next session start. |
| Managed Browser Run tools missing in a Standard (default) session | Managed Browser Run is advanced-mode only | Use an advanced/Pro session with both credentials configured. This gate is separate from a user's own MCP configuration. |

The Quick Action fixtures distinguish an empty text render (whitespace-only content) from an HTTP failure (tool error). Neither establishes that a successful HTTP response has a usable result. A missing scrape result can currently throw during output formatting; the tool-error contract in [REQ-BROWSER-003](../../sdd/spec/browser-run.md#req-browser-003-pi-native-browser-run-wrapper) AC5 remains open for that case.

<a id="diagnostic-commands"></a>
## Diagnostic Command Reference

**Check container status:** Use an authenticated, secret-safe client against `/api/container/startup-status?sessionId=<id>`. Do not put credentials in logged shell history; keep protected response content scoped. Resolve the actual environment Worker name for the log commands below.

**Verify secrets:**
```bash
wrangler secret list
# Expected: CLOUDFLARE_API_TOKEN, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY
```

**Monitor logs:**
```bash
wrangler tail codeflare
wrangler tail codeflare --status error
```

---

## Related Documentation
- [Architecture](architecture.md#system-components) - System component overview
- [Configuration](configuration.md#secrets) - Secret management
- [Container](container.md#container-startup) - Container startup sequence
- [Storage & Sync](storage-and-sync.md) - Sync mechanics
- [Authentication](authentication.md) - Auth flow
- [Security - GitHub Token Handling](security.md#github-token-handling) - Egress-injection model, placeholder token, non-enterprise behaviour
- [Configuration - GitHub Integration](configuration.md#github-integration) - GitHub App vs OAuth provider, env var reference

---

<a id="specification-coverage"></a>
## Requirement and Source Map

Exhaustive requirement status remains in the specialist SDD domains. Recipes carry clause-local links; this map routes diagnosis to the authoritative subsystem.

| Recipe family | Requirements / source owner | Canonical contract |
|---|---|---|
| Browser IDE | Browser IDE SDD; Worker/host/package sources | [Terminal & IDE](terminal-and-ide.md), [Container](container.md), [Package README](../../openvscode/README.md) |
| Authentication/setup | Authentication and Setup SDD | [Authentication](authentication.md), [Configuration](configuration.md) |
| Terminal/mobile | Terminal SDD with retained MOB IDs | [Terminal & IDE](terminal-and-ide.md), [API Reference](api-reference.md#terminal) |
| Session/container | Session Lifecycle and Operations SDD | [Container](container.md), [Storage & Sync](storage-and-sync.md) |
| Storage/Vault | Storage, Vault, Memory SDD | [Storage & Sync](storage-and-sync.md), [Vault](vault.md) |
| Agents/review/CI | Agents and Operations SDD | [Preseed](preseed.md), [CI/CD](ci-cd.md) |
| Enterprise/provider | Models & Routing, Security, GitHub, Browser Run SDD | [Security](security.md), private [Enterprise deployment](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/enterprise.md), and [integration runbooks](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/integrations/github-provider.md) |
