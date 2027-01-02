# Terminal & IDE

Browser terminal and editor client contracts, mobile compatibility, viewport ownership, and connection recovery.

**Audience:** Developers, Operators

**Owns:** terminal surfaces/protocol/client visibility and focus; mobile keyboard/touch/fit/scroll compatibility; Browser IDE workspace behavior, public proxy contract, editor continuity boundaries and device verification. **Does not own:** D1 lifecycle/process-exit authority, container supervision/idle enforcement, durable file reconciliation, credential containment, Browser Run automation, or IDE package implementation inventory.

## Contents

- [Terminal ownership and transport](#terminal-ownership-and-transport)
- [Guided Tours](#guided-tours)
- [GitHub and Storage workspace](#github-and-storage-workspace)
- [Backend state and client connectivity](#backend-state-and-client-connectivity)
- [Browser IDE](#browser-ide)
- [Interaction and Focus Model](#interaction-and-focus-model)
- [Terminal Compatibility](#terminal-compatibility)
- [Scroll Stability](#scroll-stability)
- [Transport Recovery](#transport-recovery)
- [Behavioral Test Matrix](#behavioral-test-matrix)
- [GitHub workspace acceptance](#github-workspace-acceptance)
- [Requirement and Source Map](#requirement-and-source-map)
- [Terminal manual qualification](#terminal-manual-qualification)
- [Related Documentation](#related-documentation)

## Terminal ownership and transport

The persisted per-session terminal stamp is immutable. Classic owns Codeflare tabs/labels/layouts/tiling and up to six outer node-pty sessions; Herdr owns inner tabs/panes/splits/workspaces/agents behind one xterm surface, outer terminal ID `1`. Historical missing/invalid mode resolves Classic; preferences affect only new sessions. Dashboard opens no new terminal surface; VS Code has none. MultiView is browser-local virtual workspace membership, never a backend identity or capacity/storage API argument. [REQ-TERM-001](../../sdd/spec/terminal.md#req-term-001-terminal-surface-count-follows-session-mode), [REQ-TERM-034](../../sdd/spec/terminal.md#req-term-034-terminal-mode-assignment-is-immutable).

`/api/terminal/{sessionId}-{terminalId}/ws` remains the existing authenticated Worker→DO→host transport. PTY output is raw, with typed JSON control frames for resize/process name/restore/kill and notification coordination. No application ping/pong or browser Herdr protocol is added. [REQ-TERM-002](../../sdd/spec/terminal.md#req-term-002-websocket-connection-to-container-pty) owns Herdr outer-ID rejection and the Enterprise same-owner/generation reconnect fence. See also [API](api-reference.md) and [Security](security.md). See [REQ-TERM-019](../../sdd/spec/terminal.md#req-term-019-terminal-websocket-control-frames-and-protocol-guards).

Dashboard opens no terminal sockets, but can retain one already-connected untiled Classic or single Herdr pane without allowing hidden input, resize, or reconnect. Single-session Classic exposes its active tabs or tiles, Herdr one surface, and MultiView one outer surface per member. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> Leaving the visible set disposes non-retained panes without killing their PTYs. Focus handoff does not reconnect, and stale cleanup cannot close a newer connection. [REQ-TERM-011](../../sdd/spec/terminal.md#req-term-011-visible-terminal-panes-own-websocket-connections), [REQ-TERM-017](../../sdd/spec/terminal.md#req-term-017-multiview-pane-focus-and-input-routing).

An eligible terminal can request PTY resize authority after user interaction; window focus targets the focused pane. Passive refits cannot displace another browser’s authority. A delayed layout change skips parked, hidden or collapsed panes. Returning to a mobile terminal with the keyboard closed fits the visible grid before sending dimensions, without opening the keyboard. Pane focus loss, browser blur, or hiding cancels queued claims without closing the PTY. When the browser tab becomes visible, a visible Herdr pane with a measurable container repaints locally. It sends its fitted size, even if unchanged, over an eligible open connection; the Host applies it only if that connection may resize. [REQ-TERM-016](../../sdd/spec/terminal.md#req-term-016-terminal-pane-reconnect-and-resize-authority).

A Host-confirmed Vibe-to-Code handoff may attach or reconnect only one rendered destination pane in the current session and generation. Until reveal, it sends no input, focus, or resize frames. See the [tiled handoff regression](../../web-ui/src/__tests__/components/Layout.test.tsx). <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/stores/terminal.ts::connect -->

At `mounting` the visible pane initiates one attachment lifecycle; it does not bypass public endpoint readiness. The endpoint returns retryable 1013 before the terminal service is ready and does not assign a PTY. See [REQ-TERM-046](../../sdd/spec/terminal.md#req-term-046-visible-terminal-startup-connection) for mounting behavior; it does not establish endpoint authority.

The store publishes Ready only after confirming the completion still belongs to the current Start. <!-- @impl: web-ui/src/stores/session.ts::startSession --> The single-pane Terminal keeps showing startup progress until that pane’s browser socket is connected. OPEN reveals the same mounted pane without reconnecting it. Desktop keyboard focus also requires a foreground browser and respects [focus preservation](../../sdd/spec/terminal.md#req-term-016-terminal-pane-reconnect-and-resize-authority). Foreign panes are unchanged. [REQ-TERM-043](../../sdd/spec/terminal.md#req-term-043-visible-terminal-readiness-gating) owns OPEN display and focus.

OPEN still renders the selected pane before viewport dimensions are known. Genuine PTY reattachment first restores the host serialized screen. [REQ-TERM-044](../../sdd/spec/terminal.md#req-term-044-terminal-restore-and-readiness-rendering) owns restore/rendering obligations.

Browser Back or Dashboard during terminal startup selects a usable dashboard independently of any session's initialization latch. Startup and its progress/OPEN ownership continue in the background; returning restores progress or Ready without another Start or Stop while that state still belongs to the session. Background completion/failure cannot hide Dashboard or steal selection. <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea --> [REQ-SESSION-037](../../sdd/spec/session-lifecycle.md#req-session-037-dashboard-navigation-remains-available-during-startup).

Herdr image settings manage mobile layout, mouse capture, browser-owned clipboard, 10 MB pane scrollback, palette, labels and static status symbols. Updates, remote manifests, sound, pane history persistence, nested launches and Kitty graphics stay disabled. Named runtime lifetime/readiness/recovery belongs to [Sessions & Runtime](container.md#runtime-lifecycle); normal [Storage & Sync](storage-and-sync.md) retains the structural `session.json` and the current Herdr session’s exact Pi `agent-session-id` under private home metadata ([REQ-TERM-033](../../sdd/spec/terminal.md#req-term-033-durable-herdr-structural-session-recovery)). Pane output and arbitrary processes do not survive. Pi defaults to Regular; in Fullscreen, Pi owns its transcript.

Embedded Vibe gets a read-only `workflow-state` snapshot on its existing `_attention` connection. The Host checks the report against the confirmed native instance, transcript, generation, and current Chat attachment; reconnecting does not open a writer. The Todo, Validator, Loop and Goal values contain no workflow text or process details. Older writers without validation support leave Validator disabled. Only an authorized open Todo view may receive a task’s validation state and short correction reason, never its evidence packet. The Vibe parent reflects them only on the current same-origin Chat document and removes them on disconnect or attachment replacement. See [REQ-AGENT-317](../../sdd/spec/agents.md#req-agent-317-native-workflow-state-for-vibe-chat) and [REQ-AGENT-316](../../sdd/spec/agents.md#req-agent-316-vibe-loop-and-goal-composer-controls).

With Events hidden, a [confirmed Loop wait](../../sdd/spec/agents.md#req-agent-343-confirmed-workflow-outcomes-in-vibe-chat), Goal completion or Goal blocker appears once in Chat with the same gray left edge as an agent reply. Loop shows the reason alone. Markdown links in these messages remain clickable when you reopen Chat. [Loop](../../sdd/spec/agents.md#req-agent-302-todo-loop-review-waits) refuses reasons over 2,048 characters instead of cutting a link. If an older wait cut off a Markdown URL at 200 characters, Chat marks the link incomplete.

Open **Notifications** for Loop and Goal notices, including why a wait did not start. Reopening Chat should not repeat them. Turn on Events. Ordinary tools remain available, but Loop waits and terminal Goal calls add no disclosure or empty row. The agent should give the result in its reply before closing a Goal.

Vibe shows [background agent activity](../../sdd/spec/agents.md#req-agent-334-vibe-background-agent-activity) above the composer, for example **2 agents running · 1 queued**. The count includes CI monitors and Validator checks. During a turn, the same badge shows foreground activity alongside the count, even with Events hidden. When background work finishes, the count disappears without interrupting the foreground status or changing when you can send messages.

### Pi Chat handoff acceptance

[REQ-AGENT-272](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) treats Chat and Classic Terminal as alternate writers for one native transcript. Herdr stays on its native Terminal path; its Chat handoff is deferred. Browser VS Code owns its own Pi and is not part of the switch. These steps require an authorized disposable workspace and the packaged feature head; a passing stock transcript interoperability check alone is not full acceptance.

| Criteria | Procedure |
|---|---|
| Classic Start and Resume | [Choose the starting writer](#choose-the-starting-writer). |
| Transcript continuity and stop | [Switch one writer at a time](#switch-one-writer-at-a-time). |
| Native quit and re-entry | [Quit and reopen native Pi](#quit-and-reopen-native-pi). |
| Panel geometry | [Check desktop and mobile layout](#check-desktop-and-mobile-layout). |
| Passive clients and stock controls | [Check stale frames and native questions](#check-stale-frames-and-native-questions). |

[Pi Web image prewarm](container.md#stock-pi-web-and-the-native-pi-writer) timings do not measure browser readiness or time to **Open**.

#### Compare Vibe startup and return

For [REQ-AGENT-340](../../sdd/spec/agents.md#req-agent-340-embedded-chat-first-reveal), compare disposable sessions with the same profile, history size, viewport and network conditions before and after the change. Keep fresh Start and stopped Resume separate.

Record the **Loading Vibes** row’s frozen duration through **Open** becoming available. Separately time from tapping **Open** to a styled, interactive composer. Exclude time waiting for the tap. A dash is not zero. Correlate with the [Host milestones](container.md#stock-pi-web-and-the-native-pi-writer); writer and transcript work can overlap.

If the container stops or another launch replaces it during **Loading Vibes**, the session returns to Dashboard once the catalog confirms the change. A `409` on the surface read prompts a catalog check, not an automatic restart. Select the stopped session to resume it.

For running reopen, retained background return and a discarded page, time from selection or foregrounding to usable Chat. Note whether the document survived. A retained Chat must not restart its loader, discard unsent text or jump in history.

On a slow network, record from iframe creation with the phone keyboard open. Check that the stock header and composer never flash before document load. Verify the selected font, code, prompt, accent and geometry from the first visible frame. Repeat with a saved theme.

Delay the Codeflare plugin. Check that the embedded styles already apply to the composer and transcript before its controls arrive. Separately block the font.

When the stock loader clears, [`waitForChatStyles`](../../web-ui/src/components/PiWebChat.tsx) allows up to 1.5 seconds for presentation, not a target for time to **Open**. Startup questions and failures must remain accessible. The fallback cannot bypass writer or history checks. Report unobserved cases separately.

#### Choose the starting writer

[REQ-AGENT-275](../../sdd/spec/agents.md#req-agent-275-classic-pi-chat-startup) covers startup and frame recovery. [Starting or resuming a workspace in Vibe](../../sdd/spec/agents.md#req-agent-362-classic-chat-startup-preparation) preloads authenticated application modules while the container starts. The browser uses them only when the image fingerprint matches; otherwise the attachment serves its own client. Session data and HTML stay uncached.

The Host can notify a pending surface read as soon as the attachment is available. Vibe starts the new or restored conversation alongside iframe navigation and overlaps machine, project, workspace and session discovery. Only the selected, visible launch issues this attachment-scoped status read. If it fails, normal Chat loading continues. Open waits for workspace readiness, Host confirmation and matching history, even for an empty conversation.

Startup **Details** shows **User** when the signed-in profile is available ([REQ-TERM-050](../../sdd/spec/terminal.md#req-term-050-workspace-startup-display)). The startup-status response does not carry the email ([REQ-SESSION-017](../../sdd/spec/session-lifecycle.md#req-session-017-container-health-and-startup-status-api)). <!-- @impl: web-ui/src/components/InitProgress.tsx::InitProgressComponent -->

In **Vibe**, **New Session** starts Pi Chat directly from Dashboard or the open session’s menu, without an agent picker. In **Code**, the session menu keeps the agent picker. See [REQ-AGENT-279](../../sdd/spec/agents.md#req-agent-279-direct-vibe-session-launch).

Another direct launch stays locked until the first Start settles or you stop it. Existing creation limits still apply.

If Start from the session menu is unconfirmed, Vibe keeps the created session and shows a warning without retrying. Dismiss reveals any refresh error. Starting it again clears the old warning and reports an unconfirmed Vibe retry ([REQ-AGENT-279](../../sdd/spec/agents.md#req-agent-279-direct-vibe-session-launch)). <!-- @impl: web-ui/src/components/Layout.tsx::activeVibeStartError -->

If the session temporarily disappears from the list, its warning reappears when you reopen it without starting it again. Confirmed deletion clears the warning. <!-- @impl: web-ui/src/stores/session.ts::removeConfirmedSession -->

When **VS Code** is the effective workspace, Dashboard **New Session** starts Pi directly when Pi is allowed; otherwise it keeps the filtered agent picker ([REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions)).

- When the picker is available, choose Vibe or Code in the header before using a Dashboard card. The card menu retains lifecycle actions but has no Chat or Terminal override ([REQ-AGENT-276](../../sdd/spec/agents.md#req-agent-276-vibe-and-code-workspace-preference), AC5).
- For [workspace startup](../../sdd/spec/terminal.md#req-term-050-workspace-startup-display), compare Code and Vibe on desktop and phone. Look for a frameless session heading, reported percentage and single-color bar above the bordered **Startup progress** and **Details** groups.
- With Dashboard set to Vibe, resume a stopped Code session that had Pi and Bash open. Repeat with a saved split. Expect only tab 1 and no split from the first startup frame through **Open**.
- In a running Classic split, focus tab 2, visit Dashboard and return. Verify both panes remain visible and tab 2 still has focus ([REQ-TERM-007 AC2](../../sdd/spec/terminal.md#req-term-007-classic-topology-remains-available)).
- Compare Vibe Start and Resume with untiled Code. On desktop and tablet the header should already be centered at the same width and height above the loading area. Phones stay edge to edge. Compact Chat may recenter after **Open**.
- In both modes, check that startup uses the Dashboard’s font (JetBrains Mono by default) without changing text sizes or weights.
- Verify **Loading Vibes** and **Loading Terminal** stay at or below 95% even after Host readiness. The timer shows elapsed time. Only **Open** brings a full bar and 100% ([REQ-TERM-049 AC7](../../sdd/spec/terminal.md#req-term-049-shared-workspace-startup-progress)).
- Times and detail values align right. Check long values wrap, and **Open** stays reachable by scrolling on short screens.
- For [REQ-TERM-049](../../sdd/spec/terminal.md#req-term-049-shared-workspace-startup-progress), check that **Syncing workspace** stays active through verification, then advances to **Preparing environment**.
- Start Vibe, switch tabs during Chat bootstrap, and confirm `document.hidden` becomes true in the original tab. On return, the original startup screen should remain until Open reveals the same conversation.
- Before starting Vibe in a disposable browser, set up capture on one clock for the initial iframe’s `load` event, frame identity and URL, tab visibility changes, and any frame replacement.
- Block only the initial Chat document’s stock client module request. Start Vibe, confirm the iframe loaded the stock document with `data-pi-web-loading` still present, and verify no startup question is active.
- Hide the tab for more than 30 seconds. After returning, confirm no frame replacement occurred during the hidden interval.
- With the shell still missing, expect same-URL replacement after four visible seconds without progress. Exclude confirmed startup questions and hidden time.
- Let the replacement request its module without blocking it. Verify the original conversation becomes ready without a manual reload or recovery UI.
- In a separate run, fail the first frame navigation with an invalid document. Expect immediate same-URL replacement.
- On a one-vCPU host, delay scripts individually. Verify the document response, each script or link completion and frame load renew the four-second budget while the shell is missing.
- In another run, let the shell mount but delay history. Expect replacement after 30 foreground seconds from frame load plus the one-second retry delay.
- The [Layout regression](../../web-ui/src/__tests__/components/Layout.test.tsx) simulates a failed Host writer start and verifies the same request retries with Open gated. Hosted writer-start recovery is unexercised.
- Separately, the [Host smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) waits beyond the 25-second writer budget after passive preload. That budget does not start until a request can open the writer. The smoke does not establish browser visibility.
- Mark hosted recovery unexercised if you cannot confirm visibility, the loading state, frame identity, or the relevant timing.
- When Chat is still preparing, Vibe shows **Loading Vibes** with the same one-decimal elapsed timer as the other startup steps and a loading icon that spins with default motion.
- With a non-green theme accent, check the final startup row, not the subtitle. For **Loading Vibes**, expect an accent spinner and timer on a tinted row.
- When **Open** appears, the row still says **Loading Vibes** with its frozen elapsed time, label and checkmark in success green.
- **Loading Vibes** stays fifth through **Open**. If Chat is already ready, it completes without a duration or completion subtitle ([REQ-TERM-049 AC2](../../sdd/spec/terminal.md#req-term-049-shared-workspace-startup-progress), [REQ-TERM-050 AC5](../../sdd/spec/terminal.md#req-term-050-workspace-startup-display)).
- Vibe does not show Terminal in Details. If startup polling did not observe the Preparing environment stage, that row shows a dash instead of a duration ([REQ-TERM-050](../../sdd/spec/terminal.md#req-term-050-workspace-startup-display)).
- Repeat with reduced motion enabled: the timer still advances, but the icon does not spin.
- In a fresh and a restored Classic Pi Code start, record the completed step durations. They stay visible across a terminal pane replacement.
- While the browser attaches, the initial subtitle is **Connecting Terminal**; a retry may show **Reconnecting... (attempt N)** ([REQ-TERM-043 AC5](../../sdd/spec/terminal.md#req-term-043-visible-terminal-readiness-gating)).
- **Loading Terminal** stays fifth. Its one-decimal timer freezes in success green at **Open**; if the terminal is already attached, the row shows no duration. **Open** has no completion subtitle ([REQ-TERM-050 AC2, AC5, AC7](../../sdd/spec/terminal.md#req-term-050-workspace-startup-display)).
- In the accessibility tree, inspect the fifth row in both modes. Its description is **Pending** before surface loading, **Loading** during an observed wait, **Completed** at **Open**, and **Error** on startup failure ([REQ-TERM-050 AC6](../../sdd/spec/terminal.md#req-term-050-workspace-startup-display)).
- The [startup-view regression](../../web-ui/src/__tests__/stores/session.test.ts) covers a remount and a new Start ([REQ-TERM-043](../../sdd/spec/terminal.md#req-term-043-visible-terminal-readiness-gating)).
- **Open** follows both native Pi readiness and single-pane browser attachment. Click it and type a disposable draft without submitting it. Confirm Pi accepts input immediately, without a second startup wait. No inference is needed for this check.
- In Standard and Pro where available, start Chat-first and Terminal-first in Classic. Send a synthetic message, Stop normally, then Resume in the same surface. Switch inside the workspace to verify the other writer opens the same conversation.
- On a disposable account, start a legacy Classic Pi session without a stored mode from its card without choosing a mode.
- With a saved Code session, set the Dashboard preference to **Vibe** and the default workspace to **VS Code**. Confirm the picker is hidden. Restart that stopped Classic Pi session.
- In both runs, verify **Loading Vibes** never appears and **Open** reveals the already-mounted Terminal.
- Record stage changes during one cold Code and one cold Vibe Start. Transient probes must not rewind progress; a confirmed failure can still end startup.
- For Vibe, record iframe creation, loader removal, **Open** availability, and empty-history compaction separately. Do not refresh a slow history load.
- The [Layout regression](../../web-ui/src/__tests__/components/Layout.test.tsx) checks that the startup UI stays mounted while the first Host status is pending ([REQ-TERM-043 AC6](../../sdd/spec/terminal.md#req-term-043-visible-terminal-readiness-gating)). It uses a mock Terminal and does not track sockets.
- On Chat-first Start and Resume, verify the stock frame loads behind the overlay. Current images enable **Open** only after Host confirmation and matching history readiness. A ready empty conversation is sized before **Open**.
- Older images without transcript readiness reporting retain a five-second grace after the loader disappears.
- After **Open** appears, wait over 25 seconds before clicking it. Verify it reveals the same frame without starting native Pi.
- For [REQ-AGENT-291](../../sdd/spec/agents.md#req-agent-291-mobile-focus-on-new-chat-open), start a new empty Vibe session on both a physical iPhone (Safari) and Android phone (Chrome), with the keyboard closed.
- Tap **Open** once. The OS keyboard should appear and typing should land in the retained stock composer without a second tap. DOM focus or desktop emulation does not verify the OS keyboard.
- On both platforms, repeat after waiting at **Open** and after creating a new session with an authorized disposable clone target. Record missing device coverage separately.
- Tap startup **Open** after resuming an empty session on a phone, and return separately to a live Chat. Neither should bring up the keyboard without a composer tap.
- On a phone with populated Vibe history, send a prompt by tapping Send. When the keyboard disappears, verify the frame footer returns to the bottom without waiting for the reply.
- Send another prompt and immediately refocus: the reopened keyboard must not cover the composer.
- On a phone with the keyboard closed, switch from a live Terminal to Chat. Verify the composer does not take focus and the keyboard stays closed until you tap the composer.
- On desktop, activate startup **Open** and confirm it does not claim composer focus.
- The [Layout suite](../../web-ui/src/__tests__/components/Layout.test.tsx) separately checks that keyboard activation and unknown or populated history do not trigger startup composer focus. It does not verify the phone’s OS keyboard.
- On a phone, use the [native-question fixture](#check-stale-frames-and-native-questions) with a fresh empty Chat if applicable. Start with the OS keyboard closed.
- While **Open** is unavailable, verify the question is answerable, the composer does not take focus, and the keyboard stays closed. Mark unavailable fixtures unexercised.
- For each run below, configure an authorized synthetic repository as a restore target and ensure its checkout is absent locally.
- Start Chat-first and choose **Open**. While **Restoring repositories…** is visible, verify the Chat composer works, then switch **Chat → Terminal** before waiting for the clone outcome.
- In a separate Terminal-first run, choose **Open**. While **Restoring repositories…** is visible, verify native Pi accepts a harmless prompt, then switch **Terminal → Chat**.
- For each direction, record notice transitions as they happen; a success notice clears after five seconds. Confirm the destination answers a harmless prompt while the restore notice remains visible through the switch. <!-- @impl: web-ui/src/stores/session.ts::watchRepositoryRestore -->
- Mark only that direction unexercised if you observe a restore outcome before the reply. A notice disappearing while restore is still active is a failure, not evidence of completion.
- If the destination replies first, keep observing. Record **Repositories restored**, **Some repositories weren’t restored**, or no observed outcome. Disappearance alone proves neither outcome. See [REQ-GITHUB-320 AC2–3](../../sdd/spec/github.md#req-github-320-nonblocking-terminal-repository-restore-notice). <!-- @impl: web-ui/src/components/Layout.tsx::Layout -->
- In a disposable browser check, block the first Chat frame navigation before it reaches the Host. Clear the block. Verify Chat retries automatically and opens the same conversation without a second handoff.
- Verify unchanged workspace defaults, manually opened panes, and independent Browser VS Code behavior.

#### Switch one writer at a time

[REQ-AGENT-273](../../sdd/spec/agents.md#req-agent-273-pi-handoff-continuity) covers stopping feedback, no replay, and draft recovery.

- For normal handoff, switch both ways in empty and populated conversations, then repeat from an earlier tree leaf. Expect matching native ID and branch, prior writer exit, and no replacement conversation on a failed open.
- After Chat exits, [forced recovery](../../sdd/spec/agents.md#req-agent-311-vibe-to-code-switch-recovery) opens the same transcript’s last saved branch without replay or banner. Switch errors and retries appear below the workspace, never above the terminal. The [packaged smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) tests an older live selection.
- Record matching identities as equality results. Do not record actual transcript IDs, paths, or content.
- Start Chat-first and switch after prewarm orphan expiry without previously opening Terminal. The healthy primary is still available without counting as user activity. A secondary Classic Pi tab owns a different conversation.
- Open Code, switch to Vibe and use Chat past the disconnect deadline. Return to Code without Stop or Resume. Expect the same session and conversation. The [Host test](../../host/__tests__/session-idle-timeout.test.js) simulates 12 hours.
- If the primary terminal is missing, expect a switch error. [Chat must stay usable](../../sdd/spec/agents.md#req-agent-311-vibe-to-code-switch-recovery) with the current turn, draft, Enter preference and workflow labels intact.
- Check the [workspace switch shade](../../sdd/spec/agents.md#req-agent-312-workspace-switch-shade) during streaming or a queued follow-up.
- Expect a 50% black shade over the workspace only, with centered, stacked **LOADING VIBES** or **LOADING TERMINAL** on solid black labels. The words shuffle unless reduced motion is requested.
- At 1920px and default text size, check for 54px text. At 320px, both words should fit without clipping.
- Open a new or existing Pi session without switching modes. Verify that neither the switch shade nor the **Preparing Chat…** or **Checking Pi surface…** placeholder appears. [REQ-AGENT-312](../../sdd/spec/agents.md#req-agent-312-workspace-switch-shade) <!-- @impl: web-ui/src/components/Layout.tsx::Layout -->
- The shade clears on reveal or failure. After failure, input is available only on a confirmed source.
- If Chat presents a native startup question during the switch, verify the shade is absent and the question accepts input before the destination is ready.
- Start Code-to-Vibe with a secondary terminal tab. While the shade and picker are visible, click the shade over the tab’s close button. The picker closes, the tab stays open, and the switch continues.
- While shaded, Tab and Shift+Tab must skip the terminal tabs and still reach the header.
- If a reproducible failure leaves Code open, verify the tabs become reachable again. Otherwise mark keyboard recovery unexercised. The [Layout regression](../../web-ui/src/__tests__/components/Layout.test.tsx#L1849-L1885) supplies the failure status and checks removal of the tab lock, not browser focus traversal.
- For [REQ-AGENT-278 AC7](../../sdd/spec/agents.md#req-agent-278-narrow-workspace-header-fallback), start a fresh switch and leave the picker open while it’s pending. Click **Dashboard** in the header. Verify the picker closes and Dashboard opens on that click.
- With a screen reader, verify the pending destination is announced once without reading the scrambled characters.
- During the switch, verify automatic native Abort and rejection of fresh prompts.
- For [REQ-AGENT-280](../../sdd/spec/agents.md#req-agent-280-attachment-gated-workspace-reveal), keep the outgoing view until Code connects or Vibe clears the stock loader. A native startup question can appear early.
For [REQ-AGENT-280 AC4](../../sdd/spec/agents.md#req-agent-280-attachment-gated-workspace-reveal), capture Network traffic and return to the same running generation before Chat attaches:

- **Acknowledged:** Switch Code to Vibe. Observe the original request in Host status while Code is still visible, then leave and save Code as the Dashboard default. On return, verify Code stays visible until Chat attaches.
- **Unpublished:** Initiate the switch, leave before publication, and keep Vibe saved. The first Host status after return must show Code without reporting the handoff. Verify Code is visible in the browser before publication, even if AC5 is unexercised.
  1. For [AC5](../../sdd/spec/agents.md#req-agent-280-attachment-gated-workspace-reveal), confirm in Network that the original POST is still pending and the latest Host status still shows Code without reporting the handoff. If either condition is missing when testing the menu, mark AC5 unexercised.
  2. Before publication, attempt to open the mode menu. Verify the control stays disabled, no menu opens, and no second POST is sent.
  3. After the Host reports the handoff, verify Code stays visible until Chat attaches and only the original switch POST was sent.
- For the acknowledged case, also require exactly one POST. If Chat attached before return, or the outgoing status was not observed in the unpublished case, mark that case unexercised. The Layout regression controls publication timing deterministically.

- During Code-to-Vibe handoff, fail the first destination frame navigation. Keep Code visible during recovery. Clear the failure and verify Vibe reveals the same conversation only when ready, without another handoff.
- If the Host confirms the switch but both frame retries fail, Vibe shows the same Chat attachment without marking it ready or showing recovery controls. The [exhaustion regression](../../web-ui/src/__tests__/components/Layout.test.tsx#L1634-L1657) verifies this reveal without another switch request; it does not observe native writer ownership.
- For [REQ-AGENT-286 AC7](../../sdd/spec/agents.md#req-agent-286-classic-chat-conversation-selection), the [Host coordinator test](../../host/__tests__/pi-web-handoff.test.js#L403-L418) injects a preparation failure after release and verifies that no replacement writer opens.
- The [Stop and reopen guidance test](../../web-ui/src/__tests__/components/Layout.test.tsx#L1797-L1829) supplies that failure status and verifies **Stop and reopen** guidance without offering **Retry conversation** or **Open Chat**. It does not observe native writer ownership.
- The manual post-release failure case remains unexercised until a reproducible fixture can trigger the failure and observe writer ownership. Failing frame navigation does not exercise this case.
- The browser does not offer **Cancel switch**, even when the mode menu is unavailable.
- The [Host test](../../host/__tests__/pi-web-handoff.test.js) holds the request before Abort and verifies whether the turn survives ([REQ-AGENT-272](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) AC6).
- The [Layout test](../../web-ui/src/__tests__/components/Layout.test.tsx) simulates `waiting` and verifies the source remains mounted without **Cancel switch** ([REQ-AGENT-280](../../sdd/spec/agents.md#req-agent-280-attachment-gated-workspace-reveal) AC3).
- Repeat with an input hook held before streaming. Neither an idle-looking status nor an Abort acknowledgment can transfer ownership while the hook is active.
- Verify saved history appears without automatic prompt or queue replay. Text recovered by Abort returns to Terminal as an editable, unsent draft.
- In one disposable Classic workspace, use the stock Sessions **+** to create A, B, and C. Give each distinctive text and verify the Codeflare session stays unchanged ([REQ-AGENT-286](../../sdd/spec/agents.md#req-agent-286-classic-chat-conversation-selection)).
- After writing to C, select B by pointer and verify B’s text. Return to C, focus B’s row with the keyboard, and press Enter or Space. Verify B opens again.
- With B selected, switch to Code. Verify the terminal shows B’s original text, not C’s ([REQ-AGENT-272 AC2](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff)).
- Before each Stop, select an earlier branch in B with a distinct non-sensitive marker. Apply the [final persistence procedure](storage-and-sync.md#req-stor-005-final-persistence-acceptance) to the binding and transcript.
- Before each Resume, confirm native preparation and the triggered final drain succeeded. Independently read back the R2 binding and transcript and verify B’s ID and saved branch marker. A Stop response alone does not count.
- For each Resume, use an authorized replacement runtime for the same session and confirm the local binding and transcript are absent before R2 restore.
- Resume once per surface. Verify both open B at the selected branch, not the latest leaf, and that A and C remain available in Vibe. Mark missing persistence evidence unverified ([REQ-SESSION-044 AC2](../../sdd/spec/session-lifecycle.md#req-session-044-managed-pi-transcript-persistence-on-stop)).
- The [packaged handoff smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) exercises local reopen on the same home, not R2 publication and restore.

Hosted R2 restore qualification is blocked until an authorized method can establish that the files were absent before restore. A successful reopen does not close that check.

#### Return from Profile Usage

1. With Chat visible, identify its iframe in Chrome DevTools and note its node and generation for comparison. Start recording Network requests.
2. From the workspace header, choose **Profile → Usage** without going through Dashboard. Verify the original frame stays mounted but hidden. Click **Back to Dashboard** and verify the frame is still parked.
3. Open the same running session. Verify it reveals the original node and generation, with no `POST` to `/_switch` during the round trip. Read-only status requests are allowed. Record only equality and whether the POST occurred ([REQ-AGENT-277 AC3](../../sdd/spec/agents.md#req-agent-277-retained-chat-on-dashboard-return)).
4. Separately open **Profile → Usage** from Dashboard. Verify the Profile overlay disappears and **Back to Dashboard** remains usable ([REQ-AUTH-016 AC6](../../sdd/spec/authentication.md#req-auth-016-header-user-dropdown)).

#### Switch between two running Chats

For [REQ-AGENT-277](../../sdd/spec/agents.md#req-agent-277-retained-chat-on-dashboard-return), open two disposable Vibe sessions and wait for both Chats to finish loading. Alternate between them using the session selector and again via Dashboard. After each session has first opened, verify that selecting it shows the original iframe without a startup screen or a new `POST` to `/_switch`. Outside MultiView, only the selected Chat should be visible. Stop one session and verify its frame disappears without replacing the other.

#### Quit and reopen native Pi

- Quit Pi normally and run a harmless command in the same Terminal shell. Run the printed restart command there without opening Chat. The same transcript and branch reopen under a fresh writer, without replay.
- Quit again, switch to Chat, then switch back. If Code did not open, run the printed command in the original pane.
- Expect [the same switch to resume](../../sdd/spec/agents.md#req-agent-273-pi-handoff-continuity) when the launcher registers, with no extra click or prompt replay.
- The [packaged smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) holds the retiring registration live to verify the grant does not change before the new launcher resumes the same attempt. Manual timing does not replace that check.
- The [packaged launcher smoke](../../scripts/ci/smoke-pi-web-launchers.mjs) interrupts a pending launch, verifies a late claim cannot use the revoked grant, and reopens the transcript with a fresh invocation. It also verifies that a claim which won first prevents replacement.

#### Verify SYSTEM rows are hidden in Chat

For [REQ-AGENT-282](../../sdd/spec/agents.md#req-agent-282-stock-pi-chat-navigation-and-footer-defaults), the [stock browser fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs) checks both SYSTEM row shapes and ordinary user and assistant rows. It does not test durable storage or a live producer.

- **Saved history:** Read the JSONL of a disposable conversation with a known, non-sensitive SYSTEM marker and ordinary replies. Do not edit the transcript or open a second writer.
- Reload the page and reopen the same conversation. In DevTools, match the marker in the fresh `transcript-snapshot` response for that session. Revealing a retained frame does not qualify.
- Read the JSONL again to confirm the same entry remains. Compare the entry, not the line count.
- **Live event prerequisite:** No repeatable, safe hosted producer is established. Record the live case as unexercised unless a supported disposable trigger and its delivery are observed.
- **Live event capture:** Start DevTools Network recording before opening Chat. After a supported trigger, match the marker in the session `/events` WebSocket messages without reloading or reopening. Confirm the entry separately in JSONL.
- In both cases, ordinary replies must remain visible and the entire SYSTEM row must be hidden. Mark cases unexercised if you cannot verify delivery or the required fresh load.
- **Native dialog:** Use [native questions](#check-stale-frames-and-native-questions) to verify that an independent dialog can still open and be answered.

#### Check desktop and mobile layout

Use these checks for the handoff header in [REQ-AGENT-272](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) and panel sizing in [REQ-AGENT-287](../../sdd/spec/agents.md#req-agent-287-empty-and-restored-vibe-layout).

**Settings → Appearance → Full-screen sessions** removes the outer margins in Vibe and Code on tablets and desktops. It starts off and remembers your choice in this browser. Phones, tiling and MultiView already fill the window. <!-- @impl: web-ui/src/components/settings/AppearanceSection.tsx::AppearanceSection --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout -->

Check default centering with the switch off and without an active [repository restore notice](#repository-restore-notice). Close the keyboard above the phone breakpoint; for keyboard-open placement, follow [Check tablet Chat keyboard fit](#check-tablet-chat-keyboard-fit).

- Above the phone breakpoint, compare the outer iframe and the single Codeflare session header. Their left and right edges match, the header sits immediately above the frame, and the pair is centered in the workspace.
- For a full-height conversation at 1200 CSS px wide with 900 CSS px left below the header, expect an 800 × 720 CSS px frame. At 900 px wide with 1600 px left below the header, expect 720 × 1200 CSS px.
- At 1440 CSS px wide with 900 CSS px left below the header, expect a 1200 × 720 CSS px frame. Check the split separately with the workspace chevron below.
- At 390 and 640 CSS px, verify the single outer header stays at the top edge, inside the safe area, for compact and full Chat. Full Chat fills the remaining area without gutters, border, or rounding.
- With empty Chat and both side panes closed, rotate a phone from landscape to portrait without opening the keyboard.
- In portrait with the keyboard closed, the compact panel stays centered and edge to edge, with a gray outline and the complete copyright and context footer visible. The footer must not require a keyboard cycle.
- At 360, 390 and 432 CSS px, focus the prompt. Verify its accent ring sits inside matching one-pixel gray edges, including the right side. Check that the entire toolbar still fits.
- Open the phone keyboard and change its height. The compact frame’s bottom edge should follow the keyboard without a second gap below the footer. The header stays at the top.
- Dismiss the keyboard with Android Back while the prompt stays focused. Verify the same frame recenters without another tap. Repeat the open, resize and close checks with an active repository restore notice.
- At 641 CSS px, verify the centered header and frame return.
- For [Vibe speaker presentation](../../sdd/spec/agents.md#req-agent-321-vibe-transcript-speaker-presentation), check a long prompt and an ordinary agent reply at phone and desktop widths. Both stay full-width. The prompt has the Codeflare `#00baff30` tint and aligns right; the untinted reply aligns left.
- The [packaged browser fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs) checks visible pending source and rendered prose separately, without requiring a source flash. It samples typography; the manual check covers all listed surfaces.
- Check equal-width, square, full-height edges: right for prompts, left for ordinary agent replies.
- At phone and desktop widths, attach an image. Ask the agent to inspect several images, then share an image and a file link in a reply.
- Hide Events. Confirm the attachment, shared image and file link remain accessible, with no gaps for [inspection outputs](../../sdd/spec/agents.md#req-agent-360-vibe-tool-image-presentation). Repeat after reopening the session.
- Show Events and collapse Live Events while two tools run. A hidden SYSTEM notice or silent workflow result between them must not add a bar, reopen the group or inflate the two-tool count.
  - Expand the group and verify tool order. Reopen saved history and verify the same count and order. A visible reply must still separate groups.
- Show Events. Confirm inspection thumbnails appear alongside their tools only in open groups, including Live events. Enlarge an image and expand grouped **Sources**.
- Collapse and reopen the group. Verify the same outputs remain in order. Reopen **Sources** if needed.
- Compare the right edges of the reply, tool and Source menu buttons. Tab to each and press Enter. Its menu should open without moving the trigger. Press Escape before continuing.
- With Events hidden at phone width, check for an 8 px gap between prompts or saved questionnaires and adjacent agent replies, including across hidden rows ([REQ-AGENT-321 AC4](../../sdd/spec/agents.md#req-agent-321-vibe-transcript-speaker-presentation)).
- With Events hidden, check for 3 px of empty space and no divider between a saved questionnaire and the next prompt, including when hidden system and Events rows fall between them ([REQ-AGENT-326 AC1](../../sdd/spec/agents.md#req-agent-326-vibe-history-and-events-spacing)).
- For [Vibe text size](../../sdd/spec/agents.md#req-agent-322-vibe-text-size), at 100% UI scale check 14 CSS px (12.6 at 90%) in the header, tabs, notices, transcript, expanded events and Message Info, composer and footer. Include shell and compaction hints and notice sources and paths.
- Attach a non-image file. Check that its filename is 14 CSS px at 100% and does not overlap the file-type badge.
- Check that attachment errors and prompt-chip errors are 14 CSS px at 100%. The [packaged browser fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs) shows how to render both states with disposable inputs.
- With default branding, verify JetBrains Mono loads from the app origin. Switch from Codeflare to a retained theme and back.
- Repeat with a [custom font](configuration.md#branding-and-domain). Messages, composer, menus, dialogs and footer follow the selection. Code stays monospaced. Icon dimensions and text weights stay unchanged.
- Above the phone breakpoint, compare workspace widths of 760 and 761 CSS px at a height above 480 px. Expect 12 px gutters plus safe-area insets at 760 px and proportional sizing at 761 px.
- With workspace width above 760 px, compare workspace heights of 480 and 481 CSS px. Expect gutters at 480 px and proportional sizing at 481 px. Both cases retain the size caps.
- In the narrower header, verify Profile overflow actions and keyboard focus remain usable. Select Code and verify focus returns to the same mode trigger once Code attaches.
- Confirm the composer and controls stay reachable without a second page scrollbar at rest, with the mobile keyboard open, and with browser zoom.
- Switch from a populated Vibe conversation to [Code](../../sdd/spec/terminal.md#req-term-016-terminal-pane-reconnect-and-resize-authority). Compare header edges and the area below, including terminal tabs. Expect the same dimensions, never the compact Chat height. Phones stay edge to edge.
- Return to the same running Chat from Dashboard without reloading it.
- In Classic Pi Code, check that the workspace gradient shows through uncolored cells. Text, selection and cursor stay solid. A manual Bash tab keeps its normal background.
- Check the [Classic Pi theme](../../sdd/spec/terminal.md#req-term-054-classic-pi-theme) in the primary pane. With no saved choice, `/settings` should show **Codeflare** under **Theme**.
- Submit a prompt and run successful and failing tools. Expect the active accent behind the prompt and neutral, green and red backgrounds for pending, successful and failed tools. All four fills are 30% transparent (70% opacity) with opaque text.
- Choose another theme and restart Pi. Confirm your choice persists, then select **Codeflare** to restore the tints.
- Open the tablet keyboard in populated Vibe and single Code. Compare reduced top gutters and usable height above the keyboard, allowing for safe areas and the frame cap. Close the keyboard and verify centering returns.
- On tablet and desktop add a Classic tab and open the layout picker. Neither should expand Code.
- Turn on [Full-screen sessions](../../sdd/spec/terminal.md#req-term-064-full-screen-sessions) in a populated Vibe conversation and then in untiled Code. Verify immediate expansion without losing a draft or reconnecting. Toggle it off to restore the frame.
- Check the tablet keyboard in full-screen Vibe and Code. The composer or terminal should sit above it without extra space. Empty Chat stays compact.
- Activate tiling and MultiView separately. Both fill the workspace even with the switch off. Leaving a grid restores your chosen size.
- Check the terminal refits without font scaling, input reaches the focused pane, and passive refits preserve scroll position and resize ownership.
- For [Vibe resume](../../sdd/spec/agents.md#req-agent-319-embedded-chat-skips-background-terminal-reads), background Vibe with DevTools Network open and return to it. First observe the bound Chat transcript refresh in Network. Then confirm there are no `terminal.list-runs` requests. <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebStartupReads -->
- If [**Stop**](../../sdd/spec/agents.md#req-agent-318-chat-stop-failure-diagnostics) returns 503, record its UTC time, `cf-ray`, and any `X-Request-ID` and `Server-Timing` response headers. Do not replay an unconfirmed Stop.
- If present, match `X-Request-ID` to `Pi Web Stop failed` in that Worker’s logs. If sampling omitted the warning, `pi-web-stop` (when present) gives the failure category, stage, and dispatch duration when known. <!-- @impl: src/routes/pi-web.ts::reportStopFailure -->
- For [REQ-AGENT-282 AC3](../../sdd/spec/agents.md#req-agent-282-stock-pi-chat-navigation-and-footer-defaults), verify context usage remains visible without cumulative input/output token totals or a USD amount.
- On a disposable session, queue a harmless message during a turn and verify the nonzero queued count remains visible.
- In the disposable Chat frame’s DevTools network log, inspect the successful scoped `GET …/api/machines` response. Verify the local machine is named **Codeflare**; the embedded label is hidden ([REQ-AGENT-274 AC5](../../sdd/spec/agents.md#req-agent-274-stock-pi-chat-controls)).
- Open embedded Vibe in a fresh browser. Before plugin activation, check the dark loader, base font, 14 px composer controls and `--pi-bg` of `#18181833` or equivalent ([REQ-AGENT-288 AC1](../../sdd/spec/agents.md#req-agent-288-codeflare-chat-theme)).
- Check the network log for one Codeflare plugin script. Its two local dependencies ship in the entry module ([REQ-AGENT-340 AC4](../../sdd/spec/agents.md#req-agent-340-embedded-chat-first-reveal)).
- Verify scoped assets remain `no-store` across attachments. Never reuse a previous attachment’s responses or treat prepared stock filenames as content hashes.
- Check that the iframe’s `pi-web-app` has computed `background-color: rgba(24, 24, 24, 0.2)` or equivalent and that the outer gradient shows through ([REQ-AGENT-288 AC4](../../sdd/spec/agents.md#req-agent-288-codeflare-chat-theme)).
- With the Codeflare theme active, open a TOML file in **Files** that contains a section, a quoted string, and a number. Choose **Highlighted** and check that these tokens have distinct colors from each other and from plain text ([REQ-AGENT-288 AC7](../../sdd/spec/agents.md#req-agent-288-codeflare-chat-theme)).
- In Vibe **Files**, select a PNG and press **Open ↗**. The new tab should show the image, not an origin error. Close the tab to return to Files ([REQ-AGENT-305 AC6](../../sdd/spec/agents.md#req-agent-305-side-by-side-files-in-vibe)).
- Repeat in a browser context that actually blocks the new tab. Check that the existing Vibe image dialog displays the PNG, then dismiss the dialog. If the browser cannot be made to block the click, mark the manual fallback unexercised; the packaged Chromium fixture covers the controlled case.
- Back in Files, press **Download** and open the downloaded PNG to confirm it is the selected image.
- On desktop and mobile, verify the stock Refresh and Actions controls are absent, including their keyboard focus stops. Confirm navigation is still usable ([REQ-AGENT-282 AC5](../../sdd/spec/agents.md#req-agent-282-stock-pi-chat-navigation-and-footer-defaults)).
- Check that the sidebar omits Projects, its divider, and the stock title and mark. On mobile, check that the context header omits project, workspace, and machine identity ([REQ-AGENT-289 AC1–2](../../sdd/spec/agents.md#req-agent-289-embedded-chat-chrome), [REQ-AGENT-290](../../sdd/spec/agents.md#req-agent-290-embedded-mobile-workspace-context)).
- In a fresh browser, verify the Sessions sidebar starts closed and opens with the toggle. Reload Codeflare on the same origin without clearing preferences; reopen Vibe and verify the sidebar stays open ([REQ-AGENT-296](../../sdd/spec/agents.md#req-agent-296-vibe-sessions-sidebar-preference)).
- Verify Chat, Files, Sessions, and New session remain usable.
- With Codeflare active, open slash commands, model, reasoning, touch attachment, and active Todo menus over text. In DevTools, verify popup `background-color` alpha is `0.9` and panel, label, and icon opacity is `1` ([REQ-AGENT-297](../../sdd/spec/agents.md#req-agent-297-readable-chat-overlays)).
- Open a long multi-select questionnaire at phone, tablet, and desktop sizes. The focused answer field should match the Chat theme’s base RGB with alpha `1` ([REQ-AGENT-327 AC1](../../sdd/spec/agents.md#req-agent-327-vibe-active-questionnaire-input)).
- <a id="questionnaire-focused-resize"></a> Open a long questionnaire after scrollable chat history. Focus the answer before the phone keyboard opens or before shortening the tablet or desktop viewport ([REQ-AGENT-327 AC2](../../sdd/spec/agents.md#req-agent-327-vibe-active-questionnaire-input)).
- With the phone keyboard open or the wider viewport shortened, verify you can focus the field, see typed text, and reach Cancel and Send without activating them. Note the transcript position.
- In a short viewport, scroll a long choice list to its final option and back. Chat should keep following live output. The next question should start at its heading.
- Scroll only the question. Verify it moved, the transcript stayed put, and the field and both buttons remain reachable.
- At the first choice, scroll toward earlier messages with touch and wheel. Read the preceding message, then return to the same unanswered question.
- Repeat from the references after typing a custom draft. The draft stays intact. A short question should never trap scrolling.
- In separate disposable runs, verify Cancel closes without submitting the draft and Send closes with the entered answer shown once.
- Open a file in **Files** and enlarge an image over a busy conversation. Verify each preview frame has background alpha `0.9` without fading its image, text, or controls ([REQ-AGENT-297 AC2](../../sdd/spec/agents.md#req-agent-297-readable-chat-overlays)).
- Open the upload confirmation without submitting, then cancel it. Its background should have alpha `0.9`, with fully opaque text and controls ([REQ-AGENT-297 AC3](../../sdd/spec/agents.md#req-agent-297-readable-chat-overlays)).
- At phone and desktop widths, compare the open questionnaire with the user message above it. The right accent should stay the same color and 2 CSS px wide through the switch to a typed answer ([REQ-AGENT-327 AC3](../../sdd/spec/agents.md#req-agent-327-vibe-active-questionnaire-input)).
- At the end of a long Vibe chat on mobile, choose **Type something**. Check that the choice card disappears without a countdown and the input opens without abrupt scroll jumps ([REQ-AGENT-297](../../sdd/spec/agents.md#req-agent-297-readable-chat-overlays)).
- At the live edge and again just above it, watch the last message while switching from choices to text. It must not jump down and back up between responses.
- Start typing immediately. The field, focus and draft must survive the previous answer’s delayed confirmation. Submit and check that the next question stays visible.
- Keep a message in view above the choices. Check that the input opens fully legible, with no fade or height animation. Focusing it must not move the message while the viewport size stays fixed.
- Check the user-message tint, selected accent edge, regular question and supporting text, and distinct choice backgrounds. Generated headers and recommendation markers are hidden; authored text such as `[Draft]` and ordinary punctuation stays visible.
- In the custom-answer view, verify one read-only reference per choice, including multiline choices, and the selected accent on the focused field.
- Repeat with separate tagged localized select and input cases, as in [verifyQuestionnaireInputLayout](../../scripts/ci/smoke-pi-web-system-rows.mjs). Question text, previews, and instructions stay regular.
- Choose **Cancel** on an ordinary Vibe questionnaire without answering. After confirmation, the card disappears with no countdown or saved answer ([REQ-AGENT-297 AC7](../../sdd/spec/agents.md#req-agent-297-readable-chat-overlays)). This check does not apply to expiry or review consent.
- After answering a direct questionnaire and one from a nested tool call, verify each question and final answer appears once, live and after reload and resume ([REQ-AGENT-297 AC6](../../sdd/spec/agents.md#req-agent-297-readable-chat-overlays)).
- Ordinary and launch-only review consent share the [questionnaire layout](../../sdd/spec/agents.md#req-agent-327-vibe-active-questionnaire-input). Check the target and reason in regular weight.
- Leave each review prompt unanswered for [five minutes](../../sdd/spec/agents.md#req-agent-171-user-scoped-review-completion-and-common-consent). After successful revalidation, verify **Launch review** starts the required lanes without recording a user answer or marking review complete.
- Cancel one fresh review prompt and abort another. Verify neither launches review nor marks it complete. Only verified missed delivery can wake root for [one recovery push](troubleshooting.md#resetting-review-spawn-checkpoints).
- Let an unanswered questionnaire reach the five-minute deadline. Verify the default is labeled **Automatic answer**, live and after reopening.
- Submit a multi-select with no choices. Verify **No options selected** appears once, live and after reopening.
- Enter a custom draft without submitting, then cancel the questionnaire. Verify the cancelled questionnaire leaves no answer summary at all, live or after reopening. The draft must not appear as an answer.

The [Chromium fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs) checks the Cancel request and immediate visible result with HTTP confirmation alone. Use the reopening check above for persisted history; the HTTP fixture does not test live persistence.
- Enable reduced motion, then repeat with a fresh questionnaire. Verify that neither opacity nor height animates and that the input still accepts focus.
- Select a choice at the tail of a scrollable Vibe conversation. The answered card disappears immediately, before Chat records it.
- In both open views, check the active timer on the left and Cancel and Send (where present) on the right.
- Submit a typed answer. Before the result arrives, verify no dismissal card, countdown or scroll jump. Repeat between questions and with reduced motion ([REQ-AGENT-297 AC4](../../sdd/spec/agents.md#req-agent-297-readable-chat-overlays)).
- Leave a submitted questionnaire without a saved result. Only an ordinary answered dialog should offer **Keep visible** or count down to dismissal, as in [verifyQuestionnaireDismissal](../../scripts/ci/smoke-pi-web-system-rows.mjs).
- After closing the overlays, recheck the iframe’s `pi-web-app` computed `background-color`. It should still be `rgba(24, 24, 24, 0.2)` or equivalent.
- On Samsung Browser, send a two-paragraph message with a workspace file reference and ask the agent to read the file. As tool activity appears beneath it, the bubble should keep its formatted paragraph spacing without flashing raw text ([REQ-AGENT-298](../../sdd/spec/agents.md#req-agent-298-stable-user-messages-during-tool-updates)). <!-- @impl: image/pi-web/prepare-client.mjs::patchPiWebUserText -->
- Verify Vibe hides the navigation hamburger at every width. In Sessions, confirm the title and + remain, with no per-row overflow button, selector, count, or Clean up. Session rows still open conversations ([REQ-AGENT-289 AC8](../../sdd/spec/agents.md#req-agent-289-embedded-chat-chrome)).
- Open Vibe with previously saved unpinned or collapsed tabs. Verify Chat and Files stay available, the hamburger takes no space or keyboard focus, and opening Sessions through the picker does not bring it back.
- The [stock browser smoke](../../scripts/ci/smoke-pi-web-system-rows.mjs) compares the stored values before and after ([REQ-AGENT-289 AC3](../../sdd/spec/agents.md#req-agent-289-embedded-chat-chrome)).
- The [browser fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs) verifies stale and failed notice visibility ([REQ-AGENT-289 AC4](../../sdd/spec/agents.md#req-agent-289-embedded-chat-chrome)).
- That fixture simulates automatic transcript retry and the stock **Refresh messages** fallback from [pinned Pi Web](../../image/pi-web/package-lock.json), not live recovery ([REQ-AGENT-315](../../sdd/spec/agents.md#req-agent-315-embedded-chat-transcript-recovery)).
- Live recovery is **unexercised**. Proceed only with a disposable Chat and an authorized browser control that can isolate its open session-scoped `/events` WebSocket and hold reconnects. No such control has been verified; blocking new requests alone is insufficient.
- To count live recovery, require evidence that the original socket closed, reconnects stayed blocked until the same session independently recorded the reply as complete, and a post-reconnect `transcript-snapshot` restored that reply in the retained frame without a reload.
- Check that Jump to top and Jump to end are absent from the composer and keyboard order.
- Compare the rendered button and icon bounds of Attach files with Send and Stop. Verify attachments still open the native picker ([REQ-AGENT-289 AC5–6](../../sdd/spec/agents.md#req-agent-289-embedded-chat-chrome)).
- Open empty Chat on mobile. Verify the header does not show **(no messages)** and that the Sessions picker remains labeled and keyboard-operable ([REQ-AGENT-289 AC7](../../sdd/spec/agents.md#req-agent-289-embedded-chat-chrome)).
- Send a first message and verify the title appears when stock supplies it. An authored **(no messages)** title stays visible.
- With Codeflare active, verify the session-start summary and count, composer and placeholder, model label, and footer context readout match the normal message font size ([REQ-AGENT-282 AC6](../../sdd/spec/agents.md#req-agent-282-stock-pi-chat-navigation-and-footer-defaults)).
- At phone and desktop widths, scroll a long transcript without a visible scrollbar ([REQ-AGENT-321 AC6](../../sdd/spec/agents.md#req-agent-321-vibe-transcript-speaker-presentation)).
- <a id="vibe-history-menu-check"></a> At phone and desktop widths, verify that the triggers overlay text and tables at their bottom corners without reserving space. Their background is 10% transparent and half as tall as it is wide; their glyphs and focus indicators are opaque. Scroll a wide table sideways to reach its last column ([REQ-AGENT-321 AC5](../../sdd/spec/agents.md#req-agent-321-vibe-transcript-speaker-presentation)).
- Open both menus without moving their triggers. Read Message Info, reach the available actions within the viewport, and use **Copy message** to verify the selected text is copied ([REQ-AGENT-329](../../sdd/spec/agents.md#req-agent-329-vibe-history-menu-usability)).
- Open the left-side prompt and saved questionnaire menus and the right-side agent menu over transcript content. Nothing underneath should show through the open panel ([REQ-AGENT-329 AC3](../../sdd/spec/agents.md#req-agent-329-vibe-history-menu-usability)).
- At phone and desktop widths, open each history menu on the latest message and earlier in the transcript. Each popup stays above its own button and clear of the composer ([REQ-AGENT-329 AC4](../../sdd/spec/agents.md#req-agent-329-vibe-history-menu-usability)).
- Scroll an open menu’s button toward the composer. While partly visible, its menu stays usable above it and clears the composer. Once the button leaves the transcript, the menu closes ([REQ-AGENT-329 AC6](../../sdd/spec/agents.md#req-agent-329-vibe-history-menu-usability)).
- Repeat the opacity check in supported browser engines. Record the engine and version, and mark each unexercised case unverified.
- Check that Events start hidden. Focus the Events button and use Enter to show Events, then Space to hide them again ([REQ-AGENT-325 AC1](../../sdd/spec/agents.md#req-agent-325-vibe-activity-visibility)).
- With Events hidden and Notifications collapsed, finish a Goal in a disposable session. Look for the substantive assistant reply before the short **Goal complete** confirmation ([confirmed workflow outcomes](../../sdd/spec/agents.md#req-agent-343-confirmed-workflow-outcomes-in-vibe-chat)).
- Check a saved tool-only turn separately: its full result must remain visible after background maintenance and reopening. Verify the browser serves the updated plugin; Pi `/reload` alone cannot update it.
- At phone and desktop widths, follow the [deployment links](../../sdd/spec/agents.md#req-agent-343-confirmed-workflow-outcomes-in-vibe-chat) in a confirmed Loop wait, Goal completion and Goal blocker before and after reopening the same Chat. Compare each label and opened URL with the supplied Markdown.
- On phones, use long link labels for all three outcomes. Check that each wraps without clipping before and after reopening Chat.
- In a blocked Goal, check for **Goal blocked** with the required action. A rejected or in-progress call must not announce either outcome.
- Look for the [MDI flip-vertical](https://pictogrammers.com/library/mdi/icon/flip-vertical/) glyph. At phone and desktop widths, compare its thin gray left separator and its inactive and accented active styles with Todo, Loop, and Goal ([REQ-AGENT-325 AC4](../../sdd/spec/agents.md#req-agent-325-vibe-activity-visibility)).
- At phone width with no Files chevron, verify that the thin gray left separator is visible with Events off and on.
- Focus Events immediately before the Files chevron. Resize until the chevron disappears. Events stays focused at the right edge ([REQ-AGENT-325 AC5](../../sdd/spec/agents.md#req-agent-325-vibe-activity-visibility)).
- With Events visible, start a fresh turn that runs a tool. Live events opens without a click. While it’s live, collapse and reopen it ([REQ-AGENT-325 AC6](../../sdd/spec/agents.md#req-agent-325-vibe-activity-visibility)).
- Check that collapsed Events and Live Events retain their translucent tint and fit the label and count with 12 px of trailing padding ([REQ-AGENT-325 AC2](../../sdd/spec/agents.md#req-agent-325-vibe-activity-visibility)).
- Expanded headers fill the content width and retain the border and type. Toggle both headers and check that their visible left borders stay in place ([REQ-AGENT-326 AC2](../../sdd/spec/agents.md#req-agent-326-vibe-history-and-events-spacing)).
- Scroll expanded Events and Live Events groups. Each sticky header matches the active Chat theme and keeps content passing behind it from showing through ([REQ-AGENT-325 AC2](../../sdd/spec/agents.md#req-agent-325-vibe-activity-visibility)).
- Check equal visible gaps to the left, above, and below the border of collapsed Events beside a prompt, an agent reply, and a saved questionnaire. Exclude the focus ring from the measurement; keep it visible when focused ([REQ-AGENT-326 AC2](../../sdd/spec/agents.md#req-agent-326-vibe-history-and-events-spacing)).
- At phone and desktop widths, expand saved and live Events. Tool and Thinking rows should show the conversation background with subtle separators, not solid bars or a left accent ([REQ-AGENT-321 AC7](../../sdd/spec/agents.md#req-agent-321-vibe-transcript-speaker-presentation)).
- Open Details in the default and retained themes. Check that long commands, results, errors and disclosure controls remain readable.
- Check that single-line messages and saved questionnaire text blocks sit vertically centered in their content area without a gap reserved for the history trigger ([REQ-AGENT-326 AC3–4](../../sdd/spec/agents.md#req-agent-326-vibe-history-and-events-spacing)).
- Reopen embedded Vibe with informational notifications. The tray starts collapsed. Open and close it with its chevron. At desktop width compare its icon size, stroke, and left divider to Files in both states; Clear has no left divider. For automatic reveal on a new error, use the [Chromium fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs) (`verifyVibeNotificationsDefault`), which exercises the tray without live delivery ([REQ-AGENT-325 AC3](../../sdd/spec/agents.md#req-agent-325-vibe-activity-visibility)).
- For direct and nested questionnaire summaries, check the user tint, right-aligned text, and selected right accent live and after reopening ([REQ-AGENT-324 AC1](../../sdd/spec/agents.md#req-agent-324-vibe-saved-questionnaire-presentation)).
- For direct and nested questionnaire summaries, check live and after reopening that the `…` trigger overlays the lower left at the same position as the prompt trigger ([REQ-AGENT-324 AC2](../../sdd/spec/agents.md#req-agent-324-vibe-saved-questionnaire-presentation)).
- Check the open questionnaire popup separately in the [history menu check](#vibe-history-menu-check).
- On mobile, open the composer attachment menu and check that Photos, Camera, and Files each use 14 CSS px at 100% ([REQ-AGENT-322 AC1](../../sdd/spec/agents.md#req-agent-322-vibe-text-size)).
- Check saved questionnaire questions and answers for regular 14 px soft white at 100%, a semibold title and gray answer labels. The hint and event details are dimmer ([REQ-AGENT-322 AC1–3](../../sdd/spec/agents.md#req-agent-322-vibe-text-size)).
- Compare the badge above the composer before and after applying Vibe styling, at the same viewport and running-tool state. Position and height stay unchanged; the label’s computed font size is 12 CSS px at 100% ([REQ-AGENT-322 AC4](../../sdd/spec/agents.md#req-agent-322-vibe-text-size)).
- Verify the session-start summary has top padding and the controls remain usable ([REQ-AGENT-282 AC7](../../sdd/spec/agents.md#req-agent-282-stock-pi-chat-navigation-and-footer-defaults)).
- Open fresh Chat with its side pane and keyboard closed. Verify zero-height history and a usable composer. Without an [active notice](#repository-restore-notice), the header touches the frame on wider screens; only the panel centers below the phone header ([REQ-AGENT-287](../../sdd/spec/agents.md#req-agent-287-empty-and-restored-vibe-layout)).
- Send the first message with the keyboard closed. Verify Chat grows up and down without replacing the frame or losing composer focus.
- Repeat in fresh Chat with the phone keyboard open. History should grow above the composer and the same header should stay at the top.
- Open a saved populated conversation and verify it starts full-size. Enable reduced motion and verify empty Chat expands instantly after the first message.
- With Full-screen sessions off in a Vibe workspace narrower than 1440 CSS px, open Files and return before sending a message. Files gets the full panel. An early native question remains reachable without typing a message.
- At 1440 CSS px in a fresh browser profile, verify the Files pane is closed. Use **Expand workspace panel**, choose Files, and preview a file beside empty Chat. The open pane uses the normal frame height ([REQ-AGENT-305](../../sdd/spec/agents.md#req-agent-305-side-by-side-files-in-vibe)).
- In empty Vibe, open the model and reasoning pickers and submit `/model`, `/login`, and `/advisor`. Each picker expands the frame without clipping or a second click.
- For [Vibe Todo and composer fit](../../sdd/spec/agents.md#req-agent-320-vibe-todo-access-and-composer-fit), **Todo** stays highlighted for pending or in-progress tasks and for completed tasks marked **Checking** or **Unverified**. <!-- @impl: image/pi-web/handoff-extension.ts::readTodoState -->

<a id="vibe-workflow-labels"></a>

**Vibe workflow labels.** **Settings → Appearance → Show button labels** controls both [Vibe workflow hints](../../sdd/spec/agents.md#req-agent-346-vibe-workflow-labels) and the floating Terminal labels.

- At 320 and 390 CSS px and on desktop, open or reload a saved Chat without touching the composer. Check **TASKS &** over **GRAPHS**, **VALIDATOR**, **LOOP** and **GOAL** as soon as the controls are visible, even with the keyboard closed.
- For a preloaded Chat, wait at **Open** for more than three seconds. Hints should start only after Open. Showing hints must not move focus, open the keyboard or change a draft.
- Return from a background tab, Dashboard, another running Vibe session and the phone Files view. Each return should show one fresh set of hints for the visible Chat only.
- Leave Chat idle. Like Terminal, the labels begin fading after three seconds. Resizing or receiving a message must not restart the timer.
- Check staggered captions above the composer, outside the frame in compact Chat. Lines should meet each icon’s centerline without crossing another caption.
- Confirm both lines of the first caption, **Tasks & Graphs**, clear the other labels.
- Check alignment with Files beside populated Chat, during rotation and with reduced motion. On short screens, expect hints to disappear rather than cover controls.
- On desktop, wait for the labels to fade. Move focus between the prompt and header several times using clicks and Tab. The labels should stay hidden. Repeat after returning from Dashboard and letting the labels fade.
- Switch to another app and return with the browser still visible. All four labels should appear once, then fade.
- On a phone, dismiss and reopen the on-screen keyboard without blurring the editor. Reopening the keyboard should show the hints again.
- Type or tap a workflow button immediately. The first input should work and dismiss the hints. Check Send and Stop with and without hints.
- Hover over Tasks & Graphs, Validator, Loop, Goal and Events with and without hints. Each [tooltip](../../sdd/spec/agents.md#req-agent-320-vibe-todo-access-and-composer-fit) should explain its action.
- Hold each icon for 700 ms on mobile. Check both Show events and Hide events. Help should stay within the viewport. Release without activating the control.
- Turn the switch off. Expect no hints on Vibe entry, return or composer focus, or when opening the touch keyboard in Terminal. Re-enable it and verify both surfaces show their hints again without a reload.
- Compare Terminal and Vibe captions with workspace text at each UI scale from 80% to 120%. Repeat with a different **Administration → Branding** font.
- Expect the configured family, body size (14 CSS px at 100% with browser defaults), normal weight and 1.5 line height. Reset Branding after both comparisons.
- Check both surfaces for uppercase white text on 80% black, 0.125rem × 0.5rem padding and 4 px corners. See [Terminal and editor fonts](#check-terminal-and-editor-fonts) for the separate fixed-width check.

<a id="vibe-todo-popup-acceptance"></a>

- Type an unsent draft, then open **Tasks & Graphs**. Verify only the current branch's tasks, statuses, open blockers and optional validation feedback appear. Opening preserves the draft and starts no turn.
- Switch away from a Chat with open tasks, return, and open **Tasks & Graphs**. Verify the current tasks appear and the draft stays unchanged.
- The [wrapper test](../../web-ui/src/__tests__/components/PiWebChat.test.tsx) checks that Chat retires the unanswered request and can reconnect until fresh flags arrive. The popup retries the Todo read once per opening. If that read times out, Chat waits for fresh flags on the same socket.
- The [packaged Chromium fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs) injects confirmation and exhaustion into the document. It checks that the popup requests a fresh view after the first timeout but stays unavailable after exhaustion, even when controls recover.
- The [Host wire test](../../host/__tests__/session-wire-protocol.test.js) controls writer evidence over a real local WebSocket. It checks same-socket reconfirmation of unchanged flags and ordinary revocation while refresh is pending.
- In a disposable fixture, interrupt the last check by restoring its saved **Checking** state without a verdict. Resume Validator. Open **Tasks & Graphs**. Expect the same task pending with **Unverified** feedback, never **Accepted**.
- With Validator off and no tasks or only settled completions, click inactive **Tasks & Graphs**. It skips the popup and appends `create todos from open work and unfinished tasks, delete completed tasks` without sending or deleting tasks.
- An unsuccessful popup read shows **Tasks unavailable**.
- With open tasks, the header **+ New Task** icon appends `create a new todo task: `, including the trailing space.
- On the phone sheet and the wider popup, compare **Update Tasks** and **+ New Task** with the bottom workflow buttons. Look for two complete 44 px controls, one shared divider and space before the panel edge.
- Check keyboard focus, then scroll the list and confirm both remain reachable.
- The header **Update Tasks** icon appears only with open tasks. With Validator off it appends `update and consolidate tasks if necessary, delete completed tasks`. Both actions close the popup and focus the editor without sending.
- Enable Validator and repeat inactive **Tasks & Graphs** and **Update Tasks**. **Update Tasks** starts with `review open tasks, ` while active. Both end with `delete completed tasks that passed Validator or never required validation`.
- Verify the original draft, newline and editor focus remain intact without sending or deleting tasks.
- On desktop and tablet, confirm the popup anchors above **Tasks & Graphs** and the uncovered draft stays clickable. Compare its header, padding and backing with Sessions and Storage.
- At Chat widths up to 640px, check that the sheet reaches the visible frame’s bottom and leaves room above for tap dismissal. When it fits, opening it leaves the frame and keyboard unchanged, even when docked.
- On a physical phone, start with compact Chat and confirm the popup fits without moving the frame. Repeat with the keyboard already open.
- With two tasks and enough room, verify the popup shows just two rows without scrolling. With seven or more, verify it shows six full rows plus half of the seventh, even when its title wraps.
- On a short tablet or phone with a repository restore in progress, open a long task list. Check the popup stays below the header and visible notice. Swipe the list; the workspace stays still and both header actions remain usable.
- In a long list, partly scroll the first visible task offscreen and focus **+ New Task**. Edit a title above it so it wraps, add a task and delete one.
- Check that the popup stays open without a loading flash. The same task should keep its offset and the available action should retain focus. The [Chromium fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs) repeats this on a short phone.
- Delete the first visible task. Its next surviving neighbor takes its place, or the previous one if none follows. Scrolling stops at either boundary. The [popup tests](../../host/__tests__/vibe-todo-popup.test.js) also cover blockers, validation and counts.
- Complete the last task. While authorized, **Checking** and **Unverified** still count as unfinished. The popup stays open and its actions disappear only when no unfinished tasks remain.
- Switch branches or interrupt confirmation. Old rows and actions must clear before a fresh view appears.
- In the [controlled Chromium fixture](../../scripts/ci/smoke-pi-web-system-rows.mjs), make task state unavailable while the popup is open. The same popup shows **Tasks unavailable**, without old rows or actions.
- Click outside or click **Tasks & Graphs** again to close without inserting text. While state is unconfirmed, click the button again after closing: it must neither reopen nor edit the draft.
- If shortening the viewport causes the popup to expand compact Chat, dismiss it and confirm the same compact layout returns. Otherwise mark expansion unexercised.
- Press Escape with the popup open. In the same live Chat, focus returns to **Tasks & Graphs** even if actions become unavailable. Enter must not reopen or edit the draft while actions are unavailable.
- From Reasoning, check the order **Tasks & Graphs → Validator → Loop → Goal**. Hover for an explanation.
- With an unsent draft, use Enter on the paused [Validator](https://pictogrammers.com/library/mdi/icon/transit-connection-variant/) button. Only confirmed Validator state changes its pressed appearance; neither Loop nor Goal changes.
- Tap [active Validator](../../sdd/spec/agents.md#req-agent-351-vibe-validator-gestures). Check that `Show execution graph.` appears below your draft without sending. Press Send only when ready. With an empty composer, check that the request has no leading blank line.
- Hold active **Validator** for 550 ms with a mouse or keep touching past the preview until “Release to pause Validator” appears at 1.5 s, then release. It should pause once without changing the draft. Keyboard users can send `/validator pause`.
- Check the last task while validation is pending. **Tasks & Graphs** stays accessible. Verify a rejection shows the reason on the reopened row, before the next task starts.
- Cleanup must not include any unresolved validation. Switch conversations and verify neither the row nor the reason follows you.
- On a narrow screen, verify that a long provider/model label truncates from the left. The separate next-turn button may hide, but keyboard submission and Send or Stop remain usable. Confirm the button returns on a wide screen.
- Use **Loop** to pause or resume. An active **Goal** pauses; a paused or otherwise resumable goal resumes ([REQ-AGENT-316](../../sdd/spec/agents.md#req-agent-316-vibe-loop-and-goal-composer-controls)).
- For REQ-AGENT-316 AC2, check that inactive icons dim like Reasoning. Active icons are neutral at the enabled Attach icon’s opacity, with the accent on the button background only. Verify these states follow Pi, including after a slash command. <!-- @impl: image/pi-web/codeflare-chrome/browser/footer.css::.codeflare-workflow-button -->
- With no unfinished goal, **Goal** focuses the composer without sending or changing existing text. An empty draft gets `/goal execute open tasks without scope expansion, update tasks and delete completed / accepted ones as you progress`.
- During handoff or before the new conversation reports state, workflow actions are unavailable. Rejected commands are announced without changing their confirmed state.
- Interrupt the workflow connection while Chat stays visible. After several failed connections, restore the network. Verify the controls and any running agent count return with fresh state and the same draft, without switching tabs, reloading Chat or resending a command.
- With tasks, Validator, Loop and Goal active, leave an unsent draft and background the app. Have the test proxy drop updates without closing the connection and hold the next `_attention` connection’s first `workflow-state` message.
- Return to the same Chat. Verify one new `_attention` connection for that attachment and no document reload. All four actions must remain unavailable while the message is held.
- Release the message before the connection times out. Verify all four buttons show their confirmed state, **Tasks & Graphs** opens the current list and the draft is intact. Repeat the test using Dashboard instead of backgrounding the app.
- With empty Vibe visibly compact and Sessions and Files closed, type `/codex` without submitting. Verify the frame expands to normal height and the suggestions are readable and selectable ([REQ-AGENT-310 AC2](../../sdd/spec/agents.md#req-agent-310-empty-vibe-picker-sizing)).
- Close the suggestions without selecting a command. The same frame returns to compact height.
- For [REQ-AGENT-310 AC3](../../sdd/spec/agents.md#req-agent-310-empty-vibe-picker-sizing), open a new Vibe conversation with disposable Pi settings. Start with compact Chat, Sessions and Files closed, and no notification tray header.
- If the tray header is still visible in the new conversation, skip `/codex-fast` and mark AC3 **unexercised**. Otherwise, run `/codex-fast`.
- Verify the frame expands to normal height and the notification does not cover the composer or clip the footer branding and counters.
- Choose **Collapse notifications**, not **Clear displayed notifications**. Verify the same frame compacts while the tray header remains. Choose **Expand notifications** and verify the frame expands again.
- On dismissal of a picker, the same frame returns to compact height if nothing else needs the space ([REQ-AGENT-310 AC1](../../sdd/spec/agents.md#req-agent-310-empty-vibe-picker-sizing)).
- With an empty Chat, open Sessions and compare its height with Files open. Both use full height. Close both panes: the composer returns to compact height without reloading ([REQ-AGENT-296 AC3](../../sdd/spec/agents.md#req-agent-296-vibe-sessions-sidebar-preference)).
- Use **+** and select a different, non-archived conversation in Sessions. Its footer shows **Creating conversation…** or **Opening conversation…**, then clears on Ready or failure ([REQ-AGENT-308](../../sdd/spec/agents.md#req-agent-308-vibe-conversation-switch-feedback)).
- The main context bar shows `© <current year> Coreflare Inc.` at its left edge, using the browser’s calendar year ([REQ-AGENT-309](../../sdd/spec/agents.md#req-agent-309-vibe-status-bar-copyright)).
- Use **Collapse workspace panel** and reopen it. Chat stays on the same conversation without a reload. Reload explicitly to check the saved choice, then resize to a narrow viewport where Chat and Files switch views.
- On a phone, focus the composer and type without sending, then close and reopen the keyboard. History stays collapsed while the controls fit. Otherwise, Chat uses normal sizing without reloading ([REQ-AGENT-287 AC2, AC5 and AC7](../../sdd/spec/agents.md#req-agent-287-empty-and-restored-vibe-layout)).
- On mobile, switch between Chat and Files. The selected tab keeps its background shade but has no underline ([REQ-AGENT-289 AC9](../../sdd/spec/agents.md#req-agent-289-embedded-chat-chrome)).
- In Samsung Browser, lock then unlock the phone with Chat open, once empty and once populated. Check that the same frame visibly refits without a reload or another handoff ([REQ-AGENT-287 AC6](../../sdd/spec/agents.md#req-agent-287-empty-and-restored-vibe-layout)).
- Repeat the [failed frame navigation check](#switch-one-writer-at-a-time). Verify automatic recovery still opens the same conversation and navigation stays available ([REQ-AGENT-282 AC5](../../sdd/spec/agents.md#req-agent-282-stock-pi-chat-navigation-and-footer-defaults)).

Embedded Vibe has no theme picker. The [Chat wrapper tests](../../web-ui/src/__tests__/components/PiWebChat.test.tsx) check browser preference storage separately: a fresh browser has no override, first open clears an old override, and a later stored value survives remount. They do not verify rendered themes.

#### Check tablet Chat keyboard fit

For [REQ-AGENT-292](../../sdd/spec/agents.md#req-agent-292-tablet-chat-keyboard-fit), use Samsung Browser on a physical tablet. Run these checks without an active notice; use the [repository restore notice procedure](#repository-restore-notice) for that case. Record the keyboard-closed frame bounds, then focus the prompt. With the keyboard open, verify that the header stays attached and that you can see the focused typing area without scrolling manually. If a mouse or trackpad is connected, repeat by tapping the same composer. In populated Chat, verify that the top gutter halves without losing safe-area clearance and that history uses the available space up to the frame height cap.

For the empty-Chat comparison, keep the same ready, empty conversation with no dialog. In both viewports, keep the touchscreen available (`any-pointer: coarse`) and the width above 640 CSS pixels; a mouse or trackpad may be the primary pointer. Confirm the workspace has `data-workspace-keyboard="open"`. In browser inspection, compare the composer and status slots’ combined height with the effective compact measurement as described below. Both slot heights must be positive.

- **Compact:** When the controls fit, verify that the workspace sets `--chat-compact-height` and the header and compact Chat sit together just above the keyboard without blank history.
- **Set up capture:** In remote DevTools, add a non-pausing logpoint on the final `compact(...)` call in `watchCompactHistory` in `PiWebChat.tsx`. Log `[height, composerHeight, statusHeight]` before the call changes the cap.
- **Trigger fallback:** Constrain the viewport, for example with split-screen. Look for a sample with two positive control heights whose sum exceeds `height`. Confirm the cap clears while tablet fit stays active and the controls remain reachable.
- **Record the result:** If you cannot capture the shortfall and observe the resulting fallback, mark the case unexercised. An unset cap alone is not a pass.

On phones and tablets, check the caret while typing a multiline draft in both compact and populated Chat. Dismiss the keyboard and tap the still-focused input to reopen it. Rotate and change keyboard height. Check that the input stays above the keyboard without manual scrolling or a second keyboard-sized gap.

Pause a few lines above the live edge in a populated chat. Dismiss the keyboard. Check that the frame returns to its starting size and the same composer retains focus. Reopen the keyboard and confirm the draft and transcript are intact. If the taller view forced you to the end, reopening must return to the same lines, not resume following. Repeat after scrolling up with the keyboard closed: keep that new position instead. Jump to the end and repeat to check live follow.

Switch to Code and back, then lock and unlock the screen. Verify that the existing draft and typing area remain visible without manual scrolling. Check for jumps or reloads during both transitions. Repeat with reduced motion: Chat should follow the keyboard’s viewport changes without its own eased sizing transition or continued settling after the viewport stops changing. Mark unavailable device cases unexercised.

#### Check terminal and editor fonts

1. For [REQ-SETUP-034 AC5](../../sdd/spec/setup.md#req-setup-034-workspace-branding-presentation), record the test deployment’s [branding font](configuration.md#branding-and-domain). With default branding, display `iiii` and `WWWW` on separate lines in a terminal and a VS Code editor. Record each surface’s font family, size and column alignment.
2. Save Georgia and reload at unchanged zoom. Verify the Dashboard changes family. In both terminal and editor, confirm the family and size match their respective baselines and both lines end at the same column.
3. Save Cascadia Code, Source Code Pro, IBM Plex Mono, Fira Code and System monospace in turn. Reload each time and confirm the selected family in Terminal, fixed columns and an unchanged IDE editor.
4. Compare [UI scales](../../sdd/spec/setup.md#req-setup-037-workspace-ui-scale) of 80%, 90%, 100%, 110% and 120% at the same browser zoom. Terminal and Vibe body text should measure 11.2, 12.6, 14, 15.4 and 16.8 CSS px respectively.
5. At each scale, check typing, wrapping and the last visible row after resizing. Confirm Terminal and Vibe captions match in size and mobile controls remain usable.
6. Restore the original branding font and scale. Mark any unavailable surface unverified.

#### Check accent preferences

For [REQ-AGENT-288 AC6](../../sdd/spec/agents.md#req-agent-288-codeflare-chat-theme), check that the Vibe prompt outline matches the active Codeflare accent before focusing the prompt, while focused, and after blurring it. Change the accent without reopening Chat and repeat. In chat and shell modes, the outline stays 2 CSS px in all three states; the editor surface indicates focus without resizing it. Confirm that the surface retains its shell tint before, during, and after focus. Compare the attachment button bounds with the baseline at the same viewport and composer state. The bounds stay unchanged, and the accent stays continuous along the shared bottom and right edges. Open the attachment menu to confirm the button still works.

With personal overrides enabled, open Settings from the workspace. In Appearance, focus **Accent color** and press Escape. Settings should close and return focus to the opener. In an expanded API key field, Escape closes the inline editor first ([REQ-AGENT-019 AC6](../../sdd/spec/agents.md#req-agent-019-branded-settings-ui)).

For [REQ-AGENT-019 AC3](../../sdd/spec/agents.md#req-agent-019-branded-settings-ui), change color, font and UI scale. Compare the same account on another device and a different account in the same browser. Disable overrides and reload: all three controls and Reset disappear, but tips and button labels remain. Re-enable, reload and choose **Reset to admin defaults**. Verify that subsequent changes to admin defaults apply.

In a clean browser profile, check that **Show pointer splash animation** starts on below **Show tips on dashboard**. Compare their switch and help text styling ([REQ-AGENT-019 AC5](../../sdd/spec/agents.md#req-agent-019-branded-settings-ui)).

Turn the splash off. Pointer movement and clicks no longer animate the background. Reload to verify it stays off, then turn it back on and confirm the animation returns.

For [Vibe speaker presentation](../../sdd/spec/agents.md#req-agent-321-vibe-transcript-speaker-presentation), change the accent with a prompt and an ordinary agent reply visible. Without reopening Chat, verify that the prompt’s right edge matches the selected accent. The ordinary reply’s left edge stays neutral gray and its background stays transparent. Both edges match the 2 CSS px prompt outline. Saved questionnaire summaries use the same right edge as user messages.

#### Check Vibe composer shortcuts

On a phone or touch tablet, open **Settings → Session Defaults → Vibe Mode**. **Enter key as send** is off by default, so Enter starts a new line. Turn it on to send from the keyboard. Shift+Enter still adds a line with a physical keyboard. The choice stays in this browser.

On iOS, iPadOS and Android, try the switch with a draft already open. Rotate to landscape and check that the shortcut stays active. On a tablet, repeat in split view and with a mouse or trackpad attached. Confirm the switch remains visible and Enter follows the saved choice. Check that Enter sends once, still selects a highlighted command first, and never sends while confirming composed text. Turn it off and verify multiline input and the Send button. Check that Code Mode and other text fields are unchanged and the switch is absent on desktop, even in a narrow window.

For [REQ-AGENT-314](../../sdd/spec/agents.md#req-agent-314-chat-composer-branding), the empty composer displays “What would you like to do? Use / for commands, @ for files and # for models...” and exposes the same accessible hint and the name “Message Codeflare”.

In a disposable Git workspace, use one tracked and one untracked, non-ignored file with the same name prefix. From an empty focused editor, type `@` and that prefix. Only the tracked file should appear.

Clear the draft and repeat with `@` followed by a space and the same prefix. Both files should appear. From an empty focused editor, check `/` for commands and `#` for models. Clear the draft after each check.

#### Check Private input and bounded history

For [Vibe Private input](../../sdd/spec/agents.md#req-agent-323-vibe-private-input-and-bounded-history), ask Pi for Private input at a nonexistent file in an existing directory in a disposable workspace. Do not put the value in your prompt; enter a known synthetic value only in the form. In both formats, verify default masking and **Show** and **Hide**. Switch formats while the value is revealed and verify it becomes masked without losing it. The field background is 10% transparent without fading the text or controls. Confirm the destination, save, and compare the file contents exactly to the synthetic input. Verify the value is absent from the conversation. If the result is uncertain, use **Check status** instead of resubmitting.

For [Private Input presentation](../../sdd/spec/agents.md#req-agent-333-vibe-private-input-presentation-and-lifetime), compare the card’s tint and selected accent edge with an ordinary questionnaire. Enter an unsent synthetic draft and reconcile an equivalent request with the destination unchanged in the mounted view, without reloading, as in the [controlled Chromium refresh](../../scripts/ci/smoke-pi-web-system-rows.mjs): the field stays masked and keeps the draft. A changed destination clears the draft without submitting, even with the same request ID.

After an unavailable or uncertain Save, or while the request is still active and waiting, use only **Check status**. Never resend the prior value; enter a fresh value only after status confirms that the request is waiting and inactive. A saved file may still need **Notify agent**. After an acknowledged outcome the card disappears without deleting history. Reopen with delayed status: neither the field nor its surrounding panel should flash. A saved but unacknowledged request still offers **Notify agent**, never a second Save.

The manual procedure checks exact file contents and absence from the visible conversation. The [packaged Host fixture](../../scripts/ci/smoke-pi-web-host-handoff.mjs) also checks an existing-file collision and absence from model input, the Save response, the persisted transcript, and captured Host console output. It does not collect every upstream or browser log.

For bounded history, open DevTools Network in a conversation with a turn longer than one page. Check that the message count in `transcript-snapshot` (`page.messages`) and earlier `messages` responses is at most the requested `limit`. Across a split turn, verify that `earlier.start + earlier.messages.length` equals `later.start`, with no duplicate entries. Reload the same idle conversation and verify it restores the bounded tail. Confirm each older entry appears once, before the tail. This does not check Events disclosure persistence.

With Events hidden, open and reload a conversation where the last 100 records show only three replies and the preceding page contains only Events. The range counts records, not readable lines. Check the embedded snapshot and earlier page requests use `limit=100`. A fast page can finish before the loading state paints; the next page must still start. Without a swipe, Chat should keep loading earlier pages only until it can scroll or reaches the beginning. Open a busy chat too: if the first page already scrolls, there should be no automatic prepend. Check that the latest reply stays at the bottom, including when you show or hide Events ([REQ-AGENT-357 AC2](../../sdd/spec/agents.md#req-agent-357-vibe-reading-position-during-history-loading)).

Repeat with an earlier `messages` request in flight. Background the tab, interrupt that read, then return at the same window size. Without scrolling, check that Chat waits for the old request to settle, continues from the first missing record, and stops when the viewport can scroll. Let a tall row finish rendering shorter and check again. A request that already failed while Chat was visible must still wait for **Load earlier messages**, even after a tab switch.

Scroll up and pick a line of text **before** the next load starts. With the viewport fixed, it should stay within 1 px of its original position while the loading label appears, the page arrives and Events above it appear or disappear. Repeat while scrolling: only the gesture should move the text. Reaching the beginning or end can limit how far Chat can compensate ([REQ-AGENT-357 AC1](../../sdd/spec/agents.md#req-agent-357-vibe-reading-position-during-history-loading)).

For [live updates](../../sdd/spec/agents.md#req-agent-357-vibe-reading-position-during-history-loading), record a long Chat at phone and desktop widths with Events hidden. Upload a landscape picture and a portrait picture, including one while earlier pages are loading. Check the first frame of each upload and the arrival of older pictures: the live edge should stay within 1 px of the bottom.

Have the agent stream a formatted reply, run several tools and return single and grouped images. Step through the recording: formatted paragraphs should never revert to Markdown source, even as the last words arrive. Look for hidden rows flashing, thumbnails disappearing or the latest reply jumping away from the bottom. Show Events, open an image and the grouped Sources disclosure, then hide Events. Only deliberately shared images should remain in Chat.

Repeat with a message or image at the top of the viewport. The same row should stay within 1 px while content above it finishes loading and new outputs arrive below. Scroll during an update, then jump back to the end. Only the gesture should move the reader before the jump, and the next output should follow again.

While an older page is in flight, send a prompt. Check that the prompt stays above the streaming reply when the earlier messages arrive, and that both appear exactly once after refresh.

If older records remain after Chat reaches the target, verify that **Load earlier messages** still works. At the beginning of history, verify that requests stop. If an earlier page fails, check that it does not retry in a loop and that you can retry it manually.

#### Check Code startup questions

Use an isolated integration profile with user extensions allowed and a configured test model. In its agent directory, save `extensions/code-startup-question.ts` with only the `resources_discover` confirmation handler from [`verifyInitialCodePrompt`](../../scripts/ci/smoke-pi-web-host-handoff.mjs). Do not copy the smoke’s PTY or draft-receipt harness. Sync that file before stopping the setup container.

Start a fresh Classic Pi Code session in that profile. Use `startedAt` from the Host’s **Pre-warming tab 1 PTY** log for that Start as time zero. Confirm the question is visible and **Open** is absent. After two minutes, answer before the seven-minute deadline; then open and type an unsent draft. To exercise restore, first save a synthetic transcript in the same workspace and confirm it synced, then Resume in a replacement container and check that history appears.

For tiled Code, keep the primary socket disconnected while the question flag is present; progress must remain visible even with a connected secondary tile. Reconnect tab 1: the question replaces progress without offering **Open**. Disconnect tab 1 again while the question and secondary connection remain: progress returns. Mark this check unexercised if the sockets cannot be isolated. See [REQ-TERM-046 AC4–5](../../sdd/spec/terminal.md#req-term-046-visible-terminal-startup-connection).

In a separate disposable Start, observe the unanswered question before two minutes and confirm it is still pending after that cutoff. At seven minutes from the same Host timestamp, allowing for the next status poll, expect Stop-before-retry guidance and no **Open**. Mark the extended case unexercised if those observations or the clock cannot be verified. See the [REQ-SESSION-015 startup budget](../../sdd/spec/session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition).

If an authorized fixture confirms that a late answer reached Pi, verify the same Start stays failed and **Open** remains absent. Otherwise mark native late-answer delivery unexercised. The [Host readiness tests](../../host/__tests__/prewarm-orphan-expiry.test.js) exercise the failure latch separately ([REQ-SESSION-015 AC7](../../sdd/spec/session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition)).

#### Check the Vibe Advisor picker

- Use a disposable Vibe with more than 22 available models, as in the [stock Host smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs). Open `/advisor` from the slash menu, page forward and back, and distinguish duplicate names by provider/model ID.
- Save a reasoning model and effort. Reopen the picker and verify the choice is marked. Cancel once in model selection and again in the effort step for a different model. Neither cancellation may change the saved choice.
- For [REQ-AGENT-306](../../sdd/spec/agents.md#req-agent-306-advisor-configuration-in-vibe), confirm one save notice, no cancel notice, and no configuration messages in the transcript. In disposable Code, verify `/advisor` still uses the terminal picker.
- In a disposable Vibe fixture, add the test executor to `disabledForModels` in `advisor.json`. Restore the selection, then switch to and from that executor. Verify Advisor availability changes without new inbox notices.
- In a separate disposable restore, use a saved Advisor model ID absent from the registry and verify a warning appears.
- For the error check, place a directory at the fixture's `advisor.json` path and attempt to save. Verify the inbox reports the save failure.
- For [REQ-STOR-263](../../sdd/spec/storage.md#req-stor-263-advisor-settings-persistence), save a selection, confirm a successful sync, then restore into a fresh container and verify model and effort. Repeat for Include and Exclude. Mark unexercised setups as such; the Host smoke does not establish browser or R2 behavior.

#### Trace Vibe proxy failures

- Within the incident’s authorized scope, join matching browser reports and available Worker, Durable Object, and Host failure records by the opaque log-side `requestId`, never the browser hint. Missing or partial matches leave the unrecorded hops and cause unconfirmed ([REQ-AGENT-328](../../sdd/spec/agents.md#req-agent-328-vibe-failure-diagnostics)).
- `Pi Web browser failure` is a best-effort report of a recognized navigation fetch rejection, not an observed HTTP status. It cannot reach the logs while the reporting path is unreachable. <!-- @impl: src/routes/pi-web.ts::reportBrowserDiagnostic -->
- For `Pi Web proxy failure`, `Pi Web private port failure`, and `Pi Web upstream failure`, compare `stage`, `status`, and `transportCode`.
- Attribute a Host status to stock only for `http-status` records at `stock-response` or `websocket-handshake`. These records do not prove what the browser received. <!-- @impl: host/src/pi-web-proxy.ts::handle --> <!-- @impl: host/src/pi-web-proxy.ts::upgrade -->
- The Host can generate its own 503 even at `after-stock-headers`, for example when reading a buffered stock response fails before downstream headers are sent. <!-- @impl: host/src/pi-web-proxy.ts::handle -->
- For Stop failures other than 503, look for `kind: stop` in general Cloudflare failure logs. Do not expect Stop-specific response headers or replay an unconfirmed Stop.
- For `Pi Web Stop failed`, use the request ID from the [Stop 503 capture procedure](#check-desktop-and-mobile-layout). The notification bar is unchanged ([REQ-AGENT-318](../../sdd/spec/agents.md#req-agent-318-chat-stop-failure-diagnostics)).

#### Check stale frames and native questions

For [Vibe provider sign-in](../../sdd/spec/agents.md#req-agent-304-vibe-provider-sign-in), use a disposable session without credentials for the selected provider. Run `/login` and select a listed provider. Verify instructions or a prompt appear instead of an HTTP error. Cancel and verify the prompt closes and the cancel response for that same flow reports `status: "cancelled"`. Leave response submission to the packaged smoke; do not enter credentials in this check.

- Keep an old frame open during Terminal ownership. Refresh and reconnect its event socket; neither action can acquire a writer. A stale prompt cannot run. Worker tests separately exercise cross-owner and CSRF rejection.
- Stop the session without resuming. Repeat the refresh and reconnect while stopped. No replacement starts and the generation stays unchanged. Resume Chat and repeat with the old frame while the same transcript is active in the new generation.
- For [REQ-AGENT-274](../../sdd/spec/agents.md#req-agent-274-stock-pi-chat-controls), open a harmless file through Files, then select it with `@`. Quiet starts on and can be changed. Chat has no Git or worktree controls; ordinary Terminal and VS Code Git still work.
- After Vibe has provisioned its packages, start a fresh Code conversation with the same profile. Verify the first request triggers no bundled Pi Web naming request or fallback warning. Repeat after profile restoration.
- Use a disposable managed-adapter profile and fresh Pi Web runtime data. Before startup, append `/opt/codeflare/pi-web/node_modules/@jmfederico/pi-web/dist/pi-packages/workflows` to the restored profile’s `~/.pi/agent/settings.json` `packages` array, keeping existing entries. See the [stock service fixture](../../scripts/ci/smoke-pi-web-services.mjs).
- Start Vibe and verify Chat opens with that restored profile ([REQ-AGENT-272 AC7](../../sdd/spec/agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff)).
- From first visible Chat render and again after returning from Dashboard to the same session, check Git navigation and the composer’s command picker. Any appearance of Git navigation or `/worktree` fails ([REQ-AGENT-274](../../sdd/spec/agents.md#req-agent-274-stock-pi-chat-controls)).
- Use the synthetic confirmation fixture below. During Chat opening, leave **Resume the Pi handoff smoke transcript?** unanswered for over 25 seconds. Verify it remains answerable and **Open** is absent.
- Choose **Yes** and verify `pi-fixture-opening-yes.txt` appears and the same frame reaches **Open**.
- The [packaged Host smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) separately checks the timeout exception, original answer delivery, and writer fence. It does not exercise browser visibility.
- Once Chat is ready, submit `pi-fixture-question`. Choose **Yes** on **Continue the ready Chat fixture?**. Verify `pi-fixture-ready-yes.txt` appears without a model turn. Then send a separate harmless prompt and verify the composer works.
- In the ready Chat composer, use **Save to …** with synthetic attachments totaling 50 MB (50,000,000 bytes). Verify that the files land in the selected workspace folder.
- Repeat with a batch one byte larger, then with 17 small attachments. Confirm that neither rejected batch saves any files.
- In Samsung Internet, select a synthetic JPEG through the photo picker. Before Send, verify the same Chat shows the thumbnail without shifting the composer.
- Send the JPEG to an approved image-capable model. This passes only if the model correctly identifies a visible feature not disclosed in the prompt. If no approved image-capable model is available, mark this check untested.
- Verify Chat and Files remain available and Info, Updates, MCP Manager, Tasks, and Relays are absent from stock navigation. This does not verify MCP configuration.
- For [REQ-AGENT-282 AC1–2](../../sdd/spec/agents.md#req-agent-282-stock-pi-chat-navigation-and-footer-defaults), use a fresh browser and verify only Chat and Files are pinned on desktop and phone.
- Reopen Vibe in a browser with saved navigation preferences. Its fixed tabs stay available. The stock browser smoke verifies the saved values are unchanged. The required Terminal plugin remains enabled.
- Recovering an already-pending question after refresh is not required. For a [recoverable initial Chat service failure](../../sdd/spec/agents.md#req-agent-283-initial-chat-service-recovery), retry the same transcript only after the previous attempt is confirmed closed.

Workspace attachments survive Stop and Resume only with [full Workspace Sync](storage-and-sync.md#rclone-sync-modes-req-stor-003) and a successful sync. For independent persistence, switch the Dashboard to **Code** and open **Storage Browser**. On a phone, choose **Show storage** if GitHub appears first. Upload the files to **Uploads**, then use **Sync now** to read them in `~/Uploads` in the running session.

The [packaged Host handoff smoke](../../scripts/ci/smoke-pi-web-host-handoff.mjs) checks the 50 MB workspace batch limit and submits a synthetic JPEG above the old 1 MiB request ceiling to a fixture model. It does not verify browser picker transitions.

The [stock supervisor smoke](../../scripts/ci/smoke-pi-web-services.mjs) checks disabled plugins and runs [package reconciliation](mcp.md#client-configuration-and-migration) on a restored profile fixture before opening stock Chat. It verifies adapter preparation, no handoff warning, and a catalog request to a synthetic MCP server. It does not run full container startup or invoke an MCP tool.

The [supervisor-only smoke case](../../scripts/ci/smoke-pi-web-services.mjs) re-adds the bundled Manager after reconciliation and starts the supervisor without reconciling again. The supervisor preserves the registration, and the Pi config handoff extension reports ambiguity without changing the adapter config.

In the disposable workspace only, load the following as `handoff-fixture.ts` in the Pi agent’s `extensions` directory before opening Chat. It uses the same startup confirmation as the [packaged stock smoke](../../scripts/ci/smoke-pi-web-handoff.mjs) and adds the ready-state trigger. Start with both marker files absent; remove the fixture and marker files afterwards.

```ts
import { writeFile } from 'node:fs/promises';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
export default function (pi: ExtensionAPI) {
  const mark = (cwd: string, name: string) => writeFile(`${cwd}/${name}`, 'yes\n', { flag: 'wx' });
  pi.on('session_start', async (_event, ctx) => {
    if (ctx.mode === 'rpc' && await ctx.ui.confirm('Resume the Pi handoff smoke transcript?', 'Continue without a model turn.'))
      await mark(ctx.cwd, 'pi-fixture-opening-yes.txt');
  });
  pi.on('input', async (event, ctx) => {
    if (ctx.mode !== 'rpc' || event.text !== 'pi-fixture-question') return;
    if (await ctx.ui.confirm('Continue the ready Chat fixture?', 'Handle this input without a model turn.'))
      await mark(ctx.cwd, 'pi-fixture-ready-yes.txt');
    return { action: 'handled' };
  });
}
```

#### Future Herdr handoff qualification

Herdr Chat is not part of the current delivery. The [launcher fixture](../../host/__tests__/herdr-launcher.test.js) withholds the primary pane, then accepts only the wrapper command in that pane. The fixture does not run the wrapper.

The [packaged launcher fixture](../../scripts/ci/smoke-pi-web-launchers.mjs) observes a live wrapper in the Herdr primary pane and checks that native Pi does not start without a ticket. It does not simulate delayed readiness.

The restore checks below apply only if Herdr handoff is enabled in a future release.

- For [REQ-TERM-048](../../sdd/spec/terminal.md#req-term-048-managed-herdr-pi-writer-restore), Stop a live managed Herdr writer, then repeat with one already parked. Confirm the original pane retains the wrapper role.
- Restore with a different pane focused. The writer returns to the original pane. A legacy snapshot with no verified role restores its native Terminal and refuses Chat.

### Browser terminal link activation

OAuth shims print URLs rather than opening container browsers. The shared xterm link provider owns detection, reconstruction and browser opening. Classic retains activation; Herdr Ctrl-/Cmd-click and stationary mobile link taps open once without SGR input. Same-cell pointer jitter is allowed; moving cells cancels modified activation. Mobile link taps do not focus input or reset fullscreen history. Modified non-links still reach Herdr. <!-- @impl: web-ui/src/lib/terminal-link-provider.ts::registerMultiLineLinkProvider --> [REQ-TERM-042](../../sdd/spec/terminal.md#req-term-042-browser-terminal-link-activation).

The sign-in URL scanner belongs to the focused, initialized, connection-eligible pane visible in the workspace, even if the browser tab itself is hidden. Cleanup stays scoped to that session and terminal. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> [REQ-TERM-015](../../sdd/spec/terminal.md#req-term-015-focused-pane-owns-url-detection).

Detected plain-text links exclude unmatched trailing closing parentheses and sentence punctuation after a prose wrapper from the destination and clickable range. Internal, balanced, and percent-encoded parentheses are preserved. <!-- @impl: web-ui/src/lib/terminal-url-delimiters.ts::trimTerminalUrlParentheses --> <!-- @impl: web-ui/src/lib/terminal-link-provider.ts::registerMultiLineLinkProvider -->

The existing desktop and touch auth-link controls also recognize `auth.openai.com` regardless of path. <!-- @impl: web-ui/src/stores/terminal-url-detection.ts::isActionableUrl --> [REQ-TERM-042](../../sdd/spec/terminal.md#req-term-042-browser-terminal-link-activation).

<a id="explicit-terminal-link-qualification"></a>
#### Explicit terminal link qualification

For [REQ-TERM-042](../../sdd/spec/terminal.md#req-term-042-browser-terminal-link-activation), print labeled OSC 8 links in a disposable Classic terminal. The labels are not plain-text URLs, so this exercises xterm’s explicit-link path.

```sh
printf '\033]8;;https://example.com/report)\007Explicit web link\033]8;;\007\n'
printf '\033]8;;mailto:fixture@example.com\007Unsupported link\033]8;;\007\n'
```

- Click **Explicit web link** and decline. No tab opens. Click it again and approve. The initial navigation target must be exactly `https://example.com/report)`, before any redirect.
- Click **Unsupported link**. It must not offer navigation confirmation or open a destination. Only HTTP(S) explicit links are eligible.

### Terminal evidence boundaries

Component/store [classic-surface](../../sdd/spec/terminal.md#req-term-007-classic-topology-remains-available) and [MultiView focus/input](../../sdd/spec/terminal.md#req-term-017-multiview-pane-focus-and-input-routing) tests are controlled methods, not proof of physical terminal/editor retention or hosted browser acceptance. Source and dependency inspection supports ownership/compatibility judgment, not executed process or socket lifetime. Keep those evidence populations distinct.

### Terminal snapshot restoration acceptance

Use an already-authorized disposable terminal with bounded synthetic output. Interrupt only its browser transport while the host continues, then reconnect through the normal UI without restarting the process. Pass when the authoritative host screen replaces prior client content without duplication, returns to the live bottom and drops the old selection/viewport while tabs, tiling and any external editor remain intact. Exercise Classic and Herdr separately; retain only outcome booleans, not terminal contents. Missing authorized transport controls make the observation unavailable.

For REQ-IDE-063 AC3, retain an already-open external editor during the same authorized transport interruption. If the current client exposes a reconnection countdown, observe through its expiry before reconnecting: neither socket loss nor that client-only expiry may close/recreate the editor window or establish server-stopped authority. Reconnect normally and confirm the same editor remains usable. Do not manipulate clocks or prolong an outage without authorization; absent countdown or editor observations leave that case unverified.

Supplemental automated coverage remains in [container index](../../src/__tests__/container/index.test.ts), [terminal WebSocket](../../src/__tests__/routes/terminal-ws.test.ts), [session presentation](../../web-ui/src/__tests__/lib/session-presentation.test.ts), [session store](../../web-ui/src/__tests__/stores/session.test.ts), [TerminalArea](../../web-ui/src/__tests__/components/TerminalArea.test.tsx), and [workspace lifecycle](../../web-ui/src/__tests__/components/workspace-lifecycle.test.tsx) tests. These do not replace the manual observation above.

### MultiView focus continuity acceptance

Use two already-authorized connected MultiView panes and existing browser network inspection. Record connection identity and open/close counts, not headers or terminal payloads. Switch focus by click and touch; confirm both panes continue receiving output and benign input reaches only the focused pane. Pass only when the same pane surfaces and connections remain live without a new handshake or close. Missing authorized browser observations are unavailable evidence; this method does not authorize creating sessions or running a new harness.

Repeat with two Vibe sessions and a mixed pair. Type a different draft in each Chat, alternate focus and verify each draft stays in its own session. Check that the terminal buttons appear only for Code when normally available. Select a Chat to leave the grid and verify its draft survives. Opening the grid must not send a writer-switch request or connect a terminal for Chat. <!-- @impl: web-ui/src/components/Layout.tsx::multiViewChats --> <!-- @impl: web-ui/src/components/TerminalArea.tsx::TerminalArea -->

### Herdr clipboard compatibility boundary

Explicit copy uses OSC 52 standard `c` selector, valid base64/UTF-8, at most 64 KiB decoded. Reads/queries/invalid selectors/encoding/oversize are rejected. Herdr copy is independent of Classic right-click paste preference; Classic installs no Herdr write handler. Ctrl-/Cmd-V reads during trusted key gesture and pastes via xterm. Browser permission remains authoritative; content/queries are never logged and no second clipboard service exists. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/lib/osc52.ts::beginClipboardWrite -->

Samsung may reject asynchronous writes. The latest failure remains browser-local for the next trusted floating Paste control, which retries clipboard write and pastes retained text once. Older failure cannot overwrite newer state. Pi/Herdr copy toasts prove emission, not browser acceptance. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::pasteFromClipboard --> [REQ-TERM-032](../../sdd/spec/terminal.md#req-term-032-herdr-clipboard-compatibility-boundary), [REQ-TERM-041](../../sdd/spec/terminal.md#req-term-041-rejected-herdr-clipboard-recovery).

### Herdr attention and completion

Managed Pi/Claude fixed events use bounded authenticated loopback ingress in Herdr when inner OSC bytes are unavailable; no prose/paths/credentials enter it. Classic keeps native producer behavior. Herdr completion uses semantic status for valid recognized Pi/Claude pane rows, private public-API socket subscriptions and one ten-minute all-idle/done timer after observed work. Working cancels timer/queued completion, not input-required events; blocked/unknown or initial-ready/no-agent state cannot trigger completion. No pane identity/socket path reaches browser; timer does not extend user activity/lifetime. Local/Push Pi copy is **Ready for input**, Claude remains **Task completed**. Classic has no completion producer. A valid snapshot envelope can omit malformed recognized-agent rows before aggregation; outer-frame failure handling does not establish row-complete status evidence. <!-- @impl: host/src/herdr-agent-status.ts::HerdrAgentStatusMonitor --> [REQ-TERM-029](../../sdd/spec/terminal.md#req-term-029-herdr-status-gated-terminal-completion), [REQ-TERM-031](../../sdd/spec/terminal.md#req-term-031-herdr-notification-compatibility-boundary), [REQ-TERM-038](../../sdd/spec/terminal.md#req-term-038-herdr-semantic-status-owns-completion-readiness), [REQ-TERM-039](../../sdd/spec/terminal.md#req-term-039-herdr-completion-delivery-is-readiness-oriented).

Notification delivery coordinates event-specific suppression, a single local grant, no-client fallback, acknowledgement/expiry and idle isolation. If client cancellation arrives during notification-worker lookup, the current path can still call `showNotification` after that lookup while withholding confirmation; [REQ-TERM-023 AC2](../../sdd/spec/terminal.md#req-term-023-away-only-agent-notification-delivery) distinguishes this local-display limitation from suppressed confirmation and fallback. Per-device enrollment alone requests permission. Existing Partial deployed notification verification remains Partial; this relocation does not supply acceptance evidence.

## Guided Tours

Guided Tours ([REQ-TERM-055](../../sdd/spec/terminal.md#req-term-055-guided-tours)) start automatically the first time you use a feature. **Next** and **Back** explain controls without activating them. Clicking the highlighted control performs its usual action. If the card covers a control, use **Move tour** to switch sides. **Finish** marks the tour complete. **Close tour** or Escape dismisses it so it won’t start again on its own.

Open **Settings → Guided Tours** ([REQ-TERM-057](../../sdd/spec/terminal.md#req-term-057-guided-tours-in-settings)) to check progress or choose **Start**, **Resume** or **Replay**, even with **Automatic tours** off. The Settings tour runs in place. For another feature, follow its hint to open it. The tour waits until you do. Select **Cancel tour** on the notice or **Cancel queued tour** in Settings to withdraw the request.

Progress follows your account. If a change couldn’t be saved, select **Retry** in Guided Tours. **Reset all tours → Confirm reset** clears all progress and turns automatic tours back on. It leaves Guided Setup and dashboard tips alone.

For [Operator guided tours](operators.md#operator-guided-tours) ([REQ-TERM-065](../../sdd/spec/terminal.md#req-term-065-operator-guidance)), open **Operators** and select **Catalog**, **My Operators** or **Runs**. Choose **Tour** again inside a specific workflow or in Administration. Nested tours wait for you to start them. Navigating a tour does not approve a version, run an Operator or mark notifications as read.

### Guided tour entry checks

For [REQ-TERM-056](../../sdd/spec/terminal.md#req-term-056-guided-tour-entry) and [REQ-TERM-059](../../sdd/spec/terminal.md#req-term-059-dashboard-browser-guidance), use an account with automatic tours on and no saved progress for each case. Finish or dismiss the current tour before testing another.

For [REQ-TERM-060](../../sdd/spec/terminal.md#req-term-060-guided-tour-spotlight) AC1–4, advance to the Dashboard mode selector on phone, tablet and desktop. Check that the full border is visible and a line draws once from the selector to the adjacent card. Resize or rotate: both ends stay attached. The line extends where space allows and shortens when the keyboard or screen edge leaves less room for the card. With reduced motion the line appears immediately. For oversized targets, **Move tour** should uncover the opposite side.

For AC5–6, advance to GitHub Latest with session cards behind the instructions. On phone, tablet and desktop, try coral and blue. No session text should show through the dark card. Follow its accent border and connector to the highlighted control. Use **Back** and **Next** by touch and keyboard. Check focus and confirm the compass ring and announced step follow the same progress.

For AC7, replay a second tour with default appearance, then with a different font and UI scale. Compare the heading, body, progress and buttons with the selected interface font. At 80% and 120%, check that text resizes, wraps without clipping and all controls remain reachable.

| Open or use | Expected result |
|---|---|
| Dashboard, then a Vibe or Code session | The matching tour highlights available controls. Only an actual Pi prompt in Demo offers `/login` for a subscription or API key. Check that a shell and Enterprise never show that step. |
| Tasks & Graphs in Vibe or the Session Switcher | The panel’s own tour appears when it opens, not when its launcher first appears. |
| Dashboard in either mode | Follow the header from the mode selector to the profile icon and Settings, then move down through sessions and summary cards. In Vibe Mode, finish at Storage Usage. |
| Dashboard with Code Mode selected | After Storage Usage, use **Next** without touching either browser. Check **GitHub Browser**, then **Storage Browser**. On a phone, **Next** and **Back** reveal the correct browser. |
| Storage Browser controls in the Dashboard tour | Follow the toolbar from left to right, with Sync before Show hidden files when available. **Finish** ends the Dashboard tour at the last available control without returning to the profile icon. |
| Switch browsers with a phone keyboard | During a Dashboard browser step, tab to the switch. Try both directions with Enter, then Space. The tour follows the chosen browser, which stays visible. Focus lands on the button to switch back. |
| Replay Dashboard with automatic tours off | Check that the walkthrough covers both browsers in Code Mode without changing either standalone tour’s progress. |
| Standalone GitHub Browser and Storage Browser tours | After the Dashboard tour ends, interact with a browser to start its own tour. Flip both ways on mobile and check the destination. Open Storage in a session and check that its tour targets the open browser. |
| Settings normally | The Settings tour appears. Check that Guided Tours remains accessible with automatic tours off and in Enterprise. |
| VS Code | A failed or blocked launch shows no tour. Explicitly launch or focus the editor successfully and return to Codeflare. Instructions appear in Codeflare, not in the editor tab. |

Replay Settings from Guided Tours. Verify the panel opens Appearance and highlights its available controls, not just its heading. Advance through Session Defaults, Integrations when Cloudflare is available, Model Context Protocol, Guided Tours and, for admins only, Administration. Go back across each boundary and resume inside a different group. The target must be visible after expansion without changing settings, opening destinations or beginning authorization. Check Vibe Enter on phones and tablets, non-touch clipboard, editable versus managed auto-sleep, configured and empty portal lists, and the difference between replay and a confirmed reset.

On the Dashboard, check **GitHub Latest** and **Storage Usage** in both modes. The repository name opens GitHub. Select an enabled last-changed time to clone into a session. In Vibe Mode, with no eligible running session and room to create one, selecting that time starts a new session directly. If the time is disabled, for example because the session limit has been reached, the tour skips it. Advancing the tour must neither open GitHub nor start a clone. With an empty repository list, expect the summary but no repository or time highlight. Storage Usage explains counts and space, not a shortcut to open files.

In Code Mode, check that the Dashboard tour points to the GitHub connection control or repository search as available. With a repository listed, check that the name opens GitHub and the visibility label or size opens the clone picker. In Storage Browser, check the path and enabled toolbar controls. With GitHub disabled, expect only Storage Browser. Advancing the tour must not clone a repository, sync files or open an upload dialog.

In Vibe Mode, replay on phone, tablet and desktop. Follow the session header left to right, then Files and Events where available. In a compact empty chat or with Events hidden, expect no transcript highlight, even when resuming the retired “Follow the work” step. Show Events and keep an event group in view. **Next** and **Back** may highlight its disclosure, never the whole conversation. Scroll the event away or resume without it: continue to the prompt without moving the reading position. Check attachments, model and reasoning where available, then each workflow button in order. Navigation must not edit a draft or send anything.

| Vibe control | Check the tour against the current action |
|---|---|
| Tasks & Graphs | Opens the list with unfinished work. Otherwise prepares a request to create tasks and clean up eligible completed tasks. Review before sending. |
| Validator | When enabled, a short click or tap appends `Show execution graph.` to the draft. Send it to request the graph. Hold until the pause cue and release to pause instead. Tap while paused to resume. |
| Loop | Works through ready tasks and waits when blocked. Tap to pause or resume immediately. |
| Goal | With no goal, focus the prompt, suggesting `/goal` only when empty. Describe an objective and success criteria before sending. Active and resumable goals instead offer immediate pause or resume. |

In Tasks & Graphs, on a narrow phone and wider screens, follow counts → circular arrow → plus → task status. Check that the two button outlines are centered, clear of the divider and connected to the right icon. Go back without adding text. **Update Tasks** drafts a review or consolidation request and cleanup of completed tasks. With Validator enabled only accepted or validation-exempt completed tasks qualify for deletion. **New Task** also prepares an editable draft. Neither changes tasks on tap. Check replay with no actions and resume a previous graph step without repeating the heading.

In Code Mode, follow the header, first tab, plus, tiling when available and active terminal. In both Code and Vibe, verify that VS Code guidance explains browser access to the same files and commands running in the session, not on the local device. Return from the editor to a single stop on the launching control. In the switcher, check creation, optional MultiView, cards and menus in order. Compare Vibe direct launch with the Code agent chooser.

In both browsers, go forward and back through visible actions. GitHub Search filters loaded names. Refresh and the plug precede the list: the plug may immediately disconnect or offer corporate connection management. In Storage Browser, check Sync before Hidden, then selection, new folder, upload and Refresh. Refresh just reloads the listing and stats. Check row guidance outside selection mode and verify download guidance disappears for blocked downloads or folder-only selections. Navigation must not change files or accounts.

### Authoring a tour

Use the shared [tour IDs](../../src/lib/guided-tours.ts) and add the name, opening hint and ordered steps in the [typed catalogue](../../web-ui/src/lib/guided-tours/catalogue.ts). Keep each step ID stable across copy edits and reordering. Follow the [progress format](api-reference.md#guided-tour-progress) and reserve `completed` and `dismissed` for outcomes. Use `when` to omit unavailable features.

Put `data-tour` on the actual control. For an embedded control, resolve the active frame and shadow root in [targets.ts](../../web-ui/src/lib/guided-tours/targets.ts). Skip missing, hidden or disabled controls. Let [GuidedTourHost](../../web-ui/src/components/tours/GuidedTourHost.tsx) handle navigation and [the controller](../../web-ui/src/lib/guided-tours/controller.ts) save progress. Never simulate a click or submit a command. Change typography, color and spacing for every step in [guided-tours.css](../../web-ui/src/styles/guided-tours.css), and shared layout or controls in [TourSpotlight](../../web-ui/src/components/tours/TourSpotlight.tsx). Cover target eligibility in [TourTargets](../../web-ui/src/__tests__/components/TourTargets.test.ts) and progress, replay and capability changes in [GuidedTours](../../web-ui/src/__tests__/components/GuidedTours.test.tsx).

## GitHub and Storage workspace

In **Settings → Appearance**, turn off **Show tips on dashboard** to hide both the rotating strip and the guides above Dashboard rows. Tips start off unless an administrator enables them in [Branding](configuration.md#branding-and-domain). Your choice is saved in your account’s KV preferences, not in a cookie. It follows you across devices even if the default changes. A confirmed administrator reset restores the saved default on reload. You can then choose again. Older browser-only choices aren’t imported because a browser may be shared. There is no replacement Welcome card. With tips on, select **Next tip** anywhere on the strip or swipe horizontally to advance before the next 15-second change. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/stores/preferences.ts::dashboardTipsEnabled -->

In **GitHub Latest**, open a repository by name or use its timestamp to clone. In **GitHub Browser**, `private` and `internal` use the selected accent in resting metadata. The name still opens GitHub, but the entire **visibility | size** control opens the picker for a new or running session. If GitHub omits size, select visibility alone. In **Storage Browser**, counts and sizes are [informational](storage-and-sync.md#dashboard-storage-row-acceptance). <!-- @impl: web-ui/src/components/github/RepoRow.tsx::RepoRow -->

Code adds top-aligned GitHub and Storage browsers below the shared overview. Each list grows independently up to 264 CSS px on desktop and tablet. On mobile, one face fits its content up to 75% of viewport height. <!-- @impl: web-ui/src/components/Dashboard.tsx::flipBrowsers --> GitHub is the default when enabled; header controls flip to Storage and back, recomputing height. Disabled GitHub leaves Storage alone. <!-- @impl: web-ui/src/components/Dashboard.tsx::effectiveFace --> [REQ-GITHUB-009](../../sdd/spec/github.md#req-github-009-github-repository-list-viewport-and-empty-states), [REQ-GITHUB-010](../../sdd/spec/github.md#req-github-010-mobile-github-and-storage-face-switching), [REQ-GITHUB-012](../../sdd/spec/github.md#req-github-012-responsive-github-and-storage-panel-allocation).

For [REQ-GITHUB-002](../../sdd/spec/github.md#req-github-002-github-panel-and-repository-listing) AC4, search, refresh, and direct disconnect use `IconButton`. The configured corporate sign-in plug uses a native button with the same icon-button styling. <!-- @impl: web-ui/src/components/github/ConnectedHeader.tsx::ConnectedHeader --> <!-- @impl: web-ui/src/components/ui/IconButton.tsx::IconButton --> <!-- @test: web-ui/src/__tests__/components/GitHubPanel.test.tsx (GitHubPanel Component) --> <!-- @test: web-ui/src/__tests__/components/IconButton.test.tsx (IconButton) -->

Repository search is disclosed on demand at every breakpoint. Opening the magnify toggle reveals and synchronously focuses the input; touch also scrolls it above the keyboard. Closing hides the input and clears the filter, so hidden search cannot silently narrow the list. <!-- @impl: web-ui/src/components/github/GitHubPanel.tsx::toggleSearch --> [REQ-GITHUB-011](../../sdd/spec/github.md#req-github-011-mobile-search-disclosure-with-autofocus). Pixel allocation and protected-deployment viewport checks retain their manual qualifiers; source descriptions do not establish device acceptance.

The GitHub Browser appends the next page near the end of the visible unfiltered list, even if all rows fit. Clearing search normally resumes continuation. After a temporary append failure, clearing search restores **Retry loading more repositories**. Press it to retry the same page without discarding loaded rows. [Credential failures](../../sdd/spec/github.md#req-github-009-github-repository-list-viewport-and-empty-states) use the existing connection flow. First-page refresh and retry are unchanged. <!-- @impl: web-ui/src/components/github/RepoList.tsx::RepoList -->

On Dashboard return, the GitHub panel reuses its repository list and search. An unpaginated list may refresh quietly after five minutes; accumulated pages wait for explicit reload. Returning does not retry a failed continuation: use the same-page retry above. A changed connection discards the prior account's repositories. If the repository list reports `GITHUB_CREDENTIAL_REJECTED`, Dashboard return skips quiet list refresh. GitHub Latest offers [reconnect](#vibe-drawer-acceptance). This policy applies only to file and repository listings, not session status, readiness, or quota polling. <!-- @impl: web-ui/src/stores/github.ts::loadStatus -->

In [Vibe](../../sdd/spec/github.md#req-github-321-vibe-dashboard-browser-disclosure), only GitHub Latest and Storage Usage appear alongside the launcher and recent sessions. Switch to Code for the browsers. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard -->

### Workspace header acceptance

[REQ-AGENT-278](../../sdd/spec/agents.md#req-agent-278-narrow-workspace-header-fallback) covers dropdown placement and the second-row fallback. On both Dashboard and workspace, check that the dropdown sits immediately before Profile on desktop and tablet, whether it shows text or an icon.

Try a tablet viewport such as 960px. Resize the Dashboard through the tablet breakpoint in both modes. Verify the label appears when it fits and the icon replaces it when it does not.

Open the dropdown and verify **Vibe Mode** and **Code Mode**, with an accent-filled background only on the active choice and no “(Current)” suffix. With forced colors active, confirm the checkmark still distinguishes the active choice. In a running Pi workspace, switch modes and confirm the menu shows pending progress. When the destination activates, the menu closes and focus returns to its trigger.

- For [REQ-AGENT-276 AC2](../../sdd/spec/agents.md#req-agent-276-vibe-and-code-workspace-preference), change the Dashboard mode. Confirm Dashboard stays open, no session starts, and the default persists after reload.
- For [REQ-AGENT-276 AC7](../../sdd/spec/agents.md#req-agent-276-vibe-and-code-workspace-preference), with Pi still offered, reopen a running session in the opposite Dashboard mode after reload. It keeps its current mode without a handoff. Switch it from the workspace header.
- For [REQ-AGENT-276 AC6](../../sdd/spec/agents.md#req-agent-276-vibe-and-code-workspace-preference), with Pi still offered, Stop the disposable session normally, change the Dashboard default, and Resume. It opens in its last confirmed workspace mode.

For [REQ-AGENT-303](../../sdd/spec/agents.md#req-agent-303-session-surfaces-after-enterprise-pi-policy-changes), use disposable sessions where Pi remains installed but Enterprise policy no longer offers it:

- Reopen a generation whose `effectivePiSurface` is `chat`. Verify the unavailable notice appears and the browser Network panel shows no `POST` to the Pi Web `/_switch` endpoint.
- Resume a stopped session saved in Vibe. Verify Code opens and stays visible after reload.
- After Resume and again after reload, use authenticated `GET /api/sessions/:id`. Verify its `session` object has `piSurface: "chat"` and `effectivePiSurface: "terminal"`. <!-- @impl: src/routes/session/crud.ts::app.get -->

At 390px verify the icon-only dropdown sits before Profile and opens the same choices. Separately, on desktop, narrow the Dashboard card until the text no longer fits; the icon should replace it, and the label should return when it fits again.

Use an authorized running Enterprise workspace with the mode selector, VS Code, Vault, and the sleep countdown visible. Check uppercase mode labels in both headers and menus. At 100% the text trigger uses 16 px at weight 600. On Dashboard and in the workspace, compare the vertical center of each mode’s capitals with the chevron and neighboring icons.

Check both triggers are borderless. The selected accent crosses the letters or compact icon every 9.6 seconds: left to right in Code, right to left in Vibe. The chevron stays still. Reduced motion and forced colors keep both triggers static. On Dashboard, Settings, the Profile fallback and the operator icon match the mode trigger’s white base.

During startup compare the disabled Vibe and Code controls with the unavailable Vault icon. All should be the same solid gray with no sweep. Vault preparation still pulses in the accent and readiness uses green.

In a running workspace, compare the session switcher icon or chevron, Profile fallback, VS Code, Operators, available Vault, closed Storage and Settings with the mode trigger’s white base. The Dashboard shortcut keeps the selected accent, as does open Storage. Check that the profile photo and mode sweep are unchanged.

Check the **Visual Studio Code** tooltip. Narrow the viewport and verify **Visual Studio Code**, then Operators, then Vault enter Profile as needed. Check each moved action remains reachable. See [Operators](../../sdd/spec/operators.md#req-operator-040-owned-activity-control-presentation) and [Vault](../../sdd/spec/vault.md#req-vault-033-vault-button-availability-and-opening).

In both Dashboard and workspace headers, open Profile after Operators moves into it. Verify Operators and Usage have equally sized icons and aligned label starts ([REQ-OPERATOR-040](../../sdd/spec/operators.md#req-operator-040-owned-activity-control-presentation)).

For [REQ-AUTH-016 AC4 and AC7](../../sdd/spec/authentication.md#req-auth-016-header-user-dropdown), open Profile in both headers above 640 CSS px. Measure from the Profile button’s bottom edge: without email, 60px anchors the menu and 59px uses the bottom sheet. With email, add the rendered label height and gap to both thresholds. Set each viewport before opening Profile. Use a long address near 640px and verify the black label stays above the actions. For resizing an open workspace sheet that owns focus, follow [Profile dismissal acceptance](authentication.md#account-dropdown-layout-acceptance) instead. Repeat both threshold cases between 640px and 641px, using browser zoom if needed. Confirm `matchMedia('(640px < width < 641px)').matches` before counting each result. Check the rendered placement, not just the menu class.

At 390 CSS px, open Profile in both headers and compare the email badge and **Usage** action label in DevTools ([REQ-AUTH-027](../../sdd/spec/authentication.md#req-auth-027-mobile-profile-email-typography)). Their computed font sizes should match. Use the next check to verify address visibility and truncation.

Compare short and long addresses in both headers with desktop Profile anchored and with the bottom sheet open. The short address is fully visible. Use a test address wider than 90% of the viewport and verify the badge stays within the viewport, fills 90% of its width, and ends in an ellipsis. The action panel width stays unchanged, and the accessibility tree still contains the full address.

For [REQ-AUTH-016 AC5](../../sdd/spec/authentication.md#req-auth-016-header-user-dropdown), reduce height on desktop and mobile in both headers until the last action starts below the visible menu area. Verify the menu stays inside the viewport and scrolling it reveals the last action fully without scrolling the page. For these Profile checks, record the browser engine and version, and mark each unexercised case unverified.

At 375px, verify Settings is reachable and the groups retain the one-slot gap. Continue narrowing after overflow is exhausted until the utilities move to a second row. Verify every remaining action is reachable and each icon target measures 44 × 44 CSS px. Mark wrapping unverified if the fallback never appears.

### Application startup acceptance

Check [application startup](../../sdd/spec/authentication.md#req-auth-029-application-startup-wordmark) on a narrow phone and desktop. Reload with a managed accent, a saved personal accent and default settings. Before the account loads, expect the deployment color or default blue. Only enabled account choices should apply after authentication.

With [Branding and Domain](configuration.md#branding-and-domain) set, compare an installed launch with a normal tab. On slow standalone startup look for the uploaded icon above the configured title. A normal tab shows just the title. Check that long titles fit. Native splash layout and refresh are OS-controlled.

1. On a fast load, expect no wordmark flash. For a slow response, compare the centered white name with the Dashboard header and its size with the Vibe and Code switch labels.
2. Delay setup and account responses in turn. The name should shuffle without shifting or restarting. With reduced motion, expect a static name.
3. Release the response mid-shuffle. The page or recovery button must be usable immediately. Confirm that sign-in redirects never expose an empty screen.

### Dashboard tips acceptance

Use an isolated test deployment. Changing the [default or resetting tips](../../sdd/spec/setup.md#req-setup-035-dashboard-tips-default-and-reset) affects other accounts.

For [Dashboard tips](../../sdd/spec/agents.md#req-agent-300-dashboard-tip-rotation), [personal choices](../../sdd/spec/agents.md#req-agent-338-personal-dashboard-tips) and the [launcher](../../sdd/spec/github.md#req-github-331-dashboard-launcher-across-modes), use a clean test profile with sessions, connected GitHub and populated Storage. Record browser, device, actual system font, CSS width and zoom. Try 390, 820 and 1280 px as examples, not breakpoints. Also check a narrow phone, widths around 640 px, a two-line tablet layout and browser zoom up to 200%.

1. With no personal choice and the original Branding default, verify **Show tips on dashboard** starts off in Appearance. Its description reads “Show the tip strip and guides on Dashboard cards and browsers.”
2. Enable the default in Branding, save, reload and verify tips appear.
3. In Code, check five guides: opening or managing sessions, using GitHub names and timestamps, understanding bucket totals, cloning by visibility or size, and browsing folders and totals.
4. On mobile flip to inspect both browsers. Vibe keeps the overview only. Check disconnected GitHub guidance, then repeat with GitHub disabled and with no sessions: absent sections have no guide.
5. Compare two non-blue accents. Guides sit above the rows, right-aligned with a 16 px inset, two lines at 20 px leading at 100% scale. Allow extra wrapping for enlarged text.
6. Check the right edge matches the selected accent and fades to the normal border 53.2% of the way left. Reject an icon, gradient behind the text, or a guide that scrolls away inside a list.
7. Turn tips off while the strip is rotating. In both modes verify no strip, guide, Welcome card, gap, guide accent or extra tab stop. In a timer trace confirm rotation stops, including after reload.
8. Keep New Session, headings, data, toolbars and browser switching usable. Repeat with a status notice and an error visible: neither may disappear.
9. Verify the off choice in another browser for the same account. A different account without a choice still follows Branding.
10. Turn tips back on and verify one strip, one rotation schedule and the applicable guides return immediately.
11. Save an off default in Branding and reload. The personal on choice must still win.
12. Cancel **Reset dashboard tips for all users**. Reload and verify the personal choice is unchanged.
13. Confirm the reset. Reload both accounts, verify tips are off and turn them back on in Appearance.
14. Tab to the single **Next tip** button. Confirm visible focus and that assistive technology receives the final message, not random characters.
15. Test Enter, Space, clicks on both icons and text, a tap and horizontal swipes both ways between timer ticks. Each advances just once and retains keyboard focus; vertical scrolling must not advance.
16. Leave it alone for two 15-second changes. With reduced motion expect the same changes without scrambling.
17. Compare complete cycles on touch and non-touch devices. Expect 32 and 28 distinct tips respectively before repetition, with 26 shared. Check the paste shortcut only on touch and tiling only on desktop. Compare fresh visits for shuffled order.
18. Measure the rendered strip: no heading, a 19 px outline bulb on the left and 18 px multiple-circle outline on the right, no tip chevron.
19. Check 46 px left inset, regular 0.875rem deployment font (default JetBrains Mono) and 1.25rem leading. Vertically center one line if possible, otherwise two balanced lines. Longest settled line: 80–100% of reserved width.
20. Inspect transition frames for short and long messages at each width and after zooming. Glyphs must stay in the final text’s slots and lines, clear both icons and remain legible.
21. Reject clipping, a third line, changing line breaks during a scramble or movement of New Session or the overview. Mark missing device or font cases unverified.

<a id="vibe-drawer-acceptance"></a>

### Unified Dashboard acceptance

Compare the [Dashboard launcher](../../sdd/spec/github.md#req-github-331-dashboard-launcher-across-modes) in Vibe and Code at desktop, tablet and phone sizes. Check that the [shuffling **CODEFLARE** title](../../sdd/spec/github.md#req-github-323-responsive-vibe-dashboard-layout) matches **GITHUB LATEST** in size. With branding, check that the title keeps its configured case and the capitals align with the uploaded icon. Without an icon the title starts at the content edge. Keep 24 px between launcher and overview. On phones with space to spare, check equal space above the header and below the final section. Add enough sessions for overflow: the header stays at the top and the last section remains reachable by scrolling.

At 100% scale, check the 64 px tip strip sits 12 px above a full-width, 50 px tall **+ NEW SESSION** button on phones. Above 640 CSS px, check the 50 px strip sits 16 px left of a 162 × 50 px button.

Check equal space above and below the **NEW SESSION** capitals inside the button. Keep the launcher centered through small resizes, including 1023–1024 px, with room for two lines where needed. Repeat with tips off: verify the same button dimensions without an empty strip.

In [Storage Browser](../../sdd/spec/storage.md#req-stor-261-storage-breadcrumb-navigation), check that only `~/` in the path uses the accent, even inside a folder. In [Storage Usage](../../sdd/spec/storage.md#req-stor-264-dashboard-storage-rows-and-bucket-usage), the MDI database icon before the bucket name uses the same accent. On Dashboard and in the session switcher, compare the Pi glyph beside the session name with both summary icons. Check the same visible size, selected accent on neutral cards and the same contrasting ink as the session name on filled cards.

Check white (`#E8E8E8`) headings, profile, bucket, session, repository, file and folder names, plus Files, Folders, Storage, Transcript and Repos labels. On stopped Dashboard and switcher cards, CPU, MEM and HDD labels and icons match the white session name. Check gray (`#BCBCBC`) readings, other values, counts, timestamps, public visibility, separators, sizes, tips and guides. Check `private` and `internal` in the selected accent at rest. Running rows keep contrasting ink on their accent fill.

In Code, open the agent picker. Its right edge follows the launcher where space allows. The picker has a 90%-opaque background. Check the last-used label and scroll to the last allowed choice on both the phone sheet and the anchored menu.

Move the pointer across GitHub Latest, Storage Usage, both Code browsers and Recent Sessions. Scroll under a stationary pointer. Check that the 50% gray shade follows the whole row without separate cell shading or underlined links, with the running accent still visible. Storage counts remain informational. Check the separate clone, session menu and keyboard focus actions still work.

Check uppercase creation labels on Dashboard and in the switcher. On Dashboard, check **UPDATE PENDING**, **UPGRADING** and **FINALIZING**. At zero, partial and complete progress, verify fully opaque text and at least 4.5:1 contrast on both sides of the muted progress bar ([REQ-STOR-260 AC6](../../sdd/spec/storage.md#req-stor-260-dashboard-reconciliation-progress-and-ordering)).

On both surfaces, try **+ NEW SESSION**, stopped cards and editor retries by click, tap and keyboard during **UPGRADING**, at 100% and through **FINALIZING**, even after the update request returns. They must stay visible, dim and unable to launch. Live sessions remain accessible. After completion, verify that launch actions and the normal accent return only when other blockers clear ([REQ-AGENT-175 AC3](../../sdd/spec/agents.md#req-agent-175-environment-update-ui-lockdown)).

Hover over **+ NEW SESSION**: the edge highlights without underlining the label. Tab to it and confirm the focus outline remains visible. Repeat the [rotation checks](#dashboard-tips-acceptance). Confirm white ink on deep blue and at least 4.5:1 action contrast for light and dark custom accents. With GitHub disabled, a denied callback still shows the error, not a GitHub card.

In Vibe, verify there is no grip or browser tab stop. On mobile, pull at both scroll edges: ordinary scrolling must not be intercepted and no browsers should appear. Switch to Code: the browsers follow the overview. The launcher stays in place except when the whole phone stack recenters. Switch back from a focused browser and check focus returns to the mode control.

Codeflare defaults to 90% of the preferred browser text size (14.4 CSS px per rem with a 16 px browser default). Browser zoom and minimum touch hit areas remain independent.

In both modes, check a borderless Dashboard panel with up to 60rem of centered content, edge-to-edge on phones. The logo and Settings icon align with the outer card edges. Check 1rem semibold uppercase headings and 0.875rem regular names, values and tips. Session names, account names and bucket titles are uppercase. Check 1rem summary insets, 0.75rem below titles, 1.5rem between stacked sections and 1.25rem between the summary header and first label. Check a 2.25rem summary row pitch with tips on and off. Thin separators appear only between adjacent rows.

With GitHub enabled, check both a disconnected account and a `409 NOT_CONNECTED` list response. GitHub Latest shows **NOT CONNECTED** and **CONNECT GITHUB** on two black strips centered together horizontally and vertically below any guide. In a fixture with corporate sign-in configured, the button opens the corporate sign-in dialog ([REQ-GITHUB-332 AC7](../../sdd/spec/github.md#req-github-332-vibe-repository-list-recovery)).

With a connected account, compare the [profile links](../../sdd/spec/github.md#req-github-321-vibe-dashboard-browser-disclosure) in GitHub Latest and GitHub Browser. Both show the same accent-colored GitHub icon before the uppercase name without an `@` prefix, and open the profile in a new tab. For [Vibe repository shortcuts](../../sdd/spec/github.md#req-github-327-vibe-repository-shortcuts), use an authorized fixture with at least four loaded, accessible repositories with distinct activity timestamps. Shortcuts use `pushed_at` (any branch) when valid, otherwise `updated_at`, for both order and age. Verify the shortcuts appear without a request to `/api/github/owned-repo-counts`.

Set the fixture clock to `2026-03-04T12:00:00Z`. Load four repos in this order: A updated at `11:58Z` but pushed March 1 at `12:00Z`; B updated at `07:00Z` with no push time; C updated March 2 at `12:00Z` with no push time; D updated March 1 but pushed at `11:48Z`. Times without a date are on March 4. Verify exactly D (`12m ago`), B (`5h ago`), and C (`2d ago`), in that order. Verify the repository icon, repo-name-only links, and age-only controls. Open a repo link and verify the intended GitHub page opens in a new tab without launching a session.

Hover a repository name, then its timestamp: the same full row highlights, not just the timestamp or the whole card. Tab to the timestamp and confirm a visible focus outline. In Code, confirm the age opens the same clone picker as the browser action even without a running Pi session. Dismiss it without starting a session.

With separate authorization, use a disposable Vibe workspace and a repository with a known default branch and a distinguishable nondefault branch. With no running session, hover an age label for **Clone into a session**, then click it and choose **Open**. While **Restoring repositories…** is still visible for that clone, verify the Chat composer accepts a harmless prompt. If the clone finishes before this can be observed, mark the ordering check unexercised.

For [REQ-GITHUB-330](../../sdd/spec/github.md#req-github-330-workspace-mode-clone-destinations), use a Pi-enabled profile with disposable Pi and non-Pi sessions running. Verify the Vibe age control offers only eligible running Pi sessions and exactly one new destination, **New Pi session**. Exercise the live and new targets separately. From the Vibe picker, verify that the new clone opens Chat at `/app/session/<new-session-id>` before any Dashboard action. Then confirm the checkout in each selected session.

In a separate authorized profile or fixture that excludes Pi, verify zero new-session choices in the Vibe picker. In Code, confirm the browser offers enabled agents.

For [saved Code recovery](../../sdd/spec/github.md#req-github-322-clone-launch-recovery) (AC6), use a Pi-enabled profile and record the failed Code clone’s session identity. Verify Vibe does not offer its retry, then complete a **New Pi session** launch for the same repository. Return to Code and verify **Retry Start** targets the recorded session. Mark this case unexercised if the new Vibe launch does not complete.

The [Layout regression](../../web-ui/src/__tests__/components/Layout.test.tsx) holds Start pending in an automated fixture. After Back → Forward, the clone URL and startup progress return without the **Preparing Chat…** placeholder, switch shade, or Chat frame. The fixture then releases Start as failed and checks `/app/` after settlement. Cancellation is a separate fixture case.

For [REQ-GITHUB-330 AC4](../../sdd/spec/github.md#req-github-330-workspace-mode-clone-destinations), the automated newer-route case uses `history.pushState` to change the URL without switching away from the active clone. It then releases Start as failed, waits for that clone’s Dashboard card to become visible, and checks that the newer URL remains. No hosted fault fixture is established. Mark hosted failure cases unexercised unless an authorized fixture can preserve the active clone and observe Start settlement without reloading or switching sessions.

For [REQ-GITHUB-335](../../sdd/spec/github.md#req-github-335-quiet-github-latest-refresh), return after five minutes with a previously loaded list.

On return, hold `/api/github/repos?page=1` pending. Verify old shortcuts remain without loading text. Release a list with a differently named repository and valid `updated_at`; verify the new shortcut.

Compare the GitHub and Storage card bounds, surface color, border, corner radius, and padding in the same viewport, using Storage Usage as the reference. Repeat the comparison with a successfully loaded empty list. The black labels then read **NOTHING TO SHOW.** and **GO BUILD SOMETHING.** on two lines. Leave and return to Dashboard and check that both lines still appear once the empty list is confirmed.

For [REQ-GITHUB-332](../../sdd/spec/github.md#req-github-332-vibe-repository-list-recovery), use an authorized browser fixture with no loaded shortcuts. Return `503 GITHUB_REFRESH_UNAVAILABLE` on the first list request and an empty success on the next. Stay on Dashboard without reloading or clicking. Verify the centered **CONNECTION TO GITHUB** and **FAILED. RETRYING.** lines give way to the empty copy. Mark this browser check unexercised if the fixture is unavailable. In a separate case, start watching `/api/github/repos` in Network before returning `409 NOT_CONNECTED`. Verify the GitHub connection action appears. Keep Dashboard open for ten seconds after the response and confirm no automatic retry occurs before using the connection action.

With no shortcuts, return `502 GITHUB_CREDENTIAL_REJECTED` for the initial list. Expect **CLICK HERE TO** and **RECONNECT GITHUB** on two centered black strips, not empty-account copy. Stay on Dashboard for ten seconds and verify no timed list retry. Activate the button and verify it opens the existing GitHub connection flow.

After restore, check that the clone directory is the Git checkout root, its `origin` matches the selected `owner/repo`, and its checked-out branch matches the known default. A selected repo or a clone request alone does not pass. Record any case without the required fixture or authorization as unexercised.

In mobile Code, below 600 CSS px and from 600 through 640 CSS px, verify the borderless flip beside the browser heading has a visible keyboard focus indicator. Flip both ways. Focus follows the destination control; Tab cannot reach the inactive face. Repeat with reduced motion and expect an instant swap.

In both modes, verify Profile stays icon-only and the email appears on a black label above the open action panel without widening it. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard -->

### Recent Sessions acceptance

For [REQ-GITHUB-334](../../sdd/spec/github.md#req-github-334-recent-sessions-in-the-vibe-summary), use both modes with GitHub enabled. At 1440 × 844 verify the summaries sit side by side below the session list with tips on and off. Check the thin separators between cards. During consolidation and shutdown, verify the separator and accent fill stay visible with an amber dot. The fill clears when shutdown ends.

Leave 1.5rem above both Storage Usage and Storage Browser. With zero sessions the section is absent, GitHub Latest moves left and Storage Usage moves right. Only Code adds the browsers below.

With authorized disposable sessions, start two and reopen the first. Verify both use the chosen action accent, the earlier start stays first and other sessions follow by most recent activity. With both bright and dark accents, verify that text and visible controls contrast with the fill while the session runs, consolidates memory and shuts down. The Dashboard and switcher each use one frame. Check for a 3 px dark strip only between accented sessions, including while shutting down.

On wide desktops, check that the switcher fits one Dashboard column and ordinary rows are at least 7.75rem tall. CPU, MEM and HDD span the row, with labels above the values when space is tight. Check 0.75rem gaps between inline labels and values, including Transcript and Repos.

On the Dashboard and in the switcher, use a test fixture with CPU samples of `0%`, `18%` and `124%`. Expect `0/100%`, `18/100%` and `124/100%`, not a capped value. With no sample expect `...`. Verify status colors, idle timers, the session menu and conditional controls remain distinct and reachable. Repeat the [shutdown, Retry and Resume checks](container.md#shutdown-card-layout-acceptance). Compare the readings, Transcript and Repos with GitHub Latest: the text matches the 0.875rem repository names and the resource icons are 16 px. Confirm the [resume details](../../sdd/spec/session-lifecycle.md#req-session-248-session-card-summaries) show size and count without repository names.

On phones, check one to three ordinary sessions at natural height, then three full cards and 42 px of the fourth. Scroll inside Recent Sessions to reach older cards and scroll the overview to reach the summaries.

On tablets and desktops with two summaries below the list, add sessions one at a time. One card aligns with the left summary without an empty bordered cell. The second completes the row, the third starts on the left below, and the fourth fills the second row. The next row shows a 42 px preview of only the sessions present. Verify row-major order, readable resource values and menus, and reach the last session by touch and keyboard. Rotate across the phone and desktop breakpoints and back. When enlarged type forces the summaries to stack, retain the phone list layout.

With six ordinary sessions at desktop reference size and 100% scale, expect two 124 px rows and a 42 px preview of the final pair. Turn tips on and confirm the same preview below the guide.

In both modes with tips on and off, confirm that no scroll hint appears, including with four or more cards. Only an actually overflowing list gains a keyboard scroll stop. Resize and repeat, reaching the final card by keyboard and touch.

- **Narrow tablet Code:** For [REQ-GITHUB-338](../../sdd/spec/github.md#req-github-338-storage-navigation-in-code), open Storage at 660 CSS px. Verify all Storage toolbar controls, including Upload and Refresh, fully fit.
- **Fitting Storage breadcrumb:** At 797 and 1440 CSS px, open a nested folder with a name that fits the rail. Verify the whole name is visible at the scroll end and all toolbar controls fit.
- **Overflowing Storage breadcrumb:** At both widths, open a folder whose name exceeds the rail. Verify it reaches the end, you can scroll back to an ancestor, and all toolbar controls still fit.
- **Full path:** Separately hover over the current crumb and compare its tooltip with the full folder path ([REQ-STOR-261](../../sdd/spec/storage.md#req-stor-261-storage-breadcrumb-navigation)).

### GitHub workspace manual acceptance

Reuse the protected Integration viewport checks in [REQ-GITHUB-012](../../sdd/spec/github.md#req-github-012-responsive-github-and-storage-panel-allocation) and the [Integration checklist](deployment.md#integration-acceptance-checklist), with an authorized connected test account. Record browser/device/version and viewport; these are methods, not executed results.

- Select **Code**. At desktop/tablet sizes, confirm the two panels align at the top, repository overflow scrolls and every fetched repository remains reachable.
  - On a fresh mobile Code Dashboard with GitHub enabled, tap **Show storage** once without first focusing it. Storage should replace GitHub and stay visible. Tap **Show GitHub** once to return.
  - Start a vertical scroll on either control and confirm it does not switch browsers.
  - In mobile Code, activate each flip control by keyboard. Confirm focus lands on the incoming panel’s flip control in both directions ([REQ-GITHUB-010](../../sdd/spec/github.md#req-github-010-mobile-github-and-storage-face-switching), AC5). Repeat with reduced motion and confirm an instant swap.
  - With production styles on desktop and tablet, shorten each viewport until the frame height is under 600 CSS px. Verify both browsers remain visible without flip controls.
- On a supported touch device, tap the search toggle: observe the actual OS keyboard opening and the input remaining visible above it while typing.
  - Hide search and confirm the filter clears and all loaded rows are reachable. In the unfiltered list with pages remaining, approach the end and verify another page appends. Mocked scroll calls do not establish rendered geometry.

## Backend state and client connectivity

D1 is shared backend authority: `stopped`, `starting`, `running`, `unreachable`, `stopping`, ordered by generation/revision. The DO controls processes; only matching positive exit evidence releases ownership. [Sessions & Runtime](container.md#lifecycle-authority) owns that contract.

From the current session’s dropdown, submitting **Stop**, **Kill**, or confirmed **Delete** closes the action menu and picker and returns immediately to Dashboard, without waiting or reloading ([REQ-SESSION-006](../../sdd/spec/session-lifecycle.md#req-session-006-user-can-start-stop-restart-and-delete-sessions)). Navigation does not confirm shutdown or workspace disposal. See the action-specific outcomes below.

Both Dashboard and session-dropdown menus expose **Retry Stop** for persisted `stopping` without an active shutdown phase, and **Stop** for starting, running, or unreachable sessions outside that phase. An errored VS Code session can also be stopped from either menu. Retry preserves the session and uses the existing authenticated Stop endpoint; local pending attempts suppress duplicate requests but release that guard after failure or polling cancellation. After Kill confirms exit, its superseded Stop response cannot block or settle a Stop on the replacement ([REQ-SESSION-041 AC3](../../sdd/spec/session-lifecycle.md#req-session-041-stop-recovery-controls-and-local-attempt-fencing)). Unconfirmed termination stays `stopping`; Start requires authoritative completion. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @impl: web-ui/src/stores/session.ts::stopSession --> [REQ-SESSION-006](../../sdd/spec/session-lifecycle.md#req-session-006-user-can-start-stop-restart-and-delete-sessions).

Both menus also offer **Kill** for starting, running, unreachable, and stopping sessions, and during active shutdown phases, including a stopped session with a queued headless retry. No terminal needs to open. Kill bypasses graceful Stop and final sync; unsynced edits may be lost. See [REQ-SESSION-038](../../sdd/spec/session-lifecycle.md#req-session-038-user-can-force-kill-a-session-container).

On Dashboard and switcher cards, a running Terminal workspace shows bright green ACTIVE with a dark rim for a local connection to the current surface and blue IDLE otherwise. Classic checks the selected outer tab and Herdr checks terminal `1`, even in MultiView or while Dashboard retains a connected pane. A hidden tab cannot supply presence. Neither label is persisted or inferred for another device. <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation -->

For Pi Web, verify ACTIVE on each visible Chat after its current conversation connects. Check IDLE during preload, while parked on Dashboard, on disconnection and after generation replacement until the new conversation connects. A terminal socket, iframe load or notification channel alone cannot establish Chat presence. <!-- @impl: web-ui/src/components/Layout.tsx::presenceSource --> <!-- @impl: web-ui/src/components/PiWebChat.tsx::StockChatFrame --> <!-- @test: web-ui/src/__tests__/components/Layout.test.tsx (REQ-TERM-045 AC1/AC2: only the selected open Chat and current generation can supply live presence) -->

For Terminal workspaces, initialization, starting, unreachable, stopping and shutdown use amber; stopped is gray. Errors and failed memory consolidation are red. The accessible status follows the dot, with the phase subtitle supplying the shutdown announcement. <!-- @impl: web-ui/src/lib/session-presentation.ts::sessionCardIndicator --> The Dashboard and session dropdown can show an ordered STOPPED state without dismissing the terminal’s pending Ready screen. ([REQ-SESSION-043 AC5](../../sdd/spec/session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery)) Countdown expiry cannot establish stopped or dispose workspace state; there is no separate recovery-countdown requirement. <!-- @impl: web-ui/src/lib/session-presentation.ts::terminalPresentation -->

For a completed Start whose workspace is retained, three current, successful batch reads omitting the session hide its cards on the Dashboard and dropdown. A current row resets the streak; failed reads and stale rows do not. A missing card alone does not confirm deletion or dispose the terminal. [REQ-SESSION-244 AC5](../../sdd/spec/session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling). <!-- @impl: web-ui/src/stores/session-polling.ts::refreshSessionStatusesOnce -->

If a card disappears while Delete is awaiting confirmation, its menu closes and discards the confirmation. Deleting that session or another one requires a fresh confirmation. [REQ-SESSION-244 AC6](../../sdd/spec/session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling). <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown -->

Terminal objects, tabs and tiling remain mounted through transport uncertainty; reattachment deliberately rebuilds buffer/scrollback from the host snapshot rather than retaining prior selection or viewport position. [Terminal restore frame](../../web-ui/src/stores/terminal.ts#L354-L385). Newer authoritative shutdown/deletion evidence owns disposal. [Session polling ownership](../../web-ui/src/stores/session-polling.ts#L266-L335). D1 outage retains the last ordered view, with its status-unavailable notice on the Dashboard rather than an additional active-terminal notice. <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard --> [REQ-TERM-045](../../sdd/spec/terminal.md#req-term-045-local-terminal-presence-presents-active-or-idle) retains its remaining ownership/ordering qualification.

VS Code runs in a separate browser window or tab. Its ready running/unreachable indicator remains green, not Terminal ACTIVE/IDLE; explicit Open focuses the retained live window or opens that session's named target without Start. Codeflare does not add a separate editor-connectivity notice. D1 status outage retains ordered state and shows the Dashboard notice. [REQ-IDE-055](../../sdd/spec/browser-ide.md#req-ide-055-ide-lifecycle-and-connectivity-are-presented-separately) owns ordered status and readiness. [REQ-IDE-063](../../sdd/spec/browser-ide.md#req-ide-063-retained-browser-editor-window-ownership) owns external-window retention, Open and workspace disposal; an allowed disposal transition does not close a browser-owned editor window. <!-- @impl: web-ui/src/lib/browser-ide-window.ts::createBrowserIdeWindowOpener --> <!-- @impl: web-ui/src/components/SessionStatCard.tsx::SessionStatCard --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard -->

<a id="code-server-browser-ide"></a>
<a id="browser-ide"></a>
<a id="browser-ide-internals"></a>
## Browser IDE workspace behavior

**Canonical behavior anchor: `#browser-ide`.** Browser IDE is the per-session advanced code-server editor, not Cloudflare Browser Run automation. Public routes and client behavior belong here; implementation inventory, adapter composition, private API mechanics and package verification belong exclusively to [`openvscode/README.md`](../../openvscode/README.md). The legacy directory name is intentional, not evidence of an OpenVSCode runtime.

Editor proxy activity is recorded separately from lifecycle. For a session observed running, a proxy response below HTTP 400 schedules a D1 activity update and generation-checked readiness write. That branch includes upgrade responses; its predicate does not establish a healthy editor service. An unreachable session does not use this traffic-triggered update path. <!-- @impl: src/routes/vscode.ts::handleVscodeRequest --> [REQ-IDE-056](../../sdd/spec/browser-ide.md#req-ide-056-editor-readiness-and-activity-merge).

### Workspace launch and availability

The immutable workspace stamp determines dashboard behavior. A VS Code session starts editor after init without host terminal/Herdr prewarm, stays on dashboard, progresses **Preparing**→**Open**, and opens/reuses one editor tab. Changing Default workspace affects future sessions only. Stop/Delete may leave existing editor tab unavailable; dashboard does not close it. Terminal session keeps its terminal and pays no editor process cost until explicit eligible editor request. Header launches the active advanced running session. Non-advanced requests get a clear non-refreshing denial; warming retries are bounded, not an infinite loop. Supervisor lifetime/reaping stays in [Sessions & Runtime](container.md#code-server-browser-ide). [REQ-IDE-003](../../sdd/spec/browser-ide.md#req-ide-003-ide-lifecycle-and-availability), [REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions).

### Clean session-scoped proxy

Public `/api/vscode/<sessionId>/` stays selector-free. Worker and host independently reject `folder`, `workspace`, `ew`; exact session-prefix ownership prevents another session's path reaching editor. Only private loopback root receives `folder=/home/user/workspace`. Root-relative redirects strip selectors; absolute, scheme-relative and query-relative forms are not rewritten, so universal selector/path removal is not guaranteed. Host projects equivalent fixed `vscode-remote` folder URI with canonical public Host authority, not code-server's deliberate `remote` placeholder. Renderer/extension-host document identity therefore agree. <!-- @impl: host/src/vscode-proxy.ts::projectVscodeWorkbenchWorkspace -->

Root workbench buffering caps 2 MiB and fails closed on missing/duplicate/malformed pinned meta shape or authority, compression or oversize. Assets/protocol stream normally. Native authorized DO `Stub.fetch` transports editor upgrades; HTTP uses existing-port forwarding. Neither starts a replacement runtime. code-server's `--auth none` is confined behind Access/owner chain/container Bearer, on loopback 13337; same-origin framing and proxy authentication remain independent. [REQ-IDE-001](../../sdd/spec/browser-ide.md#req-ide-001-per-session-browser-ide-served-through-the-worker-proxy), [REQ-IDE-012](../../sdd/spec/browser-ide.md#req-ide-012-fixed-clean-browser-ide-workspace-selection), [REQ-IDE-015](../../sdd/spec/browser-ide.md#req-ide-015-clean-browser-ide-url-and-private-workspace-selection), [REQ-IDE-035](../../sdd/spec/browser-ide.md#req-ide-035-canonical-browser-ide-workspace-projection).

### Editor activity transport

Pre-open browser frames retain original order/text/binary form under caps of 128 frames/8 MiB. Flush occurs after upstream open; overflow closes 1013 and cleanup releases listeners/frames on either close/error. Every client-to-server frame refreshes shared host `lastInputAt` without protocol parsing. Server output/socket presence do not become activity. <!-- @impl: host/src/vscode-proxy.ts::bridgeVscodeClientMessages --> [REQ-IDE-004](../../sdd/spec/browser-ide.md#req-ide-004-resilient-editor-activity-transport).

### Selected native IDE agent

Exact tab-1 Pi selects native **Codeflare** Chat/Inline Chat; exact supported Claude selects unchanged official Claude panel; invalid/unsupported selects empty base. Absent configuration defaults to Claude when the image includes it. If Claude is not built in, a Claude selection uses the empty base. Immutable bases compose with writable user installs; unsupported base stays empty even if user extensions exist. Agent processes/conversations are separate from terminal tab 1 and terminal history/runtime is never projected. No unrelated Accounts/Copilot login is required for Pi inference; compatibility model entries reject generation/authorization. Package-level inventory tables, participant identifiers, FIFO RPC adapters, proposal protocols, validation bounds, dialogs, tool restoration and process error handling are not duplicated here: see [Browser IDE agents](../../openvscode/README.md#selection-and-ui), [Native Pi Chat](../../openvscode/README.md#native-pi-chat), [Official Claude](../../openvscode/README.md#official-claude-code).

Pi panel is unrestricted; native Inline Chat returns validated host-owned edit proposals with controller-owned Keep/Close, not direct panel tool writes or synthetic approval transactions. Each invocation uses bounded canonical-workspace context; cold/replacement panel may hydrate visible history, warm panel/Inline omit replay and Inline does not mutate stored panel history. Native Pi RPC is request-lazy and reused after normal settlement. Reaping is bounded once reached, but cancellation can wait indefinitely on a blocked abort write before that reaper runs. Official Claude uses isolated ephemeral config/unrestricted bypassPermissions and its loopback-authenticated IDE MCP. [REQ-IDE-005/006/007/008/019/020/021/022](../../sdd/spec/browser-ide.md).

### Managed workspace settings and branding

Launch disables telemetry/updates/built-in proxying/Getting Started/workspace trust. Ephemeral User settings are prepared beneath the exact `--user-data-dir`, ignore recommendations and permit user extensions with managed `extensions.allowed` for every inventory. Pi/Claude/unsupported owned keys override restored preferences; preparation failure refuses launch. code-server's supported `--app-name Codeflare` sets title/trust branding; native participant/welcome use packaged product icon, no Code OSS patch. <!-- @impl: entrypoint.sh::_openvscode_prepare_agent --> <!-- @impl: entrypoint.sh::_openvscode_launch_once --> [REQ-IDE-009](../../sdd/spec/browser-ide.md#req-ide-009-frictionless-workspace-open-for-every-ide-agent), [REQ-IDE-039](../../sdd/spec/browser-ide.md#req-ide-039-codeflare-browser-ide-branding), [REQ-IDE-040](../../sdd/spec/browser-ide.md#req-ide-040-user-extension-allowance-policy).

Every inventory exposes **Bash** with `/bin/bash -l`, `MANUAL_TAB=1` to skip existing agent autostart, plus **Codeflare Session Agent** for the configured agent. In managed Code and Vibe workspaces this profile starts a separate Pi, not the primary conversation. Only lowercase auto-detected duplicate bash is suppressed; unrelated detected profiles remain. Terminal workspaces default Bash; VS Code workspaces default Codeflare Session Agent and welcome creates/reuses/focuses that integrated terminal once behind its welcome editor. Thus Bash-first package base and VS Code workspace-specific default are not conflicting promises. [REQ-IDE-047](../../sdd/spec/browser-ide.md#req-ide-047-bash-first-browser-ide-terminals), [REQ-IDE-048](../../sdd/spec/browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions). Package settings mechanics stay in [openvscode README](../../openvscode/README.md#selection-and-ui).

### Bounded IDE continuity

Live editor data/packages/databases/SQLite companions remain ephemeral under `/run/codeflare/openvscode/data`; extensions use its `extensions` child. After generation reap, a maximum-1-MiB atomic fail-closed `~/.codeflare/ide-ui-state.json` exports only theme, string `keyboard.layout`, and schema-valid canonical in-workspace Explorer/open-file resources. Restore prepares fresh workspace storage before inventory-managed settings override keys.

A separate maximum-64-KiB `~/.codeflare/ide-extensions.json` carries at most 50 lowercase ordinary identities/versions, durable warning acknowledgement, and at most 32 KiB of contributed global User settings. Atomic writers emit mode 0600; readers do not require that mode to accept the file. Lazy workbench-after-start restore never gates readiness. Live capture and reap share one manifest path; changed writes wake existing sync. The separate 256 KiB capture handoff stays local. Invalid intent stays unchanged and fixed IDs stay excluded. Uninstall requires matching `.obsolete` evidence; a platform-specific marker cannot remove another platform’s pin. Restore uses two workers and one structured not-found fallback, without retries. <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::restoreExtensionManifest --> <!-- @impl: openvscode/agent-sidebar/src/extension-persistence.ts::captureExtensionManifest --> <!-- @impl: openvscode/extension-persistence-policy.json::captureHandoffMaxBytes --> See [package continuity implementation](../../openvscode/README.md#user-managed-extension-continuity).

No VSIX/extracted bytes, raw database, global/workspace extension state, SecretStorage, Accounts, enablement, keybinding, snippet, authentication, chat history, logs, WAL/SHM enters sync. Private VSIX bytes stay local; capture can still record the registry identity and version. Simultaneous manifests converge whole-file newest-wins. Open VSX over TLS is the supported gallery, not an enforced host gallery allowlist. Code-server disables VSIX signatures and grants proposed APIs broadly. The root-capable-code warning gates manifest-driven installs and the first capture write with extension identities. It does not prevent the native host from activating an already-installed extension. Package pin risk acceptance remains [AD132](../decisions/README.md#ad132-user-extensions-are-a-bounded-manifest-over-an-immutable-base-inventory). [REQ-IDE-002/016/036/037/038](../../sdd/spec/browser-ide.md); storage policy remains in [Storage & Sync](storage-and-sync.md).

Company extension mutation requires both transported verified digests. Missing/mismatched managed manifest preserves current company state and shows remediation; runtime admission belongs to [Sessions & Runtime](container.md#managed-curation-startup-boundary).

### Integration acceptance

After deployment, create fresh Terminal and VS Code sessions. Confirm Terminal uses existing surface without editor until requested; VS Code remains dashboard-owned Preparing→Open, repeated clicks reuse one editor tab, creates one Codeflare Session Agent terminal and no host terminal connection. Change Default workspace and verify existing stamps unchanged. Stop/Delete leaves editor tab unavailable without dashboard closing it. Verify clean selector-free location, same-origin routing, canonical workspace, agent inventory/account-free behavior and isolated conversations. These are acceptance obligations, not evidence obtained by this documentation move.

### Attach Browser IDE to live Pi

Qualify live Code and Vibe attachment before rollout using [Browser IDE native manual acceptance](#browser-ide-native-manual-acceptance).

Opening VS Code from eligible [Code](../../sdd/spec/browser-ide.md#req-ide-065-attach-ide-to-the-running-code-terminal) shows **Live Code Pi**, which shares the existing terminal output and input. Closing that view detaches it. Opening from eligible [Vibe](../../sdd/spec/browser-ide.md#req-ide-066-attach-ide-to-the-running-vibe-conversation) embeds the current Chat. Live attachment requires a current writer and browser session storage. Welcome in the selected editor must first read the launch within three minutes; that window does not expire an established attachment. If Welcome was closed, run **Codeflare: Open Welcome**, then launch VS Code again from the active session. Neither path starts another Pi or switches the session. A dedicated VS Code workspace still starts its own agent; the **Codeflare Session Agent** profile remains a separate launch. <!-- @impl: openvscode/agent-sidebar/src/welcome-extension.ts::liveCodeTerminal --> <!-- @impl: openvscode/agent-sidebar/src/welcome.ts::livePiScript -->

The editor can open without a new [live Pi selection](../../sdd/spec/browser-ide.md#req-ide-067-live-pi-attachment-selection-in-the-browser-ide). If a write fails and the old selection can be cleared, the previous launch is not replayed. Loss of storage access does not itself detach an established view. If the dashboard can still address a reused editor tab that has navigated to another origin, the first launch returns that tab to the ordinary editor. Once it returns, launch VS Code again from the active Code or Vibe session to attach.

### Browser IDE native manual acceptance

Use authorized disposable Integration sessions on the selected image. These are verification procedures, not execution results. Session creation, inference, notifications/permissions and fixture writes require their own authorization; this table grants none. Use harmless workspace fixtures, not user content. Compare observable outcomes with the stated criteria and existing constraints.

| Requirement / check | Action | Observable pass/fail |
|---|---|---|
| [REQ-IDE-065](../../sdd/spec/browser-ide.md#req-ide-065-attach-ide-to-the-running-code-terminal) — Live Code | Open VS Code from disposable Code after one permitted turn. Type a distinctive benign prompt in **Live Code Pi**, close that terminal, and reopen VS Code from Code. | The original terminal sees the prompt and reply, and the IDE shows existing scrollback. Closing detaches without interrupting Pi; reopening reattaches without replacing the editor. |
| [REQ-IDE-066](../../sdd/spec/browser-ide.md#req-ide-066-attach-ide-to-the-running-vibe-conversation) — Live Vibe | Open VS Code from disposable Vibe after one permitted turn. Submit one benign prompt from each view, then switch to Code and try the old Chat view. | Both views show the same turns once. The retired view is unavailable or rejects the attempted prompt without adding a turn or opening a new writer. Check dedicated startup separately under [Integration acceptance](#integration-acceptance). |
| REQ-IDE-005 AC5 — Account-free Chat | In three fresh Pi sessions, open Codeflare native Chat and complete one authorized harmless request without changing account or model setup. | Each request completes through Codeflare without account setup, authorization or a model-selection prerequisite. Any setup prompt or blocked request fails. |
| REQ-IDE-005 AC6 — Selected inventory | Open three fresh sessions for each applicable Pi, Claude and unsupported selection. Check Claude on a Claude-enabled image and check editor-only fallback for legacy Claude selection on an image without Claude. Inspect the running editor's agent extensions and surfaces. | Pi exposes Codeflare native Chat. The official Claude extension appears only for Claude on a Claude-enabled image. Unsupported and omitted-Claude cases expose neither. Wrong, missing expected or duplicate agent inventory fails. |
| [REQ-IDE-060](../../sdd/spec/browser-ide.md#req-ide-060-native-editor-context) AC2 — Official Claude context | In three fresh Claude sessions, open a harmless workspace file with a known diagnostic, select a distinctive fragment, ask about that context and request a native diff. Inspect the IDE MCP listener through authorized host access without revealing its token. | Claude receives the active file, selection and diagnostic and presents its native diff. MCP is authenticated and loopback-only. Missing context/diff, unauthenticated access or a public listener fails. |
| REQ-IDE-018 AC1 — Pi notifications | With notification permission separately authorized, complete a Pi response and trigger a native confirmation while the editor is unfocused. Repeat focused and permission-denied cases; activate a delivered notification and observe its lifetime. | Unfocused responses/confirmations follow Code OSS notifications, permission and lifetime policy; focused or denied cases do not bypass that policy. Notification activation focuses the editor. Duplicate terminal-bridge delivery or permission bypass fails. |
| REQ-IDE-018 AC4 — Claude notifications | In an official Claude panel, trigger an authorized action that produces an upstream in-product notification; inspect its presentation and dismissal. | The official panel presents and dismisses its upstream notification normally, with no Codeflare duplicate or unrelated native Chat setup. Missing notification for the triggered event or broken dismissal fails. |
| REQ-IDE-019 AC2 — Inline eligibility | At initial readiness of a fresh Pi editor, open Inline Chat's model picker before submitting any request. | Codeflare is selectable and initially default from its own provider, without Copilot login. A missing model, nondefault selection or login prerequisite fails. |
| REQ-IDE-019 AC3 — Selected-code refactoring | Select harmless fixture code and invoke editor Inline Chat to request a bounded refactor. | Codeflare handles the selected-code request in the editor without Copilot login. Login, panel handoff or no Codeflare dispatch fails. |
| REQ-IDE-019 AC4 — Empty-selection generation | Put the caret in the fixture without selecting text, invoke editor Inline Chat and request a small generation. | Codeflare handles the empty-selection request without Copilot login. A selection prerequisite, login or panel handoff fails. |
| REQ-IDE-019 AC6 — Agent selector | In a fresh Pi editor, open the Code OSS Agent selector and inspect every discovered Codeflare custom agent. | Each Codeflare custom agent appears exactly once. Missing or duplicate entries fail. |
| REQ-IDE-020 AC5 / REQ-IDE-033 AC6 — Native Keep | Record fixture content, generate an Inline proposal and select native Keep in the invoking editor. | Keep accepts the displayed changes, settles the Inline session and leaves controller-owned review state disposed. Missing Keep, different changes or an unsettled session fails. |
| REQ-IDE-020 AC6 / REQ-IDE-033 AC6 — Native rejection and Undo / Native Keep and Close | Record fixture content, generate a proposal and use native Close to reject it. Separately accept another proposal with Keep, then use native Undo. | Close restores the pre-proposal content and disposes the Inline session; Undo restores content through the native edit transaction. Surviving proposal changes or unsettled review state fails. |
| REQ-IDE-033 AC7 — Immediate Inline reentry | Immediately after each Keep and Close outcome, submit a second Inline request in the same document; inspect tabs and editor groups. | Each second request reaches Codeflare without document-URI errors; no duplicate editor tab or group appears. Failure, waiting for a reopen or duplication fails. |
| REQ-IDE-021 AC1/AC4/AC5 — Account-free chrome | Inspect fresh Pi, Claude and unsupported editors, including the activity bar and Chat title bar. In Pi, also inspect available Codeflare models. | Accounts and Chat sign-in controls are hidden in every inventory. Pi hides unrelated built-in AI setup while retaining account-free Codeflare models. Visible unrelated setup/sign-in chrome or lost Codeflare models fails. |
| REQ-IDE-024 AC3 — Welcome presentation | Open the welcome editor in light/dark themes at desktop/mobile widths; enable reduced motion and repeat. Navigate its controls by keyboard. | Text and controls remain legible and reachable without viewport clipping in both themes and widths. Reduced motion suppresses animation/transitions. Unreadable, inaccessible or clipped content, or retained motion, fails. |
| REQ-IDE-027 AC1 — Panel thinking | Run an authorized harmless long panel request with a reasoning-capable provider, observing native thinking, final answer and tool progress. | Provider-authored thinking or summaries stream in native thinking UI separately from the answer. Repeated tool activity stays bounded by category. Missing/sequenced-as-answer thinking or unbounded repeated progress fails; raw hidden chain-of-thought is not requested. |
| REQ-IDE-029 AC1/AC4 — Inline feedback | Submit an edit request and observe progress while Inline Chat is active. Then request an already-satisfied harmless change and inspect the no-change response and document. | At most two immediate progress updates appear. An exposed no-change response renders its bounded summary without edits. The pinned view excludes responses without pending confirmation; details are secondary, not durable. Missing authored summary or unexpected edits fails; exclusion alone is the existing visibility constraint. |

<a id="mobile-terminal"></a>
## Interaction and Focus Model

<a id="multiview-availability"></a>
### MultiView Availability

On a tablet, choose two sessions. On desktop, choose two to four. MultiView is unavailable on phones. You can combine Vibe and Code or use just one mode. [REQ-TERM-012](../../sdd/spec/terminal.md#req-term-012-multiview-virtual-session-workspace), [REQ-TERM-013](../../sdd/spec/terminal.md#req-term-013-multiview-selection-flow).

Choose **Start MultiView** in the session switcher. With exactly two eligible sessions, their names appear together and both open immediately. With more, the switcher preselects your current session if eligible. Select running or initializing sessions and check the count, then choose **Open**. **Cancel** or Escape leaves your view unchanged. The grid fills the window regardless of your Appearance setting. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @impl: web-ui/src/components/Layout.tsx::handleOpenMultiView -->

The switcher marks **MultiView #1** as **Current** and lists the members. Select a session to view it alone without losing the layout. To restore the split and focus, tap **MultiView** beside the session name (split icon on narrower tablets) or choose **Return to MultiView** in the switcher. To clear the layout, open the grid and choose **MultiView options (⋮) → Remove layout**. This returns to Dashboard without stopping any sessions. <!-- @impl: web-ui/src/components/SessionSwitcher.tsx::SessionSwitcher --> <!-- @impl: web-ui/src/components/MultiViewActionRow.tsx::MultiViewActionRow -->

You can also reopen the saved layout from Dashboard in either mode. Saved membership can include initializing, starting, running, unreachable or stopping sessions. Stopped, errored and VS Code sessions are excluded. <!-- @impl: web-ui/src/stores/terminal-workspace.ts::reconcileMultiView --> <!-- @impl: web-ui/src/components/Dashboard.tsx::Dashboard -->

Active shutdown makes a session ineligible even if it still reports running. A selected session entering shutdown frees its slot; Cancel remains available if too few choices remain. Resume for unmerged memory is disabled while choosing panes. Resizing to a viewport without MultiView exits selection without launching. These picker rules do not change saved workspace membership. <!-- @impl: web-ui/src/components/SessionDropdown.tsx::SessionDropdown --> <!-- @impl: web-ui/src/components/SelectableSessionCard.tsx::SelectableSessionCard -->

### Cursor Visibility

Native xterm cursor is enabled with initial defaults `cursorBlink: true`, bar, color `#e4e4f0` and accent `#1a2332`. Buffer changes and DECTCEM visibility handlers restore the visible cursor to `#d97706` with the current terminal background as accent. No CSS cursor hiding/alternate-screen blanket hiding; only explicit DECTCEM suppresses it. Supported newer Claude/Copilot use native cursor instead of old duplicate ANSI cursor. Android IME compositor jail is separate and remains. Old orange-square CSS workarounds are historical, not current repair guidance. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> [REQ-MOB-008](../../sdd/spec/terminal.md#req-mob-008-cursor-visible-for-all-supported-agents).

### Keyboard Management

#### VirtualKeyboard API

Enable overlaysContent before terminal focus; disable on actual exit so ordinary inputs resize normally, never during terminal-to-terminal handoff. The VirtualKeyboard `geometrychange` event supplies keyboard height, not polling/timer-based verification ([REQ-MOB-002](../../sdd/spec/terminal.md#req-mob-002-virtual-keyboard-opens-reliably-on-tap) AC3).

#### Multi-pane focus handoff

`vkOpen`, `keyboardHeight`, overlaysContent are one window resource owned by focused terminal. The live `isFocusOnTerminalInput()` query recognizes the active terminal-input iframe, reads current focus rather than a cached value, and is the single discriminator used by every per-pane keyboard-teardown site: hook cleanup, per-input blur and one-tick Samsung focusout. Sibling handoff preserves overlay/signals. Exit/unmount is owner-aware: retiring pane clears only if it owns focus or no terminal remains focused; it cannot clear sibling state. This supersedes older unconditional iframe-removal teardown wording. [REQ-MOB-015](../../sdd/spec/terminal.md#req-mob-015-virtual-keyboard-persists-across-terminal-pane-focus-handoff) AC1. <!-- @impl: web-ui/src/lib/mobile.ts::isFocusOnTerminalInput --> <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::releaseKeyboardOnBlur --> <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput --> <!-- @test: web-ui/src/__tests__/lib/mobile.test.ts (reports focus resting on a terminal input iframe) -->

Classic retains established mouse/right-click/gesture behavior. Herdr ordinary mouse click/drag/wheel becomes SGR cell input, except browser link activation. Stationary single-finger trusted touchend sends one same-cell press/release, suppresses compatibility mouse, activates MultiView owner then opens mobile input. <!-- @impl: web-ui/src/lib/herdr-mouse.ts::attachHerdrMouseInput --> <!-- @impl: web-ui/src/lib/herdr-mouse.ts::sendHerdrTap --> <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::focusMobileTerminal --> Movement threshold/long press/multi-touch/cancel never activate. Detected links take precedence without SGR/focus. [REQ-MOB-020](../../sdd/spec/terminal.md#req-mob-020-terminal-touch-activation), [REQ-TERM-036](../../sdd/spec/terminal.md#req-term-036-browser-pointer-interaction-with-herdr), [REQ-TERM-017](../../sdd/spec/terminal.md#req-term-017-multiview-pane-focus-and-input-routing).

#### Background prewarm focus safety

Vault on-demand hidden same-origin prewarm is not deferred by terminal keyboard. Valid-token prewarm shell receives focus-inert guards before app scripts: focus/select/window.focus no-op, hidden-document focus blurred; parent restores prior terminal/input if iframe steals it. User-opened Vault is unaffected. [REQ-MOB-014](../../sdd/spec/terminal.md#req-mob-014-mobile-background-surface-focus-isolation), [REQ-VAULT-020](../../sdd/spec/vault.md#req-vault-020-vault-prewarm-focus-safety).

#### Samsung Internet Quirks

Bottom navigation inflates viewport and Samsung exposes no reliable address-bar-position API. User `samsungAddressBarTop` setting supplies that distinction; overlaysContent geometry plus narrow-screen compensation handles bottom position. These are event-driven compatibility patches, not polling/delayed state verification.

#### Stale `geometrychange` Ignore Window

[Samsung geometry filtering](../../sdd/spec/terminal.md#req-mob-024-samsung-stale-keyboard-geometry-filter) ignores cached geometry within 50 ms of an actual overlaysContent toggle. `overlaysContentChangedAt` must not restamp a no-op enable/disable, or the following real event is swallowed and keyboard height remains zero.

<a id="baselineinnerheight--viewportgrowth-compensation"></a>
#### `baselineInnerHeight` / `viewportGrowth` Compensation

Keyboard hides Samsung bottom bar, growing innerHeight without updating CSS viewport. `viewportGrowth=innerHeight-baselineInnerHeight` is subtracted from VK boundingRect height only on narrow bottom-bar layouts.

<a id="baselineinnerheight-immutability"></a>
#### `baselineInnerHeight` Immutability

Page-load baseline stays immutable through keyboard close/reset/stale checks. Only Fold physical screen switch (delta >200 px, keyboard closed) can update it. Samsung emits height-zero before returning navigation bar, so close-time rebasing captures inflated ~47 px and creates persistent gap.

#### Samsung Focusout Handler

Back dismissal may omit geometrychange. Samsung focusout waits one tick; if focus left all terminal input and keyboard was open, force-reset all signals. Sibling handoff does not reset; listener cleanup follows terminal deactivation.

#### Visibility Return Reset

Chrome focus restore force-resets stale signals and enables overlay before focus. Layout fallback force-resets and delays overlay enable 300 ms so Samsung cached events settle. Do not trust resume boundingRect for conditional resets.

Samsung compositor resume instead uses automatic dashboard bounce: reset, deactivate session/dashboard, reactivate after 50 ms cleanup gap, reconnect only visible sockets. Samsung input restore does not auto-focus; delayed overlay enable leaves keyboard closed until user tap. These are compatibility delays, not permission to infer backend stopped. [REQ-MOB-009](../../sdd/spec/terminal.md#req-mob-009-visibility-return-recovers-keyboard-state), [REQ-MOB-011](../../sdd/spec/terminal.md#req-mob-011-samsung-internet-keyboard-state-recovery).

Decorative WebGL canvases retire permanently on coarse-pointer backgrounding or any context loss, stop simulations, leave compositing and reveal dark CSS surface; no restoration request. Landing implementation remains a distinct owner. [REQ-MOB-018](../../sdd/spec/terminal.md#req-mob-018-decorative-webgl-canvas-retirement), [REQ-LANDING-009](../../sdd/spec/landing.md#req-landing-009-decorative-flare-failure-fallback).

#### FitAddon Management

Regular and Fullscreen use the full grid width. `scrollbar.showScrollbar: false` disables xterm's gutter without disabling scrollback. Keep the fit add-on paired with the pinned xterm release: older fitters subtract a scrollbar even if it is hidden. Fullscreen's own indicator stays in the last terminal column.

Browser events own keyboard geometry; refitting is not a continuous keyboard-state poll. Initial fitting retries a zero-height container for at most 20 animation frames. Keyboard refit (150-ms debounce), active-state RAF, ResizeObserver RAF and Herdr visibility-return RAF coordinate. A timer ID (`kbDebounceTimer`), not boolean, suppresses competing observer fits and clears safely on cancellation. Every fit requires mounted nonzero-height container; visibility return also requires visible document.

Keyboard refits and activation explicitly own mobile bottom anchoring; terminal output writes have no anchoring callback, and generic scroll correction stays inactive while a touch keyboard is open. Mobile open keyboard intentionally fit/bottom-anchors using buffer-authoritative `scrollBufferToBottom()`. Herdr Pi fullscreen history instead receives trusted End after pane activation and before opening focus; already-open taps preserve viewport. Without keyboard, fit preserves manual reader position and follows bottom only if previously there.

Re-command DOM through `resyncViewportScrollState()` on scroll-owning keyboard/activation/observer/init-overlay/lifecycle refits. Herdr visibility return fits, refreshes full xterm and sends same-size resize repaint. The shared layout refit skips sending a resize when dimensions are unchanged. The terminal's ResizeObserver can still forward the same dimensions through the resize-authority check. Herdr visibility return is a separate intentional same-size repaint. [REQ-MOB-010](../../sdd/spec/terminal.md#req-mob-010-fitaddon-fit-calls-are-coordinated), [REQ-MOB-021](../../sdd/spec/terminal.md#req-mob-021-terminal-follows-visible-container-changes), [REQ-MOB-022](../../sdd/spec/terminal.md#req-mob-022-herdr-mobile-input-focus-and-viewport).

#### Verify terminal width on mobile

To verify [REQ-MOB-021 AC3](../../sdd/spec/terminal.md#req-mob-021-terminal-follows-visible-container-changes), open a Regular terminal with scrollback. Resize the visible area, type through the last complete column, then scroll through earlier output by touch and return to the prompt. Switch to Fullscreen and repeat the resize. Verify the integrated indicator remains visible in the rightmost column while scrolling. Return to Regular and verify typing and scrollback still work. Neither mode should reserve a second gutter or clip the last column.

### Touch Input

#### Swipe Gestures

Horizontal arrows repeat every 80 ms while held. touchstart/move/end/cancel all use capture phase so xterm stopPropagation cannot strand repeat. Cleanup always clears timer. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures -->

The xterm Gesture document singleton cancels click synthesis; bubble-phase terminal propagation shield (never preventDefault) isolates terminal touches while capture handlers still run and outside touches stay unchanged. Classic retains browser synthesized click to focus. Herdr uses trusted touchend (prevents default) and direct focus path; compatibility mousedown/up/click are suppressed in bounded post-touch window using touch capability or start/end proximity, while identified hardware mouse passes. Confirmed Herdr scroll blurs stale input focus so Samsung cannot reopen keyboard on release. [REQ-MOB-002](../../sdd/spec/terminal.md#req-mob-002-virtual-keyboard-opens-reliably-on-tap) AC6, [REQ-MOB-020](../../sdd/spec/terminal.md#req-mob-020-terminal-touch-activation), [REQ-MOB-022](../../sdd/spec/terminal.md#req-mob-022-herdr-mobile-input-focus-and-viewport).

Classic converts accumulated swipe distance using `pixelsPerLine = max(12, round(fontSize × lineHeight))`, captured when gestures attach, and emits whole-line steps. Larger line metrics therefore yield fewer steps for the same pixel distance; the single-font fixture does not establish equal cross-font line counts. <!-- @impl: web-ui/src/lib/touch-gestures.ts::attachSwipeGestures -->

Keyboard closed: normal-buffer vertical swipes use BufferService deltas; alternate-screen wheel-capable application owns history, so Classic uses xterm DOM wheel encoding/inertia. Herdr sends proportional wheel steps without inertia and stops at release. Keyboard open: vertical swipes always arrows, even fullscreen mouse tracking; horizontal navigation remains. [REQ-MOB-005](../../sdd/spec/terminal.md#req-mob-005-swipe-gestures-send-arrow-keys-or-scroll), [REQ-MOB-017](../../sdd/spec/terminal.md#req-mob-017-fullscreen-application-touch-scrolling), [REQ-MOB-019](../../sdd/spec/terminal.md#req-mob-019-keyboard-mode-swipe-semantics).

`?debug=1` explicitly enables bounded content-free trace (12 newest records) over keyboard/viewport diagnostics: event order/final cancellation/touch origin/target/focus/moves/geometry, no terminal text/server state. <!-- @impl: web-ui/src/lib/touch-event-debug.ts::attachTouchEventDebug --> <!-- @test: web-ui/src/__tests__/lib/touch-event-debug.test.ts (touch event debug trace) --> [REQ-MOB-023](../../sdd/spec/terminal.md#req-mob-023-opt-in-mobile-input-diagnostics).

#### Input Architecture

- Separate iframe compositor contains Android IME caret. Scoped createElement override during terminal.open uses password input to suppress OS autocorrect, restored afterward. `_syncTextArea` stays active; freezing leaves focus at (0,0) and caused historical top snaps. Live iframe-document focus is not cached.
- Sticky Ctrl is single-use and expires after five seconds without a key press; Ctrl+C/Ctrl+D preserve expected input without intercepting ordinary typing.
- SpeechRecognition is independent of iframe input; supported mobile floating mic or desktop mic/Ctrl+Space captures one utterance (`continuous=false`, `interimResults=false`), then sends final text to terminal.input. Unsupported browser hides controls.
- FloatingTerminalButtons blurs iframe input before microphone permission when its state is `prompt` or unknown, and before clipboard read only when the permission query returns `prompt`. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons -->
  - Unsupported/failed clipboard permission inspection does not trigger that blur. The supplemental `setupMobileInput` clipboard paste path reads directly without this blur; not every paste path dismisses the keyboard. <!-- @impl: web-ui/src/components/FloatingTerminalButtons.tsx::FloatingTerminalButtons --> <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput -->
- Composition buffers swipe typing until commit. The mobile focus helper and Chrome resume path enable the overlay before focusing; not every direct focus call uses those paths. <!-- @impl: web-ui/src/lib/terminal-mobile-input.ts::setupMobileInput -->
- Floating normal-buffer page controls use buffer-derived page/bottom deltas; alternate-screen controls send PageUp/PageDown to application history, targeting focused MultiView pane even without a single active session.

[REQ-MOB-001/006/007/013/016](../../sdd/spec/terminal.md) retain automated/manual verification qualifiers; device/IME evidence is not inferred from unit tests.

<a id="xterm-61-color-scheme-report-suppression-git-fix-21"></a>
## Terminal Compatibility

The pinned xterm build includes deferred DOM synchronization/full-buffer anchoring, but optional color-scheme reporting is disabled with public typed `vtExtensions: { colorSchemeQuery: false }`. Default-on `CSI ?996n` replies and DECSET 2031 `CSI ?997;1n` theme pushes otherwise flood TUIs that toggle DECTCEM/theme and echo unsupported reports. This restores prior byte behavior; protocol owner is [REQ-TERM-019](../../sdd/spec/terminal.md#req-term-019-terminal-websocket-control-frames-and-protocol-guards) **AC4** (original mobile prose's AC2 reference was stale). <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal -->

Herdr Ctrl+B forwards only canonical prefix and suppresses browser bookmarks; Herdr owns action map (Help prefix+?, Settings prefix+s). Classic/unrelated modified keys stay with xterm, and OS-reserved combinations remain outside browser control. [REQ-TERM-037](../../sdd/spec/terminal.md#req-term-037-browser-keyboard-interaction-with-herdr).

## Scroll Stability

### Root Cause

Historical `_syncTextArea` freeze and capture scroll guard fought browser focus and xterm's JS scroll layer; forcing scrollTop zero could command viewport to absolute top. Both hacks were removed. xterm's deferred sync/native full-buffer anchor remains authoritative; Codeflare never repairs output by distance restoration or generic zero-clamp.

Current ownership ([REQ-TERM-014 AC1–4](../../sdd/spec/terminal.md#req-term-014-terminal-scroll-anchoring-under-scrollback-trimming), [REQ-MOB-004 AC2–5](../../sdd/spec/terminal.md#req-mob-004-scroll-drop-detection-during-burst-output), and [REQ-MOB-012](../../sdd/spec/terminal.md#req-mob-012-scroll-anchoring-during-keyboard-transitions)): <!-- @impl: web-ui/src/hooks/useScrollCorrection.ts::useScrollCorrection --> <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer -->

1. FOLLOW_OUTPUT: synchronous onScroll guard bottom-anchors before paint only while following and no correlated user intent.
2. READ_SCROLLBACK: correlated wheel/pointer/navigation/touch/external intent establishes persistent ownership until live bottom. Output is held, not written beneath reader; oldest whole units drop over cap.
3. MOBILE_INPUT_LOCKED: touch keyboard lifecycle intentionally fits/anchors. Generic correction is inactive, vertical swipes are arrows, fullscreen wheel route only keyboard-closed.

Frontend xterm scrollback is capped at 5,000 lines; the host headless renderer retains 1,000. <!-- @impl: web-ui/src/hooks/useTerminal.ts::useTerminal --> <!-- @impl: host/src/session.ts::Session --> These caps do not establish agent-side virtualization policy: fullscreen Pi/Herdr owns its application history separately, as described below. [REQ-MOB-004 Constraints](../../sdd/spec/terminal.md#req-mob-004-scroll-drop-detection-during-burst-output) retains the separate agent-virtualization claim, whose runtime scope is not proved by these cap values. Pinned JS scroll layer remains sole scroller (`.xterm-viewport` overflow hidden). <!-- @impl: web-ui/src/styles/terminal.css::.xterm .xterm-viewport = overflow: hidden !important --> No fit runs at zero visible height. Writes never reposition; the shared layout refit suppresses unchanged-size frames.

### Persistent Manual Ownership

A short window only correlates first scroll with input intent; touchmove refresh handles long drags. Once correlated ownership has no expiry timer, including legitimate native trim shifts to zero. Returning bottom releases it. Old deep-distance restoration reacted recursively to programmatic events and is not current behavior.

<a id="xterm-61-native-full-buffer-anchoring"></a>
### xterm Native Full-Buffer Anchoring

Native trim keeps surviving content at decremented viewportY, but cannot preserve destroyed viewed lines. Classic normal-buffer hold therefore defers streamed output on the 33-ms schedule under readers, capped 2,000,000 characters, dropping oldest whole atomic units rather than writing through. Bottom return releases whole units toward 65,536 characters per tick, rechecking ownership. The final whole unit may take the tick over that target; an oversized synchronized frame is never split. Classic alternate-buffer output never defers because application owns history. [REQ-TERM-014](../../sdd/spec/terminal.md#req-term-014-terminal-scroll-anchoring-under-scrollback-trimming).

Synchronized DEC 2026 frames remain whole byte-identical units across WS chunks, with bounded stall/size fail-open. No async xterm parser handlers undermine one-write atomicity. Partial assembly never crosses socket boundary; host restore supersedes queued complete units on reconnectable close, final close paints completed units once. [REQ-TERM-021](../../sdd/spec/terminal.md#req-term-021-synchronized-output-frame-atomicity).

### Herdr Viewport Ownership

Pi defaults to Regular when no renderer is saved; explicit choices are preserved. In Fullscreen, Pi owns its application history. Codeflare queues/presents complete differential frames in order on the standard 33-ms cadence. The shared output pipeline bypasses read-hold for alternate-buffer application history; normal-buffer scrollback above the live bottom receives the bounded hold regardless of terminal mode. <!-- @impl: image/herdr/codeflare-herdr-terminal::bootstrap --> <!-- @impl: web-ui/src/stores/terminal-output.ts::scheduleWrite --> <!-- @impl: web-ui/src/stores/terminal-output.ts::flushWriteBuffer --> [REQ-TERM-040](../../sdd/spec/terminal.md#req-term-040-stable-herdr-pane-scrollback).

### Viewport DOM Desync (instant yank to top)

Public relative scroll APIs resolve from clamp-prone DOM scrollTop, which can desync during refit/keyboard/pane/address-bar geometry. `scrollBufferLines()` directly commands BufferService with buffer-derived delta and paired repaint; xterm absolute sync then repairs DOM. Normal wheel/touch/page/bottom navigation uses this route; refits retaining readers explicitly resync. Private helper falls back publicly only if internals absent; pin compatibility remains image/test-owned. User input routes reanchor normal-buffer readers, never alternate application history ([AD110](../decisions/README.md#ad110-terminal-scrolling-is-buffer-authoritative-on-every-route-held-output-ring-drops)).

#### Keyboard-Open Suppression

Keyboard lifecycle owns transition fit/bottom, ResizeObserver adds no redundant keyboard-open snap, generic correction stays inactive. Output delegates native shifts, never post-write correction. Keyboard close returns bottom-following and later manual ownership persists until bottom. [REQ-MOB-012](../../sdd/spec/terminal.md#req-mob-012-scroll-anchoring-during-keyboard-transitions).

### Bottom-Following Re-Anchor

Synchronous onScroll compares follower/intent before paint, reentrancy-gates bottom anchoring and yields to readers. Writes only defer/drop/write unchanged; no callback distance restoration, line correction or post-write snap. Integrated native-like feedback tests prove no movement/correction loop ([REQ-TERM-014](../../sdd/spec/terminal.md#req-term-014-terminal-scroll-anchoring-under-scrollback-trimming) AC2/AC3).

### Scroll Stability Overhaul Context

Current mechanisms are synchronous follower guard, persistent correlated manual ownership, external floating-button intent, explicit touch-keyboard ownership and fixed scrollback cap. Earlier competing fix iterations are historical, not additional current mechanisms. Original narrative/history remains in [the immutable mobile guide](https://github.com/nikolanovoselec/codeflare/blob/6c1c11936740aa290266fc98fcbc360d3b5b3af1/documentation/lanes/mobile.md#scroll-stability-overhaul-context).

<a id="websocket-recovery"></a>
## Transport Recovery

Terminal reattachment restores the authoritative host snapshot, rather than preserving the previous client buffer, selection or viewport position. The client resets its buffer/scrollback, applies the serialized host state and returns to the live bottom. Terminal objects, tabs and tiling remain mounted during retry; editor state is unaffected by terminal restore. This is the intended recovery design ([REQ-SESSION-012 AC3](../../sdd/spec/session-lifecycle.md#req-session-012-transport-retry-never-invents-lifecycle-state), [REQ-SESSION-245 AC1–AC2](../../sdd/spec/session-lifecycle.md#req-session-245-transport-recovery-terminal-snapshot-and-editor-state), [REQ-TERM-045 AC5](../../sdd/spec/terminal.md#req-term-045-local-terminal-presence-presents-active-or-idle)). <!-- @impl: web-ui/src/stores/terminal.ts::connect -->

### Retryable Close Codes

Retry 1001/1006/1011/1012/1013 with equal-jitter exponential backoff indefinitely while retryable. A timed-out attempt is retired before its socket closes; delayed events from it cannot change a successor connection or clear its watchdog. Reset on open/visibility return, pause hidden. Normal 1000/unclassified intentional close stays disconnected pending D1 status. 4503 is definitive only when owner-scoped D1 is stopping/stopped and immediately ends retry; network failure/counter/SDK state cannot synthesize it. Failed existing-runtime health/readiness/forward yields retryable 1013 before rate budget, not a replacement start. The original KV-polling wording is obsolete. [REQ-TERM-003](../../sdd/spec/terminal.md#req-term-003-automatic-websocket-reconnection-on-transient-failures), [REQ-TERM-004](../../sdd/spec/terminal.md#req-term-004-close-code-4503-is-authoritative-no-retry), [REQ-TERM-022](../../sdd/spec/terminal.md#req-term-022-an-unreachable-container-ends-the-upgrade-instead-of-escaping-it).

The input handler subscription is owned outside the connect routine and disposed before a replacement handler is attached so reconnect cannot duplicate keystrokes ([REQ-TERM-003](../../sdd/spec/terminal.md#req-term-003-automatic-websocket-reconnection-on-transient-failures) AC4). <!-- @impl: web-ui/src/stores/terminal.ts::terminalStore --> <!-- @test: web-ui/src/__tests__/stores/terminal.test.ts (Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)) --> Retries are cancellable. CONNECTING normal teardown lets aborted handlers close on settlement to avoid noisy browser errors; actual stalled handshake times out/force-closes under `WS_CONNECT_TIMEOUT_MS` (`10000` ms). Navigation disconnect grace cancels on quick return. Visibility restore reconnects only visible panes. [REQ-TERM-020](../../sdd/spec/terminal.md#req-term-020-terminal-reconnect-teardown-timeout-and-backoff-timing).

Backend recovery/idle/teardown authority is [Sessions & Runtime](container.md#runtime-recovery-and-status), not client retry timing or browser keyboard recovery.

The host transfers resize authority on detach and preserves successor dimensions; the client clears only its own pending authority. Layout's disconnect grace and visible-return refresh cannot let stale cleanup close a newer connection. Original composition traceability follows these owners: <!-- @impl: host/src/session.ts::detach --> <!-- @impl: host/src/session.ts::resize --> <!-- @impl: web-ui/src/stores/terminal.ts::clearPendingResizeAuthority --> <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> <!-- @impl: web-ui/src/stores/terminal.ts::reconnectDisconnectedTerminals -->

<a id="scroll-stability-integration-test-plan"></a>
## Behavioral Test Matrix

Committed requirement Verification fields in [Terminal](../../sdd/spec/terminal.md) retain original test/manual links. Browser/device checks supply rendering/native event-order evidence where no genuine unit seam exists; this document does not claim those checks were run.

### REQ-MOB-004 test scenarios

1. Stream beyond 5,000 lines: follower remains prompt.
2. Scroll into history, continue output past correlation window: reading position stays still under hold, no trim/drift; bottom return releases bounded units.
3. Return bottom and continue: following resumes.
4. Confirm native viewport overflow remains hidden and sole xterm scroll layer works.

### REQ-MOB-012 test scenarios

1. Tap keyboard-open performs intentional fit/bottom.
2. Keyboard-open output has no generic viewport correction.
3. Close keyboard, then manual reading stays owned until bottom.

### REQ-MOB-019 test scenarios

1. Open-keyboard vertical swipes are arrows, including fullscreen tracking.
2. Closed-keyboard fullscreen swipes use application wheel path.
3. Close keyboard and verify normal scrollback navigation resumes.

### Mobile device acceptance

Phone/tablet command input/output/scrollback; Samsung address-bar top/bottom and back-dismiss; visibility return (Chrome reset/Samsung bounce); Fold screen/orientation changes; sibling MultiView keyboard handoff; first microphone/clipboard permission and IME commit; Herdr single activation/jitter/cancel/scroll/no-keyboard-reopen; open vs closed Pi viewport focus; OSC52 trusted recovery; modified/touch link no terminal side effects; content-free diagnostics; decorative retirement; renderer no zero-height fit.

### Mobile platform checks

These are unexecuted manual checks, not deployment evidence. Use an authorized disposable session and record the release, agent/browser/device versions, viewport and theme. Cover supported phone/tablet configurations, including Android Chrome, Samsung Internet and installed iOS PWA where applicable; an unavailable configuration remains unverified. Use only separately approved command/inference and permission budgets, never personal clipboard content or production changes.

| Check | Action | Observable pass/fail |
|---|---|---|
| Terminal interaction | On desktop, phone and tablet, open the terminal and execute the harmless command `printf 'mobile-ok\n'` through the selected agent's approved execution path. Enter enough harmless output to scroll backward and return to the bottom. | Controls and terminal content fit the viewport; command input, exact output and scrollback remain usable, with only necessary touch differences from desktop. Clipping, lost input/output or inaccessible scrollback fails. |
| Cursor layers | In an authorized disposable Bash session, run the cursor commands below one at a time. Repeat visible/single-cursor observations in each supported agent's fullscreen views; inspect the rendered cursor-layer styles and compare with the palette described above. | One blinking bar remains visible in normal and alternate buffers, with no CSS hiding or duplicated ANSI cursor. Only the explicit hide command suppresses it; the final command restores it. Android's isolated IME caret stays a separate layer. An unavailable agent/view remains unverified. |
| Android IME | Open input, compose a harmless test word using the Android keyboard, then cancel it without submission. Repeat while the viewport changes between keyboard-open and closed. | The native IME caret never escapes the terminal bounds; the compositor remains isolated. Record an out-of-bounds caret as failure, not as the terminal's intended cursor. |
| Herdr focus and history | In Samsung Internet, scroll Pi history upward with the keyboard closed, then tap Pi input. Repeat taps with the keyboard open; scroll history upward again and tap a control. Finally close the keyboard, scroll Herdr and release. | A closed-keyboard tap opens input and reveals the latest output/prompt; an open-keyboard tap activates once without selection and preserves the scrolled viewport. Scrolling with the keyboard closed does not reopen it after release. |
| Tap activation | In Herdr, try a stationary single-finger tap with small jitter, then movement, cancellation, long press and multi-touch against the same control. Repeat an ordinary stationary tap in a separate Classic session. | The Herdr tap activates exactly once; movement, cancellation, long press and multi-touch never activate it. Classic retains its ordinary tap behavior. Duplicate activation fails. |
| Clipboard permission (REQ-MOB-013 AC2, FloatingTerminalButtons) | In a disposable browser profile whose clipboard permission is unset, copy the harmless text `paste-fixture`, open the terminal keyboard and use the floating Paste button. Do not use personal clipboard data. | When permission inspection returns `prompt`, input loses focus and the keyboard no longer obscures a possible permission prompt before clipboard read. Unsupported/failed permission inspection remains unverified for blur-before-prompt; the supplemental `setupMobileInput` paste path does not provide that blur. This unexecuted method is not evidence for every paste path. |
| IME composition | Open an idle terminal prompt and a second authorized view of that same terminal. Swipe-compose a harmless word without committing, then commit it without submitting the prompt; clear the test input afterward. | The second view receives no partial composition as terminal keystrokes; after commit it receives the completed word. Keep any local IME candidate display distinct from remote terminal echo. |
| Input diagnostics | Open the terminal URL with `debug=1`. Tap, move and cancel a touch, then open/close the keyboard. Inspect the overlay; remove the opt-in afterward. | The overlay appears only after opt-in and shows ordering, final cancellation, touch origin/target, focus, move count and viewport/keyboard geometry. It retains at most twelve records and no terminal text. Missing fields or content leakage fails. |
| Decorative context loss | On a fresh page with the decorative canvas active, use browser developer tools to run the snippet below. Repeat on another supported device class when available. | The decorative canvas retires and the app root's dark CSS surface remains visible; terminal interaction still works. A restored animation, blank application surface or lost terminal fails. No available loss extension means unverified, not passed. |

Run these only in the disposable **Bash** terminal, not an agent prompt; they enter the alternate buffer, deliberately hide the cursor, then restore cursor visibility and the original buffer:

```bash
printf '\033[?1049hcursor-fixture\n'
printf '\033[?25l'
printf '\033[?25h\033[?1049l'
```

The decorative-context-loss check uses this browser-console snippet:

```javascript
const canvas = document.querySelector('.splash-cursor-canvas');
const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl');
const loss = gl?.getExtension('WEBGL_lose_context');
if (!loss) throw new Error('Decorative context-loss check unavailable');
loss.loseContext();
```

Retain only nonsecret observations and stop on failed permission or ownership checks. These cases cover the manual portions of [REQ-MOB-001](../../sdd/spec/terminal.md#req-mob-001-terminal-fully-usable-on-mobile-devices), [REQ-MOB-016](../../sdd/spec/terminal.md#req-mob-016-mobile-terminal-input-compositor-and-autocorrect-controls), [REQ-MOB-023](../../sdd/spec/terminal.md#req-mob-023-opt-in-mobile-input-diagnostics), [REQ-MOB-018](../../sdd/spec/terminal.md#req-mob-018-decorative-webgl-canvas-retirement), [REQ-MOB-020](../../sdd/spec/terminal.md#req-mob-020-terminal-touch-activation), [REQ-MOB-022](../../sdd/spec/terminal.md#req-mob-022-herdr-mobile-input-focus-and-viewport) [REQ-MOB-013](../../sdd/spec/terminal.md#req-mob-013-mobile-input-system-platform-compatibility) and [REQ-MOB-008](../../sdd/spec/terminal.md#req-mob-008-cursor-visible-for-all-supported-agents); their automated cases remain separate.

### Verify Git session handover resume

Start a fresh Classic Code session by cloning a disposable repository whose tracked transcript is a strict subset of an unloaded local conversation with the same ID. Leave **Open** untouched: no clone dialog should interrupt startup. Select **Open** and confirm the terminal offers the local copy. Choose **Yes**. Verify the active terminal shows a message found only in the newer local history and accepts new input in that same conversation. Check that the local history remains intact with no duplicate import or replay.

Use a disposable repository with one verified stock-trimmed root Pi transcript. In Advanced Vibe, Classic Code and Herdr Code, exercise agent clone, live panel clone and a new clone-created session. Include a successful `gh repo clone` with a forwarded separated-value Git option and confirm the actual checkout gets an offer. Failed clones, ordinary restores and clones without eligible transcripts must show no dialog. Use malformed retained blocks, invalid retained dates, and an invalid header date in separate same-ID commits. Verify no dialog and unchanged local bytes. An invalid date only on a discarded side branch must not suppress an otherwise valid offer.

In disposable clones, reuse the PNG transparency and WebP alpha cases from the [focused handover fixture](../../host/__tests__/pi-session-handover.test.js). Start each variant from the same otherwise offer-eligible setup with no local winner: an unloaded same-ID transcript whose range is older and lacks the last shared message. Save a byte-for-byte copy of that local transcript before each invalid clone. Verify no offer and compare the transcript with the saved copy afterward. For valid controls, verify the offer, accept it, and compare the imported image bytes with the original. These checks cover container framing, chunk order, and nonempty image or frame data, not codec or pixel validation. The focused fixture alone does not qualify the managed dialog.

Exercise no local match (offer import), a shared last message ID (keep local), and a strictly newer local range (keep local even if trim removed the last shared message). A loaded local winner gives no offer; an unloaded winner offers to resume the local copy. With no opening baseline, verify the shared message ID still wins but timestamps do not. Small talk and recap, reload, and Vibe/Code switching must not move the opening baseline. Check the managed dialog across those transitions and after baseline loss.

Open an empty disposable Chat A, then save messages. Use those saved messages only to choose the fixture: pick a same-ID candidate with no shared last message whose newest saved user or assistant message predates A’s oldest saved user or assistant message. Use message timestamps, not Git commit time. Reload or reattach across Vibe and Code without closing A. Clone the candidate, expect a replacement offer because A retains its empty opening baseline, and decline it.

Select B, then reselect A. Before sending a new prompt, compare A’s oldest saved user or assistant timestamp at this reopen with the same candidate’s newest. A’s timestamp must be strictly newer. Clone the candidate into a fresh checkout and expect no offer. Then clone a same-ID control whose newest saved user or assistant timestamp is strictly newer than A’s captured oldest and whose last message is not shared. Confirm a replacement offer and decline it.

Claim the no-B-poll variant only if existing evidence shows reopened A’s first accepted mailbox report with no intervening accepted report from B. Otherwise record that variant as unverified. Neither silence nor the ingress fixture or packaged smoke qualifies this managed sequence.

For same-ID replacement, verify No is first, then decline or wait five minutes. Both leave history and binding untouched, as does a different local file arriving while the dialog is open. With a held synthetic turn, manually answer Yes. Verify interruption and same-ID resume when the only changes are verified Abort or release records, with no replayed authority or prompt. In a separate case, save a new conversation entry after Yes but before release. Verify replacement is refused and both the original history and new entry are preserved. Do not exercise this on a user's real transcript. [REQ-AGENT-331](../../sdd/spec/agents.md#req-agent-331-resume-a-shared-pi-transcript-after-clone) owns this behavior.

## GitHub workspace acceptance

Use existing disposable targets/content with current protected-access authorization. Mutations require separate approval. Record redacted observations; missing prerequisites remain unverified, not permission to create data or infrastructure.

### GitHub links acceptance

For [REQ-GITHUB-002 AC4 and AC6](../../sdd/spec/github.md#req-github-002-github-panel-and-repository-listing), use an approved connected account with an existing repository. Check Search, Sync (refresh) and the connection plug in that order. Verify Disconnect without a corporate URL and the [corporate sign-in flow](configuration.md#corporate-github-sign-in-escape-acceptance) when configured. Do not disconnect a real account.

Activate login and repository-name links by pointer and keyboard. Pass only if each opens the intended GitHub destination in a new tab and repo-name activation opens no picker and creates no clone request, session or workspace folder. Do not activate the metadata control or infer no clone from the new tab alone. Mobile one-face flipping retains its separate Dashboard test and AC5.

### GitHub panel geometry acceptance

For [REQ-GITHUB-012](../../sdd/spec/github.md#req-github-012-responsive-github-and-storage-panel-allocation), check Code at desktop and tablet sizes with tips on and off. Both browsers align at the top. Each list ends after its last row and normal padding or scrolls internally after 264 CSS px.

Compare both browsers on desktop, side by side on a narrow tablet, and on a phone. Check single-line 44 px rows and 44 px targets. Compare `0 B`, `206.13 MB` and `1023.99 GB`. Sizes end 1rem from the right edge. The `|` moves with the size, leaving 4 px on each side. Short values leave more room for names. Check [Storage rows](storage-and-sync.md#dashboard-storage-row-acceptance) the same way. Hover across the entire row, including links, values and separators. Expect a single uniform highlight without underlines. Tab through actions to confirm visible focus; Storage totals have no independent action.

For [GitHub Browser rows](../../sdd/spec/github.md#req-github-329-repository-browser-row-metadata), compare short and long repository names. Keep the branch icon, name and metadata in one 44 px row without subtitle, timestamp or clone icon. Narrow the browser until a name no longer fits. Check for `...` at the beginning, the distinctive suffix still visible and the full `owner/repo` in both tooltip and accessible link name. Widen it again; fitting names must display in full. GitHub Latest still has timestamps.

Use a fixture with public, private and internal repositories. Compare GitHub sizes of 0 KB, 1,536 KB and missing: expect `0 B`, `1.5 MB` and visibility alone with no separator. The size is GitHub’s estimate, not the size of a checkout; check no tree request is made. Select visibility, separator and size separately. Each opens the same picker with the default branch and eligible running and new sessions. Tab to the group as one control and activate by keyboard. Verify the accessible description includes visibility and any size without announcing the separator. Escape or Close returns focus to the group. Use [clone acceptance](architecture.md#github-clone-acceptance) for separately authorized submissions.

Filter GitHub to a short list and clear the search. Storage should retain its own height. Confirm all rows remain reachable.

In mobile Code, flip between unequal lists. Check that each fits its content with no fixed minimum or extra spacer, follows the overview, and caps at 75% of viewport height including controls. Resize without switching faces and scroll both long lists to the end.

For [continuation](../../sdd/spec/github.md#req-github-009-github-repository-list-viewport-and-empty-states), use an existing account with another page. If the visible unfiltered list fits, verify it appends without scrolling. While a matching search is active, verify no new page is requested. Flip to Storage before the list end comes into view; verify no new request starts while GitHub is hidden. Return, clear any search and check that exposing the list end appends a page. Record redacted page-request observations and mark missing cases unexercised. Simulated intersection tests verify dispatch rules, not rendered geometry.

With an overflowing list and more pages, note the visible row and position before append. Verify old rows and scroll position stay in place as new rows arrive, without a **Load more** button.

<a id="specification-coverage"></a>
## Requirement and Source Map

| Concern | Requirements | Source | Evidence |
|---|---|---|---|
| Guided Tours | [REQ-TERM-055](../../sdd/spec/terminal.md#req-term-055-guided-tours) | Tour catalogue, [spotlight](../../sdd/spec/terminal.md#req-term-060-guided-tour-spotlight), [Vibe](../../sdd/spec/terminal.md#req-term-061-vibe-composer-guidance), [Tasks](../../sdd/spec/terminal.md#req-term-062-tasks-panel-guidance), [workspace navigation](../../sdd/spec/terminal.md#req-term-063-workspace-navigation-guidance), [entry](../../sdd/spec/terminal.md#req-term-056-guided-tour-entry), [Dashboard browsers](../../sdd/spec/terminal.md#req-term-059-dashboard-browser-guidance), [Settings](../../sdd/spec/terminal.md#req-term-057-guided-tours-in-settings) and [progress](../../sdd/spec/terminal.md#req-term-058-account-tour-progress) | [Entry checks](#guided-tour-entry-checks), tour and persistence tests |
| Mode/topology/visibility | REQ-TERM-001/007/011/012/013/016/017/018/030/034 | TerminalArea/workspace/tabs/grid | Mode/focus/visible socket behavior |
| Terminal wire/render | REQ-TERM-002/003/004/008/014/019/020/021/022/043/044 | routes/host/terminal store/hooks | Raw/control/retry/restore/atomic output |
| Herdr browser compatibility | REQ-TERM-032/036/037/040/041/042 | mouse/gesture/OSC52/link/output | Pointer/keyboard/clipboard/fullscreen/device |
| Focus/keyboard/fit | REQ-MOB-001/002/003/009/010/011/013/014/015/016/021/022 | mobile/input/hooks/Layout/Vault | Tests plus deployed-device evidence |
| Touch/voice/diagnostics | REQ-MOB-005/006/007/017/019/020/023 | gestures/floating/speech/debug | Mode input and content-free trace |
| Cursor/scroll/decorative | REQ-MOB-004/008/012/018 | xterm/scroll/CSS/SplashCursor | Burst/fit/device/background |
| IDE workspace/proxy | REQ-IDE-001/002/003/004/012/015/035/047/048 | Worker/host/supervisor/UI | Session path/clean workspace/launch |
| IDE integration/continuity | Browser IDE domain | [Package README](../../openvscode/README.md) | Owned package tests/image/deployed acceptance |
| Local presence | REQ-TERM-045, Session Lifecycle | presentation/session store/hooks | Planned ordered cross-device/outage evidence |

## Terminal manual qualification

Record the exact revision/image, approved environment/device and redacted PASS/FAIL/BLOCKED observations. Missing prerequisites block acceptance; source, tests and method links alone never establish a pass.

Protected access, lifecycle/destruction, writes, inference, builds, graph publication and service actions require separate current authorization and existing disposable prerequisites. Do not replay captures/conversations, install harnesses, expose personal data or keys, or change timeouts. These methods grant no such authority.

<a id="req-term-005-manual-qualification"></a>
### Herdr image and additional shells (REQ-TERM-005)

AC1: Inspect the exact image's Container Image workflow steps “Verify packaged Herdr runtime”, “Scan image, generate SBOM, and prepare push tooling”, SBOM upload and provenance attestation. Match the installed version to image/herdr/provenance.json and the runtime digest, executable mode, license, managed config validation and disabled update settings to that image. Require successful scan, SBOM and provenance evidence for the same image, not an older successful run. Missing artifacts block qualification.

AC6: In a fresh configured-agent Herdr session, use Herdr's own tab and pane actions (consult prefix+? Help for the installed bindings); in each new shell run `printf 'shell=%s\n' "$0"`. Pass only when both are plain Bash and neither repeats the configured agent. Preserve the original agent pane; a new agent launch fails.

<a id="req-term-035-manual-qualification"></a>
### Mode-specific prewarm adoption (REQ-TERM-035)

AC1: For fresh Classic and Herdr Terminal sessions, correlate host “Pre-warming tab 1 PTY” identity/PID with the Session adopted when the browser attaches. Pass only when attachment adopts that prewarmed outer Session, not a newly spawned PTY; keep private identifiers out of browser evidence.

AC3: In Classic, correlate first PTY output, “Pre-warm runtime ready, settling” and “Pre-warm ready (settled)” with the first usable browser input/output. Require first-output settlement followed by reachable input. Separately inspect an existing authorized silent-start observation for “Pre-warm ready (timeout)” and subsequent usable input/output. Do not alter startup commands or invent a timeout fixture to manufacture that observation. Without that case the timeout obligation remains unverified.

### Both-mode fixed settlement acceptance

For [REQ-TERM-035 AC7](../../sdd/spec/terminal.md#req-term-035-terminal-readiness-follows-mode-and-workspace), correlate existing authorized Classic and Herdr startup records on the same Integration candidate: first PTY output, runtime-ready/settling and settled timestamps, followed by usable adopted input/output. Herdr's atomic bootstrap precedes settling. Compare logged elapsed values against the fixed 1.5-second interval, allowing displayed rounding and scheduler delay; readiness cannot precede it. Read `host/src/server.ts` to confirm the fixed timer rather than adaptive timing. Timeout records do not qualify normal settlement. Missing timing or either mode is unavailable; do not change commands, insert sleeps or start a session for this inspection.

<a id="req-term-006-manual-qualification"></a>
### Herdr reconnect and shutdown (REQ-TERM-006)

AC4: In a disposable Herdr session, create a tab and split pane and record shell PIDs with harmless `printf 'pid=%s\n' "$$"`. Disconnect the browser without stopping the container, reconnect, and repeat twice. Pass only if topology and the same live processes survive every client exit.

AC5: With separate lifecycle/destruction permission, stop then delete that disposable session, inspecting the named runtime and descendant process state through authorized host access before teardown completes, and termination evidence afterward. Require runtime/descendant termination for both terminal-lifecycle cleanup and container shutdown; inaccessible post-destroy process state without independent exit evidence is blocked, not proof of no orphans. No Kill shortcut or unsynced work.

<a id="req-term-033-manual-qualification"></a>
### Structural replacement without output replay (REQ-TERM-033)

AC3: Record a disposable Herdr session's workspaces/tabs/panes/layout/cwd/focus and any supported native agent session references. Emit a unique harmless pane-output sentinel, then complete normal sync and Stop. Only with replacement authorization, start its replacement from successfully synced state. Compare restored structural state; inspect every restored pane for the sentinel. Pass only when supported structure restores without prior pane output. Running shell/process survival is not promised; do not submit an old conversation or infer successful native resume from structure alone. Unavailable supported-reference evidence stays unverified.

<a id="req-term-008-manual-qualification"></a>
### Batching feedback and disposal (REQ-TERM-008)

AC1/4/5: Inspect `terminal-output.ts::scheduleWrite` and `flushWriteBuffer`: each compound session/terminal key has its own ordered write buffer and arms at most one pending 33-ms timer; arrivals join the buffer without postponing the armed tick. A tick clears its pending timer, writes complete queued units within the existing slice rule when the viewport permits, and rearms only for remaining output/frame assembly or read-hold. Compare the existing terminal-store raw-output and read-hold cases as bounded complementary evidence, not proof of exact scheduling or coalescing on their own; source/test inspection is not an executed timing result.

In a disposable idle Bash terminal, type a harmless unsent token, then clear it. Observe feedback under ordinary and approved harmless streaming output; record perceived lag and any available existing browser performance timestamps as qualitative responsiveness observations. These do not establish a human-perception threshold, a guaranteed end-to-end delay or a measured halving of render passes. Preserve the low-latency intent without inventing a numeric perception bound.

AC6: While harmless output is pending, leave the visible terminal so its client is disposed, then open a different terminal. Require no late paint into the disposed surface, no output crossing into the new terminal, and no disposal error. Preserve the first backend session; client disposal is not Stop. Retain the existing per-terminal cancellation test as complementary evidence, not a substitute for this manual marker.

<a id="req-term-013-manual-qualification"></a>
### MultiView selected-row presentation (REQ-TERM-013)

AC6: On tablet or desktop in either mode, start with no saved MultiView and three authorized, running Vibe or Code sessions eligible for MultiView. Don’t count VS Code sessions or sessions shutting down. Choose **Start MultiView** and toggle an initially unselected row on then off without launching. Pass only when its selected appearance uses the success visual variant, is distinct from the unselected row, and clears when deselected. Record the visible row states, not merely a DOM attribute. A selected attribute with the wrong visual variant fails.

AC7 and [REQ-TERM-051](../../sdd/spec/terminal.md#req-term-051-session-switcher-cards): Check the **host session switcher** over Chat, terminal and IDE, with high-contrast content behind it. Repeat for the desktop and tablet popover and the phone sheet. This check is separate from [Chat’s own overlays](../../sdd/spec/agents.md#req-agent-297-readable-chat-overlays).

In Vibe, check that the dashed **+ NEW SESSION** uses the same white as inactive session names and matches their 0.875rem text. Code retains its filled button and contrasting text.

Compare both switchers with the Dashboard at the same width. Try one, two, three and six cards on phone, tablet and desktop. The switcher always stacks one column, even when the Dashboard pairs cards. Match card widths and metric wrapping where the pane permits. With enough height, check for three complete cards and 42 px of the fourth. Repeat in a narrow Code pane.

With more sessions than fit on screen, open the switcher over centered Vibe Chat and scroll to the end. Verify the last card, Transcript and Repos row, and bottom border are fully visible. Repeat after rotating a tablet and with the phone sheet. A short list should not fill the available space.

On desktop and tablet check that a mixed-case running session name appears in capitals on the closed trigger but keeps its original case in the list. The phone trigger remains icon-only.

After opening motion settles, inspect the painted layers from workspace to picker. Check exposed padding and inactive cards for a single picker background at 90% opacity in Code and Vibe. Exclude the opaque 3 px strips between accented rows. Reject a second backing, blur or reduced group opacity.

Open Operators, Profile, workspace mode, clone and other header popups. After motion settles, check each [floating panel](../../sdd/spec/terminal.md#req-term-052-floating-panel-presentation), including phone sheets, has a 90%-opaque background without blur or faded controls. In Profile inspect the action panel, not its wrapper. Clone and restore notices use that same backing. Compare Storage, Sessions and Tasks in coral and blue: one 90%-opaque #191f23 surface, 1px #53656d border, 12px side insets, accented uppercase heading and a short slide without fading controls. Check 8px corners on desktop, 12px top corners and a centered 36 × 4px handle on phone sheets. Check reduced motion without the slide. Check the panel itself, not the outside dimmer.

On desktop and phone, compare the area outside each open overlay with Storage’s 50% black backdrop. Check the header and Dashboard menus, session launch and limit dialogs, clone and sign-in, downloads notice, tiling and tab actions, and the Administration drawer and month picker. Open **Session actions** over the switcher and role help inside **Operators**. Only the top panel stays undimmed. Closing it restores the parent without darkening the page twice. Close the parent and check that shading disappears. Confirm the same outside-click, Escape, scrolling and bottom-sheet behavior as before.

Use Enter to open the sleep timer. Tab to Profile or Operators and press Enter. Check the page stays at 50% black until the last menu closes. In Analytics, check that the month picker shades the desktop sidebar or phone header.

Ordinary text and icons stay opaque. Running cards retain the Dashboard accent. Current, hover, selected and disabled states remain distinguishable.

Compare both modes with [Recent Sessions](#recent-sessions-acceptance). Verify matching typography, metrics and order. Names truncate before the controls. Check the current outline on a lone card, then the first, middle and last cards. It follows all four corners when alone. Shared edges stay square and the outline starts below the dark divider.

1. Scroll a long list to the last row without moving the workspace. Check the popover stays anchored below the trigger and the bottom sheet clears the phone safe area.
2. Near the viewport edge, open **Session actions**. The menu must sit above the picker and workspace, remain reachable and use its own 90%-opaque background.
3. Choose **Rename** and verify the name receives focus. Escape cancels the draft without closing the menu.
4. Choose **Delete**, then dismiss outside the menu without confirming. The picker stays open; reopening the menu requires fresh confirmation.
5. In Code, open [**New Session**](../../sdd/spec/terminal.md#req-term-053-inline-code-session-launch) and press Escape without choosing an agent. The inline list collapses, focus returns to New Session and the switcher stays open. The separate Delete menu retains its 90%-opaque surface.
6. Dismiss outside the picker and verify the same workspace remains usable.

<a id="req-term-032-manual-qualification"></a>
### Classic OSC52 isolation and permission (REQ-TERM-032)

AC5: In disposable Classic and Herdr Bash sessions with only harmless clipboard fixtures, set the clipboard to `clipboard-before`, then emit `printf '\033]52;c;Y2xpcGJvYXJkLWFmdGVy\007'`. Inspect using the browser's ordinary clipboard paste into a disposable field. Classic must leave `clipboard-before` unchanged and request no Herdr write; Herdr may write `clipboard-after` only as browser permission allows. Repeat with clipboard permission denied: denial must remain authoritative. Never log clipboard content or send a read/query sequence; personal clipboard data is excluded. Restore only the disposable fixture, not private clipboard history.

AC7: In a disposable desktop Classic Pi primary pane, select Fullscreen. Verify mouse tracking is active: an ordinary drag selects within Pi rather than showing xterm’s native selection. Start with a harmless clipboard sentinel such as `clipboard-before`.

- In Pi’s `/settings`, note the current **Output padding** and set it to `0`. Enter `!printf '%s\n' START END` and confirm the output shows `START` and `END` on separate lines.
- Drag from the first `S` to the final `D` in the output. Paste into another window without pressing Copy. The sentinel must be replaced by exactly these two lines:

  ```text
  START
  END
  ```

- Verify an ordinary click and wheel still reach Pi, and unselected Ctrl+C still interrupts. Restore the previous **Output padding**. If the fixture or tracking state cannot be confirmed, leave this check unverified.

This browser procedure checks a hard line break. The [drag-copy test](../../web-ui/src/__tests__/lib/terminal-drag-copy.test.ts) covers xterm soft wraps with a controlled buffer.

<a id="req-term-036-manual-qualification"></a>
### Samsung single activation (REQ-TERM-036)

AC6: In Samsung Internet Herdr, tap Pi input and a Herdr control with the keyboard closed, then repeat with it open. Use the existing Mobile platform checks “Tap activation” and “Herdr focus and history” observations; require exactly one addressed activation in all four combinations. Duplicate activation or activation of another pane fails; no inference request is needed merely to tap input.

<a id="req-term-037-manual-qualification"></a>
### Packaged Help and Settings shortcuts (REQ-TERM-037)

AC2/AC4: Inspect the exact image's “Verify packaged Herdr runtime” workflow evidence for pinned-binary `config check` and Help/Settings bindings. In the authorized browser session press Ctrl+B then ?, dismiss Help, then Ctrl+B then s. Pass only when Herdr opens Help and Settings respectively and browser bookmarks do not consume the prefix. Record unsupported OS-reserved combinations as outside browser control, not a promise to override the OS. Classic/unrelated-key handling stays unchanged.

<a id="req-term-040-manual-qualification"></a>
### Pi renderer selection and fullscreen history (REQ-TERM-040)

AC1: In disposable Classic and managed Herdr Code sessions with no saved renderer, open Pi and check that `/settings` reports Regular. Set Fullscreen, stop the session, then resume it and confirm the launched Pi still uses Fullscreen. Record each mode separately; do not count a settings-file inspection as a launch check.

AC3: On Samsung Internet, open a Herdr Pi session and explicitly select Fullscreen. With separately approved ongoing inference/output, scroll above the live bottom and stop touching the screen while output continues. Pass only if the chosen historical viewport remains stable with no mixed rows and without clicking to repair it; explicitly move the viewport afterward. Do not replace this with a Bash line stream: Pi owns this fullscreen transcript. Without an approved output/inference budget this remains blocked.

<a id="req-mob-009-manual-qualification"></a>
### Chrome visibility-return focus ordering (REQ-MOB-009)

AC1: On Android Chrome, open terminal input, background the browser, then return. With existing browser developer tools observe forceResetKeyboardState, overlay enable and input refocus order in terminal-mobile-input.ts::setupMobileInput; inspect keyboard/viewport state without copying terminal text. Pass only when signals reset and overlay enables before input refocus, with usable input and no stale keyboard gap. Cached geometry alone is not proof. Samsung must instead use its existing dashboard-bounce path; do not conflate the paths.

## Related Documentation

- [Sessions & Runtime](container.md#container-startup)
- [Architecture](architecture.md#frontend-solidjs--xtermjs)
- [API Reference](api-reference.md)
- [Browser IDE package](../../openvscode/README.md)
- [Browser IDE requirements](../../sdd/spec/browser-ide.md)
- [Browser Run requirements](../../sdd/spec/browser-run.md) — separate automation domain
- [Storage & Sync](storage-and-sync.md)
- [Security](security.md)
- [Troubleshooting](troubleshooting.md)

### Repository restore notice

[REQ-GITHUB-320](../../sdd/spec/github.md#req-github-320-nonblocking-terminal-repository-restore-notice) keeps terminal Open independent of cloning. On desktop the restore notice floats bottom-left. On touch tablets and phones, Code keeps the notice below its tabs. Open Vibe Chat places it below the app header, outside the compact Chat body. On phones it spans the available width with safe-area clearance. The accent-colored dismiss button is at least 44 × 44 CSS pixels in every layout. It never changes the session-card metrics layout or takes focus.

For an authorized test session with a slow clone, compare Dashboard and terminal views on desktop, tablet and phone, including the on-screen keyboard. Check that Open is usable while the notice says **Restoring repositories…**, the accent-colored close button dismisses any notice, and success also clears automatically. On phone and touch tablet, create and switch tabs while a notice is visible and confirm it does not cover the tab controls. An already-populated workspace needs no startup restore notice. Compare the recorded clone outcome rather than assuming the browser notification proves every repository was restored.

Before cloning into an empty, running Vibe session, set a short phone viewport and record compact Chat height without a notice. Start a slow clone via the [Clone picker](architecture.md#github-clone-acceptance), then return to Chat at the same dimensions while progress is visible. Verify the notice sits below the header, clears the composer, and leaves Chat at its baseline height when both fit. Dismiss last. Repeat on a wider touch screen with the keyboard closed and open, recording a fresh baseline without the notice in each keyboard state. With the notice active, confirm Chat stays above the keyboard and clear of the safe area.

For [REQ-GITHUB-326](../../sdd/spec/github.md#req-github-326-repository-names-in-resume-notices), resume an authorized test session with known restore targets and verify the notice lists their exact `owner/repo` names instead of the session name. In a separate browser fixture, omit only `details.repositoryRestoreRepos` from the Ready response and every subsequent startup-status response for the same generation until you verify that the notice shows the session name and no repository list. Preserve the restore status and generation in each response. <!-- @impl: web-ui/src/components/Layout.tsx::Layout -->

In a constrained mobile viewport, use an active restore notice with 21 repository names. Swipe within the list to reach the last entry while Dismiss stays visible. Repeat from the top using Tab to focus the list and the keyboard to reach the last entry. <!-- @impl: web-ui/src/styles/layout.css::.repository-restore-notice__repos -->

Missing restore details or missing/older generations consume the retry budget. A matching confirmed stop or error, a newer generation, lost local restore ownership, or exhausted observation budget ends tracking. A disappearing notice does not establish success. <!-- @impl: web-ui/src/stores/session.ts::watchRepositoryRestore -->

Cloning from the Dashboard into a running session uses this same notification surface. It shows **Cloning repository…** with the repository and session names, then reports the outcome. **Repository cloned; automatic restore not confirmed** means the checkout exists in the running session but the restore inventory was not confirmed. <!-- @impl: web-ui/src/components/Layout.tsx::Layout --> Success clears after five seconds; other outcomes stay dismissible. Selecting a running-session target closes the picker immediately after the shared notice starts; progress and results no longer require a Done step. Dismissal or a newer clone prevents late responses from restoring an older notice; different sessions remain independent. This path does not start or select a session or change terminal readiness.
