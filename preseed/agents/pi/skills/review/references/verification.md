## Phase 7: External LLM verification (root session only when --verify-high)

Use only an authorized external-consult surface verified in this Pi session; never assume a tool name or infer disclosure permission from availability.

**Availability gate:** if disclosure is authorized, the files are safe to share and an external-consult surface is available in this Pi session, the root session runs the verification below without launching a subagent. Otherwise SKIP Phase 7: state the actual reason in one line, carry every surviving HIGH/CRITICAL Real Finding (and all MEDIUM + Tech-Debt-Surfaced) forward to Phase 8 unchanged from `10-real-findings.md`, and proceed. Never hard-fail on the tool's absence.

When all gates pass, the root session verifies all eligible non-DEEP-only HIGH and CRITICAL findings in **2 batched calls total** (one per provider family, all eligible findings in a single prompt). Never one call per finding - cost scales linearly and burns context with N x 2 responses when one batched response per family carries the same information.

Prompt:

```
You are verifying HIGH and CRITICAL real findings using an external-consult tool
surface. Your goal: 2 external calls TOTAL (one per provider family), each
containing all eligible non-DEEP-only findings batched into a single prompt with all relevant source
files attached via the tool's file/attachment parameter. Do NOT call once per finding.

1. Read [REVIEW_DIR]/10-real-findings.md - extract ALL HIGH and CRITICAL findings
   from the "## Real Findings" section (NOT Tech-Debt-Surfaced; those are
   deliberately demoted). EXCLUDE findings whose raw IDs are ALL DEEP-*
   (deep-reviewer-only, no other agent flagged the same issue). Rationale:
   verifying a DEEP-* finding requires sending the relevant sdd/{domain}.md REQ
   body alongside the impl source; that context inflates the prompt and costs more
   than the second opinion is worth - the deep-reviewer agent is already a strong
   model with a tight verification prompt, and its findings carry structured
   AC text / Impl behavior / Evidence / Confidence fields that let the user spot
   hallucination during Phase 8. Cross-agent DEEP findings (deep-reviewer +
   code-reviewer on the same line) ARE included - the non-DEEP agent's finding
   carries the batch through Phase 7.

   If the extracted set is empty (zero HIGH/CRITICAL, or every HIGH/CRITICAL is
   DEEP-only):
     a. Copy [REVIEW_DIR]/10-real-findings.md verbatim to
        [REVIEW_DIR]/11-llm-verified.md so MEDIUM Real Findings, Tech-Debt-Surfaced,
        and DEEP-only HIGH/CRITICAL findings all survive into Phase 8.
     b. Append a "## LLM Verification" section with the line:
        "Skipped - no non-DEEP HIGH/CRITICAL findings to verify."
     c. EXIT. Do NOT make any external call.

2. Build the unique source-file set: walk each eligible finding's location field, collect
   distinct file paths; for cluster findings take ALL locations. These are attached
   to the external call so the model has the actual source - do NOT inline code in
   the prompt body, only cite file:line references.

3. Build a single batched prompt at [REVIEW_DIR]/.llm-verify-prompt.md with:
   # Verify N HIGH/CRITICAL code review findings
   For each finding return one of three verdicts:
     - CONFIRMED: agree the finding is real; provide a concrete code-level fix
     - REFUTED: explain why this is a false positive (cite specific code or context)
     - UNCERTAIN: state what additional context you'd need
   Output as a JSON array, one object per finding:
     [{"id": "<canonical-id>", "verdict": "CONFIRMED|REFUTED|UNCERTAIN",
       "reason": "<3 sentences max>", "fix": "<diff or null if refuted>"}]
   ## Findings
   ### <canonical-id-1>: <one-line title>
   - Severity: HIGH|CRITICAL
   - Location: path/to/file.ts:123
   - Description: <2-4 sentences from 10-real-findings.md>
   ### <canonical-id-2>: ...

4. Write that prompt to disk. Make the external call TWICE - once per provider
   family - attaching [REVIEW_DIR]/.llm-verify-prompt.md FIRST then the deduplicated
   source-file paths. The prompt/instruction field carries only a short directive
   ("Read .llm-verify-prompt.md, the first attached file, and verify each listed
   finding against the source files that follow. Return the JSON array specified in
   the prompt file."); file content goes via the attachment parameter, not pasted
   into the prompt body.
   Model selector - use FAMILY NAMES ONLY, never pin a specific version:
     - Call 1: provider family "openai" (resolves to the latest GPT server-side)
     - Call 2: provider family "gemini" (resolves to the latest Gemini server-side)
   Pinning concrete model IDs is wrong - they go stale within weeks. Let the surface
   maintain the latest-per-family mapping. Run the two calls concurrently if permitted.

5. Parse each response's JSON. For each finding, combine the two verdicts:
   - BOTH refute -> LLM-REFUTED; remove from the verified list
   - BOTH confirm -> enrich with the better of the two fix proposals
   - DISAGREE -> keep active, note both verdicts
   - One call fails -> LLM-PARTIAL on all findings, keep active. Do NOT retry the
     failed call. The 2-call budget is a hard cap that includes failures.
   - Both calls fail -> LLM-UNAVAILABLE on all findings, keep active. Do NOT retry.

6. Write [REVIEW_DIR]/11-llm-verified.md (its OWN file - do NOT rewrite
   10-real-findings.md):
   - Copy 10-real-findings.md's header verbatim, plus the Tech-Debt-Surfaced
     section verbatim (Tech-Debt is not externally verified)
   - Replace the "## Real Findings" section with the verified list. Findings
     excluded from verification (DEEP-only HIGH/CRITICAL) carry through unchanged
     with a one-line marker "External verification: skipped (DEEP-only; behavioral
     verification by Phase 3 deep-reviewer is the verification record)."
   - Drop LLM-REFUTED findings entirely
   - Add verdicts and fix proposals to surviving non-DEEP-only findings
   - Append a "## LLM-Refuted Findings (removed)" section listing removed findings
     with each provider's refutation reasoning

7. Delete [REVIEW_DIR]/.llm-verify-prompt.md (it was scratch).

Cost contract: this whole phase MUST be exactly 2 external calls regardless of how
many findings there are. No retries. If you are about to make a 3rd call, stop and re-batch.
```

After the root completes verification, read the first ~30 lines of `$REVIEW_DIR/11-llm-verified.md` and print them.

**Orchestrator check:** If the surviving Real Findings count is 0 AND Tech-Debt-Surfaced is 0, output "Clean review - no actionable findings after external verification" and STOP.
