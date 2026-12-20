## After a qualifying boundary

Use only the supplied plan in its designated turn. Never launch from this reference alone.

1. If an eligible launch plan starts a later turn, launch all listed reviewers with `run_in_background: true`, `inherit_context: false`, and the exact supplied `review_range` marker in every prompt.
1. Immediately follow those reviewer calls with the same plan's CI wave when present. CI is the last launch. End the turn; required CI must finish before joint triage.
1. Immediately implement and test ready, authorized tasks in isolation while review or CI runs. Keep the reviewed checkout clean through triage and acknowledgement.
1. Wait for every named reviewer and required terminal CI result before triage. Submit local Pi triage through `submit_review_triage`; the tool posts the table. Follow a protected Operator plan’s own contract. Do not change files or Git state. End the turn immediately after triage so agent-end enforcement can acknowledge the reviewed head from live session state; settled enforcement is the fallback.
1. In the next turn started by the queued Remediation follow-up, apply only accepted review fixes and integrate separately authorized user work. Respect user holds, separation and no-autofix instructions. Only the root may commit and push the verified batch. Push once, never fixes first. Skip the push when neither exists. Stay on the reviewed PR head branch (`develop` for `develop` → `main`); never create a separate branch or PR.

No open PR targeting `main`/`master`/`develop`, or no JSON request from the resolver, means no automatic CI monitor. Do not relaunch an aborted monitor automatically. A later extension-issued boundary plan or explicit user request is the only other launch path.
