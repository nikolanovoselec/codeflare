# Codeflare Landing

**Audience:** Landing contributors

**Owns:** landing composition, content/tokens, browser behavior, build output, and contact-route client integration.

**Does not own:** product-wide runtime, endpoint contracts/handlers, authentication, security controls, or Worker routing policy. Those remain in the canonical documentation lanes.

## Architecture

The landing package is a prerendered Astro application. The Worker serves its output at `/` for unauthenticated visitors when SaaS or onboarding landing mode is active; valid deployment-mode combinations belong to [Configuration](../documentation/lanes/configuration.md).

| Layer | Location | Responsibility |
|---|---|---|
| Design tokens | `src/styles/tokens.css` | Fonts, colors, accent, type/space scales, easing, and layout constants |
| Global styles | `src/styles/global.css` | Mobile-first layout and component styling resolved through tokens |
| Content | `src/content/site.ts` | Typed page copy and shared proof identifiers |
| Client integration | `src/config.ts` | Worker endpoints and application links consumed by the package |
| Browser behavior | `src/scripts/*.ts`, `src/lib/splash-*.ts` | Page-specific interaction, motion, WebGL, and contact behavior |
| Components | `src/components/*.astro` | Content-driven layout primitives, proof artifacts, forms, and login UI |
| Pages | `src/pages/*.astro` | Marketing, login, and privacy composition |

### Delivery walkthrough

Workspace follows the hero. Its tabs are Vibe Mode, Code Mode, Anatomy, Tasks & Graphs, Dashboard, Mobile and VS Code. The editor has no photo zoom or appearance wipes. The delivery graph, Eval, Memory, Infrastructure Operations and Security follow. The four-terminal recap is retired.

Pipeline shows six review results and a second view of the same PR during review. Select Agent activity to follow the three remaining reviewers. The results and live counters share one terminal. Both views stay readable without scripting.

A thin line beneath the site navigation tracks the 10 visible seconds before the next product. The coral icon above the terminal pauses or resumes automatic switching. Tapping the line or pressing Space on it also pauses or resumes. Arrow keys select a product. With reduced motion, activate the line to switch manually. The terminal edges stay aligned across product changes. Both introductions remain readable without JavaScript. Both heroes scroll a vertical reel and scramble the gradient headline. The [Inference Mesh demo](../assets/documentation/inference-mesh.gif) resumes “Inference latency audit” with `pi --session 54d0b803`. This isolated demo ID belongs to the example, not a visitor session. The follow-up uses one vLLM node serving [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B). The client uses the `codeflare-mesh` alias. First-token latency and tokens per second are illustrative, not benchmarks. The first token starts at 1.7 seconds. Both readings change every half second in the GIF and active hero. The page keeps the initial readings under reduced motion. The page keeps the whole transcript visible and brightens each event in turn instead of downloading a GIF. Prompts shuffle on page load.

The frameless delivery graph shows two routes back to execution: a reopened task and remediation after review. Both use the same return icon. On phones, the short return starts at the Validator heading. Keep 16px of straight line between its arrowhead and the bend. The coral highlight advances every 2.3 seconds and follows the outer return back to execution. Reduced motion keeps the complete diagram with execution highlighted. The [evaluation animation](../assets/documentation/eval-engineering.gif) illustrates scope drift. The [memory animation](../assets/documentation/memory-engineering.gif) follows a retry decision into another session. Both use responsive text on the page, reveal one row every 1.15 seconds in view and hold the final result for four seconds. Without motion the complete sequence stays visible.

Workspace images are styled reconstructions using Enterprise Integration captures, demo conversations and staged repository activity. Export matching lossless WebP pairs at 3× density: 3840 × 2400 on desktop and 1236 × 2676 on phones. Render text at the target density instead of enlarging an existing screenshot.

Astro generates smaller WebP variants at build time. Keep `sizes` aligned with the gallery widths so the browser can choose by display density. Full-resolution links and zoom use the original capture. The Worker caches fingerprinted `/landing/_astro/` files for one year; changed images get new URLs. Only the visible group loads its blue layer automatically, and only with motion enabled. Selecting Blue in Anatomy also loads that image on demand.

The gallery never advances on its own. Paired stills demonstrate coral and blue appearances with a diagonal wipe. Vibe, Anatomy and Dashboard text change from JetBrains Mono to Atkinson Hyperlegible. The terminal stays in JetBrains Mono. At capture size, use 14px JetBrains Mono and 15.5px Atkinson Hyperlegible for matching lowercase heights. Keep 23px line spacing in chat and terminal text, with identical line breaks across themes. Use regular white text on deep blue and black text on coral. Mobile groups Chat, Tasks and Storage Browser. A single diagonal crosses all three together and returns every ten seconds. Each opens separately in its dominant theme. On narrow screens, choose a screenshot by name or swipe between them. Without scripting each image links directly to the full capture.

### Browser logic

Marketing-only modules (`scramble`, `splash`, `proof`, `type-on-view`, `reveal`, `agentfoot`, feature terminals, and orchestration) run only on `index.astro`. `contact-controller.ts` owns form submission behavior. `login.ts` alone interprets the Worker's OAuth status/error response on the login page.

The marketing page server-renders its stable final state. WebGL, motion, and proof sequences are enhancements: reduced motion, unavailable WebGL, context loss, or coarse-pointer backgrounding retires the flare canvas to the CSS surface. Desktop backgrounding pauses the flare and resumes it on return. Login and privacy keep a clean static first paint and do not load the marketing motion system.

## Design

The package implements a calm enterprise dark-tech system with one accent, content-owned copy, token-owned values, and composition-only pages. Sans-serif carries prose; monospace is reserved for terminal/proof artifacts. The index-only `src/styles/onboarding.css` defines three Inter roles. At 320, 390, 820 and 1360 px, verify upright Inter (`font-style: normal`) for all three roles, including controls, outside heroes, terminals and animated media. Check heading/subtitle/body weights 680/550/400 and size/line-height 42/46, 20/28, 16/24 (through 640 px: 29/33, 18/26, 16/24). Check open FAQ rows, gallery tabs, navigation and contact controls for clipping. Check 8 px within groups, 16 px from title to subtitle, 24 px before controls or visuals and 32 px between blocks. Adjacent bands contribute 48 px each, 32 px on phones. Compare heroes, terminals and animated images with the stylesheet disabled. Layouts remain mobile-first and every motion path yields under `prefers-reduced-motion`.

Current visual details and proof content are source-owned by `src/content/site.ts`, components, and token files rather than duplicated as a prose inventory here. System-wide landing behavior and requirements remain in [Architecture](../documentation/lanes/architecture.md#landing-implementation) and the [Landing SDD domain](../sdd/spec/landing.md).

## Build & serving

`astro build` writes to `../web-ui/dist/landing/` with base `/landing`, which the Worker's existing static-assets binding serves. Build order is significant: build `web-ui` first because it replaces `dist/`, then build `landing`. Astro renders the pages, but no client-side JavaScript framework ships to the browser; interactive behavior uses the package's focused TypeScript modules.

The package consumes `POST /public/contact` and `GET /public/contact-config` through `src/config.ts`. Exact request, response, rate-limit, and failure contracts belong to the [API Reference](../documentation/lanes/api-reference.md#public-landing).

<a id="backend-contract"></a>
## Runtime boundary

Landing source never owns authentication or contact-handler policy. The Worker decides whether landing assets are eligible, validates Turnstile and outbound relay configuration, and returns the public API contracts. The package owns only how those contracts are called and rendered.

<a id="tests"></a>
## Develop and verify

From `landing/`:

```sh
npm install
npm run dev
npm test
npm run build
```

- `npm run dev` starts Astro's package development server.
- `npm test` runs behavioral component, composition, metadata, and browser-script tests.
- `npm run build` must produce the `/landing` output after the frontend build order described above.

Tests assert rendered structure, behavior, and focused content passthrough rather than treating broad marketing copy as the contract. Protected deployment claims remain manual/browser evidence owned by [CI/CD](../documentation/lanes/ci-cd.md), not package-source regexes.

## Manual browser acceptance

Use existing approved targets and content. Protected access, authentication, delivery and writes need separate current authorization. These are observation methods, not execution evidence; missing prerequisites remain unverified. CI, deployment, promotion and capture/asset-replacement approval remain separately owned.

### Landing responsive navigation acceptance

Check [Design](#design) for the responsive typography and spacing values at each width.

For [REQ-LANDING-001](../sdd/spec/landing.md#req-landing-001-public-landing-content-and-interaction) AC2–AC4 and [REQ-LANDING-022](../sdd/spec/landing.md#req-landing-022-landing-header) AC1–AC3, inspect mobile, tablet and desktop breakpoints with normal motion, reduced motion and JavaScript disabled. Trigger terminal proofs, capability text, orchestration, reveals and flare; complete resting content must remain present without JavaScript and readable under reduced motion. At 900px and above, confirm the Workspace, Delivery, Eval, Memory, and Security header links are visible and keyboard-operable. Below 900px, confirm those shortcuts are hidden, their sections are still present, and Sign in remains visible. Check that the header square wipes diagonally from coral to blue and back without shifting the wordmark or changing the link target. Hover or tab to the lowercase wordmark. Its letters shuffle once and settle from left to right. With reduced motion, check that the wordmark stays still and the square stays coral. Keyboard-traverse the controls shown at each width; check destinations and unintended clipping or overlap. Do not submit contact or authenticate without separate approval.

Compare each `~/` label with its section start and title. Check that the tenancy introduction follows the ledger and precedes Environment, Inference and Agent tools.

For [REQ-LANDING-018](../sdd/spec/landing.md#req-landing-018-delivery-and-pipeline-walkthrough) AC2–AC3, check Define and Release beside the execution sequence on desktop and above it on a phone. At phone width, follow the short return from the Validator heading. Measure 16px of straight line between the arrowhead and the bend. On both layouts watch a complete cycle: coral moves from execution to validation, review and triage, then follows the outer remediation path back to execution. With reduced motion all stages and both returns must remain legible and still.

For [REQ-LANDING-005](../sdd/spec/landing.md#req-landing-005-inference-mesh-family-hero) AC2 and AC5–AC7 and [REQ-LANDING-020](../sdd/spec/landing.md#req-landing-020-product-hero-switching) AC7, select Mesh. Check that the full transcript stays visible as events brighten in order, the session name is coral and the cached-prefix answer orange. Compare the scale, gradient and scramble with Codeflare. Check that both simulated readings change every half second over ten seconds in the hero and linked GIF. Switch on reduced motion mid-scramble: the headline, attribute, command and readings must settle immediately, starting at **private**, **1.7 s** and **58 tokens/s**. Switch back and check that the readings resume at the same pace.

For [REQ-LANDING-020](../sdd/spec/landing.md#req-landing-020-product-hero-switching) AC4–AC6, compare both heroes at phone, tablet and desktop widths, including 850px and 851px. Switch with Home and End on the progress line, then watch a timed change. Compare the first visible letters of “The agentic” and “Your” to the left edges of their headings. Both lines must start flush left and share a baseline. Each rotating word should immediately follow its own prefix. The headings, descriptions, links, terminal edges and captions must stay in place even when one product needs an extra line. Repeat manual selection with reduced motion.

For [REQ-LANDING-019](../sdd/spec/landing.md#req-landing-019-workspace-gallery) AC1–AC5, select all seven views with the arrow keys. Confirm the focused selection has both an outline and the only coral underline. Click another tab, then swipe in both directions. Check that only the selected tab stays underlined. Tap Vibe, then swipe right to VS Code. Only VS Code should have a coral underline. Swipe left and verify that only Vibe is underlined.

On a portrait phone, scroll a landscape screenshot into view. White ROTATE stays still. PHONE uses the same scramble, decrypt and swap as the hero’s “a coding assistant.” (63 frames at 50 ms each). It goes from coral to blue, holds the settled blue word for three seconds, then repeats the effect back to coral. The hint then fades out immediately and does not repeat on that shot. Check that tapping through the hint opens zoom and turning the phone sideways dismisses it. Verify no hint on Mobile, VS Code, desktop, zoom or with reduced motion.

In Anatomy, check Auto, Coral and Blue. Enlarge each set, including with reduced motion. Verify 13 coral and 12 blue labels on the same collapsed interface without notifications. Check “Chat & History” and “File Browser”, with the latter guide entering from the right.

Compare Anatomy labels with the displayed terminal text size. At 1280 × 800, Vibe, Anatomy and Dashboard should use 14px JetBrains Mono on coral and 15.5px Atkinson Hyperlegible on blue with matching lowercase heights. Code Mode must retain JetBrains Mono in both themes.

At 3× device density, inspect both themes in the gallery and in full-resolution zoom. Compare fine strokes in labels and text against the original 3840 × 2400 desktop and 1236 × 2676 phone captures. Reject blurred or pixelated upscales.

Compare Vibe and Code Mode in both themes at 1280 × 800. The workspace spans x=40 to x=1240, the header controls center at y=44, the tabs begin at y=68 and the first prompt begins at y=150. Open an image by pointer and keyboard. On phone and desktop, ensure the full focus indicator fits around Close and Full resolution without touching the image. Press Escape to return focus. Without scripting, verify every caption and image link remains available.

### Landing mobile metadata acceptance

For REQ-LANDING-003 AC7, inspect the served document head. Verify `theme-color` and `apple-touch-icon` match BaseLayout and the referenced icon loads. Pass only if both declarations and the icon resolve. Do not install the site or infer all mobile share/install UIs are qualified from markup.

### Landing login transition acceptance

For REQ-LANDING-004 AC3, use a browser supporting cross-document view transitions on an approved same-origin landing/login pair. Follow sign-in and return as full-page navigations; inspect both documents for the opt-in. Pass only if both opt in and navigation neither flashes an unstyled/light page nor hides required content. Reduced motion must retain static readability. Unsupported browsers or cross-origin provider redirects need no invented animation; protected login requires separate approval.

### Infrastructure Operations acceptance

For REQ-LANDING-010, check the single five-line example between Memory and Security. On desktop the terminal sits beside the copy. On phones it follows the copy. The last line types on entry. With reduced motion or no JavaScript the full rescan result stays readable. Check that Context retains only the web-reading example.

### Landing sign-in accessibility acceptance

For REQ-LANDING-006 AC2–AC4 and AC6–AC7, keyboard-focus the header CTA: its accessible name must remain Sign in. Hover/focus to trigger scrambling; compare primary-white color and unchanged destination. On a viewport with visible sibling links, compare their rendered rectangles before and during decoding. Repeat with reduced motion and without JavaScript: the label must remain static and readable. Authentication is not part of this check.

### Landing IDE band acceptance

For REQ-LANDING-007 AC3–AC5, select VS Code in Workspace on desktop and mobile. Compare tab filename, unsaved dot, explorer/open-file selection and source lines with the content model. Pass only if every model node has one explorer row and the calm pane has sequential legible gutter numbers from the existing CSS counter, not hardcoded markup. Mobile's folded explorer is intentional; inspect its desktop state, not a fictional toggle. Repeat no-JavaScript/reduced-motion resting readability. This simulation is not live editor acceptance.

## Canonical references

- [Architecture — Landing implementation](../documentation/lanes/architecture.md#landing-implementation)
- [API Reference — Public Landing](../documentation/lanes/api-reference.md#public-landing)
- [Security](../documentation/lanes/security.md)
- [Landing requirements](../sdd/spec/landing.md)
- [Documentation router](../documentation/README.md)
