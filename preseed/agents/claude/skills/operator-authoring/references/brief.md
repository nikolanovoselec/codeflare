# Agree on the job

Translate a business request into application behavior. These examples are not instructions to run anything.

- **“Review Renovate PRs every hour.”** Confirm repository, eligible PRs, evidence and whether to report, comment or merge. An interval is not write permission. With approval, start from the matching Renovate application when available. Put bot identity, discovery window, checks, exact-head deduplication and verdict rules in TypeScript. Use protected GitHub reads, isolated assessments, original evidence and atomic claims. Require separate authority for comments and guarded merges, positive readback and reconciliation before further writes. Test simultaneous manual/timer runs, changed heads, lost replies and revoked access. Set 3,600 seconds; leave automation off until authorized.
- **“Summarize the latest stable release each day.”** Use the release brief with a 24-hour interval, read-only GitHub access and inference. Validate the quote against the saved source; no publication or write grant.
- **“Run the repository’s native test suite before deciding.”** A checkout and shell are outside Dispatcher. Explain Conductor and stop. For a missing API, describe the input, intended effect and permission boundary in a feature request. Never request a wider grant to simulate it.

Use for a new Dispatcher or changed behavior. Inspect existing settings and reuse decisions already supplied. A local implementation needs no domain, hosting, provider, credentials or repository publication choice.

Use the native questionnaire (Pi: `ask_user_question`; otherwise the host's structured question tool). Group just the unresolved choices; offer concrete alternatives and leave room for a custom answer. If unavailable, ask one specific question in chat. Don't ask about plumbing. An automatic answer keeps its provenance; cancellation, silence or error supplies no answer. Stop on cancellation.

- **Outcome and trigger:** What should someone learn or see changed? Manual only, or also every chosen interval? An hour means 3,600 seconds, not “at the top of the hour”.
- **Inputs and sources:** What stays fixed in installation settings? What may the invoker supply? Which repository, API records or permitted documents support the answer? A timer has no interactive input.
- **Effects and approvals:** Is a report sufficient? If not, name the exact allowed target, operation, approval condition, unique identity and positive evidence of success. Keep writes out unless explicitly required and supported. A human approval that the host cannot enforce is a reason to return a proposal, not to auto-approve it.
- **Result and exceptions:** Which fields and evidence are required? Distinguish no work, denial, incomplete evidence, interrupted writes and isolated item failures. Decide what stays pending and when to stop.

Summarize in the user's terms: “Every 24 hours, summarize the configured project's latest stable release, cite one exact line and return a report without posting it.” Identify any unresolved dependency. For discovery or planning only, stop. For a requested build, implement only the agreed behavior. Delivery needs its own authority.
