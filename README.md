<h1 align="center">
  <img src="assets/documentation/logo-icon.svg" width="30" alt="Codeflare logo">
  Codeflare
</h1>

<p align="center"><strong>The agentic engineering engine</strong><br>Run engineering agents in your own Cloudflare account. Your team decides what ships and which systems agents can reach.</p>

<p align="center">
  <a href="https://github.com/nikolanovoselec/codeflare/releases/latest"><img src="https://img.shields.io/github/v/release/nikolanovoselec/codeflare?display_name=tag&amp;sort=semver" alt="Latest release"></a>
  <a href="https://github.com/nikolanovoselec/codeflare/actions/workflows/test.yml"><img src="https://github.com/nikolanovoselec/codeflare/actions/workflows/test.yml/badge.svg?branch=main" alt="PR Checks"></a>
  <a href="https://github.com/nikolanovoselec/codeflare/actions/workflows/codeql.yml"><img src="https://github.com/nikolanovoselec/codeflare/actions/workflows/codeql.yml/badge.svg?branch=main" alt="CodeQL"></a>
  <a href="https://github.com/nikolanovoselec/codeflare/actions/workflows/fuzz.yml"><img src="https://github.com/nikolanovoselec/codeflare/actions/workflows/fuzz.yml/badge.svg?branch=main" alt="Property-based fuzzing"></a>
</p>

<p align="center">
  <a href="#deploy-codeflare"><img src="https://img.shields.io/badge/deployment-self--operated-2563eb" alt="Self-operated deployment"></a>
  <a href="documentation/lanes/architecture.md"><img src="https://img.shields.io/badge/tenancy-single--tenant-7c3aed" alt="Single-tenant architecture"></a>
  <a href="documentation/lanes/architecture.md"><img src="https://img.shields.io/badge/runtime-Workers%20%2B%20Containers-F38020?logo=cloudflare&amp;logoColor=white" alt="Cloudflare Workers and Containers"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/delivery-spec--driven-059669" alt="Spec-driven delivery"></a>
  <a href="documentation/lanes/security.md"><img src="https://img.shields.io/badge/security-Zero%20Trust-0891B2" alt="Zero Trust security"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-BE185D" alt="PolyForm Noncommercial license"></a>
</p>

<p align="center">
  <strong><a href="https://codeflare.ch/">Visit codeflare.ch</a></strong> ·
  <a href="https://codeflare.ch/#workspace">Interactive tour</a> ·
  <a href="documentation/README.md">Documentation</a> ·
  <a href="documentation/lanes/architecture.md">Architecture</a> ·
  <a href="SECURITY.md">Security</a>
</p>

Codeflare takes a change from [intent to verified delivery](https://codeflare.ch/#delivery). You set the goal, acceptance criteria and limits. Agents work in isolated sessions with your repositories, tools and project rules. You can follow the work from your desktop or phone.

- **Software delivery:** Ask why checkout charged a customer twice. The agent can reproduce the failure, fix the retry logic and open a pull request with the specification, regression test and documentation. Independent reviewers and CI check the same revision. You decide whether to merge and deploy.
- **Infrastructure operations:** Ask which workload to migrate first. Approve the target hosts, pilot and rollback conditions. The agent can run the pilot, compare error rates and latency with the baseline, and stop before a wider rollout if the checks fail.

You choose where inference runs. Use a hosted provider or run open models on your own GPUs and CPUs with [Codeflare Inference Mesh](https://github.com/nikolanovoselec/codeflare-inference-mesh).

## Anatomy of a Codeflare session

[![Anatomy of a session: highlighted controls for navigation, chat, files and task execution](assets/documentation/workspace-anatomy.gif)](https://codeflare.ch/#workspace)

Each animation shows two sessions with the divider fixed in the middle. [Open the interactive tour on codeflare.ch](https://codeflare.ch/#workspace) to move the divider, pause playback or enlarge a view.

## Vibe & Code Mode

**Vibe Mode** lets you direct an engineering agent in plain language. You don’t need to know terminal commands to ask Pi to build a landing page, attach a design or inspect the changes in the file browser.

**Vibe Mode simplifies the interface, not the engineering.** Stay in chat for an entire migration, from mapping dependencies to checking latency after a pilot. Pi keeps the same tools, memory and permissions as in Code Mode. Your organization controls where the work runs, which systems Pi can reach and which changes need approval.

[![Vibe Mode conversations about launching a landing page and making an API discoverable](assets/documentation/workspace-vibe.gif)](https://codeflare.ch/#workspace)

**Code Mode** puts the terminal in front of you when you prefer to run commands, inspect diffs or follow test output directly. In a [supported Pi workspace](documentation/lanes/terminal-and-ide.md#pi-chat-handoff-acceptance), switch between chat and terminal with the same saved conversation.

[![Code Mode following a pull request review and investigating an HTTP timeout](assets/documentation/workspace-code.gif)](https://codeflare.ch/#workspace)

**VS Code** — Ready to put the pedal to the metal? In a running Advanced session, one click on the Visual Studio Code icon opens the full editor in your browser. You’re working on the same files as your agent, with nothing to install or configure locally. Edit the code yourself, ask Pi about a selection in Inline Chat or request a review from the editor.

[![Light and dark VS Code workspaces with Pi investigating checkout retries in the terminal](assets/documentation/workspace-editor.gif)](https://codeflare.ch/#workspace)

## Mobile

**Codeflare is mobile-native.** Open a session in your phone’s browser and direct the agent from there. You can write a follow-up while Pi is working, check which task is blocking a rollout and open the migration runbook in storage. Switch to Code Mode when you need the terminal. The commands run in the session container, so your phone needs no local toolchain.

[![Three phones showing a payment conversation, task dependencies and the switch from storage to a migration terminal](assets/documentation/workspace-mobile.gif)](https://codeflare.ch/#workspace)

## Dashboard

Start or resume a session, check resource usage and review GitHub activity and storage. Choose the default mode for new sessions in the dashboard and adjust session defaults in Settings. Code Mode adds GitHub and storage browsers below the session list.

[![Dashboard showing session shutdown, GitHub and storage browsers, and session settings](assets/documentation/workspace-dashboard.gif)](https://codeflare.ch/#workspace)

## Tasks & Graphs, Validator, Loop and Goal

Open **Tasks & Graphs** to see why a release is waiting. Here, concurrency testing depends on two changes: retry handling and the payment status customers see.

[![Tasks & Graphs tracking checkout tests and a migration plan as their dependencies appear](assets/documentation/workspace-tasks.gif)](https://codeflare.ch/#workspace)

| Control | What it does |
| --- | --- |
| **Tasks & Graphs** | See what’s running, what’s blocked and which tasks depend on one another. Ask for the execution graph to trace the path to release. |
| **Validator** | When enabled, locks the task definition. An isolated reviewer checks a sample of the work against that definition and can reopen the task for drift, extra scope or unnecessary complexity. |
| **Loop** | Continues with the next ready task. Pause it when you want to intervene. |
| **Goal** | Tracks an outcome across turns and reports completion or a blocker that needs your attention. |

### How Codeflare evaluates the work

**The agent doesn’t grade its own work.** When [task validation](https://codeflare.ch/#evaluation) is enabled, Validator checks sampled work against the locked request without the implementing agent’s conversation or tools. If a retry fix also changes refund behavior, Validator can reopen the task even when the tests pass.

At the pull request, isolated reviewers check the code, specification and documentation against the acceptance criteria. CI runs against that same revision. Accepted findings go back to the working session for correction and another review. Your branch protections and release approvals still apply.

## What the agent remembers

- **Short-term:** The current conversation keeps the failed test, the latest command output and your corrections in view.
- **Medium-term:** Saved decisions and open questions help the agent resume after the conversation fills up. In the checkout example, it can pick up the unresolved question of what happens when a payment succeeds but the response is lost.
- **Long-term:** Consolidated lessons and persistent [Vault notes](documentation/lanes/vault.md) can inform later sessions. When you add mobile checkout, the agent can recall why a retry must reuse the original payment key and which test caught the double charge.

[Follow the example across sessions](https://codeflare.ch/#memory). Available memory features depend on the agent and deployment configuration.

<a id="what-changes-when-the-agent-has-the-whole-environment"></a>

## From intent to verified delivery

<p align="center">
  <img src="assets/documentation/execution-software.gif" width="49%" alt="A Codeflare software delivery run">
  <img src="assets/documentation/execution-infrastructure.gif" width="49%" alt="A Codeflare infrastructure operation">
</p>

### Software delivery

For the checkout fix, the acceptance criterion is concrete: if a payment succeeds but the response is lost, retrying must return the original receipt without charging the customer again. Codeflare’s spec-driven workflow connects that requirement to the implementation, the test that reproduces the failure and the documentation that explains the behavior.

After an approved deployment, the agent can verify the checkout flow in the same session that produced the fix. With Cloudflare Browser Rendering configured, Browser Run can read JavaScript-rendered public pages as Markdown or use Chrome DevTools to inspect the live flow at desktop and phone sizes. Screenshots complement the [deterministic checks in CI](documentation/lanes/ci-cd.md).

### Infrastructure operations

For a migration, the plan defines which hosts the agent may reach through Zero Trust, how much traffic to move and when to stop. Start with one service and a small share of traffic. If the pilot exceeds the agreed latency limit, the agent can halt the rollout and report the measurements. Your team decides whether to proceed or roll back.

![Codeflare governed execution terminals](assets/documentation/bottleneck-grid.gif)

## Why run it in your own estate

Enterprise Codeflare is a single-tenant deployment in the customer's Cloudflare account. There is no Codeflare-operated shared execution plane that needs custody of source code, session storage, or agent credentials. The component and tenancy boundaries are documented in [Architecture](documentation/lanes/architecture.md).

Each session gets a separate ephemeral container, authenticated route, terminal set, and agent process tree. Trusted agents have broad power inside that container because useful engineering work requires it. Codeflare governs the boundaries around the work rather than pretending every shell command can be made harmless.

The customer chooses the identity provider, GitHub organization, storage regime, model routes, and egress policy. Existing branch protection and CI remain the delivery system. Destroying a session removes its transient processes and state, but it cannot undo a Git push, deployment, API call, synchronized file, or infrastructure change that already happened. [Security](documentation/lanes/security.md) documents that residual boundary.

## Bring the agent and model strategy you already have

Default, Onboarding, and SaaS deployments support Claude Code, Codex, GitHub Copilot, Pi, Google Antigravity, OpenCode, and Bash. Enterprise administrators choose from gateway-capable Pi and GitHub Copilot agents, with Bash always available.

Hosted providers can remain your default. For supported Enterprise traffic, you can use Cloudflare AI Gateway in your account to manage model routes, policies, context limits and user attribution.

**[Codeflare Inference Mesh](https://github.com/nikolanovoselec/codeflare-inference-mesh)** pools spare GPU and CPU capacity across machines you own. Deploy it separately to serve open models privately and reuse warm sessions. You can route sensitive work to your own hardware while keeping hosted models available for other tasks.

<p align="center">
  <img src="assets/documentation/inference-mesh.gif" width="46%" alt="Codeflare Inference Mesh serving an agent session">
  <img src="assets/documentation/legacy-baseline.gif" width="52%" alt="Codeflare deriving a specification baseline from an existing repository">
</p>

Existing repositories do not need a ceremonial rewrite before agents can help. `/sdd init` derives a reviewable requirements baseline and source-linked knowledge graph from the implementation. `/sdd clean` reconciles specifications that have drifted from the code.

## Enterprise control without a second control plane

Cloudflare Access protects Enterprise deployments and can federate to the customer's identity provider and groups. Per-user R2 persistence carries selected data between disposable sessions. D1 owns session lifecycle records; Workers KV holds configuration and other control-plane state. After a container stops, a later start restores selected durable files into fresh ephemeral local storage.

When configured, Strict Gateway Egress sends direct-internet HTTP, HTTPS, and WebSocket traffic through the customer's Cloudflare Gateway and denies raw TCP and UDP internet egress. It is off by default and has documented own-account Cloudflare exceptions. Enterprise GitHub and Browser Rendering credentials are injected only at their allowlisted egress boundary; one session cannot select another user's credential. See [Strict Gateway Egress](documentation/lanes/security.md#strict-gateway-egress-enterprise-mode) for the exact boundary.

`ENCRYPTION_KEY` enables AES-256-GCM protection for supported KV secrets and SSE-C for R2 objects. Governed Mode can make R2 content inspectable by customer security tooling while retaining Vault and KV secret encryption. These are technical controls, not a borrowed compliance badge. Codeflare makes no independent certification or universal audit-log claim. The storage contracts are documented in [Storage and Sync](documentation/lanes/storage-and-sync.md).

![Codeflare orchestration and agent observability](assets/documentation/observability.gif)

Engineers can follow parallel agents, current work, review outcomes, CI state, session health, synchronization, and supported model usage without taking execution away from the engineer directing it.

![Codeflare attributed cost and usage ledger](assets/documentation/cost-ledger.gif)

## The workspace an agent actually needs

Every session arrives with organizational rules, reusable skills, specialist agents, approved tools, and repository context. Context loads when needed instead of occupying every prompt. Persistent notes and knowledge graphs carry decisions across disposable runtimes.

Managed Environment curation makes that content manageable out of band. A deployment points at a private release repository, a scoped read token, and a signing key; the deployment administrator publishes a signed, immutable release on its own schedule and the startup gate checks that the environment matches the active verified release. A transient cache failure can admit the prior verified release only for the same resolved mode; fresh or mismatched environments cannot start until reconciliation succeeds.

Skills, rules, agents, and required Browser IDE extensions change without rebuilding Codeflare, and the image-baked preseed remains an independent fallback. The Worker verifies repository identity, asset digests, signature, and release sequence before any content reaches user storage; the release repository’s read token does not enter session containers. See [Managed Environment data flow](documentation/lanes/architecture.md#managed-environment-data-flow).

Codeflare's managed content is maintained privately. Deployment owners configure their own managed release repository; public contributors do not need access to Codeflare's private curation or operator repositories.

![Codeflare session preload](assets/documentation/platform-preload.gif)

In Code Mode, the classic terminal workspace offers six terminal tabs and tiling. Users may opt future sessions into a single outer Herdr surface with Herdr-owned tabs and panes. Both modes support MultiView, GitHub repository and pull-request workflows, per-user R2 persistence, and mobile-oriented terminal access without a local agent toolchain.

Advanced users choose Terminal or VS Code as the default for new sessions. Terminal sessions keep lazy Browser VS Code startup; VS Code sessions stay on the dashboard while code-server warms, then open only when the user clicks **Open**. Pi sessions receive native Codeflare Chat, editor Inline Chat, and **Review with Codeflare**. Claude sessions use Anthropic's pinned official panel. A bounded snapshot preserves theme, the selected web keyboard layout, Explorer expansion, and open files. A separate bounded extension manifest preserves eligible extension-contributed global User settings and restores them after extension registration. Credentials, authentication, settings outside these persistence boundaries, extension state, editor databases, chat history, and logs remain temporary. See [Browser IDE architecture](documentation/lanes/architecture.md) for the owned state boundary.

![Codeflare Browser VS Code workspace](assets/documentation/browser-vscode.gif)

The [Pi handoff](documentation/lanes/terminal-and-ide.md#pi-chat-handoff-acceptance) between Vibe Mode and Code Mode works independently of Browser VS Code in eligible Classic Terminal workspaces. Herdr stays on its native terminal path.

## Architecture in one minute

A Hono Worker authenticates HTTP and WebSocket traffic, serves application APIs, routes sessions, and applies control-plane policy. One Container Durable Object coordinates each session lifecycle. One Cloudflare Container provides that session's Linux environment, terminals, selected agent, and code-server process.

Workers KV stores control-plane records. Per-user R2 stores the explicitly selected persistent data. Enterprise egress interceptors keep supported credentials and model routes at the Worker boundary when their contracts require it. The detailed component model and request flows live in [Architecture](documentation/lanes/architecture.md); public API contracts live in the [API reference](documentation/lanes/api-reference.md).

## Security model and limits

Codeflare reduces standing and cross-session exposure around powerful agents. It does not claim that an unrestricted engineering agent is safe merely because it runs in a browser.

- Each session has its own container, authenticated route, lifecycle-scoped proxy token, terminal set, and agent process tree.
- Browser VS Code opens on a fixed workspace and rejects browser-supplied workspace selectors.

  The server snapshots that choice when it creates the session, so changing the future default cannot convert existing sessions. This confines navigation, not terminal commands or trusted extensions.
- Workspace synchronization is opt-in. Git remains the recommended persistence path for source code; R2 synchronization is periodic, not transactional.
- Strict Gateway Egress is optional and carries a startup-availability trade-off. Review its exceptions before treating it as a mandatory DLP boundary.
- The initial setup endpoint is public until the deployment is claimed. Complete setup promptly and protect the initialization hostname afterward.

Read [Security](documentation/lanes/security.md), [Authentication](documentation/lanes/authentication.md), and the [security policy](SECURITY.md) before approving production use. Report vulnerabilities through the private route in `SECURITY.md`, not a public issue.

## Deploy Codeflare

### Before you begin

Use a Cloudflare account that can run Workers and Containers, a GitHub fork with Actions enabled, and a Cloudflare API token with the [deployment permissions](documentation/lanes/configuration.md#cloudflare-api-token-operator). Before deployment, administrators of licensed installations complete the private [deployment quick start](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/quickstarts.md) for their selected mode. Production promotion and recovery run through reviewed GitHub workflows rather than local Wrangler commands.

### Default self-operated deployment

The public path creates a private single-tenant instance in four steps:

1. Fork this repository.
2. Configure `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as GitHub Actions secrets at the repository level or in the target deployment environment. The deployment API token needs **D1: Edit** for usage-database creation and migrations, alongside the [other deployment permissions](documentation/lanes/configuration.md#cloudflare-api-token-operator).
3. Run **Actions > Deploy > Run workflow** from `main` with the production target.
4. Open the Worker URL and complete the setup wizard for the custom domain, allowed users, administrators, R2 credentials, and Cloudflare Access resources.

The workflow provisions the Worker, KV namespace, D1 database for session records and historical usage, and session container image in your Cloudflare account. The setup wizard creates the configured Cloudflare Access application and policies. A user's R2 bucket can first be created by session startup or by browsing storage. For a shared or production deployment, configure `ENCRYPTION_KEY` before storing provider or user credentials. Production deployment belongs to GitHub Actions; `npm run deploy` is not a substitute for the reviewed workflow. See [Architecture](documentation/lanes/architecture.md#bucket-creation-and-seeding) for the resource lifecycle.

### Verify the deployment

Retain the successful Deploy run and commit, confirm public health and provider discovery on the deployed origin, then exercise the changed user path. Session changes require creating, starting, opening, and deleting a disposable session; a health response alone is not deployment evidence. The executable checks and rollback procedure live in [Development & Deployment](documentation/lanes/deployment.md#standard-deployment).

### Enterprise deployment

Deployment administrators connect the customer's Cloudflare account, Access application and groups, GitHub organization, AI Gateway, storage regime, and optional Gateway egress policy. Subscription and billing surfaces are disabled; admitted users receive full-capability sessions under the deployment's active-agent policy. Licensed deployment administrators can follow the private [Enterprise deployment runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/enterprise.md).

Exact enterprise secrets, deployment API token permissions, environment layouts, promotion checks, and rollback procedures live in the private [Codeflare deployment library](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/README.md) (access required). They are intentionally not copied into the public repository.

## Verification and release discipline

This repository uses the same delivery controls it gives to agents. PR Checks cover lint, types, audits, backend and frontend behavior, host integration, dependency review, workflow analysis, bundle limits, and Browser IDE extension package build, types and tests. The deploy-called container-image pipeline owns complete-image Browser IDE host discovery, cold readiness, process and RSS qualification. Container publication verifies content-addressed inputs, scans fixable HIGH and CRITICAL findings, and emits an SBOM and provenance for fresh images. These pipeline responsibilities are not receipts of a completed deployment. The maintained gate is documented in [CI/CD and Testing](documentation/lanes/ci-cd.md).

Published releases include deterministic source archives, checksums, keyless Sigstore bundles, and GitHub provenance. Deployment verifies the reviewed source tree before promoting Worker assets and the session image. Rollback begins from a known successful deployment and closes only when the original failed user flow passes. Release and rollback procedures live in [CI/CD and Testing](documentation/lanes/ci-cd.md) and [Deployment](documentation/lanes/deployment.md).

The verification model is documented in [CI & Testing](documentation/lanes/ci-cd.md), including distinct [security-probe](documentation/lanes/ci-cd.md#security-probes) and [load-testing](documentation/lanes/ci-cd.md#load-testing) methodology. Dated observations remain in the existing Git, PR and CI records rather than defining current product guarantees.

## Development

Start with the [contribution guide](CONTRIBUTING.md) for the public fork-to-`develop` workflow, lane-specific runtime requirements, dependency setup, and separate Workers, Node, and package suites. It distinguishes workstation commands from managed-agent execution restrictions and explains the verification evidence to include in a pull request.

Public contributions do not require access to private curation or operator repositories. Maintainers coordinate any related private changes separately; keep public source, tests, and behavior documentation in this repository.

## Documentation

- [Deployment and developer documentation](documentation/README.md) covers configuration, deployment, authentication, storage, lifecycle, CI, troubleshooting, and internals.
- [Getting Started](preseed/tutorials/Getting%20Started.md) introduces terminal sessions, persistence, and agent workflows.
- [Worked examples](preseed/tutorials/Examples/) cover specification-driven changes from small tasks through a complete application.

## License

Codeflare is licensed under [PolyForm Noncommercial 1.0.0](LICENSE). It permits the noncommercial use described in its terms. Commercial use, resale, or a paid hosted offering requires a separate written license.
