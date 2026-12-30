---
name: ship
description: Guide new projects from idea to delivery. Coordinate requested pushes, releases, and deploys.
version: 3.0.0
---

# Ship: Project delivery router

Start before the first question, task list, design or code. For a new project, including a Codeflare operator, read [the brief](references/brief.md) now, even for discovery only. Ship owns the brief, routing, progress and delivery; specialists own their work and hand back to Ship. Read only the skills needed. Use known installed paths or, in Pi, discover a skill via `capability` and follow its `Next:` instruction. Use plain language, native tools and approved checks. CI owns builds and suites where local execution is blocked.

| User asks for | Start here |
|---|---|
| Codeflare operator or Dispatcher | For new work read the brief first. Use [operator authoring](../operator-authoring/SKILL.md) for the job and its connection gates, not the website phases. Reuse this delivery workflow for authorized repository publication. |
| New project: “I want to make a website” or “Build me an app” | Start with Phase 1. Resolve delivery before building. |
| Extend and release: “Add this feature and ship it” | Inspect the repo and affected behavior. Resolve only the change and any missing release decisions. Keep the existing stack, design and release setup; use the build checks, then the requested delivery phases. |
| Publish, push or deploy existing work | Inspect repo and release state. Start at the first unfinished prerequisite; reuse existing checks, branch rules and approved destinations. Don't restart design or build unless needed for delivery. Deploy-only does not authorize repo creation. |
| Extend or fix an existing project without a release request; advice or draft only | Follow the repository workflow and relevant specialists directly. No Ship questionnaire or remote work. |

For a plan only, complete discovery, use `planning`, deliver the plan and stop. When the user explicitly requests questions and tasks but no implementation, finish the interview and queue the tasks. Do not draft copy, create project files or launch the build. For work in progress, resume the unfinished phase rather than restarting discovery.

Keep a short delivery record: project and brief; approved destination(s) and audience; next unfinished step; verified repo/commit and live URL/release as available. Carry it through replies, specialist handoffs and background waits. A progress update, “OK,” or deferral of one feature isn't a stop or approval of a new action. Continue all authorized steps unless the user pauses, a required gate is pending, or only the user can resolve a specific blocker. If one destination is blocked, keep the other authorized work moving where safe.

## Select only applicable phases, in order

1. New or unresolved project: [agree on the brief](references/brief.md). Keep GitHub and website approvals separate. No remote action by default.
2. For a live website, verify the approved management account, hostname binding, ownership and audience. If not settled, use [hostname selection](references/hostname.md). Never substitute Browser Run's account or take over another binding.
3. Build and verify below. Reuse existing evidence only for the same target and revision.
4. Only for approved GitHub delivery: [publish](references/publish.md). Complete Advanced Pi `pr-workflow` handover before every managed push. After a qualifying push report it and end the turn immediately. Resume only as the boundary permits.
5. For approved deployment: [deploy](references/deploy.md). Read and satisfy its prerequisites **before** a push that could deploy. Verify a triggered release instead of deploying twice.
6. Hand off only verified outcomes below. Reconcile uncertain mutations before retrying; stop at missing authorization.

## Phase 3: Build and check the project

Route only what changes:

- **Architecture:** Honor the existing or explicitly selected stack. Use `cloudflare-stack` for a new Cloudflare stack choice, with the agreed brief. For an extension, trace affected callers, data, tests and integrations first; avoid unrelated migrations or dependencies.
- **Visual work:** Load `design` first for new or changed interfaces, then follow its chosen platform owner. Keep the incumbent direction, components and tokens for incremental work. Use the design router's own boundary for choosing one art-direction owner; don't stamp generic templates or Codeflare branding onto the product. Non-visual work skips design.
- **Implementation:** Build the requested primary flow with real content and controls, appropriate error/empty states, responsive layout and keyboard accessibility where applicable. Use repository skills and checks for the affected area; don't invent features or redesign out of scope.
- **Finish:** After implementation, load `impeccable` when available for critique and bounded finishing, not as a second source of art direction. Check changed user flows at relevant viewports with an authorized browser and record what was actually observed. If optional tools are unavailable, preserve the agreed direction, perform the supported checks and state the gap. Never install a replacement or declare an unobserved pass.

Give each specialist only the agreed brief, existing constraints and its output. Resume here with its findings; do not turn a specialist handoff into a new user questionnaire.

If a push would trigger deployment, resolve the delivery path before pushing. Use Phase 5's checks for any authorized workflow deployment. Do not push to a branch that would deploy outside the approved path, target or audience.

For a website, inspect the final version after wiring links and forms. At phone and desktop sizes check readable copy, clipping, focus and the primary action from entry to destination. Use supported browser previews and workspace paths, not a blocked local file URL or a helper outside browser access. A sign-in wall proves navigation, not a successful inquiry.

**Advance:** Verify the primary flow and available checks. Stage only the intended public assets in a dedicated directory for static sites. If CI needs a push, prepare that push and wait for any required result before deploying. A blocked local preview isn't a build failure: use an approved browser/CI path and report which checks remain unavailable. Never bypass a guard.

## Phase 6: Verify and hand off

For a website, read back the target binding and deployed revision. Check the exact approved HTTPS URL as the intended audience, not a preview or `workers.dev` substitute. Verify recognizable release content and a required asset. For a new website, repeat the primary interaction at phone and desktop sizes on that URL; a green deploy or HTTP 200 alone isn't proof of the intended site. Use an authorized browser for visual claims; report limits honestly.

Hand off each selected outcome explicitly: **Project** (local path and README), **GitHub** (repository URL, branch and verified commit, or why pending), **Website** (verified URL, release and check, or why pending). Say whether future pushes deploy automatically; direct deploy does not set that up. If a gate is still running, use background monitoring and resume on its result. If blocked, give the failed operation, what is already complete and the one action needed to resume. Don't mark the job complete with a selected outcome missing.

## Cleanup is separate

An instruction to take a site offline is not permission to delete its GitHub repo, local files or bound data. If asked to clean up, identify the selected Worker, repo, local checkout and resources separately. Explain the impact, require explicit authorization for the exact destructive actions, and verify each result. Never infer deletion authority from a questionnaire default or a publishing request.
