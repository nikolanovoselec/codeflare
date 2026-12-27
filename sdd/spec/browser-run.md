# Browser Run Domain Specification

A real-browser capability for advanced-mode agents, backed by Cloudflare Browser Run. It has **two surfaces**, and both agents have **both**: a cheap one-shot **read** surface (clean Markdown / HTML / scrape over the Browser Run REST Quick Actions) and an **interactive** surface (navigate / click / screenshot / viewport over the `chrome-devtools-mcp` server pointed at the Browser Run CDP `/devtools` WebSocket). Claude Code reaches each as MCP servers (`chrome-devtools` + a `browser-run` MCP server); Pi reaches the read surface via a native wrapper extension and the interactive surface via `chrome-devtools` bridged through the managed `pi-mcp-adapter`. The result is per-agent parity: either agent can read a page cheaply or drive it interactively, including from a mobile viewport.

### Key Concepts

| Concept | Definition |
|---------|-----------|
| Browser Run | Cloudflare's remote headless-Chrome service. Two surfaces are used: the Chrome DevTools Protocol (CDP) `/devtools` WebSocket (for `chrome-devtools-mcp`, the interactive surface) and the REST "Quick Actions" (`/markdown`, `/content`, `/scrape`, the cheap one-shot read surface) |
| chrome-devtools-mcp | The MCP server that exposes the CDP-driven browser to an agent as tools (navigate / click / screenshot / snapshot / viewport). In Codeflare it is registered, only in Pro (advanced) session mode and only when a CF token + account are present, for BOTH agents pointed at the Browser Run CDP endpoint: for Claude Code in `~/.claude.json`, and for Pi in `~/.pi/agent/mcp-adapter.json` where `pi-mcp-adapter` bridges it in |
| Pi native Browser Run wrapper | A Pi extension (`preseed/agents/pi/extensions/browser-run.ts`) that registers native `browser_markdown` / `browser_content` / `browser_scrape` tools calling the Browser Run REST Quick Actions — the cheap one-shot read surface (mirrors how the first-party `graphify-native.ts` ships native `graphify_*` tools). It is a cost/context choice, not a limitation: Pi also has the interactive `chrome-devtools` surface |
| Claude `browser-run` MCP server | A small Claude-side MCP server (`preseed/agents/claude/browser-run-mcp/`, built into the image, registered in `~/.claude.json`) exposing the same `browser_markdown` / `browser_content` / `browser_scrape` REST Quick Actions — the Claude analog of Pi's native wrapper, giving Claude the cheap read surface |
| WebFetch Fallback | The role the read surface plays: when plain WebFetch is blocked (bot protection, login walls, redirect chains, JS-only pages), the agent retries through the real browser to load a public target |
| Browser Rendering Scope | The `Browser Rendering - Edit` Cloudflare API-token permission required for the deployment to drive Browser Run (both the CDP and REST surfaces) |

### Out of Scope

- **Scripted test-runner / fixed-assertion e2e** -- Browser Run is not a Playwright/Cypress replacement for deterministic, repeatable assertions; those stay in the CI suite. Agent-driven *semantic* e2e (drive the user's own deployed app and judge it against intent) IS in scope -- see [REQ-BROWSER-004](#req-browser-004-agent-semantic-e2e-via-browser-run).
- **In-browser code-execution sandbox** -- The browser loads public web targets only; it is not a sandbox for executing user or agent code.
- **Authenticated one-shot / private targets** -- One-shot fallback reads load public targets without imported authentication. Explicitly authorized interactive owner login to a public deployed site follows the normal site flow; private network targets remain excluded.
- **Cross-session browser profiles** -- No cookie jars or profiles are exported or retained across Codeflare sessions or lifecycle generations. Interactive continuity is bounded to the same authorized owner/session/generation and relevant Browser configuration, using the existing remote provider session reference and a twenty-minute inactivity window. This is not indefinite login or a replacement for website expiry/revocation. REST reads retain their separate six-minute whole-request deadline.
- **GitHub Copilot wiring** -- Browser Run for Copilot is deferred to a later iteration; this domain wires Claude Code and Pi only.

### Domain Dependencies

| Domain | Dependency |
|--------|-----------|
| Agents | Browser Run is wired per agent by native capability in Pro mode: Claude Code through `chrome-devtools-mcp`, Pi through a native extension (see [REQ-AGENT-005](agents.md#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers)). Each is seeded through the preseed manifest pipeline ([REQ-AGENT-006](agents.md#req-agent-006-preseed-configs-generated-from-single-source-of-truth)) |
| Setup | The `Browser Rendering - Edit` scope is included in the user-pasted Cloudflare token template (see [REQ-AGENT-010](agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token)) |

---

### REQ-BROWSER-001: Browser Run as a WebFetch Fallback (Claude Code via chrome-devtools-mcp)

**Intent:** When plain WebFetch is blocked, Claude Code must be able to fall back to a real browser to load public web content.

**Applies To:** User

**Acceptance Criteria:**

1. Claude registers Browser Run only in advanced mode with complete Cloudflare credentials; other modes remove recognizable generated registrations while preserving customized and unrelated servers. <!-- @impl: entrypoint.sh::remove_owned_browser_mcp_servers --> <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-BROWSER-001 AC1: ${mode} preserves customized same-name Claude registrations (${customization})) --> <!-- @manual -->
2. Claude's registered interactive browser targets Cloudflare Browser Run. <!-- @impl: entrypoint.sh::CDP_WS_ENDPOINT --> <!-- @manual -->
3. A `browser-run` skill is seeded (advanced mode) that positions the browser as a retry path for WebFetch failures caused by bot protection, login walls, redirect chains, or JS-only pages. <!-- @manual -->
4. Claude's one-shot Browser Run read tools accept only public HTTP(S) initial targets under [REQ-BROWSER-005](#req-browser-005-claude-browser-run-mcp-server-read-surface-parity) AC3. <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::initialTargetError --> <!-- @manual: Exercise one public one-shot read; verify private and credential-bearing initial targets are rejected. -->
5. Claude's interactive Browser Run acquisition uses a bounded twenty-minute inactivity window, independent of its six-minute MCP call budget. <!-- @impl: entrypoint.sh::CDP_WS_ENDPOINT --> <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-BROWSER-001 AC5: Claude gives browser continuity a bounded twenty-minute inactivity window) -->
6. Claude's interactive browser authenticates with the configured Browser Rendering credential. <!-- @impl: entrypoint.sh::CDP_WS_HEADERS --> <!-- @manual -->
7. Claude's interactive browser becomes available without downloading or resolving packages during session startup. <!-- @impl: entrypoint.sh::CDP_MCP_BIN --> <!-- @manual -->

**Constraints:**

- The skill is seeded through the preseed manifest pipeline ([REQ-AGENT-006](agents.md#req-agent-006-preseed-configs-generated-from-single-source-of-truth)); the MCP server itself is wired in `entrypoint.sh` only in advanced mode with a Cloudflare token; Standard sessions are unaffected.
- The token must carry the `Browser Rendering - Edit` scope ([REQ-BROWSER-002](#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template)).

**Priority:** P2

**Dependencies:** [REQ-AGENT-005](agents.md#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers), [REQ-BROWSER-002](#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template)

**Verification:** Automated: [entrypoint-browser-run-mcp](../../host/__tests__/entrypoint-browser-run-mcp.test.js); Manual: [Claude Browser Run observation](../../documentation/lanes/preseed.md#claude-browser-run-observation)

**Status:** Implemented

---

### REQ-BROWSER-002: Browser Rendering Scope in the Cloudflare Token Template

**Intent:** Driving Browser Run requires a Cloudflare API-token permission, so the user-pasted token template must request the `Browser Rendering - Edit` scope.

**Applies To:** User

**Acceptance Criteria:**

1. The Cloudflare token template adds the `Browser Rendering - Edit` scope. <!-- @impl: src/lib/oauth-scopes.ts::cloudflareScopeForTier --> <!-- @test: src/__tests__/lib/oauth-scopes.test.ts (AC1: the advanced Cloudflare token template grants Browser Rendering - Edit) -->
2. Adding `browser-rendering.write` does not displace any other capability — it is present in the advanced tier and absent from minimal. The full advanced-tier catalog membership is owned by [REQ-AGENT-079](agents.md#req-agent-079-advanced-cloudflare-oauth-tier-scope-catalog). <!-- @impl: src/lib/oauth-scopes.ts::cloudflareScopeForTier --> <!-- @test: src/__tests__/lib/oauth-scopes.test.ts (REQ-BROWSER-002: Browser Rendering scope in the Cloudflare token template) --> <!-- @test: src/__tests__/lib/oauth-scopes.test.ts (AC2: the addition is additive — every known core scope still present in advanced) -->

**Constraints:**

- The scope is added to the existing Cloudflare OAuth scope catalog (the advanced tier), following the established scope-string shape.
- The advanced catalog's full membership — including the granular-vs-combined Access choice — is owned by [REQ-AGENT-079](agents.md#req-agent-079-advanced-cloudflare-oauth-tier-scope-catalog); this REQ covers only the presence of `browser-rendering.write` within it.

**Priority:** P2

**Dependencies:** [REQ-AGENT-010](agents.md#req-agent-010-deploy-credential-storage-github-pat-cf-api-token), [REQ-AGENT-079](agents.md#req-agent-079-advanced-cloudflare-oauth-tier-scope-catalog)

**Verification:** Automated: [oauth-scopes.test.ts](../../src/__tests__/lib/oauth-scopes.test.ts)

**Status:** Implemented

---

### REQ-BROWSER-003: Pi Native Browser Run Wrapper

**Intent:** Pi needs a cheap one-shot read surface for Browser Run — clean Markdown / HTML / scrape without opening an interactive CDP session — exposed as native Pi tools. (This is a cost/context choice, not a limitation: Pi also has the interactive `chrome-devtools` surface, see [REQ-BROWSER-006](#req-browser-006-pi-interactive-browser-via-chrome-devtools-through-the-pi-mcp-adapter).)

**Applies To:** User

**Acceptance Criteria:**

1. A Pi extension registers native `browser_markdown`, `browser_content` and `browser_scrape` tools backed by the corresponding Cloudflare Browser Run REST Quick Actions. <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::executeBrowserAction --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (browser-run core twins are equivalent (REQ-BROWSER-003 ≡ REQ-BROWSER-005)) -->
2. The native Quick Action extension registers no tools unless both Cloudflare credentials are present, and is seeded only in Pro (advanced) mode. Cleanup of restored interactive MCP registrations is governed separately by [REQ-BROWSER-006](#req-browser-006-pi-interactive-browser-via-chrome-devtools-through-pi-mcp-adapter) AC4. <!-- @impl: preseed/agents/pi/extensions/browser-run.ts::default --> <!-- @manual -->
3. Before fetch, tools reject malformed, credential-bearing, non-HTTP(S), localhost, private, loopback, link-local, and unspecified literal targets. <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::initialTargetError --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (rejects %s before any Browser Run fetch) -->
4. Accepted output is capped. <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-003 AC1/AC4 / REQ-BROWSER-005 AC1: %s independently caps oversized output at 120000 characters) --> <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::truncate --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-003 AC4: caps an over-cap string at the limit and reports the dropped count) -->
5. HTTP Browser Run failures surface as tool errors. Formatting a missing scrape result in an otherwise successful response can throw past the public adapter. <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-003 AC5 / REQ-BROWSER-005 AC1: missing scrape result rejects through both actual adapters) --> <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::executeBrowserAction --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-003 AC5: an error surfaces as isError, not a throw) -->
6. A `browser-run` skill is seeded (advanced mode) positioning these tools in an explicit web-fetch decision tree as the cheap read step for JS-rendered or bot-blocked pages the agent only needs to READ. <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->

**Constraints:**

- The extension is a loose Pi extension auto-loaded from `~/.pi/agent/extensions/`, seeded through the preseed manifest pipeline ([REQ-AGENT-006](agents.md#req-agent-006-preseed-configs-generated-from-single-source-of-truth)) and baked into `src/lib/agent-seed.generated.ts`; it uses only the Pi-runtime-provided `typebox` import (no new container dependency).
- The initial-target guard does not cover redirects or DNS rebinding.
- The token must carry the `Browser Rendering - Edit` scope ([REQ-BROWSER-002](#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template)).

**Priority:** P2

**Dependencies:** [REQ-BROWSER-001](#req-browser-001-browser-run-as-a-webfetch-fallback-claude-code-via-chrome-devtools-mcp), [REQ-AGENT-007](agents.md#req-agent-007-multi-agent-adaptation-pipeline), [REQ-BROWSER-010](#req-browser-010-rest-request-lifecycle)

**Verification:** Automated: [browser-run core](../../src/__tests__/lib/browser-run-core.test.ts); Manual: [Browser read registration observation](../../documentation/lanes/preseed.md#browser-read-registration-observation)

**Status:** Implemented

---

### REQ-BROWSER-004: Agent Semantic e2e via Browser Run

**Intent:** An agent should be able to verify the team's own deployed app by judgment — navigate it in a real browser, observe what actually rendered, and decide whether it meets the acceptance criteria — as a complement to scripted CI e2e that catches the "renders but wrong" class of defect (visual regressions, broken responsive layout, behavior that passes a fixed assertion but is wrong) which selector assertions miss.

**Applies To:** User

**Acceptance Criteria:**

1. Advanced Claude seeds `browser-e2e`, which uses interactive `chrome-devtools` to verify the user's deployed app and returns an evidence-backed pass/fail verdict for each acceptance criterion. <!-- @manual -->
2. Advanced Pi seeds `browser-e2e` for full-flow navigate, click, screenshot and mobile-resize verification through its MCP proxy. Cheap native reads remain under [REQ-BROWSER-003](#req-browser-003-pi-native-browser-run-wrapper). <!-- @manual -->
3. Both skills restrict verification to the user's own authorized public deployment, not localhost or private hosts. <!-- @manual -->
4. Advanced sessions in both supported agents receive the skills for the interactive and cheap-read Browser Run surfaces in [REQ-BROWSER-001](#req-browser-001-browser-run-as-a-webfetch-fallback-claude-code-via-chrome-devtools-mcp), [REQ-BROWSER-003](#req-browser-003-pi-native-browser-run-wrapper), [REQ-BROWSER-005](#req-browser-005-claude-browser-run-mcp-server-read-surface-parity), and [REQ-BROWSER-006](#req-browser-006-pi-interactive-browser-via-chrome-devtools-through-the-pi-mcp-adapter). <!-- @impl: scripts/agent-seed-core.mjs::compileAgentSeed --> <!-- @manual -->
5. Both `browser-e2e` skills direct deterministic invariants to scripted CI rather than semantic verification. <!-- @impl: preseed/agents/claude/skills/browser-e2e/SKILL.md::How to use --> <!-- @manual -->
6. Separately authorized interactive Browser Run and deployed `browser-e2e` workflows may navigate, interact, evaluate page scripts and verify rendered behavior through the credential-gated surface. <!-- @impl: preseed/agents/claude/skills/browser-e2e/SKILL.md::How to use --> <!-- @impl: preseed/agents/pi/skills/browser-e2e/SKILL.md::How to use (interactive direct tools) --> <!-- @manual -->
7. Desktop checks start at a verified 1920×1080 viewport. Use smaller viewports only for explicit responsive checks, then restore the desktop size. <!-- @impl: preseed/agents/claude/skills/browser-e2e/SKILL.md::How to use --> <!-- @impl: preseed/agents/pi/skills/browser-e2e/SKILL.md::How to use (interactive direct tools) --> <!-- @manual: documentation/lanes/preseed.md#browser-semantic-observation -->

**Constraints:**

- Reuses the existing Browser Run wiring; the only new artifacts are the two skill files plus their manifest entries.
- Gated identically to the rest of Browser Run: advanced mode plus a Cloudflare token carrying the `Browser Rendering - Edit` scope ([REQ-BROWSER-002](#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template)).

**Priority:** P2

**Dependencies:** [REQ-BROWSER-001](#req-browser-001-browser-run-as-a-webfetch-fallback-claude-code-via-chrome-devtools-mcp), [REQ-BROWSER-003](#req-browser-003-pi-native-browser-run-wrapper), [REQ-BROWSER-005](#req-browser-005-claude-browser-run-mcp-server-read-surface-parity), [REQ-BROWSER-006](#req-browser-006-pi-interactive-browser-via-chrome-devtools-through-the-pi-mcp-adapter)

**Verification:** Manual: [Browser semantic observation](../../documentation/lanes/preseed.md#browser-semantic-observation)

**Status:** Implemented

---

### REQ-BROWSER-005: Claude browser-run MCP server (read-surface parity)

**Intent:** Claude has the same cheap one-shot, Readability-clean HTML-to-Markdown Browser Run read surface as native Pi, rather than being limited to accessibility snapshots and raw DOM.

**Applies To:** User

**Acceptance Criteria:**

1. Claude exposes the same Quick Actions, approximate 120k output cap, empty-render hint and wait strategies as Pi. Missing scrape results in an otherwise successful response can throw past either public adapter. <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-003 AC1/AC4 / REQ-BROWSER-005 AC1: %s independently caps oversized output at 120000 characters) --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-003 AC5 / REQ-BROWSER-005 AC1: missing scrape result rejects through both actual adapters) --> <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::TOOLS --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (browser-run core twins are equivalent (REQ-BROWSER-003 ≡ REQ-BROWSER-005)) -->
2. Built into the image and registered in Claude's managed MCP configuration only in Pro (advanced) mode with Cloudflare token and account identifier present; Standard/token-less sessions remain byte-identical, and both values are passed in the server's scoped environment. <!-- @impl: entrypoint.sh::BROWSER_RUN_MCP_CLAUDE --> <!-- @manual -->
3. Initial fetch rejects malformed, credential-bearing, non-HTTP(S), localhost, and private-address targets before network activity. <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::initialTargetError --> <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::executeBrowserAction --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (rejects %s before any Browser Run fetch) -->
4. The Claude `browser-run` skill positions this read surface (cheap, one-shot) ahead of the interactive `chrome-devtools` surface in its decision order. <!-- @manual -->

**Constraints:**

- The `@modelcontextprotocol/sdk` version is pinned (exact) in the server's `package.json` and shadow-pinned by the `browser-run-mcp` job in `bump-shadow-pins.yml` ([REQ-OPS-020](operations.md#req-ops-020-shadow-pin-version-bump-automation)).
- The token must carry the `Browser Rendering - Edit` scope ([REQ-BROWSER-002](#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template)).

**Priority:** P2

**Dependencies:** [REQ-BROWSER-001](#req-browser-001-browser-run-as-a-webfetch-fallback-claude-code-via-chrome-devtools-mcp), [REQ-BROWSER-002](#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template), [REQ-BROWSER-003](#req-browser-003-pi-native-browser-run-wrapper), [REQ-BROWSER-010](#req-browser-010-rest-request-lifecycle)

**Verification:** Automated: [browser-run core](../../src/__tests__/lib/browser-run-core.test.ts); Manual: [Browser read registration observation](../../documentation/lanes/preseed.md#browser-read-registration-observation)

**Status:** Implemented

---

<a id="req-browser-006-pi-interactive-browser-via-chrome-devtools-through-the-pi-mcp-adapter"></a>
<a id="req-browser-006-pi-interactive-browser-via-chrome-devtools-through-pi-mcp-extension"></a>

### REQ-BROWSER-006: Pi interactive browser via chrome-devtools through pi-mcp-adapter

**Intent:** Pi must have the same interactive browser surface as Claude (navigate / click / screenshot / viewport), not only the one-shot read tools. Pi consumes MCP servers via `pi-mcp-adapter`, so the same `chrome-devtools` server Claude uses is bridged into Pi — giving full parity.

**Applies To:** User

**Acceptance Criteria:**

1. Advanced Pi exposes the interactive browser only when a Browser Rendering credential and account ID are configured. <!-- @impl: entrypoint.sh::BROWSER_MCP_PI --> <!-- @manual -->
2. Pi connects `chrome-devtools` through the native `mcp` proxy, then uses live proxy definitions or activates exact discovered deferred tools through `capability`. <!-- @manual -->
3. The Pi `browser-run` and `browser-e2e` skills name the interactive `chrome-devtools` surface (navigate / click / screenshot / `resize_page`) alongside the native read tools, establishing parity with Claude. <!-- @manual -->
4. Standard mode and incomplete-credential deploys remove recognizable generated Pi browser registrations during preparation while preserving customized and unrelated servers; Pi's native read tools ([REQ-BROWSER-003](#req-browser-003-pi-native-browser-run-wrapper)) remain unchanged and gated. <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::preparePiMcpAdapterConfig --> <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-BROWSER-006 AC4/REQ-AGENT-217 AC6: ${mode} preserves normalized native Pi without stock or archives (${customization})) --> <!-- @manual -->
5. Newly bootstrapped and restored Cloudflare Browser Run Pi interactive acquisitions use a bounded twenty-minute inactivity window without changing preserved custom credentials, unrelated servers or non-Cloudflare endpoints; RPC calls retain six-minute budgets. <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-BROWSER-006 AC5: native browser continuity preserves credentials, custom settings and unrelated servers) --> <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-AGENT-217: compatible stock browser handoff preserves archived originals and adds unrelated servers) --> <!-- @impl: entrypoint.sh::CDP_WS_ENDPOINT --> <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-BROWSER-006 AC5: Pi separates twenty-minute browser inactivity from six-minute RPC requests) --> <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-BROWSER-006: native custom endpoints and unrelated credentials survive startup unchanged) -->
6. Pi's interactive tools control the same authenticated Browser Run browser surface as Claude. <!-- @impl: entrypoint.sh::BROWSER_MCP_PI --> <!-- @manual -->
7. Pi acquires an interactive browser on the first browser-dependent tool call. Status, capability discovery, or connecting the MCP transport can start the MCP process but do not acquire a browser. <!-- @impl: entrypoint.sh::BROWSER_MCP_PI --> <!-- @manual -->

**Notes:** MCP process startup is not browser acquisition. [Cold-discovery verification](../../documentation/lanes/preseed.md#cold-discovery-acquisition-observation) uses an isolated empty metadata cache and direct provider session observations, not cached tool listings alone.

**Constraints:**

- Same gate as the rest of Browser Run (advanced + a token carrying the `Browser Rendering - Edit` scope); the `chrome-devtools` server is the same Dockerfile-baked `chrome-devtools-mcp` binary Claude uses.
- Bootstrap uses `~/.pi/agent/mcp-adapter.json`; builtin MCP remains disabled and pi-mcp-adapter is the sole managed MCP lifecycle owner.
- Filename migration and managed regeneration belong to [REQ-AGENT-217](mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration).
- Subsequent timeout preparation follows AC5 and [REQ-BROWSER-009](#req-browser-009-mcp-and-chrome-sdk-timeout-profile).
- Customized server shapes, external routing and credentials remain preserved.
- Remote inactivity is separate from RPC and REST request deadlines.
- CI watching retains its separate fifteen-minute maximum under [REQ-AGENT-068](agents.md#req-agent-068-independent-pi-ci-monitoring).
- Managed activation requires compatible images, both integration deployments and seed validation; source staging neither reloads Pi nor mutates running sessions.
- Old `mcp-adapter.json` is not a managed retirement; guarded handoff preserves its displaced originals, including when both files exist.

**Priority:** P2

**Dependencies:** [REQ-BROWSER-001](#req-browser-001-browser-run-as-a-webfetch-fallback-claude-code-via-chrome-devtools-mcp), [REQ-BROWSER-003](#req-browser-003-pi-native-browser-run-wrapper), [REQ-AGENT-005](agents.md#req-agent-005-pro-mode-includes-additional-skills-rules-agents-and-mcp-servers), [REQ-BROWSER-009](#req-browser-009-mcp-and-chrome-sdk-timeout-profile)

**Verification:** Automated: [entrypoint-browser-run-mcp.test.js](../../host/__tests__/entrypoint-browser-run-mcp.test.js); Manual: [Pi interactive browser acceptance](../../documentation/lanes/preseed.md#pi-interactive-browser-acceptance)

**Status:** Implemented

---

### REQ-BROWSER-007: Enterprise admin-configured Browser Rendering token

**Intent:** An Enterprise administrator configures Browser Run credentials once for all sessions, independently of each user’s optional Cloudflare integration. Without a configured pair, Browser Run remains unavailable.

**Applies To:** System

**Acceptance Criteria:**

1. Enterprise setup accepts an admin-global Browser Rendering token and account ID. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: web-ui/src/__tests__/components/ConfigureStep.test.tsx (Browser Rendering token (enterprise admin-global)) -->
2. Configured at-rest encryption protects token storage; otherwise the accepted [AD32](../../documentation/decisions/README.md#ad32-encryption_key-is-optional) plaintext fallback applies. <!-- @impl: src/lib/kv-crypto.ts::encryptAndStore --> <!-- @test: src/__tests__/lib/kv-crypto.test.ts (encryptAndStore / REQ-SEC-006 AC7 (real updates always encrypt directly)) --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (REQ-BROWSER-007 AC1–3: saves and logically reads back a token after blank Save ($storage)) -->
3. Prefill reveals only token presence. <!-- @impl: src/routes/setup/handlers.ts::handlers --> <!-- @test: src/__tests__/routes/setup/handlers.test.ts (REQ-BROWSER-007: admin Browser Rendering token prefill (masked)) -->
4. Enterprise containers receive only non-secret Browser Rendering identity placeholders; the real token remains outside the container ([REQ-BROWSER-008](#req-browser-008-browser-rendering-token-interception-never-in-the-container)). <!-- @impl: src/lib/browser-render-token.ts::applyEnterpriseBrowserToken --> <!-- @impl: src/container/container-env.ts::buildEnvVars --> <!-- @test: src/__tests__/lib/browser-render-token.test.ts (REQ-BROWSER-008: enterprise + configured sets the PLACEHOLDER (never the real token) + admin account, preserves githubToken) -->
5. Without the Browser Rendering credential pair, startup exposes no managed Browser Run MCP servers or Pi native read tools and removes the browser skills. Advanced seed artifacts can exist before these runtime gates apply. <!-- @impl: entrypoint.sh::CDP_WS_ENDPOINT --> <!-- @impl: entrypoint.sh::remove_owned_browser_mcp_servers --> <!-- @impl: preseed/agents/pi/extensions/browser-run.ts::if (!token || !accountId) return --> <!-- @manual -->
6. A blank save preserves the existing Browser Rendering token. <!-- @impl: src/routes/setup/index.ts::app --> <!-- @test: src/__tests__/routes/admin-configuration-runs.test.ts (REQ-BROWSER-007 AC1–3: saves and logically reads back a token after blank Save ($storage)) -->

**Constraints:**

- The admin token is shared across all Enterprise users and must be scoped to `Browser Rendering - Edit` only ([REQ-BROWSER-002](#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template)); the wizard copy states this.
- Enterprise owner Cloudflare OAuth and its Settings visibility remain independent under [REQ-AGENT-064](agents.md#req-agent-064-connect-to-cloudflare-via-oauth) AC6.
- Routine Administration preserves this optional complete-pair behavior through [REQ-SETUP-017](setup.md#req-setup-017-mode-aware-administration-configuration-read); it adds no enable flag, delete workflow, or Worker-binding transport.

**Priority:** P2

**Dependencies:** [REQ-BROWSER-001](#req-browser-001-browser-run-as-a-webfetch-fallback-claude-code-via-chrome-devtools-mcp), [REQ-BROWSER-002](#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template), [REQ-GITHUB-001](github.md#req-github-001-github-token-capture-and-storage), [REQ-SETUP-006](setup.md#req-setup-006-setup-streams-progress-via-ndjson)

**Verification:** Automated: [setup/handlers.test.ts](../../src/__tests__/routes/setup/handlers.test.ts), [admin-configuration-runs.test.ts](../../src/__tests__/routes/admin-configuration-runs.test.ts), [kv-crypto.test.ts](../../src/__tests__/lib/kv-crypto.test.ts); Manual: [Browser read registration observation](../../documentation/lanes/preseed.md#browser-read-registration-observation)

**Status:** Implemented

---

### REQ-BROWSER-008: Browser Rendering token interception (never in the container)

**Intent:** Keep administrator Browser credentials outside containers and inject them only for managed requests on the configured Browser path. Caller-supplied Cloudflare credentials remain independent and retain ordinary egress policy.

**Applies To:** System

**Acceptance Criteria:**

1. The container receives the non-secret Cloudflare placeholder `'codeflare-enterprise'` only when an admin token is configured (otherwise absent and Browser Run unregistered per [REQ-BROWSER-007](#req-browser-007-enterprise-admin-configured-browser-rendering-token) AC5). The real token is read Worker-side and never written to container environment. <!-- @impl: src/lib/browser-render-token.ts::applyEnterpriseBrowserToken --> <!-- @impl: src/lib/browser-render-token.ts::getEnterpriseBrowserCreds --> <!-- @test: src/__tests__/lib/browser-render-token.test.ts (REQ-BROWSER-008: enterprise + configured sets the PLACEHOLDER (never the real token) + admin account, preserves githubToken) -->
2. Enterprise registers Cloudflare API transport ahead of the strict-egress catch-all, independently of Browser configuration and strict mode. <!-- @impl: src/container/container-interception.ts::browserRendering --> <!-- @test: src/__tests__/container/browser-interception.test.ts (REQ-BROWSER-008 AC2: registered Browser dispatch precedes strict catch-all with strict=%s) --> <!-- @test: src/__tests__/container/session-stop.test.ts (REQ-ENTERPRISE-016: Resume keeps dedicated handlers with strict catch-all failure %s) -->
3. Managed REST/CDP for the configured account's Browser Rendering namespace uses Worker-held administrator credentials only for absent/exact-placeholder authentication, through the strict Gateway binding when ON and directly when OFF; missing binding returns 503 EGRESS_UNAVAILABLE without fallback. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (managed REST preserves the request and wrapped Markdown response with strict=%s) --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (managed strict REST/CDP upgrade=$upgrade fails closed on $failure without identity fallback) --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (REQ-BROWSER-008: CloudflareBrowserInterceptor CDP WebSocket) --> <!-- @test: src/__tests__/container/browser-interception.test.ts (REQ-BROWSER-008 AC3: registered Markdown tool preserves Gateway result/refusal blocked=%s) -->
4. Managed Enterprise non-Browser APIs require a usable parent-bound owner grant, never administrator Browser credentials; strict mode additionally requires Gateway egress. Current-human Workers AI delegation remains separate ([REQ-ENTERPRISE-090](models-and-routing.md#req-enterprise-090-native-pi-forwarding-under-current-administration-permission)). <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (REQ-BROWSER-008: CloudflareBrowserInterceptor REST path) --> <!-- @test: src/__tests__/container/browser-interception.test.ts (REQ-AGENT-078/REQ-BROWSER-008: Enterprise $reason cannot fall back to admin credentials) -->
5. Managed Browser requests without configured administrator credentials fail closed with `401 BROWSER_NO_TOKEN` before any upstream call. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/container/browser-interception.test.ts (REQ-BROWSER-008 AC5: missing %s leaves Browser traffic without admin credentials) -->
6. Authorized caller-authenticated Cloudflare API traffic uses strict inspection when enabled, otherwise direct egress, independently of Browser configuration. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/container/browser-interception.test.ts (REQ-BROWSER-008/REQ-AGENT-078: caller identity through registered $mode transport) -->
7. Intercepted requests with malformed, incomplete, conflicting or wrong-mode Cloudflare credentials fail closed with `400 CF_CREDENTIALS_INVALID`. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @impl: src/lib/cloudflare-credentials.ts::classifyCloudflareCredentials --> <!-- @test: src/__tests__/cloudflare-browser-interceptor.test.ts (refuses malformed, incomplete, conflicting or wrong-mode caller auth: %j) -->

**Constraints:**

- Container placeholders become credentials only Worker-side; trusted accounts bind to session configuration, never requests.
- Tool registration and administrator-placeholder prerequisites remain unchanged; caller credentials never widen administrator scope.
- Native permissions and Operator restrictions govern every credential lane.
- Enterprise owner integration and administrator Browser Run retain distinct request ownership; missing owner grants never borrow administrator credentials ([REQ-AGENT-078](agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary)).
- Existing CDP clients retain fresh-socket bridging through the selected transport and the validated owned provider ID; no new Browser binding, proxy, heartbeat, profile store or client migration ([REQ-BROWSER-006](#req-browser-006-pi-interactive-browser-via-chrome-devtools-through-the-pi-mcp-adapter)).
- Gateway/API refusals remain unchanged and transport exceptions return bounded `502 BROWSER_FETCH_FAILED`, without direct or alternate-identity retry.
- Gateway enables eligible Browser API REST policy/AV/DLP, not remote Chrome network inspection, Markdown sanitization, prompt-injection prevention or WebSocket-frame DLP; authorized live compatibility/inspection evidence remains separate.
- Both namespace exclusions grant routing, not wider administrator authority ([REQ-ENTERPRISE-023](security.md#req-enterprise-023-strict-gateway-egress-controller-transport)).
- REST formats, output limits, six-minute deadlines and cancellation remain unchanged ([REQ-BROWSER-010](#req-browser-010-rest-request-lifecycle)).

**Priority:** P2

**Dependencies:** [REQ-BROWSER-007](#req-browser-007-enterprise-admin-configured-browser-rendering-token), [REQ-ENTERPRISE-004](models-and-routing.md#req-enterprise-004-outbound-interception-llm-routing-to-customer-ai-gateway)

**Verification:** Automated: [browser-render-token.test.ts](../../src/__tests__/lib/browser-render-token.test.ts), [browser-interception.test.ts](../../src/__tests__/container/browser-interception.test.ts), [cloudflare-browser-interceptor.test.ts](../../src/__tests__/cloudflare-browser-interceptor.test.ts), [browser-continuity.test.ts](../../src/__tests__/container/browser-continuity.test.ts)

**Status:** Implemented

---

Task #114 implementation candidate follows [RED CI40255590866](https://github.com/nikolanovoselec/codeflare/actions/runs/40255590866), which observed all 21 intended routing failures across the owning suites. Source now selects strict-aware REST/CDP transport; final exact-head GREEN, deployment, live compatibility and applicable AV/DLP evidence remain pending.

---

### REQ-BROWSER-009: MCP and Chrome SDK Timeout Profile

**Intent:** Interactive browser operations use a six-minute timeout profile without losing customized adapter configuration.

**Applies To:** User

**Acceptance Criteria:**

1. Pi's default MCP RPC request budget is six minutes after startup or managed load/reload. <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::settings.requestTimeoutMs = 360000 --> <!-- @impl: entrypoint.sh::configure_pi_mcp_adapter --> <!-- @test: host/__tests__/pi-mcp-adapter-config.test.js (REQ-BROWSER-009 AC1: fresh Pi load configures six-minute RPC requests without fabricating servers) -->
2. Existing Chrome-specific MCP RPC overrides are six minutes after startup or managed load/reload. <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::settings.requestTimeoutMs = 360000 --> <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-BROWSER-009 AC1/AC2/AC4: startup aligns Chrome RPC timeout while preserving native lifecycle and auth) --> <!-- @test: host/__tests__/pi-mcp-adapter-config.test.js (REQ-BROWSER-009 AC1/AC2/AC4/AC5/AC6: timeout preparation preserves custom auth and archives originals (regenerate=${regenerate})) -->
3. The shared image's Chrome SDK uses six-minute base operation/navigation defaults and a six-minute CDP protocol budget for the configured remote WebSocket connection. Native browser-launch safeguards, the opening handshake deadline and retry limits remain unchanged. <!-- @impl: scripts/patch-chrome-devtools-timeouts.mjs::DEFAULT_TIMEOUT = 360_000 --> <!-- @impl: scripts/patch-chrome-devtools-timeouts.mjs::connectOptions.protocolTimeout = 360_000 --> <!-- @test: host/__tests__/chrome-devtools-timeouts.test.js (REQ-BROWSER-009 AC3: reject obsolete Chrome SDKs and unreviewed bytes at the new timeout sites) --> <!-- @impl: Dockerfile::patch-chrome-devtools-timeouts.mjs --> <!-- @test: scripts/ci/chrome-devtools-timeouts.test.mjs (REQ-BROWSER-009 AC3: the real Chrome SDK applies six-minute page and remote protocol defaults) -->
4. Timeout preparation preserves custom credentials, supported native lifecycle choices and unrelated configuration. <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::prepareBrowserTimeouts --> <!-- @test: host/__tests__/pi-mcp-adapter-config.test.js (REQ-BROWSER-009 AC1/AC2/AC4/AC5/AC6: timeout preparation preserves custom auth and archives originals (regenerate=${regenerate})) --> <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-BROWSER-009 AC1/AC2/AC4: startup aligns Chrome RPC timeout while preserving native lifecycle and auth) -->
5. Timeout preparation archives transformed custom originals byte-for-byte before replacement. <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::preparePiMcpAdapterConfig --> <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::preserve --> <!-- @test: host/__tests__/pi-mcp-adapter-config.test.js (REQ-BROWSER-009 AC1/AC2/AC4/AC5/AC6: timeout preparation preserves custom auth and archives originals (regenerate=${regenerate})) --> <!-- @test: host/__tests__/pi-mcp-adapter-config.test.js (REQ-BROWSER-009 AC5: archive failure leaves ${mode} timeout configuration unchanged) -->
6. Managed Pi load/reload prepares the bounded twenty-minute provider inactivity window for recognized Cloudflare Browser Run interactive acquisitions, independently of request and navigation budgets. <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::registerMcpAdapterMigration --> <!-- @impl: preseed/agents/pi/extensions/00-mcp-adapter-config.ts::url.searchParams.set = "1200000" --> <!-- @test: host/__tests__/pi-mcp-adapter-config.test.js (REQ-BROWSER-009 AC1/AC2/AC4/AC5/AC6: timeout preparation preserves custom auth and archives originals (regenerate=${regenerate})) --> <!-- @test: host/__tests__/pi-mcp-adapter-config.test.js (REQ-BROWSER-009 AC6: timeout policy leaves unrelated endpoint routing unchanged (${endpoint})) -->

7. The generated Claude `chrome-devtools` and `browser-run` MCP entries each carry a six-minute `timeout` value. The generator leaves unrelated server timeout settings unchanged. <!-- @impl: entrypoint.sh::BROWSER_MCP_CLAUDE --> <!-- @impl: entrypoint.sh::BROWSER_RUN_MCP_CLAUDE --> <!-- @test: host/__tests__/entrypoint-browser-run-mcp.test.js (REQ-BROWSER-009 AC7: Claude browser MCP calls receive six minutes without changing unrelated servers) -->

**Constraints:**

- The Chrome SDK sends configured authorization on WebSocket upgrade without logging header values. <!-- @impl: Dockerfile::patch-chrome-devtools-timeouts.mjs --> <!-- @test: scripts/ci/chrome-devtools-timeouts.test.mjs (REQ-BROWSER-009 AC3: the real Chrome SDK applies six-minute page and remote protocol defaults) -->
- RPC budgets are per-call; native progress resets six-minute requests, supported elicitation pauses them, and no fixed total workflow deadline applies. <!-- @test: preseed/agents/pi/test/adapter-proxy.test.mjs (REQ-BROWSER-009: native request timeout resets on progress and cancellation reaches the real server) --> <!-- @test: preseed/agents/pi/test/adapter-proxy.test.mjs (REQ-BROWSER-009: configured six-minute call budget permits a response beyond thirty seconds) -->
- Claude overrides remain browser-scoped, preserving unrelated servers and native startup/teardown safeguards.
- Fresh Pi load creates timeout settings, never servers or credentials.
- [REQ-AGENT-217](mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration) owns filename migration/regeneration before timeout preparation.
- Customized shapes, external routing and credentials remain unchanged.
- Chrome emulation may multiply page waits, not the MCP budget.
- Short stabilization/teardown timers remain unchanged.
- Managed lazy connections idle-disconnect after ten minutes without health pings; active calls remain protected, independently of remote `keep_alive=1200000` and website authentication.
- Schema-supported 120000ms navigation guidance separates navigation, RPC, remote inactivity and owner authentication.
- Reconnection permits neither uncertain-mutation replay nor inferred owner authentication.
- Equal budgets cannot guarantee structured timeout reporting before transport expiry.
- Image transformation retains exact upstream version and original/prepared hash guards.

**Priority:** P2

**Dependencies:** [REQ-AGENT-217](mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration)

**Verification:** Automated: [entrypoint-browser-run-mcp.test.js](../../host/__tests__/entrypoint-browser-run-mcp.test.js), [pi-mcp-adapter-config.test.js](../../host/__tests__/pi-mcp-adapter-config.test.js), [Chrome profile guards](../../host/__tests__/chrome-devtools-timeouts.test.js), [chrome-devtools-timeouts.test.mjs](../../scripts/ci/chrome-devtools-timeouts.test.mjs), [adapter-proxy.test.mjs](../../preseed/agents/pi/test/adapter-proxy.test.mjs)

**Status:** Implemented

---

### REQ-BROWSER-010: REST Request Lifecycle

**Intent:** Both agents' one-shot Browser Run reads have bounded, independently cancellable request lifetimes.

**Applies To:** User

**Acceptance Criteria:**

1. Each REST Quick Action aborts at six minutes from request start with tool error `Browser Run /<action> timed out after 6 minutes`, including time spent fetching and consuming the response. <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::REQUEST_TIMEOUT_MS = 360_000 --> <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::REQUEST_TIMEOUT_MS = 360_000 --> <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::runQuickAction --> <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::runQuickAction --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-010 AC1: $tool $phase expires at six minutes) --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-010 AC1: %s deadline also applies without a caller signal) -->
2. Caller cancellation before deadline expiry aborts the in-flight REST request with tool error `aborted`. <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::runQuickAction --> <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::runQuickAction --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-010 AC2: earlier caller cancellation aborts the pending %s) -->
3. A pre-aborted caller receives tool error `aborted` without starting provider work. <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::runQuickAction --> <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::runQuickAction --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-010 AC3: pre-aborted caller is refused before provider work) -->
4. Successful completion clears the deadline without subsequently aborting the completed request. <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::runQuickAction --> <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::runQuickAction --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-010 AC4: successful request is not aborted by a later deadline) -->
5. One request's expiry does not cancel or change another request's outcome. <!-- @impl: preseed/agents/pi/extensions/browser-run-helpers.ts::runQuickAction --> <!-- @impl: preseed/agents/claude/browser-run-mcp/core.mjs::runQuickAction --> <!-- @test: src/__tests__/lib/browser-run-core.test.ts (REQ-BROWSER-010 AC5: expiry does not cancel another request or replace its caller cancellation) -->

**Constraints:**

- Applies to `browser_markdown`, `browser_content` and `browser_scrape` in both agent cores.
- Fetch and response consumption share one deadline; body consumption does not restart it.
- The deadline applies without a caller signal.
- Caller cancellation remains distinct from deadline expiry.
- Existing authentication, target validation, formatting and output limits remain unchanged.

**Priority:** P2

**Dependencies:** [REQ-BROWSER-002](#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template)

**Verification:** Automated: [browser-run-core.test.ts](../../src/__tests__/lib/browser-run-core.test.ts)

**Status:** Implemented

---

### REQ-BROWSER-011: Owner-bound interactive browser continuity

**Intent:** Reconnect an ordinary session to its existing browser without borrowing another owner's state or replaying uncertain creation.

**Applies To:** System

**Acceptance Criteria:**

1. Interactive connections lazily acquire one owned browser and reuse its exact ID across concurrent connections and same-generation reconstruction. <!-- @impl: src/container/container-browser.ts::ownedBrowser --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-001/006/008/009: lazy managed connections acquire once and reuse exact ID through required transport strict=%s) --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: concurrent interactive connections share acquisition and same-generation reconstruction retains identity) -->
2. References bind owner, session, generation and relevant authorization configuration; unrelated settings changes leave valid identity intact. <!-- @impl: src/container/container-browser.ts::ownedBrowser --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: changed %s authority cannot use retained browser or acquire a replacement) --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: unrelated settings saves do not invalidate identity) -->
3. Acquisition revalidates current authority after provider I/O before committing a usable provider reference. <!-- @impl: src/container/container-browser.ts::ownedBrowser --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: acquisition racing %s cannot commit a usable ID) -->
4. Uncertain acquisition never retries automatically, including after reconstruction. <!-- @impl: src/container/container-browser.ts::ownedBrowser --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: %s acquisition outcome is never automatically retried, including reconstruction) -->
5. Attachment failures retain the reference without asserting expiry; automatic reconnect does not replace browser state. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: attachment failure retains reference without inventing expiry or a replacement) -->
6. Only deliberate explicit creation replaces an owned reference; reconnect never implies that fresh creation or replay of uncertain browser mutations. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: documented explicit POST creates a fresh owned reference; automatic reconnect never resets it) -->

**Constraints:**

- Retain only opaque provider references and authority bindings, not cookies, profiles or credentials.
- Use the existing container authority and generation lifecycle; no separate browser service, heartbeat or account-wide recovery lookup.
- Strict acquisition and attachment obey [REQ-BROWSER-008](#req-browser-008-browser-rendering-token-interception-never-in-the-container); missing Gateway never permits direct fallback. <!-- @impl: src/container/container-browser.ts::ownedBrowser --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: missing strict EGRESS fails closed before acquisition with no direct fallback) -->
- Website authentication expiry remains authoritative; a new browser is not recovered login.

**Priority:** P2

**Dependencies:** [REQ-BROWSER-008](#req-browser-008-browser-rendering-token-interception-never-in-the-container), [REQ-BROWSER-009](#req-browser-009-mcp-and-chrome-sdk-timeout-profile)

**Verification:** Automated: [browser-continuity.test.ts](../../src/__tests__/container/browser-continuity.test.ts)

**Status:** Implemented

---

### REQ-BROWSER-012: Managed browser attachment authorization

**Intent:** Hand a browser connection only to its currently authorized owner, without widening shared administrator credentials.

**Applies To:** System

**Acceptance Criteria:**

1. Attachment revalidates authority and the exact reference after provider I/O; stale responses are refused and upgraded sockets closed before handoff. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-011: attachment racing %s refuses and closes the stale provider socket) -->
2. Managed foreign browser identifiers and account-wide enumeration cannot borrow administrator credentials. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: managed foreign IDs/listing cannot borrow admin credentials; caller-owned exact-ID lane is unchanged) -->
3. Caller-owned credentials retain their independent authorized transport lane. <!-- @impl: src/cloudflare-browser-interceptor.ts::CloudflareBrowserInterceptor --> <!-- @test: src/__tests__/container/browser-continuity.test.ts (REQ-BROWSER-008: managed foreign IDs/listing cannot borrow admin credentials; caller-owned exact-ID lane is unchanged) -->
4. An invocation-scoped Chrome DevTools MCP attachment requires one exact Browser Run session ID and the configured Browser Run account and credential. Missing or invalid inputs fail without launching Chrome DevTools; the launcher never falls back to generic acquisition. Existing transport authorization remains in force. <!-- @impl: scripts/browser-run-attach.mjs::buildBrowserRunAttach --> <!-- @test: host/__tests__/browser-run-attach.test.js (uses the named Browser Run session and never the generic acquire endpoint) --> <!-- @test: host/__tests__/browser-run-attach.test.js (rejects missing or ambiguous browser IDs and endpoint overrides before launch) --> <!-- @test: host/__tests__/browser-run-attach.test.js (requires the configured browser account and credential) -->

**Constraints:**

- Reuse existing reference and authority checks; no new lease, identity, provider lookup or mutation replay.
- Strict transport remains mandatory when enabled.

**Priority:** P2

**Dependencies:** [REQ-BROWSER-011](#req-browser-011-owner-bound-interactive-browser-continuity), [REQ-BROWSER-008](#req-browser-008-browser-rendering-token-interception-never-in-the-container)

**Verification:** Automated: [browser-continuity.test.ts](../../src/__tests__/container/browser-continuity.test.ts)

**Status:** Implemented

---

### REQ-BROWSER-013: Interactive browser selection

**Intent:** Isolate new browser tasks and preserve authorized continuity when a task depends on existing state.

**Applies To:** User

**Acceptance Criteria:**

1. New interactive tasks use a disposable isolated browser context. <!-- @impl: preseed/agents/claude/skills/browser-run/references/interactive.md::Interactive discovery and recovery --> <!-- @impl: preseed/agents/pi/skills/browser-run/references/interactive.md::Interactive preflight and recovery --> <!-- @manual: documentation/lanes/preseed.md#browser-semantic-observation -->
2. For continuity, look for the existing browser through an authorized discovery route. Reuse it only after verification. If essential continuity cannot be verified, report it unavailable without replacing the browser. <!-- @impl: preseed/agents/claude/skills/browser-run/references/reattach.md::Reattach to a specific Browser Run session --> <!-- @impl: preseed/agents/pi/skills/browser-run/references/reattach.md::Reattach to a specific Browser Run session --> <!-- @manual: documentation/lanes/preseed.md#browser-semantic-observation -->

**Constraints:** Never ask the user for a browser session ID. Fresh authorized login is separate from reconnecting and does not recover prior browser state.

**Priority:** P2

**Dependencies:** [REQ-BROWSER-004](#req-browser-004-agent-semantic-e2e-via-browser-run), [REQ-BROWSER-012](#req-browser-012-managed-browser-attachment-authorization)

**Verification:** Manual: [Browser semantic observation](../../documentation/lanes/preseed.md#browser-semantic-observation)

**Status:** Planned

---
