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

**Intent:** The public marketing page presents the enterprise narrative as complete, accessible content with or without enhancements.

**Applies To:** User

**Acceptance Criteria:**

1. Without JavaScript, the page presents the ordered enterprise narrative, shared proof terminals, folded substations, orchestration, cost, platform, governance, dogfood, FAQ, and contact surfaces. <!-- @impl: landing/src/pages/index.astro::<main = <main id="top"> --> <!-- @test: landing/src/__tests__/index-page.test.ts (landing page composition (REQ-LANDING-001)) -->
2. Client enhancements animate terminal proofs, capability text, orchestration, reveals, and the page flare while preserving the complete server-rendered resting state and honoring reduced-motion preferences. Keep the fading vertical capability reel visible on phones and desktop. Stagger terminal starts without lengthening the hold for later prompts. <!-- @impl: landing/src/styles/global.css::hero-kicker-word --> <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (feature-terminals.ts (REQ-LANDING-001)) --> <!-- @test: landing/src/__tests__/scramble.script.test.ts (scramble.ts (REQ-LANDING-001)) --> <!-- @manual -->
3. At mobile, tablet, and desktop widths, peer and subordinate sections remain visually distinct without overlap, clipping, or hidden content. <!-- @manual -->
4. Every visible navigation, trust, disclosure, contact, sign-in, and footer control reaches its intended destination by keyboard. <!-- @test: landing/src/__tests__/index-page.test.ts (grids, chips, nav, social proof, faq) --> <!-- @manual -->
5. Show Workspace, Delivery, Eval, Memory and Security shortcuts in page order at widths of 900px and above. Below 900px they are hidden; the linked sections and Sign in remain available. Controls shown at each width do not overlap or clip. <!-- @impl: landing/src/components/Header.astro::nav-links --> <!-- @impl: landing/src/styles/global.css::@media (min-width: 900px) --> <!-- @manual -->
6. The frameless delivery graph groups Define and Release alongside execution on desktop and above it on mobile. On phones, the short return starts at the Validator heading and leaves a straight segment between the arrowhead and the bend. Reopen and Remediation share a 16px return icon. Two arrows route reopened tasks and accepted review findings to execution. Under normal motion, the coral highlight follows execution, validation, review and triage, then returns along the remediation path. Without motion the graph remains readable. Repeat independent review after remediation until triage has no accepted fixes left. CI and human approval precede delivery. <!-- @impl: landing/src/components/Delivery.astro::cycles --> <!-- @test: landing/src/__tests__/delivery.test.ts (Agentic Delivery (REQ-LANDING-001)) -->
7. Show Prompt, Context, Loop, Graph and Eval. Distinguish isolated, optional task validation against locked intent from implementation review. Show reopening, correction and acceptance in order, even without motion. Replay visible Eval and Memory examples in order at 1.15 seconds per row with a four-second end hold, suspending when hidden or offscreen. <!-- @impl: landing/src/scripts/examples.ts::watchExample --> <!-- @test: landing/src/__tests__/evaluation.test.ts (Repeatable examples (REQ-LANDING-001)) --> <!-- @impl: landing/src/components/Evaluation.astro::EVALUATION --> <!-- @test: landing/src/__tests__/evaluation.test.ts (Evaluation (REQ-LANDING-001)) -->
8. Visitors select and enlarge captioned demo screenshots without automatic view changes. Show a diagonal coral to blue appearance wipe on each photograph, using JetBrains Mono on coral and Atkinson Hyperlegible on blue for Vibe, Anatomy and Dashboard. After Vibe Mode, show Anatomy instead of the standalone Validator view. Split the labels across the same collapsed workspace without a notification tray. Let visitors hold and enlarge either set, including with reduced motion. Match the displayed terminal text size. Code Mode keeps JetBrains Mono. Match the outer padding, header controls and first prompt position across Vibe and Code Mode. Keep both themes sharp at 3× pixel density, including full-resolution zoom. Serve responsive, fingerprinted previews at the displayed size and density. Automatically load alternate themes only for visible, active shots when motion is enabled. Group three independently enlargeable phone shots. On narrow screens offer visible Chat, Tasks and Storage Browser controls and indicate the selected shot. Support keyboard navigation and horizontal swipes. Keep linked full-size views without scripting. <!-- @impl: landing/src/scripts/workspace.ts::enhanceWorkspace --> <!-- @test: landing/src/__tests__/workspace.test.ts (Workspace photography (REQ-LANDING-001)) --> <!-- @manual -->
9. Distinguish session isolation, gateway injection of managed credentials on supported routes, isolated evaluation and usage attribution. <!-- @impl: landing/src/content/site.ts::SECURITY --> <!-- @test: landing/src/__tests__/index-page.test.ts (distinguishes the managed credential boundary from execution and evaluation) -->
10. Show short-, medium- and long-term memory after evaluation. Show how automatic recall, consolidation and a knowledge graph help the agent apply an earlier engineering decision to new work. Explain why the prior approach failed without describing session modes. Keep the complete example available without motion. <!-- @impl: landing/src/components/Memory.astro::MEMORY --> <!-- @test: landing/src/__tests__/memory.test.ts (Memory Engineering (REQ-LANDING-001)) -->
11. Omit the four-terminal recap. In Pipeline, show six review outcomes and live activity for three remaining agents as selectable views of one PR. Keep controls keyboard-accessible and expose both views without JavaScript. <!-- @impl: landing/src/components/ReviewBoard.astro::review-results --> <!-- @impl: landing/src/scripts/proof-views.ts::enhanceProofViews --> <!-- @test: landing/src/__tests__/index-page.test.ts (presents the review results and running agents in one pipeline frame) --> <!-- @test: landing/src/__tests__/index-page.test.ts (switches Pipeline in place and preserves the selected phone run across resize) -->

**Constraints:**

- Landing assets build after the web UI; request eligibility and fallback follow [REQ-LANDING-017](#req-landing-017-mode-aware-landing-dispatch).
- User-facing marketing copy stays platform-neutral except for relationship-neutral trust marks and functional third-party resources.
- The [Landing README](../../landing/README.md) owns composition and enhancement details. The [architecture lane](../../documentation/lanes/architecture.md#landing-composition-implementation) owns the system boundary.

**Priority:** P1

**Dependencies:** None.

**Verification:** Automated: [delivery](../../landing/src/__tests__/delivery.test.ts), [evaluation](../../landing/src/__tests__/evaluation.test.ts), [workspace](../../landing/src/__tests__/workspace.test.ts), [index-page.test.ts](../../landing/src/__tests__/index-page.test.ts), [scramble.script.test.ts](../../landing/src/__tests__/scramble.script.test.ts); Manual: [Landing responsive navigation acceptance](../../landing/README.md#landing-responsive-navigation-acceptance)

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

**Intent:** In the opening product selector, visitors see how Inference Mesh turns idle machines into optional private inference capacity.

**Applies To:** User

**Acceptance Criteria:**

1. Codeflare and Inference Mesh share the opening hero before Workspace. Preserve one top-level page heading. Both introductions are readable without JavaScript. <!-- @impl: landing/src/components/InferenceMeshHero.astro::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (inference mesh family hero (REQ-LANDING-005)) -->
2. Show “Your private Inference Mesh” at rest. Rotate nine single-word attributes between “Your” and “Inference Mesh” in the fading vertical reel. Match the Codeflare headline scale, gradient and scramble, with a readable static heading under reduced motion. <!-- @impl: landing/src/content/site.ts::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (inference mesh family hero (REQ-LANDING-005)) -->
3. Copy presents Inference Mesh as optional private, low-cost capacity from owned idle machines with warm sessions and boundary-local sensitive work; any hosted provider remains a first-class default or fallback. <!-- @test: landing/src/__tests__/index-page.test.ts (REQ-LANDING-005 AC3: renders the approved optional-capacity and provider-choice claims) --> <!-- @impl: landing/src/content/site.ts::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (inference mesh family hero (REQ-LANDING-005)) -->
4. The band includes one external CTA labelled `See it on GitHub` linking to the public Inference Mesh repository, rendered with the shared compact text-link treatment (the same treatment as the dogfood CTA), with no secondary CTA and no dedicated detail route. <!-- @impl: landing/src/content/site.ts::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (renders the GitHub CTA as the shared micro-cta text link (matching the dogfood CTA), external) --> <!-- @test: landing/src/__tests__/index-page.test.ts (inference mesh family hero (REQ-LANDING-005)) -->
5. Title the terminal “AI Gateway · Inference Mesh”. Open the single-node vLLM example with `pi --session 54d0b803` and the saved name “Inference latency audit”. Highlight the name in coral and the cached-prefix answer in orange. Show Codeflare Inference Mesh as provider, `codeflare-mesh` as the model alias and Qwen4-35B-A3B as the served model. Use consecutive rows for Zero Trust connectivity, node agent reachability, session reuse, cached prefix reuse and reasoning. Show only the illustrative first-token latency (initially `1.7 s`) and generation rate in the footer. Update both values every 500 ms over a repeating ten-second cycle in the selected hero and GIF. Keep the hero readings static without JavaScript or with reduced motion. <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (REQ-LANDING-005 AC5: updates both simulated metrics every half second while selected) --> <!-- @impl: landing/src/content/mesh-metrics.ts::MESH_METRICS --> Keep the full transcript visible on selection. Under normal motion, brighten events in order and shuffle the looping command prompts. <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (REQ-LANDING-005 AC5: the rendered Mesh reel types every beat and loops back to its first command) --> <!-- @impl: landing/src/content/site.ts::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (drives the shared typed reel on the terminal command line, looping over the beats) -->
6. Desktop places the left-aligned copy opposite the proof terminal; mobile puts it first. No subtitle or repeated Codeflare wordmark appears. Match the Codeflare workflow caption beneath the Mesh frame: `54d0b803 · ROUTE · REUSE · INFER · STREAM · gpu-01`. Use the session and node from the transcript. <!-- @impl: landing/src/components/HeroSpine.astro::hero-spine --> <!-- @test: landing/src/__tests__/index-page.test.ts (pairs each hero terminal with its workflow caption below the frame) --> <!-- @impl: landing/src/content/site.ts::INFERENCE_MESH --> <!-- @test: landing/src/__tests__/index-page.test.ts (inference mesh family hero (REQ-LANDING-005)) -->
7. Keep the thin coral progress line under navigation. Crossfade after 20 visible seconds per product. Keep the scrolling words in the same column and on the same baseline. Align the headings, descriptions, calls to action, captions and all four terminal edges between products, including when text wraps or the viewport changes. <!-- @impl: landing/src/styles/global.css::hero-panels --> Place a single coral play/pause button above the terminal’s right edge. It shares the line’s timer and pause state. Preserve explicit pause during keyboard selection. With reduced motion, disable autoplay, hide the button and allow manual selection via the line. Keep both heroes readable without JavaScript. <!-- @impl: landing/src/scripts/hero-switcher.ts::enhanceHeroSwitcher --> <!-- @test: landing/src/__tests__/hero-switcher.test.ts (Product hero switcher (REQ-LANDING-005)) --> <!-- @manual -->

**Constraints:**

- The terminal may name vLLM, the Zero Trust agent and the node agent. Keep routing internals out of the copy. Do not depict model sharding in this single-node example or present simulated timings as benchmarks.
- Positioning invariant: the band must present Inference Mesh as an optional additional inference source, never as Codeflare's only or default inference path; hosted providers stay first-class (default or fallback); `Codeflare` is not repeated as a display wordmark in this band.
- The band has one CTA and no dedicated detail route.
- Structurally a second hero mirroring the primary hero: on desktop the copy sits left and the proof terminal right; on mobile and for assistive technology the copy is read before the proof.
- Client-side behavior is enhancement-only; the full band is readable without JavaScript.

**Priority:** P2

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving)

**Verification:** Automated: [rendered landing band](../../landing/src/__tests__/index-page.test.ts), [Mesh reel animation](../../landing/src/__tests__/feature-terminals.script.test.ts)

**Status:** Implemented

---

### REQ-LANDING-010: Execution overview reel

**Intent:** After the product views, delivery graph, evaluation and memory examples, the landing shows Codeflare as the place where software delivery and infrastructure operations play out in two truthful Hero-scale terminal simulations.

**Applies To:** Visitor

**Acceptance Criteria:**

1. Visitors encounter the primary Hero, Workspace, Agentic Delivery, Eval Engineering, Memory Engineering, Execution and Security before the detailed capabilities. <!-- @impl: landing/src/pages/index.astro::EXECUTION --> <!-- @test: landing/src/__tests__/index-page.test.ts (orders Hero -> Workspace -> Delivery -> Evaluation -> Memory -> Execution -> Security) -->
2. Show infrastructure operations once in Execution. Explain approved host scope, Zero Trust access and post-rollout checks. <!-- @impl: landing/src/components/ExecutionRun.astro::operations --> <!-- @test: landing/src/__tests__/index-page.test.ts (keeps operations within Execution with scoped access and verified rollout) -->
3. The overview presents one software terminal and one infrastructure terminal side by side above 825px. At narrower widths the visitor chooses Software or Infrastructure in one space. Without scripting both remain readable in sequence. <!-- @impl: landing/src/scripts/proof-views.ts::enhanceProofViews --> <!-- @test: landing/src/__tests__/index-page.test.ts (switches Pipeline in place and preserves the selected phone run across resize) --> <!-- @impl: landing/src/components/ExecutionReel.astro::execution-reel --> <!-- @impl: landing/src/components/ExecutionRun.astro::execution-face --> <!-- @impl: landing/src/styles/global.css::execution-card --> <!-- @test: landing/src/__tests__/index-page.test.ts (composes two shared Transcript simulations with full eight-row viewports) --> <!-- @manual -->
4. Each terminal preserves explicit engineer requests and approvals while agent progress continues autonomously only within approved gates. <!-- @impl: landing/src/content/site.ts::EXECUTION --> <!-- @test: landing/src/__tests__/index-page.test.ts (keeps every owner-approved row in both coherent execution timelines) -->
5. Both server-rendered terminals expose the complete semantic session and a full eight-row resolved viewport without JavaScript. <!-- @impl: landing/src/content/site.ts::EXECUTION --> <!-- @impl: landing/src/components/Transcript.astro::transcript-feed --> <!-- @test: landing/src/__tests__/index-page.test.ts (composes two shared Transcript simulations with full eight-row viewports) -->
6. Both Execution examples render without product-status preview badges. <!-- @impl: landing/src/components/ExecutionRun.astro::execution-face --> <!-- @impl: landing/src/components/ExecutionRun.astro::operations --> <!-- @test: landing/src/__tests__/index-page.test.ts (renders execution and operations without preview badges) -->

**Constraints:**

- Reuse the shared terminal visual and motion system.
- The software transcript shows `t.anderson@metacortex.ai` once in its opening request and follows production clone, planning, SDD/TDD execution, named review outcomes, real Inference Mesh PR #1, integration deployment and private-path verification, merge approval, squash merge, and `develop` realignment.
- The infrastructure transcript shows `t.anderson@metacortex.ai` once in its opening request and follows CMDB and parallel-SSH discovery for CVE-2024-6387, canary-first Ansible planning, human approval, autonomous gated fleet remediation, full-fleet rescan, and published incident evidence.
- Later engineer requests stay minimal; agent outcomes carry named evidence.
- No actor-label narration or invented product commands; diagnostic evidence uses cyan.
- Infrastructure copy exposes no private addresses, credentials, or roadmap details.
- The infrastructure example carries the approval and verification details without a second Operations section.

**Priority:** P1

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving), [REQ-LANDING-005](#req-landing-005-inference-mesh-family-hero)

**Verification:** Automated: [index-page.test.ts](../../landing/src/__tests__/index-page.test.ts); Manual: [Execution reel layout acceptance](../../landing/README.md#execution-reel-layout-acceptance)

**Status:** Implemented

---

### REQ-LANDING-011: Execution reel progressive motion

**Intent:** Under normal motion, each Execution terminal first fills from top to bottom with complete initial rows, then types the rest of its real session through the full viewport and settles with a blinking cursor.

**Applies To:** Visitor

**Acceptance Criteria:**

1. Each terminal starts independently once when that terminal enters the viewport and does not restart on later intersections. <!-- @impl: landing/src/scripts/proof.ts::startFeeds --> <!-- @impl: landing/src/scripts/proof.ts::startFeed --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (completes both authored simulations independently and never restarts them) -->
2. Before live activity starts, each terminal reveals its populated opening viewport from top to bottom: complete context on desktop and the largest fully fitting prefix in a synchronized mobile/tablet frame. <!-- @impl: landing/src/scripts/proof.ts::prepareFeed --> <!-- @impl: landing/src/styles/global.css::term-type --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (prepares populated opening rows and retains complete context histories) --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (matches the Hero frame and queues fractionally clipped context without visible resets) -->
3. After the initial entrance finishes, the newest row remains bottom-aligned within the unchanged clipped frame as each remaining event stages or appends and types and as the viewport resizes. <!-- @impl: landing/src/scripts/proof.ts::startFeed --> <!-- @impl: landing/src/scripts/proof.ts::scrollFeedToEnd --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (types the simulation to completion in a fixed scrolling log with final cursor) -->
4. Throughout the hold before the first queued line types, one continuously blinking caret sits on that line's empty staged row at its exact text-start column—after the prompt for a command—and the same row becomes the first typing row. <!-- @impl: landing/src/scripts/proof.ts::pendingFeedRow --> <!-- @impl: landing/src/scripts/proof.ts::startFeed --> <!-- @impl: landing/src/styles/global.css::t-caret --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (types the simulation to completion in a fixed scrolling log with final cursor) -->
5. Both simulations settle after their authored final event with a continuously blinking cursor on the last row. <!-- @impl: landing/src/scripts/proof.ts::settleFeed --> <!-- @impl: landing/src/styles/global.css::t-caret --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (types the simulation to completion in a fixed scrolling log with final cursor) --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (completes both authored simulations independently and never restarts them) -->
6. When intersection observation is unavailable, both full resolved event viewports remain static. <!-- @impl: landing/src/scripts/proof.ts::startWithoutIntersectionObserver --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (leaves resolved feed viewports static when intersection observation is unavailable) -->
7. While a command event types, the shared prompt remains directly beside the live text without occupying an extra row. <!-- @impl: landing/src/scripts/proof.ts::typeFeedRow --> <!-- @impl: landing/src/styles/global.css::is-feed-typing --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (types the simulation to completion in a fixed scrolling log with final cursor) -->

**Constraints:**

- Reuse the landing's shared Transcript feed, proof observer, entrance animation, 420 ms scroll phase, 58 ms typing cadence, and permanent terminal chrome.
- Initial rows complete their ordered entrance before appended live rows suppress entrance animation.
- Completed rows remain in the log and overflow upward only when newer work needs the fixed viewport.

**Priority:** P1

**Dependencies:** [REQ-LANDING-010](#req-landing-010-execution-overview-reel)

**Verification:** Automated: [execution-reel.script.test.ts](../../landing/src/__tests__/execution-reel.script.test.ts)

**Status:** Implemented

---

### REQ-LANDING-012: Execution reel reduced-motion accessibility

**Intent:** Visitors who request reduced motion receive the complete Execution overview without animated presentation.

**Applies To:** Visitor

**Acceptance Criteria:**

1. The reel presents no animation under reduced motion. <!-- @impl: landing/src/scripts/proof.ts::reduced --> <!-- @impl: landing/src/components/Transcript.astro::transcript-feed --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (keeps intrinsic complete resolved event viewports under reduced motion) --> <!-- @manual -->
2. Under reduced motion, both populated resolved event viewports remain readable, one at a time when selected on narrow screens. <!-- @impl: landing/src/components/Transcript.astro::transcript-feed --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (keeps intrinsic complete resolved event viewports under reduced motion) --> <!-- @manual -->

**Constraints:**

- Screen readers consume the complete semantic sessions.
- Reduced-motion visitors retain both complete Hero-scale terminal viewports.

**Priority:** P1

**Dependencies:** [REQ-LANDING-010](#req-landing-010-execution-overview-reel), [REQ-LANDING-011](#req-landing-011-execution-reel-progressive-motion)

**Verification:** Manual: [Execution reel reduced-motion acceptance](../../landing/README.md#execution-reel-reduced-motion-acceptance)

**Status:** Implemented

---

### REQ-LANDING-013: Execution reel capture readiness

**Intent:** The deployed Execution reel can serve as the canonical source for deterministic GitHub README media without a capture-only duplicate.

**Applies To:** Maintainer

**Acceptance Criteria:**

1. The resolved reel is self-contained at a wide aspect suitable for GitHub GIF capture. <!-- @impl: landing/src/components/ExecutionReel.astro::data-readme-reel --> <!-- @manual -->
2. The reel provides meaningful first, transition, and final capture states. <!-- @impl: landing/src/components/ExecutionReel.astro::data-readme-reel --> <!-- @impl: landing/src/scripts/proof.ts::startFeed --> <!-- @manual -->
3. Reel content, entrance order, and typed activity sequencing are deterministic. <!-- @impl: landing/src/content/site.ts::EXECUTION --> <!-- @impl: landing/src/scripts/proof.ts::startFeed --> <!-- @manual -->

**Constraints:**

- README GIF encoding and asset replacement begin only after the landing implementation is reviewed, CI-green, deployed to integration, and visually approved.

**Priority:** P1

**Dependencies:** [REQ-LANDING-010](#req-landing-010-execution-overview-reel), [REQ-LANDING-011](#req-landing-011-execution-reel-progressive-motion)

**Verification:** Manual: [Execution reel capture acceptance](../../landing/README.md#execution-reel-capture-acceptance)

**Status:** Implemented

---

### REQ-LANDING-014: Execution reel responsive layout stability

**Intent:** The Execution reel remains contained and does not disturb surrounding content across supported viewport sizes.

**Applies To:** Visitor

**Acceptance Criteria:**

1. The side-by-side Hero-scale terminals remain readable and contained without horizontal page overflow at tablet and desktop widths, then share one switchable frame on narrow screens with JavaScript and stack without it. <!-- @impl: landing/src/styles/global.css::execution-reel --> <!-- @impl: landing/src/styles/global.css::execution-card --> <!-- @impl: landing/src/styles/global.css::execution-terminal --> <!-- @manual -->
2. With normal-motion JavaScript enhancement at mobile and tablet widths, the rendered Hero and both Execution terminals retain equal outer heights through their typing animations and responsive viewport-width changes. <!-- @impl: landing/src/scripts/feature-terminals.ts::reserveHeroFrame --> <!-- @impl: landing/src/scripts/proof.ts::syncExecutionFrames --> <!-- @impl: landing/src/styles/global.css::execution-terminal --> <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (REQ-LANDING-014: reserves the Hero frame at its tallest command across typing) --> <!-- @test: landing/src/__tests__/feature-terminals.script.test.ts (REQ-LANDING-014: keeps shuffled non-Hero terminals intrinsically sized) --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (matches the Hero frame and queues fractionally clipped context without visible resets) --> <!-- @manual -->
3. Each independently progressing transcript retains prior rows in a clipped scrolling log with the same contiguous line rhythm as the other landing-page terminals, never distributing spare body height between rows. <!-- @impl: landing/src/scripts/proof.ts::scrollFeedToEnd --> <!-- @impl: landing/src/styles/global.css::execution-terminal .transcript-feed --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (types the simulation to completion in a fixed scrolling log with final cursor) --> <!-- @manual -->
4. The completed active row, including a command prompt when applicable, reserves its wrapped height throughout typing without shifting the terminal or page. <!-- @impl: landing/src/scripts/proof.ts::typeFeedRow --> <!-- @impl: landing/src/styles/global.css::is-feed-typing --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (keeps wrapped row geometry reserved inside the fixed scrolling viewport) --> <!-- @manual -->
5. At mobile and tablet widths, normal motion reveals the largest approved context prefix that fits fully inside the synchronized frame together with one empty staged row for the first queued line. <!-- @impl: landing/src/scripts/proof.ts::prepareFeed --> <!-- @impl: landing/src/scripts/proof.ts::pendingFeedRow --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (matches the Hero frame and queues fractionally clipped context without visible resets) --> <!-- @manual -->
6. Every context row outside that opening prefix types in original order before the authored events, so the first append never skips hidden pre-event history. <!-- @impl: landing/src/scripts/proof.ts::startFeed --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (matches the Hero frame and queues fractionally clipped context without visible resets) --> <!-- @manual -->
7. All 40 owner-approved reel rows remain exact, including continuation evidence. <!-- @impl: landing/src/content/site.ts::EXECUTION --> <!-- @test: landing/src/__tests__/index-page.test.ts (keeps every owner-approved row in both coherent execution timelines) --> <!-- @manual -->

**Constraints:**

- Responsive behavior reuses the landing's existing breakpoints and spacing tokens.
- No-JavaScript and reduced-motion rendering keeps intrinsic frame sizing and the complete resolved viewport.
- The terminal body clips overflow and is not user-scrollable; only the scripted feed progression changes the log position. <!-- @impl: landing/src/styles/global.css::execution-terminal .terminal-body --> <!-- @impl: landing/src/scripts/proof.ts::scrollFeedToEnd --> <!-- @test: landing/src/__tests__/index-page.test.ts (sizes fixed scrolling logs from resolved then initial states without row gaps) --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (types the simulation to completion in a fixed scrolling log with final cursor) -->

**Priority:** P1

**Dependencies:** [REQ-LANDING-010](#req-landing-010-execution-overview-reel), [REQ-LANDING-011](#req-landing-011-execution-reel-progressive-motion)

**Verification:** Manual: [Execution reel responsive acceptance](../../landing/README.md#execution-reel-responsive-acceptance)

**Status:** Implemented

---

### REQ-LANDING-015: Execution reel merged-PR link

**Intent:** The software Execution transcript exposes its real merged Inference Mesh pull request as a safe, accessible terminal link.

**Applies To:** Visitor

**Acceptance Criteria:**

1. Only the exact approved PR #1 URL, appearing once as the final standalone line of its row, becomes interactive. <!-- @impl: landing/src/lib/execution-link.ts::approvedExecutionLinkStart --> <!-- @impl: landing/src/components/Transcript.astro::transcript-feed --> <!-- @impl: landing/src/scripts/proof.ts::parseFeed --> <!-- @test: landing/src/__tests__/components.test.ts (accepts exactly one approved PR URL as the final standalone transcript line) --> <!-- @test: landing/src/__tests__/execution-reel.script.test.ts (rejects a feed link other than the exact approved pull request) -->
2. The approved URL opens externally by pointer or keyboard. <!-- @impl: landing/src/components/Transcript.astro::transcript-feed --> <!-- @impl: landing/src/scripts/proof.ts::renderFeedRowText --> <!-- @test: landing/src/__tests__/components.test.ts (animate='feed' sizes from the first eight context rows while retaining complete semantic content) --> <!-- @test: landing/src/__tests__/index-page.test.ts (renders the real merged PR as a terminal-styled external link) -->
3. The link inherits terminal color and removes conventional link decoration. <!-- @impl: landing/src/styles/global.css::terminal-inline-link --> <!-- @test: landing/src/__tests__/index-page.test.ts (renders the real merged PR as a terminal-styled external link) -->
4. Keyboard focus on the approved link stays visible inside the terminal. <!-- @impl: landing/src/styles/global.css::transcript-feed-semantic --> <!-- @test: landing/src/__tests__/index-page.test.ts (renders the real merged PR as a terminal-styled external link) -->

**Constraints:**

- The visual animation copy stays out of the keyboard tab order; the complete semantic transcript owns keyboard activation.
- Parsed transcript data never supplies a URL to an HTML or DOM link sink.

**Priority:** P1

**Dependencies:** [REQ-LANDING-010](#req-landing-010-execution-overview-reel)

**Verification:** Automated: [components.test.ts](../../landing/src/__tests__/components.test.ts), [execution-reel.script.test.ts](../../landing/src/__tests__/execution-reel.script.test.ts), [index-page.test.ts](../../landing/src/__tests__/index-page.test.ts)

**Status:** Implemented

---

### REQ-LANDING-006: Enter-the-Matrix sign-in CTA

**Intent:** The public landing header presents its sign-in call to action as an on-theme Matrix-flavoured flourish that pays off the page's existing Metacortex / Thomas Anderson easter egg, while remaining an unmistakable and accessible sign-in entry point.

**Applies To:** User

**Acceptance Criteria:**

1. The landing header renders one sign-in CTA with the configured decode label and unchanged sign-in destination. <!-- @impl: landing/src/content/site.ts::HEADER_SIGN_IN --> <!-- @test: landing/src/__tests__/components.test.ts (renders one Enter-the-Matrix sign-in CTA: content-model label, aria-label, unchanged href, matrix modifier + hover-scramble hooks) -->
2. The CTA carries `aria-label="Sign in"` so its accessible name and purpose stay clear regardless of the visible flourish. <!-- @test: landing/src/__tests__/components.test.ts (header sign-in CTA (REQ-LANDING-006)) --> <!-- @manual -->
3. The CTA shows its text scramble on hover and focus. <!-- @impl: landing/src/components/Header.astro::nav-signin--matrix --> <!-- @impl: landing/src/styles/global.css::nav-signin--matrix --> <!-- @test: landing/src/__tests__/components.test.ts (header sign-in CTA (REQ-LANDING-006)) --> <!-- @manual -->
4. Without JavaScript or under reduced motion, the visible sign-in label remains static and readable. <!-- @impl: landing/src/components/Header.astro::nav-signin--matrix --> <!-- @impl: landing/src/scripts/scramble.ts::initScrambleHover --> <!-- @test: landing/src/__tests__/components.test.ts (header sign-in CTA (REQ-LANDING-006)) -->
5. During the hover decode the visible button chrome — an out-of-flow shell shrink-wrapping the churning glyphs — grows and shrinks with the churn frame, centered so growth spills symmetrically, while the CTA's in-flow layout box keeps its resting size. <!-- @impl: landing/src/scripts/scramble.ts::setupHoverElement --> <!-- @impl: landing/src/styles/global.css::scramble-shell --> <!-- @test: landing/src/__tests__/scramble.script.test.ts (REQ-LANDING-006: the hover-decode CTA hands its chrome to an out-of-flow shell that shrink-wraps the churn while an in-flow ghost holds the layout box) -->
6. The CTA animation leaves every navigation-link rectangle fixed. <!-- @impl: landing/src/styles/global.css::scramble-shell --> <!-- @manual: Compare visible sibling link rectangles before and during the hover decode in Landing sign-in accessibility acceptance. -->
7. The CTA uses the page's primary white. <!-- @impl: landing/src/styles/global.css::nav-signin--matrix --> <!-- @manual -->

**Constraints:**

- The visible flourish never removes the accessible or semantic sign-in meaning (aria-label kept, href unchanged).
- Client-side scramble is enhancement-only; the button is fully readable and usable without JavaScript and under reduced-motion.
- The CTA is content-sized at every breakpoint, with no reserved slot or width lock.
- A fixed in-flow anchor box and an out-of-flow growing shell keep sibling links stable.
- No new color or font: the CTA colour is the existing `--text-primary` token; no new animation system (reuses `scramble.ts`).

**Priority:** P3

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving)

**Verification:** Automated: [components.test.ts](../../landing/src/__tests__/components.test.ts), [scramble.script.test.ts](../../landing/src/__tests__/scramble.script.test.ts); Manual: [Landing sign-in accessibility acceptance](../../landing/README.md#landing-sign-in-accessibility-acceptance)

**Status:** Implemented

---

### REQ-LANDING-007: Browser IDE continuity band

**Intent:** Engineers can see the agent’s files, editor and integrated terminal together in the Browser IDE view of Workspace.

**Applies To:** User

**Acceptance Criteria:**

1. Offer Browser IDE between Code Mode and Tasks & Graphs in Workspace. Support buttons, arrow keys and swipes across the editor without opening photo controls. <!-- @impl: landing/src/components/Workspace.astro::CodeEditor --> <!-- @test: landing/src/__tests__/index-page.test.ts (places the browser IDE in Workspace on the shared terminal frame) --> <!-- @test: landing/src/__tests__/workspace.test.ts (crosses the live editor by keyboard and swipe without opening zoom or activating phone controls) -->
2. The band renders as the full VS Code workbench (an activity rail, an explorer file tree, and the editor) built on the shared `<Terminal>` chrome. <!-- @impl: landing/src/components/CodeEditor.astro::ce-tab --> <!-- @test: landing/src/__tests__/code-editor.test.ts (renders the full workbench: activity rail with an active item and the source-control change badge) -->
3. The editor tab carries the file name and an unsaved-change dot. <!-- @test: landing/src/__tests__/code-editor.test.ts (renders the VS Code chrome on the shared terminal frame with the editor tab + modified dot) --> <!-- @manual -->
4. The explorer renders the workspace file tree from the content model, one row per node, with the open file selected. <!-- @test: landing/src/__tests__/code-editor.test.ts (renders the explorer file tree with one row per model node and the open file selected) --> <!-- @manual -->
5. The band shows a calm, line-numbered code pane. Gutter generation must follow the [gutter-generation contract](../../landing/README.md#landing-ide-band-acceptance). <!-- @test: landing/src/__tests__/code-editor.test.ts (renders one line-numbered code row per source line) --> <!-- @manual -->
6. The integrated terminal command line uses the shared typed reel, one resting typed line, and the existing loop and shuffle streams. <!-- @impl: landing/src/components/CodeEditor.astro::ftLoop --> <!-- @test: landing/src/__tests__/code-editor.test.ts (wires the integrated terminal to the shared reel: data-ft-loop + data-ft-shuffle on the frame, resting log lines, one data-ft-typed line on the first beat) -->
7. The editor status bar carries the branch and caret-position segments from the content model and is the custom foot slot, not the default prose-caption foot. <!-- @impl: landing/src/components/CodeEditor.astro::ce-status --> <!-- @test: landing/src/__tests__/code-editor.test.ts (renders the editor status bar with the branch and caret-position segments) -->

**Constraints:**

- The band reuses the shared `<Terminal>` chrome and the `feature-terminals.ts` reel; it introduces no new animation system or terminal frame.
- No new color: the band reads as VS Code through shape (the rail, the file tree, the tab, the line-number gutter, the integrated terminal, the status bar); active-state accents use only the page's one locked accent, never VS Code blue.
- The workbench fills the width on desktop; the activity rail and explorer fold away on narrow viewports, leaving the editor and integrated terminal full-width on mobile.
- Client-side behavior is enhancement-only; the server-rendered resting state is fully legible, including under prefers-reduced-motion.

**Priority:** P3

**Dependencies:** [REQ-LANDING-001](#req-landing-001-mode-aware-public-landing-serving)

**Verification:** Automated: [code-editor.test.ts](../../landing/src/__tests__/code-editor.test.ts), [index-page.test.ts](../../landing/src/__tests__/index-page.test.ts); Manual: [Landing IDE band acceptance](../../landing/README.md#landing-ide-band-acceptance)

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
