# Landing

Public enterprise marketing landing page (codeflare.ch), its mode-aware serving, and the demo-request contact pipeline.

**Domain owner:** Landing app (landing/), Worker root serving (src/index.ts), public routes (src/routes/public/)

### Key Concepts

| Concept | Definition |
|---------|-----------|
| Landing app | A prerendered Astro site built into `web-ui/dist/landing/` and served through the existing assets binding — no separate deployment |
| Public surface | The unauthenticated marketing surface, active only in SaaS and onboarding modes; default and enterprise deployments never expose it |
| Contact relay | Demo-request submissions are Turnstile-verified and relayed to admin users as email (Resend); message content is never persisted |

### Out of Scope

- **Pricing/tier display** -- the landing is enterprise-positioned; self-serve tiers belong to the SaaS instance's subscribe flow ([REQ-SETUP-009](setup.md#req-setup-009-subscribe-page-with-tier-selection)).
- **CRM integration** -- contact submissions go to admin email only; no external CRM systems.

### Domain Dependencies

| Domain | Dependency |
|--------|-----------|
| Setup | Turnstile keys provisioned by the setup wizard are reused for the contact form ([REQ-SETUP-002](setup.md#req-setup-002-setup-wizard-configures-domain-auth-r2-credentials-and-turnstile)) |
| Security | Rate limiting on public submissions ([REQ-SEC-007](security.md#req-sec-007-rate-limiting-infrastructure)); security headers on all landing documents |
| Authentication | Authenticated users at `/` bypass the landing and land in the app ([REQ-AUTH-008](authentication.md#req-auth-008-session-cookie-auto-refresh)) |

---

<a id="req-landing-001-mode-aware-public-landing-serving"></a>
### REQ-LANDING-001: Public landing content and interaction

**Intent:** Present the complete enterprise narrative with or without enhancements.

**Applies To:** User

**Acceptance Criteria:**

1. Present the ordered enterprise narrative with shared proof terminals, folded substations, orchestration, cost, Platform session and browser examples without agent names, governance, dogfood, FAQ and contact surfaces. <!-- @impl: landing/src/pages/index.astro::<main = <main id="top"> --> <!-- @test: landing/src/__tests__/index-page.test.ts (landing page composition (REQ-LANDING-001)) -->
2. Client enhancements animate terminal proofs, capability text, orchestration, reveals, and the page flare while preserving the complete server-rendered resting state and honoring reduced-motion preferences. Keep the fading vertical capability reel visible on phones and desktop. Stagger terminal starts without lengthening the hold for later prompts. <!-- @impl: landing/src/styles/global.css::hero-kicker-word --> <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (feature-terminals.ts (REQ-LANDING-001)) --> <!-- @test: landing/src/__tests__/scramble.script.test.ts (scramble.ts (REQ-LANDING-001)) --> <!-- @manual -->
3. At mobile, tablet, and desktop widths, peer and subordinate sections remain visually distinct without overlap, clipping, or hidden content. Preserve hero display text and animated media. <!-- @manual -->
4. Every visible navigation, trust, disclosure, contact, sign-in, and footer control reaches its intended destination by keyboard. In “In good company”, the transparent Vibeit mark links to `https://vibeit.now/` and shares the other marks’ size, grayscale treatment and full color on hover or keyboard focus. <!-- @impl: landing/src/components/Footer.astro::DOCS_URL --> <!-- @test: landing/src/__tests__/index-page.test.ts (links hosted access, enterprise ownership and public resources without JavaScript) --> <!-- @impl: landing/src/content/site.ts::TRUSTED --> <!-- @impl: landing/src/styles/global.css::.trusted-logo --> <!-- @test: landing/src/__tests__/index-page.test.ts (links the Vibeit mark to its site from In good company) --> <!-- @test: landing/src/__tests__/index-page.test.ts (grids, platform, nav, social proof, faq) --> <!-- @manual -->
5. Distinguish session isolation, gateway injection of managed credentials on supported routes, isolated evaluation and usage attribution. <!-- @impl: landing/src/content/site.ts::SECURITY --> <!-- @test: landing/src/__tests__/index-page.test.ts (distinguishes the managed credential boundary from execution and evaluation) -->
6. Outside hero display text, terminal panels and animated media, use three upright Inter roles: section title, subtitle and body/control. Hero descriptions use the subtitle role and hero links use the control role. <!-- @impl: landing/src/styles/onboarding.css::--page-title --> <!-- @manual -->
7. Use JetBrains Mono across all 14 terminal panels, with 0.875rem primary text at every width, including ledger amounts and both Pipeline views. Keep titles, metadata and status text consistent across panels. <!-- @impl: landing/src/styles/global.css::.terminal --> <!-- @test: landing/src/__tests__/index-page.test.ts (matches primary terminal text to the hero at %ipx) --> <!-- @manual -->

**Constraints:**

- Build landing assets after the web UI.
- Follow [REQ-LANDING-017](#req-landing-017-mode-aware-landing-dispatch) for eligibility and fallback.
- Name infrastructure and identity providers where necessary to explain deployment or access.
- Keep trust marks relationship-neutral.
- Link to public resources only.
- The landing footer’s Docs link opens the public documentation directly.
- The [Landing README](../../landing/README.md) owns composition and enhancement details.
- [Architecture](../../documentation/lanes/architecture.md#landing-composition-implementation) owns the system boundary.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [index-page](../../landing/src/__tests__/index-page.test.ts), [hero-switcher](../../landing/src/__tests__/hero-switcher.test.ts), [feature-terminals.script](../../landing/src/__tests__/feature-terminals.script.test.ts), [scramble.script](../../landing/src/__tests__/scramble.script.test.ts); Manual: [Responsive presentation](../../landing/README.md#landing-responsive-navigation-acceptance)

**Status:** Implemented

---

### REQ-LANDING-029: Hosted and Enterprise guidance

**Intent:** Help visitors distinguish hosted evaluation from a licensed deployment in their own account.

**Applies To:** User

**Acceptance Criteria:**

1. The hosted demo answer at `#try` explains the same approved GitHub account and in-session `/login` with a supported subscription or API key. Explain OpenAI eligibility, disabled customer Zero Trust controls and direct provider traffic separately from public analytics and contact handling. <!-- @impl: landing/src/content/site.ts::HOSTED --> <!-- @test: landing/src/__tests__/index-page.test.ts (links hosted access, enterprise ownership and public resources without JavaScript) --> <!-- @impl: landing/src/content/site.ts::FAQ_ITEMS --> <!-- @test: landing/src/__tests__/built-output.test.ts (answers product and access questions within the selected FAQ) --> <!-- @manual: landing/README.md#landing-responsive-navigation-acceptance -->
2. Keep license, private repository, Cloudflare account, policy and usage responsibilities at `#enterprise` in Cost. Explain supported deployment versus AWS or Azure, customer storage and provider routes in the FAQ. <!-- @impl: landing/src/content/site.ts::TENANCY --> <!-- @test: landing/src/__tests__/index-page.test.ts (links hosted access, enterprise ownership and public resources without JavaScript) --> <!-- @impl: landing/src/content/site.ts::FAQ_ITEMS --> <!-- @test: landing/src/__tests__/built-output.test.ts (answers product and access questions within the selected FAQ) --> <!-- @manual: landing/README.md#landing-responsive-navigation-acceptance -->
3. At `#docs`, link public source, guides, releases and the Cloudflare Connect talk. Distinguish illustrative examples from customer deployments and measured performance. <!-- @impl: landing/src/content/site.ts::RESOURCES --> <!-- @test: landing/src/__tests__/index-page.test.ts (links hosted access, enterprise ownership and public resources without JavaScript) --> <!-- @test: landing/src/__tests__/built-output.test.ts (answers product and access questions within the selected FAQ) --> <!-- @manual: landing/README.md#landing-responsive-navigation-acceptance -->
4. Explain Enterprise Zero Trust identity, entitlements, isolated sessions, managed credentials on supported routes, optional Strict Gateway Egress (off by default) and authorized MCP Portal access versus hosted availability. <!-- @impl: landing/src/content/site.ts::FAQ_ITEMS --> <!-- @test: landing/src/__tests__/built-output.test.ts (answers product and access questions within the selected FAQ) --> <!-- @manual: landing/README.md#landing-responsive-navigation-acceptance -->
5. Distinguish customer-managed AI Gateway routing, failover requiring a configured and available fallback, and optional Inference Mesh for private GPU or CPU inference alongside hosted providers. <!-- @impl: landing/src/content/site.ts::COST --> <!-- @impl: landing/src/content/site.ts::FAQ_ITEMS --> <!-- @test: landing/src/__tests__/built-output.test.ts (answers product and access questions within the selected FAQ) --> <!-- @manual: landing/README.md#landing-responsive-navigation-acceptance -->
6. Direct Enterprise license pricing inquiries to Contact. Distinguish illustrative costs from separate infrastructure and inference charges based on usage, provider rates and configuration. <!-- @impl: landing/src/content/site.ts::COST --> <!-- @impl: landing/src/content/site.ts::FAQ_ITEMS --> <!-- @test: landing/src/__tests__/built-output.test.ts (answers product and access questions within the selected FAQ) --> <!-- @manual: landing/README.md#landing-responsive-navigation-acceptance -->
7. Explain the saved conversation handover between Vibe and Code Mode in eligible Enterprise Pi Classic Terminal sessions, distinct from opening the same files in VS Code. <!-- @impl: landing/src/content/workspace.ts::WORKSPACE --> <!-- @impl: landing/src/content/site.ts::FAQ_ITEMS --> <!-- @test: landing/src/__tests__/built-output.test.ts (answers product and access questions within the selected FAQ) --> <!-- @manual: landing/README.md#landing-responsive-navigation-acceptance -->

**Constraints:**

- The single visible FAQ explains how the engineering engine differs from a coding assistant, from intent through tests, optional validation, independent review, CI and human release approval, and how separately authorized infrastructure rollouts use canaries, evidence and rollback.
- Keep the guidance available without JavaScript.
- Direct visits to `#try` and `#docs` must reveal the answer below the sticky header with or without JavaScript.
- Integrate it into existing sections and FAQ answers without a standalone promotional band or repeated navigation groups.

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-public-landing-content-and-interaction)

**Verification:** Manual: [Rendered guidance](../../landing/README.md#landing-responsive-navigation-acceptance)

**Status:** Implemented

---

### REQ-LANDING-022: Landing header

**Intent:** Keep navigation accessible and the brand recognizable as the viewport and motion preferences change.

**Applies To:** User

**Acceptance Criteria:**

1. Show Workspace, Delivery, Eval, Memory and Security shortcuts in page order at widths of 900px and above. Below 900px they are hidden; the linked sections and Sign in remain available. Controls shown at each width do not overlap or clip. <!-- @impl: landing/src/components/Header.astro::nav-links --> <!-- @impl: landing/src/styles/global.css::@media (min-width: 900px) --> <!-- @manual -->
2. The header square wipes diagonally from coral to blue and back over ten seconds without moving the wordmark. With reduced motion it stays coral. <!-- @impl: landing/src/styles/global.css::brand-wipe --> <!-- @manual -->
3. Keep the lowercase Inter wordmark still until hover or keyboard focus. Shuffle its letters once, restoring them from left to right. With reduced motion it stays still. <!-- @impl: landing/src/scripts/scramble.ts::data-wordmark --> <!-- @test: landing/src/__tests__/scramble.script.test.ts (shuffles the lowercase wordmark once on hover or keyboard focus) --> <!-- @test: landing/src/__tests__/scramble.script.test.ts (keeps the wordmark still under reduced motion) -->
4. At rest, visually align the lowercase Inter wordmark with the square and the visible sign-in label without shifting the button or its arrow vertically. <!-- @impl: landing/src/styles/global.css::.brand --> <!-- @impl: landing/src/styles/onboarding.css::body .site-nav --> <!-- @impl: landing/src/styles/global.css::nav-signin--matrix --> <!-- @manual -->

**Constraints:** The wordmark’s accessible name, link destination and layout remain unchanged.

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-public-landing-content-and-interaction)

**Verification:** Automated: [Wordmark](../../landing/src/__tests__/scramble.script.test.ts); Manual: [Responsive presentation](../../landing/README.md#landing-responsive-navigation-acceptance)

**Status:** Implemented

---

### REQ-LANDING-018: Delivery and Pipeline walkthrough

**Intent:** Show how task drift and review findings return work to execution before release.

**Applies To:** User

**Acceptance Criteria:**

1. Route reopened tasks and accepted findings back to execution with two arrows and matching 16px Reopen and Remediation icons. <!-- @impl: landing/src/components/Delivery.astro::cycles --> <!-- @test: landing/src/__tests__/delivery.test.ts (Agentic Delivery (REQ-LANDING-018)) -->
2. In the frameless graph, place Define and Release beside execution on desktop and above it on mobile. On phones start the short return at the Validator heading with 16px of straight line between arrowhead and bend. <!-- @manual -->
3. Highlight execution, validation, review and triage in coral in order, then follow the outer remediation path back to execution. Keep the entire diagram readable without motion. <!-- @manual -->
4. Omit the four-terminal recap. In Pipeline, show six review outcomes and live activity for three remaining agents as selectable views of one PR. Keep controls keyboard-accessible and expose both views without JavaScript. <!-- @impl: landing/src/components/ReviewBoard.astro::review-results --> <!-- @impl: landing/src/scripts/proof-views.ts::enhanceProofViews --> <!-- @test: landing/src/__tests__/index-page.test.ts (presents the review results and running agents in one pipeline frame) --> <!-- @test: landing/src/__tests__/index-page.test.ts (switches Pipeline in place by keyboard and pointer) -->
5. Distinguish optional Validator sampling from independent review in the agentic delivery lifecycle. <!-- @impl: landing/src/content/delivery.ts::validator --> <!-- @test: landing/src/__tests__/delivery.test.ts (distinguishes reopening a drifting task from advancing ready work in the optional Validator) -->
6. Repeat independent review after remediation until triage has no accepted fixes. <!-- @impl: landing/src/content/delivery.ts::triage --> <!-- @test: landing/src/__tests__/delivery.test.ts (routes accepted fixes through execution and a fresh review until triage is clear) -->
7. Show passing CI and human approval as prerequisites for delivery. <!-- @impl: landing/src/content/delivery.ts::release --> <!-- @test: landing/src/__tests__/delivery.test.ts (reads from Define through execution and review to Release with CI and approval before delivery) -->

**Constraints:**

- Keep the graph legible without scripting.
- Align Agentic Delivery with the left gutter shared by Workspace and Evaluation.

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-public-landing-content-and-interaction)

**Verification:** Automated: [delivery](../../landing/src/__tests__/delivery.test.ts), [index-page](../../landing/src/__tests__/index-page.test.ts); Manual: [Responsive presentation](../../landing/README.md#landing-responsive-navigation-acceptance)

**Status:** Implemented

---

### REQ-LANDING-019: Workspace gallery

**Intent:** Let visitors inspect the workspace at their own pace on a phone or desktop.

**Applies To:** User

**Acceptance Criteria:**

1. Navigate Anatomy, Dashboard, Vibe Mode, Code Mode, VS Code, Tasks & Graph, Guided Tours and Mobile in order with buttons or keyboard, never by swipe. Put Mobile first at widths up to 750px. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (moves between shots by button and keyboard, wrapping without losing focus) --> <!-- @test: landing/src/__tests__/workspace.test.ts (reaches each phone without swiping and keeps the opener across a resize) --> <!-- @manual -->
2. Click or tap either side, or press Enter, to enlarge at 50/50 or the last manually chosen split. Keep playback, pause and keyboard controls. Enlarge only the selected phone. Closing restores opener focus. <!-- @test: landing/src/__tests__/workspace.test.ts (opens either side centered and remembers the enlarged split on narrow layout %s) --> <!-- @test: landing/src/__tests__/workspace.test.ts (enlarges the selected view and restores its link on close) --> <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (opens each phone at the shared split and restores focus) --> <!-- @test: landing/src/__tests__/workspace.test.ts (keeps every landscape replay moving at either enlarged split endpoint) -->
3. On portrait phones briefly dim each landscape screenshot on first view. Center steady white ROTATE over PHONE in uppercase JetBrains Mono. Run the headline scramble once from coral to blue, then immediately fade out. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (shuffles only PHONE once on a visible portrait phone and clears the hint) --> <!-- @manual -->
4. Split whole Anatomy callouts across one collapsed workspace without a notification tray. Match terminal text size. Trace each label to its control alongside inactive guides, including Events and Attach File. Never clip a label or its connector. <!-- @test: landing/src/__tests__/workspace.test.ts (shows whole Anatomy callouts as the split moves across their labels) --> <!-- @test: landing/src/__tests__/workspace.test.ts (guides Anatomy through the labels over a populated prompt) --> <!-- @manual -->
5. Start at 50/50 on every screen size when the page opens or returns from browser history. Preserve the chosen split across views, enlargement, tab switches and resizing during the visit. <!-- @test: landing/src/__tests__/workspace.test.ts (centers the split on page load and history restoration with narrow layout %s) --> Adjust it by dragging, arrows or Home/End. Hold playback during native text selection without changing the split, zoom or view. <!-- @test: landing/src/__tests__/workspace.test.ts (keeps typed text selectable without triggering a reveal, zoom or swipe) --> <!-- @impl: landing/src/scripts/workspace-demo.ts::comparisons --> <!-- @test: landing/src/__tests__/workspace.test.ts (shares a manual split across modes without timed movement or automatic navigation) --> <!-- @manual -->
6. Serve fingerprinted previews matching size and density, with sharp 3× stills. Defer alternate themes until visible. Animate both replays only while active and visible. Pause their clocks offscreen or in background tabs. Reduced motion keeps static posters and manual comparison. <!-- @test: landing/src/__tests__/workspace.test.ts (animates both text sessions only in view and preserves visible playback time) --> <!-- @test: landing/src/__tests__/workspace.test.ts (keeps manual posters usable with reduced motion) --> <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (offers matching smaller sources for each theme without replacing full-size links) --> <!-- @test: landing/src/__tests__/workspace.test.ts (loads one matching blue alternative per active shot, never for inactive phone siblings) -->
7. Without JavaScript, each view retains a caption describing capabilities rather than projects (one shared caption for Mobile) and direct full-size links for every shot, including both posters for each demo and Guided Tours. <!-- @impl: landing/src/components/Workspace.astro::shot --> <!-- @test: landing/src/__tests__/workspace.test.ts (offers every captioned full-size view without scripting) -->

**Constraints:**

- Skip the rotation hint for portrait shots, zoom and reduced motion.
- With JavaScript on narrow screens, each phone’s subtitle describes capabilities rather than projects, starting with Dashboard session management, switching running sessions and choosing Vibe or Code Mode on the first phone. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (steps through each phone by keyboard under one Mobile selection) -->
- Guided Tours compares two full-frame 3840 × 2400 lossless captures (1280 × 800 at 3×). <!-- @test: landing/src/__tests__/workspace.test.ts (links both full-frame Guided Tours with descriptive captions without scripting) --> <!-- @manual: landing/README.md#landing-responsive-navigation-acceptance -->
- Coral shows “Manage a session” at the Dashboard’s vertical three-dot menu. <!-- @manual: landing/README.md#manual-browser-acceptance -->
- Blue shows “Open VS Code” in a populated Vibe Mode session. <!-- @manual: landing/README.md#manual-browser-acceptance -->
- During inline and enlarged playback, advance both sequences through seven consecutive stations at two seconds per station, without moving the split. <!-- @impl: landing/src/components/TourReplay.astro::data-station --> <!-- @impl: landing/src/scripts/workspace-demo.ts::animateSession --> <!-- @test: landing/src/__tests__/workspace.test.ts (advances both Guided Tours every two seconds without moving the split) -->

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-public-landing-content-and-interaction)

**Verification:** Automated: [workspace](../../landing/src/__tests__/workspace.test.ts); Manual: [Responsive presentation](../../landing/README.md#landing-responsive-navigation-acceptance)

**Status:** Implemented

---

### REQ-LANDING-023: Gallery playback and controls

**Intent:** Give visitors time to inspect each view and keep their place during playback.

**Applies To:** User

**Acceptance Criteria:**

1. Underline only the selected view in coral, including during keyboard focus. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (keeps the selected view on horizontal swipes in either direction) --> <!-- @manual -->
2. Use a plain Anatomy caption with enlargement on the photograph instead of separate appearance and zoom buttons. <!-- @impl: landing/src/components/Workspace.astro::figcaption --> <!-- @test: landing/src/__tests__/workspace.test.ts (offers a plain Anatomy caption and static zoom with reduced motion) -->
3. At widths up to 750px, show Chat, Tasks and Storage Browser in sequence. Put captions, progress and pause/resume below the image without a segmented selector. Start all three phones together when grouped. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (gives each phone a full cycle and reading pause before Anatomy) --> <!-- @test: landing/src/__tests__/workspace.test.ts (steps through each phone by keyboard under one Mobile selection) --> <!-- @manual -->
4. Share one visitor-controlled diagonal across views, including grouped phones. Manual desktop exploration suspends advancement. Touch gestures keep progress running. Tapping either side opens the comparison without selecting a theme. Animate only in view. <!-- @impl: landing/src/components/WorkspaceStory.astro::scene --> <!-- @test: landing/src/__tests__/workspace.test.ts (runs only the visible workspace story and pauses it on demand) --> <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (shares a manual diagonal across the three phones and holds the selected view) --> <!-- @manual --> <!-- @test: landing/src/__tests__/workspace.test.ts (keeps automatic timing after a phone divider gesture and an ignored swipe) -->
5. Unless paused or held, cycle in navigation order every 22 visible seconds (14 for Guided Tours, 26 for Dashboard, 38 for Code Mode or whenever the third phone appears). Fade out before automatic changes and fade in incoming views unless motion is reduced. <!-- @test: landing/src/__tests__/workspace.test.ts (fades in both selected and automatically advanced views unless motion is reduced) --> <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (shares a manual diagonal across the three phones and holds the selected view) --> <!-- @test: landing/src/__tests__/workspace.test.ts (gives each phone a full cycle and reading pause before Anatomy) --> <!-- @manual --> <!-- @test: landing/src/__tests__/workspace.test.ts (plays the full gallery in navigation order and wraps with phone layout %s) -->
6. When playback replaces a focused photograph, keep focus on the incoming photograph without scrolling or taking focus from other controls. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (keeps focus on the incoming photo only when a timed change hides the focused link) --> <!-- @manual -->
7. While enlarged, keep the frame, gallery and underlying page stationary, including during wheel and touch scrolling. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (cancels stale advances on navigation, visibility changes and zoom) --> <!-- @manual -->

**Constraints:**

- Keep navigation manual with reduced motion.
- Do not advance while paused, offscreen, in a hidden tab or while enlarged.

**Priority:** P1

**Dependencies:** [REQ-LANDING-019](#req-landing-019-workspace-gallery)

**Verification:** Automated: [workspace](../../landing/src/__tests__/workspace.test.ts); Manual: [Responsive presentation](../../landing/README.md#landing-responsive-navigation-acceptance)

**Status:** Implemented

---

### REQ-LANDING-026: Comparison and presentation

**Intent:** Keep the same controls and legible content as visitors reveal or enlarge a workspace.

**Applies To:** User

**Acceptance Criteria:**

1. Horizontal drags anywhere on a shot move the split by the distance dragged, including in zoom. Preserve direct grip positioning, taps, vertical scrolling and cancellation. <!-- @test: landing/src/__tests__/workspace.test.ts (moves the divider by swipe distance anywhere on a shot without navigating or opening zoom) --> <!-- @test: landing/src/__tests__/workspace.test.ts (separates touch drag and cancellation from tap, swipe and zoom) --> <!-- @impl: landing/src/scripts/workspace-demo.ts::comparisons -->
2. Keep the sole coral Close button above the top-right of the full enlarged image. Both the image and focused Close must fit together without dialog scrolling in short viewports with enlarged text. <!-- @manual -->
3. Use one desktop header grid with native icon sizes across Anatomy, Vibe, Code, Tasks and Dashboard, grouping Dashboard’s Profile, Operators and Settings without session-only gaps. Show navigation selection or touch and the native directional accent sweep on mode labels. <!-- @test: landing/src/__tests__/workspace.test.ts (shows native session tools on all desktop headers and only dashboard actions outside sessions) --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
4. Both Anatomy editors start empty on each loop. Type distinct prompts from the first character at the normal draft pace, from the same fixed top-left inset regardless of divider position. Hold the completed text through the remaining labels. <!-- @test: landing/src/__tests__/workspace.test.ts (types both Anatomy prompts from empty on every loop and holds them through the labels) --> <!-- @impl: landing/src/components/WorkspaceStory.astro::anatomy-editor --> <!-- @impl: landing/src/scripts/workspace-demo.ts::typePrompts -->
5. Scale coral Intel One Mono and larger blue Atkinson Hyperlegible chat with the replay. Use JetBrains Mono for terminals. Match draft and reply typography within each theme, including VS Code and Tasks. <!-- @test: landing/src/__tests__/workspace.test.ts (renders both speakers as text in each active conversation theme) --> <!-- @impl: landing/src/components/Workspace.astro::replay-vibe-coral --> <!-- @impl: landing/src/components/Workspace.astro::replay-vibe-blue --> <!-- @manual: landing/README.md#gallery-speakers-and-submissions -->
6. Use each phone theme’s chat type for the session title, Chat and Files tabs, drafts and both speakers, including behind Tasks and Storage. <!-- @test: landing/src/__tests__/workspace.test.ts (renders both speakers as text in each active conversation theme) --> <!-- @impl: landing/src/components/WorkspaceStory.astro::mobile --> <!-- @manual: landing/README.md#gallery-speakers-and-submissions --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
7. Keep Reasoning beside the model. Center the four native Tasks, Validator, Loop and Goal controls separately on wide Vibe shots. <!-- @manual: landing/README.md#manual-browser-acceptance --> <!-- @test: landing/src/__tests__/workspace.test.ts (shows all four workflow controls in each Vibe toolbar) -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-LANDING-019](#req-landing-019-workspace-gallery)

**Verification:** Automated: [workspace](../../landing/src/__tests__/workspace.test.ts); Manual: [Gallery acceptance](../../landing/README.md#manual-browser-acceptance), [Speakers and submissions](../../landing/README.md#gallery-speakers-and-submissions)

**Status:** Implemented

---

### REQ-LANDING-032: Code Mode terminal tab

**Intent:** Let visitors recognize the active Pi terminal across screen sizes and themes.

**Applies To:** User

**Acceptance Criteria:**

1. In both Code Mode themes on desktop and the third phone, show the Pi icon and lowercase monospace `pi` on an active tab with an accent underline and adjacent plus. Use a compact tab on the phone. <!-- @impl: landing/src/components/TerminalTabs.astro::pi-tabs --> <!-- @test: landing/src/__tests__/workspace.test.ts (shows native session tools on all desktop headers and only dashboard actions outside sessions) --> <!-- @test: landing/src/__tests__/workspace.test.ts (shows context usage, model and session status as mobile terminal text in both themes) --> <!-- @manual: landing/README.md#manual-browser-acceptance -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-LANDING-026](#req-landing-026-comparison-and-presentation)

**Verification:** Manual: [Gallery acceptance](../../landing/README.md#manual-browser-acceptance)

**Status:** Implemented

---

### REQ-LANDING-031: Mobile chat layout

**Intent:** Keep the conversation and prompt easy to read as visitors compare the two phone themes.

**Applies To:** User

**Acceptance Criteria:**

1. Match insets and line spacing across themes. <!-- @impl: landing/src/components/WorkspaceStory.astro::mobile --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
2. Size user messages to their lines. <!-- @impl: landing/src/components/WorkspaceStory.astro::phone-history --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
3. Keep the entire prompt outline visible throughout typing and Send. <!-- @impl: landing/src/components/WorkspaceStory.astro::phone-editor --> <!-- @manual: landing/README.md#manual-browser-acceptance -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-LANDING-026](#req-landing-026-comparison-and-presentation)

**Verification:** Manual: [Gallery acceptance](../../landing/README.md#manual-browser-acceptance), [Speakers and submissions](../../landing/README.md#gallery-speakers-and-submissions)

**Status:** Implemented

---

### REQ-LANDING-027: Conversation and terminal playback

**Intent:** Show how typed requests become work in progress without replaying raster frame sequences.

**Applies To:** User

**Acceptance Criteria:**

1. Render distinct Vibe and Code session excerpts as browser text with continuous motion and smooth scrolling. Begin with user input; preserve both Vibe themes’ prior exchanges and the Code diff and HTTP output on opening and reset. <!-- @test: landing/src/__tests__/workspace.test.ts (retains the prior conversation and command output through every session reset) --> <!-- @test: landing/src/__tests__/workspace.test.ts (starts with a populated user request and finishes typing it before the reply) --> <!-- @impl: landing/src/components/SessionReplay.astro::prompt --> <!-- @impl: landing/src/scripts/workspace-demo.ts::animateSession -->
2. Use different typing and streaming cadences with reading holds. Continue each conversation in its own surface into the next action through the cut. <!-- @test: landing/src/__tests__/workspace.test.ts (continues every conversation in both themes during the last second) --> <!-- @test: landing/src/__tests__/workspace.test.ts (paces long and short requests alike and continues the IDE reply into the next request) --> <!-- @impl: landing/src/scripts/workspace-demo.ts::typingBeats -->
3. Finish both Vibe explanations by 12 seconds: a beginner’s landing page and waitlist launch, and public API discovery via sitemap, OpenAPI and optional llms.txt. Grow history rails only with visible text. <!-- @test: landing/src/__tests__/workspace.test.ts (finishes both Vibe explanations before starting the requested work) --> <!-- @test: landing/src/__tests__/workspace.test.ts (does not allocate history rows for future Vibe steps or empty responses) --> <!-- @impl: landing/src/components/SessionReplay.astro::tour --> <!-- @impl: landing/src/scripts/workspace-demo.ts::typePrompts --> <!-- @impl: landing/src/components/WorkspaceStory.astro::phone-history --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
4. Keep both terminal prompts visible as output scrolls. On desktop and mobile, animate the Working spinner in a fixed cell on the top prompt border beside its label, with the elapsed clock below. <!-- @test: landing/src/__tests__/workspace.test.ts (keeps a prompt available under both terminals while output changes) --> <!-- @test: landing/src/__tests__/workspace.test.ts (keeps Working on the terminal border separate from drafts and elapsed time) --> <!-- @impl: landing/src/components/TerminalBorder.astro::border-status --> <!-- @manual: landing/README.md#manual-browser-acceptance --> <!-- @impl: landing/src/scripts/workspace-demo.ts::typePrompts -->
5. On desktop coral, type the full delivery request from the first character on opening and reset. Push to develop and finish announcing review before showing agents. <!-- @test: landing/src/__tests__/workspace.test.ts (retains the prior conversation and command output through every session reset) --> <!-- @test: landing/src/__tests__/workspace.test.ts (animates both text sessions only in view and preserves visible playback time) --> <!-- @impl: landing/src/components/SessionReplay.astro::sendAt --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
6. On blue investigate HTTP behavior. Reveal each table row and its borders together. <!-- @manual: landing/README.md#manual-browser-acceptance -->
7. Keep desktop coral reviewers and spinners in fixed rows above the prompt, with only running agents counted in the status line. Hold results for 1.5 seconds, then show joint triage above the remediation edit through the cut. <!-- @test: landing/src/__tests__/workspace.test.ts (animates both text sessions only in view and preserves visible playback time) --> <!-- @test: landing/src/__tests__/workspace.test.ts (publishes the failed Host check in joint triage before beginning remediation) --> <!-- @impl: landing/src/components/SessionReplay.astro::jobs --> <!-- @impl: landing/src/content/review-jobs.ts::counts --> <!-- @impl: landing/src/components/SessionReplay.astro::triage --> <!-- @manual: landing/README.md#manual-browser-acceptance -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-LANDING-019](#req-landing-019-workspace-gallery)

**Verification:** Automated: [workspace](../../landing/src/__tests__/workspace.test.ts); Manual: [Gallery acceptance](../../landing/README.md#manual-browser-acceptance), [Speakers and submissions](../../landing/README.md#gallery-speakers-and-submissions)

**Status:** Implemented

---

### REQ-LANDING-030: Gallery prompt submission

**Intent:** Let viewers read each request before it moves into the conversation and the next response begins.

**Applies To:** User

**Acceptance Criteria:**

1. Type each request in its own composer at 10–14 characters per second, including while the agent streams. <!-- @impl: landing/src/scripts/workspace-demo.ts::typingBeats --> <!-- @test: landing/src/__tests__/workspace.test.ts (paces long and short requests alike and continues the IDE reply into the next request) --> <!-- @test: landing/src/__tests__/workspace.test.ts (drafts into the composer before submitting the same request to each history) -->
2. Hold the completed draft with a blinking caret for 1.5 seconds before Send, or through the remaining Anatomy labels. <!-- @impl: landing/src/scripts/workspace-demo.ts::typePrompts --> <!-- @impl: landing/src/components/Workspace.astro::data-blink --> <!-- @test: landing/src/__tests__/workspace.test.ts (drafts into the composer before submitting the same request to each history) --> <!-- @manual: landing/README.md#gallery-speakers-and-submissions -->
3. On Send, transfer the draft from the composer to the full conversation’s right edge without showing the submitted message earlier. <!-- @impl: landing/src/scripts/workspace-demo.ts::typePrompts --> <!-- @impl: landing/src/components/SessionReplay.astro::sent --> <!-- @impl: landing/src/components/WorkspaceStory.astro::question --> <!-- @test: landing/src/__tests__/workspace.test.ts (drafts into the composer before submitting the same request to each history) --> <!-- @manual: landing/README.md#gallery-speakers-and-submissions -->
4. Start the reply or tool action 0.8–1.2 seconds after Send. <!-- @impl: landing/src/scripts/workspace-demo.ts::typePrompts --> <!-- @impl: landing/src/components/SessionReplay.astro::data-stream --> <!-- @test: landing/src/__tests__/workspace.test.ts (does not allocate history rows for future Vibe steps or empty responses) --> <!-- @manual: landing/README.md#gallery-speakers-and-submissions -->
5. In both themes of Vibe Mode, mobile Chat and Tasks, append new turns below earlier replies, keeping history at the top until it fills the space above the controls and scrolling only the overflow. <!-- @impl: landing/src/components/SessionReplay.astro::messages --> <!-- @impl: landing/src/components/WorkspaceStory.astro::phone-history --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
6. Open mobile Chat with a prior exchange and four connected control labels, then clear the labels and lines before typing. On coral, first show a dashboard tap into the running Inference Mesh session and type the prompt from its first character. <!-- @impl: landing/src/components/MobileDashboard.astro::mobile-dashboard --> <!-- @test: landing/src/__tests__/workspace.test.ts (clears the mobile control guide before showing the draft and restores it only on reset) --> <!-- @test: landing/src/__tests__/workspace.test.ts (retains the prior conversation and command output through every session reset) --> <!-- @impl: landing/src/components/WorkspaceStory.astro::phone-history --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
7. Continue coral Chat’s read-only Inference Mesh request in Tasks with an illustrative fleet diagnosis: compare GPU-03’s WARP route with GPU-02’s to explain the router timeout despite GPU-03’s recent heartbeat and healthy local runtime. <!-- @test: landing/src/__tests__/workspace.test.ts (follows Inference Mesh from Chat to fleet checks alongside the VMware pilot and separate checkout review) --> <!-- @impl: landing/src/components/WorkspaceStory.astro::fleetChecks --> <!-- @manual: landing/README.md#manual-browser-acceptance -->

**Constraints:** None.

**Priority:** P1

**Dependencies:** [REQ-LANDING-019](#req-landing-019-workspace-gallery)

**Verification:** Automated: [workspace](../../landing/src/__tests__/workspace.test.ts); Manual: [Speakers and submissions](../../landing/README.md#gallery-speakers-and-submissions), [Gallery acceptance](../../landing/README.md#manual-browser-acceptance)

**Status:** Implemented

---

### REQ-LANDING-028: Task and session stories

**Intent:** Follow checkout and infrastructure work through Tasks and the Dashboard.

**Applies To:** User

**Acceptance Criteria:**

1. Anchor the native task popup above Tasks. Show open count and blockers as tasks arrive. Use pause for pending or blocked, play for in progress and check for completed rows after open work. <!-- @manual: landing/README.md#manual-browser-acceptance -->
2. Contrast coral checkout concurrency with blue VMware migration planning from chat through the dependency preview. <!-- @test: landing/src/__tests__/workspace.test.ts (separates checkout concurrency from a VMware migration to EC2) --> <!-- @impl: landing/src/components/WorkspaceStory.astro::tasks -->
3. Highlight the current mode in the blue Dashboard switcher. Scroll to the native GitHub and Storage browsers only in Code Mode, showing repository metadata, toolbars and root folders. <!-- @test: landing/src/__tests__/workspace.test.ts (shows session actions and previews workspace modes and settings on blue) --> <!-- @impl: landing/src/components/DashboardTour.astro::browsers -->
4. Return to Vibe on blue, scroll the native Settings drawer from Appearance to Session Defaults and reopen the active checkout session. <!-- @test: landing/src/__tests__/workspace.test.ts (opens the checkout session from Dashboard and shows both concurrency prerequisites) --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
5. Only coral opens the session menu and demonstrates Stop and memory consolidation without making a request. <!-- @test: landing/src/__tests__/workspace.test.ts (shows memory consolidation after Stop on coral only) --> <!-- @impl: landing/src/components/DashboardTour.astro::actions -->
6. Keep one uninterrupted Tasks composer border across both drafts. <!-- @test: landing/src/__tests__/workspace.test.ts (uses the same Tasks composer for the opening and follow-up drafts) --> <!-- @impl: landing/src/components/WorkspaceStory.astro::task-editor --> <!-- @manual: landing/README.md#desktop-tasks-replay -->
7. Retain the dependency reply through the follow-up, scrolling only overflow above the composer until reset. <!-- @test: landing/src/__tests__/workspace.test.ts (retains the five dependencies through the Tasks follow-up until reset) --> <!-- @impl: landing/src/components/WorkspaceStory.astro::task-history --> <!-- @manual: landing/README.md#desktop-tasks-replay -->

**Constraints:**

- Match mobile headers across the distinct chat, tasks, files and Code Mode views. <!-- @manual: landing/README.md#manual-browser-acceptance -->
- Match Storage, Tasks and Sessions to the application’s 90% surface, opaque controls, heading, padding, shade and motion throughout playback. <!-- @impl: landing/src/components/WorkspaceOverlay.astro::sheet --> <!-- @impl: landing/src/scripts/workspace-demo.ts::animateSession --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
- Keep Storage’s top border continuous through both corners, including during entry. <!-- @impl: landing/src/components/WorkspaceOverlay.astro::sheet --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
- Show each running mobile reviewer’s model and activity in the tree, with only active reviewers counted in the status line. <!-- @impl: landing/src/components/MobileReview.astro::agents --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
- Dismiss Tasks before the next mobile draft. <!-- @impl: landing/src/components/WorkspaceStory.astro::WorkspaceOverlay --> <!-- @manual: landing/README.md#manual-browser-acceptance -->

**Priority:** P1

**Dependencies:** [REQ-LANDING-019](#req-landing-019-workspace-gallery)

**Verification:** Automated: [workspace](../../landing/src/__tests__/workspace.test.ts); Manual: [Desktop Tasks replay](../../landing/README.md#desktop-tasks-replay), [Gallery acceptance](../../landing/README.md#manual-browser-acceptance)

**Status:** Implemented

---

### REQ-LANDING-035: Mobile terminal replay

**Intent:** Follow checkout reviews into remediation or plan a VMware rollback from the phone terminal.

**Applies To:** User

**Acceptance Criteria:**

1. From Storage, tap between two running coral sessions (Vibe to Code) for parallel checkout reviews or enter the blue VMware EC2 pilot directly. Keep spinners fixed above the prompt as rows collapse. Hold both checks for 1.5 seconds. <!-- @test: landing/src/__tests__/workspace.test.ts (switches from checkout files to a mobile Code review with agents above the prompt) --> <!-- @impl: landing/src/components/MobileReview.astro::reviews --> <!-- @impl: landing/src/components/MobileReview.astro::advice --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
2. Use full-width mobile terminal turns without a scrollbar gutter. Keep context usage, model and session status in the live terminal grid. Animate Working and its clock with playback. <!-- @test: landing/src/__tests__/workspace.test.ts (shows context usage, model and session status as mobile terminal text in both themes) --> <!-- @test: landing/src/__tests__/workspace.test.ts (advances both live mobile terminal clocks and freezes them on pause) --> <!-- @impl: landing/src/components/MobileReview.astro::phone-code --> <!-- @impl: landing/src/scripts/workspace-demo.ts::typePrompts -->
3. Keep both checkout findings and their decisions visible above the first remediation edit and test command until reset. <!-- @test: landing/src/__tests__/workspace.test.ts (keeps checkout triage above the first mobile remediation edit through the cut) --> <!-- @impl: landing/src/components/MobileReview.astro::triage --> <!-- @manual: landing/README.md#manual-browser-acceptance -->

**Constraints:**

- Match mobile headers across the distinct chat, tasks, files and Code Mode views. <!-- @manual: landing/README.md#manual-browser-acceptance -->
- Match Storage, Tasks and Sessions to the application’s 90% surface, opaque controls, heading, padding, shade and motion throughout playback. <!-- @impl: landing/src/components/WorkspaceOverlay.astro::sheet --> <!-- @impl: landing/src/scripts/workspace-demo.ts::animateSession --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
- Keep Storage’s top border continuous through both corners, including during entry. <!-- @impl: landing/src/components/WorkspaceOverlay.astro::sheet --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
- Show each running mobile reviewer’s model and activity in the tree, with only active reviewers counted in the status line. <!-- @impl: landing/src/components/MobileReview.astro::agents --> <!-- @manual: landing/README.md#manual-browser-acceptance -->
- Dismiss Tasks before the next mobile draft. <!-- @impl: landing/src/components/WorkspaceStory.astro::WorkspaceOverlay --> <!-- @manual: landing/README.md#manual-browser-acceptance -->

**Priority:** P1

**Dependencies:** [REQ-LANDING-019](#req-landing-019-workspace-gallery), [REQ-LANDING-028](#req-landing-028-task-and-session-stories)

**Verification:** Automated: [workspace](../../landing/src/__tests__/workspace.test.ts); Manual: [Gallery acceptance](../../landing/README.md#manual-browser-acceptance)

**Status:** Implemented

---

### REQ-LANDING-021: Evaluation and Memory examples

**Intent:** Show how a task is corrected and how an earlier engineering decision informs later work.

**Applies To:** User

**Acceptance Criteria:**

1. Show Prompt, Context, Loop, Graph and Eval. Distinguish isolated, optional task validation against locked intent from implementation review. Show reopening, correction and acceptance in order, even without motion. <!-- @impl: landing/src/components/Evaluation.astro::EVALUATION --> <!-- @test: landing/src/__tests__/evaluation.test.ts (Evaluation (REQ-LANDING-021)) -->
2. Show short-, medium- and long-term memory after evaluation. Show how automatic recall, consolidation and a knowledge graph help the agent apply an earlier engineering decision to new work. Explain why the prior approach failed without describing session modes. Keep the complete example available without motion. <!-- @impl: landing/src/components/Memory.astro::MEMORY --> <!-- @test: landing/src/__tests__/memory.test.ts (Memory Engineering (REQ-LANDING-021)) -->
3. Replay visible Eval and Memory examples in order at 1.15 seconds per row with a four-second end hold, suspending when hidden or offscreen. <!-- @impl: landing/src/scripts/examples.ts::watchExample --> <!-- @test: landing/src/__tests__/evaluation.test.ts (Repeatable examples (REQ-LANDING-021)) -->

**Constraints:** Keep both examples complete without scripting or motion.

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-public-landing-content-and-interaction)

**Verification:** Automated: [evaluation](../../landing/src/__tests__/evaluation.test.ts), [memory](../../landing/src/__tests__/memory.test.ts)

**Status:** Implemented

---

### REQ-LANDING-017: Mode-aware landing dispatch

**Intent:** Eligible anonymous requests get the prerendered marketing page without changing authenticated or default-mode entry.

**Applies To:** User

**Acceptance Criteria:**

1. In SaaS mode, an unauthenticated root-page request serves the prerendered landing app. <!-- @impl: src/index.ts::default --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-001: serves the static landing at / in SaaS mode (unauthenticated)) -->
2. An unauthenticated GET `/` in onboarding mode is served the same landing app. <!-- @impl: src/index.ts::default --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-001: serves the static landing at / when onboarding mode is active (unauthenticated)) -->
3. In default mode, root-page navigation redirects to the application entry and never serves the landing. <!-- @impl: src/index.ts::default --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-001: keeps redirecting / to /app in default mode (no landing)) -->
4. In SaaS mode, authenticated root-page requests redirect active users to `/app/` and pending or blocked users to `/app/subscribe`. <!-- @impl: src/index.ts::default --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-017 AC4: signed-in SaaS $state user redirects GET / to $destination without landing assets) -->

**Constraints:**

- Authenticated onboarding visitors go to `/app/`; unauthenticated sign-in routes directly to the provider chooser.
- If landing assets are absent, fall back to the legacy app; landing assets receive the root document's security headers.

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-public-landing-content-and-interaction)

**Verification:** Automated: [index.test.ts](../../src/__tests__/index.test.ts)

**Status:** Implemented

---

### REQ-LANDING-009: Decorative flare failure fallback

**Intent:** The landing's decorative flare retires cleanly when a browser can no longer render it reliably, leaving the complete marketing surface readable on its stable CSS background.

**Applies To:** User

**Acceptance Criteria:**

1. Backgrounding on a coarse-pointer device retires the flare permanently. <!-- @impl: landing/src/scripts/splash.ts::initFlareFluid --> <!-- @test: landing/src/__tests__/splash.script.test.ts (retires the decorative canvas when a touch page is backgrounded) -->
2. Losing WebGL context retires the flare on any device and leaves the dark CSS page surface visible. <!-- @impl: landing/src/scripts/splash.ts::initFlareFluid --> <!-- @impl: landing/src/styles/global.css::html --> <!-- @test: landing/src/__tests__/splash.script.test.ts (falls back to the stable dark CSS background when the WebGL context is lost) -->

3. The landing flare uses the shared draw spacing in [REQ-MOB-018 AC4](terminal.md#req-mob-018-decorative-webgl-retirement-on-mobile-background-and-context-loss). <!-- @impl: landing/src/lib/splash-cursor-logic.ts::createSplashFrameLoop --> <!-- @test: web-ui/src/__tests__/lib/splash-frame-loop.test.ts (bounds draws at %i Hz, stops after idle, and wakes on new input) -->
4. The landing flare clears and stops after two seconds of idle time. Pointer activity or ambient touch scrolling resumes it. <!-- @impl: landing/src/lib/splash-cursor-logic.ts::createSplashFrameLoop --> <!-- @impl: landing/src/scripts/splash.ts::initFlareFluid --> <!-- @test: web-ui/src/__tests__/lib/splash-frame-loop.test.ts (bounds draws at %i Hz, stops after idle, and wakes on new input) --> <!-- @test: landing/src/__tests__/splash.script.test.ts (drives the touch flare on ambient scroll) -->
5. The first click after an idle resize follows [REQ-MOB-018 AC6](terminal.md#req-mob-018-decorative-webgl-retirement-on-mobile-background-and-context-loss). <!-- @impl: landing/src/lib/splash-cursor-logic.ts::createSplashSimulation --> <!-- @test: web-ui/src/__tests__/lib/splash-frame-loop.test.ts (places the first splat under the pointer after an idle resize) --> <!-- @test: web-ui/src/__tests__/lib/splash-lib-sync.test.ts (splash-cursor vendored library stays in sync between web-ui and landing (DEAD-001)) -->
6. A fine-pointer landing flare stays paused while hidden, including at startup, and resumes when visible. <!-- @impl: landing/src/scripts/splash.ts::initFlareFluid --> <!-- @test: landing/src/__tests__/splash.script.test.ts (pauses a fine-pointer flare when hidden and resumes it on return) --> <!-- @test: landing/src/__tests__/splash.script.test.ts (starts a hidden fine-pointer flare paused and resumes when first shown) -->

**Constraints:**

- The flare is decorative and does not request context restoration after retirement.

**Priority:** P2

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving)

**Verification:** Automated: [splash.script.test.ts](../../landing/src/__tests__/splash.script.test.ts), [Shared timing](../../web-ui/src/__tests__/lib/splash-frame-loop.test.ts), [Vendor parity](../../web-ui/src/__tests__/lib/splash-lib-sync.test.ts)

**Status:** Implemented

---

### REQ-LANDING-002: Demo-request contact pipeline

**Intent:** Enterprise prospects submit demo requests from the landing page through an abuse-protected endpoint that relays to the operators without storing personal data, keeping the landing's privacy promise ("not stored") literally true.

**Applies To:** User

**Acceptance Criteria:**

1. Public contact submissions validate name (1-100), email, company (optional, ≤200), topic from the shared declared enum, and message (10-4000); invalid input is rejected with 400. <!-- @test: src/__tests__/routes/public-contact.test.ts (REQ-LANDING-002 AC1: accepts $edge and relays the submitted fields) --> <!-- @test: src/__tests__/routes/public-contact.test.ts (REQ-LANDING-002 AC1: rejects $edge without delivering email) --> <!-- @impl: src/routes/public/index.ts::ContactRequestSchema --> <!-- @impl: src/lib/contact-topics.ts::CONTACT_TOPICS --> <!-- @test: src/__tests__/routes/public-contact.test.ts (Public contact route (REQ-LANDING-002)) -->
2. The endpoint is available when SaaS mode or onboarding mode is active and returns 404 otherwise; the waitlist endpoint stays onboarding-only. <!-- @impl: src/routes/public/index.ts::app --> <!-- @impl: src/routes/public/index.ts::requireOnboardingMode --> <!-- @test: src/__tests__/routes/public-contact.test.ts (Public contact route (REQ-LANDING-002)) --> <!-- @manual -->
3. Submissions require a passing Turnstile verification. An unsuccessful verdict returns a CAPTCHA validation error; a verifier transport or decoding failure still blocks delivery but is not a validation verdict. <!-- @test: src/__tests__/routes/public-contact.test.ts (REQ-LANDING-002 AC3: Turnstile %s blocks delivery without a CAPTCHA verdict) --> <!-- @impl: src/routes/public/index.ts::requireVerifiedSubmission --> <!-- @impl: src/lib/turnstile.ts::verifyTurnstileToken --> <!-- @test: src/__tests__/routes/public-contact.test.ts (rejects failed Turnstile verification with a CAPTCHA error) -->
4. Accepted submissions are relayed as email to all admin users with reply-to set to the submitter, and every user-controlled field is HTML-escaped before rendering into the email body. <!-- @impl: src/routes/public/index.ts::requireVerifiedSubmission --> <!-- @impl: src/routes/public/index.ts::app --> <!-- @impl: src/routes/public/index.ts::sendNotificationEmail --> <!-- @test: src/__tests__/routes/public-contact.test.ts (Public contact route (REQ-LANDING-002)) --> <!-- @manual -->
5. The contact path persists only rate-limit bookkeeping, never submission content. <!-- @impl: src/routes/public/index.ts::app --> <!-- @manual -->
6. Public contact-configuration reads expose the Turnstile site key under the same mode gate for the landing form widget. <!-- @test: src/__tests__/routes/public-contact.test.ts (REQ-LANDING-002 AC6: onboarding contact-config exposes only the public site key) --> <!-- @impl: src/routes/public/index.ts::app --> <!-- @test: src/__tests__/routes/public-contact.test.ts (returns the Turnstile site key in SaaS mode) -->
7. Accepted-contact and verification-failure application logs omit submitter email (including masked email), name, company, topic and message. <!-- @impl: src/routes/public/index.ts::app --> <!-- @test: src/__tests__/routes/public-contact.test.ts (REQ-LANDING-002 AC5: contact logs omit personal data on verification success=%s) --> <!-- @manual -->

**Constraints:**

- Rate-limited (5/minute per client) via the shared KV rate-limiter infrastructure ([REQ-SEC-007](security.md#req-sec-007-rate-limiting-infrastructure)).
- Topic values live in `src/lib/contact-topics.ts`, imported by both the Worker schema and the landing form — the form cannot offer a topic the API rejects.
- Returns 503 when Turnstile/Resend secrets or admin recipients are not configured (same degradation contract as the waitlist).

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving)

**Verification:** Automated: [public-contact.test.ts](../../src/__tests__/routes/public-contact.test.ts); Manual: [Contact relay acceptance](../../documentation/lanes/api-reference.md#contact-relay-acceptance)

**Status:** Implemented

---

### REQ-LANDING-003: Landing social-share and search metadata

**Intent:** When codeflare.ch is shared or indexed, the unfurl and search snippet communicate the agentic-engineering-engine positioning with a branded preview card, structured data, and root discoverability documents, while private (default/enterprise) deployments stay out of the index.

**Applies To:** User

**Acceptance Criteria:**

1. The landing exposes the full Open Graph set: `og:type`, `og:site_name`, `og:title`, `og:description`, `og:url`, `og:image` (1200x630 with type/alt), `og:locale`. <!-- @impl: landing/src/layouts/BaseLayout.astro::og:description --> <!-- @test: landing/src/__tests__/metadata.test.ts (REQ-LANDING-003 AC1: emits the Open Graph meta tags with their contract values) -->
2. Twitter Card metadata is set with `summary_large_image` plus title, description, image, and image alt. <!-- @impl: landing/src/layouts/BaseLayout.astro::twitter:card --> <!-- @test: landing/src/__tests__/metadata.test.ts (REQ-LANDING-003 AC2: emits the Twitter Card meta tags) -->
3. The canonical URL is the served root (`https://codeflare.ch/`), not the internal landing-asset location. <!-- @impl: landing/src/layouts/BaseLayout.astro::title --> <!-- @test: landing/src/__tests__/metadata.test.ts (REQ-LANDING-003 AC3: emits a canonical link with a non-empty href) -->
4. Social-share and structured-data surfaces carry the canonical "agentic engineering engine" positioning phrase and full external summary. <!-- @impl: landing/src/layouts/BaseLayout.astro::canonical --> <!-- @test: landing/src/__tests__/metadata.test.ts (REQ-LANDING-003 AC4: emits a meta description with non-empty content) -->
5. The landing emits a JSON-LD `@graph` of schema.org structured data: a site-wide `Organization` (named, logo, `sameAs` the public repo) and `WebSite`, with the home page grafting on a `SoftwareApplication` entity, so search engines and LLMs resolve Codeflare to a named entity. <!-- @impl: landing/src/layouts/BaseLayout.astro::canonical --> <!-- @test: landing/src/__tests__/metadata.test.ts (REQ-LANDING-003 AC5: emits a JSON-LD block that parses to a schema.org @graph) -->
6. The Worker serves discoverability documents at the deployment root, gated on the public landing being active (SaaS or onboarding): `robots.txt`, `sitemap.xml`, and `llms.txt`. In a private (default/enterprise) deployment `robots.txt` disallows all crawling and `sitemap.xml` / `llms.txt` return 404. <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-003: serves an indexable robots.txt with the sitemap in a public mode) --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-003: serves a disallow-all robots.txt with no sitemap in a private (default) mode) --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-003: serves sitemap.xml + llms.txt in a public mode and 404s them in a private mode) --> <!-- @impl: src/lib/seo.ts::CANONICAL_ORIGIN --> <!-- @test: src/__tests__/lib/seo.test.ts (SEO discoverability documents (REQ-LANDING-003)) -->
7. The landing declares a `theme-color` and an `apple-touch-icon` for mobile share/install surfaces. <!-- @test: landing/src/__tests__/metadata.test.ts (REQ-LANDING-003 AC7: emits theme-color meta and an apple-touch-icon link) --> <!-- @manual -->


**Constraints:**

- The OG/Twitter preview image is the brand asset at `web-ui/public/og.png` (1200x630), served from the SPA asset root at `/og.png`.
- JSON-LD is a `<script type="application/ld+json">` data block (not executed), so it is unaffected by the landing's `script-src 'self'` CSP.
- Serve discoverability documents before Setup completes, using `https://codeflare.ch` as the canonical origin; integration or staging never advertises itself as canonical.
- [REQ-SETUP-010](setup.md#req-setup-010-social-share-preview-metadata-on-the-public-landing-page) continues to govern the SPA's own metadata (`web-ui/index.html`), which still serves `/app` and `/login`.

**Priority:** P2

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving)

**Verification:** Automated: [metadata.test.ts](../../landing/src/__tests__/metadata.test.ts), [SEO document generation](../../src/__tests__/lib/seo.test.ts), [Worker discoverability routes](../../src/__tests__/index.test.ts); Manual: [Landing mobile metadata acceptance](../../landing/README.md#landing-mobile-metadata-acceptance)

**Status:** Implemented

---

### REQ-LANDING-033: Public sitemap inventory and recrawl hints

**Intent:** Let crawlers revisit product updates without adding search destinations or changing the privacy policy’s crawl schedule.

**Applies To:** Visitor

**Acceptance Criteria:**

1. The public sitemap lists only the canonical homepage and privacy policy. <!-- @impl: src/lib/seo.ts::SITEMAP_PATHS --> <!-- @impl: src/lib/seo.ts::buildSitemapXml --> <!-- @test: src/__tests__/lib/seo.test.ts (is a valid urlset listing the indexable routes at the canonical origin) -->
2. The sitemap specifies an hourly frequency for the homepage and no frequency for the privacy policy. <!-- @impl: src/lib/seo.ts::buildSitemapXml = <changefreq>hourly</changefreq> --> <!-- @test: src/__tests__/lib/seo.test.ts (requests hourly recrawling for the homepage only) -->

**Constraints:** A crawl request does not guarantee an index update or cache expiry.

**Priority:** P2

**Dependencies:** [REQ-LANDING-003](#req-landing-003-landing-social-share-and-search-metadata)

**Verification:** Automated: [Sitemap generation](../../src/__tests__/lib/seo.test.ts)

**Status:** Implemented

---

### REQ-LANDING-025: Public reading formats and search identities

**Intent:** Help search engines and agents identify and cite the public product and privacy pages without indexing the application shell.

**Applies To:** User

**Acceptance Criteria:**

1. Home and privacy each have a distinct canonical page identity with the rendered title and description. <!-- @impl: landing/src/layouts/BaseLayout.astro::WebPage --> <!-- @test: landing/src/__tests__/metadata.test.ts (connects canonical pages to their Markdown and software identities) -->
2. The homepage identifies the software as its main entity and describes its published capabilities. <!-- @impl: landing/src/pages/index.astro::featureList --> <!-- @test: landing/src/__tests__/metadata.test.ts (connects canonical pages to their Markdown and software identities) -->
3. Both pages link to their English Markdown alternatives. <!-- @impl: landing/src/layouts/BaseLayout.astro::text/markdown --> <!-- @test: landing/src/__tests__/metadata.test.ts (connects canonical pages to their Markdown and software identities) -->
4. The short AI guide links to hosted access, Enterprise, documentation, Inference Mesh, use cases and machine resources, including specific answers on workspace handover, host authorization, governance, portal access, inference privacy and license pricing. <!-- @impl: src/lib/seo.ts::buildLlmsTxt --> <!-- @test: src/__tests__/lib/seo.test.ts (links buyer questions and machine resources) --> <!-- @test: landing/src/__tests__/built-output.test.ts (resolves agent guide fragments against the two canonical HTML documents) -->
5. Combine only the two public Markdown documents. Preserve linked section and FAQ headings, explanations, lists and tables once without hidden content, login links, forms or terminals. <!-- @test: landing/src/__tests__/metadata.test.ts (preserves editorial lists, links and table cells once without hidden or interactive content) --> <!-- @test: landing/src/__tests__/built-output.test.ts (REQ-LANDING-016: %s retains server-rendered content and complete self-hosted assets) --> <!-- @impl: landing/scripts/discovery.mjs::publicDocuments --> <!-- @test: landing/src/__tests__/metadata.test.ts (publishes the two canonical sources without the application or demo controls) --> <!-- @test: landing/src/__tests__/built-output.test.ts (preserves every visible answer in linked Markdown) -->
6. Serve Markdown for direct alternatives and explicit Markdown requests, and plain text for the corpus. Return 404 instead of the SPA for missing reading files, unlisted public `.md` paths and private-mode requests for the published documents. <!-- @impl: src/index.ts::readingDocument --> <!-- @impl: src/index.ts::dispatch --> <!-- @impl: src/index.ts::missingReadingDocument --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-025: returns 404 instead of the app shell for missing public Markdown) --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-025: serves public reading formats without SPA fallback) -->
7. Private and fallback HTML stays noindex, including the app shell at either canonical URL. Genuine production landing pages remain indexable. <!-- @impl: src/index.ts::publicPage --> <!-- @impl: web-ui/index.html::noindex --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-025: excludes private and fallback HTML from indexing) --> <!-- @test: landing/src/__tests__/metadata.test.ts (connects canonical pages to their Markdown and software identities) -->

**Constraints:**

- Use the production origin for source links.
- Preserve authenticated redirects.
- Keep reading alternatives out of the HTML sitemap.
- Readers must be able to select exactly one visible FAQ on the homepage and one policy article on the privacy page without including unrelated controls, scripts or demos. <!-- @impl: landing/src/pages/index.astro::FAQ_SECTION --> <!-- @impl: landing/src/pages/privacy.astro::prose --> <!-- @test: landing/src/__tests__/built-output.test.ts (selects only the public reference on each generated page) -->

**Priority:** P2

**Dependencies:** [REQ-LANDING-003](#req-landing-003-landing-social-share-and-search-metadata)

**Verification:** Automated: [Built references](../../landing/src/__tests__/built-output.test.ts), [Page identities and public corpus](../../landing/src/__tests__/metadata.test.ts), [AI guide](../../src/__tests__/lib/seo.test.ts), [Worker routing](../../src/__tests__/index.test.ts)

**Status:** Implemented

---

### REQ-LANDING-034: Public analytics disclosure

**Intent:** Visitors can tell how codeflare.ch measures page use and performance.

**Applies To:** Visitor

**Acceptance Criteria:**

1. The privacy page identifies Cloudflare Web Analytics and explains that it measures page views and page performance. <!-- @impl: landing/src/pages/privacy.astro::article = We use Cloudflare Web Analytics --> <!-- @test: landing/src/__tests__/metadata.test.ts (discloses Cloudflare Web Analytics in the privacy page and public reading formats) -->
2. The privacy Markdown and full public corpus include the same disclosure. <!-- @impl: landing/scripts/discovery.mjs::publicDocuments --> <!-- @test: landing/src/__tests__/metadata.test.ts (discloses Cloudflare Web Analytics in the privacy page and public reading formats) -->

**Constraints:** This disclosure does not enable analytics or change data collection.

**Priority:** P2

**Dependencies:** [REQ-LANDING-025](#req-landing-025-public-reading-formats-and-search-identities)

**Verification:** Automated: [Privacy and discovery documents](../../landing/src/__tests__/metadata.test.ts)

**Status:** Implemented

---

### REQ-LANDING-008: Login crawler exclusion controls

**Intent:** Public login pages stay out of search results while remaining crawlable long enough for search engines to observe their exclusion directive.

**Applies To:** Visitor

**Acceptance Criteria:**

1. The sitemap omits the public login route. <!-- @impl: src/lib/seo.ts::SITEMAP_PATHS --> <!-- @test: src/__tests__/lib/seo.test.ts (buildSitemapXml) -->
2. Login documents served at `/login` or `/login/` carry `X-Robots-Tag: noindex, nofollow`. The prerendered onboarding login document also declares `noindex, nofollow` in its HTML, including when served from its build path. <!-- @impl: src/index.ts::dispatch --> <!-- @impl: landing/src/pages/login.astro::robots --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-008: marks the public login response noindex without blocking the asset) --> <!-- @test: landing/src/__tests__/login-page.test.ts (is excluded from search indexing (auth URLs carry ?status / ?error)) -->
3. Public `robots.txt` leaves the login route crawlable so search crawlers can observe the exclusion directive. <!-- @impl: src/lib/seo.ts::buildRobotsTxt --> <!-- @test: src/__tests__/lib/seo.test.ts (advertises the marketing surface + sitemap while excluding private routes) -->

**Constraints:** None.

**Priority:** P2

**Dependencies:** [REQ-LANDING-003](#req-landing-003-landing-social-share-and-search-metadata)

**Verification:** Automated: [index.test.ts](../../src/__tests__/index.test.ts), [seo.test.ts](../../src/__tests__/lib/seo.test.ts), [login-page.test.ts](../../landing/src/__tests__/login-page.test.ts)

**Status:** Implemented

---

### REQ-LANDING-004: First-paint stability and immutable asset caching

**Intent:** The public surface never exposes a browser-default canvas or partially styled content while its final CSS and typography are loading, and content-hashed landing assets stay cached immutably so repeat navigation preserves the same stable first paint.

**Applies To:** User

**Acceptance Criteria:**

1. The landing page uses a dark color scheme and canvas before external styles load, including during cross-document navigation. <!-- @impl: landing/src/layouts/BaseLayout.astro::viewport --> <!-- @test: landing/src/__tests__/index-page.test.ts (REQ-LANDING-004: dark first paint (anti-flash contract)) -->
2. Landing builds use the fingerprinted-asset caching policy in [REQ-OPS-175](operations.md#req-ops-175-worker-served-build-asset-caching). <!-- @impl: src/index.ts::dispatch --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-004: immutable /_astro/ asset caching) -->
3. Both prerendered landing and onboarding login documents opt into cross-document transitions for same-origin full-page navigation between them. The [SaaS login SPA](authentication.md#req-auth-020-onboarding-mode-landing-integrated-login-shell) retains the dark first paint without opting in. <!-- @impl: landing/src/styles/global.css::view-transition --> <!-- @impl: src/index.ts::dispatch --> <!-- @manual -->
4. Landing-built marketing and login content stays hidden over the dark canvas until the shared stylesheet and both critical local fonts have loaded. <!-- @impl: src/lib/design-ready.ts::DESIGN_READY_SCRIPT --> <!-- @impl: landing/src/layouts/BaseLayout.astro::data-design-ready --> <!-- @test: landing/src/__tests__/design-ready.script.test.ts (REQ-LANDING-004: final-design first paint gate) --> <!-- @test: landing/src/__tests__/index-page.test.ts (REQ-LANDING-004: dark first paint (anti-flash contract)) --> <!-- @test: landing/src/__tests__/login-page.test.ts (inherits the shared final-design gate before exposing the login shell) --> <!-- @test: src/__tests__/index.test.ts (REQ-LANDING-004 AC4: landing response authorizes only the integrity-pinned design-ready script) -->
5. Without JavaScript, the complete server-rendered page remains visible and usable rather than inheriting the loading gate. <!-- @impl: landing/src/layouts/BaseLayout.astro::data-design-ready --> <!-- @test: landing/src/__tests__/index-page.test.ts (REQ-LANDING-004: dark first paint (anti-flash contract)) -->

**Constraints:**

- The SPA shell (`web-ui/index.html`) carries the same dark `color-scheme` meta and inline root paint, so navigating landing → `/login` (SPA) and back never flashes.
- The installable manifest's `theme_color` and `background_color` match the dark first-paint background.
- The inline design-ready gate is authorized by one integrity-pinned CSP hash; broad inline-script execution remains forbidden.

**Priority:** P2

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving)

**Verification:** Automated: [design-ready.script.test.ts](../../landing/src/__tests__/design-ready.script.test.ts), [index-page.test.ts](../../landing/src/__tests__/index-page.test.ts), [login-page.test.ts](../../landing/src/__tests__/login-page.test.ts), [index.test.ts](../../src/__tests__/index.test.ts); Manual: [Landing login transition acceptance](../../landing/README.md#landing-login-transition-acceptance)

**Status:** Implemented

---

### REQ-LANDING-005: Inference Mesh family hero

**Intent:** Explain optional private inference from idle machines alongside Codeflare.

**Applies To:** User

**Acceptance Criteria:**

1. Codeflare and Inference Mesh share the opening hero before Workspace. Preserve one top-level page heading. Both introductions are readable without JavaScript. <!-- @test: landing/src/__tests__/hero-switcher.test.ts (REQ-LANDING-005: keeps both products, proofs and links readable without JavaScript) --> <!-- @impl: landing/src/components/InferenceMeshHero.astro::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (inference mesh family hero (REQ-LANDING-005)) -->
2. Show “Your private Inference Mesh” at rest. Rotate nine single-word attributes between “Your” and “Inference Mesh” in the fading vertical reel. Match the Codeflare headline scale, gradient and scramble, with a readable static heading under reduced motion. <!-- @impl: landing/src/content/site.ts::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (inference mesh family hero (REQ-LANDING-005)) --> <!-- @manual -->
3. Copy presents Inference Mesh as optional private, low-cost capacity from owned idle machines with warm sessions and boundary-local sensitive work; any hosted provider remains a first-class default or fallback. <!-- @test: landing/src/__tests__/index-page.test.ts (REQ-LANDING-005 AC3: renders the approved optional-capacity and provider-choice claims) --> <!-- @impl: landing/src/content/site.ts::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (inference mesh family hero (REQ-LANDING-005)) -->
4. The band includes one external CTA labelled `See it on GitHub` linking to the public Inference Mesh repository, rendered with the shared compact text-link treatment (the same treatment as the dogfood CTA), with no secondary CTA and no dedicated detail route. <!-- @impl: landing/src/content/site.ts::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (renders the GitHub CTA as the shared micro-cta text link (matching the dogfood CTA), external) --> <!-- @test: landing/src/__tests__/index-page.test.ts (inference mesh family hero (REQ-LANDING-005)) -->
5. “AI Gateway · Inference Mesh” resumes “Inference latency audit” with `pi --session 54d0b803`. Show provider Codeflare Inference Mesh, alias `codeflare-mesh`, single-node vLLM serving Qwen4-35B-A3B, Zero Trust connectivity, node agent reachability, session reuse, reasoning and cached prefix reuse in consecutive rows. <!-- @impl: landing/src/content/site.ts::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (drives the shared typed reel on the terminal command line, looping over the beats) -->
6. Show only the illustrative first-token latency (initially `1.7 s`) and generation rate in the footer. Update both values every 500 ms over a repeating ten-second cycle in the selected hero and GIF. Keep the hero readings static without JavaScript or with reduced motion. <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (REQ-LANDING-005 AC6: updates both simulated metrics every half second while selected) --> <!-- @impl: landing/src/content/mesh-metrics.ts::MESH_METRICS --> <!-- @manual -->
7. Under normal motion, brighten events in order and shuffle the looping command prompts. <!-- @impl: landing/src/styles/global.css::#inference-mesh:not([inert]) --> <!-- @impl: landing/src/scripts/feature-terminals.ts::data-ft-shuffle --> <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (REQ-LANDING-005 AC7: the rendered Mesh reel types every beat and loops back to its first command) --> <!-- @manual -->

**Constraints:**

- The single-node example may name vLLM and the Zero Trust and node agents, but not routing internals or model sharding.
- Omit all benchmark claims.
- Omit a subtitle and repeated Codeflare wordmark.

**Priority:** P2

**Dependencies:** [REQ-LANDING-001](#req-landing-001-public-landing-content-and-interaction)

**Verification:** Automated: [index-page](../../landing/src/__tests__/index-page.test.ts), [hero-switcher](../../landing/src/__tests__/hero-switcher.test.ts), [feature-terminals.script](../../landing/src/__tests__/feature-terminals.script.test.ts); Manual: [Responsive presentation](../../landing/README.md#landing-responsive-navigation-acceptance)

**Status:** Implemented

---

### REQ-LANDING-020: Product hero switching

**Intent:** Let visitors compare products without losing their place.

**Applies To:** User

**Acceptance Criteria:**

1. Crossfade after ten visible seconds per product. Track the interval with the thin coral line below navigation. <!-- @impl: landing/src/scripts/hero-switcher.ts::enhanceHeroSwitcher --> <!-- @test: landing/src/__tests__/hero-switcher.test.ts (gives each product ten seconds and exposes only its selected panel) --> <!-- @test: landing/src/__tests__/hero-switcher.test.ts (counts only visible time even when document and viewport suspensions overlap) -->
2. Keep a single coral play/pause button above the terminal’s right edge in sync with the progress line. Select the linked product on entry and fragment history changes. Preserve explicit pause and reduced motion across fragment and keyboard selections. <!-- @test: landing/src/__tests__/hero-switcher.test.ts (follows product fragments without resuming playback (reduced: %s)) --> <!-- @impl: landing/src/scripts/hero-switcher.ts::enhanceHeroSwitcher --> <!-- @test: landing/src/__tests__/hero-switcher.test.ts (keeps the single play/pause control in sync with the progress line) --> <!-- @test: landing/src/__tests__/hero-switcher.test.ts (selects immediately with a fresh interval and carries explicit pause across selections) -->
3. With reduced motion, disable autoplay, hide the button and allow manual selection via the line. <!-- @impl: landing/src/scripts/hero-switcher.ts::enhanceHeroSwitcher --> <!-- @test: landing/src/__tests__/hero-switcher.test.ts (supports keyboard selection and stays manual under reduced motion, including live changes) -->
4. When motion is reduced mid-animation, restore readable static headlines, attributes, commands and footer readings. Resume once when enabled. <!-- @impl: landing/src/lib/motion.ts::withMotion --> <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (settles the active Mesh terminal when motion is reduced and resumes once) --> <!-- @test: landing/src/__tests__/scramble.script.test.ts (restores a readable headline when reduced motion interrupts the scramble) --> <!-- @manual -->
5. Align headings, descriptions, calls to action, captions and all four terminal edges between products across wrapping and resizing. <!-- @test: landing/src/__tests__/hero-switcher.test.ts (keeps desktop terminal rows at their content height at %ipx) --> <!-- @test: landing/src/__tests__/index-page.test.ts (fits both hero transcripts and every rotating command in the same mobile row budget) --> <!-- @test: landing/src/__tests__/hero-switcher.test.ts (matches both hero transcripts to the readable Mesh size at %ipx) --> <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (REQ-LANDING-020: reserves the Hero frame at its tallest command across typing) --> <!-- @impl: landing/src/styles/global.css::hero-panels --> <!-- @manual -->
6. Match the Codeflare workflow caption beneath the Mesh frame: `54d0b803 · ROUTE · REUSE · INFER · STREAM · gpu-01`. Use the session and node from the transcript. <!-- @impl: landing/src/components/HeroSpine.astro::hero-spine --> <!-- @test: landing/src/__tests__/index-page.test.ts (pairs each hero terminal with its workflow caption below the frame) -->
7. On selecting Mesh, keep the full transcript visible with the session name in coral and the cached-prefix answer in orange. <!-- @impl: landing/src/styles/global.css::#inference-mesh .t-info --> <!-- @manual -->

**Constraints:**

- On desktop place left-aligned copy opposite the proof terminal.
- Taller desktop copy must not stretch transcript rows or add a blank line above the footer.
- On mobile and for assistive technology present the copy first.
- Through 850px, use the Mesh type size and standard line height in both heroes.
- Keep each mobile transcript row and rotating command on one line without stretching rows or leaving a blank line above the footer.
- Without JavaScript keep both heroes readable.

**Priority:** P2

**Dependencies:** [REQ-LANDING-005](#req-landing-005-inference-mesh-family-hero)

**Verification:** Automated: [hero-switcher](../../landing/src/__tests__/hero-switcher.test.ts), [feature-terminals.script](../../landing/src/__tests__/feature-terminals.script.test.ts), [scramble.script](../../landing/src/__tests__/scramble.script.test.ts), [index-page](../../landing/src/__tests__/index-page.test.ts); Manual: [Responsive presentation](../../landing/README.md#landing-responsive-navigation-acceptance)

**Status:** Implemented

---

### REQ-LANDING-024: Hero tagline placement

**Intent:** Move the visible word stack closer to navigation without disrupting either product introduction.

**Applies To:** User

**Acceptance Criteria:**

1. Start each tagline at the left edge of its headline with scrolling words on the same baseline immediately after their prefix. <!-- @manual -->
2. On phones, tablets and desktops, halve the gap from navigation to the top visible reel word for both products. <!-- @impl: landing/src/styles/global.css::hero-panels --> <!-- @test: landing/src/__tests__/hero-switcher.test.ts (sets spacing inputs for half the visible reel clearance at %ipx) --> <!-- @manual -->
3. Keep every word clear of the header and unclipped throughout rotation. <!-- @manual -->

**Constraints:**

- Keep the navigation unchanged.

**Priority:** P2

**Dependencies:** [REQ-LANDING-020](#req-landing-020-product-hero-switching)

**Verification:** Manual: [Responsive presentation](../../landing/README.md#landing-responsive-navigation-acceptance)

**Status:** Implemented

---

### REQ-LANDING-010: Infrastructure Operations

**Intent:** Show how a human-approved change reaches a fleet and how agents verify the result.

**Applies To:** Visitor

**Acceptance Criteria:**

1. Place Infrastructure Operations between Memory Engineering and Security instead of the paired Execution examples. Keep only the web-reading example in Context. <!-- @impl: landing/src/pages/index.astro::OPERATIONS --> <!-- @test: landing/src/__tests__/index-page.test.ts (shows one infrastructure example between Memory and Security and keeps web reading in Context) -->
2. The five-line OpenSSH example shows canaries, SSH health, the batch outcome and a final rescan. <!-- @impl: landing/src/content/site.ts::OPERATIONS --> <!-- @test: landing/src/__tests__/index-page.test.ts (shows the approved scope and verifies the fleet after canaries) -->
3. Display copy beside the terminal on desktop and before it on phones. Use the shared proof entrance and last-line typing, with the full example readable without scripting or motion. <!-- @impl: landing/src/components/Transcript.astro::cursorLast --> <!-- @test: landing/src/__tests__/index-page.test.ts (every proof transcript ends with one caret and a [data-typeline] last line) --> <!-- @manual -->
4. Distinguish approval of target hosts from separate authorization to reach them through Zero Trust. <!-- @impl: landing/src/content/site.ts::OPERATIONS --> <!-- @manual: landing/README.md#infrastructure-operations-acceptance -->
5. Explain rollback or escalation and the evidence to attach to the change record. <!-- @impl: landing/src/content/site.ts::OPERATIONS --> <!-- @manual: landing/README.md#infrastructure-operations-acceptance -->
6. Keep the rollout guidance beside its example without a separate navigation group. <!-- @impl: landing/src/pages/index.astro::OPERATIONS --> <!-- @test: landing/src/__tests__/index-page.test.ts (links hosted access, enterprise ownership and public resources without JavaScript) --> <!-- @manual: landing/README.md#infrastructure-operations-acceptance -->

**Constraints:** Show an illustrative transcript, not host addresses or credentials.

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-public-landing-content-and-interaction)

**Verification:** Automated: [index-page.test.ts](../../landing/src/__tests__/index-page.test.ts); Manual: [Infrastructure Operations acceptance](../../landing/README.md#infrastructure-operations-acceptance)

**Status:** Implemented

---

### Retired Execution reel contracts

The compact rollout in REQ-LANDING-010 replaces the paired feeds. Historical capture, link and layout contracts are preserved at the last revision that displayed the reel.

<a id="req-landing-011-execution-reel-progressive-motion"></a>
- [Retired REQ-LANDING-011: Execution reel progressive motion](https://github.com/nikolanovoselec/codeflare/blob/ad32ad4ae8e800a87fcd4ba2c26f51fdd1e89b26/sdd/spec/landing.md#req-landing-011-execution-reel-progressive-motion).
<a id="req-landing-012-execution-reel-reduced-motion-accessibility"></a>
- [Retired REQ-LANDING-012: Execution reel reduced-motion accessibility](https://github.com/nikolanovoselec/codeflare/blob/ad32ad4ae8e800a87fcd4ba2c26f51fdd1e89b26/sdd/spec/landing.md#req-landing-012-execution-reel-reduced-motion-accessibility).
<a id="req-landing-013-execution-reel-capture-readiness"></a>
- [Retired REQ-LANDING-013: Execution reel capture readiness](https://github.com/nikolanovoselec/codeflare/blob/ad32ad4ae8e800a87fcd4ba2c26f51fdd1e89b26/sdd/spec/landing.md#req-landing-013-execution-reel-capture-readiness).
<a id="req-landing-014-execution-reel-responsive-layout-stability"></a>
- [Retired REQ-LANDING-014: Execution reel responsive layout stability](https://github.com/nikolanovoselec/codeflare/blob/ad32ad4ae8e800a87fcd4ba2c26f51fdd1e89b26/sdd/spec/landing.md#req-landing-014-execution-reel-responsive-layout-stability).
<a id="req-landing-015-execution-reel-merged-pr-link"></a>
- [Retired REQ-LANDING-015: Execution reel merged-PR link](https://github.com/nikolanovoselec/codeflare/blob/ad32ad4ae8e800a87fcd4ba2c26f51fdd1e89b26/sdd/spec/landing.md#req-landing-015-execution-reel-merged-pr-link).

---

<a id="req-landing-006-enter-the-matrix-sign-in-cta"></a>
### REQ-LANDING-006: Open Codeflare sign-in CTA

**Intent:** The public landing header gives visitors a clear and accessible entry point to Codeflare.

**Applies To:** User

**Acceptance Criteria:**

1. The landing header renders one sign-in CTA labelled “Sign in” at widths up to 640px and “Open Codeflare” above 640px, with the unchanged sign-in destination. <!-- @impl: landing/src/content/site.ts::HEADER_SIGN_IN --> <!-- @test: landing/src/__tests__/components.test.ts (offers one responsive sign-in link without scripting) -->
2. The CTA’s accessible name is “Open Codeflare: Sign in”. <!-- @test: landing/src/__tests__/components.test.ts (header sign-in CTA (REQ-LANDING-006)) --> <!-- @manual -->
3. The CTA shows its text scramble on hover and focus. <!-- @impl: landing/src/components/Header.astro::nav-signin--matrix --> <!-- @impl: landing/src/styles/global.css::nav-signin--matrix --> <!-- @test: landing/src/__tests__/components.test.ts (header sign-in CTA (REQ-LANDING-006)) --> <!-- @manual -->
4. Without JavaScript or under reduced motion, the visible sign-in label remains static and readable. <!-- @manual --> <!-- @impl: landing/src/components/Header.astro::nav-signin--matrix --> <!-- @impl: landing/src/scripts/scramble.ts::initScrambleHover --> <!-- @test: landing/src/__tests__/components.test.ts (header sign-in CTA (REQ-LANDING-006)) -->
5. During hover or keyboard focus, the visible button chrome — an out-of-flow shell shrink-wrapping the churning glyphs — grows and shrinks with the churn frame, centered so growth spills symmetrically, while the CTA's in-flow layout box keeps its resting size. <!-- @impl: landing/src/scripts/scramble.ts::setupHoverElement --> <!-- @impl: landing/src/styles/global.css::scramble-shell --> <!-- @test: landing/src/__tests__/scramble.script.test.ts (REQ-LANDING-006: the hover-decode CTA hands its chrome to an out-of-flow shell that shrink-wraps the churn while an in-flow ghost holds the layout box) -->
6. The CTA animation leaves every navigation-link rectangle fixed. <!-- @impl: landing/src/styles/global.css::scramble-shell --> <!-- @manual: Compare visible sibling link rectangles before and during the hover decode in Landing sign-in accessibility acceptance. -->
7. Both buttons use primary white text and a stationary, vertically centered coral arrow with a clear gap. The arrow points right after the landing CTA label and left before “Back to codeflare.ch” on login. <!-- @impl: landing/src/styles/global.css::nav-signin--matrix --> <!-- @impl: landing/src/components/Header.astro::login-back --> <!-- @impl: landing/src/styles/global.css::login-back --> <!-- @test: landing/src/__tests__/components.test.ts (variant='login' renders only the back link (no pillar nav)) --> <!-- @manual: Compare both headers at phone and desktop widths and follow the back link. -->

**Constraints:**

- The visible flourish never removes the accessible or semantic sign-in meaning (accessible name and destination preserved).
- Client-side scramble is enhancement-only; the button is fully readable and usable without JavaScript and under reduced-motion.
- The CTA is content-sized at every breakpoint, with no reserved slot or width lock.
- A fixed in-flow anchor box and an out-of-flow growing shell keep sibling links stable.
- No new color or font: reuse `--text-primary` for the label and `--accent` for the arrow; no new animation system (reuses `scramble.ts`).

**Priority:** P3

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving)

**Verification:** Automated: [components.test.ts](../../landing/src/__tests__/components.test.ts), [scramble.script.test.ts](../../landing/src/__tests__/scramble.script.test.ts); Manual: [Landing sign-in accessibility acceptance](../../landing/README.md#landing-sign-in-accessibility-acceptance)

**Status:** Implemented

---

### REQ-LANDING-007: Browser IDE continuity band

**Intent:** Show the actual Codeflare workspace in VS Code, with the editor and Pi terminal side by side.

**Applies To:** User

**Acceptance Criteria:**

1. Place VS Code between Code Mode and Tasks & Graph at every width. Support the same button and keyboard navigation as the other views. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (navigates to the VS Code photograph and wraps by keyboard) --> <!-- @test: landing/src/__tests__/workspace.test.ts (keeps the editor deep link between Code Mode and Tasks across resizing) -->
2. Use real Enterprise Integration captures of the same workspace in light and Visual Studio Code Dark themes with matching coral and blue frames. <!-- @manual -->
3. Keep the caption and full-resolution image link available without JavaScript. <!-- @impl: landing/src/components/Workspace.astro::shot --> <!-- @test: landing/src/__tests__/index-page.test.ts (links the captioned VS Code photograph to its full-size image without JavaScript) -->
4. Use the shared light/dark divider and animated enlargement. Replay the captured rollout on light and payment recovery on dark as text in the right terminal. Open on existing work and insert the message only after submission. <!-- @test: landing/src/__tests__/workspace.test.ts (compares a server rollout with checkout recovery in the VS Code terminal) --> Restore focus to the opener on close. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (holds each full-resolution VS Code theme while enlarged and restores focus) -->
5. Match the other desktop photographs in resolution, aspect ratio and framing. <!-- @manual -->
6. Keep the editor layout and right-hand Pi terminal aligned across both captures. <!-- @manual -->

**Constraints:**

- Exclude private information and credentials from both photographs.
- Preserve the captured editor and restrict browser-rendered session playback to its right terminal.

**Priority:** P3

**Dependencies:** [REQ-LANDING-019](#req-landing-019-workspace-gallery)

**Verification:** Automated: [workspace.test.ts](../../landing/src/__tests__/workspace.test.ts), [index-page.test.ts](../../landing/src/__tests__/index-page.test.ts); Manual: [Landing IDE band acceptance](../../landing/README.md#landing-ide-band-acceptance)

**Status:** Implemented

---

### REQ-LANDING-016: Build-image dependency denies cache freshness

**Intent:** Remove the vulnerable shared-cache implementation from Astro's build dependency graph without changing the static landing.

**Applies To:** Operator

**Acceptance Criteria:**

1. The policy resolved by Astro denies storability for every request/response, including public freshness, cookies, stale extensions and conditional GET. <!-- @impl: landing/dependencies/astro-build-cache-policy/index.js::storable = return false; --> <!-- @test: landing/src/__tests__/build-cache-policy.test.ts (REQ-LANDING-016: build-image policy fails closed) -->
2. The policy resolved by Astro grants zero freshness for every request/response, including public freshness, cookies, stale extensions and conditional GET. <!-- @impl: landing/dependencies/astro-build-cache-policy/index.js::timeToLive = return 0; --> <!-- @test: landing/src/__tests__/build-cache-policy.test.ts (REQ-LANDING-016: build-image policy fails closed) -->
3. Astro resolves the genuinely private `@codeflare/astro-build-cache-policy` package rather than the affected upstream implementation. <!-- @impl: landing/package.json::overrides = "http-cache-semantics": "file:./dependencies/astro-build-cache-policy" --> <!-- @test: landing/src/__tests__/build-cache-policy.test.ts (REQ-LANDING-016: installed and locked dependency identities are the genuine private replacement) -->
4. The installed and committed replacement dependency identities agree. <!-- @impl: landing/package-lock.json::dependencies/astro-build-cache-policy = "name": "@codeflare/astro-build-cache-policy" --> <!-- @test: landing/src/__tests__/build-cache-policy.test.ts (REQ-LANDING-016: installed and locked dependency identities are the genuine private replacement) -->
5. Actual built home, login and privacy documents retain server-rendered semantic content and complete self-hosted styles, fonts and applicable enhancements. <!-- @impl: landing/astro.config.mjs::assetsInlineLimit = assetsInlineLimit: 0 --> <!-- @impl: landing/src/layouts/BaseLayout.astro::interLatinFont = @fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url --> <!-- @impl: landing/src/pages/index.astro::<main = <main id="top"> --> <!-- @impl: landing/src/pages/login.astro::<main = <main class="login-main"> --> <!-- @impl: landing/src/pages/privacy.astro::<article = <article class="prose"> --> <!-- @test: landing/src/__tests__/built-output.test.ts (REQ-LANDING-016: dependency remediation preserves built static pages) -->

**Constraints:**

- Substitution applies only to Astro's dependency edge; it must not disguise the affected tarball through a fake version or renamed vulnerable implementation.
- The adapter implements only Astro's two consumed cache-decision methods.
- It does not remove Astro's separate disk cache or stale fallback.
- The landing currently uses no optimized remote images.
- Introducing them requires reassessing caller-owned caching; Worker authentication, CSP and immutable asset caching remain unchanged.

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving), [REQ-LANDING-004](#req-landing-004-first-paint-stability-and-immutable-asset-caching)

**Verification:** Automated: [build-cache-policy.test.ts](../../landing/src/__tests__/build-cache-policy.test.ts), [built-output.test.ts](../../landing/src/__tests__/built-output.test.ts)

**Status:** Implemented

---
