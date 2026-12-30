# Agree on the job

Use for a new Dispatcher or changed behavior. Inspect existing settings and reuse decisions already supplied. A local implementation needs no domain, hosting, provider, credentials or repository publication choice.

Use the native questionnaire (Pi: `ask_user_question`; otherwise the host's structured question tool). Group just the unresolved choices; offer concrete alternatives and leave room for a custom answer. If unavailable, ask one specific question in chat. Don't ask about plumbing. An automatic answer keeps its provenance; cancellation, silence or error supplies no answer. Stop on cancellation.

- **Outcome and trigger:** What should someone learn or see changed? Manual only, or also every chosen interval? An hour means 3,600 seconds, not “at the top of the hour”.
- **Inputs and sources:** What stays fixed in installation settings? What may the invoker supply? Which repository, API records or permitted documents support the answer? A timer has no interactive input.
- **Effects and approvals:** Is a report sufficient? If not, name the exact allowed target, operation, approval condition, unique identity and positive evidence of success. Keep writes out unless explicitly required and supported. A human approval that the host cannot enforce is a reason to return a proposal, not to auto-approve it.
- **Result and exceptions:** Which fields and evidence are required? Distinguish no work, denial, incomplete evidence, interrupted writes and isolated item failures. Decide what stays pending and when to stop.

Summarize in the user's terms: “Every 24 hours, summarize the configured project's latest stable release, cite one exact line and return a report without posting it.” Identify any unresolved dependency. For discovery or planning only, stop. For a requested build, implement only the agreed behavior. Delivery needs its own authority.
