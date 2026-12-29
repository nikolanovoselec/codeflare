/**
 * Pure command-workflow data and assembly for codeflare-commands.ts.
 *
 * Extracted into a helper with no @earendil-works/pi-coding-agent dependency so the
 * injected-workflow content and the instruction assembly can be unit-tested in the backend
 * type-check + Workers test pool. codeflare-commands.ts itself imports the Pi package for its
 * command-registration types and so cannot be pulled into the backend tsc program.
 */

export const DEBUG_WORKFLOW = [
  "Systematic Debugging. Enforce root-cause investigation before any fix attempt. Use for bugs, test failures, unexpected behavior, or when previous fixes have failed.",
  "",
  "HARD GATE: do NOT propose or apply any fix before completing Phase 1. No fixes before root-cause.",
  "",
  "Phase 1 - Root Cause Investigation (before proposing any fix):",
  "1. Read error messages completely: stack traces, line numbers, error codes. Do not skip past them.",
  "2. Reproduce consistently: exact steps, every time? If not reproducible, gather more data, do not guess.",
  "3. Check recent changes: git diff, recent commits, new dependencies, config or environment differences.",
  "4. Multi-component systems: add diagnostic logging at EACH component boundary (log what enters, log what exits, verify config propagation). Run ONCE to gather evidence of WHERE it breaks, then analyze to identify the failing component.",
  "5. Trace data flow: find where the bad value originates, trace backward to the source, fix at the source not the symptom.",
  "",
  "Phase 2 - Pattern Analysis:",
  "1. Find working examples of similar code in the same codebase (use graphify_query / graphify_path to locate them).",
  "2. Compare working vs broken and list every difference.",
  "3. Read reference implementations completely, do not skim.",
  "4. Understand all dependencies, config, and assumptions.",
  "",
  "Phase 3 - Hypothesis and Testing:",
  "1. Form a SINGLE hypothesis: 'X is the root cause because Y'.",
  "2. Make the smallest possible change to test it, one variable at a time.",
  "3. Worked? Go to Phase 4. Did not work? Form a new hypothesis. Do not stack fixes.",
  "",
  "Phase 4 - Implementation:",
  "1. Write a failing test that reproduces the bug.",
  "2. Implement a single fix addressing the root cause.",
  "3. Verify the test passes and no other tests break (tests run via CI, not locally).",
  "",
  "The 3-Fix Rule: if 3 fix attempts have failed, STOP. This is likely a wrong architecture, not a failed hypothesis. Each fix revealing new problems in different places signals an architectural issue. Question the fundamentals (is the pattern sound? are we keeping it through inertia? should we refactor instead?) and discuss with the user before attempting more fixes.",
  "",
  "Red flags - stop and return to Phase 1: 'quick fix for now', 'just try changing X', 'it's probably X', 'I don't fully understand but this might work', proposing solutions before tracing data flow, 'one more fix attempt' after 2+ failures.",
  "",
  "After investigation, present: ROOT CAUSE (what and why), EVIDENCE (what you found), FIX (change addressing root cause), VERIFICATION (how to confirm it works).",
].join("\n");

export const DEPLOY_WORKFLOW = [
  "Deploy the requested target (default: integration). Use the repository's approved deployment workflow; do not build or deploy locally through this command.",
  "",
  "1. Resolve the repository, exact commit and target. Present the commit, target, pending changes and automatic deployment effects, then confirm with the user before the first write. Production requires explicit authorization. Do not dispatch again if the push already started the intended deployment.",
  "2. If a push is needed, follow the pr-workflow handover preflight, including on retries. Check PR eligibility before pushing. Use a dedicated foreground `git push origin HEAD:refs/heads/<branch>` with the literal branch and no pipes or redirects. After a qualifying push, report the result and end the turn immediately; resume only through the review boundary.",
  "3. For an eligible PR, use its review boundary and ci-monitoring to qualify the exact head. Without an eligible PR, use the repository’s approved exact-commit qualification path, including an existing deployment workflow’s fail-closed inline checks where supported. Identify superseded CI runs by repository, workflow, branch and SHA; cancel only when authorized. Never replace exact-head evidence with the latest run on the branch or block the main session on CI.",
  "4. Use the existing approved workflow for the exact commit and target. Required checks must pass before deployment steps run; if qualification is inline, confirm the dispatch pins the intended commit. Use deploy-credentials for account and credential routing. If no approved workflow exists, report the missing path; do not switch to a local build, another target, or a new credential.",
  "5. For standalone GitHub.com deployments, confirm monitoring before dispatch and follow ci-monitoring's deployment-request procedure. Attach one visible background ci-monitor per run, not the PR resolver.",
  "6. Verify the workflow outcome and deployment identity, then read the approved hostname and check the intended content or health contract. Report workflow success separately from live verification.",
].join("\n");

export const BRAINSTORM_WORKFLOW = [
  "Brainstorm. Explore a problem space before committing to a solution. Use when starting something new, facing a design decision, or when the right approach is not obvious.",
  "",
  "HARD GATE: no implementation during brainstorming. This is a thinking exercise.",
  "",
  "Step 1 - Understand the problem: what problem are we solving (not what feature are we building)? Who is affected and how? What does success look like? What constraints exist (technical, time, compatibility)? Ask clarifying questions ONE AT A TIME; do not dump a list of 10 questions.",
  "",
  "Step 2 - Explore context: how does the codebase handle similar problems today? Are there existing patterns to follow or deliberately break from? What prior art exists (search the codebase, check dependencies; use graphify_query / graphify_explain to map related code)?",
  "",
  "Step 3 - Generate options: present 2-3 distinct approaches. For each give: How it works (2-3 sentences), Pros (bullets), Cons (bullets), Complexity (low/medium/high), Files touched (key files). Do NOT recommend one yet; present them neutrally.",
  "",
  "Step 4 - Trade-off discussion: ask the user which trade-offs matter most (speed of implementation vs long-term maintainability; minimal change vs proper solution; user-facing impact vs internal cleanliness).",
  "",
  "Step 5 - Recommendation: after hearing the user's priorities, recommend ONE approach with reasoning. If the user agrees, hand off to Plan Mode for implementation planning. If the user wants changes, revise and present again.",
].join("\n");

export function commandInstructions(slash: string, workflow: string, input: string): string {
  return [slash, "", workflow, "", `User input: ${input}`].join("\n");
}

export function deployTarget(args: string): string {
  return args.trim() || "integration";
}

export default function () {
  // Helper module only; loaded by the Pi extension scanner as a no-op extension.
}
