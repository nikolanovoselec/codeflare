---
name: ship
description: Guide new projects from idea to delivery. Coordinate requested pushes, releases, and deploys.
version: 3.0.0
---

# Ship: Project delivery router

Start before design or code. Ship owns the brief, routing, progress and delivery; specialists own their work and hand back to Ship. Read only the skills needed. Use known installed paths or, in Pi, discover a skill via `capability` and follow its `Next:` instruction. Use plain language, native tools and approved checks. CI owns builds and suites where local execution is blocked.

| User asks for | Start here |
|---|---|
| New project: “I want to make a website” or “Build me an app” | Start with Phase 1. Resolve delivery before building. |
| Extend and release: “Add this feature and ship it” | Inspect the repo and affected behavior. Resolve only the change and any missing release decisions. Keep the existing stack, design and release setup; use the build checks, then the requested delivery phases. |
| Publish, push or deploy existing work | Inspect repo and release state. Start at the first unfinished prerequisite; reuse existing checks, branch rules and approved destinations. Don't restart design or build unless needed for delivery. Deploy-only does not authorize repo creation. |
| Extend or fix an existing project without a release request; advice or draft only | Follow the repository workflow and relevant specialists directly. No Ship questionnaire or remote work. |

For a plan-only request, load `planning`, deliver the plan, then stop. For work in progress, resume the unfinished phase rather than restarting discovery.

Keep a short delivery record: project and brief; approved destination(s) and audience; next unfinished step; verified repo/commit and live URL/release as available. Carry it through replies, specialist handoffs and background waits. A progress update, “OK,” or deferral of one feature isn't a stop or approval of a new action. Continue all authorized steps unless the user pauses, a required gate is pending, or only the user can resolve a specific blocker. If one destination is blocked, keep the other authorized work moving where safe.

## Phase 1: Agree on the brief

Use the structured questionnaire for unresolved decisions. In Pi, activate `ask_user_question` by exact name through `capability` if hidden; in Claude use `AskUserQuestion`. Inspect the live schema. Ask up to four plain-language questions per batch, with two to four distinct options each. Put one grounded recommendation first, label it `(Recommended)`, and explain why. Use the tool's built-in custom answer; don't add an “Other” option. If a runtime has no questionnaire, state that and offer the same concise choices in chat. A timeout, cancellation or error is not a manual answer and cannot supply authorization for a protected action.

- **Project name:** Ask “What should we call your project?” for a new unnamed project. Recommend a natural name based on the brief and invite a custom name. If none is supplied, infer a name from the agreed requirements; do not ask again. Keep the display name separate from its lowercase, hyphenated repository slug.
- **Requirements:** For a new build or material gaps, guide the user through who it is for, what they need to accomplish, and the smallest useful first release. Ask about saved data, sign-in or public access only when they change what you build or expose. Recommend a concrete first slice instead of asking users to choose frameworks or services. Skip decisions already answered.
- **Delivery:** Ask early, before building: “How should I deliver the first version?” For a new site intended for visitors, recommend **Private GitHub + live site (Recommended)**, then offer **Private GitHub only**, **Live site only**, and **Keep it local**. Explain that GitHub saves the source privately, while the site has its own audience. Adapt choices to the request; don't ask again if the user already decided. A build request alone authorizes no remote write. Don't infer GitHub publication from “deploy,” or deployment from “push.”

Once the user has supplied the brief and delivery choice, play them back in one sentence and continue without asking again. If delivery isn't settled, don't treat silence or cancellation as a choice. Keep optional details out of the critical path: if contact details are deferred, omit the contact action or agree on the smallest truthful alternative; don't publish a dummy link or stop the project. If an empty workspace was explicitly selected for building, create an isolated project folder. If asked only to publish an empty project, say what is missing; don't create an empty repo. Clone only the selected repository, in the foreground with visible progress and no timeout.

**Advance:** Record the brief, project name, and separately approved GitHub/website choices. Begin read-only destination discovery, then build; unresolved access need not stall local work.

## Phase 2: Choose the website address

Skip hostname setup for local or GitHub-only work. For a requested Cloudflare website, load `deploy-credentials`. Use the connected management account, never the Browser Run account as a guess. Reuse an existing approved binding after verifying ownership. Otherwise read the account’s [active zones](https://developers.cloudflare.com/api/resources/zones/methods/list/) (`GET /client/v4/zones`, paginated) before asking about domains. If multiple accounts are plausible, ask which one to use. Distinguish an empty list, permission denial, and a failed request.

1. Ask **“Which domain should the site use?”** in the questionnaire. Offer live eligible domains and recommend one that fits the brief. If there are more than fit the tool's option limit, offer to see more; validate a custom answer against the live list. If no custom domain is usable, explain why and offer to resolve access or explicitly choose the Cloudflare `workers.dev` address where supported. Do not switch destinations silently.
2. Ask **“What should go before `<domain>`?”** Recommend a free subdomain derived from the project slug, show the full address, and allow a custom choice. Validate a single DNS label (letters, digits and hyphens; no leading or trailing hyphen), join it to the selected domain, and check the exact hostname for conflicting DNS records, routes or domain bindings. Reuse only a verified mapping to this project. If occupied by another service or unverifiable, do not overwrite it; offer another checked subdomain.
3. Put the full hostname and intended audience in the questionnaire before deployment. An explicit choice authorizing deployment to that address is enough; do not ask again unless the target changes. A guessed, timed-out or skipped choice cannot authorize hostname or DNS changes. Preserve an already approved hostname; do not ask twice.

**Advance:** Record the full approved hostname and audience, or the specific missing deployment prerequisite. In parallel, for a requested private push verify the GitHub owner with `gh api user --jq .login` or validate the approved organization or existing remote. Don't create anything during discovery.

## Phase 3: Build and check the project

Route only what changes:

- **Architecture:** Honor the existing or explicitly selected stack. Use `cloudflare-stack` for a new Cloudflare stack choice, with the agreed brief. For an extension, trace affected callers, data, tests and integrations first; avoid unrelated migrations or dependencies.
- **Visual work:** Load `design` first for new or changed interfaces, then follow its chosen platform owner. Keep the incumbent direction, components and tokens for incremental work. Use the design router's own boundary for choosing one art-direction owner; don't stamp generic templates or Codeflare branding onto the product. Non-visual work skips design.
- **Implementation:** Build the requested primary flow with real content and controls, appropriate error/empty states, responsive layout and keyboard accessibility where applicable. Use repository skills and checks for the affected area; don't invent features or redesign out of scope.
- **Finish:** After implementation, load `impeccable` when available for critique and bounded finishing, not as a second source of art direction. Check changed user flows at relevant viewports with an authorized browser and record what was actually observed. If optional tools are unavailable, preserve the agreed direction, perform the supported checks and state the gap. Never install a replacement or declare an unobserved pass.

Give each specialist only the agreed brief, existing constraints and its output. Resume here with its findings; do not turn a specialist handoff into a new user questionnaire.

If a push would trigger deployment, resolve the delivery path before pushing. Use Phase 5's checks for any authorized workflow deployment. Do not push to a branch that would deploy outside the approved path, target or audience.

**Advance:** Verify the primary flow and available checks. Stage only the intended public assets in a dedicated directory for static sites. If CI needs a push, prepare that push and wait for any required result before deploying. A blocked local preview isn't a build failure: use an approved browser/CI path and report which checks remain unavailable. Never bypass a guard.

## Phase 4: Push to private GitHub

Do this only when the user authorized GitHub publication. Use the selected repository and branch if there is already an authorized remote; don't change its visibility or overwrite unrelated work. For a new remote, use the managed GitHub connection and verify the actual owner before creating anything. If access is missing, load `deploy-credentials` and follow the supported connection flow. Do not request secrets in chat or ask for delete permissions to publish. Use HTTPS and the user's GitHub noreply Git identity for new configuration; preserve existing valid settings.

1. **Write the README.** Create or improve `README.md` before the first push. Lead with the chosen project name, what it does, and who it's for. Include the implemented features, actual setup/run and test commands, and deployment instructions when applicable. Link the live URL only once verified. Preserve useful existing instructions and licenses; don't invent badges, screenshots, features, or public links. Keep it concise and professional.
2. **Prepare the commit.** If the project is not tracked yet, initialize Git in its own directory on `main`; do not reinitialize an existing repository. Stage only the intended files. Review the staged diff for secrets, private data, build artifacts, and unrelated changes; use project-level ignore rules where needed. Never push exposed data or work you are not authorized to share. Commit the intended changes and honor branch protection and the project's review workflow.
3. **Create privately.** Validate the owner and slug. From the project root with no `origin`, use `gh repo create "$owner/$slug" --private --source=. --remote=origin` (without `--push`). On a confirmed collision, leave the existing repo untouched, select a related unused slug within a bounded number of attempts, and keep the display name. On a timeout or ambiguous write, read back the exact repo first; don't assume a collision or create duplicates. Verify the owner, remote and `PRIVATE` visibility with `gh repo view "$owner/$slug" --json nameWithOwner,visibility,url` before pushing.
4. **Push and verify.** In Advanced Pi, read `~/.pi/agent/skills/pr-workflow/SKILL.md` and complete its **Session handover before a push** preflight for the approved remote and branch. This applies to the first push to a new repository even without a PR, including GitHub plus live delivery. Check workflows before pushing; preserve branch rules and don't trigger an unauthorized deployment. Push the approved branch (`git push origin HEAD:refs/heads/<branch>` in Advanced Pi; otherwise `git push -u origin HEAD` when it is the intended branch). After a qualifying protected-PR push, report only the push result and end the turn without another tool call. Resume verification and authorized delivery when the existing review workflow allows it. For a nonqualifying push, verify immediately. Compare the remote SHA with the intended commit using `git ls-remote`. Record the private URL and commit. Don't report a repo as delivered merely because it exists.

**Advance:** GitHub-only work goes to handoff. For both destinations, normally finish GitHub first, then deploy the verified commit. If GitHub is blocked and direct deployment is independently approved and not gated on the push, deliver the site and keep GitHub explicitly pending. Website-only work skips this phase.

## Phase 5: Deploy the agreed release

**Default: deploy directly through the connected Cloudflare account.** Use the approved project command or managed tool that can upload the release and attach the exact hostname. Required checks and existing required deployment workflows still apply. Don't create Actions deployment workflows or secrets unless requested. A successful domain read proves read access, not upload or hostname authority.

**Only if the user requests GitHub Actions setup:** Ask in the questionnaire, “Do you have access to a Cloudflare API token that can deploy this project?” unless a working CI credential is already verified. If they don't have one or aren't sure, recommend direct deployment through their connection instead. Do not abandon their workflow request or switch paths without their choice. If they proceed with Actions, use the [workflow templates](references/workflow-templates.md) and have them add an appropriately scoped token to the confirmed repository's GitHub Actions secrets securely. Never ask for the token in chat, copy a managed placeholder, or overwrite a working secret. A token variable or secret name alone is not proof of access. Obtain explicit authorization for credential changes, production, billing, user data, and destructive actions.

- Reuse the repository's Wrangler config and required checks. For a new Workers setup, consult [Wrangler templates](references/wrangler-templates.md). Adapt to the actual entry point and assets. Do not publish the repo root as static assets. Keep pinned project tooling; for new tooling use the latest compatible stable release from its authoritative source. Don't switch a working workflow just to use the template.
- For the website address chosen in Phase 2, wire that exact hostname into the existing deployment configuration. If this Worker is the origin, use a [Workers Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) with `custom_domain: true` in the target Wrangler route; preserve other routes and bindings. Keep existing hosting for sites using a different Cloudflare product, following its official custom-domain workflow. Recheck hostname ownership and conflicts before triggering deploy, including a push that triggers it. Use the approved deployment path to attach the hostname automatically; Cloudflare manages DNS and TLS for a Workers Custom Domain. Do not add a separate DNS record, enable takeover options, or confirm replacement of unrelated routing. A missing write grant is a specific blocker, not permission to switch targets or ask for broad credentials.
- Only set up bindings the code needs. Verify exact resource/account identities before reusing D1, R2 or KV. Provision only authorized resources, and apply required D1 migrations once through the project's migration path, not both locally and in CI. Use the declared Durable Object migrations; do not create separate resources for them.
- Keep required checks before deployment. Run real tests through CI; never remove a failing real test to get a green run. Match CI to the intended workflow, branch and commit, not the latest run in the repo; record the release identity for direct deployments too. Use background monitoring and report inconclusive or failed results plainly. Do not force promotion or replay an uncertain mutation.

If code or config changes after the push, verify the new remote commit and rerun its required checks. Don't dispatch again if the approved push already started deployment.

**If a command is blocked or fails:** Check the exact operation, account and response. A CLI guard or one unsupported credential transport does not make the deployment unavailable. Follow [direct deployment recovery](references/wrangler-templates.md#direct-deployment-recovery) for a supported path on the same product and target. Read back uncertain writes before retrying. Keep working while you have a safe next step; escalate only a verified access, authorization or platform blocker.

**Advance:** Record the deployed revision and hostname binding. Queued work, pending DNS/TLS or a successful upload without the approved binding isn't live.

## Phase 6: Verify and hand off

Read back the target binding and deployed revision. Check the exact approved HTTPS URL as the intended audience, not a preview or `workers.dev` substitute. Verify recognizable release content and a required asset or primary action; a green deploy or HTTP 200 alone isn't proof of the intended site. Use an authorized browser for visual claims; report limits honestly.

Hand off each selected outcome explicitly: **Project** (local path and README), **GitHub** (private URL, branch and verified commit, or why pending), **Website** (verified URL, release and check, or why pending). Say whether future pushes deploy automatically; direct deploy does not set that up. If a gate is still running, use background monitoring and resume on its result. If blocked, give the failed operation, what is already complete and the one action needed to resume. Don't mark the job complete with a selected outcome missing.

## Cleanup is separate

An instruction to take a site offline is not permission to delete its GitHub repo, local files or bound data. If asked to clean up, identify the selected Worker, repo, local checkout and resources separately. Explain the impact, require explicit authorization for the exact destructive actions, and verify each result. Never infer deletion authority from a questionnaire default or a publishing request.
