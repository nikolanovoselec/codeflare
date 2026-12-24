# Sessions & Runtime

Container image contents, startup and readiness, session authority, supervision, idle policy, recovery, and teardown.

**Audience:** Operators, Developers

**Owns:** image contents; D1 session catalog and lifecycle projection; startup/readiness; host/runtime supervision; idle policy; generation-fenced recovery and teardown. **Does not own:** durable-file reconciliation detail, endpoint schemas, entitlement policy, credential-containment rationale, terminal/editor client interaction, or package-local IDE adapters.

## Contents

- [Container Image](#container-image)
- [Runtime Paths](#runtime-paths)
- [Lifecycle authority](#lifecycle-authority)
- [Runtime Lifecycle](#runtime-lifecycle)
- [Runtime recovery and status](#runtime-recovery-and-status)
- [Cutover boundary](#cutover-boundary)
- [Schema and mutation design](#schema-and-mutation-design)
- [Agent Runtime Interfaces](#agent-runtime-interfaces)
- [Release and Deployment Alias](#release-and-deployment-alias)
- [Lifecycle evidence boundaries](#lifecycle-evidence-boundaries)
- [Agent runtime qualification](#agent-runtime-qualification)
- [Requirement and Source Map](#requirement-and-source-map)
- [Related Documentation](#related-documentation)

<a id="container"></a>
## Container Image

**File:** `Dockerfile`. Base: digest-pinned `mirror.gcr.io/library/node:26-bookworm-slim`. Dockerfile records Public ECR HTTP 429 throttling on shared GitHub Actions runners as the reason for using Google's Docker Hub mirror. The multi-stage builder compiles native addons; the runtime has no build tools.

### Installed Tools

| Category | Packages |
|---|---|
| Sync | rclone |
| Version control | git, github-cli (gh), lazygit |
| Editors | vim (symlinked to neovim), neovim, nano |
| Network | curl, openssh-client |
| Process | procps (ps, pgrep) |
| Utilities | jq, python3 plus `python` alias, ripgrep, fd, tree, htop, tmux, yazi, fzf, zoxide, bat |
| Terminal runtime | Herdr, checksum-pinned official Linux x86-64 binary, image-owned config, Apache-2.0 attribution |

[zoxide 0.11](https://github.com/ajeetdsouza/zoxide/releases/tag/v0.11.0) converts jump history from `db.zo` to `db.txt` on first use and then removes `db.zo`. Back up `db.zo` before using the new version if you need to roll back to 0.10. <!-- @impl: Dockerfile::ZOXIDE_VERSION -->

The image builds gh 2.108.0 and rclone 1.76.1 with `golang.org/x/net` 0.65.0 for CVE-2026-97044 and CVE-2026-97047. Both retain the fix for [CVE-2026-78661](https://pkg.go.dev/vuln/GO-2026-6860). Build metadata checks verify the fixed module in gh and both rclone control/patched binaries. The gh executable identifies its dependency rebuild as `2.108.0-codeflare-xnet1`; official package support files remain. Rclone bookkeeping, whole-home sync policy and SDK versions are unchanged. The patched S3 client supports verified empty reads only for the scoped Hermes transfer; the builder exercises that boundary before shipping the client. The normal final-image vulnerability gate still applies. <!-- @impl: Dockerfile::rclone-builder --> <!-- @impl: Dockerfile::gh-builder --> <!-- @impl: Dockerfile::runtime -->

Copilot installs from the pinned npm dependency. <!-- @impl: preseed/npm-tools/package.json::@github/copilot --> `slirp4netns`, `iptables`/`ip6tables`, and util-linux sandbox tooling are included. <!-- @impl: Dockerfile::slirp4netns --> This grants neither TUN access, privileged containers, nor local-network permission; platform restrictions and explicit sandbox policy still apply.

Copilot now reads user settings from `~/.copilot/settings.json`, ignoring user-setting keys in `config.json`; Codeflare does not move authentication fields or rewrite user files. The former `/sandbox ca install` command is replaced by CA create/trust operations. Sandbox shells no longer inherit ambient `GITHUB_TOKEN` by default; existing credential interception and explicit sandbox policy remain authoritative. Verify sandbox Git/MCP and BYOK routing with the selected runtime rather than widening token inheritance. Upstream release references: [settings location](https://github.com/github/copilot-cli/releases/tag/v1.0.93), [CA commands](https://github.com/github/copilot-cli/releases/tag/v1.0.91), and [token inheritance](https://github.com/github/copilot-cli/releases/tag/v1.0.92).

### Bundled image tooling

SVG, PNG and JPEG rendering/conversion tools install at build time, not startup. Use `rsvg-convert drawing.svg -o drawing.png`, `convert drawing.png drawing.jpg`, or Python `PIL`. DejaVu fonts live at `/usr/share/fonts/truetype/dejavu/`. Bookworm supplies ImageMagick `convert`/`identify`, not the ImageMagick 7 `magick` launcher.

`python3 -m pip` is included. Install additional Python dependencies in `python3 -m venv .venv`, without bypassing Debian system-Python protection; `--system-site-packages` also exposes bundled Pillow. No model weights or paid generation service are included. Existing sessions keep their original image until normal lifecycle replacement. [REQ-OPS-062](../../sdd/spec/operations.md#req-ops-062-build-bundled-basic-image-tooling) owns offline image manipulation; [REQ-OPS-172](../../sdd/spec/operations.md#req-ops-172-bundled-python-packaging-tools) owns system and virtual-environment pip. <!-- @impl: Dockerfile::librsvg2-bin -->

APT sources use HTTPS. Additional package installation requires `apt-get update` because image indexes are cleared. Strict enterprise egress still requires an approved HTTPS destination and the existing policy path; HTTPS does not guarantee reachability. Never disable certificate or repository-signature verification ([REQ-OPS-063](../../sdd/spec/operations.md#req-ops-063-https-distribution-package-sources)). <!-- @impl: Dockerfile::APT_HTTPS_SOURCES -->

### Lock-backed NPM Tools

Codex rejects unknown TUI settings. Restored personal configuration containing the removed `tui.prompt_suggestions` needs a user-approved correction; startup does not rewrite it. The bundled `plugin-creator` skill was removed upstream, but user and managed skills remain distinct from the runtime-owned system-skill directory. Upstream references: [TUI schema](https://github.com/openai/codex/blob/092d3acd6bec3e3a14bdc7e7a2810ab628ab759d/codex-rs/core/config.schema.json#L4534) and [setting/skill removals](https://github.com/openai/codex/releases/tag/rust-v0.159.0).

Shared agents, Bun, esbuild, context-mode, `consult-llm-mcp`, and `chrome-devtools-mcp` install from `preseed/npm-tools/package.json` and its committed lock. The dedicated `image/oxlint` manifest/lock supplies Oxlint, Biome, Prettier and YAML under `/opt/codeflare/oxlint`; its three analyzer launchers also link into `/usr/local/bin`. Weekly cooldown-backed Dependabot configuration owns this dependency group ([REQ-OPS-051](../../sdd/spec/operations.md#req-ops-051-image-owned-oxlint-lifecycle)). Esbuild remains under `/opt/codeflare/npm-tools`, with atomic manifest/lock/generated-seed updates configured in the Bun/esbuild Shadow Pins matrix. Configuration alone does not establish a successful update run.

`.cache-bust` invalidates build layers while `npm ci` preserves reviewed registry integrity and transitive versions. Build pruning removes alternate OS/architecture/baseline/musl payloads, retaining canonical Linux x64 packages. Pruning tests check retained directories; complete-image smoke rejects alternates and executes every selected launcher. The pruning boundary reports reclaimed bytes ([REQ-OPS-040](../../sdd/spec/operations.md#req-ops-040-selected-coding-agent-packaging) AC4).

Environment-scoped `CODING_AGENTS` may select any non-empty subset of `claude-code,codex,copilot,antigravity,opencode,pi`; unset preserves all six. The build canonicalizes/hashes that set, prunes omitted npm agents, and skips Antigravity's pinned native archive installation when omitted. Bash/shared tools, native Pi IDE, and Pi's separate prewarm/Jiti layout are unaffected. The official Claude IDE extension is packaged only when `claude-code` is selected ([REQ-OPS-038](../../sdd/spec/operations.md#req-ops-038-build-selected-coding-agent-clis), [REQ-OPS-040](../../sdd/spec/operations.md#req-ops-040-selected-coding-agent-packaging), [REQ-OPS-039](../../sdd/spec/operations.md#req-ops-039-reduced-image-capability-preservation)).

| Package | Pin owner | Provides |
|---|---|---|
| `@anthropic-ai/claude-code` | image-tools lock | Terminal `claude`, `IS_SANDBOX=1`, tab-1 permission mode; official IDE VSIX has a separate Open VSX pin |
| `@openai/codex` | image-tools lock | `codex` |
| Antigravity | Dockerfile version/URL/SHA512 | `agy`; native archive digest checked before parsing, extraction or execution |
| `opencode-ai` | image-tools lock | `opencode` |
| `@github/copilot` | image-tools lock | `copilot`; non-linux-x64 prebuilds, `mxc-bin/arm64`, bundled ripgrep and non-linux native modules are stripped; system `rg` is used |
| `@earendil-works/pi-coding-agent` | image-tools lock | `pi`, including the separate native Pi Chat RPC backend |
| `bun` | image-tools lock | context-mode JS/TS subprocess runtime; cleanup retains linux-x64 only |
| `oxlint`, `@biomejs/biome`, `prettier` | dedicated `image/oxlint` lock; Dependabot | Three read-only analyzer modes; fixed fallback binaries under `/opt/codeflare/oxlint/node_modules/.bin` |
| `yaml` | dedicated `image/oxlint` lock; Dependabot | YAML parser library under `/opt/codeflare/oxlint/node_modules` |
| `esbuild` | image-tools lock; Shadow Pins | TypeScript syntax parser/module and native executable under `/opt/codeflare/npm-tools/node_modules` |
| `consult-llm-mcp` | image-tools lock | Consultation MCP for Claude and Pi |
| `browser-run-mcp` | dedicated lock | Claude cheap one-shot Browser Run READ |
| `chrome-devtools-mcp` | image-tools lock | Interactive Browser Run for Claude and Pi; advanced startup registration requires a Browser Rendering token |

Browser Run is a browser-automation capability, not the Browser IDE editor. `browser-run-mcp` exposes `browser_markdown`, `browser_content`, and `browser_scrape` over Cloudflare REST Quick Actions; dedicated `npm ci` is followed by an import smoke. Its weekly SDK bump updates exact manifest and lock together. Pi uses native `browser-run.ts`/`browser-run-helpers.ts` ([REQ-BROWSER-005](../../sdd/spec/browser-run.md#req-browser-005-claude-browser-run-mcp-server-read-surface-parity)). Interactive Browser Run is governed separately by [REQ-BROWSER-001](../../sdd/spec/browser-run.md#req-browser-001-browser-run-as-a-webfetch-fallback-claude-code-via-chrome-devtools-mcp) and [REQ-BROWSER-006](../../sdd/spec/browser-run.md#req-browser-006-pi-interactive-browser-via-chrome-devtools-through-the-pi-mcp-adapter).

Managed interactive Browser Run retains an opaque provider reference in the existing container DO, bound to the ordinary owner, session, generation and relevant authorization configuration. Reconnect reuses that exact browser, not another account session; acquisition and attachment recheck authority after provider I/O. An uncertain acquisition is deliberately not retried automatically, and transport failure does not prove expiry. Deliberate fresh creation is separate from reconnect and does not recover the old login or authorize mutation replay ([REQ-BROWSER-011](../../sdd/spec/browser-run.md#req-browser-011-owner-bound-interactive-browser-continuity), [REQ-BROWSER-012](../../sdd/spec/browser-run.md#req-browser-012-managed-browser-attachment-authorization)). No cookies or profiles are exported. <!-- @impl: src/container/container-browser.ts::ownedBrowser --> <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor -->

`consult-llm-mcp` and `chrome-devtools-mcp` are shared-`npm ci` installs linked onto PATH; image smoke runs Chrome DevTools MCP help. Stable binaries avoid registry resolution at startup. Their Shadow Pins definitions prescribe paired atomic manifest/lock changes; configured automation is not evidence of an executed update or a startup repair obligation.

Antigravity installs the native version/URL/SHA512 triple pinned in the Dockerfile when selected, never a live installer or mutable build-time manifest. The archive must contain exactly one regular `antigravity` member within the extraction size bound; it installs as `/usr/local/bin/agy`. The existing `bump-shadow-pins.yml` job resolves and applies same-major forward native-pin updates, rechecking candidate and previous triple before writing. Its vendor manifest supplies no publication timestamp, so no publication-age cooldown is established. The image build verifies archive integrity and layout. The [packaged launcher smoke](../../scripts/ci/smoke-openvscode-sidebar-image.mjs) runs `agy --version`; neither check verifies interactive startup. Other enabled pin/lock owners retain their configured cooldowns.

The [managed-check resolution policy](preseed.md) prefers repository-local JavaScript analyzers and parsers before the fixed image copies. ShellCheck and actionlint use only the [image binaries](../../Dockerfile). ESLint is repository-only: the wrapper requires a repository-installed copy and never substitutes another analyzer. Older images missing a required copy fail closed rather than downloading it; see the canonical [safe-local-check guidance](../../preseed/agents/claude/skills/safe-local-checks/SKILL.md).

Long-lived sessions keep their starting image even when a later reviewed image has newer CLIs. Compatibility risk remains, but reviewed PR checks/image smoke replace mutable deploy-time resolution.

### Pi Extension npm Cache

Dependencies derived from `preseed/agents/pi/package.json` are preinstalled under `/opt/codeflare/pi-agent/npm/`: Goal, Todo Loop, context-mode, subagents, and managed tools. Native `graphify-native.ts`, not an npm package, supplies first-party Graphify tools; see [Preseed](preseed.md). `warm_pi_npm_dependencies()` symlinks `~/.pi/agent/npm/node_modules` to this image-local cache on every boot; node_modules is excluded from R2 sync and `PI_OFFLINE=1` avoids writes to the read-only target. The runtime `~/.npm` cache is purged at boot, reclaiming roughly 200 MB.

When startup seeds `package.json` and `package-lock.json` or finds both byte-identical to the current image, it records their checksums in `~/.pi/agent/npm/.codeflare-image.sha256`. A later image refreshes both files only if both still match that record. During refresh the record holds both versions’ checksums so the next startup can recognize an interrupted replacement. Editing either file, including a custom Hermes pin, keeps both versions. Startup leaves incomplete or unrecognized restored pairs alone and skips symlinked npm directories, manifests or checksum records ([REQ-AGENT-271 AC2](../../sdd/spec/agents.md#req-agent-271-pi-agent-image-prewarm)).

Entrypoint preserves inherited nonzero `CONTEXT_MODE_BRIDGE_IDLE_MS` only during startup configuration and creates no absent override; this is not end-to-end preservation. Before context-mode initialization, `context-mode-runtime.ts` clears inherited process-wide idle overrides so upstream selects its managed root/subagent ownership and reaping policy. Neither path forces a global zero timeout. Startup-prefix tests do not establish enabled-runtime override preservation. Boot package assembly uses `extensions: []` and `skills: []`, leaving context-mode disabled. `/ctx on` restores skill discovery and enables the preseed adapter for the foreground owner. In-process subagent ResourceLoaders use native fallbacks and spawn no bridge. `session_shutdown` releases ownership so reload/toggle releases and reattaches the foreground adapter without upstream modifications ([AD101](../decisions/README.md#ad101-context-mode-is-foreground-owned-in-pi-in-process-subagents-use-native-transports), [REQ-AGENT-076](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement) AC1/AC4, [REQ-AGENT-089](../../sdd/spec/agents.md#req-agent-089-pi-context-mode-foreground-ownership)).

**Pi SDK lockstep:** image-tools and Pi prewarm manifests commit one exact Pi version. Both use committed locks and `npm ci`. Before prewarm installation, the build compares the runtime pin with the prewarm dependency and override and both manifests’ `pi-agent-core`, `pi-ai` and `pi-tui` development pins. It then verifies the installed prewarm version ([REQ-AGENT-271 AC3](../../sdd/spec/agents.md#req-agent-271-pi-agent-image-prewarm)). <!-- @impl: scripts/verify-pi-lockstep.mjs::verifyPiLockstep --> Updating both manifests/locks, bundled integrity pins and embedded seed atomically is the bump-authoring convention, not something pin comparison proves happened. Neither comparison nor this convention establishes image publication or deployment.

Security floors for `brace-expansion`, Undici and packed-shrinkwrap `ip-address` records are enforced in the owning manifests, locks and security-pin scripts. Image construction separately checks tarball digests for the bundled brace and Undici overlays. The packaged smoke tests exercise brace expansion and a local HTTP body round trip through the resolved modules; they do not read those modules’ version fields. That leaves the independent packaged-version check in [REQ-OPS-046](../../sdd/spec/operations.md#req-ops-046-fixable-dependencies-in-immutable-runtime-artifacts) AC2 unverified for those paths. <!-- @impl: scripts/ci/smoke-openvscode-sidebar-image.mjs::verifyBundledSecurityRuntimes --> Source consistency is neither runtime acceptance nor deployment proof. [`scripts/apply-npm-security-lock-pins.mjs`](../../scripts/apply-npm-security-lock-pins.mjs) uses registry SHA-512 and fails closed on malformed locks ([REQ-OPS-033](../../sdd/spec/operations.md#req-ops-033-lock-backed-npm-bump-coherence)).

The root, Pi and shared npm-tools locks also enforce the `minimatch` security floor in [REQ-OPS-054](../../sdd/spec/operations.md#req-ops-054-committed-npm-runtime-lock-integrity). Both Pi installations override the SDK’s exact `semver@7.8.5` request to prevent a vulnerable range parser from returning during lock regeneration. Other consumers use patched versions within their existing major. <!-- @impl: preseed/agents/pi/package.json::overrides --> <!-- @impl: preseed/npm-tools/package.json::overrides -->

Source pins and image identities are authoritative in the owning manifests, lockfiles, `Dockerfile` and [`openvscode/README.md`](../../openvscode/README.md). Dated integration, compiler synchronization, curation publication and runtime activation evidence belongs to its existing Git/PR/CI records; these are separate outcomes, not an unresolved campaign list or a claim of current acceptance.

### V8 Compile Cache Warm-Up

Build-time `pi --version` populates `NODE_COMPILE_CACHE` bytecode. Go agents (OpenCode, Antigravity) need no V8 warmup. Claude is native and verified via `claude --version`.

Codex/Copilot V8 warmups are disabled by image-size owner decision [AD96](../decisions/README.md#ad96-deactivate-codexcopilot-v8-warm-up-and-opencode-db-pre-init-image-size); each pays first-launch compile cost. The original commented Dockerfile RUN lines identify the opt-in change, not a startup obligation.

<a id="pi-extension-jiti-transpile-cache-warm-up-ad79"></a>
### Pi Extension Jiti Transpile Cache Warm-Up ([AD79](../decisions/README.md#ad79-image-baked-pi-extension-transpile-cache))

`pi --version` does not load extensions. A separate build layer pre-transpiles npm and local preseed extensions into `/opt/codeflare/jiti-cache` to reduce cold extension startup work within the host's 20-second prewarm cap. Startup duration depends on the selected image and extensions; this is not a measured timing guarantee.

- The image precompiles the reviewed Goal package with exact local imports, preserving Pi host bindings. Compare warm workspace-switch lookup misses and lifecycle results in the offline build test, not dashboard time. <!-- @impl: image/scripts/precompile-pi-goal.mjs::precompilePiGoal -->
- Warmup uses the shipped Pi launcher when installed, and redirects `$TMPDIR/jiti` before moving the cache. <!-- @impl: Dockerfile::PI_CODING_AGENT_DIR -->
- [Classic Code](../../sdd/spec/agents.md#req-agent-339-classic-code-image-prewarm) warms the CLI and native preflight. Offline replay requires cache hits for Advanced handover and deferred MCP onboarding, initialization and OAuth imports at installed paths, without server connections or authentication. <!-- @impl: image/pi-web/warm-compile-cache.mjs::warmClassic -->
- Only the CLI main thread installs the handoff counter. Code Mode workers inherit Node’s `--import` but start without a CLI path. <!-- @impl: image/pi-web/native-preflight.mjs::installPromptPreflight -->
- Fresh replay checks handoff and dependency hits, read-only Node entrypoints and CLI chunk reuse. `PI_CLASSIC_CACHE_WARMED` reports resource loads, not terminal readiness. <!-- @impl: image/pi-web/warm-compile-cache.mjs::verifyClassicReplay -->
- An empty, build-only memory store exercises the admitted Hermes import through its adapter. Replay requires a hit at the canonical installed path without opening a user session or requesting a model completion. <!-- @impl: Dockerfile::hermes_source --> <!-- @impl: preseed/agents/pi/extensions/hermes-memory-runtime.ts::hermesMemoryRuntime -->
- Before host startup, entrypoint exports `TMPDIR=/run/codeflare/pi-tmp` and links its `jiti` child to the image cache. Fast Start Off replaces only the runtime link with a runtime-owned directory after updates. <!-- @impl: entrypoint.sh::configure_pi_jiti_runtime_cache --> <!-- @impl: scripts/verify-pi-lockstep.mjs::resetRuntimeJitiCache -->
- Jiti uses realpath-sensitive filenames and source/version markers. Local preseed files warm at `/home/user/.pi/agent/extensions/` with the runtime `HOME` and `PI_CODING_AGENT_DIR`; npm resolves through the same image symlink. Runtime relay preserves managed bytes.
- The Pi Web handoff extension is warmed and its Jiti artifact checked at `/opt/codeflare/pi-web/handoff-extension.ts`, the installed file the Host links into the profile. <!-- @impl: Dockerfile::/opt/codeflare/pi-web/handoff-extension.ts --> <!-- @impl: host/src/pi-web-services.ts::createPiWebServices -->
- The build rejects missing or mismatched managed npm packages and checks the managed package portion of the warm list against pinned Pi SDK discovery, including opt-in packages and adapter-owned Hermes. <!-- @impl: scripts/verify-pi-lockstep.mjs::verifyJitiInventory -->
- Pi replay verifies the Hermes adapter import, not the indexing worker. A separate offline worker replay must hit the baked cache without opening a conversation. <!-- @impl: scripts/verify-pi-lockstep.mjs::warmHermesWorker -->
- Todo Loop retains its declared `src/index.ts` with the default-pause and state observation transform. Missing, non-loading or changed extensions fail the build. <!-- @impl: Dockerfile::todo_loop_hit --> <!-- @impl: Dockerfile::open_tui_hit --> [REQ-AGENT-111](../../sdd/spec/agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions) AC2/AC3; [REQ-AGENT-210](../../sdd/spec/agents.md#req-agent-210-managed-extension-startup-preparation) AC2/AC3.
- The image-owned Chat handoff extension writes a private snapshot on change, separate from the writer receipt. It carries no workflow content. <!-- @impl: image/pi-web/handoff-extension.ts::publishWorkflow -->
- [Native workflow reporting](../../sdd/spec/agents.md#req-agent-317-native-workflow-state-for-vibe-chat) leaves commands and scheduling unchanged. Goal uses the current branch and native resumability rules. Opt-in Validator and Loop report independently.
- Legacy `_attention` clients receive the original fields. A connection with `cfWorkflow=2` can receive validation state and aggregate counts. Findings appear only in an authorized Todo response for the same writer.
- Loop waiting counts as enabled; its startup, command, and turn checks report the Loop kill switch as unavailable without a background scan.

For normal Hermes worker launches, see [Agent packaged-runtime acceptance](#agent-packaged-runtime-acceptance). Neither build replay nor the workspace-directory fixture qualifies that path.

Managed Usage is retired.

The advanced transcript trimmer imports `extensions/transcript-trim/engine.mjs` as a native library. Image qualification verifies this dependency through the importing extension; it never registers the library as an extension factory or runs a trim during warming. Baked advanced startup copies the helper before updating its importing extension. Default startup does not newly deliver either asset, and remote curation retains its release-owned extension/helper pair rather than substituting image bytes. This is resource delivery, not an entrypoint maintenance job. <!-- @impl: entrypoint.sh::relay_managed_pi_extensions --> <!-- @impl: scripts/verify-pi-lockstep.mjs::warmAndVerifyJitiEntrypoints -->

### OpenCode Database Pre-Initialization

OpenCode Goose migrations initialize `~/.local/share/opencode/opencode.db` on first interactive launch. The image `opencode run "hello"` warmup is disabled to avoid baking its generated database into every image ([AD96](../decisions/README.md#ad96-deactivate-codexcopilot-v8-warm-up-and-opencode-db-pre-init-image-size)); first launch owns that initialization.

### Browser Shims

`BROWSER=open-url` and `xdg-open-shim` exit 1 so OAuth-capable CLIs print plain auth URLs in the PTY rather than trying to launch a browser. Browser URL detection/activation is owned by [Terminal & IDE](terminal-and-ide.md#browser-terminal-link-activation), not Browser Run.

### code-server Browser IDE Binary

[`Dockerfile`](../../Dockerfile) owns the code-server archive pin and verifies its SHA-256, packaged commit, embedded Code identity and product provenance. The installed `codeflare-provenance.json` records the runtime and VS Code source identities. Only `/usr/local/bin/code-server` is exposed; OpenVSCode is a retained private directory identifier, not a runtime binary. Shadow Pins derives package/product identity and source gitlink from the immutable release and invalidates checksum for review ([AD119](../decisions/README.md#ad119-replace-openvscode-with-pinned-code-server-behind-the-existing-session-proxy)).

A separately digest-pinned Node stage builds the owned Pi Chat participant with no runtime npm dependency/native addon. Only when `CODING_AGENTS` includes `claude-code`, a separate stage downloads and verifies Anthropic's pinned linux-x64 Open VSX VSIX and extracts the official extension unchanged. Native Pi and the editor remain packaged regardless; the Claude inventory is empty when omitted. Legacy `/opt/codeflare/openvscode/` paths remain ([AD114](../decisions/README.md#ad114-native-pi-chat-and-the-official-claude-extension-own-editor-integration)).

The exact upstream code-server release is the image baseline. Build deliberately removes bundled GitHub Copilot; code-server and embedded Code editor source remain unpatched. Complete-image evidence checks archive/package identity and Copilot absence; no former OpenVSCode scanner exception transfers automatically. Client contracts live in [Terminal & IDE](terminal-and-ide.md#code-server-browser-ide); package inventory/adapters and verification live in [`openvscode/README.md`](../../openvscode/README.md).

<a id="code-server-dependency-overlay"></a>
The archive checksum identifies the upstream baseline, not the entire installed dependency tree. The verified [upstream archive](https://github.com/coder/code-server/releases/tag/v4.145.0) supplies the fixed compression dependency closure, so the separate compression overlay is retired. The image build checks resolved versions and instantiates the middleware against that upstream closure. Independent dependency overlays, image smoke and vulnerability gates remain mandatory; editor source and authentication are unchanged. <!-- @impl: Dockerfile::requireCompression -->

## Runtime Paths

| Path | Owner / purpose |
|---|---|
| `/home/user` | Runtime home |
| `/home/user/workspace` | Synced session working tree |
| `/home/user/.claude/` | Claude config/credential projection |
| `/opt/codeflare/pi-agent/npm` | Read-only image Pi npm cache |
| `/home/user/.pi/agent/npm` | Runtime Pi directory; node_modules links to image seed |
| `/home/user/.config/rclone/rclone.conf` | Generated rclone config |
| `/run/codeflare/sync/sync-status.json` | Private health init/sync status |
| `/run/codeflare/sync/sync.log` | Sync diagnostics |
| `/run/codeflare/sync/rclone/` | Bisync listings/locks |
| `/run/codeflare/services/` | Terminal, Vault monitor, SilverBullet, init-complete and detached CI-monitor scripts/logs |
| `/run/codeflare/openvscode/` | IDE trigger/generation PIDs/logs/sidebar/mutable editor data |
| `/run/codeflare/pi-web/` | Private daemon socket, generation-scoped writer tickets and release receipts; never synced |
| `/run/codeflare/locks/` | Cross-process locks |

Path contracts: [REQ-OPS-047](../../sdd/spec/operations.md#req-ops-047-cleanup-safe-synchronization-state), [REQ-OPS-048](../../sdd/spec/session-lifecycle.md#req-ops-048-cleanup-safe-service-and-browser-ide-state), [REQ-OPS-049](../../sdd/spec/operations.md#req-ops-049-cleanup-safe-coordination-and-background-work). File reconciliation/finalization semantics remain in [Storage & Sync](storage-and-sync.md).

<a id="session-lifecycle"></a>
<a id="d1-session-lifecycle-authority"></a>
## Lifecycle authority

Complete non-secret session records and shared lifecycle projections live in `USAGE_DB` D1. KV still owns credentials, provider tokens, preferences/configuration, entitlements, managed-release records, storage caches, Timekeeper and unrelated records; it is not a session compatibility store. <!-- @impl: src/lib/session-repository.ts::D1SessionRepository --> [REQ-SESSION-028](../../sdd/spec/session-lifecycle.md#req-session-028-session-authority-has-no-kv-compatibility-path).

Backend states are `stopped`, `starting`, `running`, `unreachable`, `stopping`. Create inserts a stopped record without taking a running slot. The Worker supplies the expected generation; the DO claims and registers the launch before acknowledging it, so launch does not depend on the Worker receiving the acknowledgement. The Worker's subsequent `startSession` RPC joins that launch or verifies it already reached running. The DO rechecks the claim after preparation and uses the same generation to publish observations. <!-- @impl: src/container/index.ts::configureSessionStart --> <!-- @impl: src/container/index.ts::startSession --> <!-- @impl: src/container/index.ts::launchSession --> <!-- @impl: src/container/index.ts::onStart -->

HTTP forwarding uses the existing private port; it cannot start a process. If Stop or Kill races startup, teardown requests cancellation and waits for the SDK attempt to settle before destroying. If it does not settle within the cancellation budget, termination stays retryable without admitting a replacement. <!-- @impl: src/container/index.ts::forwardExisting --> <!-- @impl: src/container/index.ts::quiesceSessionStart -->

Before native launch, Stop or Kill ends the optional GitHub OAuth wait and prevents a new exchange. An exchange already sent to GitHub can still save the rotated pair if the final reread matches the grant being refreshed. The check is not atomic with the KV write. <!-- @impl: src/container/index.ts::launchSession --> <!-- @impl: src/lib/github-token.ts::resolveGithubToken -->

Accepted mutations advance response revision. Neither owner reads, elapsed time, SDK flags nor signal acceptance prove exit. Only generation-fenced positive process-monitor completion or awaited destroy confirming exit writes `stopped`. Aged `stopping` retains ownership and blocks replacement/managed mutation. Protected Action cancellation is a separate fence. <!-- @impl: src/lib/session-repository.ts::D1SessionRepository --> [REQ-SESSION-018](../../sdd/spec/session-lifecycle.md#req-session-018-d1-lifecycle-evidence-is-generation-fenced), [REQ-SESSION-035](../../sdd/spec/session-lifecycle.md#req-session-035-stale-stopping-retains-ownership-until-confirmed-exit), [REQ-OPERATOR-054](../../sdd/spec/operators.md#req-operator-054-protected-action-claim-and-stop-fence).

Start admission uses owner-scoped D1 workload ownership (`starting`, `running`, `unreachable`, `stopping`) with existing best-effort capacity rules, not an atomic reservation. A replacement requires D1-confirmed prior exit; SDK or historical KV state cannot authorize it. The DO checks configuration against the admitted generation and address and holds its reservation through the conditional D1 claim. An older request cannot overwrite the winning configuration. Start refuses a conflicting storage binding rather than mutating it or destroying an unattributed process. <!-- @impl: src/container/index.ts::configureSessionStart -->

`/startup-status` rechecks D1 before reporting Ready; the browser accepts Ready only for the acknowledged generation and ignores cancelled polls. <!-- @impl: src/routes/container/status.ts::ownsReady --> <!-- @impl: web-ui/src/api/client.ts::startSession -->

An unconfirmed Start returns the initiating browser to the authoritative session list; it is not evidence the runtime stopped. The initial Dashboard load and recurring status poll retain accepted batch-status generation and revision while initialization remains visible. Ready cannot override a newer stop or replacement. <!-- @impl: web-ui/src/stores/session.ts::loadSessions --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce -->

Stop/Delete preserve the termination intent and session record when destruction remains uncertain. See [confirmation rules](../../sdd/spec/session-lifecycle.md#req-session-035-stale-stopping-retains-ownership-until-confirmed-exit). Delayed writers only UPDATE and cannot recreate a deleted row. <!-- @impl: src/lib/session-repository.ts::D1SessionRepository -->

User Stop reads/authorizes in the Worker, but the session DO registers the entire claim/reuse, Protected Action cancellation, bounded graceful teardown and D1 confirmation with its own `waitUntil` before starting that work. Closing the dashboard cannot strand a Worker-owned claim before DO acceptance. The response still awaits confirmation; same-generation concurrent requests share completion. Owner retry reconstructs non-secret identity from D1/request even after operational keys were cleared, reuses the termination intent and rejects mismatched generations/addresses. <!-- @impl: src/container/index.ts::container --> <!-- @impl: src/container/container-lifecycle.ts::stopSession --> [REQ-SESSION-035](../../sdd/spec/session-lifecycle.md#req-session-035-stale-stopping-retains-ownership-until-confirmed-exit).

Positive completion of the original native destruction after the 135-second Stop budget is persisted in the existing exit ledger. Existing reconciliation retains the captured owner, generation and intent after operational identity cleanup, including reconstruction and transient D1 failure, without another destruction attempt. The original bounded call still fails at its deadline; native failure or noncompletion retains `stopping`. <!-- @impl: src/container/index.ts::recordNativeStopExit --> <!-- @impl: src/container/container-lifecycle.ts::confirmMonitoredExit --> <!-- @test: src/__tests__/container/session-stop.test.ts (ordinary Stop late native exit confirmation) -->

DO `waitUntil` protects execution until settlement or its platform limit (15 minutes), not across crashes/deployments or persistent D1 outages. Those failures remain manually recoverable through Retry Stop once dependencies recover; there is no new scheduler, stale-row reset or exit inference. Existing notification drain, authenticated final sync, credential cleanup and the 135-second teardown bound are unchanged. Process death can still lose unsynced files.

<a id="container-startup"></a>
## Runtime Lifecycle

**File:** `entrypoint.sh`. Polling exits on success, background-process exit or safety timeout; `SYNC_TIMEOUT=120` bounds initial restore.

### Startup Sequence

The host starts before R2 restore so it can bind port 8080 within Cloudflare's roughly 10–15-second window. On both Standard and High, managed Pi [checks the port](../../sdd/spec/session-lifecycle.md#req-session-249-startup-port-checks-before-restore) while validating the agent selection and preparing certificate trust. Both attempts finish before seeding or starting the R2 restore timer. A port timeout logs a warning; Operator attachment restore still requires a confirmed bind. PTY prewarm remains gated on initialization:

```mermaid
flowchart TD
    A[Container Start] --> B["Start terminal host :8080; prewarm blocked"]
    B --> C["initial_sync_from_r2()"]
    C --> D["configure_tab_autostart() and runtime configuration"]
    D --> E["init-complete signal; release workspace-specific readiness"]
```

After configuration and before background bisync baseline, `relay_managed_pi_extensions()` synchronously relays eligible image-managed Pi files over owned post-sync filenames, preserving user-added extensions and mode-gated assets. Fresh mtimes let background `--resync` repair R2. Baseline runs best-effort `nice 19`/`ionice -c 3`, inherited by rclone/daemon, yielding CPU and disk priority to concurrent prewarm at any deployment resource profile ([REQ-STOR-256 AC3–5](../../sdd/spec/storage.md#req-stor-256-image-seed-relay-cache-reuse-and-prewarm-priority)). Remote curation has the explicit exception below.

`CODEFLARE_INIT_FLAG_FILE=/run/codeflare/services/init-complete` is recreated on each start. Host polls every 250 ms. `PREWARM_INIT_WAIT_MS=130000` is the degraded-prewarm threshold, not a deadline that bypasses required restore. Normal prewarm reads restored `.claude.json`, `.bashrc` and MCP registrations; the host timeout permits degraded startup only after required restore and policy verification ([REQ-SESSION-015](../../sdd/spec/session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition)). Classic PTY prewarm retains first-output settlement and a 20-second fallback. Herdr still requires configured-command bootstrap; orphan expiry without that marker terminates the Host for recovery. See [REQ-TERM-035](../../sdd/spec/terminal.md#req-term-035-terminal-readiness-follows-mode-and-workspace).

When the Host reports native readiness for managed Classic Pi Code, Ready requires a live prompt receipt for the current generation and terminal ticket. Older Hosts that omit the field retain the PTY prewarm check. This gate does not delay PTY admission. The prompt budget is two minutes; a live startup question opened before expiry allows five extra minutes. Failure is final for that Start. See [REQ-SESSION-015 AC7](../../sdd/spec/session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition).

Persisted `CODEFLARE_TERMINAL_MODE` determines ownership. Classic uses `/bin/bash -l` by default. <!-- @impl: host/src/terminal-mode.ts::resolveHostTerminalConfig --> By default, `SessionManager` rejects new session creation once 20 non-prewarm entries are registered. Reattachment and prewarm adoption bypass this check. <!-- @impl: host/src/session-manager.ts::SessionManager --> Separately, the terminal route admits Classic tab IDs 1–6 ([REQ-TERM-002 AC1–2](../../sdd/spec/terminal.md#req-term-002-websocket-connection-to-container-pty)). <!-- @impl: src/routes/terminal.ts::isTerminalIdAllowed --> Classic stores the Pi/Claude tab-1 binding as one UUID scoped to the current session under `.codeflare/classic`. <!-- @impl: entrypoint.sh::configure_tab_autostart -->

The non-handoff Pi path seeds an empty native header before launching Pi by its exact transcript path. Stop/restart reopens the saved transcript when retained; a Pi selection already missing at launch validation is reported unavailable. If the file disappears between that check and native open, pinned Pi can create a new conversation at that path. A different session starts empty. In the automatically configured standalone Classic tab 1, Pi `/resume` adopts the exact eligible workspace transcript, including native forks. Managed Chat history remains root-only. See [Pi retention](storage-and-sync.md#session-transcript-cleanup). <!-- @impl: entrypoint.sh::configure_tab_autostart --> <!-- @impl: preseed/agents/pi/extensions/classic-session-binding.ts::adoptClassicResumedSession --> [REQ-AGENT-211](../../sdd/spec/agents.md#req-agent-211-classic-agent-transcript-resume).

The [Classic launcher test](../../host/__tests__/entrypoint-tab-autostart.test.js) verifies the generated launch selects the seeded path. The [image smoke](../../scripts/ci/smoke-openvscode-sidebar-image.mjs) asks packaged Pi in offline RPC mode which ID and path it opened; it does not exercise the interactive terminal.

Herdr attaches its official client to deterministic `cf-<SESSION_ID>` in mode-0700 `/run/codeflare/herdr/<SESSION_ID>`; the structural `session.json`, including native agent references, syncs through normal `.codeflare` R2. The current session’s separate Pi binding is also eligible for sync if present. <!-- @impl: entrypoint.sh::RCLONE_FILTERS_COMMON --> Sockets/logs/pane output/user-edited runtime config stay ephemeral; restoration does not claim arbitrary processes survived. Browser IDE workspaces start neither Herdr nor an outer host terminal. Terminal/editor client compatibility belongs to [Terminal & IDE](terminal-and-ide.md). <!-- @impl: image/herdr/codeflare-herdr-terminal::run_agent --> <!-- @impl: image/herdr/codeflare-herdr-terminal::wait_for_live_pi -->

The tab-autostart `.bashrc` PATH is `/usr/local/bin:/usr/bin:/bin:$PATH`. Claude's configured fast-boot launch uses `--dangerously-skip-permissions`; Fast Start controls updates, not that permission boundary.

`wireContainerInterception()` installs the Enterprise paths before `container.start()` in Enterprise mode. Ordinary sessions can also install eligible OAuth interception and configured MCP portal interception; a required portal interceptor or host collision that cannot be resolved blocks startup. See [REQ-AGENT-229](../../sdd/spec/mcp.md#req-agent-229-worker-mediated-mcp-portal-transport). [REQ-ENTERPRISE-011](../../sdd/spec/models-and-routing.md#req-enterprise-011-container-start-interception-ordering); [Architecture](architecture.md#enterprise-llm-routing). With the Enterprise CA mounted, the terminal server inherits `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `REQUESTS_CA_BUNDLE` at launch and passes them to PTYs. Entrypoint also installs the system CA and, after restore, prepends those exports to `.bashrc` before blocking agent autostart. <!-- @impl: entrypoint.sh::export_enterprise_ca_environment --> <!-- @impl: host/src/session.ts::buildPtyEnv --> See [Security](security.md#enterprise-mode-credential-containment-and-ca-trust).

### Restricted Operator Lifecycle

`CODEFLARE_OPERATOR_SESSION=true` selects a separate parent-marked profile ([REQ-OPERATOR-022](../../sdd/spec/operators.md#req-operator-022-restricted-operator-container-lifecycle)); ordinary sessions are unchanged.

PID1 validates bounded matching Pi/sync activity/session identities and fixed `/home/user/.codeflare/operators/<activityId>` ownership. Mode-0700 work/agent/sessions/output/private metadata, mode-0600 trusted Pi settings, image-owned providers and empty `auth.json` are prepared; verified parent input precedes readiness. It does not restore whole-home R2/managed policy/Vault, start bisync baseline/daemon, or clone repositories. Broad user/deployment credentials, human authentication and inline provider secrets are omitted. <!-- @impl: entrypoint.sh::run_operator_startup --> <!-- @impl: src/container/container-env.ts::buildEnvVars -->

Shutdown stops supervised processes, waits at most 120 seconds for an already accepted explicit upload still marked `uploading`, then stops the host. The wait observes the receipt, not the authority deadline. The host checks authority before issuing the final manifest write; it does not recheck the deadline after that write returns, so an already admitted write can finish after expiry. <!-- @impl: entrypoint.sh::drain_operator_sync_shutdown --> <!-- @impl: host/src/operator-sync.ts::OperatorSyncService -->

The restricted Stop RPC checks the Activity and session binding, awaits native destruction and returns `unknown` if destruction rejects. <!-- @impl: src/container/index.ts::stopOperatorSession --> PID 1 sends SIGTERM to the host after the upload drain but does not wait for a cancellation acknowledgment. <!-- @impl: entrypoint.sh::shutdown_handler --> If the host runs its signal handler, it clears the owned Pi binding and awaits SDK cancellation before exiting. <!-- @impl: host/src/server.ts::shutdown -->

The [adapter fixture](../../host/__tests__/operator-pi.test.js#L114-L133) proves that local wait, not its completion before container Stop returns. The shutdown trap starts no upload, ordinary bisync or final sync; unresolved receipt remains incomplete/unknown for parent reconciliation, never presumed persistent. <!-- @impl: entrypoint.sh::shutdown_handler --> Structured Pi/explicit sync remain private authenticated services, not PTY replacements. See [API](api-reference.md#internal-operator-host-apis), [Storage](storage-and-sync.md#restricted-operator-persistence).

### Workspace startup timing

Ordinary workspace startup logs `[startup-timing]` elapsed seconds for R2 restore, post-restore configuration and policy, managed inventory, Hermes preparation, and workspace release. Operator attachments and early failures do not traverse every phase. A timing record does not prove optional work ran or succeeded. These timings contain no profile data. Workspace release is not browser readiness: correlate these records with the Host prewarm and Pi Web timings below and measure from the user's click through a usable Open. <!-- @impl: entrypoint.sh::run_managed_curation_startup --> <!-- @impl: entrypoint.sh::complete_managed_curation_startup -->

### Stock pi-web and the native Pi writer

Vibe can begin attaching to Chat once the restored Host starts admitting requests; it does not wait for the parked Terminal’s first output. Browser Open separately requires writer confirmation and [Chat readiness](terminal-and-ide.md#choose-the-starting-writer), with the post-loader grace on older images. <!-- @impl: src/routes/container/status.ts::app -->

During [Chat preparation](../../sdd/spec/agents.md#req-agent-362-classic-chat-startup-preparation), the browser preloads static modules before the entrypoint executes. Matching builds use fingerprinted `/api/pi-client/` URLs for scripts and dependency hints. Mismatched builds keep attachment-relative URLs. Neither path prefetches conversation data or opens a writer. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupDocument --> <!-- @impl: src/routes/pi-client.ts::useMatchingClient -->

A scoped local Chat link naming a project, workspace and conversation without a tool starts [machine, project, workspace and session discovery](../../sdd/spec/agents.md#req-agent-362-classic-chat-startup-preparation) in parallel. Stock still validates the selection and opens the transcript through its normal subscription. Standalone discovery is unchanged. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupDiscovery -->

For a stock Pi Web service boot failure ([REQ-AGENT-283 AC3](../../sdd/spec/agents.md#req-agent-283-initial-chat-service-recovery)), look for `[pi-web] service boot failed` in Host logs. The record names the failed preparation operation and elapsed time, with safe failure codes when available. It excludes restored profile data, process output, and private API bodies. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices -->

Shutdown-caused cancellation does not emit this warning. Other errors that reach the boot failure handler are logged even during shutdown. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices -->

Host starts ordinary health probes for up to 30 seconds from child launch. A transient transport failure permits another probe within a 60-second hard cap. These limits apply to probing, not to the entire resume ([REQ-AGENT-283 AC8](../../sdd/spec/agents.md#req-agent-283-initial-chat-service-recovery)). <!-- @impl: host/src/pi-web-services.ts::createPiWebServices -->

`[pi-web] service boot timing` reports cumulative time to child launch, daemon config and provider bootstrap milestones, listener observations, pair health, package listing, and readiness. It records the first and last health outcomes. On failure it reports cleanup duration and whether exit was confirmed for all children started. Shutdown cancellation emits no timing summary ([REQ-AGENT-283 AC5](../../sdd/spec/agents.md#req-agent-283-initial-chat-service-recovery)). <!-- @impl: host/src/pi-web-services.ts::createPiWebServices -->

Stock milestone times reflect when Host observed the markers. Missing milestones are `null` and do not affect startup. Use the same container instance and UTC window to correlate these records with the resume. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices -->

On successful writer confirmation, `[pi-web] Chat open timing` separates service wait, project/workspace setup, URL to admission, and admission to writer confirmation ([REQ-AGENT-283 AC6](../../sdd/spec/agents.md#req-agent-283-initial-chat-service-recovery)). Admission means the Host accepts the first qualifying startup request, not that the browser loaded the iframe. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime -->

The same record reports time from admission to Pi’s `session_start` and `resources_discover` hooks. Missing milestones are `null`. These are points on the same timeline; do not add them to writer confirmation or overlapping transcript timings. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime -->

For the first admitted transcript snapshot on each Chat attachment, `[pi-web] initial transcript timing` reports milliseconds from arrival at the Host proxy to dispatch, receipt inside stock sessiond, stock response headers, and request completion or cancellation. A missing milestone is null. Host consumes the private receipt timestamp without forwarding it to the browser. Compare these milestones with the writer receipt and browser timings to isolate the wait. <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy -->

The Worker’s `Pi Web proxy timing` log separates authentication, session eligibility, and authorized dispatch through receipt of response headers. Timing data contains only fixed categories and rounded milliseconds ([REQ-AGENT-283 Constraints](../../sdd/spec/agents.md#req-agent-283-initial-chat-service-recovery)). <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest -->

When `info` logging is enabled, successful stock document GETs are logged and other successful stock GETs are sampled ([REQ-AGENT-283 AC7](../../sdd/spec/agents.md#req-agent-283-initial-chat-service-recovery)). <!-- @impl: src/routes/pi-web.ts::handlePiWebRequest -->

See [Trace Vibe proxy failures](terminal-and-ide.md#trace-vibe-proxy-failures) for failure warnings and correlation across Cloudflare logs.

[Stop 503 diagnostics](../../sdd/spec/agents.md#req-agent-318-chat-stop-failure-diagnostics) use a separate warning, including when a Stop is cancelled, with a bounded browser timing marker and request ID. See [the capture procedure](terminal-and-ide.md#check-desktop-and-mobile-layout).

Pi-enabled images [prewarm stock Pi Web](../../sdd/spec/agents.md#req-agent-284-pi-web-image-prewarm) offline using the installed package and a disposable profile. The image also copies the service extension transforms into the shared Jiti cache. During verification both stock services restart with Node cache writes disabled and the runtime-style temporary directory link. The build requires Node to accept both cached entrypoints, Jiti to hit each baked service transform without misses, and no open conversation. Normal runtime launches do not disable cache writes. <!-- @impl: image/pi-web/warm-compile-cache.mjs::verifyBakedCache -->

The `PI_WEB_COMPILE_CACHE_WARMED` build log reports Host service startup with an initially empty cache and with the populated image cache under cache tracing. The offline packaged-image diagnostic compares empty Node and empty Jiti against a restored-profile control separately for Classic resource discovery and Web service startup. Classic counts Jiti hits and misses under tracing. These samples are diagnostics, not a latency guarantee or a measure of time to **Open**. <!-- @impl: image/pi-web/warm-compile-cache.mjs::bakeCompileCache -->

The separate `web-stages` run measures daemon initialization with a synthetic restored profile. Its in-process inspector records elapsed milliseconds between startup milestones, not CPU time. Inspector overhead makes this trace unsuitable for comparing absolute boot times. <!-- @impl: scripts/ci/pi-web-boot-stages.mjs::observeStages -->

During R2 restore, Classic Pi can read ahead at idle priority on both Start and Resume. Code reads the native CLI bundle and its chunks; Vibe reads the Chat service dependencies. This warms filesystem pages only. It never executes those modules or reads user settings, and initialization does not wait for it. <!-- @impl: host/src/pi-web-preload.ts::startPiWebPreload -->

Fresh Vibe and Code launches use the same native transcript header. Vibe can add the Enterprise startup marker without importing the full Pi SDK into the Host. Resume keeps the existing conversation binding. <!-- @impl: image/pi-web/classic-session-state.mjs::createClassicPiSeed --> <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime -->

The image's pi-web consumer lock pins the stock package independently of the managed Pi SDK. Host starts the web listener on loopback and uses a private daemon socket after the managed Pi profile and transcripts are restored. Terminal-only use does not require those processes; the configured Classic tab uses the launcher's private ticket and native CLI. Only the managed primary can consume that ticket or resume the primary binding. A healthy, unadopted managed primary is retained as a switch destination without changing inactivity accounting; ordinary orphan cleanup and failed Herdr bootstrap handling are unchanged. The browser and VS Code do not select native paths. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices --> <!-- @impl: entrypoint.sh::configure_tab_autostart -->

To keep Chat free of Git and worktree controls ([REQ-AGENT-274](../../sdd/spec/agents.md#req-agent-274-stock-pi-chat-controls)), Host dismisses the exact bundled Pi Web Workflows registration through stock Pi Web, even when restored. It leaves unrelated registrations untouched and stops Chat startup if dismissal fails. <!-- @impl: host/src/pi-web-services.ts::createPiWebServices -->

Classic Chat and Terminal can open after profile restore and switch in either direction without waiting for repository cloning. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @impl: host/src/pi-web-proxy.ts::createPiWebProxy --> Switching does not dismiss the active restore notice; see [Choose the starting writer](terminal-and-ide.md#choose-the-starting-writer). <!-- @impl: web-ui/src/components/Layout.tsx::Layout -->

In a normal switch, the Host fences new work, drains admitted dispatches, aborts native work, and verifies settlement before fencing remaining reads and confirming release. The stock session catalog distinguishes a parked input hook from a settled hosted writer; a transport failure or an abort acknowledgment alone never grants release. A stock web Stop is used only as confirmed idle disposal; native Terminal release requires the exact process exit. The destination receives the same bound transcript, never a copy. Startup failure or unconfirmed release must not result in a second writer. Herdr continues to start and resume natively and is not eligible for Chat. <!-- @impl: host/src/pi-web-runtime.ts::createPiWebRuntime --> <!-- @impl: host/src/pi-web-handoff.ts::createPiWebHandoff -->

If Vibe-to-Code cannot close Chat normally, the [recovery path](../../sdd/spec/agents.md#req-agent-311-vibe-to-code-switch-recovery) waits for the workspace’s Chat services to exit before Code opens the last saved branch.

Native transcript persistence follows existing R2 and retention policy. The managed session ID is saved in the current Classic binding. See [Classic Chat history](storage-and-sync.md#session-transcript-cleanup) for membership and restore limits. The handoff tickets, current writer records and ephemeral stock services are not R2 state. The shared Pi profile remains the managed source for the installed SDK and model routing. [Pi Chat handoff acceptance](terminal-and-ide.md#pi-chat-handoff-acceptance) distinguishes runtime and browser verification from stock transcript interoperability.

### code-server (Browser IDE)

The trigger fixture exercises creation at an injected path; the protected default is owned by the host runtime-path configuration. The capture fixture verifies approved state is persisted before the sync signal, not a live capture after temporary-file cleanup. <!-- @impl: host/src/runtime-paths.ts::OPENVSCODE_REQUEST_TRIGGER -->

The retained private `start_openvscode_supervisor` runs code-server on loopback `127.0.0.1:13337` against `~/workspace`; host remains exposed on 8080. Advanced VS Code workspaces arm it after initialization; Terminal workspaces wait for first `/api/vscode` request and pay no unused editor process cost ([REQ-IDE-003](../../sdd/spec/browser-ide.md#req-ide-003-ide-lifecycle-and-availability), [REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions)).

Each crash-restarted launch uses a fresh process group, random generation token and PID/start identity. Pi/Claude descendants inherit it, with narrower Pi request tokens. Exit/restart/cancel/shutdown TERM, boundedly wait, then KILL remaining members before replacement. `generation.pid` identity checks reject reused PIDs; retained `supervisor.pid` owns shutdown. Live user-data is `/run/codeflare/openvscode/data/data`, with User settings beneath it; fixed inventories remain under `/opt/codeflare/openvscode/extensions/{pi,claude,none}`. Generation reaping precedes bounded UI/extension capture; restore precedes managed inventory settings. <!-- @impl: entrypoint.sh::_openvscode_supervise_loop --> <!-- @test: host/__tests__/entrypoint-openvscode.test.js (REQ-IDE-039 AC1 / REQ-OPS-048 AC4: code-server uses protected data and extension roots) --> Client proxy, editor integration and continuity limits are in [Terminal & IDE](terminal-and-ide.md#code-server-browser-ide); package mechanics in [`openvscode/README.md`](../../openvscode/README.md).

### Fast Start

`fastStartEnabled` defaults true; `FAST_CLI_START` defaults `'true'`. Update suppressors avoid roughly 5–30 seconds per tool:

| Tool | Suppression |
|---|---|
| Claude | `DISABLE_AUTOUPDATER=1` |
| OpenCode | `OPENCODE_DISABLE_AUTOUPDATE=1` |
| Copilot | `COPILOT_AUTO_UPDATE=false` |
| Codex | managed `dismissed_version: "999.0.0"`; managed interactive `--no-daemon` |
| Pi | `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1` |

With Fast Start ON, Code and Vibe refresh configured public Pi model catalogs in the background at session startup, using Pi’s cache freshness rules. Enterprise requires permission for personal providers. Explicit offline launches, Operators, subagents and providers requiring credentials for discovery are excluded. Refresh does not enable models outside the user’s selected scope. If discovery fails, the cached catalog remains usable ([REQ-AGENT-012](../../sdd/spec/agents.md#req-agent-012-fast-cli-start-configurable)). <!-- @impl: preseed/agents/pi/extensions/model-catalog.ts::modelCatalog -->

OpenCode 1.19.0 no longer installs updates automatically. Unsetting `OPENCODE_DISABLE_AUTOUPDATE` permits checks/notices, not installation; explicit `opencode upgrade --major` is a separate incompatible-version action, not part of Fast Start OFF or this pin update. Existing config shape and suppression flags remain unchanged ([upstream release](https://github.com/anomalyco/opencode/releases/tag/v1.19.0)).

Codex's managed Classic/Herdr `--no-daemon` prevents default updating-daemon launch only while Fast Start ON. User config, `codex exec`, version probes and explicit startup updater remain unchanged; sync excludes named ephemeral paths, not whole `.codex`.

OFF removes runtime suppressors, including Pi offline mode, and managed Codex settings suppressors. Pi can restore missing configured packages and refresh its model catalog; Codeflare no longer runs the bulk `pi update --extensions` startup command. Exact managed pins and governed delivery remain unchanged. Before readiness, installed Pi/Codex runtimes still explicitly update and log before/after versions or failure. Pi validates dependencies/image processing and permits one lockfile repair; failures remain visible without stranding readiness. Both image Pi copies are validated ([REQ-AGENT-012](../../sdd/spec/agents.md#req-agent-012-fast-cli-start-configurable), [REQ-AGENT-206](../../sdd/spec/agents.md#req-agent-206-fast-start-off-runtime-updates)). ON does not install restored user Pi packages absent from image cache.

Independently of Fast Start, the image helper neutralizes any legacy npm latest probe on every context-mode runtime entry and validates the shared/Prewarm pins. No user runtime self-upgrade is intended ([REQ-AGENT-076](../../sdd/spec/agents.md#req-agent-076-pi-context-mode-enablement) AC3).

<a id="auto-sleep-configurable-sleepafter"></a>
### Auto-sleep (Configurable sleepAfter)

Guided Setup and Settings offer `1h`, `2h`, `4h`, `8h`, and `12h`. Free, paid, and Enterprise sessions all default to 1h when no timeout is saved. Saved `5m`, `15m`, and `30m` values still apply and appear as disabled current options until changed. Settings lets admins and users with active plans change the timeout.

The SDK's `sleepAfter='24h'` sentinel is not the normal idle enforcer. `collectMetrics()` uses classified Terminal input, client-to-server IDE frames, and accepted Chat input; socket attachment, output, server editor traffic, Vault activity and agent work are not input. Host per-PTY `PTY_KEEPALIVE_MS` defaults 720 minutes and is floor-clamped to maximum configured sleep ([AD47](../decisions/README.md#ad47-pty-keepalive-as-safety-net-only-not-the-idle-policy), [REQ-SESSION-004](../../sdd/spec/session-lifecycle.md#req-session-004-idle-containers-sleep-after-configurable-timeout), [REQ-SESSION-005](../../sdd/spec/session-lifecycle.md#req-session-005-input-based-idle-detection)).

Settings saves `sleepAfter` in KV `user-prefs:{bucketName}`. Start reads preferences and set-bucket transport carries it; `handleSetBucketName()` validates `/^(5m|15m|30m|1h|2h|4h|8h|12h)$/` and stores it under DO key `sleepAfter`. Initial/restart paths preserve that key. The constructor hydrates it, and `collectMetrics()` re-reads storage each tick. Missing, invalid or unavailable storage should select fail-safe 12h and log the fallback. The current runtime pattern check coerces non-string values before matching; it is not a complete type check of stored data. For supported strings and ordinary misses, a changed resolution replaces the in-memory comparison copy, which never authorizes a later idle decision ([REQ-OPS-017](../../sdd/spec/operations.md#req-ops-017-sleepafter-fail-safe-invariants)). Destroy clears it. The preference API validates against `SleepAfterOptions` in `src/types.ts`; both UI selectors use `IDLE_TIMEOUT_PRESETS` in `web-ui/src/lib/sleep-timer.ts`.

No-input enforcement reuses durable `containerStartedAt` across reconstruction. Missing/invalid baseline gets one persisted fallback; unreadable/unpersistable no-input timing skips idle termination while observation continues. A valid input timestamp independently remains eligible for expiry without startup-baseline reads or writes ([REQ-SESSION-034](../../sdd/spec/session-lifecycle.md#req-session-034-durable-idle-baseline-survives-coordinator-reconstruction)).

After a successful host observation, `collectMetrics: idle policy decision` logs only when policy changes, idle enforcement is unavailable, the idle timeout is exceeded, or the policy source is `read-failed`. It records the session/DO identity, resolved timeout and stored/fallback provenance, check/input/reference timestamps, enforcement eligibility and stop/continue/timing-unavailable decision. It contains no raw terminal input, endpoint or credential data. This supports reproduction; it does not establish an earlier incident's cause. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> [REQ-OPS-017](../../sdd/spec/operations.md#req-ops-017-sleepafter-fail-safe-invariants).

Card/header warnings estimate remaining time using the loaded sleep preference: warning below ten minutes and critical below five, with no countdown for stopped sessions or missing timestamps/preferences. Running projections prefer input at or after the D1 Start claim and otherwise use the claim timestamp, not measured native startup. A loaded preference may differ from the active runtime's timeout. Non-running context retains lifecycle `lastActiveAt`; the countdown never authorizes Stop or restart. <!-- @impl: src/routes/session/crud.ts::toWorkspaceApiSession --> <!-- @impl: src/routes/session/lifecycle.ts::app --> [REQ-SESSION-013](../../sdd/spec/session-lifecycle.md#req-session-013-sleep-timer-countdown-ui), [REQ-SESSION-036](../../sdd/spec/session-lifecycle.md#req-session-036-header-sleep-countdown-presentation).

### Session policy and preference record acceptance

For [SESSION-004/005/016/017](../../sdd/spec/session-lifecycle.md), inspect existing authorized Integration captures with matching revision, owner, generation and bounded UTC window. Keep transport, D1 projection, policy decisions and positive exit separate. Missing paired observations are unavailable. No start/stop, preference change, fault injection or raw input/credential capture is authorized.

| Contract | Action and required outcome |
|---|---|
| SESSION-004 AC4 | Correlate the configured threshold with metrics input/reference/check times. For ordinary idle teardown, require a metrics-triggered Stop and positive exit, not expiry of the 24-hour sentinel or PTY safety net. For enrolled Hermes, follow [queued idle Stop evidence](#queued-idle-stop-evidence). |
| OPS-017 AC5 | In existing same-generation logs, compare consecutive recorded idle checks with missing or invalid policy and checks with recorded storage-read failures. Require one fallback warning for the first or changed missing/invalid observation and a warning for each failed read. Without observations for individual ticks, warning cadence is unverified. |
| SESSION-005 AC5 | Compare Host timestamps and the idle metric for Terminal input, IDE frames, accepted Chat input, and non-input traffic. Follow the [shared clock check](#shared-input-clock-acceptance). |
| SESSION-016 AC2 | Compare an existing successful timezone update with same-owner GET after reload and an independently authorized restart. Preserve the IANA value unless a later update changed it; account for browser synchronization. An old running-container environment is not a persistence failure. |
| SESSION-017 AC6 | Pair an existing startup-status response with its unexpected-computation-error record. Require caught error stage, zero progress and readable failure—not an unhandled 500. Normal readiness, probe retries and failed sync do not substitute for this case. |

#### Queued idle Stop evidence

Match the idle metrics decision to the same-generation shutdown intent. Confirm a known refusal from its Host response before counting a retry. For an ambiguous reply, verify readback without another save dispatch. Require positive native exit evidence and leave the outcome unverified if the logs are incomplete. See [REQ-SESSION-247 AC2](../../sdd/spec/session-lifecycle.md#req-session-247-monitor-confirmed-exit-attribution). An exit log's `stopTrigger: 'idle'` identifies the request, not the cause of exit. <!-- @impl: src/container/session-shutdown-queue.ts::acceptShutdown --> <!-- @impl: src/container/index.ts::saveAndMergeHermes -->

#### Shared input clock acceptance

For [REQ-SESSION-005 AC1 and AC5](../../sdd/spec/session-lifecycle.md#req-session-005-input-based-idle-detection), use existing authorized captures from a disposable Integration session with matching revision, owner, and generation. For each surface, correlate an authorized observation of classified Terminal input, a client-to-server IDE frame, or an accepted harmless Chat command with an advance of the same Host `lastInputAt`. Compare successive observations, not an open connection or the browser countdown.

Host `/activity` is an independent sample, not the request metrics reads. Use existing capture metadata to tie it and the `collectMetrics: idle policy decision` record to the same session, Durable Object, and bounded generation window; the decision record itself does not include generation. Then match `lastInputAt` to `observedInputAt` and `referenceTime` in a record with enforceable timing. Ordinary healthy ticks may have no record. Do not change policy or provoke a stop to create one. <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: src/container/container-metrics.ts::collectMetrics -->

Successful read-only `/tree`, output-only traffic, and reconnects without qualifying input or client-to-server IDE frames must leave the clock unchanged. Keep input bodies and credentials out of the capture.

The [packaged Chat smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) checks command classification against an isolated Host tracker, not the deployed clock or idle enforcement. Mark hosted verification unexercised if the authorized request, Host timestamp, corresponding metrics decision, or same-runtime association cannot be established.

### Managed curation startup boundary

Worker startup requires applied digest/sequence/resolved mode matching active verified release. Transient cache failure permits prior verified last-known-good only in the current resolved mode; fresh/mismatched buckets fail `MANAGED_ENVIRONMENT_UPDATE_PENDING`, never silently substitute baked state. <!-- @impl: src/routes/container/lifecycle.ts::startOrRestartContainer -->

Set-bucket carries `REMOTE_CURATION_ACTIVE=true`, release digest and Worker-derived exact managed-extension manifest SHA-256. Entry boolean skips image pre-laydown and ordinary Pi relay, retaining only the declared image-owned companion restoration. Managed extension allowance requires matching release and manifest digests. Missing/invalid manifest data falls back to the baseline allowance and still writes IDE settings. Separately, company extension reconciliation and reap capture fail closed on unverified managed data: existing company extensions are preserved without company-extension mutation, with **Managed Browser IDE extensions could not be verified** warning on reconciliation failure. Disabled curation clears all three values on warm/cold paths. <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::reconcileCompanyExtensions --> [REQ-STOR-020](../../sdd/spec/storage.md#req-stor-020-managed-environment-reconciliation), [REQ-STOR-022](../../sdd/spec/storage.md#req-stor-022-restore-baked-state-after-disabling-curation), [REQ-STOR-259](../../sdd/spec/storage.md#req-stor-259-managed-reconciliation-admission), [REQ-STOR-023](../../sdd/spec/storage.md#req-stor-023-managed-release-status-projection), [REQ-STOR-024](../../sdd/spec/storage.md#req-stor-024-managed-release-application), [REQ-IDE-042](../../sdd/spec/browser-ide.md#req-ide-042-additive-company-extension-reconciliation), [REQ-IDE-045](../../sdd/spec/browser-ide.md#req-ide-045-company-extension-reconciliation-orchestration).

For Immutable or Exclusive startup, PID 1 verifies the restored file policy immediately after the R2 restore, before cloning. A distinct verification result leaves the 130-second host wait independent of repository restore. A failed check or a missing verification result at that limit prevents workspace admission and surfaces a failure or timeout respectively. Ordinary degraded startup still works, and terminal clones do not gate Open. The sync baseline still follows the clone loop. <!-- @impl: entrypoint.sh::run_managed_curation_startup --> <!-- @impl: host/src/server.ts::waitForInitFlag -->

### Teardown orchestration

Deliberate Stop/Delete, idle and quota paths give pending agent events one bounded final attempt, then run authenticated R2 sync while the container is alive. `destroy()` attempts to persist `shutdownRequested` before clearing operational identity, captures the session and bearer for drains, cancels metrics schedules, clears runtime keys, and audits final sync. A failed fence write does not prevent the native teardown. <!-- @impl: src/container/container-lifecycle.ts::destroy -->

Eligible Advanced Hermes Stop/Delete requests run the same notification and sync steps at the head of the owner’s queue, before claiming formal teardown. They fence new terminal and Pi Chat admissions before retiring the Pi writer and triggering final save. Turning off **Sync Workspace Folder** still excludes workspace files; it does not disable the Hermes queue or the scoped memory save. [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) <!-- @impl: src/container/index.ts::launchSession --> <!-- @impl: src/container/index.ts::canQueueHermesShutdown --> <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @impl: entrypoint.sh::persist_pi_hermes_memory -->

For an enrolled generation, idle timeout submits the same queued Stop as the button. It never sends a separate SIGTERM or starts a second Stop; the queue owns the save retries. If the acceptance reply is lost, the bucket shutdown queue alarm advances the accepted job. An eligible same-generation Stop or Delete can join it; Delete can promote it, but Kill bypasses the queue. See [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery). Quota behavior and idle thresholds are unchanged. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/index.ts::enqueueHermesShutdown --> <!-- @impl: src/container/session-shutdown-queue.ts::acceptShutdown -->

If a session recovers before Delete claims ordinary teardown, Delete rechecks queue eligibility at the same generation. The queued Stop then handles a refused save under the same retry budget. See [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery). <!-- @impl: src/routes/session/crud.ts::app --> <!-- @impl: src/lib/session-repository.ts::claimStop -->

Sessions already running without shutdown-merge admission when the fix rolls out keep ordinary Stop/Delete until the next launch or Resume. No eligibility is inferred from an older on-disk layout. <!-- @impl: src/container/index.ts::launchSession --> <!-- @impl: src/container/index.ts::canQueueHermesShutdown -->

If the Host confirms that the current launch disabled Hermes without opening its store, a queued action proceeds through ordinary teardown without claiming a Hermes save or merge. Delete still waits for confirmed exit. Unresolved startup does not permit that fallback. <!-- @impl: entrypoint.sh::configure_pi_hermes_memory --> <!-- @impl: host/src/request-router.ts::createRequestHandler --> <!-- @impl: src/container/index.ts::saveAndMergeHermes --> <!-- @impl: src/container/session-shutdown-queue.ts::advanceShutdownQueue -->

The queue retries only definitive save failures or refusals before sync dispatch. It does not replay an ambiguous save, including post-dispatch disk blocks, timeouts, or lost receipts. See the [private final-save API](api-reference.md#private-hermes-shutdown-host-api). <!-- @impl: src/container/hermes-shutdown.ts::mergeAfterFinalSave -->

Final save is best-effort: three retries at most within a shared three-minute budget. Unconfirmed Pi release or exit is logged rather than blocking shutdown. Consolidation has a separate 20-minute budget and can use the saved R2 snapshot when final save is unconfirmed. Without a usable snapshot, shutdown can finish without a merge receipt. Stop keeps the card and an explicit Delete removes it after confirmed native exit. Native teardown audits the save separately and does not drain twice. Explicit Kill stays available, bypasses the queue, and does not save or merge unsynced files. [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) <!-- @impl: src/container/hermes-shutdown.ts::mergeAfterFinalSave --> <!-- @impl: src/container/index.ts::saveAndMergeHermes -->

On an older Host, the legacy save-only acknowledgement permits ordinary Stop or Delete after native exit for a proven pre-baseline non-Enterprise store with an explicit current-generation legacy save-only acknowledgement ([REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery)). Relaunch on the updated Host with consolidation enabled uses [normal consolidation](vault.md#hermes-shutdown-storage-acceptance). See [private Hermes shutdown Host API](api-reference.md#private-hermes-shutdown-host-api).

Without an authorized model, the Host still checks the exact saved delta. A verified no-op settles consolidation without inference only while the write signal is live and wall time is before the [merge deadline](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery). A nonempty change grants no merge receipt. <!-- @impl: src/container/index.ts::runHermesMerge --> <!-- @impl: host/src/hermes-shutdown-merge.ts::runHermesShutdownMerge -->

A stopped recovery card shows **Memory consolidation failed** instead of both metric rows ([REQ-SESSION-045 AC6](../../sdd/spec/session-lifecycle.md#req-session-045-shutdown-card-presentation)). A confirmed unexpected exit of an enrolled session before consolidation finishes and before graceful teardown is claimed retains this card. A temporary loss of contact does not. See [REQ-SESSION-046](../../sdd/spec/session-lifecycle.md#req-session-046-memory-recovery-after-an-unexpected-exit). Use the **Retry** footer or select the rest of the card to resume. Neither action can recover changes that were never saved to R2.

Retry queues a headless generation of the same owner’s container, without workspace restore or a terminal. If the Cloudflare containers CA is mounted, startup attempts to install it into system trust for rclone before launching the headless Host. An installation failure logs a warning but does not prevent Host startup. <!-- @impl: entrypoint.sh::install_enterprise_system_ca -->

Resume opens the saved session without giving an older worker authority over the new runtime. An incomplete or unconfirmed transfer grants no merge receipt. Retry uses the exact confirmed snapshot and baseline of that session with the latest fixed masters. With no pinned digest, only a confirmed final save allows headless Retry to validate the R2 copy. Retry does not run a final sync. If neither prerequisite holds, use Resume. Without a trustworthy baseline, there is no eligible snapshot to merge. <!-- @impl: src/container/index.ts::retrySavedHermes --> <!-- @impl: src/container/session-shutdown-queue.ts::advanceShutdownQueue -->

A failed Retry returns to the same recovery card. [Eviction](vault.md) does not complete pending Delete. Either card menu can explicitly delete a stopped failed session without consolidation. This removes the session record, not its saved R2 memory. If Retry or Resume changes the observed state, confirm again from the refreshed card. <!-- @impl: src/routes/session/crud.ts::app --> [REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery)

For managed Pi, the Host fences new writer admissions before attempting to retire the writer and prepare the exact selected transcript for sync. In ordinary teardown, if the triggered sync reports success but native preparation is unconfirmed, the endpoint returns `503` with `reason: pi-transcript-unconfirmed` ([REQ-SESSION-044 AC1](../../sdd/spec/session-lifecycle.md#req-session-044-managed-pi-transcript-persistence-on-stop)). Queued Hermes can still use validated saved memory; upload success alone does not prove the selected branch can be resumed.

Final sync waits for `syncing` strictly newer than the trigger, then a strictly newer terminal record; a prior success alone is not accepted. This is a wall-clock comparison, not a monotonic run ID. A same-tick write, clock change, or `syncing` record overwritten between polls can leave completion unconfirmed even when a transfer ran. Do not infer persistence from the shutdown outcome. <!-- @impl: host/src/final-sync.ts::evaluateFinalSync -->

In ordinary teardown, final sync receives at most 120 seconds and cannot exceed the time remaining in the 135-second deadline measured from `destroy()` entry. Slow earlier work can shorten that window. An ordinary failed drain does not prevent native destruction. The deadline bounds the wait, not when the process exits. A rejected or overdue destroy remains unconfirmed; the owner may observe a later completion. <!-- @impl: src/container/container-lifecycle.ts::destroy -->

The SIGTERM trap is a separate best-effort backstop. The trap stops the background init subshell before sweeping PID records, then gives the old rclone process a bounded wait before final sync so the stale-lock guard cannot race that process. <!-- @impl: entrypoint.sh::shutdown_handler --> R2 remains. For the individual session API, Delete removes the row only after confirming it is stopped. Account offboarding has [its own cleanup path](authentication.md#offboarding-handoff). [Delete handler](../../src/routes/session/crud.ts#L243-L277). [REQ-SESSION-011](../../sdd/spec/session-lifecycle.md#req-session-011-graceful-shutdown-with-final-sync), [REQ-SESSION-019](../../sdd/spec/session-lifecycle.md#req-session-019-final-sync-drain-endpoint-authentication), [REQ-SESSION-032](../../sdd/spec/session-lifecycle.md#req-session-032-final-notification-drain-precedes-shutdown-sync).

`shutdownRequested` fences coordinator work but is not exit evidence. Synthetic SDK `onStop()` also cannot release D1 ownership. Positive low-level monitor completion captures generation before waiting, fences pending Protected Action cancellation, then conditionally confirms exit. Stop/Delete retries retain the same generation/intent; interrupted teardown remains owner-held. Fresh `onStart()` transaction clears old transport/shutdown residue only after generation validation; replay preserves established baseline/schedules, and stale/stopping callbacks cannot clear newer fences ([REQ-SESSION-033](../../sdd/spec/session-lifecycle.md#req-session-033-start-callbacks-preserve-lifecycle-ownership)).

## Runtime recovery and status

Normal metrics uses one bounded authenticated [host sample](api-reference.md#private-runtime-observation) and one generation/sequence-fenced D1 projection; tracked clone persistence, agent events, DO storage and Timekeeper are separate owners. Snapshot validity/readiness, transport response and confirmed process exit are different evidence. Host poll/Timekeeper budgets are 10 seconds. Notification delivery's preceding trusted-session D1 lookup has no enclosing deadline and can delay the tick and its schedule re-arm. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: src/container/container-metrics.ts::loadTrustedTickSession -->

Snapshot admission rejects arrays, non-objects, and non-boolean `editorReady` or `editorReadyError` fields. Valid or omitted editor-readiness values retain their existing projection. Input timestamps are separately validated. Other projected fields are not comprehensively schema-checked, so parse success alone is not field-validity evidence. D1 update failure is persistence uncertainty, not transport or exit evidence. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> [REQ-SESSION-020](../../sdd/spec/session-lifecycle.md#req-session-020-runtime-observation-is-bounded-and-projected-once).

The coordinator requests fresh inventory only after a readiness hint or legacy bundled array and a D1 check: the same generation is starting or running, no incident or termination is open, and the observation is newer. Ineligible rows skip that second request; legacy hosts may already have scanned. The current host omits inventory on scan failure so tracking stays unchanged; a completed empty scan can clear it. A revision fence prevents stale inventory from overwriting newer tracking. An unresolved write skips billing without invalidating health or preventing alarm re-arming. <!-- @impl: src/container/container-metrics.ts::collectMetrics --> <!-- @impl: host/src/metrics.ts::collectWorkspaceRepos --> [REQ-GITHUB-015](../../sdd/spec/github.md#req-github-015-workspace-repository-tracking).

**Authority contract (not a deployment acceptance claim):** a complete host-transport failure opens one D1 `unreachable` incident with absolute first-observation +120-second deadline. Reconstruction adopts the assigned generation/incident/deadline and retained process identity/PTY; repeated failure cannot extend the deadline. Expiry is earliest termination eligibility, not guaranteed exit. Same-generation conditional intent and low-level SIGTERM retain `stopping`; unconfirmed termination escalates to same-generation native destruction after the existing 135-second shutdown budget. Failed destruction retains actionable ownership. Only positive exit evidence or successfully awaited destruction confirms `stopped`. D1 outages do not open incidents. <!-- @impl: src/lib/session-runtime-policy.ts::openUnreachableIncident --> <!-- @impl: src/lib/session-runtime-policy.ts::claimExpiredTermination --> [REQ-SESSION-021](../../sdd/spec/session-lifecycle.md#req-session-021-complete-transport-failure-opens-one-unreachable-incident), [REQ-SESSION-022](../../sdd/spec/session-lifecycle.md#req-session-022-unreachable-recovery-preserves-process-identity), [REQ-SESSION-024](../../sdd/spec/session-lifecycle.md#req-session-024-recovery-deadline-and-termination-intent-are-durable). Source implementation, CI qualification and hosted activation remain separate; this contract does not claim deployment acceptance.

`captureMetricsExecution()` pins owner, session, generation, runtime and observation order before host I/O. D1 persists the unreachable incident before coordinator reconstruction; DO records retain only retry diagnostics. Reconstruction preserves the same incident and absolute deadline. An authenticated no-start probe also covers a false SDK running hint. Any host response proves transport reachability, independently of snapshot validity; D1 and parsing failures cannot manufacture transport loss. Same-incident recovery conditionally clears the incident. <!-- @impl: src/container/container-metrics.ts::captureMetricsExecution --> <!-- @impl: src/lib/session-repository.ts::observeUnreachable --> <!-- @impl: src/lib/session-repository.ts::recoverUnreachable -->

A host response received before expiry can qualify for recovery even if the D1 write finishes afterward; a response at or after expiry cannot. See [REQ-SESSION-022 AC4](../../sdd/spec/session-lifecycle.md#req-session-022-unreachable-recovery-preserves-process-identity). <!-- @impl: src/container/container-metrics.ts::collectMetrics -->

If a timely recovery write remains unresolved, the coordinator defers termination for that tick and requests another metrics tick with a five-second delay. This neither extends the deadline nor guarantees recovery. Exact readback proving recovery restores the normal alarm cadence. After a confirmed refusal, expiry can proceed if D1 still shows the same eligible generation, incident, and deadline. See [REQ-SESSION-024 AC2](../../sdd/spec/session-lifecycle.md#req-session-024-recovery-deadline-and-termination-intent-are-durable). <!-- @impl: src/container/container-metrics.ts::collectMetrics -->

Expiry conditionally claims the same generation and incident, fences Protected Action cancellation, and sends native SIGTERM even with a false SDK hint. The authorized force lane uses the existing 135-second grace budget, one durably claimed native destruction attempt and bounded provider await. Failed or unconfirmed destruction retains `stopping` with existing Retry Stop/KILL recovery; elapsed time never releases ownership. Ordinary Stop/Delete/idle/quota final drains remain unchanged. <!-- @impl: src/container/container-lifecycle.ts::terminateUnreachable -->

Owner batch status reads D1 once with `no-store`, without SDK/container wake or ancillary refresh. Old `stopping` remains `stopping`; only confirmed stopped releases managed-resource ownership. Optional usage/storage/entitlement/managed/preseed/migration data has a separate slower/event-driven route. Client polling uses its transition cadence for starting, unreachable and stopping sessions, as well as local initialization; hidden pages pause it. Stale catalog rows preserve the complete newer local record, not just lifecycle fields. Failed ancillary requests retain last-good values; a successful fail-closed managed-discovery response remains authoritative. <!-- @impl: src/routes/session/lifecycle.ts::app --> Managed mutation admission uses the same owner-scoped D1 check, never SDK `stopped`/`stopped_with_code`. <!-- @impl: src/lib/session-helpers.ts::hasOwningSessionContainer --> <!-- @impl: src/routes/storage/seed.ts::assertNoOwningSession --> <!-- @impl: src/routes/preferences.ts::app -->

Terminal admission reads owner D1: only `stopping`/`stopped` yields authoritative 4503. A failed no-start health/readiness probe yields retryable 1013 before rate limits. Verified survivors may forward despite stale SDK state; public forwarding never starts a replacement. Ordinary inner DO fetch uses retryable 1013 for volatile not-running, while authenticated `forwardExisting()` reaches the verified survivor. Upgrade responses from `forwardExisting()` use a Durable Object-owned relay with both ends accepted, not an unaccepted pass-through socket. <!-- @impl: src/routes/terminal.ts::handleWebSocketUpgrade --> <!-- @impl: src/container/index.ts::fetch -->

The relay forwards messages bidirectionally and propagates sendable close codes/reasons. Absent-status 1005 normalizes to final 1000; abnormal terminal upstream 1006 becomes sendable retryable 1011 under the existing error policy. Genuine 1000 stays final. IDE and client-originated 1006 retain their existing 1000 mapping; no IDE behavior change is made without actual IDE-only alarm evidence. See [REQ-SESSION-012](../../sdd/spec/session-lifecycle.md#req-session-012-wake-loop-prevention). <!-- @impl: src/container/index.ts::fetch -->

Container errors close the client with 1011 and `container-socket-error`; client errors close the container with 1011 and `client-socket-error`. Only `/terminal` relays send `{"type":"heartbeat"}` to the container end every 15 seconds; `/api/vscode/*` relays send none. Either end's close/error clears the interval. <!-- @impl: src/container/index.ts::fetch -->

Accepted sockets and pending heartbeat work address the unaccepted pass-through's alarm-boundary shutdown risk; source and relay tests do not establish deployed alarm-survival execution. Recovery coverage is layered: native relay tests cover delivered close and reconnect I/O on the same fixture generation without starting, while browser-store tests separately cover 1011 backoff, authoritative restore and fresh input/output. They do not share a delivered transport across the Workers and jsdom environments and are not end-to-end or live acceptance evidence. <!-- @impl: src/container/index.ts::fetch -->

<a id="backend-authority-and-connectivity"></a>
Backend authority is separate from connectivity: Terminal ACTIVE/IDLE is this device's socket presentation; a ready running/unreachable IDE stays green while its independent browser window owns editor connectivity. D1 status outage retains last ordered lifecycle and workspace ownership, with an accessible notice on the Dashboard. The historical client helper name is retained only as a traceability pointer, not KV lifecycle authority: <!-- @impl: web-ui/src/stores/session.ts::shouldRetainNegativeKv --> Client details live in [Terminal & IDE](terminal-and-ide.md#backend-state-and-client-connectivity). <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation --> <!-- @impl: web-ui/src/lib/session-presentation.ts::vscodePresentation --> <!-- @impl: web-ui/src/lib/session-presentation.ts::applyStatusFailure -->

Card/store tests verify Codeflare's ordered state, not editor document internals. [REQ-IDE-063](../../sdd/spec/browser-ide.md#req-ide-063-retained-browser-editor-window-ownership) owns retained editor windows.

Recovery confirmations/D1 reconciliation are not another usage or quota source; Timekeeper remains usage authority. CPU display is normalized one-minute host load/CPU count, not sampled utilization, and may exceed 100%; correlate memory/sync/responsiveness. <!-- @impl: host/src/metrics.ts::getSystemMetrics -->

Structured generation/incident logs use bounded categories, not credentials/terminal contents. Healthy repeated observations remain quiet; failed or timed-out R2 sync can emit a warning on each metrics tick that reaches the sync snapshot branch. <!-- @impl: src/container/container-metrics.ts::collectMetrics -->

Browser WebSocket close logging is separate: expected startup closes use debug, while other closes (including retryable 1006) can warn per occurrence. The production browser logger permits warnings; the quiet-metrics rule is not a universal retry-log suppression guarantee. <!-- @impl: web-ui/src/stores/terminal.ts::handleWebSocketClose --> <!-- @impl: web-ui/src/lib/logger.ts::shouldLog --> Recovery transitions retain available incident identity; ordinary user/idle/quota outcomes use their observed context, without manufacturing a universal event enum or unknown initiator. Retained current attempt logs do not by themselves establish every deployed D1 observation ([REQ-SESSION-025](../../sdd/spec/session-lifecycle.md#req-session-025-lifecycle-recovery-is-observably-correlated), [REQ-SESSION-026](../../sdd/spec/session-lifecycle.md#req-session-026-lifecycle-scheduling-and-persistence-failures-remain-actionable)).

### Integration D1 metadata sampling

For [REQ-SESSION-025](../../sdd/spec/session-lifecycle.md#req-session-025-lifecycle-recovery-is-observably-correlated) AC5, use existing [D1 platform analytics](https://developers.cloudflare.com/d1/observability/metrics-analytics/) to aggregate row and statement volume without adding per-query application logs. This is an acceptance method, not an executed receipt or proof that other lifecycle criteria pass.

1. Select an already authorized integration run and its actual D1 binding. Record the source/deployment identity and bounded UTC observation window. Use existing approved read-only access; missing access is unavailable evidence, not permission to change credentials or deployment.
2. Open that database's Metrics view, or use the documented GraphQL analytics API. Collect database-scoped read/write query counts and rows read/written for the recorded window. Retain the window, aggregation dimensions and any unavailable fields with the result.
3. Compare an available database-scoped query-insights sample with the aggregate to distinguish statement volume from rows scanned. Keep SQL text, bound values, account/customer identifiers and private contents out of shared evidence; sanitized totals are sufficient here.
4. Record pass when integration evidence contains bounded row and statement aggregates without enabling a per-occurrence application stream. Record failure or unavailable evidence explicitly; a blank chart is not a zero-work or no-outage result.
5. Correlate suspected outages separately: platform analytics omit failures before SQL execution, and database query latency excludes routing and queue time. No telemetry framework, new workload, configuration change or database mutation is part of this observation.

## Cutover boundary

**Current admission:** additive `0002_runtime_sessions.sql` creates a pending singleton, and deployment migration `0003_complete_session_cutover.sql` marks it complete. Create/Start still require `complete`; normal deployment opens admission immediately, with no legacy import/read/deletion, quiescence wait or automatic drain. Legacy KV session records have no authority. Post-cutover rollback must stay D1-compatible. <!-- @impl: migrations/usage/0003_complete_session_cutover.sql::session_cutover --> <!-- @impl: src/lib/session-repository.ts::D1SessionRepository --> [REQ-SESSION-030](../../sdd/spec/session-lifecycle.md#req-session-030-clean-slate-d1-admission-is-live-on-deployment), [REQ-SESSION-028](../../sdd/spec/session-lifecycle.md#req-session-028-session-authority-has-no-kv-compatibility-path).

The unused `runSessionCutover()` helper was retired with the legacy session-KV utilities. Its [historical implementation](https://github.com/nikolanovoselec/codeflare/blob/690bb312effaa5561515fc766ba003f70e7d97d2/src/lib/session-cutover.ts) was separately operator-authorized cleanup tooling, never a normal deployment prerequisite: it required quiescence, exact `session:${bucketName}:` prefixes and empty D1 before pending→complete; a complete marker returned without purge. This document authorizes no cleanup. The superseded pending-until-purge description remains preserved in [the original immutable D1 lane](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/session-lifecycle-d1.md#cutover-boundary).

## Schema and mutation design

Migration/repository owns concrete SQL shape; the inventory is not a new SQL-shape acceptance criterion. <!-- @impl: migrations/usage/0002_runtime_sessions.sql::CREATE TABLE runtime_sessions --> <!-- @impl: migrations/usage/0004_boundary_activity.sql::ALTER TABLE runtime_sessions --> <!-- @impl: src/lib/session-repository.ts::D1SessionRepository --> [REQ-SESSION-031](../../sdd/spec/session-lifecycle.md#req-session-031-d1-session-schema-stores-complete-ordered-authority).

| Group | `runtime_sessions` columns |
|---|---|
| Identity | `owner_key`, `session_id`, composite primary key |
| Complete record | `name`, `created_at`, `last_accessed_at`, nullable `agent_type`, `workspace`, `terminal_mode`, nullable `tab_config_json`, `clone_json`, `clones_json` |
| Ordering | `lifecycle_state`, `lifecycle_generation`, `response_revision`, `observation_sequence` |
| Lifecycle | `last_started_at`, `last_active_at`, `transitioned_at`, `lifecycle_reason` |
| Readiness | `editor_ready`, `editor_ready_error`, `readiness_observed_at` |
| Latest projection | `cpu`, `memory`, `disk`, `sync_status`, `metrics_observed_at`, `last_input_at` |
| Incident | `unreachable_incident_id`, `unreachable_first_observed_at`, `unreachable_deadline_ms` |
| Termination | `termination_intent_id`, `termination_generation`, `termination_claimed_at`, `termination_signal_accepted_at` |
| Protected Action | `boundary_activity_id`; exact pending activity until successful completed-result consumption or durable Stop cancellation <!-- @impl: src/routes/operator-webhook.ts::app --> |

Checks bound lifecycle vocabulary, non-negative counters, booleans, paired incident fields and generation-bound termination fields. Generation/revision start zero; observation sequence starts -1 to admit zero. Owner ordering is `last_accessed_at DESC, session_id ASC`, with one index. `session_cutover` singleton (`id=1`) has state/update/completion timestamps; the later completion migration, not purge, opens normal admission.

#### Normative mutation predicates

- Create inserts complete `stopped`, generation/revision zero only when admission complete.
- Start conditionally requires stopped, complete admission, no termination intent and no pending boundary activity; advances generation/revision, resets sequence to -1 and enters starting.
- Projection UPDATE matches owner/session/generation, greater sequence, eligible non-terminating state; accepted update advances revision. No normal pre-read/readback.
- Incident open/recovery/termination are same-generation/same-incident conditional policy operations; idempotent ambiguity reconciles exceptionally and conflicting ownership fails closed. Planned integrated paths remain Planned.
- Confirmed exit alone clears matching intent/incident and writes stopped, after pending Protected Action cancellation.
- Delete only removes confirmed-stopped/no-boundary rows; delayed writers do not UPSERT/replace.
- Zero-change/ambiguous ownership results justify bounded exceptional reconciliation, never ownership inference.

<a id="claude-code-integration"></a>
## Agent Runtime Interfaces

### Claude Code Projection

Build-selected terminal Claude runs official global npm as root with `IS_SANDBOX=1` and configured `--dangerously-skip-permissions`. When selected, IDE Claude uses its pinned official VSIX/bundled CLI and fixed unrestricted overlay. Its client/conversation isolation belongs to [Terminal & IDE](terminal-and-ide.md#selected-native-ide-agent).

### Container Environment Variables

Global image ENV includes `NPM_CONFIG_UPDATE_NOTIFIER=false`, `IS_SANDBOX=1`, `DISABLE_INSTALLATION_CHECKS=1`, `DISABLE_AUTOUPDATER=1`, `NODE_COMPILE_CACHE=/root/.cache/node-compile-cache`, `BROWSER=/usr/local/bin/open-url`, and canonical `CODEFLARE_CODING_AGENTS` evidence. Prewarm mode/marker controls remain above; `.bashrc` autostart carries dangerous-permission flag.

Ordinary owner sessions keep Cloudflare account purposes separate ([REQ-AGENT-240](../../sdd/spec/agents.md#req-agent-240-selected-cloudflare-oauth-account-startup-hint)):

| Variable | Startup meaning |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Existing account semantics are unchanged: Enterprise uses the administrator's configured Browser Run account; browser REST/CDP consumers keep using it. |
| `CLOUDFLARE_OAUTH_ACCOUNT_ID` | Non-secret selected 32-hex account ID from the original owner's stored OAuth connection, only when its access-token field is present. This independent hint also reaches non-Enterprise OAuth sessions and does not require Browser Run configuration. |
| `CLOUDFLARE_API_TOKEN` | Existing PAT/managed-placeholder behavior is unchanged. Real OAuth access/refresh tokens and administrator Browser Run tokens remain Worker-side. |

Authoritative start/restart payloads send `cloudflareOauthAccountId` as the selected ID or explicit `null`; null removes the hint, while omission in a partial update preserves it. The optional nullable member is validated before configuration effects and held only in instance memory, never new KV/DO persistence. Fresh instances and old senders invent no selection. PAT, disconnected, unselected or malformed owner records produce no hint; restricted Operator environments omit it. <!-- @impl: src/routes/container/lifecycle.ts::app --> <!-- @impl: src/routes/container/lifecycle-init.ts::buildSetBucketNameBody --> <!-- @impl: src/container/container-router.ts::handleSetBucketName --> <!-- @impl: src/container/container-env.ts::buildEnvVars -->

The hint is neither an authorization check nor the full account list. Connect, disconnect or account changes can leave an existing shell stale until session restart; no hot environment refresh is added. Preserve explicit user targets and use managed `/client/v4/accounts` discovery when selection/access is uncertain. Wrangler may use the hint via a command-scoped `CLOUDFLARE_ACCOUNT_ID="$CLOUDFLARE_OAUTH_ACCOUNT_ID"` override, after confirming it is present; never globally replace the Browser Run variable. Account-purpose guidance is delivered through the canonical deploy-credentials skill; routing and credential authority remain with the Worker.

<a id="graphify-knowledge-graph-context-req-agent-023"></a>
### Graphify (Knowledge-Graph Context) (REQ-AGENT-023)

`graphifyy[mcp,sql,pdf]` installs globally through uv at the exact version in `preseed/agents/claude/plugins/graphify/.claude-plugin/plugin.json`; manifest bumps rebuild binary in lockstep. The image installs the checksum-verified `uv` executable in `/usr/local/bin/uv` and exposes Graphify through `/usr/local/bin/graphify`. Neither lookup needs `/root/.local/bin` on PATH. MCP uses the isolated venv interpreter `/root/.local/share/uv/tools/graphifyy/bin/python` and preseed `graphify-mcp-lazy.py`; system Python cannot import that isolated install. Provider/backend extras are omitted; active agent creates semantic extraction, and optional labels consume session-authored `.graphify_labels.json` without backend/reclustering. Approximate cost is 220 MB.

The MCP wrapper is available in both session modes. Discovery never probes graphs. Advanced checkout tracking records a path in `~/.cache/codeflare-hooks/graphify-active-cwd`, not graph contents. No polling, search reminder or automatic graph build is installed.

MCP exposes query/get-node/neighbors/community/god-nodes/stats/shortest-path. Pi exposes `graphify_query`, `graphify_path` and `graphify_explain`. At query time the tools use the active checkout and canonical Vault graph, joining both privately through `scripts/query_graph.py` if available. A missing source stays missing. Query results are not written back.

An explicitly requested repository build commits graph JSON/report and optional labels to that repository. Regenerable HTML/callflow and intermediates stay ignored. Repository outputs are excluded from R2. The canonical Vault graph is synced and updated only by semantic extraction. See [Preseed](preseed.md).

### LLM Consultation

`configure_consult_llm` registers Claude `.claude.json` and Pi `mcp-adapter.json` when an isolated Codeflare OpenAI/Gemini key or Codex login is usable. Pi defaults to lazy/deferred catalogue discovery, but cold metadata discovery can start the server when its gateway runtime initializes; an explicit configuration can also disable missing-metadata deferral. Server discovery/startup is not consultation inference and grants no consultation authority. After restore, the shared Pi preparation regenerates recognizable managed MCP entries; custom configurations and unrelated servers remain protected. A rejected user file blocks Pi bootstrap writes/removals, not container startup. Customized surviving consult entries are not removed by name-only disabled cleanup. <!-- @impl: entrypoint.sh::configure_pi_mcp_adapter --> <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::migratePiMcpAdapterConfig -->

`CODEFLARE_` keys are mapped to bare provider names only in server-scoped ENV, never global agent ENV. KV `llm-keys:{bucketName}` is read fresh on startup, not persisted to DO ([REQ-AGENT-250](../../sdd/spec/agents.md#req-agent-250-consultation-credential-propagation)). OpenAI prefers Codex subscription (`codex-cli`, high reasoning) if auth exists, otherwise API; Gemini is API-only.

Only explicit requests for external LLM consultation or GPT/ChatGPT/Gemini/OpenAI/`consult_llm` activate the skill; generic second-opinion language asks clarification. Exact named models pass verbatim; otherwise single-select Latest Google (`gemini`), Latest OpenAI (`openai`), Both, List available (latest log block), plus tool-provided free-text Other. Server resolves provider selectors at call time without exposing a global key for live model discovery ([REQ-AGENT-067](../../sdd/spec/agents.md#req-agent-067-consult-llm-invocation-and-model-selection-behavior)). Skills reside in both Claude/Pi preseed trees.

Enterprise disables consultation entirely: no key injection, API 403, hidden settings, removed seeded skills; managed AI Gateway owns models ([REQ-AGENT-118](../../sdd/spec/agents.md#req-agent-118-enterprise-consult-llm-unavailability)).

<a id="push--deploy"></a>
## Release and Deployment Alias

Settings → Integrations uses the Cloudflare OAuth card, showing connection identity/status, Disconnect and account selection, not raw masked token fields. GitHub connection controls remain on the dashboard, and Guided Setup retains its existing flow. Scope-tier labels are frontend presentation; actual OAuth scopes are server-owned. Connections take effect on the next session start. <!-- @impl: web-ui/src/components/settings/DeployKeysSection.tsx::DeployKeysSection -->

The [Deploy Keys API](api-reference.md#deploy-keys) stores optional PAT/API tokens in separate per-user GitHub and Cloudflare KV records: GET masks, PUT validates and updates only submitted provider fields, DELETE clears both ([REQ-AGENT-010](../../sdd/spec/agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token)).

Startup sends `null` to clear absent credentials. An expiring non-Enterprise OAuth App grant is marked for deferred resolution instead of sending its stored bearer. Only a claimed fresh launch resolves it. An initial non-Enterprise GitHub lookup failure omits the token, but unrelated startup errors still apply. See [GitHub container transport](configuration.md#github-connect-provider-fallback). Git credential helper is configured only when GH token exists. Historical PAT/Copilot guidance is not the current Connect UI or its scope authority: Copilot checks `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, then `GITHUB_TOKEN`, and a token lacking Copilot permission can fail silently. See [GitHub Integration](../../sdd/spec/github.md) for current connection ownership.

Docker Hub registry fallback and release workflow belong to [CI/CD](ci-cd.md). Historical operational caveats: piping `printf` to `gh secret set` can store empty values; file redirect avoids that. Old bundled Wrangler in `cloudflare/wrangler-action@v3` is not the authoritative deploy launcher; use the reviewed workflow's explicit Wrangler invocation. This guide authorizes no credential/deploy action.

### Shutdown card layout acceptance

Check card presentation under [REQ-SESSION-045](../../sdd/spec/session-lifecycle.md#req-session-045-shutdown-card-presentation).

For [REQ-SESSION-006](../../sdd/spec/session-lifecycle.md#req-session-006-user-can-stop-restart-and-delete-sessions) and [REQ-SESSION-043 AC5/AC7](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery), use authorized disposable sessions on the candidate Enterprise Integration build. Confirm Stop or ordinary Delete in the session dropdown and verify the open terminal view returns to the Dashboard before the request settles. Without reloading, watch the Stop card settle to stopped and the Delete card disappear only after confirmed exit and deletion. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/stores/session-polling.ts::refreshAfterShutdownAccepted -->

For dropdown observation, open a different authorized disposable terminal in a second tab. After initiating Stop or Delete, foreground that tab, or use a separate visible window. Open its dropdown and watch the target without reloading. Keep the dropdown open to use the faster status refresh ([REQ-SESSION-244 AC4](../../sdd/spec/session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling)). Record missed transient phases as unobserved. Reload the Dashboard during active shutdown and check the current phase against the expectations below. Separately, reload the observer and reopen its dropdown during active shutdown. Record each surface separately; if shutdown finishes before you can check, mark that surface unobserved. <!-- @impl: web-ui/src/stores/session-polling.ts::setSessionDropdownPolling -->

For [REQ-SESSION-248](../../sdd/spec/session-lifecycle.md#req-session-248-session-card-summaries), compare the transcript size and repository count before and after Stop. The size is the last file observation, not confirmation of a final sync. Reload a stopped session with a saved Pi or Claude transcript. The catalog can recover its size from bound storage metadata without starting a container or reading transcript contents. Unknown values stay blank; a confirmed empty file shows `0 B`. The count includes the primary repository once and excludes invalid or duplicate targets. It describes planned restores, not successful clones.

At default text size, measure the same Dashboard slot while running, queued, saving, consolidating, finishing, and stopped at desktop, tablet, and phone widths, including a 280 CSS-pixel viewport. On both Dashboard and switcher cards, compare the header’s position relative to the card’s top-left corner across all phases, including recovery. Verify that the header stays in place, the card height stays constant and the subtitles remain centered. The list may reorder as sessions stop. <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__shutdown-notice -->

For the 200% text check, double the computed `html` font size in browser DevTools (for example, 16px to 32px), without changing page zoom. On each surface, resize until the card content width is just below and just above `11rem`. Check that the in-flow and centered subtitles are readable without clipping or covering controls. Record the surface, width, and font size; mark any case you could not exercise as unobserved. <!-- @impl: web-ui/src/styles/session-stat-card.css::.session-stat-card__shutdown-notice -->

During active shutdown, verify both surfaces block selection. The header stays visible. A large centered uppercase monospace message directly on the card, without a black backing, replaces CPU, MEM, HDD, transcript size and repository count: **Memory consolidation pending** while queued or saving, and **Consolidating memory** during the merge. The text breathes unless reduced motion is preferred. The Dashboard has no sweeping light. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard -->

During final teardown, verify **Shutting down** uses the same message style and remains until Stop shows the gray status dot or Delete removes the card. When the message clears, both rows return with the latest readings, transcript size and repository count. Missing resource readings use placeholders. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard -->

On both surfaces, an order-valid response may supply readings for the same container generation. A late fallback cannot replace a sample from a later read and keeps values for fields it omits. <!-- @impl: web-ui/src/stores/session.ts::applyMetricsUpdate -->

Displayed metric rows show `...` for missing readings without a separate metrics notice. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard -->

After restarting the disposable session, check both cards for placeholders if the replacement is running before its first usable sample. If you miss that window, record the reset check as unobserved. Replacement samples may legitimately match earlier values. See [REQ-SESSION-008 AC6](../../sdd/spec/session-lifecycle.md#req-session-008-container-restart-preserves-r2-bucket). <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard -->

Without reloading either surface, a successful Stop leaves a stopped card with no shutdown label or metrics notice and restores normal selection. A successful Delete removes the card from both surfaces. [REQ-SESSION-043 AC5](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery). <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard -->

On a saved-but-unmerged fixture, check the Dashboard and switcher. The failure message replaces both metric rows and stays still even with motion enabled.

Check the full-width 44 px **RETRY** footer. It uses the action accent and the session title’s regular uppercase type without an icon. Confirm Retry does not resume the session.

For the non-display check, use an authorized fixture with a settled diagnostic confirmed in Cloudflare logs and verify the code appears on neither card. If the diagnostic cannot be confirmed, record non-display as unobserved.

Before Retry or Resume, open each **⋯** menu and verify **Delete** asks for confirmation that memory will not be consolidated ([REQ-SESSION-043](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery)). Retry must not open a terminal. Selecting the card resumes the saved workspace without restarting the old retry. Verify neither action is available during headless Retry or a managed update. Record the build and viewport or device.

At the narrowest Dashboard and dropdown card widths, verify that missing snapshots and model failures use the same **Memory consolidation failed** label and recovery actions.

## Lifecycle evidence boundaries

Session suite links identify actual covering methods, not complete hosted acceptance. Changed revisions require their own exact-head CI; predecessor receipts do not qualify them. Native termination, disconnection, real terminal/editor retention and physical-browser acceptance remain with the existing [deployment qualification owner](deployment.md), not a new gate or harness per requirement. Missing observations remain unverified.

| Evidence | Bounded claim |
|---|---|
| Public Create, repository and capacity suites | Supplied identity/role/tier inputs plus real D1 outcomes do not establish real authentication, process start, complete query budgets/primary consistency, every schema negative or every mutation/revision path. |
| Stop/KILL and retry suites | Platform/program lifetime, host and KV-backed D1 collaborators can be modeled even when the production coordinator runs. Replaced graceful teardown qualifies coordination, not the inner drain. Confirmation/retry/fencing models do not establish hosted native exit or caller-disconnection survival. |
| Hermes shutdown | Local Host and rclone fixtures exercise the save-to-merge boundary, model request serialization, and receipt-gated restore. Run the [card layout](#shutdown-card-layout-acceptance), [route](models-and-routing.md#shutdown-inference-route-acceptance), and [storage](vault.md#hermes-shutdown-storage-acceptance) procedures separately for hosted qualification. |
| Recovery suites | Real D1 incident/deadline/replay/accounting outcomes remain distinct from modeled reconstruction, native signalling, Timekeeper and host peers. They do not establish live PTY/process continuity or hosted billing. |
| Header countdown | Header predicates are tested independently of card tests. JSDOM/computed styles are not rendered-browser acceptance. |
| Navigation and retained workspaces | Layout/TerminalArea DOM/history and modeled mobile/desktop widths do not establish physical-browser behavior after Integration deployment. Store ownership flags do not prove actual terminal/editor identity, buffers, selection, tiling or scrollback retention. |
| Cutover and schema | The projection-index case checks the owner-led index after manually arranging pending state; it does not prove migration-default/singleton constraints. Actual pending-gate Create/Start rejection and completion-SQL replay are narrower than full additive deployment/idempotence/analytics-preservation qualification. |
| Storage after destroy | Public destroy/unavailable-fetch and late-metrics tests do not observe persistent R2 bytes across destruction/restart. Fixture file equality or HTTP success cannot replace that observation. |

These limits preserve the lifecycle requirements and their existing open qualification gaps. No source copy, passing subset or method definition promotes a requirement or supplies missing external evidence.

## Agent runtime qualification

These methods are not acceptance evidence. Record exact source/image/seed/mode and redacted outcomes; missing prerequisites remain blocked. Marked manual observations are not replaced by supplemental tests. Runtime, inference, protected access, state changes and publication need separate current authorization with existing disposable resources. Never replay uncertain operations or expose secrets. Static guidance review does not prove deterministic obedience or deployed behavior; CI/image/publication/deployment gates remain separately owned.

### Selected-agent image acceptance

[REQ-AGENT-001 AC2](../../sdd/spec/agents.md#req-agent-001-support-multiple-ai-coding-agents) is a request-boundary contract, separate from image acceptance. `CreateSessionBody` uses the supported-agent schema; existing session request fixtures assert 201 for all seven supported agent types and 400 for an unknown name and a number. Config enum inventory alone is not that evidence. <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002 AC2: POST /api/sessions accepts all seven valid agent types) --> <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002 AC2: POST /api/sessions rejects an invalid agentType with 400) --> <!-- @test: src/__tests__/routes/session-agent-type.test.ts (REQ-AGENT-002 AC2: POST /api/sessions rejects agentType as a number) --> These are inspected assertion bodies, not a test-run receipt.

For [REQ-AGENT-271 AC1](../../sdd/spec/agents.md#req-agent-271-pi-agent-image-prewarm), [REQ-OPS-039 AC6](../../sdd/spec/operations.md#req-ops-039-reduced-image-capability-preservation) and [AGENT-233 AC1/2](../../sdd/spec/agents.md#req-agent-233-agent-image-bake-exclusions-and-ide-inventory), compare existing same-candidate image records with and without selected Claude CLI. Record image digest and selection. Require dedicated Pi compile/Jiti preparation and skipped Codex/Copilot V8 baking. Selected Claude CLI startup succeeds; the omitted case does not require it. Both images verify native Pi IDE. The Claude-selected image verifies the official extension and its bundled CLI; the omitted case verifies an empty Claude inventory. Missing selection, warm or smoke records are unavailable. Do not rebuild or substitute another revision; package pins, extension caches and credentials remain unchanged.

### Agent packaged-runtime acceptance

Use an already-built exact candidate image and its existing image-construction, warm/replay and packaged-smoke records. CI/image construction/scanning/provenance/publication remain with CI/CD and deployment owners; no local build or new image test project is required by this procedure. Record real path/status/timestamp observations where named. Missing controlled-negative-build evidence remains unverified, and protected/live operations require separate approval.



| Contract | Action | Required observation |
|---|---|---|
| [REQ-AGENT-271](../../sdd/spec/agents.md#req-agent-271-pi-agent-image-prewarm): Hermes runtime follow-up, separate from AC5 | In authorized disposable Advanced Classic Code and Pi Web sessions on the exact candidate image, submit a distinct synthetic message per mode without priming. Look each up with `session_search`. For approved trace capture, set `JITI_DEBUG=1` before launch. | For each mode, pass search only if it returns that mode’s message. Separately, pass trace only if its normal worker reports baked-cache `[cache] [hit]` for `session-parser.ts` and `session-indexer.ts` with no misses. Mark missing traces unavailable; build replay cannot substitute. The stock Pi Web Host does not forward the trace. <!-- @impl: host/src/pi-web-services.ts::launch --> |
| [REQ-AGENT-220](../../sdd/spec/agents.md#req-agent-220-managed-questionnaire-preparation) | Using the complete candidate image, open the installed questionnaire, answer one item, leave another unanswered until its native five-minute deadline, and inspect the completed result. Do not run a second questionnaire or replay an answer. | The installed five-minute deadline retains completed answers/notes, defaults only unanswered items to authored option one and labels automatic answers. The managed result gives a verified automatic first choice the same authority as a user selection, recommended or not, without asking again. Manual-only gates and protected server grants still apply. |
| [REQ-AGENT-293](../../sdd/spec/agents.md#req-agent-293-managed-goal-alongside-todo-loop) AC2 | Read the exact candidate's Goal warm and replay records. Inspect an existing, separately authorized controlled build record with the installed Goal entrypoint's cache artifact missing or replaced; if no record exists, mark the negative case unavailable. | A fresh Pi process hits the baked cache for the installed transformed Goal entrypoint. The negative build rejects the missing path-correct Goal artifact before publication. |
| [REQ-AGENT-293](../../sdd/spec/agents.md#req-agent-293-managed-goal-alongside-todo-loop) AC1, AC5 / [REQ-AGENT-248](../../sdd/spec/agents.md#req-agent-248-managed-goal_wait-exclusion) | In a separately authorized disposable Pi session with no open Todo Loop tasks, check `/goal` and `/todoloop`, start a harmless Goal, observe the active footer, then pause it. Attempt exact capability activation of `goal_wait`. | Both commands work. One compact footer shows state, with accumulated duration while active and no duration while paused. Exact activation reports a policy denial and leaves the active set unchanged. |
| [REQ-AGENT-293](../../sdd/spec/agents.md#req-agent-293-managed-goal-alongside-todo-loop) AC6 | Manual case unavailable: no supported packaged procedure is established to issue progress and completion with the pre-resume ID, then with the current ID, in the resumed Goal’s owned run without completing it early. | Stale calls must leave the active Goal unchanged. Current-ID progress must be accepted without completing it; valid current-ID completion clears it. Do not count prepared-runtime checks as packaged evidence. |
| [REQ-AGENT-111](../../sdd/spec/agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions) AC2–3 | Read the exact image’s Todo Loop warm/replay logs. For the negative case, inspect an already authorized controlled build with the installed `src/index.ts` cache artifact omitted or replaced. | A fresh Pi process loads the managed entrypoint from the baked cache. The negative build fails before publication; file presence alone is not a cache hit. |
| [REQ-AGENT-111](../../sdd/spec/agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions) AC4–5 | In an authorized disposable Pi session, run `/todoloop resume`, then snapshot task contents and states before and after one eligible continuation, with no `todo` edits during the observation. Then clear the tasks explicitly and observe a comparable tool-free successful reply. | The open list permits continuation without task changes. The later, operator-cleared list does not request an automatic turn. |
| [REQ-AGENT-111](../../sdd/spec/agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions) AC6 | In Code and Vibe, use `/loop` for status, resume and pause. Cross-check with `/todoloop status`. | Both commands control the same loop without sending a model prompt. Pause suppresses continuation and resume restores eligibility. |
| [REQ-AGENT-302](../../sdd/spec/agents.md#req-agent-302-todo-loop-review-waits) AC2 | With an enabled loop and an open task, invoke `todo_loop_block` alone with a reason. Try `/loop resume`, then send a new user message that yields an eligible tool-free reply. | A standalone wait shows its reason once and ends the turn without another model reply. Repeat with a sibling tool call: the wait must be refused, without announcing success. Resume alone leaves the wait in place. The eligible reply after the new message triggers continuation with the task still open. |
| [REQ-AGENT-111](../../sdd/spec/agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions) AC7 | With open tasks, check `/todoloop` on a fresh session and again after reopening a session that previously enabled it. Try an eligible reply before and after `/todoloop resume`. Repeat in Code and Vibe. | Both sessions start paused. Only explicit resume permits another turn; the task list is unchanged. |
| [REQ-AGENT-013](../../sdd/spec/agents.md#req-agent-013-browser-shim-for-oauth-flows) | In an authorized disposable packaged terminal, invoke the documented browser shim/XDG entrypoint with a harmless URL; record nonzero status. Begin approved CLI authentication only until its plain-text PTY URL appears. Do not complete login, expose the full auth URL or launch a local GUI. | Both browser entrypoints fail nonzero; the approved CLI emits its authentication URL as PTY text rather than launching a browser. |
| [REQ-AGENT-017](../../sdd/spec/agents.md#req-agent-017-bubblewrap-sandbox-for-codex) | In the exact candidate image run command -v bwrap and bwrap --version without invoking a sandbox; compare the resolved path with Codex's documented upstream sandbox ownership. Binary availability does not establish privileged sandbox success. | bwrap resolves on packaged PATH and executes its version command; actual sandbox invocation remains upstream Codex's responsibility. |
| [REQ-AGENT-215](../../sdd/spec/agents.md#req-agent-215-managed-graphify-skill-ownership) | In the separately authorized candidate image inspect GRAPHIFY_NO_AUTO_REFRESH=1, record managed skill file identities, invoke an existing non-install Graphify command and compare bytes afterward. Do not use install/update/refresh or mutate a graph to prove managed skill ownership. | Candidate image defaults GRAPHIFY_NO_AUTO_REFRESH to 1 and the approved non-install command leaves every recorded managed skill byte unchanged. |
| [REQ-OPS-011](../../sdd/spec/agents.md#req-ops-011-container-base-image-is-debian-bookworm-slim) | Inspect existing exact-image construction/smoke evidence for Debian bookworm/glibc Node 26 identity, developer-tool execution and approved immutable source/platform manifests and mirror layers. Do not rebuild, switch mirrors, probe registries or publish. | Exact packaged runtime is Debian bookworm/glibc Node 26 with executable developer tools and approved immutable image sources. |
| [REQ-OPS-176](../../sdd/spec/agents.md#req-ops-176-browser-ide-image-toolchain-compatibility) | Compare the same image's Node 22.21.1 dependency guard and Node 26.15.0 tooling guards. Verify the packaged native Pi Chat probe on build-time Node 22, container `/usr/local/bin/node`, and code-server's bundled `/opt/code-server/lib/node` (`sidebarRuntime` in the smoke report). | Dependency installation and tooling use their distinct pins; all three probe invocations pass. The smoke does not launch the IDE extension host. |
| [REQ-OPS-002](../../sdd/spec/operations.md#req-ops-002-docker-image-build-vulnerability-scan-and-registry-push) AC6 / [REQ-OPS-042](../../sdd/spec/operations.md#req-ops-042-retained-container-image-provenance) | Compare the existing ordered construction, smoke, scan, push and digest-attestation records. For reuse, compare the retained image's digest and successful verification evidence. | Build, smoke and scan gate upload. Successful provenance attestation gates deployment; reuse independently verifies retained provenance and must meet the [exception cutoff check](ci-cd.md#image-acceptance-record-inspection). Upload alone is not qualification. |

Goal settings inspection establishes only the stored values. Use the [prepared Goal runtime tests](../../host/__tests__/pi-goal-review-control-patch.test.js) for dispatch and stall outcomes; the packaged smoke is not evidence of pacing or deadline enforcement.

### Startup and packaged-image record acceptance

For [SESSION-015](../../sdd/spec/session-lifecycle.md), [SESSION-246](../../sdd/spec/session-lifecycle.md#req-session-246-packaged-pi-extension-cache-construction), [IDE-010](../../sdd/spec/browser-ide.md#req-ide-010-pinned-ide-inventory-compatibility), and [IDE-059](../../sdd/spec/browser-ide.md#req-ide-059-pinned-ide-image-inventory), inspect existing candidate build artifacts and authorized startup/browser captures under [pipeline prerequisites](ci-cd.md#pipeline-record-inspection). Record source, attempt, image digest, inventory and generation. Reused images require producing-run provenance. Missing artifacts or negative cases are unavailable. Do not rebuild, rerun CI, change flags/cache, inject faults or deploy.

| Contract | Action and required outcome |
|---|---|
| SESSION-015 AC1–5 | Correlate listener, restore, configuration, and init records. Verify delayed init after successful restore allows degraded prewarm at 130 seconds, while failed required restore never admits a writer. Follow the [storage restore acceptance](storage-and-sync.md#req-stor-004-startup-restore-acceptance). |
| SESSION-015 AC6 | Use a retained Immutable or Exclusive startup record to distinguish verification failure from timeout. Confirm neither case admitted a workspace. A clone outcome or an open listener is not managed-policy verification. |
| SESSION-015 AC7 | Inspect the [packaged Code startup smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) for fresh Host Ready after answering the question, with no placeholder transcript before draft input. Record deployed browser observations separately. |
| SESSION-246 AC1–2 | Inspect producing-layer records for required local and managed package entries, a nonempty Jiti cache and fresh-process cache reuse. Native JavaScript entries require an import trace, not a Jiti artifact. Cached layers need provenance. Existing empty-cache or missing-extension cases must fail the build; absent failure records remain unavailable. |
| IDE-059 AC1–3 | Match `browser-ide-image-evidence`, packaged checks, installed manifests/version and pre-use process checks. Require native Pi, the pinned official Claude extension when selected (an empty Claude inventory otherwise), and an empty unsupported inventory. Verify pinned identities for packaged extensions, no staged VSIX and no prelaunch of either agent process. Missing process evidence remains unverified. |
| IDE-010 AC1–4 | Require compatible API floors for every extension, including Claude. Compare same-image host activation and existing browser captures for permission/account prompts and Pi proposal registration. Controlled collaborator checks or absent log lines alone cannot establish native/browser outcomes. |

For [SESSION-015 AC1–5](../../sdd/spec/session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition), observe the listener before restore completes, then configuration and autostart before init-complete and prewarm registration; the final flag alone is insufficient. Confirm retriable warming/1013 before registration. For delayed init, require a retained record of terminal admission after 130 seconds with `/health.initFlagObserved=false`, after successful required restore and applicable policy verification. Without that record, degraded-start evidence is unavailable. For failed or timed-out required restore, confirm no writer is admitted even after 130 seconds.

Image evidence does not certify deployed browser behavior, provider login or live inference.

<a id="specification-coverage"></a>
## Requirement and Source Map

| Runtime concern | Requirements | Source owner | Observable evidence |
|---|---|---|---|
| Image inventory | REQ-OPS-011, REQ-IDE-005/059 | Docker/manifests/image checks | Packaged identities/versions; runtime acceptance separate |
| D1 catalog/admission | REQ-SESSION-028/030/031 | migrations, session repository | Complete owner record, deployment completion admission |
| Startup/readiness | REQ-SESSION-015, Storage | entrypoint, host, lifecycle route | Init/port/workspace gates |
| Classic continuity | REQ-AGENT-211 | entrypoint, classic-session-state, classic-session-binding | Exact retained conversation on restart |
| Idle/observation | REQ-SESSION-004/005/013/020/034 | metrics/routes/host | Input timing and conditional D1 projection |
| Recovery ownership | REQ-SESSION-018/021/022/024/035 | policy/repository/coordinator | Generation-fenced uncertainty/exit; Planned integration not promoted |
| Finalization | REQ-OPS-010, REQ-SESSION-008/009/011/019/032 | lifecycle/entrypoint | Drain/audit/confirmed exit |
| IDE supervision | REQ-IDE-003/008 | entrypoint/host/package | Reaped generation before restart |
| Enterprise interception | REQ-ENTERPRISE-011 | Worker start composition | Interception precedes start |
| Managed persistence admission | REQ-ENTERPRISE-027/028/029 | lifecycle/DO/EgressController | Verified policy before start/signing; identity is not authority |

## Related Documentation

- [Architecture](architecture.md#container-do-container)
- [Terminal & IDE](terminal-and-ide.md)
- [API Reference](api-reference.md)
- [Storage & Sync](storage-and-sync.md)
- [Configuration](configuration.md#container-environment)
- [Security](security.md)
- [Vault and Memory](vault.md#memory-capture-system)
- [Preseed](preseed.md)
