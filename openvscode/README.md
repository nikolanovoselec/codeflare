# Browser IDE agents

**Audience:** Browser IDE contributors

**Owns:** agent inventory selection, owned extension composition, user-extension manifest restore/capture, package-local process adapters, UI-state projection code, package compatibility, and package verification.

**Does not own:** public routes, container lifecycle, system-wide security rationale, deployment configuration, or durable persistence policy. Those remain in the canonical documentation lanes.

The directory name is a retained private migration identifier. The selected IDE agent is always a separate process and conversation from terminal tab 1.

## Contents

- [Selection and UI](#selection-and-ui)
- [Package map](#package-map)
- [Native Pi Chat](#native-pi-chat)
- [Official Claude Code](#official-claude-code)
- [User-managed extension continuity](#user-managed-extension-continuity)
- [Workspace selection and safe continuity](#workspace-selection-and-safe-continuity)
- [Develop and verify](#develop-and-verify)
- [Canonical references](#canonical-references)

## Selection and UI

| Tab 1 | Immutable inventory | IDE experience |
|---|---|---|
| Exact `pi` | `/opt/codeflare/openvscode/extensions/pi` | **Codeflare** is the default panel participant and produces host-owned native Inline Chat edits; panel Pi remains unrestricted |
| Exact supported Claude command on a Claude-enabled image | `/opt/codeflare/openvscode/extensions/claude` | Anthropic's official Claude Code panel in the right sidebar |
| Unsupported or invalid configuration | `/opt/codeflare/openvscode/extensions/none` | No agent extension |

An absent `TAB_CONFIG` defaults to Claude only on a Claude-enabled image. A Claude selection on an image without Claude uses the empty base. Malformed JSON, duplicate tab IDs, missing tab 1, command suffixes, and unsupported agents select the empty base inventory. Classification never executes or rewrites the terminal command. At launch, entries from that immutable base are symlinked into `/run/codeflare/openvscode/data/extensions`; native user installs and lazy restores are real directories beside them. The unsupported base stays empty even when the writable layer contains user-managed extensions.

Every inventory manages `workbench.startupEditor` to `none`, suppressing code-server's default Welcome editor, then opens only the owned Codeflare welcome editor with self-contained nonce-bound HTML. It establishes full VS Code and the shared live workspace as universal, then identifies native Pi, the official Claude Code panel, or editor-only mode. Its action opens Codeflare Chat, Claude Code, or Explorer respectively; the welcome package contributes no agent/model surface or external content.

Integrated terminals default to **Bash** for Terminal workspaces and **Codeflare Session Agent** for VS Code workspaces. Both profiles remain available. Bash sets `MANUAL_TAB=1` to skip agent autostart; the agent profile starts the configured agent. In a managed Code or Vibe workspace, the profile starts a separate Pi rather than opening the primary transcript. <!-- @impl: openvscode/claude/managed-settings.mjs::defaultTerminalProfile --> Managed settings hide code-server's duplicate auto-detected lowercase `bash` entry while leaving unrelated detected profiles available ([REQ-IDE-047](../sdd/spec/browser-ide.md#req-ide-047-bash-first-browser-ide-terminals)).

## Package map

| Area | Location | Responsibility |
|---|---|---|
| Inventory and activation | `agent-sidebar/src/extension.ts` | Participant/model registration, inventory context, welcome integration |
| Native Pi adapter | `agent-sidebar/src/pi/` | RPC lifecycle, prompts, approvals/dialogs, native Chat surfaces |
| Inline proposal gate | `../preseed/agents/pi/extensions/inline-edit.ts` | Per-turn proposal-only tools and exact panel-tool restoration |
| Packaging | `agent-sidebar/src/package-extension.ts`, `agent-sidebar/esbuild.mjs` | Deterministic extension output and package identity |
| Welcome extension | `agent-sidebar/src/welcome*.ts`, `agent-sidebar/welcome-package.json` | Shared editor content and inventory-specific actions |
| User extension continuity | `agent-sidebar/src/extension-persistence.ts`, `extension-persistence-policy.json`, `../scripts/browser-ide-extensions.py` | Strict manifest validation, lazy Open VSX restore, live capture, and reap backstop |
| Claude projection | `claude/` | Allowlisted config projection and managed settings around the unmodified package |
| Package tests | `agent-sidebar/test/`, `claude/test/` | Behavioral package and projection verification |

### Composition traceability

These package-local references retain the original Container guide's implementation and test anchors without creating a second runtime or acceptance ledger. The named tests describe their contract; this relocation is not evidence of a new test run.

| Package concern | Original implementation and evidence anchors |
|---|---|
| Agent classification and immutable/writable inventory composition | <!-- @impl: entrypoint.sh::_openvscode_agent_kind --> <!-- @impl: entrypoint.sh::_openvscode_extensions_dir --> <!-- @impl: entrypoint.sh::_openvscode_seed_extension_layer --> <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyUnsupportedInventory --> |
| Native participant and host eligibility adapters | <!-- @impl: openvscode/agent-sidebar/package.json::chatParticipants --> <!-- @impl: openvscode/agent-sidebar/package.json::enabledApiProposals --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::activate --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::HOST_VISIBLE_MODEL --> <!-- @impl: openvscode/agent-sidebar/src/extension.ts::HOST_FALLBACK_MODEL --> |
| Native RPC, prompt and isolated spawn composition | <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::NativePiRuntime --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::buildNativePiPrompt --> <!-- @impl: openvscode/agent-sidebar/src/pi/native-chat.ts::runNativePiChat --> <!-- @impl: openvscode/agent-sidebar/src/pi/session.ts::FIXED_PI_SPAWN_SPEC --> |
| Controller-owned proposal and dialog gates | <!-- @impl: openvscode/agent-sidebar/src/pi/approval-bridge.ts::ApprovalBridge --> <!-- @impl: openvscode/agent-sidebar/src/pi/vscode-approval-host.ts::VsCodeApprovalHost --> <!-- @impl: openvscode/agent-sidebar/src/pi/inline-edit-validation.ts::validateInlineTextEdits --> <!-- @impl: openvscode/agent-sidebar/src/pi/node-rpc-backend.ts::parseInlineEditResult --> <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::registerInlineEditMode --> <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::constrainInlineOpenAiPayload --> <!-- @impl: preseed/agents/pi/extensions/inline-edit.ts::requestSidebarReasoningSummary --> |
| Managed settings and profile projection | <!-- @impl: openvscode/claude/managed-settings.mjs::buildBaseOpenVscodeSettings --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildOpenVscodeSettings --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildPiOpenVscodeSettings --> <!-- @impl: openvscode/claude/managed-settings.mjs::buildUnsupportedOpenVscodeSettings --> <!-- @impl: openvscode/claude/prepare-sidebar-config.mjs::writeOpenVscodeProfileState --> |
| UI state, extension intent and welcome lifecycle | <!-- @impl: scripts/browser-ide-ui-state.py::capture --> <!-- @impl: scripts/browser-ide-ui-state.py::restore --> <!-- @impl: scripts/browser-ide-extensions.py::capture --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::activateExtensionPersistence --> <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::activate --> |
| Product branding | <!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-039 AC2: native Pi registers the Codeflare brand icon) --> <!-- @test: openvscode/agent-sidebar/test/welcome-extension.test.ts (REQ-IDE-039 AC3: welcome panel uses the Codeflare brand icon) --> <!-- @test: openvscode/agent-sidebar/test/packaging.test.ts (REQ-IDE-039 AC4: packaged brand icon matches the product icon) --> |

## Native Pi Chat

The owned extension registers stable participant ID `codeflare.pi`, visibly named **Codeflare**, in panel Chat and the pinned editor Inline Chat surface. Its hidden fallback and visible account-free model exist only to satisfy the pinned host's eligibility and model lookup; neither performs inference or requests authorization.

The pinned private request contract distinguishes editor submissions and supplies the invoking document, selection, and whole range. Codeflare uses that host-owned location as the sole editor source and emits one empty `textEdit` start marker, one validated edit batch, then one completion marker for the same URI. The managed Pi profile disables the configuration-gated chat-edited-file opener; the host's separate different-URI side-group path remains identity-driven. The pinned Inline controller owns native Keep/Close, session settlement, disposal, and navigation; Codeflare emits no review confirmation, notification action, Chat Editing command, or document reopen. Pi RPC remains the inference path and does not use VS Code Authentication or Copilot.

Pi disables the host's unrelated built-in AI setup through managed settings and reasserts that setup hidden before refreshing its account-free models, so the bottom-right status does not compete with Codeflare; the registered participant remains available, while provider generation and VS Code Authentication stay outside Pi inference.

The first request lazily starts one IDE-owned `/usr/local/bin/pi --mode rpc --no-session --no-themes` process. Unrestricted panel turns and proposal-only editor turns share its FIFO in-memory conversation, separate from terminal Pi ([REQ-IDE-025](../sdd/spec/browser-ide.md#req-ide-025-shared-ide-pi-conversation)). Under [REQ-IDE-061](../sdd/spec/browser-ide.md#req-ide-061-ide-pi-turn-tool-isolation), the inline command saves the exact panel tool set, dispatches through Pi's `ExtensionAPI.sendUserMessage`, and restores the tools around one terminating proposal call. Accepted turns retain the process; cancellation, malformed proposals, either Pi inline-dispatch error envelope, failure, exit, or deactivation boundedly reap it before replacement.

The package captures bounded canonical-workspace editor context and rejects external paths, symbolic aliases, and malformed references. During an active editor request, the local **Codeflare Inline Chat** Output channel records bounded revision, settings, and sanitized request, stream, and tab identities. It retains basenames while excluding URI userinfo, directory paths, query, fragment, tab labels, and document content; it does not instrument panel turns. Native `select` and `input` requests use bounded VS Code dialogs. Panel Pi retains direct tools and unrestricted container access. Its provider-emitted reasoning uses the native thinking presentation, while tool calls emit one argument-free status per bounded activity category rather than one row per call. Inline proposals target only the host-captured invoking document, fail on stale or invalid ranges, and use native controller-owned Keep/Close because Pi never applies those edits directly. Schema-invalid raw proposals may be corrected within the same turn under a three-attempt bound; invalid-only settlement reports a bounded correlation, summary, count, or geometry category.

Detailed lifecycle, trust, and state contracts belong to [Container](../documentation/lanes/container.md#code-server-browser-ide) and [Security](../documentation/lanes/security.md#browser-ide-native-agents).

### Inline composition evidence

The invoking host editor location owns the document identity even after focus changes. The package validates it before proposal emission; controller-owned text-edit markers and managed opener policy retain native Keep/Close behavior. These original traceability references identify behavioral contracts, not new test results. <!-- @impl: openvscode/agent-sidebar/src/extension.ts::parseInlineEditorLocation --> <!-- @impl: Dockerfile::rm -rf /opt/code-server/lib/vscode/extensions/copilot -->

<!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-005 AC5 + REQ-IDE-013 AC1 + REQ-IDE-019 AC2+AC5 + REQ-IDE-034: native Pi registers account-free panel and editor Chat) -->
<!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-020 + REQ-IDE-026 + REQ-IDE-029 + REQ-IDE-033 + REQ-IDE-034: inline edits stay bound to the invoking host document) -->
<!-- @test: openvscode/agent-sidebar/test/activation.test.ts (REQ-IDE-033: missing or malformed host editor location fails before Pi or edit emission) -->
<!-- @test: openvscode/agent-sidebar/test/backend-generation.test.ts (REQ-IDE-030: inline Pi accepts a valid retry after one invalid raw result) -->
<!-- @test: openvscode/claude/test/managed-settings.test.mjs (REQ-IDE-018 + REQ-IDE-019 AC6 + REQ-IDE-021 AC1 + REQ-IDE-033: Pi settings keep Inline edits in the invoking editor) -->

## Official Claude Code

The image uses Anthropic's exact checksum-pinned package without patching or redistributing its source; the [pin manifest](agent-sidebar/official-claude.json) and [checksum-validating build stage](../Dockerfile) are the direct evidence. Codeflare prepares an allowlisted temporary configuration projection and managed settings outside the package. The official extension owns its loopback-authenticated IDE MCP transport, panel, context, native diffs, and lifecycle; Codeflare adds no public relay or tool-approval layer.

Claude package-selection, pinning, and complete-image behavior belong to [Container](../documentation/lanes/container.md#code-server-browser-ide). Projection-file mechanics belong to [Claude IDE configuration](claude/README.md).

## User-managed extension continuity

The native Extensions view remains the only install, update, and uninstall UI. The built-in welcome extension activates after workbench startup, reads the strict version-1 `~/.codeflare/ide-extensions.json`, requires its durable warning acknowledgement, restores missing exact Open VSX versions with concurrency two, applies contributed settings after registration, and uses one unpinned fallback only for a structured not-found result. The restore call reports other failures in one bounded warning. Live and reap capture preserve a failed pin while its conflicting registry row remains unchanged. A successful fallback can update the saved version. This bootstrap never delays code-server launch.

Under [REQ-IDE-062](../sdd/spec/browser-ide.md#req-ide-062-user-extension-intent-capture), live capture reads `extensions.json`, excludes the three fixed IDs, normalizes ordinary IDs to lowercase, and records the registry's actual versions and optional platform/timestamp metadata. Only a matching bounded `.obsolete` key proves uninstall; absence alone may be a gallery failure. When the registry omits the platform, capture can use the saved platform to match the exact uninstall marker. A bounded handoff beside the runtime registry preserves that match across live and reap capture until the marker or row changes. The same handoff guards failed pins; it is not synced and does not wake bisync by itself. Contributed global settings are captured only when they are bounded plain JSON and are not Codeflare-managed or UI-continuity keys. Registry, extension-host, and contributed-setting signals share a two-second debounce. Welcome deactivation flushes a pending settings capture, and the reap-time Python backstop updates identities without replacing settings. Every changed atomic write wakes the existing bisync daemon; there is no separate R2 writer.

The warning gates the first capture of an extension identity and manifest-driven restore commands until acknowledgement. It does not gate native activation of extensions already installed in the writable inventory. Extensions can execute root-capable code and read session files or credentials; code-server grants proposed APIs broadly and disables VSIX signature verification. Open VSX over TLS is the supported gallery. The manifest stores no VSIX/extracted bytes, extension/global/workspace storage, SecretStorage, Accounts, enablement, keybindings, snippets, or secondary downloads. Private VSIX bytes remain session-local, but capture can record their installed registry IDs and versions. Simultaneous sessions retain whole-file newest-wins convergence.

## Workspace selection and safe continuity

The public Browser IDE location stays clean and rejects browser-supplied workspace selectors at Worker and host boundaries. Only the private loopback root hop receives the canonical workspace. Its projected `vscode-remote` folder uses the proxy's canonical public browser authority rather than code-server's server-side `remote` placeholder, keeping renderer and extension-host document identities equal. This limits public navigation; terminals, trusted extensions, and agents retain container filesystem access.

Live code-server state remains ephemeral. Package code exports only the approved theme, string keyboard layout, Explorer expansion, and canonical in-workspace open-file state into the bounded UI snapshot. The separate extension manifest holds only bounded intent and contributed settings as described above. Credentials, authentication, package bytes, unapproved settings, extension/global/workspace storage, editor databases, chat history, logs, WAL, and SHM are excluded. The canonical persistence and security consequences belong to [Container](../documentation/lanes/container.md) and [Storage & Sync](../documentation/lanes/storage-and-sync.md).

<a id="build-and-verification"></a>
## Develop and verify

From `openvscode/agent-sidebar/`:

```sh
npm install
npm run check:dependencies
npm run typecheck
npm test
npm run build
```

The suite includes the parent extension, native Pi behavior, packaging, welcome extension, and `../claude/test/*.test.mjs` projection tests through the package Vitest configuration. GitHub Actions remains authoritative for deterministic report reconciliation and complete-image smoke verification.

Volatile Node, code-server/Code OSS, Pi, and Claude pins remain owned by package manifests, Docker inputs, lockfiles, and [Container](../documentation/lanes/container.md); this reference does not duplicate them.

## Canonical references

- [Terminal & IDE — Browser IDE](../documentation/lanes/terminal-and-ide.md#browser-ide)
- [Container — code-server Browser IDE](../documentation/lanes/container.md#code-server-browser-ide)
- [Security — Browser IDE native agents](../documentation/lanes/security.md#browser-ide-native-agents)
- [Browser IDE requirements](../sdd/spec/browser-ide.md)
- [Documentation router](../documentation/README.md)
