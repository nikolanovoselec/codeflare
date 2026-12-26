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

Workspace follows the hero. Its tabs are Anatomy, Vibe Mode, Code Mode, VS Code, Tasks & Graphs, Dashboard and Mobile. At widths up to 750px, Mobile moves to the front. VS Code uses the same gallery behavior with light and dark captures. The delivery graph, Eval, Memory, Infrastructure Operations and Security follow. The four-terminal recap is retired.

Pipeline shows six review results and a second view of the same PR during review. Select Agent activity to follow the three remaining reviewers. The results and live counters share one terminal. Both views stay readable without scripting.

A thin line beneath the site navigation tracks the 10 visible seconds before the next product. The coral icon above the terminal pauses or resumes automatic switching. Tapping the line or pressing Space on it also pauses or resumes. Arrow keys select a product. With reduced motion, activate the line to switch manually. The terminal edges stay aligned across product changes. Both introductions remain readable without JavaScript. Both heroes scroll a vertical reel and scramble the gradient headline. The [Inference Mesh demo](../assets/documentation/inference-mesh.gif) resumes “Inference latency audit” with `pi --session 54d0b803`. This isolated demo ID belongs to the example, not a visitor session. The follow-up uses one vLLM node serving [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B). The client uses the `codeflare-mesh` alias. First-token latency and tokens per second are illustrative, not benchmarks. The first token starts at 1.7 seconds. Both readings change every half second in the GIF and active hero. The page keeps the initial readings under reduced motion. The page keeps the whole transcript visible and brightens each event in turn instead of downloading a GIF. Prompts shuffle on page load.

The frameless delivery graph shows two routes back to execution: a reopened task and remediation after review. Both use the same return icon. On phones, the short return starts at the Validator heading. Keep 16px of straight line between its arrowhead and the bend. The coral highlight advances every 2.3 seconds and follows the outer return back to execution. Reduced motion keeps the complete diagram with execution highlighted. The [evaluation animation](../assets/documentation/eval-engineering.gif) illustrates scope drift. The [memory animation](../assets/documentation/memory-engineering.gif) follows a retry decision into another session. Both use responsive text on the page, reveal one row every 1.15 seconds in view and hold the final result for four seconds. Without motion the complete sequence stays visible.

Vibe Mode and Code Mode replay real session excerpts as browser text, not video or a sequence of screenshots. SessionReplay renders the shell and content. The browser types prompts, scrolls and reveals responses on a shared clock for each pair of themes. At 1080px, use 16px for Atkinson Hyperlegible blue Chat (including the reopened Dashboard session) and 15px for Intel One Mono coral Chat. Terminal output scales from the native 14px glyphs on 21px rows at 1184px, Intel One Mono on coral and JetBrains Mono on blue. At a 343px phone width, use about 12.2px coral and 13.7px blue for both speakers. Check the same font, size and leading behind the Tasks and Storage panels as in Chat. Each data-input cue marks Send. Drafts type at 10–14 characters a second. The completed draft remains in the composer with a blinking caret for 1.5 seconds before Send, longer during the Anatomy label tour. The first reply or tool action follows 0.8–1.2 seconds later. Other data-type cues start short response bursts (about 41 characters per second). Reuse the app’s WOFF2 files and the landing page’s existing JetBrains variable font. Vibe pairs a beginner launching a waitlist page with API documentation discovery using a sitemap, OpenAPI and optional llms.txt. Code opens on the verified `7bc967bf` diff and push to `develop`. The transcript summarizes launch and remediation separately. Four PR #1813 agents run above the editor. The coral replay summarizes failed Host shard 4 (run 51649609632) in joint triage and begins remediation with the fixture edit from `24bd8705`. The blue replay checks HTTP/HTTPS read-only. Both terminals scroll output above a persistent prompt. Timings are compressed and idle waits trimmed. The timeout reflects one request, not service health. Do not publish private findings, raw captures or identifiers.

Change replay fonts in the **Replay font choices** block in [Workspace.astro](src/components/Workspace.astro). The two `--replay-vibe-*` variables set each theme’s UI family. Header titles and tabs use `--replay-title-size` and `--replay-tab-size` across views. `--replay-terminal` controls both terminal grids independently; keep it monospace. For a new face, declare its local files above the block and retain a fallback. Both speakers inherit the same scene typography, including prompts over the VS Code, Tasks and mobile captures. No timeline edits are needed.

Select and copy text as it appears. Playback holds while text is selected. Drag the diagonal divider or use arrows and Home/End. Tap a side to reveal it; phones start on coral. Tap the fully revealed view or press Enter on the image to zoom without a separate button. Manual exploration holds the view until playback resumes. Only active, visible demos animate. Reduced motion uses stills; both original full-size poster links remain available without scripting.

Except for these demos and the real VS Code captures, workspace images are styled reconstructions using Enterprise Integration captures, demo conversations and staged repository activity. Export matching lossless WebP pairs at 3× density: 3840 × 2400 on desktop and 1236 × 2676 on phones. Render text at the target density instead of enlarging an existing screenshot.

Astro generates smaller WebP variants at build time. Keep `sizes` aligned with the gallery widths so the browser can choose by display density. Full-resolution links and zoom use the original capture. The Worker caches fingerprinted `/landing/_astro/` files for one year; changed images get new URLs. Only the visible group loads its blue layer. VS Code pairs the light capture with a coral frame and the dark capture with a blue frame. The welcome copy and terminal spacing are edited for the gallery.

All seven views share a draggable diagonal. Use 22 visible seconds per view, including each phone inline and enlarged, except 33.5 for Code Mode and 26 for Dashboard. On touch, divider drags keep progress running. New turns type in the composer before moving to the right edge of the conversation, even while the agent is still streaming. Tap either theme to open it in one step. [WorkspaceStory](src/components/WorkspaceStory.astro) overlays browser text and focus cues on existing captures. Anatomy types the payment question on coral and the read-only VMware inventory request on blue from the same left input margin over the first four seconds while tracing the label guides; VS Code replays the patch rollout on light and checkout recovery on dark in its right terminal. Tasks shows the two prerequisites arriving before concurrency testing. Match the Pi Web popup at 338×311 for five rows on desktop, with a 6px gap over the task button. On phones, Tasks sits flush with the visible frame’s bottom edge and closes before the next draft. Pause means pending or blocked, play means in progress, and completed tasks move last. Blue instead stages a VMware migration to EC2. Its preview unlocks landing zone planning, not a live change. Only coral opens the Dashboard session menu. Coral replays Stop, pending consolidation, memory consolidation and shutdown. Blue selects Code in the native mode menu, scrolls to the GitHub and Storage browsers, switches back to Vibe, opens Settings, scrolls the real Appearance drawer 104px at its native 1280×800 size, expands Session Defaults and reopens the checkout session. Use 3× crops of the actual 440px drawer, not redrawn controls. Keep context visible across loop resets. Scroll earlier turns as new work arrives. Open Vibe on the answered beginner questionnaire and the developer portal brief. Finish both explanations by 12 seconds while the next request is being typed. Open Code on the diff and the completed curl response, with the push and interpretation still to come. In Dashboard and the mobile panels, show the pointer or touch that selects the session or opens the panel. No live requests run against the example projects. On wide screens one diagonal crosses all phones. Drag across Tasks at tablet width: the handle must stay on the line, including after resize. Compare Anatomy typing to the top-left inset of the Vibe composer. Drag through partial splits and check that callouts disappear whole. Inspect the reply rails mid-sentence before the next line appears. Check all four Tasks editor edges across both drafts and the popup transition. Drag through the coral Vibe transcript and check that all requests keep one fixed right edge. Start Chat, Tasks and Storage together on wide screens. Check that both touch cues appear while the first question is typing. The third phone uses the native session picker and Pi #23 terminal controls. Align the header with the other phones and check that the picker obscures Storage. Inspect the live Working spinner and elapsed time through pause and reset. Coral replays a staged checkout example using the running reviewer widget from a 56-column terminal; blue plans rollback for the VMware P-31 to EC2 pilot. Narrow screens advance through Chat, Tasks and Storage before Anatomy. Enlarging any view keeps the animation active over the full-resolution asset. Only the chosen phone opens. Reduced motion retains stills.

Check the longest Tasks draft just before Send at 3.3 seconds: the outline must enclose all lines and caret above the toolbar. Check the label and chevron share a center line at both split extremes. Compare both Dashboard turns in each theme for matching font, weight, size and leading.

Check every view at 21 and 21.8 seconds (32.5 and 33.3 in Code Mode, 25 and 25.8 on Dashboard), on both sides of the divider. Follow each initial request into execution: Anatomy expands to chat, the launch page and API discovery conversations proceed to implementation, both Code commands gain characters independently of their clocks, the IDE writes the next change only in its small terminal, Tasks drafts a contract or checks subnet overlap, and Dashboard saves a handoff before Stop or resumes checkout. Check the last line is still advancing at the cut and clear of the prompt. Session cards use dark text on bright coral, terminal requests white on darker fills.

### Browser logic

Marketing-only modules (`scramble`, `splash`, `proof`, `type-on-view`, `reveal`, `agentfoot`, feature terminals, and orchestration) run only on `index.astro`. `contact-controller.ts` owns form submission behavior. `login.ts` alone interprets the Worker's OAuth status/error response on the login page.

The marketing page server-renders its stable final state. WebGL, motion, and proof sequences are enhancements: reduced motion, unavailable WebGL, context loss, or coarse-pointer backgrounding retires the flare canvas to the CSS surface. Desktop backgrounding pauses the flare and resumes it on return. Login and privacy keep a clean static first paint and do not load the marketing motion system.

## Design

The package implements a calm enterprise dark-tech system with one accent, content-owned copy, token-owned values, and composition-only pages. Sans-serif carries prose; monospace is reserved for terminal/proof artifacts. The index-only `src/styles/onboarding.css` defines three Inter roles. At 320, 390, 820 and 1360 px, verify upright Inter (`font-style: normal`) for all three roles, including controls, outside hero display text, terminals and animated media. Hero descriptions use the subtitle style and their links use the control style. Check heading/subtitle/body weights 680/550/400 and size/line-height 42/46, 20/28, 16/24 (through 640 px: 29/33, 18/26, 16/24). Check open FAQ rows, gallery tabs, navigation and contact controls for clipping. Check 8 px within groups, 16 px from title to subtitle, 24 px before controls or visuals and 32 px between blocks. Adjacent bands contribute 48 px each, 32 px on phones. Compare hero display text and animated images with the index stylesheet disabled. Check all 14 terminal panels for 14px JetBrains Mono primary text at every width. Use 11.52px for titles, results and counters, and 10.4px for footers, column labels and state badges. At 320px and 760px, check ledger values, totals and both Pipeline views for clipping or overlap. Layouts remain mobile-first and every motion path yields under `prefers-reduced-motion`.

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

### Gallery speakers and submissions

On the hosted page, inspect coral and blue inline and enlarged. Check Anatomy, Vibe, Code, the VS Code terminal, Tasks, both Dashboard turns and all three phone panels, including the chat behind overlays.

- For REQ-LANDING-026 AC5, match computed family, size and line height across draft, submission and reply. Expect Intel One Mono on coral chat, larger Atkinson Hyperlegible on blue and JetBrains Mono in terminals.

For [REQ-LANDING-030](../sdd/spec/landing.md#req-landing-030-gallery-prompt-submission), use the browser’s animation timeline at normal speed. Check each turn in the views above, including follow-ups typed while a reply streams:

1. Count new characters over a second of continuous typing in the active composer. Expect 10–14.
2. From the last character to Send, check that the complete draft stays visible for 1.5 seconds and the caret alternates between visible and hidden. In Anatomy, keep watching through the remaining labels before Send.
3. Before Send, expect no empty message outline. At Send, the editor clears and the same text appears at the full conversation’s right inset, not the reply column’s.
4. Measure from Send to the first visible character of the new reply or the start of its tool action. Expect 0.8–1.2 seconds. Do not count the Working indicator or text still arriving from the previous turn.

### Landing responsive navigation acceptance

Check [Design](#design) for the responsive typography and spacing values at each width.

For [REQ-LANDING-001](../sdd/spec/landing.md#req-landing-001-public-landing-content-and-interaction) AC2–AC4 and AC6–AC7 and [REQ-LANDING-022](../sdd/spec/landing.md#req-landing-022-landing-header) AC1–AC4, inspect mobile, tablet and desktop breakpoints with normal motion, reduced motion and JavaScript disabled. Trigger terminal proofs, capability text, orchestration, reveals and flare; complete resting content must remain present without JavaScript and readable under reduced motion. At 900px and above, confirm the Workspace, Delivery, Eval, Memory, and Security header links are visible and keyboard-operable. Below 900px, confirm those shortcuts are hidden, their sections are still present, and Sign in remains visible. At rest, compare the full header at 100% and 130% zoom. The lowercase wordmark and visible sign-in label should share a baseline with the visible shortcuts and look centered against the square and arrow. At the same viewport, zoom and font settings, compare against the pre-change header. The square must stay in place and the button and arrow must keep their vertical positions. At 640px and below, expect a narrower button for Sign in. Check that the header square wipes diagonally from coral to blue and back without shifting the wordmark or changing the link target. Hover or tab to the lowercase wordmark. Its letters shuffle once and settle from left to right. With reduced motion, check that the wordmark stays still and the square stays coral. Keyboard-traverse the controls shown at each width; check destinations and unintended clipping or overlap. Do not submit contact or authenticate without separate approval.

Compare each `~/` label with its section start and title. Check that the tenancy introduction follows the ledger and precedes Environment, Inference and Agent tools.

For [REQ-LANDING-018](../sdd/spec/landing.md#req-landing-018-delivery-and-pipeline-walkthrough) AC2–AC3, compare the Delivery heading and Define column with the Workspace left edge, including just below 971px. Check Define and Release beside the execution sequence on desktop and above it on a phone. At phone width, follow the short return from the Validator heading. Measure 16px of straight line between the arrowhead and the bend. On both layouts watch a complete cycle: coral moves from execution to validation, review and triage, then follows the outer remediation path back to execution. With reduced motion all stages and both returns must remain legible and still.

For [REQ-LANDING-005](../sdd/spec/landing.md#req-landing-005-inference-mesh-family-hero) AC2 and AC5–AC7 and [REQ-LANDING-020](../sdd/spec/landing.md#req-landing-020-product-hero-switching) AC7, select Mesh. Check that the full transcript stays visible as events brighten in order, the session name is coral and the cached-prefix answer orange. Compare the scale, gradient and scramble with Codeflare. Check that both simulated readings change every half second over ten seconds in the hero and linked GIF. Switch on reduced motion mid-scramble: the headline, attribute, command and readings must settle immediately, starting at **private**, **1.7 s** and **58 tokens/s**. Switch back and check that the readings resume at the same pace.

For [REQ-LANDING-020](../sdd/spec/landing.md#req-landing-020-product-hero-switching) AC4–AC6 and [REQ-LANDING-024](../sdd/spec/landing.md#req-landing-024-hero-tagline-placement), compare both heroes at phone, tablet and desktop widths, including 850px and 851px. Switch with Home and End on the progress line, then watch a timed change. Compare the first visible letters of “The agentic” and “Your” to the left edges of their headings. Both lines must start flush left and share a baseline. Each rotating word should immediately follow its own prefix. Compare the distance from the bottom of the unchanged navigation to the top of a settled word against the previous layout at the same width. It should be about half as large. Watch a full rotation for clipping and overlap. The headings, descriptions, links, terminal edges and captions must stay in place even when one product needs an extra line. At 320px, 435px and 850px, watch every command type and clear in both transcripts. Check that the Mesh text size and standard line spacing stay constant, each row fits one line, and neither transcript leaves a blank line above the footer. At 851px, 980px, 1024px, 1440px and 1920px, compare the last command with the footer during typing and product switches. Only the normal bottom padding should separate them, even when the headline column is taller. At 851px, repeat with 0px, 15px and 17px reserved for a vertical scrollbar. Check that the status fields stay on one line and both terminal frames and captions align. Repeat manual selection with reduced motion.

For [REQ-LANDING-019](../sdd/spec/landing.md#req-landing-019-workspace-gallery) AC1–AC7, [playback](../sdd/spec/landing.md#req-landing-023-gallery-playback-and-controls), [comparison](../sdd/spec/landing.md#req-landing-026-comparison-and-presentation), [terminal playback](../sdd/spec/landing.md#req-landing-027-conversation-and-terminal-playback) and [session stories](../sdd/spec/landing.md#req-landing-028-task-and-session-stories), select all seven views with the arrow keys. Confirm the focused selection has both an outline and the only coral underline. Click another tab, then swipe in both directions. Check that only the selected tab stays underlined. Drag anywhere on the image, inline and enlarged. The split must move by the drag distance without jumping, opening zoom or changing views. Vertical scrolling must still work. Use the arrow keys to wrap in either direction. Automatic advances fade out over 420ms. The next image fades in and rises 12px over 560ms on automatic and direct changes. On a phone, let Chat advance to Tasks and then Storage Browser. Check the caption, progress and pause control below each photograph.

For REQ-LANDING-023 AC6, focus Chat with the keyboard, scroll until the top of the photograph is just above the viewport and let scrolling settle. Note the page scroll position. Let playback advance to Tasks and confirm keyboard focus follows the photograph without changing the scroll position.

On a portrait phone, scroll a landscape screenshot into view. White ROTATE stays still. PHONE uses the same scramble, decrypt and swap as the hero’s “a coding assistant.” (63 frames at 50 ms each). Shuffle once from coral to blue. The hint then fades out immediately and does not repeat on that shot. Check that tapping through the hint opens zoom and turning the phone sideways dismisses it. Verify no hint on Mobile, desktop, zoom or with reduced motion.

In Anatomy, verify a plain caption instead of appearance and enlargement buttons. Open the photograph at each end of the split and leave it enlarged beyond the next cycle. Verify that neither the view nor the theme advances. With reduced motion, check manual navigation and static enlargement. Verify 13 coral and 12 blue labels on the same collapsed interface without notifications. Check “Chat & History” and “File Browser”, with the latter guide entering from the right.

In both Code Mode themes, check terminal blocks to the right edge without a scrollbar. On desktop coral, start and reset with the diff visible. Watch “Push” type from the first character, then “Push all local changes” by 2s. The full request ending in “merge to main once everything is ready” must fit by 8.5s and stay until Send at 10s. The launch message must finish before the first reviewer appears at 14.5s. Watch four rows above the prompt: spinners, names and the Working label stay in place as each activity becomes a result. The count drops from four to one and clears at 24s. All four results stay until 25.5s, then clear before joint triage and remediation. Repeat enlarged and through reset. On the third phone compare the roughly 56-column JetBrains Mono grid, one-row tool padding and live model and usage lines with the native reference. Check the latest output remains above the prompt while the transcript grows. On coral compare the running Agents tree with a 56-column Pi session: two activity rows, one completed check alongside the remaining active reviewer, then results in history. Check the running count falls from two to one and clears. At 320px and 436px, inspect both terminal themes inline and enlarged: the last status row must end above the rounded corners. Follow the bottom outline of Tasks, Sessions and Storage around both corners without a cut-off stroke.

On the Chat phone in both colors, watch the first draft and the loop reset. Neither edge should show a message line. The right accent appears on Send. The gray left line starts with the reply and grows only alongside visible entries. At 14s in the three-phone view, check that the follow-up’s right border ends with the message and no gray line appears below it before the first reply character. Watch both reply entries stream into Chat and Tasks in coral and blue, inline and enlarged. The gray line must end at the last visible line of text as each entry grows. No borders from the underlying photograph should show through.

Compare the desktop Tasks popup and all three phone overlays with Codeflare. Check the 90% backing, single dimmer, heading insets and accented icons. Pause just before each overlay closes. Its controls and border must stay opaque until the panel disappears. As the desktop list grows, the popup stays anchored above Tasks. The phone sheet closes before the next draft. On the third phone, inspect the opening and settled Storage Browser in both colors. The fine top edge must connect both rounded corners to the sides above the handle, including at narrow widths and through the split. At each divider endpoint, check that the grip leaves Sync now and Refresh fully visible inline and enlarged.

At 13s on Mobile, check both colors: the Chat and Tasks drafts must leave the bottom edge and attachment visible, and the Working spinner and label must interrupt the third phone’s top prompt border, not the typing line or the elapsed clock below. Check the Terminal 1 tab, full-cell cursor and uninterrupted border with + done during the first draft. During the blue follow-up at 15s, typing and Working must coexist. Check again on entry and submission. Check both desktop terminals at 21s for the same separation.

In blue Code Mode, pause at 1.8s, 4s and 6s. The left edge must end at the bottom of the header, HTTP row and HTTPS row respectively. Check the reset and compare the complete five-column coral triage table at 26.5s.

Compare both Vibe footers with the Enterprise Integration model picker. Reasoning immediately follows the model text and padding. Center only Tasks, Validator, Loop and Goal on wide shots. Check the blue Reasoning guide and all four coral workflow guides; inspect both mobile captures for the compact row.

Compare Anatomy labels with the displayed terminal text size. At 1280 × 800, Anatomy and Dashboard should use 14px JetBrains Mono on coral and 15.5px Atkinson Hyperlegible on blue with matching lowercase heights. Code Mode must retain JetBrains Mono in both themes.

At 3× device density, inspect both themes in the gallery and in full-resolution zoom. Compare fine strokes in labels and text against the original 3840 × 2400 desktop and 1236 × 2676 phone captures. Reject blurred or pixelated upscales.

Compare Anatomy, Vibe, Code, Tasks and Dashboard in both themes at an equal 1280px image width. The collapsed Anatomy header stays inside its annotated frame. On Dashboard, Profile, Operators and Settings sit together with no missing slots. Watch the pointer hit the mode chevron, both menu choices and Settings. Check all six actions return in the reopened session. The Dashboard Code Mode band is a 3× crop of the built web-ui Dashboard with demo store data (1440 × 960 viewport, 1024px content, Atkinson). Check the GitHub toolbar and visibility/size columns and the Storage toolbar and four root folders at 7s. The workspace spans x=40 to x=1240, the header controls center at y=44, the tabs begin at y=68 and the first prompt begins at y=150. Open an image by pointer and keyboard. On phone and desktop, check portrait and landscape images against the shaded page without a surrounding panel. Confirm the only control, coral Close, sits above the image’s top-right corner and its focus indicator clears the image. In a short landscape viewport with enlarged browser text, confirm the full photo and focused Close fit together without scrolling the dialog. Repeat at 375 × 400 CSS pixels with 40px root text and a tall Mobile screenshot. While enlarged, scroll with a wheel and swipe vertically on a phone. Press Escape or Close and confirm the underlying page stayed at the same position and focus returned to the photograph. Without scripting, verify every caption and image link remains available.

Open `#inference-mesh` directly, pause playback, then navigate to `#codeflare` and back and forward. Confirm the correct introduction clears the sticky header and pause persists. Repeat with reduced motion and without JavaScript. On phone and desktop, load `#try` and `#docs` directly with and without JavaScript. Each question and its open answer should land in view below the sticky header. Check keyboard toggling and normal expansion of adjacent questions. Check that the footer’s Docs link opens the public documentation. The FAQ leads straight to Contact, with no separate hosted or resources band. Verify the hosted GitHub approval and provider instructions match the onboarding login without signing in. Verify that `#enterprise` explains that the customer manages policies in their own Cloudflare account and pays for infrastructure and inference. Review the public resource destinations on phone and desktop with JavaScript disabled.

For REQ-LANDING-029, read the rendered sections and expand the relevant FAQ answers without signing in:

- Compare `#try` with the onboarding helper. Both must say that Enterprise controls requiring the customer’s Zero Trust configuration are disabled in the hosted demo.
- Check the FAQ on agent access describes Strict Gateway Egress as optional and off by default. In `#cost` and the provider FAQ, failover requires a configured, available fallback.
- Compare `#enterprise`, `#cost` and the cost FAQ. Enterprise needs a license and private repository access. The ledger is illustrative; actual infrastructure and inference charges depend on usage, configuration and provider rates.
- Compare `#workspace` with the switching FAQ. Pi with Classic Terminal preserves the conversation between Vibe and Code Mode. VS Code opens the same files, not a shared chat.

### Public discovery documents

`npm run build` renders the site and then generates `/index.md`, `/landing/privacy/index.md` and `/llms-full.txt` from the two public HTML pages. The guide at `/llms.txt` points readers to their sections, sources and the production sitemap. The generated Markdown links headings to the visible sections or individual FAQ answers, keeps editorial lists and tables, and omits hidden controls, forms, terminals and sign-in links. The provider command `/login` is instructional text, not a login page. Keep only the canonical homepage and privacy policy in `/sitemap.xml`; neither the sign-in flow nor machine formats are separate search destinations. A new public page needs an explicit inventory and content review before inclusion.

The Worker also serves the Markdown representation for `Accept: text/markdown` on the two public pages after normal session routing. The standalone reading files are noindex and unavailable in private modes. Configure Cloudflare Search for Agents separately to use `https://codeflare.ch/sitemap.xml`, not the corpus, as its URL source. Publishing is separate from index updates and query caching.

### Landing mobile metadata acceptance

For REQ-LANDING-003 AC7, inspect the served document head. Verify `theme-color` and `apple-touch-icon` match BaseLayout and the referenced icon loads. Pass only if both declarations and the icon resolve. Do not install the site or infer all mobile share/install UIs are qualified from markup.

### Landing login transition acceptance

For REQ-LANDING-004 AC3, use a browser supporting cross-document view transitions on an approved same-origin landing/login pair. Follow sign-in and return as full-page navigations; inspect both documents for the opt-in. Pass only if both opt in and navigation neither flashes an unstyled/light page nor hides required content. Reduced motion must retain static readability. Unsupported browsers or cross-origin provider redirects need no invented animation; protected login requires separate approval.

### Infrastructure Operations acceptance

For REQ-LANDING-010, distinguish change approval from access authorization, check the rollback or escalation guidance and confirm that health checks and rescan results belong on the change ticket, and inspect the single five-line example between Memory and Security. On desktop the terminal sits beside the copy. On phones it follows the copy. The last line types on entry. With reduced motion or no JavaScript the full rescan result stays readable. Check that Context retains only the web-reading example.

### Landing sign-in accessibility acceptance

For REQ-LANDING-006 AC1–AC7, resize from 640px to 641px and back. Check that the single button switches between Sign in and Open Codeflare, including after a shuffle. Then keyboard-focus the header CTA: its accessible name must remain Open Codeflare: Sign in. Hover/focus to trigger scrambling; compare primary-white text and the unchanged sign-in destination. Verify both border edges move equally in opposite directions and the centered coral arrow retains a clear gap from the label. At 320px with a fallback font, tab to both header links and check that both focus outlines and wide CTA shuffle frames remain fully visible. On a viewport with visible sibling links, compare their rendered rectangles before and during decoding. Repeat with reduced motion and without JavaScript: the label must remain static and readable. Authentication is not part of this check.

On phone and desktop, follow the CTA to login. Compare the “Back to codeflare.ch” button with the landing CTA: same typography, border, padding and hover treatment, with the stationary coral arrow pointing left before the label. Tab to it, confirm visible focus and press Enter to return to the landing page.

### Landing IDE band acceptance

For REQ-LANDING-007, compare the light and dark VS Code captures at full resolution. Check that the open repository, editor and right-hand Pi terminal line up, with no personal data, credentials or clone progress visible. On desktop and phone, open each theme, wait through a full cycle and verify the enlarged terminal animates without changing views. Check keyboard focus on return and the direct image link with JavaScript disabled.

## Canonical references

- [Architecture — Landing implementation](../documentation/lanes/architecture.md#landing-implementation)
- [API Reference — Public Landing](../documentation/lanes/api-reference.md#public-landing)
- [Security](../documentation/lanes/security.md)
- [Landing requirements](../sdd/spec/landing.md)
- [Documentation router](../documentation/README.md)
