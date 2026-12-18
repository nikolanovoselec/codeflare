## Conservative JUDGMENT auto-resolution (unleashed only)

When unleashed mode encounters a JUDGMENT call, it never picks a winner that overwrites intent:

| JUDGMENT type | Conservative resolution |
|---|---|
| Doc-vs-spec conflict | Preserve both sides and record the exact conflict in the live queue. Resolve only from a directly applicable authorized decision; do not invent a documentation Status field or demote implementation merely because evidence is ambiguous. |
| Oversized REQ by **line count** (>50 lines, bloated by implementation prose) | Shrink in place — extract implementation prose to the relevant lane file (`documentation/lanes/{file}.md` nested, `documentation/{file}.md` flat), leave Intent + AC verbatim. **This row does NOT cover oversize-by-AC-count.** REQs with >7 ACs are handled deterministically by `spec-enforce-ac` § Splitting by sub-feature (which DOES auto-split in `auto`/`unleashed`); they never enter the JUDGMENT path. |
| Deprecated REQ | Follow `spec-enforce`'s single deletion/successor rule. Preserve live clauses in the successor; retain only a one-line never-built idea in Out of Scope. Unclear removal authority escalates without deletion. |
| Truly ambiguous content | Preserve the contract and status; record the precise unanswered question, evidence and blast radius in triage. Actual implementation/coverage defects follow the shared Status rules, not uncertainty alone. |
| CQ-SOURCE Truth findings (anchor orphaned, value drift) | Repair a stale/missing locator or metadata from verified bodies and an unambiguous owner/accepted contract. For genuine behavior-versus-contract conflicts, use the applicable decision; otherwise block for that decision, never guess or weaken the contract. |

The user comes back to new commits on the current branch, inspects per-category commits and the triage file, and can `git revert <sha>` per-category. No PR, no merge step.
