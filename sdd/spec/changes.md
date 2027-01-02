# Spec Changes

Semantic changes to the specification. Git history captures diffs; this file captures intent.

Earlier history is retained in the [November archive](changes-archive-2026-11.md).

## 2027-01-02

- [REQ-OPERATOR-059](operators.md#req-operator-059-new-activity-observation), [082](operators.md#req-operator-082-diagnostic-fence-noninterference), [REQ-TERM-065](terminal.md#req-term-065-operator-guidance): re-notify on new problems beyond visible history, distinguish local conflicts from inference refusals, and target only owned sessions in tours.

- [REQ-OPERATOR-237](operators.md#req-operator-237-administrator-submission-review), [255](operators.md#req-operator-255-responsive-submission-review), [042](operators.md#req-operator-042-activity-overview-sizing-follows-working-state), [245](operators.md#req-operator-245-browser-approval-of-operator-proposals): separate review layout and focus, Configure placement and destructive confirmation styling from authorization checks. Keep manual viewport acceptance for the dropdown.

- [REQ-TERM-065](terminal.md#req-term-065-operator-guidance), [058](terminal.md#req-term-058-account-tour-progress): guide each available Operator view using its live controls and separate account progress. Editors and confirmations require explicit tour entry.

- [REQ-OPERATOR-253](operators.md#req-operator-253-recoverable-catalog-removal): remove and restore any administrator listing independently of shared enablement. Removal withdraws every live version; restoration never republishes.

- [REQ-OPERATOR-254](operators.md#req-operator-254-dispatcher-failure-and-collection-evidence), [084](operators.md#req-operator-084-activity-causal-diagnosis), [085](operators.md#req-operator-085-evidence-qualified-sdk-release-observation), [212](operators.md#req-operator-212-reported-dispatcher-outcome-detail): distinguish application errors from transport failures, retain linked reads and collection timing, and explain cleanup and older evidence gaps independently of the result.

- [REQ-OPERATOR-099](operators.md#req-operator-099-installed-review-invocation-and-presentation), [226](operators.md#req-operator-226-installed-role-and-activation-projection): group My Operators actions and pair personal enablement with the schedule status without granting schedule consent.

- [REQ-OPERATOR-059](operators.md#req-operator-059-new-activity-observation): let owners mark current run notifications read across pages in Runs and My activity without hiding later failures or affecting other badges.

- [REQ-OPERATOR-042](operators.md#req-operator-042-activity-overview-sizing-follows-working-state), [099](operators.md#req-operator-099-installed-review-invocation-and-presentation), [237](operators.md#req-operator-237-administrator-submission-review), [245](operators.md#req-operator-245-browser-approval-of-operator-proposals), [248](operators.md#req-operator-248-personal-catalog-updates): use available space for Configure and submission review, restore queue focus, and distinguish enabled copies, eligible releases, update outcomes and destructive confirmations in the rendered UI.

- [REQ-OPERATOR-049](operators.md#req-operator-049-operators-management-interface), [086](operators.md#req-operator-086-dropdown-runs-and-installed-workspace), [059](operators.md#req-operator-059-new-activity-observation): protect drafts across section and history changes; recheck Run once readiness after discard. Count interrupted preparations until summarized, without letting claimed reservations hide them.

- [REQ-OPERATOR-234](operators.md#req-operator-234-administrator-catalog-publication), [240](operators.md#req-operator-240-personal-schedule-consent), [248](operators.md#req-operator-248-personal-catalog-updates): confirm exact-version withdrawals, review schedule authority before activation and open settings only on confirmed batch results.

- [REQ-OPERATOR-049](operators.md#req-operator-049-operators-management-interface): summarize independent permissions, stage one audience at a time and separate environment, source-specific and advanced limits without changing the saved policy contract. [REQ-OPERATOR-033](operators.md#req-operator-033-activity-surface-resilience) groups owned activity by run and returns focus from detail to its card.

- [REQ-OPERATOR-233](operators.md#req-operator-233-private-package-installation-and-correction), [238](operators.md#req-operator-238-owner-delegation-to-a-coding-session): show the active chat and request scope before sending, and make selected package files visible and removable before private import.

- [REQ-OPERATOR-235](operators.md#req-operator-235-personal-catalog-activation), [086](operators.md#req-operator-086-dropdown-runs-and-installed-workspace): pair each release with its origin and review action, and each run with its target, status and result or diagnosis. Keep the named copy and settings together on wide screens. Protect drafts with a focused Keep editing / Discard edits dialog.

- [REQ-OPERATOR-242](operators.md#req-operator-242-administrator-catalog-inventory-and-labels): keep the initial administrator inventory independent of setup previews, cancel superseded reads and surface slow requests with numeric stage timings.

- [REQ-OPERATOR-237](operators.md#req-operator-237-administrator-submission-review): group the human queue by Operator before paging. Filter, expand version history, compare the live and submitted versions and review one exact release. Request changes has a separate feedback step. The agent cursor is unchanged.

- [REQ-OPERATOR-249](operators.md#req-operator-249-shared-installation-dismissal): put Remove in each Operator's action row next to Configure and Run once, with separate personal and shared confirmation language.

- [REQ-MOB-021 AC3](terminal.md#req-mob-021-terminal-follows-visible-container-changes): reclaim the xterm scrollbar gutter in Regular and Fullscreen. Keep scrollback and the renderer's final column across resize and buffer switches.

- [REQ-OPERATOR-059](operators.md#req-operator-059-new-activity-observation): Count active and actionable runs, personal updates, returned changes and administrator reviews once on Operators. Show scoped counts on the corresponding tabs without refreshing open work.

- [REQ-OPERATOR-049](operators.md#req-operator-049-operators-management-interface): Show saved permissions while current directory choices load, without waiting for Dispatcher routing or model settings. Keep editing locked until both reads succeed.

- [REQ-OPS-054](operations.md#req-ops-054-committed-npm-runtime-lock-integrity): Require `ws` 8.x ≥8.23.4 in Landing, root and workflow Wrangler locks so test dependencies cannot reintroduce either WebSocket advisory.

- [REQ-OPERATOR-049](operators.md#req-operator-049-operators-management-interface), [REQ-OPERATOR-086](operators.md#req-operator-086-dropdown-runs-and-installed-workspace): Operator screens follow your type size and accent, with larger touch targets and keyboard navigation. Review actions, permission changes and save results stay beside the copy or submission they affect.

- [REQ-AGENT-367](agents.md#req-agent-367-pi-tool-turn-responsiveness), [REQ-AGENT-161](agents.md#req-agent-161-pi-startup-header-terminal-width-safety), [REQ-AGENT-267](agents.md#req-agent-267-repository-only-pi-session-status), [REQ-AGENT-081](agents.md#req-agent-081-rpiv-todo-session-isolation): Code skips repeated work when redrawing the header, showing agent progress and checking the current branch. Routine task results carry less deleted history without losing details from explicit reads.

- [REQ-AGENT-369](agents.md#req-agent-369-approved-local-check-setup): Missing test imports now point to the owning check’s approval flow even in short output. Setup and test collection are reported separately.

- [REQ-OPERATOR-247](operators.md#req-operator-247-delegated-scheduled-catalog-review), [REQ-OPERATOR-251](operators.md#req-operator-251-scheduled-catalog-review-authority), [REQ-OPERATOR-252](operators.md#req-operator-252-administrator-review-of-scheduled-decisions): Assigned managers can explicitly delegate approval of exact submitted versions to a scheduled Catalog copy without authorizing publication or installation. Flagged submissions stay pending for an administrator.

- [REQ-OPERATOR-246](operators.md#req-operator-246-read-only-catalog-update-safety-review): Ask for a read-only, build-specific safety assessment in Catalog, Vibe or Code before deciding whether to approve an update.

- [REQ-MEM-028](memory.md#req-mem-028-pi-active-transcript-size-retention): Advanced Pi now schedules managed transcript maintenance at 50 MB, even during extended tool use. Memory and Vault still use the twenty-prompt cadence.

- [REQ-OPERATOR-237](operators.md#req-operator-237-administrator-submission-review): Separate submissions into individual review cards, each headed by its Operator and version and containing its own evidence and actions.

- [REQ-OPERATOR-235](operators.md#req-operator-235-personal-catalog-activation), [REQ-OPERATOR-248](operators.md#req-operator-248-personal-catalog-updates): Catalog and My Operators flag newer eligible releases for personal copies so you can review one update or use Update All across pages, confirm each permission change and check individual results. Updated copies retain their settings but require fresh enablement and schedule consent.

- [REQ-OPERATOR-243](operators.md#req-operator-243-personal-copy-identity-and-removal), [REQ-OPERATOR-249](operators.md#req-operator-249-shared-installation-dismissal), [REQ-OPERATOR-250](operators.md#req-operator-250-persistent-shared-assignments): In My Operators, remove a personal copy or hide a shared entry from your list alone. Administrators can require an active shared configuration for assigned runners without changing personal copies, work or consent.

- [REQ-AUTH-009](authentication.md#req-auth-009-logout-dispatches-by-mode), [REQ-AUTH-022](authentication.md#req-auth-022-session-expiry-on-resume-produces-a-clean-sign-in-redirect-never-a-blank-page), [REQ-OPERATOR-233](operators.md#req-operator-233-private-package-installation-and-correction): Distinguish a Cloudflare challenge from an expired login. A challenged catalog offers neither logout nor registration, and a challenged import keeps its files and copy name without replaying the upload.

- [REQ-OPERATOR-049](operators.md#req-operator-049-operators-management-interface), [224](operators.md#req-operator-224-installation-permission-choices-and-explanation), REQ-OPERATOR-068/223: Align the four Administration sections, searchable identity selections and labeled switches. Show missing prerequisites for independent private and curated limits before saving.
- [REQ-OPERATOR-013](operators.md#req-operator-013-enterprise-operator-administration-authorization), REQ-OPERATOR-044/233: Replace administrator compiler entry with a managed local-build opt-in. Preserve earlier approvals on unrelated edits and warn before revocation blocks existing copies.

- [REQ-OPERATOR-238](operators.md#req-operator-238-owner-delegation-to-a-coding-session), [REQ-AGENT-368](agents.md#req-agent-368-delegated-private-operator-delivery): Send Create with Codeflare to the active chat or focused MultiView pane without a picker. Confirm only a newly saved user message, retain unconfirmed drafts without replay and distinguish the chat reply from installation and test results.

- [REQ-OPERATOR-081](operators.md#req-operator-081-retained-dispatcher-causal-evidence), REQ-OPERATOR-063, REQ-OPERATOR-231: Keep the original protected read refusal and timing across restart, distinguish an interrupted status check from failed work, and show which write still needs verification. A normal prior-receipt miss or blocked replay is not a new failed attempt.
- [REQ-OPERATOR-091](operators.md#req-operator-091-protected-raw-logging-transport-and-delivery): Report zero recorded capture losses separately from an unavailable counter, even when optional timeline evidence is missing.

- [REQ-OPERATOR-237](operators.md#req-operator-237-administrator-submission-review), [242](operators.md#req-operator-242-administrator-catalog-inventory-and-labels): Administrators can check approved GitHub submissions from Catalog using their own connection, compare the verified release with the latest approval and approve the exact build without publishing it, changing earlier audiences or needing the creator’s copy.
- [REQ-OPERATOR-043](operators.md#req-operator-043-catalog-and-installations), [234](operators.md#req-operator-234-administrator-catalog-publication), [237](operators.md#req-operator-237-administrator-submission-review): Administrators can find approved submissions beside registrations, inspect version history and change or withdraw each audience without accessing the creator’s installation.
- [REQ-OPERATOR-067](operators.md#req-operator-067-verified-catalog-identity-and-search), [235](operators.md#req-operator-235-personal-catalog-activation): An administrator can set one searchable Catalog display name across versions. Verified package identity and personal installation names remain unchanged.

- [REQ-OPERATOR-043](operators.md#req-operator-043-catalog-and-installations), REQ-OPERATOR-226, REQ-OPERATOR-239, REQ-OPERATOR-240: Disable or confirm removal of an owned copy without losing history or releasing outstanding claims. Reinstall with fresh settings and no schedule.
- [REQ-OPERATOR-233](operators.md#req-operator-233-private-package-installation-and-correction), REQ-OPERATOR-235, REQ-OPERATOR-236: Name private copies at import or later, distinguish them from Catalog copies on links and upgrades, and show existing review status without offering duplicate submissions.
- [REQ-OPERATOR-058](operators.md#req-operator-058-guided-dispatcher-invocation), REQ-OPERATOR-099: Show the saved repository in manual review instead of asking for a second optional target.

- REQ-OPERATOR-040, REQ-OPERATOR-042, [REQ-OPERATOR-086](operators.md#req-operator-086-dropdown-runs-and-installed-workspace), REQ-OPERATOR-209: Fit the Operator workspace to the available space and center list messages between notices and paging or guidance. Preserve pending actions and drafts, intercept outside clicks over embedded panes, and keep form controls, descriptions and five prompt lines readable at the selected scale.

- [REQ-OPERATOR-020](operators.md#req-operator-020-operator-scoped-r2-interception), REQ-OPERATOR-014, REQ-OPERATOR-220, REQ-OPERATOR-224, REQ-OPERATOR-230: Enterprise and onboarding can authorize private and curated Dispatcher packages to read and write their own scoped R2 objects. The parent checks permissions on every operation and replay; packages receive neither bucket credentials nor access to Pi or Conductor files.

- [REQ-AGENT-369](agents.md#req-agent-369-approved-local-check-setup): Use the existing countdown for setup approval. With temporary dependencies, render Solid components through the browser runtime and load the Workers Agents SDK and scoped Pi OAuth without running install scripts.

## 2027-01-01

- [REQ-OPERATOR-236](operators.md#req-operator-236-private-creator-submission): Let the original creator preview and submit a newer verified GitHub release for separate Catalog review without reimporting, replacing either copy or carrying over approval. Codeflare verifies the owner’s access to the original repository before each follow-up resubmission and preserves feedback if GitHub denies access or policy blocks the proposal but allows a replacement.

- [REQ-OPERATOR-209](operators.md#req-operator-209-installed-schema-and-scheduling-safeguards): Keep keyboard focus and the text caret in nested Operator settings while editing, including when a schedule has an optional interval.
- REQ-OPS-003, REQ-OPS-051: Run both Pi MCP suites with the same build-only compiler in PR checks and deployment. Reject leftover compiler dependencies in session images.

- [REQ-AGENT-369](agents.md#req-agent-369-approved-local-check-setup): Failed or cancelled local check setup reports where to recover retained editor saves. A cleanup warning after successful setup leaves the project edits and tools usable.
- REQ-AGENT-052, REQ-AGENT-157, REQ-AGENT-192, REQ-AGENT-354, [REQ-AGENT-369](agents.md#req-agent-369-approved-local-check-setup), REQ-OPS-051: Move optional safe-check tooling from the session image to project-aware preparation. Separate setup approval from tool selection, reuse compatible packages and allow configuration-only repairs without downloads. Disclose disk space and repository changes, default the managed questionnaire to Yes at five minutes, and keep downloads on the container’s ephemeral disk.

- [REQ-AGENT-368](agents.md#req-agent-368-delegated-private-operator-delivery), [REQ-OPERATOR-238](operators.md#req-operator-238-owner-delegation-to-a-coding-session), [REQ-OPERATOR-233](operators.md#req-operator-233-private-package-installation-and-correction): Let Codeflare verify, register, install and safely correct an explicitly selected GitHub release without a local compiler grant or implicit runtime access to its repository.
- [REQ-AGENT-052](agents.md#req-agent-052-pi-commit-attribution-and-local-build-hook-hardening), [REQ-AGENT-157](agents.md#req-agent-157-managed-local-check-delivery-policy), [REQ-AGENT-366](agents.md#req-agent-366-guided-dispatcher-authoring), [REQ-OPERATOR-220](operators.md#req-operator-220-deterministic-operator-package-compilation), [REQ-OPERATOR-233](operators.md#req-operator-233-private-package-installation-and-correction): Build and test a private Operator without Git in Vibe and Code. The managed compiler packages the tested source without executing project scripts; installation and repair check the selected digests.
- [REQ-OPERATOR-086](operators.md#req-operator-086-dropdown-runs-and-installed-workspace), [REQ-OPERATOR-067](operators.md#req-operator-067-verified-catalog-identity-and-search): Retry a failed Catalog request without losing your search, page or selected release. If a release or page is unavailable, return to the list without activating anything.
- [REQ-OPS-054](operations.md#req-ops-054-committed-npm-runtime-lock-integrity): Require `glob` ≥15.0.14 in the root and Pi Web locks so absolute ignore patterns work in roots containing literal backslashes and exclusions cover child paths (GHSA-hp5p-9wvv-f553, GHSA-c2rc-mfgr-7g6v, GHSA-ph72-6qx5-m2gq, GHSA-w4g8-mp59-hhc3). Check `minimatch` and its companion matcher in all four affected locks (GHSA-3924-r96c-gp9w, GHSA-p9q2-3w37-w9wr, GHSA-69rp-mmxg-f33g).

- [REQ-OPERATOR-241](operators.md#req-operator-241-delegated-test-reconciliation), [REQ-OPERATOR-233](operators.md#req-operator-233-private-package-installation-and-correction): Distinguish safe output-schema failures from uncertain private tests. An external write anywhere in the run prevents definitive failure classification for a mismatched report. Retain the Activity without collecting invalid data; only a safe failure permits same-request correction and retest.
- [REQ-OPERATOR-067](operators.md#req-operator-067-verified-catalog-identity-and-search), [REQ-OPERATOR-235](operators.md#req-operator-235-personal-catalog-activation): Filter eligible releases before counting or paging and validate cursors against the current result. Activation opens the exact disabled copy’s settings without starting work.
- [REQ-OPERATOR-238](operators.md#req-operator-238-owner-delegation-to-a-coding-session): Failed or superseded panel requests cannot replay, and only a confirmed replacement displaces pending work. Conditional or owner-reserved steps do not authorize automatic testing; reporting empty results remains supported.

## 2026-12-31

- [REQ-AGENT-368](agents.md#req-agent-368-delegated-private-operator-delivery), [REQ-OPERATOR-238](operators.md#req-operator-238-owner-delegation-to-a-coding-session), [REQ-OPERATOR-241](operators.md#req-operator-241-delegated-test-reconciliation): With Enterprise Access or onboarding GitHub sign-in, eligible owners can ask their Code or Vibe agent to implement a working private Operator, install it, save settings, enable it, run a real test and inspect the result. Only a confirmed safe failure permits correction and retesting on the same request and installation; build-only stops before installation, scheduling needs separate owner consent and publication requires an administrator.

- [REQ-OPERATOR-236](operators.md#req-operator-236-private-creator-submission), [REQ-OPERATOR-237](operators.md#req-operator-237-administrator-submission-review): Creators can submit an exact private GitHub or local package for administrator review and respond to feedback. Approval creates an isolated Catalog definition without publishing it, sharing the installation or granting management access.

- REQ-OPERATOR-061/209/216, [REQ-OPERATOR-240](operators.md#req-operator-240-personal-schedule-consent): Eligible owners can start and stop personal schedules separately from manual enablement, while only administrators can activate central schedules. Timer delivery and protected actions recheck the original owner, current membership and automation policy.

- REQ-OPERATOR-040/043/067/073/086/099/226, [REQ-OPERATOR-235](operators.md#req-operator-235-personal-catalog-activation): Add permission-filtered Catalog discovery, exact release links and explicit personal activation, upgrades and rollback. Reuse the owner settings form and keep manual and recurring execution separate.

- REQ-OPERATOR-067, [REQ-OPERATOR-234](operators.md#req-operator-234-administrator-catalog-publication): Administrators choose an audience for each approved Dispatcher version backed by an enabled central installation or an exact submission approval. Changes to the audience restrict personal starts without changing central runner grants or personal pins.

- REQ-OPERATOR-044/220, [REQ-OPERATOR-233](operators.md#req-operator-233-private-package-installation-and-correction): The private import picker verifies GitHub releases with the owner’s read connection, exact source compiler pin and approved workflow before creating a disabled personal copy. Uploaded builds remain a separate trust decision.

- REQ-OPERATOR-044/220/233: Allow eligible creators to import reproducible Dispatcher builds as disabled personal copies under an administrator compiler policy. ZIPs and direct files have the same limits and never establish verified GitHub origin.

- REQ-OPERATOR-027/043/057/086/099/226: Separate owner-bound Dispatcher copies from shared installations in My Operators. Require the reviewed personal revision for manual preparation and protect settings, results and exports by owner.

- REQ-OPERATOR-014/068/101/224: Apply administrator-defined private and curated limits to package admission, protected operations, retained reads and schedules. Keep existing shared policies and transport restrictions intact.

- REQ-OPERATOR-008/013/045/049: Separate Use, Create private, Schedule and Manage shared audiences under Administration → Operators → Access & Permissions. Check current permissions before owner reads, catalog pagination, scheduling and execution.

- REQ-OPERATOR-007/075/100/102/105: Onboarding Dispatcher uses the execution owner’s saved Pi-native login, model and reasoning without Gateway fallback. Check declared GitHub write targets with the separately connected owner grant before activation.

- REQ-AUTH-015/021 and REQ-OPERATOR-001/003/013/027/040/045/049: Guided Setup explains separate Operator permissions, with navigation based on verified access and revocation checks during protected work. Onboarding requires the original app-owned GitHub session for Dispatcher and grants no group or Conductor authority; Enterprise requires Access and neither mode accepts the other’s credential.

- REQ-AGENT-366: Route recurring review requests to private application authoring, not one-off PR work. Link the same verified Dispatcher client in starter tests and ship only business logic for either deployment mode.

- REQ-OPERATOR-062/220/230: Supply the versioned application client inside the private Worker. Reserve its module name, keep authority in the parent and journal exact owner-approved portal calls as effects.

- REQ-OPERATOR-043/061, [REQ-OPERATOR-239](operators.md#req-operator-239-personal-installation-coordination): Separate owner-bound Dispatcher installations from central management, counts and admission. Keep private checkpoints installation-local while preserving explicit cross-run coordination and outstanding write protection.

- REQ-TERM-013/018: Start the only eligible pair directly or choose sessions with separate Open and Cancel controls. The switcher shows the current grid and its members; restore the layout and focus in one tap or remove only the layout from MultiView options.

- REQ-OPERATOR-232 AC1–4: Preserve only GitHub’s explicit branch-protection absence signal for authorized Dispatcher reads. Repeated message or status fields and reflected credentials remain opaque on the original read and replay, including JSON-escaped keys and values.
- REQ-OPS-020 AC6: Bump Shadow Pins rejects newer Pi releases that fail runtime preparation or the offline SDK and CLI preview checks, even when a bump branch already exists.
- REQ-AGENT-367 AC1–5: Avoid repeated history walks for unchanged Pi 1.12.0 tool-turn previews in the SDK and CLI, including trimmed histories. Reject unreviewed runtime bytes and let queued Code input render without adding a handler or changing extension decisions.

- REQ-AGENT-019/353, REQ-SESSION-008: Strict Graph & Validation is an opt-in default applied at the next Code or Vibe session start. While Validator is active, lock the task list and dependencies without blocking start, completion or Validator reopening.

- REQ-AGENT-132/171: After five unanswered minutes, Code and Vibe revalidate the review target and launch review, never mark it complete. Cancellation and abort still take no action.

- REQ-ENTERPRISE-324, REQ-AGENT-274/320: Preserve Gateway names and route identity in Pi Web’s split composer, keep narrow labels on one line and suppress the optional Relays beta panel after restore.

- REQ-AGENT-111/355: Keep Loop available with deferred foreground task access and preserve review pauses across failed Goal edits.
- REQ-AGENT-335/336: Keep compaction repairs on the authorized route and preserve historical anchor deltas after reload.

- REQ-OPS-054: Raise the minimatch security floor to 11.0.25 in the root, Pi, shared tools and Pi Web locks to prevent excessive CPU use during pattern compilation.

- REQ-TERM-012/013/017: MultiView now accepts Vibe sessions alone or alongside Code. It uses each session’s own surface and fills the workspace with the existing tablet and desktop limits.

- REQ-TERM-064: Settings → Appearance can expand Vibe and Code to the full window immediately. The switch starts off; phones, tiling and MultiView still fill the workspace.

- REQ-AGENT-311/REQ-SESSION-004: switching back to Code still works after more than twelve hours in Vibe. If the primary terminal is already gone, Chat stays open with the current turn, draft, Enter preference and workflow labels intact.

- REQ-AGENT-366: Pi recommends operator authoring rather than Browser Run for a denied Dispatcher run, including when it searches skills alone.

## 2026-12-30

- REQ-OPERATOR-016/085/231: the Activity list shows a confirmed abort without requiring the owner to open the run. Failed assessments remain visible after a write is reconciled, even with logging off.

- REQ-OPERATOR-047: Pi streams new content without resending the growing answer or showing tool arguments before they arrive. Credential checks span fragments.

- REQ-AGENT-316: on return to Vibe, Tasks & Graphs, Validator, Loop and Goal get fresh state even if the old connection never reported a disconnect. Chat stays open with its unsent draft.

- REQ-AGENT-323: returning to a short Vibe transcript resumes earlier pages after an interrupted read, even at the same viewport size. A settled foreground failure still needs a manual retry.

- REQ-OPERATOR-097/102: retained GET evidence requires current destination restrictions and a fresh owner or delegated administrator check after the lookup. Only a Pi-native default requires a saved built-in model; managed defaults still use the configured Gateway route.

- REQ-AGENT-095/189/190/207/295/366: deliver one portable Dispatcher authoring route and a copyable, read-only release brief. Separate the Operators tutorial from concrete work, delegate the operator brief before website questions, and exercise an independent adaptation and immutable acquisition without live writes.

- REQ-OPERATOR-090/091/213/231: move the encrypted Dispatcher staging queue to the Activity. One drain verifies matching owner archive bytes and the locator before deleting staging. Passive summaries read the staged, missing and acknowledgement counts directly; a later verification cannot erase an earlier gap. The journal alone controls execution and retries.

- REQ-OPERATOR-030/044/046/061/107/210/213/220/225/230: admit only application-only Dispatcher v3 packages. Save, enablement and schedule activation are separate. Remove connection setup, installed callbacks, publication, alias recovery and per-install provisioning. Preserve the existing shared migration history, release pins, current-owner checks, protected archive verification and unresolved-effect fences. Live retirement is separate.

- REQ-OPERATOR-007/047/058/075/096/102/209: use the execution owner’s exact Codeflare default, with separate stable-ID grants and verified routing labels. Check setup before enabling without inference or OAuth refresh. Remove the installation picker, approval-expanding save and Host execution/observation fallback. Preserve Conductor and ordinary Pi.

- REQ-OPERATOR-063/076–084/095/108/223/231: explain the original run from Activity transitions, verified Flue receipts and the operation journal. Retire installed producer, seal and readiness observers, private facet SQL and offsets. Keep a first failure and its predecessor with logging off. Separate settlement, unresolved effects, collection, platform evidence and protected archive acknowledgements.

- REQ-OPERATOR-048/062/092/104/106: one Activity continuation owns business decisions. Reattach to the exact Flue 3 assessment; a lost acknowledgement and an interrupted read have distinct recovery rules. Cancellation fences before withdrawal.
- REQ-OPERATOR-098/211/227/230: commit one validated report after complete accounting, including failed-final and no-work cases. Attribute a consumer’s writes to the original claim. Owner GETs cannot resume work. Remove retired intent4 receipt reconstruction (041); 085 no longer infers release from successful completion.

- REQ-OPERATOR-229 supersedes trusted per-installation hosting for new Dispatchers. Customer code runs only in fresh private Workers; Codeflare owns stock Flue 3 and binds each assessment to one named object, request and local submission. REQ-OPERATOR-004, REQ-ENTERPRISE-016 and REQ-AGENT-229 retain attributed routing and denial boundaries.
- REQ-OPERATOR-230 specifies application-only acquisition, explicit repeat scheduling and immutable reporting even on final assessment failure. Old callbacks and timers cannot restart work. REQ-OPERATOR-231 requires one-action passive diagnosis even with capture off, including tool transport failures after a successful read.
- REQ-OPERATOR-047/094/100/102/218/222: bind each generation to the original delivery and profile in the Activity journal. Distinguish zero-send failures from uncertain sends, return terminal Pi events rather than vendor bytes, and reject installed credential callbacks. Only the owner’s metadata object can rotate credentials under current egress policy.
- REQ-OPERATOR-004/007/229: the parent authorizes and records external operations once, keeps credentials out of application code and enforces the same egress policy during token renewal and model calls. Multiple reads remain separately verifiable after recovery.
- REQ-AGENT-189/207/366 add guided operator authoring, a portable release-brief starter and Operators discovery.

## 2026-12-29

- REQ-AGENT-365 AC1–2: Offer Terminal choices as soon as the user types `/loop` or `/validator`, without changing bare status commands.

- REQ-MEM-050 AC1–2: Opt managed Hermes writes out of credential-pattern rejection while preserving other safety checks and default-on behavior for unconfigured stores.

- REQ-AGENT-364 AC6: Remind Pi to select the owning Todo before work resumes after review, including parallel reads. Validator enforcement is unchanged.

- REQ-AGENT-363, REQ-AGENT-210 AC2: Replace the hidden deployment watcher with a visible background CI agent per standalone run. Recover interrupted monitoring in the owning session and drop the retired watcher from image warmup.

- REQ-MEM-040 AC6: Ask direct Hermes consolidation to remove originals and add condensed facts instead of offering a replacement that can invalidate a whole batch. Keep the existing write safeguards.

- REQ-MEM-040 AC1: Give native Hermes consolidation 600 seconds and align its goals with the 150,000-unit master file limit, including failures. Keep prompt excerpts at 5,000 units.

- REQ-LANDING-019 AC5: Center the comparison on every page opening and history restore, replacing the fully coral phone default. Keep manual changes within the visit.

- REQ-LANDING-026 AC4: Start both Anatomy drafts empty on every loop and type the full prompts at the gallery pace instead of fitting only their endings into four seconds.

- REQ-AGENT-314 AC4/5: Extend the optional Vibe Enter shortcut to touch tablets, including landscape and split view. Enter still starts a new line by default.

- REQ-AGENT-364 AC5: When reopening an older session, Validator no longer assigns ambiguous PR fixes to the last active task. Existing findings still require another check.

- REQ-AGENT-364, REQ-AGENT-347 AC2/4: Bind work at admission, preserve it through prerequisite additions and keep completion separate. Require a fresh task selection when remediation interrupts overlapping work, and ignore late results across a pause without clearing unresolved findings.

- REQ-AGENT-302, REQ-AGENT-343: Preserve complete deployment links in longer Loop waits and prevent clipped Markdown URLs in older waits from opening the wrong run.

- REQ-MEM-040: Preserve global and workspace failure attribution when manual consolidation merges redundant entries.

## 2026-12-28

- REQ-AGENT-343: Make Markdown links in confirmed Loop and Goal outcomes clickable in live and replayed Vibe Chat without fetching images.

- REQ-MEM-044: Preserve literal metadata examples, including trailing comments with invalid dates, when comparing saved entries with the startup baseline.

- REQ-MEM-035, REQ-MEM-040, REQ-MEM-046: Qualify Hermes 0.15.0 with local-only ledgers, explicit session consolidation, read-only snapshot reconciliation, session isolation for live and explicit transcript indexing, and bounded shutdown cleanup.

- REQ-AGENT-362: Warm the shared Pi bundle during restore and use its SDK in both managed Vibe processes.

- REQ-AGENT-210: Include the deployment watcher and its imported helper in the image startup cache and fresh replay.

- REQ-AGENT-287: Recenter empty Vibe after keyboard dismissal even when the editor stays focused.

- REQ-GITHUB-010: Switch Dashboard browsers on the first mobile tap without treating a scroll as activation.

- REQ-AUTH-032: Notify approved hosted applicants with sign-in guidance. Both access emails use the same style and “Hey there,” greeting.

- REQ-AUTH-031: Explain hosted evaluation access and provider sign-in in the request confirmation email.

- REQ-LANDING-028: Keep the dependency reply in both Tasks & Graph conversations when the follow-up sends.

- REQ-AGENT-287 and REQ-AGENT-292: Refit the focused Vibe composer on phone and tablet keyboard changes even without a visual viewport resize.
- REQ-AGENT-327: Let scrolling reach the transcript at the edges of an open questionnaire without changing the answer.

- REQ-GITHUB-323 and REQ-GITHUB-334: Grow Recent Sessions above the summaries. Pair tablet and desktop cards with a single card aligned left, preview the next row only when present and retain one column on phones.

- REQ-TERM-051: Stack Dashboard-style cards in one switcher column at every width. Follow the list corners with the active outline and keep shared edges square.
- REQ-TERM-052: Fit Vibe’s session popover below the centered header so users can scroll to the entire last session.

- REQ-LANDING-023, REQ-LANDING-027 and REQ-LANDING-035: Give both review replays 38 seconds so the triage decisions remain visible as the first fix and test command appear.
- REQ-LANDING-019: Show consecutive Dashboard and Vibe Mode tour stations every two seconds in both gallery sizes.

- REQ-IDE-059: Exclude Claude’s separate desktop voice installer from the browser IDE while retaining the ban on staged VSIX archives.

- REQ-LANDING-019: Include Guided Tours in the workspace comparison with desktop views of session actions and Storage Browser sync.

- REQ-MEM-015 and REQ-MEM-030: Retry failed extraction launches within the existing limits. Preserve a trim check interrupted before dispatch until user work resumes on that branch.

## 2026-12-27

- REQ-BROWSER-009: Keep the six-minute remote CDP budget separate from Chrome’s opening handshake deadline and preserve authorization without logging header values.

- REQ-AGENT-293, REQ-AGENT-299 and REQ-OPS-025: Require valid Goal continuation tickets, keep paid completion reports opt-in and qualify the prepared Goal under both Pi installations before publishing a bump.

- REQ-TERM-060 through REQ-TERM-063 cover spotlight presentation and walkthroughs. Follow newly opened Code agent choices and leave reset confirmation available before advancing.

- Retire the separate model-key settings, API, startup credentials and bundled consultation server. Keep account erasure, deployment credentials, provider sign-in, Enterprise routing and custom MCP connections independent. REQ-AGENT-019 and REQ-AGENT-217 cover the remaining surfaces.

- REQ-AGENT-332: Restore complete toolbar outlines around Update Tasks and New Task while keeping both tap areas intact.

- REQ-AGENT-287: Keep the compact phone Vibe frame visible around the focused prompt without narrowing full Chat.

- REQ-TERM-062, REQ-TERM-063 and REQ-TERM-059: Distinguish task counts, cleanup and creation drafts, explain the browser editor’s session runtime and follow the actual order of browser, switcher and terminal controls.

- REQ-TERM-060: Use a dark Guided tour card with an accent border and connector, compass progress and the active interface font and scale throughout the app.

- REQ-TERM-063: Reveal Settings controls in panel order, respecting device and account restrictions without activating the settings.

- REQ-TERM-061: Walk Vibe from the header to the composer, explain only visible events and distinguish drafts from immediate workflow controls.

- REQ-TERM-056 and REQ-TERM-059: Follow the Dashboard from the header down to the browsers and explain Storage actions in toolbar order.

- REQ-TERM-056 and REQ-TERM-059: Walk through GitHub Browser and Storage Browser directly in the Code Mode Dashboard tour. Respect manual browser switches on phones and keep standalone tour progress separate.

- REQ-AUTH-030: Reapplying Setup or Administration → Access preserves account creation dates and does not fill in missing dates, so older accounts keep their Guided Setup progress.
- REQ-AUTH-015 and REQ-AUTH-019: Keep unavailable OAuth errors outside the numbered steps and save completion without rewriting account access.
- REQ-AGENT-314: Let phone users opt into sending Vibe messages with Enter from Session Defaults in either orientation. Multiline entry remains the default.

- REQ-SETUP-026: Place Administration last in Settings and match its title to the selected accent.

- REQ-AUTH-015 and REQ-TERM-056: Restore numbered Guided Setup cards and explain GitHub Latest cloning, storage usage, session controls and available workspace actions in the tours.

- REQ-SUB-023: Reopen Guided Setup from the Enterprise Profile menu on the dashboard or in a workspace, including on mobile.
- REQ-AUTH-015, REQ-AUTH-019, REQ-AUTH-030 and REQ-ENTERPRISE-008: Start new accounts in Guided Setup after access checks. Choose an idle timeout, connect available tools or skip setup and revisit it from Settings. Enterprise keeps organization-managed access.
- REQ-TERM-055, REQ-TERM-056, REQ-TERM-057 and REQ-TERM-058: Explore nine features with interactive tours that follow the account across devices. Each step connects its instructions to the highlighted control. Replay a tour or turn off automatic guidance in Settings. The public demo explains how to sign in to an AI provider in Vibe Mode and Code Mode.

- REQ-LANDING-025 and REQ-LANDING-029: Link the agent guide and Markdown to specific FAQ answers on hosted access, Enterprise deployment, handover, delivery, infrastructure, inference, security and pricing. Keep product answers separate from demo transcripts and public-site privacy information.
- REQ-LANDING-034: Disclose Cloudflare Web Analytics on the public privacy page and in its reading formats.
- REQ-LANDING-025: Return 404 for unlisted public Markdown URLs instead of the application shell.
- REQ-LANDING-033: Request hourly homepage recrawling so AI Search can pick up product changes on its scheduled sync. Keep the privacy page and sitemap inventory unchanged.
- REQ-LANDING-019 and REQ-LANDING-023: Open enlarged comparisons at the center or the visitor’s last split, regardless of which side they tap.

- REQ-LANDING-019: Explain Codeflare capabilities in all gallery subtitles, including each phone. Keep project examples in the screens.

- REQ-LANDING-019 and REQ-LANDING-007: Follow Anatomy with Dashboard and describe each view, including Mobile. Phones still start with Mobile.
- REQ-LANDING-030 and REQ-LANDING-028: Enter Inference Mesh from the coral dashboard, then type from the first character. Show the switch between two running sessions on the third phone.

## 2026-12-26

- REQ-LANDING-026 and REQ-LANDING-032: Distinguish phone chat tabs from the shared active Pi tab in desktop and mobile Code Mode.
- REQ-LANDING-027 and REQ-LANDING-030: Give both Vibe conversations prior exchanges and scroll only when their histories overflow.

- REQ-LANDING-030: Replace checkout on the first two coral phones with an Inference Mesh handoff and read-only fleet diagnosis. Keep the third phone’s checkout review separate.

- REQ-LANDING-030: Start each mobile Chat replay with a completed checkout or inventory exchange visible while the next question is typed.

- REQ-LANDING-023, REQ-LANDING-027, REQ-LANDING-028 and REQ-LANDING-030: Give mobile reviews time to finish, steady terminal spinners across screen sizes and preserve both phone conversations through follow-up submissions.

- REQ-LANDING-023, REQ-LANDING-026 and REQ-LANDING-027: Give Code Mode 33.5 seconds to type the prompt from the first character and show the review results, keep active reviewers stationary and group the Dashboard controls without empty slots.

- REQ-LANDING-018, REQ-LANDING-027 and REQ-LANDING-029: Align Agentic Delivery with adjacent sections, show active desktop reviews above the prompt with a running count below it, and bring linked FAQ answers into view.

- REQ-LANDING-003 and REQ-LANDING-025: Align public summaries and reading formats with visible section links, hosted access and customer-operated Enterprise.

- REQ-LANDING-020: Follow product fragments through browser history while preserving pause and reduced motion.

- REQ-LANDING-001, REQ-LANDING-010 and REQ-LANDING-018: Explain Pi handoff and release authority, separate host access from rollout approval and qualify policy and cost examples.

- REQ-LANDING-001, REQ-LANDING-029 and REQ-AUTH-021: Separate hosted evaluation and Enterprise responsibilities, link public technical resources and align the onboarding sign-in explanation.

- REQ-LANDING-028: Render Storage, Sessions and Tasks with the application’s 90% surfaces, continuous top edge and shared sheet motion.

- REQ-TERM-052, REQ-GITHUB-331 and REQ-AGENT-332: Match Storage, Sessions and Tasks surfaces and phone sheets. Apply 90% backing to Code launchers too.

- REQ-LANDING-027: Reveal mobile Chat message borders with their content, not while drafting.

- REQ-AGENT-347/349: Exclude referenced local plans from work sampling and settlement, including legacy references.
- REQ-AGENT-363: Verify the selected deployment workflow and reject PR checks before reporting an outcome.

- REQ-LANDING-019/023: drag anywhere on the image to move the split, share native desktop header geometry and show the actual Code Mode browser band.

## 2026-12-25

- REQ-LANDING-019/023: draft messages before sending, match workspace mode selection and Code browsers, and fade automatic changes without swipe navigation.

- REQ-AGENT-287 AC6: Refit the retained Vibe frame after composer dismissal even when the last viewport resize precedes keyboard closure.

- REQ-LANDING-019/023: Continue every gallery theme into its next action and match phone chrome, terminal width, picker layering and Working motion to the session.

- REQ-LANDING-019/023: Use one PHONE shuffle, concurrent grouped phones, native task popup geometry and status icons, coral-only session actions and earlier Vibe reading holds.

- REQ-LANDING-023: Replay the actual Dashboard Settings drawer, its scroll and expanded Session Defaults. Keep the checkout session independent from migration artwork.

- REQ-LANDING-019/023: Distinguish all three mobile stories. Follow VMware P-31 from read-only discovery in Anatomy through migration dependencies and mobile pilot rollback planning.

- REQ-LANDING-007/019/023: Keep all animated views live in the dialog, isolating the selected phone.

- REQ-LANDING-023: Contrast checkout dependencies with webhook key rotation in Tasks & Graphs, including the enlarged still.

- REQ-LANDING-023: Use one smaller chat scale per theme for prompts and replies across all three phone views.

- REQ-LANDING-007/019/023: Restore the small VS Code terminal, use native 4× Code captures, open touch selections directly and run each individual phone for 11 seconds.

- REQ-LANDING-007/019/023: Unify gallery type and pacing, expand the IDE terminal, coordinate the phone sequence and preview task dependencies.

- REQ-LANDING-007/019/023: Contrast rollout and payment recovery in VS Code, replay enterprise discovery with native workflow icons, separate review updates and expand Session Defaults.

- REQ-LANDING-019: Type Anatomy prompts from the native left margin at a faster cadence.

- REQ-AGENT-065: Require a confirmed success and failure notification path for async work, including an exact-run standalone deployment watcher that wakes the owning Pi session.

- REQ-AGENT-341/347/348/349/353/356: Validate work against self-contained tasks only. Plan references guide execution, never admission or settlement. Screen unsafe or oversized proposals before locking tasks, without changing native graph or approval rules.


- REQ-LANDING-023: Show Stop and memory consolidation on the coral Dashboard track.

- REQ-LANDING-023: Replay Dashboard session actions, mode switching and Settings before opening Payment Reliability.

- REQ-LANDING-019: Anchor distinct Anatomy prompts independently of the comparison divider.

- REQ-LANDING-023: Pin the prompt under the blue terminal output.

- REQ-LANDING-023: Continue the delivery replay into joint triage and the first remediation edit.

- REQ-LANDING-019: Show simultaneous coral and blue Anatomy typing beside the divider.

- REQ-LANDING-023: Keep prior chat and command output visible on Vibe and Code entry and loop reset.

- REQ-LANDING-019/023: Lead with user input on every replay and enlarge Atkinson chat independently of terminal metrics.

- REQ-LANDING-023: Keep decisions visible through replay resets and enlarge live gallery text.

- REQ-LANDING-023: Resume conversations in progress, show checkout blockers and reopen the running session from Dashboard.

- REQ-LANDING-019: Guide Anatomy through its existing labels and connectors instead of typing into the workspace.

- REQ-LANDING-019: Render prompts and replies with the same scene typography.

- REQ-LANDING-007/019/023: Extend manual comparison and visible-only browser playback to all Inside Codeflare screens, including the three mobile views.

- REQ-LANDING-019: Open the bakery and delivery replays mid-workflow. Show PR #1813 agent activity above the terminal editor.

- REQ-LANDING-019/023: Replace timed theme wipes only for Vibe and Code Mode with visitor-controlled browser text replays of recorded work. Zoom directly without a separate button.

## 2026-12-24

- REQ-OPS-007: Keep Enterprise Integration containers in Europe to avoid transatlantic workspace restores.

- REQ-AGENT-353: Explicit Validator toggles notify the agent privately, including when idle.

- REQ-AGENT-340: Cover new Chat frames before document load and apply Chat styles independently of plugin activation without extending the deadline.

- REQ-TERM-025: An unanswered permission prompt or stalled preparation releases Notify this device for retry without late enrollment.

- REQ-AGENT-171, REQ-AGENT-036: Pi Web review timeouts default to Launch review. A verified stuck round can use one empty recovery push after settlement.

- REQ-LANDING-006: The onboarding back link mirrors the landing sign-in button with a left-facing coral arrow.

- REQ-AGENT-362: Classic Code starts and resumes warm native CLI files during restore. Fresh Chat uses the same lightweight native header as Code without loading the entire SDK in the Host.

- REQ-AGENT-275, REQ-AGENT-362: Fresh Vibe starts now prepare modules and the bound conversation like Resume. Early Chat readiness cannot bypass required workspace sync.

- REQ-AGENT-275, REQ-AGENT-293, REQ-AGENT-362: Chat can read ahead during restore, preload matching modules and overlap discovery with an early status request at visible Resume mount. The image precompiles Goal, and Open still requires writer confirmation and history readiness.

- REQ-AGENT-275: Resuming a stopped Vibe session can initialize the saved conversation while Chat loads. Open still requires Host confirmation and matching history readiness.

- REQ-VAULT-038/039: Reconcile archived captures independently, bound changed-note batches and compact worker responses without changing the watchdog or publication checks.

- REQ-STOR-055 AC2: Apply deployment agent selection to restore and bisync in both home policies without purging disabled agents’ saved state.

- REQ-AGENT-127 AC1/5: Safe Graphify refresh keeps the graph and report but generates HTML only with explicit `--html`. Full builds are unchanged.

- REQ-STOR-268 AC1: Size initial restore at 48 transfers for 1 vCPU and 96 for 2 vCPU without changing checkers, comparison, filters or bisync.

- REQ-STOR-011: Exclude the Gemini context cache, generated Pi backups and retired local Pi and Impeccable distributions in both Include and Exclude. Preserve unrelated recovery originals, other packages and current skill files.

- REQ-MEM-023, REQ-STOR-052: Daily Vault compaction now archives session captures strictly older than 48 hours instead of using the prior month. Captures exactly 48 hours old remain individual files.

- [REQ-STOR-012](storage.md#req-stor-012-main-session-transcript-cleanup): Reduce Pi main transcript retention from 30 to 15 while Claude Code keeps 10. Pruned conversations are no longer available to resume.

- REQ-AGENT-275: Retry failed Chat navigation immediately. Recover an unmounted shell after four idle foreground seconds, allowing slow document and script delivery without shortening the mounted transcript budget.

- REQ-AGENT-325: Keep ordinary Chat activity together across hidden notices and silent workflow results in both live and saved views.

- REQ-AGENT-348: Request a Validator pause only after an explicit lock on the requested edit. Give the resume command as soon as temporary repairs and dependencies are verified.

## 2026-12-23

- REQ-AGENT-361: Give Pi Web and interactive Pi CPU priority from launch, not just after opening a session. Keep the boost out of child processes and lower startup repository restoration priority in managed Pi sessions.

- REQ-LANDING-006 and REQ-LANDING-022: Keep the wordmark and shorten the phone CTA to Sign in. Wider screens retain Open Codeflare.

- REQ-LANDING-025: Connect the two canonical pages to their structured identities and readable Markdown, expand the enterprise discovery guide, publish a public-only corpus and exclude fallback HTML from indexing.

- REQ-LANDING-006: Rename the header CTA to Open Codeflare and add a stationary coral arrow without changing the responsive shuffle border or sign-in destination.

- REQ-LANDING-019 AC2: Remove the enlarged screenshot frame and float the coral Close button above the top-right corner. Keep the shaded backdrop.

- REQ-LANDING-001 AC3, AC6 and AC7: Apply the page’s Inter roles to hero descriptions and links. Use 14px JetBrains Mono body text at every width and unify label and status text across all terminal panels, including the ledger and Pipeline.

- REQ-LANDING-020 AC5: Keep desktop hero terminals aligned without adding space below the last command when the headline column is taller.

- REQ-LANDING-019 AC2: Show the full-size photograph with only a Close control.
- REQ-LANDING-020 AC5: Match both mobile heroes to the Inference Mesh type size. Shorten transcript rows and commands to fit one line without stretching line spacing or leaving a blank line above the footer.
- REQ-LANDING-007: Replace the simulated editor with matching light and dark VS Code photographs that visitors can inspect at full size.
- REQ-LANDING-019 and REQ-LANDING-023: Place VS Code after Code Mode and move Mobile from last to first on phones, with progress and pause controls. Give Anatomy a plain caption and advance after the full theme cycle and reading pause, keeping enlarged views still.
- REQ-LANDING-024 AC2 and AC3: Halve the gap from navigation to the rotating words in both heroes without clipping the words or moving the header.

## 2026-12-22

- REQ-AGENT-352 AC5: Distinguish Validator run failures from rejected work and show the known failure category without exposing raw diagnostics.

- REQ-LANDING-001 AC3: Use three responsive Inter styles across Onboarding while preserving heroes, terminals and animated media.

- REQ-STOR-266 AC2/AC5: Show the folder path below Storage Browser with Up pinned left. Keep the folder open when returning from another tab, including during Samsung keyboard recovery.

- REQ-MEM-039 AC3–AC4: Exclude temporary directions, verify memory changes and offer Advanced help with scope and recovery.

- REQ-AGENT-096 AC6: Distinguish requests to recall, remember, correct and forget durable facts from project continuity.

- REQ-AGENT-342 AC6: Keep the local disk warning current per location across compaction and failed readings, without repeating it in the transcript.

- REQ-LANDING-023 AC1 and REQ-LANDING-020 AC4: Keep the selected underline during keyboard focus and settle hero text on live reduced-motion changes.

- REQ-AGENT-360 and REQ-AGENT-357: Inspect tool images in expanded Events with tool and Source menus aligned to replies. Preserve shared media, visible thumbnails and reading position when history arrives before or alongside tool results.

- REQ-AGENT-298 AC2–AC3: Keep new and corrected replies sanitized and formatted on first paint and preserve horizontal access to wide tables during preview enhancement.

- REQ-LANDING-020 AC1: Advance the hero and reset its progress line after ten visible seconds per product.

- REQ-LANDING-001 AC4: Link the transparent Vibeit mark in “In good company” and center the five marks on phones.

- REQ-LANDING-019 AC3: Use the hero headline scramble for both PHONE passes and hold the blue word for three seconds. Fade the hint out as soon as the second shuffle ends.

- REQ-LANDING-001 AC1, REQ-LANDING-019 AC1 and AC3, REQ-LANDING-023 AC1 and REQ-LANDING-007 AC1: Remove the Platform agent list and rename the last Workspace tab to VS Code. Underline only the selected view after swipes. Briefly suggest rotating a portrait phone on landscape screenshots.

- REQ-LANDING-019 AC1, REQ-LANDING-023 AC4 and REQ-LANDING-007 AC1: Show Code before Anatomy and Browser IDE last. Sweep one diagonal across the three phone screenshots while preserving individual zoom.

- REQ-LANDING-001 AC3: Align section headings and introduce tenancy between the ledger and cost categories.

- REQ-LANDING-018 AC4 and REQ-LANDING-010: Replace the two Execution demos with a compact Infrastructure Operations rollout after Memory. Keep web reading in Context and drop the second browser demo. Retire the paired reel contracts REQ-LANDING-011 through REQ-LANDING-015.

- REQ-LANDING-024 AC1: Align both hero taglines by the first visible letter, not the start of the rotating word.

- REQ-LANDING-022 AC2–AC3: Wipe the header square diagonally between coral and blue and shuffle the lowercase wordmark once on hover or focus. Keep both still under reduced motion.

- REQ-LANDING-019 AC4: Replace the standalone Validator screenshot with Anatomy after Vibe Mode. Show complementary coral and blue labels with manual selection and enlargement.

- REQ-LANDING-019 AC5: Match the Code Mode framing to Vibe Mode in both themes, including toolbar and prompt positions.

- REQ-LANDING-024 AC1 and REQ-LANDING-020 AC5: Align scrolling words, headlines, descriptions and links when switching between Codeflare and Inference Mesh.

- REQ-LANDING-020 AC6: Match the Codeflare caption beneath the Mesh terminal, pairing the session and warm node with the four inference steps.

- REQ-LANDING-001, REQ-LANDING-007, REQ-LANDING-010, REQ-LANDING-012 and REQ-LANDING-014: Lead with Workspace, including the browser editor. Combine infrastructure with Execution and live agents with Pipeline. Remove the repeated four-terminal overview. Narrow screens select one run at a time.

- REQ-LANDING-005 and REQ-LANDING-014: Align both hero terminals and add one coral play/pause button. Identify AI Gateway in the Mesh terminal and keep only the two readings in its footer, starting at 1.7 seconds to first token.

- REQ-LANDING-001 and REQ-LANDING-005: Update header links, compact the delivery loop, match return icons and widen mobile arrow spacing. Show nine rotating Mesh attributes and a named vLLM session with changing sample timings.

- REQ-LANDING-001, REQ-LANDING-005 and REQ-LANDING-010: Show the delivery and review loops, interactive workspace photos, optional Validator checks and managed credential boundary. Move optional inference after the product walkthrough.

- REQ-OPS-179: Reclaim closed PR merge caches and superseded versions on `main` and `develop` every 30 minutes, preserving current and open PR caches.

- REQ-GITHUB-323: Keep GitHub Browser sizes right-aligned without a fixed column, leaving more room for repository names.

- REQ-STOR-264 AC2: Give folder paths more room by fitting counts and sizes to their text with 4 px gaps around `|` in both Storage views.

- REQ-STOR-264 AC3 and REQ-STOR-265 AC4: Show modification time before file size in Dashboard and in-session Storage. Show size alone when the time is unavailable.

- REQ-AGENT-298 AC2 and REQ-AGENT-357 AC3–AC6: Keep formatted Vibe replies, the live edge and paused reading positions stable through tool updates and late image layout.

## 2026-12-21

- REQ-TERM-052 AC3–4: Match Storage’s 50% black backdrop, including over Administration navigation. Share one shade across overlapping header menus and nested overlays.

- REQ-STOR-266 AC1 and REQ-TERM-052 AC1: Use a single 90%-opaque background for the in-session Storage Browser.

- REQ-STOR-016 AC1 and REQ-STOR-265 AC1, AC7: Anchor desktop Storage to the header button rather than a split pane. Follow the CSS breakpoint even at fractional widths and keep phone sheets bottom-aligned.

- REQ-AGENT-360: Match Vibe tool images to ordinary reply edges, insets and spacing while retaining thumbnails and grouped Sources.

- REQ-SETUP-038, REQ-SETUP-039 and REQ-AGENT-019: Administrators can enable personal accent, font and UI scale overrides together. Choices now follow the account across devices instead of a browser-local accent, and Reset restores current administrator defaults.

- REQ-SETUP-032 AC7 and REQ-SETUP-034 AC5–6: Branding adds 16 terminal fonts and four proportional families. Group the 35 choices by whether Terminal uses the selected family.

- REQ-AGENT-353 AC2: Preserve unselected tasks and explain any Validator blocks during selective cleanup.

- REQ-AGENT-347 AC3: Screen files before sampling focused lines. When a verdict arrives, recheck sampled work without reopening or comparing rejected files.

- REQ-AGENT-353 AC2: Discard prior activity on full reset, even when the new task reuses the same ID and definition.

- REQ-AGENT-339 AC3: Install Classic’s prompt counter on the CLI main thread only. Code Mode workers inherit the preload but have no CLI script path.

- REQ-AGENT-353 AC2: Distinguish an explicit all-task reset with Validator off from completed-only cleanup and active Validator restrictions.

- REQ-AGENT-348 AC1: Stop at a locked correction instead of adding a replacement while the original is still pending.

- REQ-AGENT-302 AC1: Todo Loop reminders tell the agent to wait once for human input, approval or an external event, not just for reviews and CI.

- REQ-AGENT-297 AC4: Keep a newly opened Vibe question visible and its draft intact when an older answer receipt or a streaming status omits the dialog list.

- REQ-AGENT-327 AC3 and AC6: Match the user-message accent through the switch to text input. Keep question and choice styling distinct.

- REQ-AGENT-200 AC1 and REQ-AGENT-348 AC2: Track requested work, not conversation. In mixed requests, create tasks only for independent deliverables.

- REQ-AGENT-359 and REQ-AGENT-267 AC1: Group Goal, Loop and Validator before MCP, separate from the repository label. Loop and Validator show active or paused without timers.

- REQ-AGENT-361 AC2: Favor the interactive Pi input thread over workspace processes without passing that priority to children.

- REQ-AGENT-104 AC3: Keep related acceptance fixes on the current delivery head and PR, including `develop` during promotion.

- REQ-MEM-002 AC7: Avoid parsing history twice in one Vault completion callback. Read fresh history on the next event.

- REQ-TERM-054 AC3–4: Set the Classic Codeflare prompt and tool fills to 30% transparency (70% opacity). Keep foregrounds opaque and the base clear. Preserve accent updates and theme selection.

- REQ-AGENT-356 AC2: Preserve observed activity when the checkout prevents excerpt collection, including across compaction.

- REQ-AGENT-220 AC2: Treat header length as presentation guidance rather than rejecting a complete questionnaire.

- REQ-AGENT-295 AC1/5 and REQ-AGENT-358 AC1: Guide discovery through delivery choices before design. Keep holds in force across continuation and verify the first release separately from automatic updates.

- REQ-AGENT-347 AC2 and REQ-AGENT-343 AC6: Count answered interviews without replaying private decisions. Keep authority with the parent and leave validation refusals to their existing notification owner.

- REQ-AGENT-349 AC1 and REQ-AGENT-356 AC1: Accept successful shell and non-excerptable file operations as activity without reading or sharing private artifacts.

- REQ-AGENT-343 AC5–6: Send Loop and Goal notices to Notifications instead of a separate workflow Events disclosure. Keep confirmed outcomes as plain chat replies and leave ordinary Events available.

- REQ-AGENT-327 AC2: Keep long choices within Chat, preserve live follow when scrolling a question and start the next question at its heading.

- REQ-AGENT-297 AC4: Skip the ten-second dismissal card for submitted Vibe questionnaire inputs, even before the saved answer arrives. Keep history steady between the answer and its replacement.

- REQ-AGENT-346 AC3: Replay Vibe labels on return from another app, not when moving focus back to the prompt within the page. Keep the on-screen keyboard trigger.

- REQ-AGENT-325 AC3: Evaluate shell policy at the blocking hook only. A single denied call must not emit a second warning at execution start.

- REQ-AGENT-056 AC6: Use stock Open TUI context refresh so typing and cosmetic repaints can reuse unchanged physical-model usage.

- REQ-MEM-030 AC6: Recover a delayed automatic trim that ran after cancellation removed its staging. Resume on the same live branch with fresh authority and the remaining attempts, not another twenty-prompt wait.

- REQ-AGENT-197 AC3 and REQ-AGENT-200 AC1: Separate concise reporting and required disclosures from immediate task intake and delivery.

- REQ-AGENT-347, 349, 353 and 356: Attribute local work to the selected task across compaction, preserve focused read ranges, resolve exact plan headings and invalidate stale checks on full selected text. Report missing work once in Classic and retain Chat visibility.

- REQ-AGENT-341, 344, 347–349, 351–353 and 356: Replace the evidence review with a bounded intent check for drift, scope expansion and overengineering. Keep task locks and native session safeguards. Leave correctness and delivery to their existing gates.

- REQ-AGENT-348: Separate independently reviewable outcomes before creating tasks. A release gate checks its own decision after its prerequisites pass.

- REQ-STOR-014 AC3 and AC5: Back off through repeated cache throttling without replaying uploads. Return complete storage totals when KV throttles the cache fill, without writing an outdated scan later.

- REQ-OPS-020: Require completed mounted Chromium checks against the prepared Pi Web candidate, not just compatible patch sites. Dependabot still owns the pin.

- REQ-AGENT-275 AC1, 287 AC1 and 305 AC6: Share the existing transcript readiness event between startup and compact sizing. Style Files Open through the registered viewer stylesheet.

- REQ-AGENT-297 AC4–5, 324 AC1 and 327 AC4: Swap questionnaire cards without a fade or measured height animation. Keep focus, the active timer and a single confirmed answer through live updates and replay.

- REQ-AGENT-357 AC1–2: Measure visible text before the first loading transition, including repeated hidden pages, cloned rows and concurrent output. Keep native scroll ownership and the existing Events and keyboard guarantees.

- REQ-AGENT-287 and REQ-AGENT-292: Refit the retained Vibe composer on return. Restore only reading distance lost to a temporary keyboard resize without overwriting later scrolling or live follow.

## 2026-12-20

- REQ-AGENT-317 and REQ-AGENT-332: Send confirmed changes directly to an open Tasks & Graphs list on the same branch. Update rows in place without losing the reading position or focus. Revoke stale views on owner or branch changes.

- REQ-AGENT-323, REQ-AGENT-325 and REQ-AGENT-326: Keep the reader’s place or the live edge while loading earlier pages and toggling Events. Preserve scroll input and spacing between adjacent prompts.

- REQ-TERM-016 and REQ-TERM-054: Default Classic Pi to Codeflare without replacing saved themes. Keep the base clear and tint user messages and tool results at 20% opacity.

- REQ-AGENT-341, REQ-AGENT-353 and REQ-AGENT-356: Check existing evidence before locking tasks. Allow private evidence repair and standalone prerequisite additions without unlocking requirements or releasing unrelated work.

- REQ-STOR-016, REQ-STOR-265 and REQ-STOR-266: Fit phone Storage to short listings even in empty Vibe, keep size and date beside the filename, and dismiss the session overlay on return to Dashboard.

- REQ-STOR-040, REQ-AGENT-154: Dashboard refresh resumes compatible history across requests so one check cannot expand hundreds of signed bundles. Explicit validation still searches the full bounded history.

- REQ-AGENT-323: Loading earlier messages keeps live prompts above their replies without waiting for a transcript refresh.

- REQ-AGENT-323: With Events hidden, Vibe continues past pages with no visible replies until roughly 2,000 rendered text lines are scrollable or history ends. A stalled request leaves manual retry available.

- REQ-AGENT-343: Keep Loop and Goal Events aligned with ordinary Events outside the reply’s gray edge, whether collapsed or expanded.

- REQ-AGENT-222, REQ-AGENT-336, REQ-OPS-025 and REQ-OPS-178: Smart Memory owns local SQLite access and pauses on invalid settings. Shadow Pins qualifies it alongside Smart Compact and Smart Session.

- REQ-MEM-035, REQ-MEM-046 and REQ-MEM-047: Qualify Hermes 0.14.1 streaming and child tool boundaries. Refresh only the bound transcript on first use and preserve learned skill metadata during edits.

- REQ-OPS-020: Reject incompatible Pi Web helper bindings as well as changed replacement sites before writing the prepared client.

- REQ-AGENT-059, REQ-AGENT-293, REQ-AGENT-317, REQ-AGENT-352 and REQ-AGENT-355: Preserve native result retrieval and Validator isolation with project-aware Subagents. Saved Goal queues remain inactive, but entering a former queue command can start a new objective.

- REQ-AGENT-348, REQ-AGENT-302 and REQ-AGENT-104: Continue ready work in isolation during review and CI. Combine authorized additions with accepted fixes in the next push.

- REQ-AGENT-080: Focus reviewer briefs on affected outcomes and distinguish missing proof from redundant coverage or editorial preferences.

- REQ-AGENT-348: Check local proof availability at task creation and amendment. Verify external delivery gates outside Validator.

- REQ-AGENT-350: Show task dependencies as compact or full ASCII diagrams. Each graph includes a status legend and highlights active work.

- REQ-AGENT-341 and REQ-AGENT-353: Limit pending repairs to invalid declarations, allow cancellation from Chat or Terminal and privately retry malformed creates atomically during repair or active validation.

- REQ-STOR-264 and REQ-STOR-266: Show Dashboard folder counts and sizes beside one path and use the same Storage Browser title in sessions.

- REQ-AGENT-346, REQ-SETUP-034 and REQ-SETUP-037: Match uppercase Terminal and Vibe button labels to the branded workspace body text size and weight at every UI scale.

- REQ-AGENT-095, REQ-AGENT-157, REQ-AGENT-350: Keep local check modes discoverable and distinguish Todo graphs from repository graphs.

- REQ-AGENT-052, REQ-AGENT-157, REQ-AGENT-354: Discover and run ShellCheck and actionlint on named files through the managed wrapper.

- REQ-VAULT-044, REQ-MEM-015: Recover invalid Vault snapshots quietly after a confirmed retryable failure without interrupting an active extraction.

## 2026-12-19

- REQ-AGENT-200, REQ-AGENT-348: Immediately reconcile prerequisites and dependents on every task addition. Include late requests in the next authorized push and review.

- REQ-OPS-020, REQ-OPS-178: Bump Shadow Pins identifies failed candidates in Actions and checks image patch and Pi loader compatibility before publishing updates.

- REQ-AGENT-325: A Codeflare policy block now appears as a warning in Pi Web Notifications even when Events are hidden.

- REQ-VAULT-033: The Vault status bubble follows the workspace font and UI scale instead of assuming 14 px at the default scale.

- REQ-AGENT-323: With Events hidden, Vibe loads enough earlier history to scroll without waiting for a first swipe.

- REQ-AGENT-350: The live execution graph shows work that needs attention, joins shared dependencies with arrows and summarizes finished work.

- REQ-AGENT-346, REQ-AGENT-320 and REQ-AGENT-351: Vibe splits Tasks & Graphs over two lines. Touch previews explain all four actions and Events. Keep holding Validator until prompted to release for pause.

- REQ-AGENT-353, REQ-AGENT-347, REQ-AGENT-348 and REQ-AGENT-320: Active Validator locks definitions and protects unresolved work. Cleanup includes completed tasks that passed validation or never required it.

- REQ-AGENT-341, REQ-AGENT-293, REQ-AGENT-344, REQ-AGENT-347 and REQ-AGENT-353: Wait for acceptance even for independent tasks in nested calls, keeping Goal active during validation. On resume, repair interrupted work on the same task with fresh proof; superseded findings no longer block progress.

- REQ-AGENT-104: Review fixes stay on the original PR branch. For `develop` → `main`, fixes go directly to `develop` without a second PR.
- REQ-STOR-267: Delete distinguishes literal `%20` from spaces even in file and folder names at the 1,024-character limit. Failed items stay selected unless you made a newer selection.

- REQ-STOR-016, REQ-STOR-265, REQ-STOR-266 and REQ-STOR-267: in-session Storage shows the path beside the title, labels the toolbar and keeps selections in the footer after blocked or failed downloads. Press Escape or tap outside to dismiss the panel or sheet without a header X.

- REQ-AGENT-271: Pi refreshes the npm manifest and lockfile together on image updates. Editing either file keeps both restored versions.

- REQ-AGENT-341, REQ-AGENT-344, REQ-AGENT-334 and REQ-AGENT-352: Vibe counts each named Todo Validator once, and you can inspect its assignment and verdict in Pi. Terminal and Pi Web show the task and verdict through the same notifications used for Review launch.

- REQ-AGENT-351: tap active Validator to draft a request for the execution graph. Hold to pause. A paused Validator still resumes on tap.
- REQ-AGENT-350: in either Pi mode, ask for a read-only execution graph to see live Todo progress, blockers and Validator feedback. Shared tasks count once, and completion alone never counts as acceptance.
- REQ-AGENT-175 and REQ-STOR-260: keep New Session and resumable cards visibly disabled through seed finalization. A full progress bar no longer looks like an enabled launch action.
- REQ-AGENT-316: recover a stalled or repeatedly disconnected workflow connection in visible Vibe without replacing Chat or replaying commands.
- REQ-AGENT-334: Vibe keeps the background agent count visible alongside foreground activity, including while a CI monitor is the last agent running.
- REQ-AGENT-341 and REQ-AGENT-347: review only the latest Todo and fresh evidence, without task history, a criterion count limit or an aggregate packet limit.
- REQ-AGENT-349: keep the original checkout and base for retained files when a Todo changes. If an older checkpoint cannot prove that identity, explain recovery instead of trusting a replacement.
- REQ-AGENT-344 and REQ-AGENT-348: keep unaffected requirements and decisions when a task changes. New or reopened tasks end a final validation wait and count toward “execute all open tasks”.
- REQ-AGENT-275: leave Loading Vibes for Dashboard when the catalog confirms the launch stopped or was replaced. A conflict alone never starts a new session.
- REQ-AGENT-341: show reviewers which prerequisite versions already passed Validator when the dependent task was submitted. Completion alone does not prove acceptance.
- REQ-AGENT-341: use short, packet-local check references in Validator findings and reject unknown references.
- REQ-AGENT-341, REQ-AGENT-344 and REQ-AGENT-347: let a corrected Todo proceed with fresh checks, including in new repositories. Show findings on the task and distinguish review failures from defects.

## 2026-12-18

- REQ-SETUP-034, REQ-SETUP-036, REQ-SETUP-037, REQ-TERM-016, REQ-TERM-051, REQ-AGENT-322 and REQ-AGENT-346: preview and save UI scale from 80% to 120%, including Terminal, Vibe and shared labels. Monospace Branding choices also set the terminal grid font.
- REQ-AUTH-015 and REQ-AUTH-025: return GitHub and Cloudflare connections to Guided Setup when started there and show subscription links only for allowed coding agents.
- REQ-GITHUB-323, REQ-GITHUB-331, REQ-GITHUB-332 and REQ-GITHUB-334: reduce interface scale to 90% of browser defaults and center the disconnected GitHub Latest action in its available space.
- REQ-AGENT-287, REQ-AGENT-292 and REQ-AGENT-332: dock compact Vibe Chat above the open keyboard and keep it there when the Todo popup fits.
- REQ-AGENT-346 and REQ-SETUP-034: show Task, Validator, Loop and Goal for three seconds when Vibe opens, loads or returns to view, even without a keyboard. Vibe and Terminal share **Show button labels** and the 11px label style in the font selected in **Administration → Branding**.
- REQ-AGENT-012: refresh eligible public Pi model catalogs in the background for Fast Start Code and Vibe sessions without changing provider permissions, user model scope or package update policy.
- REQ-AGENT-341 and REQ-AGENT-347: apply user changes to the same Todo and verify its current revision against the original task, amendments and fresh proof. Chat alone neither changes task scope nor cancels a running check.
- REQ-AGENT-260, REQ-AGENT-341 and REQ-AGENT-347: honor verified questionnaire defaults even without a recommendation label. Validate revised tasks against applicable natural-language replies and questionnaire choices without asking users to repeat them in a special format.
- REQ-AGENT-343: show the Loop wait reason alone in Vibe Chat. Keep Loop and Goal tool details and unconfirmed calls inside Events.
- REQ-VAULT-043: accept equivalent worker formatting and missing metadata defaults. Keep valid relationships when one malformed relationship can be skipped and reported without losing its entire group.
- REQ-AGENT-341, REQ-AGENT-344 and REQ-AGENT-347: withdraw pending approval on a correction, require targeted safe text for unsafe or image instructions and bind each check to its selected passages. Retain findings without restarting stopped work.
- REQ-AGENT-347: at first opt-in, Validator keeps pending corrections to existing Todos separate from new work and retains verified choices through later pauses. Subject edits preserve valid repairs, but spacing changes and moved or restored obligations cannot replace withheld input.
- REQ-AGENT-347: when Validator withholds all user input, a safe change to that Todo’s description or criteria lets it check fresh proof without another user message. The edit cannot waive an earlier check.
- REQ-AGENT-345: keep Advanced skill authoring explicit, audits read-only and bundle handoffs limited to applicable procedures with verified prerequisites.

- REQ-AGENT-158 and REQ-AGENT-220: keep the questionnaire registered but inactive on ordinary prompts even with a UI attached. Reject changes to its pinned activation policy before preparing any package files.

- REQ-AGENT-342: privately warn the root Pi agent, including in user forks, at 95% local byte or inode use, even while idle. Limit further writes and protect unverified data without waking Goal or Loop.

- REQ-AGENT-052: isolate disposable Node and Vitest fixtures from the persistent session compile cache.

- REQ-AGENT-341, REQ-AGENT-081 and REQ-AGENT-210: start paused on every session entry and opt in from Vibe or the terminal to check a completed task against its instructions and implementation. A failed check can reopen that exact task while other work continues. Keep the temporary native hook in image preparation only.
- REQ-AGENT-111, REQ-AGENT-302, REQ-AGENT-293, REQ-AGENT-294 and REQ-AGENT-299: prefer native Todo state on replay and preserve independent continuation and stop decisions while waiting on validation.
- REQ-AGENT-316, REQ-AGENT-317, REQ-AGENT-320, REQ-AGENT-332 and REQ-AGENT-334: show confirmed Validator controls, background activity and task-scoped feedback without broadcasting evidence or crowding the phone composer.
- REQ-AGENT-050, REQ-AGENT-177 and REQ-AGENT-232: reject unsupported manual review switches even beside a valid flag. A conflicting or duplicate scope, base or range cannot reserve a PR lane or earn completion credit.
- REQ-STOR-256: restore the nested Validator module in the baked relay without overwriting user additions or curated sources.
- REQ-MEM-048: preserve bound task evidence, including ordered questionnaire decisions, in parsed reductions, independently of streamed byte cuts.

## 2026-12-17

- REQ-STOR-016 and REQ-STOR-265: expand empty Vibe phone Storage to the visible bottom edge.
- REQ-AGENT-111, REQ-AGENT-302, REQ-AGENT-325, REQ-AGENT-334 and REQ-AGENT-343: keep foreground activity visible while streaming silently and announce a wait only for a standalone Loop block. Show confirmed Loop and Goal outcomes like agent replies even with Events hidden.
- REQ-AGENT-197 and REQ-AGENT-065: keep Pi response and discovery defaults short in both modes while retaining engineering, verification and authorization boundaries.

- REQ-AGENT-085: bind local PR reviewers and replacements to the verified checkout, not Pi’s parent workspace. Reject conflicting paths before reserving a lane.

- REQ-AGENT-343, REQ-AGENT-197 and REQ-MEM-015: give the answer in assistant text before a terminal Goal call, and show confirmed outcomes outside Events even for tool-only history. Report failed verification explicitly; routine maintenance must not replace the user’s answer.

- REQ-TERM-049, REQ-AGENT-275 and REQ-AGENT-272: reserve 100% for Open, preload Chat’s scoped script dependencies and avoid a duplicate session lookup while checking ownership and lifecycle before dispatch and delivery.
- REQ-TERM-051: Vibe’s New Session switcher action matches the white 14 px session labels.
- REQ-AGENT-339, REQ-AGENT-284: prewarm the managed Classic CLI, installed handover and lazy MCP dependencies, and verify Pi Web service transforms against the runtime cache.
- REQ-AGENT-340, REQ-AGENT-288: bundle the plugin, apply the theme before activation and bound the wait for rendered Chat fonts on new documents without delaying retained returns.
- REQ-VAULT-033, REQ-AGENT-278 and REQ-GITHUB-334: Workspace Vault messages use 14 px, disabled header icons share one gray and Recent Sessions keeps its scrollable preview without a hint.
- REQ-SETUP-034, REQ-SETUP-035, REQ-AGENT-300 and REQ-AGENT-338: Branding sets the dashboard tips default, initially off. Personal choices follow the account until an administrator confirms a separate reset.
- REQ-SETUP-032 and REQ-SETUP-034: Branding offers ten more font families served by Codeflare, bringing the picker to 15 choices including the default.
- REQ-STOR-016 and REQ-STOR-265: Dashboard and standalone Storage reveal overflowing folder paths and filenames after two seconds in view. Standalone file dates match the text size of filenames and file sizes.
- REQ-SETUP-032, REQ-SETUP-034, REQ-GITHUB-323, REQ-GITHUB-331, REQ-TERM-050 and REQ-AGENT-322: administrators can preview and set a shared UI font without changing text sizes or fixed-width code.
- REQ-STOR-260: keep Dashboard update messages and counts readable over both the filled and remaining portions of the button.
- REQ-AGENT-036, REQ-AGENT-168 and REQ-AGENT-171: a verified missed delivery or reviewed promotion can wake root once on Pi Web review timeout. Normal push, review and CI gates apply without treating timeout or cancellation as an answer.
- REQ-SEC-011 and REQ-OPS-042: require patched Debian shadow packages and x/net 0.65.0 in gh and rclone. Extend only the existing 21 npm tar findings through December 23 UTC, including retained-image checks.
- REQ-AGENT-224 and REQ-AGENT-247: support Fast, not Ultrafast, for GPT-6.3 Astra. Speed choices persist per session without changing defaults. Startup replaces the local 0.1.16 trial registration in both Pi modes.
- REQ-AGENT-019 and REQ-AGENT-321: Escape returns from Settings to its opener after any inline editor closes. Expanded tool and Thinking rows share the conversation background without obscuring status or controls.
- REQ-SUB-029 and REQ-SETUP-025: show collected UTC usage above the Environment summaries. Navigation reveals the destination title, while Analytics query changes preserve scroll position. The mobile drawer returns focus to the menu on dismissal.
- REQ-AUTH-018 and REQ-AUTH-026: show the pending approval count for the current search, prevent overlapping approvals and identify the account before deletion.
- REQ-SUB-026, REQ-SUB-031, REQ-SUB-039 and REQ-SUB-040: select calendar months explicitly, show recorded usage by default and reconcile each CSV with its matching roster.
- REQ-SUB-030 and REQ-SUB-042: calculate company spend from exact runtime for Analytics, downloads and opt-in monthly emails. Spend links identify the saved price even after a failed save, schedule retries preserve the first due dispatch, and price edits preserve dispatch identity.

## 2026-12-16

- REQ-AGENT-278: match the workspace session name to the mode trigger and Dashboard wordmark in size and weight.

- REQ-AGENT-337, REQ-AGENT-053, REQ-AGENT-080, REQ-AGENT-170, REQ-MEM-015 and REQ-VAULT-038: bound stalled Pi maintenance, review and CI inference without duplicating recovery or treating timeouts as verdicts.

- REQ-OPS-054: exclude vulnerable `semver` range parsers from all six affected npm locks, including development and optional dependencies. Preserve the 6.x and 7.x release lines and override Pi’s exact vulnerable request in both installations.
- REQ-AGENT-278, REQ-VAULT-022 and REQ-VAULT-037: match neutral workspace icons to the mode trigger’s white base. Preserve the Dashboard shortcut accent, state colors and the available Vault icon’s contrast on running cards.
- REQ-AGENT-321 and REQ-AGENT-324: match both Vibe history edges, including saved questionnaire summaries, to the 2 CSS px prompt outline.
- REQ-OPS-025 and REQ-OPS-178: keep both isolated output streams inert and report rejected Smart Compact and Smart Session versions and the patch after command restoration.
- REQ-AGENT-222 and REQ-AGENT-336: move to Block and separate session navigation, retaining project-scoped SQLite memory and existing anchors.
- REQ-AGENT-335: honor explicit timeouts on reductions and maps. Bound automatic recovery by spare calls and time remaining at dispatch, without charging for refused requests.
- REQ-TERM-051 and REQ-TERM-053: separate inline Code launch from card presentation.
- REQ-STOR-265: keep listing errors, Retry and files reachable when the keyboard leaves too little room for pinned controls.
- REQ-TERM-052 and REQ-STOR-265: bound the Code switcher to the unobscured pane and keep files reachable during sync failures.
- REQ-AGENT-002, REQ-GITHUB-331, REQ-TERM-013, REQ-TERM-051 and REQ-TERM-052: mark the last-used choice and keep Code launch surfaces opaque, with inline choices in the switcher.
- REQ-STOR-016 and REQ-STOR-265: replace the standalone drawer with an opaque, workspace-bounded popover or phone sheet.
- REQ-AGENT-023: expose pinned uv on the system path independently of root’s private tools.
- REQ-IDE-059: require the official Claude startup loader and its separate extension bundle before staging.

## 2026-12-15

- REQ-VAULT-016: reject ambiguous references to a shared heading instead of silently assigning them to the first capture.
- REQ-AGENT-053: A completed Pi task without a review verdict and report no longer opens triage. Replace only the incomplete reviewer in the same round, including a retry if its replacement settles with an error.
- REQ-SUB-025: retain the last committed session total across eviction so a returning session cannot add the same seconds twice.
- REQ-SUB-026/027/029/031/038/039/040/041: show inclusive UTC usage by owner, step between UTC days, mark partial history per column and distinguish absent days from recorded zero. Preserve native totals in individual detail, support paging recovery and reconcile manual and monthly CSVs without changing collection.

- REQ-SETUP-032/033/034, REQ-GITHUB-323, REQ-AUTH-029 and REQ-SEC-009: share deployment branding across Dashboard, startup and mobile installation. Independent saves preserve other branding choices, and the default Dashboard no longer displays a code icon.
- REQ-TERM-051: uppercase only the closed running-session label, not saved names or menu entries.

- REQ-AUTH-029: Show the Dashboard wordmark over the saved accent during slow application startup. Never gate readiness on animation.

- REQ-GITHUB-331: Keep rotating Dashboard tips on one line when they fit. Reserve two lines so wrapping never shifts the launcher.

- REQ-VAULT-038/040/042: filter stale citations before paging and recheck affected legacy blockers once. Preserve independent observations and offer matching inferred-only fallback for review, never treating proximity as proof.

- REQ-AGENT-278: align both mode labels with the chevron and adjacent header icons without changing the compact trigger.

- REQ-GITHUB-331 AC5: center the Dashboard launch label by its capital height without changing button dimensions or progress states.

- REQ-TERM-051 AC3: keep the complete current workspace outline below the dropdown divider without changing row height.

- REQ-VAULT-003/011/026 and REQ-MEM-009: automatic ingestion covers eligible Markdown anywhere in the Vault; attachments require explicit extraction. Preserve supported evidence, not dangling references.
- REQ-VAULT-032/038/040/041/042: reconcile deletions after archive verification, supply bounded Markdown evidence for repair and pause unresolved reviews until a relevant change or explicit recheck.

- REQ-VAULT-027 AC3: defer pre-call edits while delivery is unresolved or owner history lacks the recorded launch.
- REQ-VAULT-030 AC2–4: the 30-minute takeover window does not override an unresolved delivery. Rejection preserves the prior attempt; failed rollback blocks delivery, warns and is retried by the running owner.
- REQ-MEM-049 AC1: memory capture and transcript maintenance can proceed when Vault delivery fails or is deferred.
- REQ-VAULT-016 AC3 and REQ-VAULT-040 AC1–4: restore untyped node attribution only with direct evidence, and pause unchanged graph failures independently of memory capture.

## 2026-12-15: Recover saved evidence and drain Vault deltas

- REQ-VAULT-039: deliver fitting changes before oversized files and continue after promotion.
- REQ-MEM-009, REQ-VAULT-016, REQ-VAULT-027, REQ-VAULT-032 and REQ-VAULT-038: recover supported legacy provenance during extraction, advance batch by batch and relocate verified archived references without re-extracting the archive.
- REQ-TERM-009, REQ-GITHUB-334 and REQ-GITHUB-329: use contrasting Pi ink and a distinct green ACTIVE dot on filled cards. Accent private and internal visibility in GitHub Browser.

## 2026-12-15: Match the compact mode selector to its text version

- REQ-AGENT-278: Sweep the accent across the compact icon too, keeping the chevron static and matching Dashboard utility icons to the trigger’s white base.

## 2026-12-15: Limit Recent Sessions on phones and tablets

- REQ-GITHUB-334: Below 850 px of usable width, preview the fourth card after three full rows. Scroll older sessions inside the list instead of pushing the summaries down.

## 2026-12-15: Give tablet Code the same keyboard clearance as populated Vibe

- REQ-TERM-016 and REQ-MOB-002: fit the single Code frame above the keyboard without also shrinking the terminal inside it. Keep per-pane clearance on phones and grids.
- REQ-GITHUB-323: match stopped resource labels and icons to the session name while keeping values gray.
- REQ-GITHUB-331, REQ-AGENT-175, REQ-AGENT-213, REQ-STOR-260 and REQ-ENTERPRISE-304: uppercase the New Session action through pending, updating, writing, finalization, migration and retry without changing accessible names.

## 2026-12-15: Retire exhausted Vault requests immediately

- REQ-VAULT-038: revoke the worker snapshot before the final sweep at GIVEUP or ownership transfer. Keep unconfirmed retirement retryable without launching another worker.

## 2026-12-15: Isolate Vault delivery attempts

- REQ-VAULT-027 and REQ-VAULT-038: separate evidence, work chunks and receipts by attempt and retire abandoned pages even on audit failure.
- REQ-VAULT-027 and REQ-VAULT-038: ignore replayed calls when reconstructing retries and prevent delayed workers from recreating retired evidence.

## 2026-12-14: Validate Vault sources before extraction

- REQ-VAULT-038 and REQ-MEM-009: report missing saved sources before evidence delivery and recheck attribution under the merge lock.
- REQ-VAULT-027: only the latest exact attempt can qualify a receipt; stop or cancellation retires the request without promotion.

## 2026-12-14: Resume Classic sessions with one tab

- REQ-TERM-007: discard secondary tabs and tiling on Resume, not on live return or page reload.
- REQ-AGENT-275 and REQ-TERM-016: frame the Vibe header during startup and show the gradient through the Pi terminal base.
- REQ-GITHUB-004, REQ-STOR-264 and REQ-TERM-009: anchor the clone picker to the clicked control, use the database glyph for Storage Usage and match Pi’s icon to the summary accents and scale.

## 2026-12-14: Restore Pi’s working spinner

- [REQ-AGENT-056 AC5](agents.md#req-agent-056-pi-terminal-ui-and-session-status): the Code prompt uses Pi’s default animated Braille spinner instead of a static dot.

## 2026-12-14: Align the Dashboard title and refine header accents

- REQ-GITHUB-321 and REQ-STOR-261: match the GitHub icons before both logins and accent the Storage home breadcrumb without recoloring folder names.
- REQ-STOR-264: use the accent-colored MDI server icon for the Storage Usage bucket.
- REQ-GITHUB-323 and REQ-AGENT-278: center CODEFLARE on the code icon and replace the orbiting border with a text-only sweep, leaving the chevron and compact icon stationary.

## 2026-12-14: Share populated workspace dimensions with Code

- REQ-TERM-016 and REQ-AGENT-275: fit single Code sessions to the populated Vibe frame. Keep phones, MultiView and tiled tabs full screen.
- REQ-GITHUB-323, REQ-GITHUB-331 and REQ-GITHUB-334: center the complete phone Dashboard when it fits. Distinguish white labels from gray values and guides.
- REQ-AGENT-278 and REQ-TERM-052: limit the selector accent to its traveling segment and apply the floating surface to repository notices and in-session Storage.

## 2026-12-14: Match Dashboard, Vibe and session switcher typography

- REQ-AGENT-278, REQ-AGENT-322, REQ-GITHUB-323 and REQ-GITHUB-331: share JetBrains Mono, distinguish modes with an uppercase selector and opposite border motion, keep tips on two lines, restore the same border fade on every guide and align browser sizes and separators.
- REQ-SESSION-248, REQ-GITHUB-334 and REQ-TERM-051: match session rows and label spacing in the Dashboard and switcher. Separate consecutive accented sessions without reducing the fourth-row preview.
- REQ-STOR-260: keep the managed upgrade count together below the label.

## 2026-12-14: Keep background graph work off the interactive Pi thread

- REQ-AGENT-023, REQ-AGENT-024, REQ-AGENT-025, REQ-AGENT-091, REQ-AGENT-245, REQ-VAULT-004 and REQ-VAULT-014: Graphify is on demand. Startup, prompt assembly, ordinary tools and repository changes no longer inspect or reconcile graphs. Queries join the Vault and current checkout only for the lifetime of the request.
- REQ-MEM-001, REQ-MEM-009, REQ-MEM-023, REQ-MEM-034, REQ-VAULT-002, REQ-VAULT-003, REQ-VAULT-016 and REQ-STOR-052: only semantic extraction updates the Vault graph. Capture and compaction write Markdown without invoking Graphify. Explicit repository builds commit to that checkout. Readiness marks the workspace for sync, not publication.
- REQ-AGENT-271 and REQ-AGENT-361: Pi 1.10.0 shares its SDK with Pi Web and extensions. Run tool subprocesses and maintenance below interactive priority.

## 2026-12-14: Keep session boundaries visible during shutdown

- [Recent Sessions](github.md#req-github-334-recent-sessions-in-the-vibe-summary) retains the row divider over empty space and the accent through shutdown. The [Dashboard](github.md#req-github-323-responsive-vibe-dashboard-layout) shuffles CODEFLARE at the GitHub Latest heading size.

## 2026-12-14: Isolate Vibe naming and defer Classic clone offers

- [Vibe’s bundled naming extension](agents.md#req-agent-274-stock-pi-chat-controls) no longer receives the first prompt in Code, including after profile restoration.
- Classic Code waits for **Open** before offering [clone handover](agents.md#req-agent-331-resume-a-shared-pi-transcript-after-clone) and protects newer local history from replacement.

## 2026-12-14: Make Dashboard guidance optional and compact the browser rows

- **Show tips on dashboard** now controls the [rotating strip and five guides](agents.md#req-agent-300-dashboard-tip-rotation). Switching it off leaves [New Session](github.md#req-github-331-dashboard-launcher-across-modes) without a Welcome card.
- [Recent Sessions](github.md#req-github-334-recent-sessions-in-the-vibe-summary) says **Scroll to see more** at four or more cards, but adds a keyboard stop only on overflow. [CPU readings](session-lifecycle.md#req-session-248-session-card-summaries) use a common reference, e.g. `18/100%`.
- [GitHub Browser](github.md#req-github-329-repository-browser-row-metadata) opens the clone picker from visibility or size, while GitHub Latest keeps timestamps. [Storage Browser](storage.md#req-stor-264-dashboard-storage-rows-and-bucket-usage) drops subtitles but keeps informational totals; both browsers use [aligned, single-line rows](github.md#req-github-323-responsive-vibe-dashboard-layout).

## 2026-12-14: Give session readings and recovery more room

- [Recent Sessions](github.md#req-github-334-recent-sessions-in-the-vibe-summary) keeps a fourth-row preview with taller cards. [Retry](session-lifecycle.md#req-session-045-shutdown-card-presentation) moves from the header to a full-width footer, separate from Resume.
- [Tips and Welcome](github.md#req-github-331-dashboard-launcher-across-modes) share Dashboard typography. New Session highlights its edge instead of underlining the label.

## 2026-12-14: Align startup, hover and floating surfaces with the Dashboard

- [Dashboard rows](github.md#req-github-323-responsive-vibe-dashboard-layout) use a half-opacity gray hover shade. [Shutdown messages](session-lifecycle.md#req-session-045-shutdown-card-presentation) sit directly on the card.
- [Workspace startup](terminal.md#req-term-050-workspace-startup-display) separates progress and details without a surrounding modal. [Dropdowns and popups](terminal.md#req-term-052-floating-panel-presentation) share the switcher’s 90% backing.

## 2026-12-14: Align session readings with GitHub Latest

- [Session cards](session-lifecycle.md#req-session-248-session-card-summaries) use the same text size as repository names for both metric rows and the same icon size for CPU, MEM and HDD.

## 2026-12-14: Show background work in Vibe

- The [composer badge](agents.md#req-agent-334-vibe-background-agent-activity) shows running and queued background agent counts when foreground activity clears. It does not change whether Pi accepts input or considers the session idle.

## 2026-12-14: Give shutdown messages both metric rows

- On Dashboard and switcher cards, the [shutdown message](session-lifecycle.md#req-session-045-shutdown-card-presentation) replaces both rows without moving the header. [Resource readings](session-lifecycle.md#req-session-243-ordered-lifecycle-presentation-and-read-availability) continue updating in the background and return with [resume details](session-lifecycle.md#req-session-248-session-card-summaries) when the message clears.

## 2026-12-14: Align Dashboard cards and keep saved state visible

- The [Dashboard launcher](github.md#req-github-331-dashboard-launcher-across-modes) stays right of Tips above phone width. The picker sizes independently. Header and cards share a borderless grid, with uppercase section and card titles, including [Storage Usage](storage.md#req-stor-264-dashboard-storage-rows-and-bucket-usage).
- [Recent Sessions](github.md#req-github-334-recent-sessions-in-the-vibe-summary) uses one frame matching the desktop summary stack. With no sessions the summaries share a row. [Presence](terminal.md#req-term-045-local-terminal-presence-presents-active-or-idle) includes the connected Pi Web conversation, not parked history.
- [Transcript sizes](session-lifecycle.md#req-session-248-session-card-summaries) can recover from owner-bound saved metadata and stay visible through shutdown. Missing values stay blank, distinct from zero.
- [Private Input](agents.md#req-agent-333-vibe-private-input-presentation-and-lifetime) waits for status before displaying replayed requests so a completed form cannot flash during reconciliation.

## 2026-12-14: Keep session cards stable through shutdown

- [Recent Sessions](github.md#req-github-334-recent-sessions-in-the-vibe-summary) and the [switcher](terminal.md#req-term-051-session-switcher-cards) highlight running work and show the earliest start first. Remaining sessions follow by recent activity, including restarts still in progress.
- [Card details](session-lifecycle.md#req-session-248-session-card-summaries) show transcript size and resume repository count below resource readings. [Shutdown messages](session-lifecycle.md#req-session-045-shutdown-card-presentation) take their place, with Retry in the header.

## 2026-12-14: Keep Dashboard actions and returning terminals steady

- The [launcher](github.md#req-github-331-dashboard-launcher-across-modes) puts Tips above New Session on phones and to its left on tablets. Rotating messages reserve space. Both GitHub surfaces show the same login without `@`; [Storage Usage](storage.md#req-stor-264-dashboard-storage-rows-and-bucket-usage) uses a lowercase bucket label.
- [Terminal sizing](terminal.md#req-term-016-terminal-pane-reconnect-and-resize-authority) skips delayed refits while parked and publishes the current mobile grid on return without a keyboard tap.

## 2026-12-13: Share one Dashboard and adjust Pi compaction defaults

- Vibe and Code share the [overview](github.md#req-github-323-responsive-vibe-dashboard-layout) and a readable in-session [switcher](terminal.md#req-term-013-multiview-selection-flow). Only Code adds the browsers and full GitHub Latest clone picker; Vibe keeps the Pi shortcut.
- GitHub shows reported repository sizes when available, and [Storage stats](storage.md#req-stor-014-r2-storage-stats-caching) can include bounded folder totals from the existing scan. Unknown values stay blank.
- Both Pi modes use [Smart Compact Auto](agents.md#req-agent-222-pi-smart-compact-defaults), preparing at 70% and becoming eligible for idle compaction at 75%.

## 2026-12-13: Auto-load GitHub repositories and recover unanswered Todo reads

- The [GitHub Browser](github.md#req-github-009-github-repository-list-viewport-and-empty-states) appends pages when the visible unfiltered list reaches its end, even without scrolling. Temporary failures keep the loaded rows available for retry.
- The [Vibe Todo recovery](agents.md#req-agent-317-native-workflow-state-for-vibe-chat) reconnects once after the first unanswered read and uses a new request only after fresh confirmation. If the replacement times out, the popup stays unavailable until dismissed, even if workflow controls recover.

## 2026-12-13: Open workspace images from Vibe Files

- [Open ↗ in Files](agents.md#req-agent-305-side-by-side-files-in-vibe) displays a supported workspace image instead of an origin error. If the browser blocks a new tab, Vibe shows the image in its existing viewer.

## 2026-12-12: Keep manual sync available between cycles

- [Sync now](storage.md#req-stor-015-explicit-sync-trigger-from-ui) becomes available after active syncs settle. A stopped session’s old sync status no longer disables the button.

## 2026-12-12: Cut over to Hermes Memory 0.13.0

- Managed Hermes uses Node’s SQLite and FTS5 with the existing off-thread transcript worker. The current image admits only the matching signed adapter; it does not migrate older stores or promote generated custom messages to user input.

## 2026-12-12: Match Vibe review consent to questionnaires

- [Review consent](agents.md#req-agent-327-vibe-active-questionnaire-input) uses the questionnaire layout in Vibe. Its timeout still cancels without choosing either review action.

## 2026-12-11: Omit the official Claude IDE extension from non-Claude images

- Images that omit `claude-code` no longer download or ship [the official Claude Browser IDE extension](operations.md#req-ops-039-reduced-image-capability-preservation). The Browser IDE and native Pi Chat remain packaged.

## 2026-12-11: Share learned Hermes skills across sessions

- Managed Pi saves [learned skills](memory.md#req-mem-047-owner-wide-hermes-skills) in one private library across a user's sessions and repositories. In the writing session, the agent can find and read new revisions through `capability` without a reload. [Existing resource policy](storage.md#req-stor-057-learned-skill-persistence) governs R2 sync; Exclusive pauses persistence without deleting saved copies.

## 2026-12-11: Keep the Vibe composer outline continuous

- The [Vibe prompt accent](agents.md#req-agent-288-codeflare-chat-theme) paints over the attachment button’s border without moving the button.

## 2026-12-11: Restore managed force pushes

- [Advanced Pi managed pushes](agents.md#req-agent-330-git-handover-for-advanced-pi-sessions) support explicitly requested `--force` branch rewrites without a separate approval or caller-supplied lease. Transcript publication checks still apply.

## 2026-12-11: Publish enabled transcript handovers automatically

- [Managed Pi handover](agents.md#req-agent-330-git-handover-for-advanced-pi-sessions) includes the eligible transcript on every authorized push when enabled for the repository, without a second upload prompt. One-time inclusion with handover disabled and consent to replace a local transcript are unchanged.

## 2026-12-10: Refine live Vibe questionnaires and Events

- [Live questionnaires](agents.md#req-agent-327-vibe-active-questionnaire-input) emphasize the question, distinguish choices, and place the timer on the left. Custom answers retain read-only choices, and [answered choice cards](agents.md#req-agent-297-readable-chat-overlays) disappear immediately.
- [Events and Live Events](agents.md#req-agent-326-vibe-history-and-events-spacing) keep their left inset when expanded.

## 2026-12-10: Limit the Cloudflare account list to Connect and selection

- The optional [account list](setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) limits connection, reauthorization, and account selection. Cloudflare API execution follows the OAuth grant, not the list. This supersedes the earlier request-time restriction.

## 2026-12-09: Cloudflare Connect feedback and mobile clone notices

- [Cloudflare Connect](agents.md#req-agent-239-cloudflare-oauth-recovery-preserves-saved-authorization) explains failures to the returning user, with dismissible feedback and retry in the app and Guided Setup.
- The [clone notice](github.md#req-github-320-nonblocking-terminal-repository-restore-notice) stays below the mobile Vibe Chat header and remains mounted when switching between Chat and Code. Compact Chat keeps its height when it and the active notice both fit.

## 2026-12-09: Publish workspace graphs once ready to open

- Vibe, Code, and Browser IDE [queue graph publication as soon as they can be opened](memory.md#req-mem-034-background-graph-publication-when-ready-to-open). No click is needed. The Host publishes existing graphs in the background without rebuilding them.

## 2026-12-09: Explain rejected Cloudflare OAuth scopes

- [Cloudflare Connect](agents.md#req-agent-239-cloudflare-oauth-recovery-preserves-saved-authorization) shows scope configuration guidance without clearing an existing connection or reflecting raw provider details.

## 2026-12-09: Hand over the active Pi conversation with Git

- Advanced Pi [session handover](agents.md#req-agent-330-git-handover-for-advanced-pi-sessions) saves a repository's publication preference and ships one stock-trimmed transcript. Ship asks on the first GitHub push without a saved decision, even without a PR. A successful new clone [offers the correct conversation](agents.md#req-agent-331-resume-a-shared-pi-transcript-after-clone) in Vibe and Code; only an explicit Yes can resume or replace local history.

## 2026-12-09: Limit managed Cloudflare OAuth to approved accounts

- An optional [account restriction](setup.md#req-setup-031-restrict-managed-cloudflare-oauth-accounts) filters Connect and account choice and enforces the active allowlist before managed API access, including for previously authorized grants.

## 2026-12-08: Vibe resume and scrolling menus

- [Chat startup](agents.md#req-agent-283-initial-chat-service-recovery) tolerates transient cold health failures without prematurely restarting its services.
- An open [history menu](agents.md#req-agent-329-vibe-history-menu-usability) closes when its trigger scrolls out of the transcript, keeping the composer clear.
- Expanded [Events and Live Events headers](agents.md#req-agent-325-vibe-activity-visibility) are opaque so scrolling details cannot show through them.

## 2026-12-08: Vibe and Profile menu polish

- Vibe [attachment labels](agents.md#req-agent-322-vibe-text-size) use 14 CSS px, [history menus](agents.md#req-agent-329-vibe-history-menu-usability) open above their buttons with opaque backgrounds, and the [workspace Profile sheet](authentication.md#req-auth-028-workspace-profile-sheet-dismissal) closes on outside taps without activating underlying controls.

## 2026-12-08: Vibe history menus and saved questionnaire spacing

- [Prompt and saved questionnaire menus](agents.md#req-agent-329-vibe-history-menu-usability) open inside the visible viewport instead of toward the outside edge.
- With Events hidden, [saved questionnaires and adjacent agent replies](agents.md#req-agent-321-vibe-transcript-speaker-presentation) have the same 8 px gap as prompt-to-reply transitions.

## 2026-12-08: Vibe failure diagnostics

- [Vibe proxy and browser failure diagnostics](agents.md#req-agent-328-vibe-failure-diagnostics) make navigation failures traceable in Cloudflare logs without changing notifications.

## 2026-12-08: Vibe speaker spacing and questionnaire input

- [Ordinary speaker transitions](agents.md#req-agent-321-vibe-transcript-speaker-presentation) retain the same 8 px gap in both directions when intervening Events or system rows are hidden.
- [Active questionnaire inputs](agents.md#req-agent-327-vibe-active-questionnaire-input) are opaque in Vibe. Long questions scroll separately when height is limited, keeping the answer field and actions usable.

## 2026-12-08: Vibe activity visibility and managed update checks

- [Vibe Events and Notifications](agents.md#req-agent-325-vibe-activity-visibility) start hidden and collapsed respectively, and the Events toggle has a thin left separator. Collapsed Events headers fit their content; expanded headers use the same style at full width without changing the details.
- [Vibe history spacing](agents.md#req-agent-326-vibe-history-and-events-spacing) gives visible Events equal outer gaps and separates consecutive user-side rows by 3 px without a divider when Events are hidden. Single-line messages and saved questionnaire text are vertically centered in their rows.
- [Managed Impeccable](agents.md#req-agent-181-design-specialist-compatibility) skips automatic update checks and notices. The reviewed engine and normal design commands are unchanged.

## 2026-12-08: Saved questionnaire menu

- [Saved Vibe questionnaire summaries](agents.md#req-agent-324-vibe-saved-questionnaire-presentation) align their overflow menus with user prompts at the lower left, clear of the answer text.

## 2026-12-07: Vibe chat refinement

- [Vibe messages](agents.md#req-agent-321-vibe-transcript-speaker-presentation) give user prompts a separate menu gutter, keep the ordinary agent reply edge neutral, and scroll without a visible scrollbar. [Typography](agents.md#req-agent-322-vibe-text-size) keeps the conversation prominent and makes events and notices quieter. The [composer hint](agents.md#req-agent-314-chat-composer-branding) names the stock shortcuts.
- [Saved questionnaire summaries](agents.md#req-agent-324-vibe-saved-questionnaire-presentation) use the user tint, right accent, and alignment without changing their format or stored results.
- The [running-tool label](agents.md#req-agent-322-vibe-text-size) uses 12 px text without changing the badge’s position or height.

## 2026-12-07: Smart Compact repair budget

- [Managed Smart Compact](agents.md#req-agent-222-pi-smart-compact-defaults) advances to 10.9.0 with up to two verification repair calls reserved within the four-call automatic cap, without displacing required synthesis. [Shadow Pins](operations.md#req-ops-025-pi-preseed-bump-artifact-coherence) fails incompatible Smart Compact candidates before publication.

## 2026-12-06: GitHub OAuth App renewal

- [Connect GitHub](github.md#req-github-001-github-token-capture-and-storage) preserves OAuth App refresh tokens when issued and renews expiring grants without turning legacy non-expiring tokens into renewable grants.
- [Direct sign-in](authentication.md#req-auth-002-saas-mode-uses-direct-github-oauth) can refresh a rejected sign-in token once to reverify the identity and email, without storing the sign-in grant or changing the Codeflare session lifetime.

## 2026-12-05: Session memory recovery

- [Confirmed unexpected exit](session-lifecycle.md#req-session-046-memory-recovery-after-an-unexpected-exit) before Hermes consolidation finishes retains the session as **Memory consolidation failed**. [Retry](session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) requires retained storage and a pinned snapshot or confirmed final save. For retained but unconfirmed memory, Retry directs the user to Resume.

## 2026-12-05: Local Pi review triage

- [Local review](agents.md#req-agent-170-joint-review-and-ci-triage) posts structured triage in Code and Vibe and hands only accepted fixes to a separate turn. Markdown formatting no longer controls FIX.

## 2026-12-05: Vibe and Vault reliability

- [Vibe](agents.md#req-agent-319-embedded-chat-skips-background-terminal-reads) skips workspace-deletion lookups, and failed [Stop generation](agents.md#req-agent-318-chat-stop-failure-diagnostics) reports bounded diagnostics.
- [Vault sync](vault.md#req-vault-015-vault-idb-lifecycle-and-listing-filters) excludes agent memory and avoids repeated [metadata-only pulls](vault.md#req-vault-025-silverbullet-native-service-worker-runtime-graft); [extraction evidence](vault.md#req-vault-038-bounded-pi-vault-extraction-evidence) is delivered in bounded pages.

## 2026-12-05: Vibe workflow controls and docs-only CI

- [Vibe Loop and Goal controls](agents.md#req-agent-316-vibe-loop-and-goal-composer-controls) use confirmed Pi state from the active Chat and run its existing commands. Inactive icons dim like Reasoning; active icons stay neutral on an accent-tinted button. Goal can prefill an empty composer without sending a message. The footer keeps context usage without cumulative token totals.
- An allowlisted Markdown-only update into `develop` can skip work only after [PR Checks, Fuzz, and CodeQL](operations.md#req-ops-177-verified-docs-only-pr-updates) all passed normally for the exact prior head, PR and base. Each current workflow decides independently and runs normally if it cannot verify that proof. [Pi Review](agents.md#req-agent-080-unified-pi-pr-boundary-launch-plan) omits monitoring only when it verifies all three completed skip decisions. No deployment receipt is issued for the skipped head; promotion and required checks on `main` are unchanged.

## 2026-12-04: Workspace switch and opening feedback

- [Workspace switch labels](agents.md#req-agent-312-workspace-switch-shade) are three times larger on desktop and scale down on narrow screens. Ordinary session opening omits the shade and redundant preparation messages.

## 2026-12-04: Enterprise privacy and idle dashboard traffic

- Enterprise uses [local avatars](authentication.md#req-auth-017-gravatar-integration) rather than sending an email hash to Gravatar. [Storage stats](storage.md#req-stor-056-background-statistics-preserve-the-file-listing) load on demand instead of polling an idle dashboard.

## 2026-12-04: GitHub Setup credential reads

- Reading legacy [GitHub Setup secrets](security.md#req-sec-006-transparent-kv-encryption-migration) no longer rewrites them. [GitHub Connect](github.md#req-github-318-runtime-selection-of-the-setup-github-provider) can use deployment fallback when a successfully read record has an unusable secret; a rejected KV read still stops resolution.

## 2026-12-04: Smart Compact package rollback

- [Managed Smart Compact](agents.md#req-agent-222-pi-smart-compact-defaults) returns to 10.8.1 with the startup profile unchanged. [Bump Shadow Pins](operations.md#req-ops-025-pi-preseed-bump-artifact-coherence) skips 10.9.0, not later releases.

## 2026-12-04: Custom integration scopes

- [Administration](setup.md#req-setup-030-custom-integration-oauth-scopes) can replace the default tiers separately for Cloudflare and GitHub OAuth App. Connect skips tier selection when an override is enabled.

## 2026-12-04: Cloudflare Workers OAuth permission

- [Cloudflare Connect](agents.md#req-agent-064-connect-to-cloudflare-via-oauth) requests Workers Admin instead of Workers Scripts Write in all three tiers. Register the new scope before rollout; existing grants do not gain it automatically.

## 2026-12-04: Empty Vibe command feedback

- [Empty Vibe](agents.md#req-agent-310-empty-vibe-picker-sizing) expands for slash suggestions and notifications so they do not crowd the composer or footer. It compacts again after dismissal if no other content needs the space.

## 2026-12-04: Vibe and Code switch feedback

- [Switching between Vibe and Code](agents.md#req-agent-312-workspace-switch-shade) shows a centered loading message on a dimmed workspace while keeping [header navigation](agents.md#req-agent-278-narrow-workspace-header-fallback) available. The shade blocks keyboard access to covered terminal tabs and clears on reveal or failure.
- [Cancel switch](agents.md#req-agent-280-attachment-gated-workspace-reveal) is no longer offered in the browser; API cancellation is unchanged.

## 2026-12-04: Independent deploy credentials

- [Cloudflare credential saves](agents.md#req-agent-235-cloudflare-oauth-storage-and-exchange-compatibility) no longer overwrite a concurrent GitHub reconnect. [Pre-cutover GitHub connections](github.md#req-github-001-github-token-capture-and-storage) require one reconnect or PAT re-entry; existing Cloudflare grants remain usable on the supported upgrade path.

## 2026-12-04: Deploy receipt lookup recovery

- [Deploy verification](operations.md#req-ops-029-automatic-manual-deploy-verification-reuse) verifies the exact required summary job directly when GitHub’s jobs list returns a gateway error.

## 2026-12-04: Faster startup discovery and Resume

- [Vibe startup](agents.md#req-agent-275-classic-pi-chat-startup) overlaps project and workspace discovery before loading the selected conversation.
- [Hermes Resume](memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown) skips a duplicate inventory for saved stores with a consolidation baseline.

## 2026-12-03: Best-effort repository restore

- [Resume](github.md#req-github-016-tracked-repository-restoration) fetches available branches and recovers a usable checkout when a saved branch or tag cannot be checked out.

## 2026-12-03: Goal reminder notices

- [Automatic Goal reminders](agents.md#req-agent-299-silent-goal-reminders) show the same notice in Vibe, Code’s terminal, and other Pi clients that support notifications. The Goal prompt stays hidden.

## 2026-12-03: Deployment asset checkout and Pi Review

- [Local Pi Review](agents.md#req-agent-036-pr-boundary-review-trigger-conditions) recognizes the supported Bash PR-creation pipeline when its receipt matches the verified PR revision.

- [Deployment asset builds](operations.md#req-ops-001-deploy-workflow-trigger-and-pre-deploy-pipeline) start from the workflow run’s own commit. Automatic builds reject a tested SHA outside local `main` history; manual builds keep their verified dispatch SHA.

## 2026-12-02: Startup presentation and Vibe picker space

- [Shared startup progress](terminal.md#req-term-049-shared-workspace-startup-progress) uses surface-specific labels and green frozen timers. The [workspace startup display](terminal.md#req-term-050-workspace-startup-display) caps email at 26 characters and uses Open without a duplicate readiness subtitle.
- Code and Vibe keep [all five startup rows](terminal.md#req-term-050-workspace-startup-display) visible through Open. Fast starts show no duration for the last row ([Code](terminal.md#req-term-050-workspace-startup-display), [Vibe](terminal.md#req-term-049-shared-workspace-startup-progress)).
- [Empty Vibe](agents.md#req-agent-310-empty-vibe-picker-sizing) expands while a picker is open, without reloading the chat.
- [Pi review delivery](agents.md#req-agent-036-pr-boundary-review-trigger-conditions) recognizes verified pull request creation through `gh api`.
- A confirmed [Vibe dialog close](terminal.md#req-term-028-notification-reconnect-reconciliation-and-cancellation) clears already-pending input alerts even if the browser disconnects before receiving the receipt. An incomplete detached reply times out without clearing alerts.
- Browser IDE adds attachment paths for the live [Code terminal](browser-ide.md#req-ide-065-attach-ide-to-the-running-code-terminal) or [Vibe conversation](browser-ide.md#req-ide-066-attach-ide-to-the-running-vibe-conversation); native attachment acceptance is pending. Dedicated VS Code and the explicit Session Agent profile still launch independent Pi.

## 2026-12-01: Vibe Sessions feedback and status bars

- [Sessions](agents.md#req-agent-296-vibe-sessions-sidebar-preference) expands empty Chat to normal height. The sidebar footer [shows conversation changes](agents.md#req-agent-308-vibe-conversation-switch-feedback) while the existing status observer checks for the destination.
- The main Vibe status bar adds [current-year copyright](agents.md#req-agent-309-vibe-status-bar-copyright) without changing the token and context display.

## 2026-12-01: Goal blocks on attempts, not elapsed time

- [Goal continuation](agents.md#req-agent-294-managed-goal-continuation-safety) has a three-minute minimum interval and blocks after five consecutive stalled automatic attempts. The full delay starts when Pi settles. Submitted user input or verified progress resets the streak; elapsed time alone never blocks Goal.

## 2026-12-01: Vibe Advisor picker

- [/advisor](agents.md#req-agent-306-advisor-configuration-in-vibe) uses stock Vibe dialogs with paged model selection and transactional cancel. Incompatible Advisor bumps fail [Shadow Pins qualification](agents.md#req-agent-307-advisor-release-qualification) before publication.

## 2026-12-01: Persist Advisor settings across container restores

- [Home sync](storage.md#req-stor-263-advisor-settings-persistence) includes the default RPIV Advisor settings file under either policy without admitting the rest of its configuration directory.

## 2026-12-01: Pi Code startup continuity

- [Terminal start](terminal.md#req-term-043-visible-terminal-readiness-gating) preserves completed step timings when its view remounts. A [managed Classic Pi Code start](session-lifecycle.md#req-session-015-container-port-readiness-gating-with-pre-warm-pre-condition) waits for its native writer without delaying terminal attachment. Timestamped question receipts allow a bounded answer window, and [tiled Code](terminal.md#req-term-046-visible-terminal-startup-connection) keeps progress visible until the primary terminal connects.

## 2026-12-01: Lower-cost Pi Code status updates

- The [Code terminal](agents.md#req-agent-056-pi-local-statusline-footer) uses a static working dot with valid Open TUI configuration, and standalone footer draws that render context share one fresh usage reading. Successful [startup preference updates](agents.md#req-agent-221-pi-startup-presentation-preferences) enable both the context percentage and bar, including after restore.

## 2026-12-01: Pi terminal status and title

- The [repository footer](agents.md#req-agent-267-repository-only-pi-session-status) refreshes after tools and checks for external branch changes every 15 seconds without republishing unchanged labels.
- The [startup header](agents.md#req-agent-221-pi-startup-presentation-preferences) shows `CODEFLARE` in the border and `CDFLR` in the existing block-art style.

## 2026-12-01: Code Mode startup header

- [Code Mode](agents.md#req-agent-221-pi-startup-presentation-preferences) hides model and resource inventories by default. Active Open TUI uses the `CDFRL` title without changing model cycling or resource loading.

## 2026-11-30: Managed Hermes settings

- Advanced Pi startup regenerates [Hermes settings](memory.md#req-mem-040-native-memory-consolidation-startup-defaults) from managed policy. Custom Hermes overrides no longer apply; unrelated Pi preferences are unchanged. Both sync policies keep the generated Hermes config local.

## 2026-11-30: Vibe Files and Graphify notices

- On wide Vibe workspaces, the [Files pane](agents.md#req-agent-305-side-by-side-files-in-vibe) opens beside Chat with Pi Web’s stock chevron. It starts closed unless the browser has saved a choice.
- [Stale Graphify prompts](agents.md#req-agent-025-post-clone-graph-triage) use a short warning and refresh question while keeping all three choices.
- [Loop waiting notices](agents.md#req-agent-302-todo-loop-review-waits) show `loop: waiting:` followed by the reason.

## 2026-11-30: Compact Vibe Dashboard

- The [Vibe Dashboard](github.md#req-github-334-recent-sessions-in-the-vibe-summary) centers a content-sized summary on desktop and tablet. Recent Sessions grows to three cards and a preview of the fourth, then scrolls.

## 2026-11-30: Pi workspace mode after a policy change

- [Enterprise Pi sessions](agents.md#req-agent-303-session-surfaces-after-enterprise-pi-policy-changes) resumed in Code under the current policy stay in Code after reload without changing their saved Vibe preference.

## 2026-11-30: Shutdown recovery and browser refinements

- [Hermes Stop](session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) uses a bounded best-effort final save and can consolidate from validated R2 memory when Pi exit or the final save is unconfirmed. [Recovery cards](session-lifecycle.md#req-session-045-shutdown-card-presentation) identify a missing or unusable Pi default model.
- [Pi surface observation](agents.md#req-agent-273-pi-handoff-continuity) polls less frequently while settled, pauses while hidden, and stays fast during a handoff.
- [Storage folder paths](storage.md#req-stor-016-file-browser-presentation-and-traversal-safety) scroll to the end after a short delay when they overflow.

## 2026-11-30: Hermes shutdown recovery

- [Shutdown cards](session-lifecycle.md#req-session-045-shutdown-card-presentation) sample active consolidation and teardown more frequently. A stopped failed session offers explicit Delete without consolidation, leaving saved memory subject to normal retention.
- [Hermes shutdown](memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown) reports failed merge stages without exposing memory or credentials.

## 2026-11-30: Smart Compact local memory

- [Smart Compact](agents.md#req-agent-222-pi-smart-compact-defaults) makes local project recall, save, and history tools discoverable without allowing the agent to trigger compaction. The local memory database does not sync between containers.

## 2026-11-30: Pi memory, compaction, and Goal delivery

- [Hermes](memory.md#req-mem-035-durable-pi-facts-with-disposable-local-search) uses the same session memory in Classic and managed Pi Web conversations.
- [Smart Compact](agents.md#req-agent-223-pi-smart-compact-settings-preservation) starts each restored container with the managed profile and leaves unrelated settings alone.
- [Goal](agents.md#req-agent-299-silent-goal-reminders) starts and resumes without posting its internal prompt to chat.

## 2026-11-29: Corporate GitHub sign-in

- [Dashboard Connect](github.md#req-github-336-dashboard-corporate-github-sign-in) can open a configured corporate GitHub sign-in page in a new tab before starting the existing authorization flow.
- The [connected GitHub plug](github.md#req-github-336-dashboard-corporate-github-sign-in) opens configured sign-in without disconnecting; Disconnect is a separate action.

## 2026-11-29: Storage Browser resilience

- [Storage Browser](storage.md#req-stor-056-background-statistics-preserve-the-file-listing) keeps the current folder visible when background statistics fail.

## 2026-11-29: Vibe readability and quiet Goal reminders

- [Vibe model selection](models-and-routing.md#req-enterprise-324-vibe-gateway-route-names) shows configured Gateway names without changing routing IDs.
- [Goal reminders](agents.md#req-agent-299-silent-goal-reminders) wake the agent without posting to chat. Cancelled reminders do not invoke a model.
- [Custom questionnaire answers](agents.md#req-agent-297-readable-chat-overlays) stay readable over chat, and [user bubbles](agents.md#req-agent-298-stable-user-messages-during-tool-updates) keep their text layout when tool updates arrive.

## 2026-11-29: Session menu and Profile alignment

- [New Session in Vibe](agents.md#req-agent-279-direct-vibe-session-launch) starts Pi Chat directly from the session menu. If Start cannot be confirmed, Vibe warns without retrying or creating another session. Code keeps the agent picker.
- The [Operators and Usage rows](operators.md#req-operator-040-owned-activity-control-presentation) align in Profile.
- [GitHub Details in Vibe](github.md#req-github-335-quiet-vibe-github-details-refresh) keeps the last loaded data visible while refreshing in the background.

## 2026-11-28: Readable Chat menus

- [Floating Chat controls](agents.md#req-agent-297-readable-chat-overlays) use 20% transparency without changing the translucent conversation background.

## 2026-11-28: Isolated R2 restore failures

- [Workspace restore](storage.md#req-stor-262-isolated-unreadable-r2-objects) bounds an unreadable ordinary object’s GET and reports it unavailable. A rebuilt local file may repair only the remote version that failed restore; a missing copy never deletes it.

## 2026-11-28: Final shutdown status

- [Session cards](session-lifecycle.md#req-session-045-shutdown-card-presentation) show **Shutting down** during final teardown, until Stop settles or Delete removes the card.

## 2026-11-28: Managed extension startup cache

- [Image warming](agents.md#req-agent-210-managed-extension-startup-preparation) uses the shipped Pi launcher where installed and verifies cache reuse for the admitted Hermes import.

## 2026-11-28: Shorter Todo Loop command

- [`/loop`](agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions) controls the same Todo Loop as `/todoloop`. New sessions still start paused.

## 2026-11-28: Bulk package and Vibe updates

- Interactive Pi 1.7.0 and Smart Compact 10.9.0 replace the prior pair. [Codex prompt caching](agents.md#req-agent-238-native-codex-prompt-prefix-compatibility) now uses the upstream fix without the temporary patch.
- [Vibe attachments](agents.md#req-agent-274-stock-pi-chat-controls) share a 50 MB decoded limit across workspace saves and inline images. [Open Chat](agents.md#req-agent-277-retained-chat-on-dashboard-return) stays steady through an isolated transient status failure.
- [Shadow Pins](operations.md#req-ops-020-shadow-pin-version-bump-automation) defers [unqualified SilverBullet major upgrades](operations.md#req-ops-032-silverbullet-coupled-release-automation) and unreviewed Impeccable skill/engine pairs without changing their installed pins.

## 2026-11-28: Pi terminal copy and links

- [Pi defaults to Regular](terminal.md#req-term-040-stable-herdr-pane-scrollback) unless a renderer is saved. In Classic Pi Fullscreen, dragging [copies the displayed text](terminal.md#req-term-032-herdr-clipboard-compatibility-boundary).
- [Plain-text terminal links](terminal.md#req-term-042-browser-terminal-link-activation) leave unmatched prose wrappers out of the browser destination.

## 2026-11-28: Vibe navigation and startup

- The [Sessions sidebar](agents.md#req-agent-296-vibe-sessions-sidebar-preference) starts closed unless the browser has a saved panel preference.
- The [Codeflare theme](agents.md#req-agent-288-codeflare-chat-theme) restores syntax colors in Files’ Highlighted preview without changing the translucent background.
- Vibe always exposes [Chat and Files](agents.md#req-agent-289-embedded-chat-chrome) without the stock menu. [MultiView](terminal.md#req-term-012-multiview-virtual-session-workspace) remains available in Code only.
- The [Vibe startup screen](agents.md#req-agent-275-classic-pi-chat-startup) waits for Open, even when document preload finishes while the browser is away; recovery stays in the same conversation, with up to two retries for a failed writer start and up to two for each separate frame outage. During a switch, [Code stays visible until Vibe is ready](agents.md#req-agent-280-attachment-gated-workspace-reveal), except for a native startup question or exhausted frame retries after confirmed writer transfer. An unconfirmed startup switch waits for fresh Host status before retrying.

## 2026-11-28: Graceful shutdown and repository recovery

- For eligible sessions, idle timeout requests the same [graceful Stop](session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) as the Stop button, including Hermes consolidation. A [verified no-op](memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown) does not need a model; a missing snapshot disables Retry without disabling Resume.

- [Optional GitHub counts](github.md#req-github-324-dashboard-repository-loading-during-github-token-renewal) do not start credential renewal; repository listing retains its request-bound refresh and transient-error recovery.

- If a [Chat conversation change](agents.md#req-agent-286-classic-chat-conversation-selection) cannot prepare the next transcript after releasing the current writer, Chat tells you to stop and reopen the session instead of offering an unusable retry.

- [Delete](session-lifecycle.md#req-session-006-user-can-start-stop-restart-and-delete-sessions) can finish after a concurrent Stop confirms the same session generation. If a restart wins before deletion, Delete reports a conflict and leaves the replacement intact.

## 2026-11-27: Chat chrome and Dashboard recovery

- [Recent Sessions](github.md#req-github-334-recent-sessions-in-the-vibe-summary) gets up to three full cards and a partial fourth in the scrolling Vibe summary.
- [Tablet Chat](agents.md#req-agent-292-tablet-chat-keyboard-fit) fits more history above the keyboard, and the [focused prompt outline](agents.md#req-agent-288-codeflare-chat-theme) follows the Codeflare accent. Invalid empty-Chat measurements do not collapse the composer.

- On phones, [the Codeflare header stays at the top](agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) and [Chat refits after a viewport change or return](agents.md#req-agent-287-empty-and-restored-vibe-layout).
- [Embedded Chat trims redundant controls and empty titles](agents.md#req-agent-289-embedded-chat-chrome), keeps navigation for unpinned Chat or Files, and [hides redundant mobile workspace context](agents.md#req-agent-290-embedded-mobile-workspace-context).
- On phones, tapping [**Open** for a new, empty Chat](agents.md#req-agent-291-mobile-focus-on-new-chat-open) focuses its prompt so the keyboard can open immediately.
- [Vibe GitHub Details](github.md#req-github-327-vibe-repository-shortcuts) keeps the confirmed empty message on return and shows a two-line connection message while [automatically retrying a transient initial-list failure](github.md#req-github-332-vibe-repository-list-recovery).
- In the [VS Code workspace](browser-ide.md#req-ide-048-default-workspace-and-dashboard-owned-vs-code-sessions), **New Session** starts Pi directly when Pi is allowed.
- Advanced mode [VS Code session cards](browser-ide.md#req-ide-064-vs-code-dashboard-card-presentation) show Vault before the status dot and menu, with a mouse-hover highlight and long titles truncated. [Click an available control to request preparation or an armed control to open Vault in a new tab when no other card is preparing](vault.md#req-vault-037-vault-on-vs-code-dashboard-cards).
- [Long Profile emails](authentication.md#req-auth-016-header-user-dropdown) ellipsize at 90% of the viewport without widening the action panel.
- On desktop and tablet, the [Vibe drawer](github.md#req-github-331-vibe-drawer-motion) opens and closes without moving New Session vertically. An [unusable GitHub connection](github.md#req-github-002-github-panel-and-repository-listing) does not restart Codeflare sign-in.

## 2026-11-27: Pi Chat conversation history and Todo Loop

- [Classic Pi Chat](agents.md#req-agent-286-classic-chat-conversation-selection) can create and select conversations in one workspace. Code opens the active conversation. After confirmed final persistence, [Resume](session-lifecycle.md#req-session-044-managed-pi-transcript-persistence-on-stop) reopens the exact conversation and branch when retained.
- [Standalone Classic Pi](agents.md#req-agent-211-classic-agent-transcript-resume) remembers eligible native forks selected with `/resume`. A saved transcript already missing at launch validation is reported unavailable.
- [Pi transcript retention](storage.md#req-stor-012-main-session-transcript-cleanup) keeps up to thirty main transcripts.
- [Todo Loop](agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions) starts paused until `/todoloop resume`.
- [Chat’s Codeflare theme](agents.md#req-agent-288-codeflare-chat-theme) is selected and active on first open, including a one-time return to the default for browsers with a saved theme. Later theme choices in that browser survive reloads.

## 2026-11-27: Repository shortcuts and local review recovery

- [Vibe repository shortcuts](github.md#req-github-327-vibe-repository-shortcuts) show short names with owner-qualified tooltips and accessible labels. The age pill highlights on hover and shows a keyboard focus outline.
- [Vibe clones](github.md#req-github-330-workspace-mode-clone-destinations) offer only Pi destinations and open new sessions directly in Chat at their session URL. Code retains its enabled agents, and [saved retries](github.md#req-github-322-clone-launch-recovery) retain their original surface across modes.
- [Codeflare Graphite](agents.md#req-agent-288-codeflare-chat-theme) lets the workspace gradient show through and distinguishes user messages from agent replies. New workspaces use a cyan accent unless you saved another color.
- [Two already-open Chats](agents.md#req-agent-277-retained-chat-on-dashboard-return) stay loaded when you switch between their running sessions.
- The [Profile menu](authentication.md#req-auth-016-header-user-dropdown) shows the full account email above the action panel without widening it.
- [Local Pi review](agents.md#req-agent-121-checked-out-branch-boundary-synchronization) reports failed verification and preserves exact-head CI when recovering an undelivered review. [Blocked FIX](agents.md#req-agent-244-exact-round-review-completion) reports why it could not continue.

## 2026-11-26: Chat startup and Dashboard refinements

- [Loading Chat](terminal.md#req-term-049-shared-workspace-startup-progress) keeps its label and final duration when Open appears.
- [Open Vibe Chat](agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) centers the existing session header directly above the same-width outer Chat frame. Both use the full available width on phones.
- [Vibe GitHub Details](github.md#req-github-321-vibe-dashboard-browser-disclosure) links the account profile and, when owned counts are unavailable, offers up to three [recently updated repo shortcuts](github.md#req-github-327-vibe-repository-shortcuts) with an age control for cloning into a session. A confirmed empty list uses a two-line notice.
- The shared [Clone picker](github.md#req-github-328-clone-picker-focus-and-dismissal) keeps keyboard focus inside and offers Close during startup. [Retry Start](github.md#req-github-322-clone-launch-recovery) reuses the saved session after reopening the picker and waits for an active Stop to be confirmed.
- [Chat slash commands](agents.md#req-agent-285-scoped-slash-commands-in-pi-chat) run in the active conversation without allowing a second writer. Successful commands refresh the idle timer; `/tree` does not.
- [Clone recovery](github.md#req-github-322-clone-launch-recovery) clears once the saved session is running or deleted. A superseded Stop cannot block [stopping its replacement](session-lifecycle.md#req-session-041-stop-recovery-controls-and-local-attempt-fencing).
- [Stock Chat](agents.md#req-agent-282-stock-pi-chat-navigation-and-footer-defaults) hides SYSTEM transcript rows without changing saved history.
- [Background extraction](memory.md#req-mem-045-hide-background-extraction-requests) keeps launch payloads out of the visible conversation without changing model delivery.
- [GitHub and Storage](github.md#req-github-010-mobile-github-and-storage-face-switching) flip only on mobile. [New Session padding](github.md#req-github-323-responsive-vibe-dashboard-layout) is half the button height in both modes.

## 2026-11-26: Chat startup with restored profiles

- [Pi Chat](agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) dismisses the exact restored bundled Workflows registration instead of failing startup. Git and worktree controls remain unavailable in Chat.

- The [Vibe drawer](github.md#req-github-321-vibe-dashboard-browser-disclosure) uses transparent double chevrons with vertical motion on mobile and horizontal motion on wider screens. Reduced motion disables the bounce.

- The [resume notice](github.md#req-github-326-repository-names-in-resume-notices) lists available restore-target names and falls back to the session name when unavailable.

## 2026-11-26: Restore managed Goal alongside Todo Loop

- **Release:** [Managed Goal](agents.md#req-agent-293-managed-goal-alongside-todo-loop) restores `/goal` in both Pi modes alongside managed `/todoloop`, which starts paused. Goal has a compact footer and bounded automatic continuation. Goal cannot take over an active Plan.
- **Follow-up:** [Goal startup](agents.md#req-agent-293-managed-goal-alongside-todo-loop) preserves valid intervals above five minutes; [stall expiry](agents.md#req-agent-294-managed-goal-continuation-safety) aborts only matching in-flight Goal work, and the blocker requires runtime-verified attempts. [Plan](agents.md#req-agent-158-bounded-initial-pi-tool-exposure) excludes Goal tools and falls back to bootstrap tools if its restored policy is missing or malformed.

## 2026-11-25: Vibe and Code workspace modes

- [Workspace modes](agents.md#req-agent-276-vibe-and-code-workspace-preference) persist the surface choice. [Chat preload](agents.md#req-agent-275-classic-pi-chat-startup) and [warm return](agents.md#req-agent-277-retained-chat-on-dashboard-return) reveal the already-mounted surface.
- [Direct Vibe launch](agents.md#req-agent-279-direct-vibe-session-launch) prevents repeat Dashboard launches until the pending Start settles or is stopped.
- The [Vibe drawer](github.md#req-github-321-vibe-dashboard-browser-disclosure) keeps browsers behind one control and shows account-owned repository counts when GitHub supplies them, including for App connections. [Repository loading](github.md#req-github-324-dashboard-repository-loading-during-github-token-renewal) can continue after a concurrent counts request is canceled.
- The [mode dropdown](agents.md#req-agent-278-narrow-workspace-header-fallback) marks the current choice and closes when the new mode activates. Profile is icon-only, with the email at the top of its menu.
- [Profile actions](authentication.md#req-auth-016-header-user-dropdown) remain reachable by scrolling on short screens. The menu opens as a bottom sheet when there is too little room below the Profile icon.
- On desktop and tablet, the [Vibe drawer grip](github.md#req-github-321-vibe-dashboard-browser-disclosure) alone protrudes from the outer edge. On phones, [a white breathing chevron and edge pulls](github.md#req-github-325-mobile-vibe-browser-disclosure-gestures) toggle the drawer.
- The open [browser split](github.md#req-github-012-responsive-github-and-storage-panel-allocation) sizes GitHub and Storage to their content. The [mobile flip](github.md#req-github-323-responsive-vibe-dashboard-layout) moves focus to the newly visible panel.
- The [session menu](agents.md#req-agent-276-vibe-and-code-workspace-preference) keeps lifecycle actions but leaves mode choice to the header. [Handoffs](agents.md#req-agent-280-attachment-gated-workspace-reveal) prepare the destination before revealing it. Switching to tiled Code keeps the prepared terminal connection open through reveal.
- [Stock Chat](agents.md#req-agent-274-stock-pi-chat-controls) defaults to Pi Web Classic without overriding saved themes. [Chat navigation and footer](agents.md#req-agent-282-stock-pi-chat-navigation-and-footer-defaults) default to Chat and Files in a fresh browser and hide the USD cost.
- [Loading Chat](terminal.md#req-term-049-shared-workspace-startup-progress) uses the standard elapsed timer and respects reduced motion. Its label and icon use the theme accent until Ready to open, then switch to success styling.
- [Mode switches](agents.md#req-agent-273-pi-handoff-continuity) animate the destination label without extra visible status text. The Code agent picker no longer offers separate Pi surface buttons.
- Chat stays mounted across [Usage visits](agents.md#req-agent-277-retained-chat-on-dashboard-return) and fills the available area on phones. GitHub Details shows the public count when private totals are unavailable.
- [Pi Web image prewarm](agents.md#req-agent-284-pi-web-image-prewarm) bakes a Node compile cache without starting a conversation.
- [Classic Pi starts in Terminal](agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) when no mode is selected, including when settings hide the mode picker.
- [Managed Pi startup](mcp.md#req-agent-281-bundled-mcp-manager-registration-retirement) retires the bundled Pi Web MCP Manager registration on restore so the managed adapter can own MCP.

## 2026-11-25: Keep session shutdown cards live

- [REQ-SESSION-006](session-lifecycle.md#req-session-006-user-can-stop-restart-and-delete-sessions) returns to the Dashboard immediately on Stop or Delete from the in-session dropdown. [REQ-SESSION-043](session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) keeps available metrics on both disabled cards and replaces the Dashboard’s sweeping light with two centered, uppercase subtitle labels, one word per padded black row, with reflow for enlarged text.
- [REQ-SESSION-043](session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) returns to the regular metrics layout during final teardown, without a visible subtitle or [metrics notice](session-lifecycle.md#req-session-243-ordered-lifecycle-presentation-and-read-availability).
- [REQ-SESSION-043](session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) shows a single Retry button on a failed memory consolidation card; select the card to resume. Delete is unavailable on recovery cards. Missing readings keep their original `...` placeholders.
- [REQ-SESSION-244](session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling) refreshes an open session dropdown more frequently so observers see shutdown progress without reloading.
- If a session card disappears, the Dashboard and dropdown discard its pending [Delete confirmation](session-lifecycle.md#req-session-244-lifecycle-polling-and-ancillary-scheduling).

## 2026-11-24: Open Pi Chat during repository restore

- [Classic Pi Chat startup](agents.md#req-agent-275-classic-pi-chat-startup) keeps the standard Ready → Open screen. Classic Chat, Terminal, and switching stay available while repositories clone, with the restore notification visible.
- [Stock Pi Chat controls](agents.md#req-agent-274-stock-pi-chat-controls) support workspace attachments up to 10 MB per batch and default to Graphite under the Codeflare machine name.

## 2026-11-24: Rotate Hermes stores by last content change

- [REQ-MEM-042](memory.md#req-mem-042-retain-ten-recent-session-memory-stores) evicts the oldest changed session memory prefix at capacity without requiring a final-save receipt, confirmed exit, or completed merge.

## 2026-11-24: Keep dedicated outbound handlers on Resume

- [REQ-ENTERPRISE-016](security.md#req-enterprise-016-strict-gateway-egress) attempts GitHub, Cloudflare API, and other hostname-specific registrations before the strict catch-all when resuming a stopped session. [Live credential refresh](security.md#req-enterprise-311-strict-r2-credential-replacement) still replaces only the catch-all.

## 2026-11-23: Continue Pi conversations in Chat or Terminal

- [REQ-AGENT-272](agents.md#req-agent-272-pi-chat-and-terminal-transcript-handoff) specifies Dashboard-selected Pi Start and Resume in Chat or Terminal for Classic sessions while Herdr still starts and resumes natively. A switch stops current execution and opens the same saved transcript after the outgoing writer releases it; Browser VS Code remains independent.

## 2026-11-23: Consolidate Hermes at graceful shutdown

- [REQ-SESSION-043](session-lifecycle.md#req-session-043-queued-graceful-shutdown-and-memory-recovery) orders eligible Enterprise Stop and Delete requests per owner regardless of workspace sync, leaves Kill outside the queue, and waits for sync readiness before final save. Pre-rollout generations not enrolled keep ordinary teardown until relaunched; a queued generation uses ordinary teardown only on confirmed startup disable, and [Retry Stop](session-lifecycle.md#req-session-042-same-generation-stop-retry-authority) can repeat a definitive failure or a confirmed refusal before sync dispatch, but not a disk blocker observed after dispatch or an unconfirmed timeout.
- [REQ-STOR-044](storage.md#req-stor-044-disk-space-failure-visibility) reports persisted disk blockers. Hermes final save rechecks after Pi drain and refuses to dispatch if blocked; a blocker reported after dispatch does not establish the run's outcome.
- [REQ-MEM-044](memory.md#req-mem-044-consolidate-hermes-on-graceful-shutdown) compares saved entries to their original baseline and uses scoped rclone to sync and verify the same four fixed masters under `Vault/Memory`, without a pointer or versioned folders. Old versioned results do not authorize Delete or reseeding from fixed masters. A matching fixed-master receipt can reseed on Resume; a partial restore or upload does not consume the receipt. Strict egress preserves [verified empty Hermes files](memory.md#req-mem-041-session-isolated-hermes-markdown) during SSE-C reads without admitting nonempty default-encrypted objects.
- [REQ-ENTERPRISE-100](models-and-routing.md#req-enterprise-100-exact-inference-route-for-hermes-shutdown-merge) uses the owner's current authorized native or Gateway model after the final save, without model substitution or additional access grants.

## 2026-11-22: Recover halted storage migrations

- [REQ-ENTERPRISE-020](storage.md#req-enterprise-020-governed-mode-re-encrypt-migration-engine) preserves verified empty objects without SSE-C conversion. The [dashboard offers an icon-only retry beside the halted status](storage.md#req-enterprise-304-dashboard-migration-affordance-and-refresh), including for mixed recovery with a matching recorded key identity; [older halts without that record](storage.md#req-enterprise-322-owner-authorized-migration-retry) require administrator review.
- The dashboard [reports retry progress in the repository-clone overlay](storage.md#req-enterprise-323-migration-retry-feedback), [shows refusals without waiting for a status refresh, and keeps acknowledged retries disabled across views](storage.md#req-enterprise-304-dashboard-migration-affordance-and-refresh). Clearing a halt does not transfer [keyboard focus to seed recreation](agents.md#req-agent-213-dashboard-full-recreation-recovery).

## 2026-11-22: Reveal deep storage paths

- [REQ-STOR-261](storage.md#req-stor-261-storage-breadcrumb-navigation) reveals the current folder when its breadcrumb overflows on desktop, tablet, or mobile.

## 2026-11-22: Keep RED local by default

- [REQ-AGENT-264 AC3–4, AC6–7](agents.md#req-agent-264-engineering-behavioral-evidence-and-sdd-traceability) distinguishes observed RED from a check that could not run. Local-only work stays local, and authorized pushes deliver tests and fixes together unless separate RED delivery is explicitly authorized.

## 2026-11-22: Clarify customer-key encryption in Administration

- [REQ-ENTERPRISE-018 AC5](storage.md#req-enterprise-018-governed-mode-toggle-and-configuration-surface) clarifies that authorized tools can scan converted R2 files without the customer key, while files still using SSE-C, including any that migration skips, still require it. Default R2 encryption and bucket visibility are unchanged.

## 2026-11-22: Preserve legacy Hermes checkpoints on failure

- With the recognized checkpoint-era adapter, [REQ-MEM-043 AC4–5](memory.md#req-mem-043-hermes-signed-adapter-compatibility) keeps the previous checkpoint recoverable if rollback cannot restore it, and treats a committed checkpoint as saved even if staging cleanup fails.

## 2026-11-22: Sync native Hermes session Markdown

- [REQ-MEM-043](memory.md#req-mem-043-hermes-signed-adapter-compatibility) separates the signed rollout contracts previously documented in REQ-MEM-041 AC5/AC6 from the direct layout. It keeps the legacy predecessor guarantee and refuses master-backed fallback on replacement starts.

- [REQ-MEM-041](memory.md#req-mem-041-session-isolated-hermes-markdown) persists the session’s original Markdown files rather than repackaging them as a checkpoint. A new user without shared masters starts with empty files; older checkpoints are not imported.
- [REQ-MEM-042](memory.md#req-mem-042-retain-ten-recent-session-memory-stores) keeps at most ten stores per user. At capacity, an admitted session replaces the least recently updated store only after its writer settles and the exact folder is confirmed deleted.

## 2026-11-22: Recover interrupted uploads and deliver local FIX earlier

- [REQ-STOR-008 AC7](storage.md#req-stor-008-multipart-upload-for-large-files) lets the upload queue rediscover and explicitly abort pending completion after reload.
- Local Pi can deliver FIX on the next turn ([REQ-AGENT-244 AC5](agents.md#req-agent-244-exact-round-review-completion)). A missing reviewer notification no longer blocks FIX when Pi retained a matching successful completion ([REQ-AGENT-053 AC2](agents.md#req-agent-053-pi-native-review-result-correlation)).
- [REQ-GITHUB-015](github.md#req-github-015-workspace-repository-tracking) keeps the previous automatic restore list when a workspace scan cannot finish.

## 2026-11-22: Defer Hermes indexing in Advanced Pi

- [REQ-MEM-035 AC4](memory.md#req-mem-035-durable-pi-facts-with-disposable-local-search) defers Markdown-to-SQLite initialization until the first Hermes operation that needs the store. [REQ-MEM-041](memory.md#req-mem-041-session-isolated-hermes-checkpoints) uses a session-local copy of the four masters and syncs verified session checkpoints without writing the masters. Cross-session merging is deferred.

## 2026-11-22: Stock Todo Loop, simpler Operators navigation, and Smart Compact defaults

- [REQ-AGENT-111](agents.md#req-agent-111-native-todo-loop-workflow-in-pi-sessions) replaces managed Goal with stock Todo Loop in both Pi modes, without changing existing user task or preference data.
- [REQ-OPERATOR-040](operators.md#req-operator-040-owned-activity-control-presentation) keeps the Enterprise Operators header control and removes the account-menu link. Management authorization is unchanged.
- [REQ-AGENT-222](agents.md#req-agent-222-pi-smart-compact-defaults) and [REQ-AGENT-223](agents.md#req-agent-223-pi-smart-compact-settings-preservation) seed the Thorough/background Smart Compact preset before Pi loads, keeping secret scrubbing and honoring existing settings.

## 2026-11-21: Keep non-review transitions silent

- [REQ-OPERATOR-053](operators.md#req-operator-053-enterprise-pr-boundary-review-handoff) does not treat background clone submission or a confirmed missing, closed, or unprotected PR as a Review boundary. Unknown enrollment still cannot clear an eligible PR.
- [REQ-AGENT-092](agents.md#req-agent-092-import-transition-review-suppression) applies the existing open Import transition suppression before Pi routing.

## 2026-11-21: Keep terminal trust, dependency sync, and Vault extraction scoped

- [REQ-ENTERPRISE-005](models-and-routing.md#req-enterprise-005-container-side-enterprise-routing-ca-trust--constant-base-urls) gives early Enterprise terminal launches the mounted interception CA settings before shell setup.
- [REQ-STOR-011](storage.md#req-stor-011-sync-mode-controls-workspace-scope) excludes directories ending in `node_modules` in both Include and Exclude sync modes, without excluding regular files by that suffix.
- [REQ-VAULT-003](vault.md#req-vault-003-user-curated-edits-use-bounded-prompt-cadenced-ingestion) excludes the root `Memory/` tree from Pi and Claude extraction without changing Hermes recall, sync, or the existing graph.

## 2026-11-21: Align OAuth and Browser Run acceptance

- Removed browser-mode-specific OAuth acceptance from [REQ-AUTH-002](authentication.md#req-auth-002-saas-mode-uses-direct-github-oauth) and historical token qualification from [REQ-BROWSER-002](browser-run.md#req-browser-002-browser-rendering-scope-in-the-cloudflare-token-template). Cookie-free signed OAuth state, verified-primary-email enforcement, and permission additivity remain required.

## 2026-11-20: Use one idle-timeout policy across plans

- [REQ-SESSION-014](session-lifecycle.md#req-session-014-user-configurable-auto-sleep-timeout-in-settings) gives Free, paid, and Enterprise the same 1h default and 1h/2h/4h/8h/12h presets, while preserving saved preferences. Guided Setup keeps its selector and matches Settings.

## 2026-11-20: Keep session credentials scoped and legacy preferences readable

- [REQ-SESSION-003](session-lifecycle.md#req-session-003-r2-bucket-mounted-and-synced-on-start) leaves direct storage unavailable if the bucket-scoped credential pair is incomplete, rather than passing deployment credentials to the container.
- [REQ-SESSION-014](session-lifecycle.md#req-session-014-user-configurable-auto-sleep-timeout-in-settings) accepts the saved `5m` timeout in preference responses without making it a new selectable preset.
- [REQ-SESSION-006](session-lifecycle.md#req-session-006-user-can-stop-restart-and-delete-sessions) keeps a delayed Start from marking a later run ready. Stop waits for pending startup to settle before confirming exit. Delete uses the existing Stop path when needed and removes only the captured stopped generation.

## 2026-11-20: Retain trial history on subscription deletion

- [REQ-SUB-005](subscription.md#req-sub-005-trial-is-compute-based-not-time-based) records trial use when Stripe deletes the same subscription while its stored state is trialing. Stale deletions cannot alter a replacement subscription or its trial history.

## 2026-11-20: Verify D1 inventory before provisioning

- [REQ-OPS-056](operations.md#req-ops-056-non-destructive-d1-deployment-boundary) distinguishes a valid empty database inventory from blank or malformed output. An invalid initial listing blocks creation; an invalid post-create listing blocks binding and migration.

## 2026-11-20: Preserve sync retry after a baseline timeout

- [REQ-STOR-045](storage.md#req-stor-045-bisync-baseline-recovery) reports a timed-out baseline rebuild as timeout, then retries the rebuild after one more failed cycle. Only a completed rebuild reports success; shutdown still has its best-effort final sync backstop.

## 2026-11-20: Keep active app sessions signed in across HTTP routes

- REQ-AUTH-008 renews eligible SaaS and onboarding sessions on static and proxied HTTP responses as well as API responses. Renewal preserves logout, existing cookies and WebSocket upgrades; responses carrying a renewed credential are never cacheable.

## 2026-11-20: Re-authorize a Cloudflare integration

- REQ-AGENT-018 and REQ-AGENT-028 label the connected Account ID and add Re-authorize to Settings. Select a permission tier to continue without disconnecting; Cancel leaves the connection unchanged.
- REQ-AGENT-064 checks all account pages before keeping the prior selection or selecting the sole account.
- REQ-AGENT-239 offers account selection or retry in Integrations or Guided Setup. Retry loading missing choices without restarting OAuth; failed, incomplete or empty authorization lookups leave the saved connection intact.
- REQ-AGENT-228 renames the existing MCP action to Re-authorize; Disconnect remains separate.

## 2026-11-19: Resolve local Review before GitHub discovery

- REQ-OPERATOR-053 adds a bounded, ordinary-session-owned enrollment read on the existing owner transport. Empty/disabled enrollment and another known repository's Action select the existing local engine before GitHub discovery; legacy unknown names and unreadable configuration cannot establish absence. Verified enrollment retains its canonical repository name. A remote candidate still requires the existing exact-PR, Action, Conductor and human-authority checks.
- REQ-AGENT-036 keeps failed Git transitions inert in the Enterprise selector, including failed pushes that previously emitted a misleading unavailable-boundary warning.
- Selection is not review clearance. Local metadata verification and all configured remote trust checks remain mandatory; no credential or review-gate bypass is introduced.

## 2026-11-19: Temporary native Codex prompt-prefix backport

- [REQ-AGENT-261](agents.md#req-agent-261-codex-prompt-prefix-backport-preparation) carries upstream Pi PR 12319 in both installed library and bundled CLI paths, keeping the initial system prompt in the input prefix while preserving WebSocket continuation semantics ([REQ-AGENT-238](agents.md#req-agent-238-native-codex-prompt-prefix-compatibility)).
- Image and post-update preparation share the guarded backport. Pristine upstream that already includes the fix, or has incompatible bytes, fails tests and Pi shadow-pin admission before publication; receipt-verified local reapplication remains separate. No dependency version, provider credentials or user settings change, and no live cache-hit or deployment acceptance is inferred.

## 2026-11-19: Compact Operator recovery controls

- REQ-OPERATOR-210 keeps the shared recovery launcher as an accessible lock-reset icon: left of Run once in Installed, right of Activate/Deactivate in Administration. Preview and explicit confirmation remain unchanged.
- REQ-OPERATOR-209 removes default fieldset borders from expanded Configure forms without removing keyboard-focus indicators. Rendered visual acceptance remains separate from source checks.

## 2026-11-19: Identify internal GitHub discovery requests

- REQ-GITHUB-003 supplies the required User-Agent on internal REST metadata lookups used by Review selection and preparation.
- REQ-OPERATOR-053 uses remote Review only for a trusted target Action and a Conductor installation enabled for the user. Confirmed absent, disabled or ineligible installations automatically select the existing local review system before remote-only authority checks. Failed or untrusted discovery grants no remote authority; ownership and workflow-trust protections remain intact.

## 2026-11-19: Restore managed Hermes after the direct-package trial

- REQ-MEM-035 retires the exact obsolete managed-adapter exclusion during Advanced startup while retaining adapter-owned package loading, default-mode behavior, other exclusions and capture preferences. Registered Hermes tools remain discoverable and individually activatable through the existing REQ-AGENT-096 live capability registry; no separate catalog or eager activation is introduced.

## 2026-11-19: Goal resume resets expired stall history before enforcement

- REQ-AGENT-236 resets stopped-goal stall history, deadline and its public counter at explicit resume, before persistence or lifecycle enforcement can apply an old deadline. Deferred automatic-count reset, failed-delivery rollback, genuine restoration/waiting stalls and the five-stall/25-minute bound remain intact.

## 2026-11-19: Responsive notification enrollment and quiet Pi startup

- REQ-TERM-025 repairs inactive notification registrations without waiting indefinitely on global service-worker readiness. Activation alone is bounded; subscription creation and authenticated writes retain completion ownership. Settings exposes pending work, rejects duplicate gestures and preserves enrollment after failed removal, with retryable privacy-safe feedback.
- REQ-AGENT-237 prepares the upstream pi-web-access version marker from the installed package before releasing the agent, suppressing unsolicited upgrade notices without modifying upstream code or hiding real errors. Unsafe state is preserved and reported rather than overwritten.

## 2026-11-19: Chunked manual Hermes consolidation by default

- REQ-MEM-035 prepares Advanced Pi with chunked manual consolidation enabled when the setting is absent. Explicit choices survive startup; automatic consolidation and default-mode behavior remain unchanged.

## 2026-11-19: Review corrections and bounded raw-capture manifests

- REQ-OPERATOR-090/091 extends existing encrypted framing to bounded authenticated manifest pages so paced captures retain complete cold readback without an event-count ceiling. Existing v1 archives and small receipts remain compatible; missing, modified or incorrectly bound pages cannot certify completion.
- REQ-MEM-036's native compaction fixture retains stable indexed canaries and verifies original Markdown preservation instead of assuming that arbitrary live file edits refresh SQLite. Native mutation and automatic-correction coverage remain separate.

## 2026-11-19: Active dependency integration and Impeccable policy compatibility

- Integrates the active dependency PRs #1492–1506; inactive draft #1349/ui-progression and promotion #1432 remain excluded. The combined tree retains the intentional Cloudflare Vitest plugin 1.6.1 constraint, qualified exact xterm beta, and independent security-pin ownership.
- The explicitly approved ws 8.23.0 security update covers the host and both managed package trees. Context-mode 2.1.9 does not inherit its accidental Hono adapter override; the dedicated adapter update supplies 2.1.8. No vulnerability ignore or renewed exception is introduced for context-mode's inherited bundled Zod risk.
- Impeccable 4.10.0 preserves REQ-AGENT-181 image ownership and REQ-AGENT-194 evidence boundaries with local-command defaults, explicit account authority and usable isolated-role handoffs. Relocated rubric anchors, browser regression coverage and current Goal/Plan references follow the integrated versions. Source and local checks do not establish signed publication, image acceptance or full CI success.

## 2026-11-19: Hermes-wrapper exclusion does not block MCP handoff

- REQ-AGENT-217 treats the exact managed `hermes-memory-runtime.ts` exclusion as unrelated to MCP client ownership. Native Hermes can replace that wrapper without causing false ambiguous-client warnings.
- Baked preseed and curation retain fail-closed handling for unknown/lookalike exclusions and truly ambiguous client selections; regression fixtures verify selected-client handoff and preservation of configuration/settings.

## 2026-11-19: Review applicability before Operator execution authority

- REQ-OPERATOR-053 AC1/AC3 resolves trusted target-Action applicability before requiring an Operator session generation, human credential or Activity binding. Confirmed unconfigured/absent or explicitly inactive enrollment preserves local Review; custom Action paths, unknown-state refusal and active remote authorization remain intact.
- This is a backend applicability-ordering correction, not a new review launcher or authorization bypass. Source and regression coverage do not establish deployed behavior or CI success.
- The unchanged, matching baked/curated selectors retain authoritative local/remote/unavailable routing. Both trees carry native behavioral routing regression coverage; the Codeflare interceptor suite additionally exercises the packaged selector against the backend. The workspace-only local-review override is not managed content.

## 2026-11-19: Enterprise credential boundary and independent native context

- REQ-ENTERPRISE-306 disables the complete authenticated deploy-keys router in Enterprise, including administrators, before parsing, credential access or provider work. Non-Enterprise PAT support and both managed GitHub providers remain unchanged; no legacy cleanup is included.
- REQ-AGENT-240 carries the owner's selected OAuth account as non-secret startup metadata, separately from administrator Browser Run. Explicit clears, partial omission, transport validation and Operator exclusion preserve credential routing and account authority.
- REQ-MEM-036 AC6 strengthens proactive scoped recall; REQ-MEM-036 replaces full-file context injection and its incompatible size budgets with native policy-only search. Keep lifecycle/path/native-binding qualification, foreground ownership, workspace scope, final writes and the old requirement fragment.
- Test-only source was preserved before runtime changes. Source/readiness and supplemental checks are not exact-revision CI, signed publication, deployment or runtime acceptance evidence.
- Shadow-pin preparation qualifies the existing Goal/Plan transforms for 0.55.1/0.60.1 and Impeccable 4.10.0 with additive engine 0.1.27 support, preserving prior engines and evidence/idle/traversal guards. Current shipped pins remain unchanged until their normal bump PRs. Context-mode manifest updates now target only the named dependency, preserving unrelated same-version overrides.

## 2026-11-18: Dependency compatibility and shadow-pin repair

- Shadow-pin metadata authenticates only GitHub API requests; the GitHub CLI source build and installed support package now advance as one release identity (REQ-OPS-020).
- Exact-source Goal 0.55.0 and Plan 0.60.0 preparation retains transactional aborts, recovery ownership, configured progress bounds and native custom-turn isolation (REQ-AGENT-111/129/144/152/236).
- Impeccable 4.9.1 selects engine 0.1.24 while retaining older engines and the existing evidence, idle-grace and traversal boundaries (REQ-AGENT-163/164/194).
- Updated dependency locks and source checks are not exact-head CI, deployment, managed-publication or runtime-acceptance evidence.

## 2026-11-18: Startup, completed retries and prompt CI results

- Post-restore settings recreate a missing parent without discarding existing settings; fatal startup retains its exit status through final cleanup (REQ-AGENT-099 AC4; REQ-OPS-010 AC7).
- Original execution readback accounts for charged managed/native inference attempts, not only logical operations. It preserves immutable result/receipt, owner, generation and unresolved-write fences (REQ-OPERATOR-211).
- Pi CI monitoring reports the first non-empty all-terminal snapshot after rechecking the exact PR head; pending/unavailable checks and existing deadlines remain unchanged (REQ-AGENT-068/125).

## 2026-11-17: Durable-buffer raw receipts and replacement cleanup (planned)

- REQ-OPERATOR-213 separates original upload payload identity and immutable replay acknowledgement from REQ-OPERATOR-091's policy, transport and private-readback obligations. Partial, conflicting or unavailable original evidence cannot authorize replacement; the extracted obligations remain Planned pending qualification.
- REQ-OPERATOR-107 preserves existing verified-replacement cleanup without waiting for an obsolete Worker's unsent diagnostic buffer. Root results, receipts, journals, archives and uncertain-write protections remain intact; this adds no quiescence/status API or new cleanup engine.
- Specification changes alone establish neither source qualification nor CI, deployment or runtime acceptance.

## 2026-11-17: Read-only SDK authorization

- REQ-OPERATOR-007/048 keep private SDK authorization independent of cold execution recovery. Configuration, credential and model guards retain fresh authority, generation, connection and deadline checks without starting pending planning/admission. Ordinary entry and alarm recovery remain unchanged; this source correction alone does not establish the historical timeout or OOM cause or hosted acceptance.

## 2026-11-17: Compact raw-capture retention

- REQ-OPERATOR-090/091 require lossless compact native-binary capture and cold encrypted readback without per-byte descriptor expansion or encoded console credential disclosure. Pending capture authorization keeps immutable pins rather than complete admission/checkpoint/result payloads.
- Original policy, authority/revocation, cancellation, explicit incompleteness, sequential full-history persistence and historical archives remain unchanged. Source changes do not establish a historical OOM origin or hosted acceptance.

## 2026-11-16: Shared processing coordination across authorized actors

- REQ-OPERATOR-061/210/211 separate nonprivate application/work-repository coordination from private execution ownership. A different authorized login does not prevent processing-state reads or safe recovery; original facts are selected internally by scoped key/version, not a caller-supplied historical identity.
- Private values, credentials and archives remain owner-bound. Existing CAS, closed-authority/no-write proof, source/tenant isolation and preserved original/requester audit lineage remain mandatory; no identity alias, blanket reset or new coordination service is introduced.

## 2026-11-16: Obsolete Dispatcher infrastructure cleanup

- REQ-OPERATOR-107 replaces indefinite old Worker/SDK-namespace retention with proven-owned cleanup after verified replacement activation. Original admissions are fenced before deletion; Root history, receipts, journals and uncertain-write holds remain intact. Failed cleanup remains visible and retryable without replacing the serving Worker. Implementation, exact-head CI and authorized hosted cleanup verification remain separate gates.

## 2026-11-16: Delivery proof, verified release and configuration refusals

- REQ-OPERATOR-048/062 preserve ordinary settlement for completed unassociated SDK model HTTP without inventing delivery association; unresolved effects remain blocking and historical recovery still requires its original proof.
- REQ-OPERATOR-211 retains compact original per-delivery settlement, fencing and effect accounting before planner I/O; authorized delivery reads do not depend on unrelated later completion or collection. Original receipts, current authority and uncertain-effect protection remain mandatory.
- REQ-OPERATOR-061/210 represent verified original-owner release as an exact-version vacancy without exposing private prior state to a fresh authorized claimant; retained audit/legacy lineage protects successor updates, and package-written reset values do not authorize takeover. Recovery reports distinguish actual ownership and functional-proof gates without inventing missing evidence.
- REQ-OPERATOR-007/090/091 remove redundant full owner rediscovery from configuration-read liveness checks while retaining current read authorization, entry/return owner/source checks, original budgets and closed private refusal provenance. Credential refresh/persistence authorization is unchanged; source changes do not recover the historical missing abort reason.
- REQ-OPERATOR-212 distinguishes absent decisions from unreadable supplied content and shows bounded application-reported reasons. No generated decision, runtime qualification, deployment or acceptance is implied.

## 2026-11-16: Functional recovery proof

- Keep accounted no-write recovery eligibility and original generation independent of optional diagnostic bindings; retain original ownership, admission, generation-fence, lease and complete no-write journal checks ([REQ-OPERATOR-210](operators.md#req-operator-210-owner-authorized-application-state-recovery)).

## 2026-11-15: Conductor documentation ownership split

- Narrow mixed REQ-OPERATOR-053/055/056/064/065/072/074 prose to implemented Root authority, credential isolation, claim, evidence and receipt fences; preserve fragment compatibility and qualification limits. Fixed packet/history helpers and the protected-Action compatibility publisher remain Root implementation, not claimed runtime migrations. Document the existing frozen publication-preparation API, not a new schema.
- Correct the active delegation/activation reference to `application-schedule.ts::activateApplicationSchedule` and the Registry wrapper; `activateProspectiveRenovate` is refusal-only compatibility. No source/test changes, validation run, status upgrade, deployment or release is implied. Previous Dispatcher ownership edits remain unchanged.

## 2026-11-15: Application runtime traceability and preservation

- Rebind retired named test references to inspected equivalent assertions, retaining unmapped obligations for exact replacement evidence rather than inventing coverage. Keep existing requirement IDs and AC1–7 numbering; fold metadata selection into REQ-OPERATOR-209's existing schema contract and separate coordination/security constraints from wire details.
- Clarify REQ-OPERATOR-048: initial Root-committed no-work completion needs no SDK receipt; after SDK work, failed settlement cannot certify completion. Preserve separate existing checkpoint/result allowances through commit and collection, without a new setting.
- Clarify REQ-OPERATOR-061/090/091: read historical full values sequentially, flush authorized encrypted originals before the next read and retain compact decision proofs without discarding original payloads. No history cutoff, new index or change to other 128-entry metadata scans; original/current policy isolation, incomplete-evidence refusal and independent raw readback remain mandatory for manual and automatic intake.
- Keep REQ-OPERATOR-067's anti-spoof/provenance boundary while preserving authored package names without Renovate-specific name replacement. Root documentation covers runtime contracts; application policy/procedures stay in operator repositories. These corrections do not establish runtime GREEN, generated-package acceptance or hosted qualification.

## 2026-11-15: Dispatcher ownership extraction (qualification pending)

- Keep runtime contracts here and application policy/procedures in Dispatcher; remove duplicated operation-cost and qualification procedures, correct the generic activation endpoint and retain the inert publication response. Relocate REQ-OPERATOR-051/060/071/093 application obligations to Dispatcher with stable links; split REQ-OPERATOR-061 into generic triggers/coordination and Dispatcher-owned shared discovery/admission. REQ-OPERATOR-048/062 retain opaque delivery/receipt/authority fences, not Renovate phase or effect policy.
- Manual and automatic triggers must use the same application workflow and immutable configuration. New configuration pointers, authenticated plan and state/CAS contracts reuse the existing runtime. Historical reservations, foreign-owner isolation, uncertain effects and Root capture obligations remain intact. Exact completed/failed settlement evidence preserves original authority and journal fences; failed data is exact-submission only, not invented success. Planning uses state/CAS without protected source calls. Historical full values are read sequentially and retained in authorized encrypted capture; decision proofs are compact without a new record-count cap. One coordinated tests/code/docs batch; no separate RED rounds, qualification or release claim.

## 2026-11-15

- Native background outcomes reach the next model request after the current tool batch instead of waiting for all queued follow-ups to drain; claimed/consumed suppression, ordering and shutdown guards remain intact ([REQ-AGENT-053](agents.md#req-agent-053-pi-native-review-result-correlation)).

- Keep historical reconciliation on a one-way Registry-to-Activity exchange with authoritative admission/ledger results and bounded private evidence streaming. Preserve atomic retirement guards and logging non-interference; reacquire the same Activity's stub for the existing guarded fence after RPC failure ([REQ-OPERATOR-061](operators.md#req-operator-061-prospective-admin-authorized-renovate-scan), [REQ-OPERATOR-063](operators.md#req-operator-063-bounded-dispatcher-diagnostics), [REQ-OPERATOR-090](operators.md#req-operator-090-protected-raw-execution-logs), [REQ-OPERATOR-091](operators.md#req-operator-091-protected-raw-logging-transport-and-delivery)).

## 2026-11-14

- Add the Pi-native planning skill to both mode inventories and capability guidance, with Vault Plans storage, structured clarification, dependent TODOs and user-approved Goal handoff. Native Plan/Goal ownership, user-requested advisor and existing safety boundaries remain unchanged ([REQ-AGENT-095](agents.md#req-agent-095-compact-pi-skill-catalog), [REQ-AGENT-207](agents.md#req-agent-207-user-focused-capability-deep-dives)).

- Apply existing validated source timeout/byte capacities to pre-admission metadata and automatic Renovate discovery instead of hidden eight-second/two-MiB transport caps. Share the original request deadline across headers/body, bounded by original authority expiry; preserve complete-scan, cancellation, revision and raw-capture/no-renewal fences ([REQ-OPERATOR-061](operators.md#req-operator-061-prospective-admin-authorized-renovate-scan), [REQ-OPERATOR-101](operators.md#req-operator-101-operator-budget-policy), [REQ-OPERATOR-090](operators.md#req-operator-090-protected-raw-execution-logs), [REQ-OPERATOR-091](operators.md#req-operator-091-protected-raw-logging-transport-and-delivery)).

- Make existing private raw archives readable by the currently authenticated original-owner administrator, including Registry observations before Activity admission. Reuse encrypted locators and incremental verification, requiring full persisted reconstruction rather than HTTP success while preserving separate bounded diagnostics and granting no execution or recovery authority ([REQ-OPERATOR-091](operators.md#req-operator-091-protected-raw-logging-transport-and-delivery)).

## 2026-11-13

- Retain complete admin-enabled parent and public Flue/SDK evidence without raw-value redaction in existing private Durable Object storage. Authenticated SDK uploads require independent byte reconstruction before completion acknowledgement; console projections remain separate, with original execution, byte limits and cancellation preserved ([REQ-OPERATOR-090](operators.md#req-operator-090-protected-raw-execution-logs), [REQ-OPERATOR-091](operators.md#req-operator-091-protected-raw-logging-transport-and-delivery)).

- Retain discovery body-error causes for existing bounded fingerprints without changing public errors, read limits, authority or scheduling ([REQ-OPERATOR-063](operators.md#req-operator-063-bounded-dispatcher-diagnostics)).

- Add four privacy-safe, best-effort receiver checkpoints and first-failure receiver correlation; diagnostics remain non-authorizing and establish neither a runtime repair nor SDK acceptance ([REQ-OPERATOR-063](operators.md#req-operator-063-bounded-dispatcher-diagnostics)).

- Use shared authorized preparation for automatic Dispatcher work, validating its exact Registry reservation and saving the proof link atomically with pending intent instead of a separate binding RPC. Preserve manual behavior, original authority, target pins and no-replay guarantees ([REQ-OPERATOR-016](operators.md#req-operator-016-durable-activity-admission-and-cleanup), [REQ-OPERATOR-061](operators.md#req-operator-061-prospective-admin-session-renovate-scan)).

- Correlate automatic admission proof-RPC/storage observations by a one-way digest, preserve the first handoff failure's inner stage and retain secondary fence errors separately. Best-effort diagnostics preserve original returns, exceptions, authority and cadence; they do not establish a runtime cause or authorize replay ([REQ-OPERATOR-063](operators.md#req-operator-063-bounded-dispatcher-diagnostics)).

- Bound stalled Goal work to five spaced automatic continuations or a persisted 25-minute deadline, using current-owned-Goal progress evidence rather than output repetition or tool activity. Preserve productive-work preferences, resume/reset semantics, stale-run guards and cancellation; repair disabled startup safety and expose registered progress controls in both seeds ([REQ-AGENT-111](agents.md#req-agent-111-native-goal-workflow-in-pi-sessions), [REQ-AGENT-129](agents.md#req-agent-129-goal-continuation-settings-policy), [REQ-AGENT-130](agents.md#req-agent-130-goal-continuation-runtime-pacing), [REQ-AGENT-191](agents.md#req-agent-191-goal-tool-visibility-across-workflows), [REQ-AGENT-236](agents.md#req-agent-236-goal-stalled-work-bound)).

- Reconcile positive late native Stop completion through the existing durable exit ledger, retaining captured owner/generation/intent and the original 135-second caller deadline. No extra destruction attempt, age-only status repair or new scheduler is introduced ([REQ-SESSION-035](session-lifecycle.md#req-session-035-stale-stopping-retains-ownership-until-confirmed-exit), [REQ-SESSION-018](session-lifecycle.md#req-session-018-d1-lifecycle-evidence-is-generation-fenced)).

## 2026-11-11

- Separate Installed manual actions from automatic configuration, add profile-backed Dispatcher/Conductor role help and expose the existing explicit current-session activation flow. Saved settings remain distinct from acknowledgement, which does not confirm displayed settings; automatic activation uses verified package support, not display names, while authority, expiry and no-replay boundaries remain unchanged ([REQ-OPERATOR-099](operators.md#req-operator-099-installed-review-invocation-and-presentation), [REQ-OPERATOR-209](operators.md#req-operator-209-installed-schema-and-scheduling-safeguards), [REQ-OPERATOR-226](operators.md#req-operator-226-installed-role-and-activation-projection), [REQ-OPERATOR-061](operators.md#req-operator-061-prospective-admin-session-renovate-scan)).

- Add Cloudflare-only Integrations to Settings and Administration in every deployment mode, with GitHub retained on the dashboard. Enterprise management APIs use separate Worker-held owner grants without borrowing administrator Browser credentials or changing LLM routing ([REQ-AGENT-018](agents.md#req-agent-018-integrations-connection-management-ui), [REQ-AGENT-064](agents.md#req-agent-064-connect-to-cloudflare-via-oauth), [REQ-AGENT-078](agents.md#req-agent-078-cloudflare-oauth-token-refreshed-at-the-apicloudflarecom-boundary), [REQ-BROWSER-008](browser-run.md#req-browser-008-browser-rendering-token-interception-never-in-the-container)).

- Preserve header-safe opaque MCP access tokens, including provider-issued colon separators, through callback publication and renewal without imposing base64/JWT syntax. Retain encryption, owner binding, token-type/lifetime validation and rejection of unsafe header values; hosted acceptance remains separate ([REQ-AGENT-226](mcp.md#req-agent-226-worker-owned-mcp-portal-authorization)).

- Preserve supported 8h/12h preferences through client validation and Advanced controls, and project canonical billing-effective SaaS mode availability into Settings. Next-start idle policy and backend authorization remain unchanged ([REQ-SESSION-014](session-lifecycle.md#req-session-014-user-configurable-auto-sleep-timeout-in-settings), [REQ-SUB-014](subscription.md#req-sub-014-session-mode-gating-by-tier)).

- Expose the existing persistence policy to authorized administrators in every deployment mode, with strict sync-only common-mode reads, previews and applies. Enterprise retains its aggregate encryption/download controls ([REQ-SETUP-028](setup.md#req-setup-028-administration-persistence-policy-selection)).

- Add explicit current-session Activate and retain bounded Dispatcher observations through temporary authority unavailability without protected work, shortened intervals or renewed expiry. Save and Enable remain separate ([REQ-OPERATOR-061](operators.md#req-operator-061-prospective-admin-session-renovate-scan)).

- Format Operator run and diagnostic timestamps using browser-preferred regions and the saved timezone while preserving original ISO instants and native hour-cycle choices ([REQ-OPERATOR-086](operators.md#req-operator-086-dropdown-runs-and-installed-workspace), [REQ-OPERATOR-084](operators.md#req-operator-084-activity-causal-diagnosis)).

- Retain owner-bound MCP return feedback, refresh Settings status and offer non-destructive reauthorization with truthful saved-authorization wording. Fixed-stage OAuth diagnostics preserve credential privacy and do not certify hosted completion or renewal ([REQ-AGENT-226](mcp.md#req-agent-226-worker-owned-mcp-portal-authorization), [REQ-AGENT-251](mcp.md#req-agent-251-owner-bound-mcp-settings-return-and-status)).

## 2026-11-09

- Keep existing fixed latency thresholds when a stress run enables a concurrency override; no load-test behavior change ([REQ-OPS-008](operations.md#req-ops-008-stress-testing-validates-rate-limits-and-concurrency)).

- Clarify payment-less activation for selectable subscription tiers, retaining protected blocked/pending states ([REQ-SUB-011](subscription.md#req-sub-011-graceful-degradation-without-stripe)).

- Source the tier maximum from the authoritative session-status flow without a separate entitlement-only request, preserving ancillary-status ownership ([REQ-SUB-019](subscription.md#req-sub-019-session-limit-popup-in-frontend)).

- Use pre-authorized native tools for owned Pi conversations rather than an interactive approval-pause protocol. Preserve owner authorization, tool restrictions, conversation isolation and ordinary PTY behavior ([REQ-OPERATOR-021](operators.md#req-operator-021-structured-owned-pi-conversation)).

- Align existing presentation contracts with model-first configured native rows, label-first policy options, independently retained editor windows and Dashboard-owned status-unavailable notices. Do not require an additional recovery countdown or in-workspace notice; preserve authoritative disposal and the chosen host-snapshot terminal restore. Runtime behavior is unchanged ([REQ-ENTERPRISE-064](setup.md#req-enterprise-064-route-and-compatibility-profile-presentation), [REQ-IDE-055](browser-ide.md#req-ide-055-ide-lifecycle-and-connectivity-are-presented-separately), [REQ-IDE-063](browser-ide.md#req-ide-063-retained-browser-editor-window-ownership), [REQ-TERM-045](terminal.md#req-term-045-local-terminal-presence-presents-active-or-idle)).

- Preserve complete newer session metadata against stale catalog rows, use transitional polling for starting/unreachable sessions, and apply the existing native context-window maximum to client readiness and policy eligibility. Keep ancillary failure retention and fail-closed managed discovery distinct ([REQ-SESSION-029](session-lifecycle.md#req-session-029-ordered-client-state-retains-last-good-authority), [REQ-SESSION-010](session-lifecycle.md#req-session-010-session-lifecycle-is-observable-from-one-d1-projection), [REQ-ENTERPRISE-056](setup.md#req-enterprise-056-native-target-disclosure-and-readiness)).

- Preserve originating `body-limit` classification and consumed-byte bounds for normal installed Dispatcher inference overflow through the existing bounded-reader observer. Logging OFF, diagnostic failures, reader cancellation, generic refusal and operation accounting retain their existing behavior ([REQ-OPERATOR-088](operators.md#req-operator-088-host-request-preparation-evidence)).

- Mark direct develop repair protection Partial after read-only inspection established missing non-fast-forward prevention. Keep that safeguard mandatory and require explicit authorization for configuration repair; no repository protection was changed ([REQ-OPS-037](operations.md#req-ops-037-develop-direct-fast-forward-repairs)).

## 2026-11-08

- Defer background storage re-encryption while D1 records a workload-owning session, including an unreachable runtime, and recheck ownership before mutating objects after drain attempts. Preserve bounded recovery when a fresh check confirms no owner ([REQ-ENTERPRISE-020](storage.md#req-enterprise-020-governed-mode-re-encrypt-migration-engine), [REQ-ENTERPRISE-021](storage.md#req-enterprise-021-governed-mode-migration-safety-and-access-boundary)).
- Derive the custom-domain DNS record name relative to the resolved zone (apex `@`, otherwise the hostname minus the zone suffix) on create, update and duplicate recovery, so hostnames in subdomain zones get the correct record name ([REQ-SETUP-007](setup.md#req-setup-007-custom-domain-with-dns-validation)).

- Refuse protected container forwarding without lifecycle credentials, retire IDE backends blocked on cancelled prompt writes, and retain generation/incident context when required recovery alarms fail. Preserve internal routes, ordinary completed-turn reuse and retry ownership ([REQ-SEC-022](security.md#req-sec-022-container-proxy-bearer-validation), [REQ-IDE-008](browser-ide.md#req-ide-008-ide-agent-process-lifecycle), [REQ-SESSION-026](session-lifecycle.md#req-session-026-lifecycle-scheduling-and-persistence-failures-remain-actionable)).
- Relay terminal and IDE WebSocket upgrades through the Container Durable Object with accepted ends instead of passing the private-port socket through, so established sessions survive Durable Object alarm boundaries. The relay never starts a runtime and forwards messages, close code/reason and errors (as 1011); a terminal relay also sends a 15 s heartbeat frame to the container end only, so the object keeps pending work across alarm boundaries ([REQ-SESSION-012](session-lifecycle.md#req-session-012-wake-loop-prevention)).

- Keep execution permissions independent of deployment CPU, memory or storage: builds and ordinary test runners remain CI-only; the existing tuned managed wrapper remains the sole local-test route with unchanged functionality. Deployment resource profiles and their allocations remain configurable and unchanged ([REQ-AGENT-052](agents.md#req-agent-052-pi-commit-attribution-and-local-build-hook-hardening), [REQ-OPS-007](operations.md#req-ops-007-container-specs-configurable-per-environment)).

## 2026-11-07

- Retire restored obsolete MCP configuration after exact archival instead of rejecting known generated duplicates. Keep valid native definitions authoritative, import missing supported legacy servers and retain genuine custom-conflict, credential, path and concurrency guards. The native adapter pin, portal transport, browser retention and successful-only sync exclusion remain unchanged ([REQ-AGENT-217](mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration)).

- Complete the review refinements with evidenced workload/concurrency scenarios, responsibility-based maintainability findings and clear consequences. Re-evaluate deferred findings when concrete evidence meets their recorded revisit trigger, preserve existing decision history separately from the live queue, and consume evidence-enabled review packets in memory across both runtimes ([REQ-AGENT-015](agents.md#req-agent-015-review-command-for-multi-perspective-codebase-review), [REQ-AGENT-268](agents.md#req-agent-268-user-invoked-review-disposition)).

- Sharpen the shared Engineering Constitution with explicit reuse preferences, complete caller/fixture impact tracing and owning-path fixes. Consolidate wording without removing existing testing, security, authorization, continuity or review obligations; retain readability and required safeguards rather than minimizing line count ([REQ-AGENT-065](agents.md#req-agent-065-engineering-constitution-preseeded-to-all-agents)).

- Preserve optional accepted operating limits and actionable revisit triggers in existing review debt reports, history and approved issues. Leave irrelevant fields out and applicable unestablished values explicitly unknown; do not invent thresholds, add a ledger, require shortcut comments or change review permissions ([REQ-AGENT-268](agents.md#req-agent-268-user-invoked-review-disposition)).

- Wire bounded, generation-fenced unreachable recovery into production: preserve the 120-second incident deadline, use native SIGTERM, and escalate after the existing 135-second shutdown budget to one same-generation destruction attempt. Failed or unconfirmed destruction retains ownership and manual recovery; source implementation and automated coverage do not establish CI or hosted acceptance ([REQ-SESSION-021](session-lifecycle.md#req-session-021-complete-transport-failure-opens-one-unreachable-incident), [REQ-SESSION-024](session-lifecycle.md#req-session-024-recovery-deadline-and-termination-intent-are-durable), [REQ-SESSION-032](session-lifecycle.md#req-session-032-final-notification-drain-precedes-shutdown-sync)).

- Change managed Goal startup pacing from three to five minutes through the existing configuration, preserving unrelated preferences and the existing five-attempt retry policy without modifying the Goal extension or either Constitution ([REQ-AGENT-129](agents.md#req-agent-129-goal-continuation-settings-policy)).

- Preserve successful memory coverage across verified local trimming without an immediate duplicate capture or loss of later uncaptured prompts; retain recovery for unrelated history replacement ([REQ-MEM-025](memory.md#req-mem-025-pi-capture-follows-transcript-epochs)).

- Pi memory capture, Vault checks and size-eligible trimming now share the memory progress baseline and transcript rebase handling; legacy Vault counters cannot stall maintenance ([REQ-MEM-002](memory.md#req-mem-002-capture-triggers-every-20-user-messages-and-on-resume), [REQ-VAULT-031](vault.md#req-vault-031-vault-hash-checks-follow-successful-prompt-cadence)).

- Recover existing owner portal authorization through Worker refresh and browser SSO, preserving active-session navigation, credential isolation and explicit Disconnect without restarting Pi ([REQ-AGENT-226](mcp.md#req-agent-226-worker-owned-mcp-portal-authorization)).

- Clarify native MCP cold discovery as metadata-only: lazy startup remains deferred, and external consultation still requires an explicit user request ([REQ-AGENT-069](agents.md#req-agent-069-pi-consult-llm-mcp-lazy-wiring)).

- Reuse observed fresh same-generation portal renewals and avoid returning stale access tokens after refresh publication, retaining disconnect/configuration fences and metadata-only request failure diagnostics ([REQ-AGENT-226](mcp.md#req-agent-226-worker-owned-mcp-portal-authorization)).

- Restore the previous unmodified native MCP adapter as the sole managed owner, with guarded stock-to-native configuration handoff, deferred discovery, ten-minute idle disconnect and honest progress-resetting six-minute request semantics; portal OAuth remains on Cloudflare ([REQ-AGENT-217](mcp.md#req-agent-217-lossless-pi-mcp-adapter-migration), [REQ-AGENT-228](mcp.md#req-agent-228-owner-pi-mcp-configuration-and-discovery), [REQ-BROWSER-009](browser-run.md#req-browser-009-mcp-and-chrome-sdk-timeout-profile)).

- Record policy provenance and timing decisions in existing idle metrics logs without adding storage I/O, settings or endpoints, so fallback and timing uncertainty can be distinguished during reproduction ([REQ-OPS-017](operations.md#req-ops-017-sleepafter-fail-safe-invariants)).

- Keep valid input-based idle expiry independent of unavailable no-input startup timing while preserving conservative no-input recovery ([REQ-SESSION-004](session-lifecycle.md#req-session-004-idle-containers-sleep-after-configurable-timeout), [REQ-SESSION-034](session-lifecycle.md#req-session-034-durable-idle-baseline-survives-coordinator-reconstruction)).

- Remove the bulk extension-update command from the runtime updater while preserving Fast Start network behavior, missing configured-package restoration, model-catalog refreshes and governed image/lock delivery ([REQ-AGENT-206](agents.md#req-agent-206-fast-start-off-runtime-updates)).
- Carry the normal Dispatcher Activity/generation/profile authority through strict egress for catalogued personal-provider hosts, retaining validated generic strict forwarding for custom SDK endpoints and current owner checks without legacy credential bindings or Gateway routing changes ([REQ-OPERATOR-007](operators.md#req-operator-007-operator-aware-inference-selection), [REQ-OPERATOR-047](operators.md#req-operator-047-generic-directed-profile-admission)).
