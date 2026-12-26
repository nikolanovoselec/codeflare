<h1 align="center">
  <img src="assets/documentation/logo-icon.svg" width="30" alt="Codeflare logo">
  Codeflare
</h1>

<p align="center"><strong>The enterprise-first agentic engineering engine</strong><br>Run Codeflare in your own Cloudflare account. Your organization controls access, model routing and releases.</p>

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
  <a href="#default-self-operated-deployment">Default deployment</a> ·
  <a href="#enterprise-deployment">Enterprise deployment</a> ·
  <a href="documentation/README.md">Documentation</a> ·
  <a href="documentation/lanes/architecture.md">Architecture</a> ·
  <a href="SECURITY.md">Security</a>
</p>

Codeflare runs engineering work in isolated sessions on your infrastructure. In Enterprise mode, Pi is the agent runtime. Your platform team chooses which repositories, models and systems Codeflare can reach. Your team sets the acceptance criteria and decides when to release.

- **Software delivery:** Ask Codeflare why checkout charged a customer twice. It can reproduce the failure, fix the retry logic and open a pull request with the specification, regression test and documentation. Independent reviewers and CI check the same revision before your team decides whether to merge.
- **Infrastructure operations:** Ask Codeflare which workload to migrate first. Approve the target hosts, pilot and rollback conditions. Codeflare can run the pilot, compare error rates and latency with the baseline, and stop before a wider rollout if the checks fail.

[See how delivery works](https://codeflare.ch/#delivery) · [Run open models on your own hardware with Codeflare Inference Mesh](https://github.com/nikolanovoselec/codeflare-inference-mesh)

## Anatomy of a Codeflare session

[![Anatomy of a session: highlighted controls for navigation, chat, files and task execution](assets/documentation/workspace-anatomy.gif)](https://codeflare.ch/#workspace)

[Open the interactive tour](https://codeflare.ch/#workspace) to drag the divider, pause playback or enlarge a view.

## Vibe & Code Mode

**Vibe Mode** lets you work in plain language. Attach a design, ask Codeflare to build a product launch page and inspect the changes in the file browser. You don’t need to know terminal commands.

**Vibe Mode simplifies the interface, not the engineering.** Stay in chat for an entire migration, from mapping dependencies to checking latency after a pilot. You have the same tools, memory and permissions as in Code Mode. Your organization controls where the work runs, which systems Codeflare can reach and which changes need approval.

[![Vibe Mode conversations about launching a landing page and making an API discoverable](assets/documentation/workspace-vibe.gif)](https://codeflare.ch/#workspace)

**Code Mode** puts the terminal in front of you. Run commands, inspect diffs and follow test output directly. In [eligible Classic Terminal workspaces using the Pi runtime](documentation/lanes/terminal-and-ide.md#pi-chat-handoff-acceptance), switch between chat and terminal with the same saved conversation. Herdr uses its own terminal and doesn’t support this handoff.

[![Code Mode following a pull request review and investigating an HTTP timeout](assets/documentation/workspace-code.gif)](https://codeflare.ch/#workspace)

**VS Code** — Ready to put the pedal to the metal? Click the Visual Studio Code icon in your running session to open the full editor in your browser. Work on the same files as Codeflare, with nothing to install or configure locally. With the Pi runtime, ask Codeflare about a selection in Inline Chat or choose **Review with Codeflare** to request a review.

[![VS Code terminals showing a staged server rollout and recovery from a checkout timeout](assets/documentation/workspace-editor.gif)](https://codeflare.ch/#workspace)

## Mobile

**Codeflare is mobile-native.** Open a session in your phone’s browser. You can write a follow-up while Codeflare works, check which task is blocking a rollout and open the migration runbook in storage. Switch to Code Mode when you need the terminal. The commands run in the session container, so your phone needs no local toolchain.

[![Three phones showing a payment conversation, task dependencies and the switch from storage to a migration terminal](assets/documentation/workspace-mobile.gif)](https://codeflare.ch/#workspace)

## Dashboard

Start or resume sessions, check resource usage and choose Terminal or VS Code as the default for new sessions. In Code Mode, browse GitHub repositories and storage below the session list.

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

**The agent doesn’t grade its own work.** When enabled, [Validator](https://codeflare.ch/#evaluation) reviews sampled changes without access to the implementing agent’s conversation or tools. If a retry fix also changes refund behavior, Validator can reopen the task even when the tests pass.

At the pull request, isolated reviewers check the code, specification and documentation against the acceptance criteria. CI runs against that same revision. Accepted findings go back to the working session for correction and another review. Your branch protections and release approvals still apply.

<a id="what-the-agent-remembers"></a>

<a id="what-pi-remembers"></a>

## What Codeflare remembers

- **Short-term:** The current conversation keeps the failed test, the latest command output and your corrections in view.
- **Medium-term:** Saved decisions and open questions help Codeflare resume after the conversation fills up. In the checkout example, it can pick up the unresolved question of what happens when a payment succeeds but the response is lost.
- **Long-term:** Consolidated lessons and persistent [Vault notes](documentation/lanes/vault.md) can inform later sessions. When you add mobile checkout, Codeflare can recall why a retry must reuse the original payment key and which test caught the double charge.

[Follow the example across sessions](https://codeflare.ch/#memory). Your deployment configuration determines which memory features are available.

<a id="what-changes-when-the-agent-has-the-whole-environment"></a>

## From intent to verified delivery

<p align="center">
  <img src="assets/documentation/execution-software.gif" width="49%" alt="A Codeflare software delivery run">
  <img src="assets/documentation/execution-infrastructure.gif" width="49%" alt="A Codeflare infrastructure operation">
</p>

### Software delivery

For the checkout fix, the acceptance criterion is concrete: if a payment succeeds but the response is lost, retrying must return the original receipt without charging the customer again. Codeflare’s spec-driven workflow connects that requirement to the implementation, the test that reproduces the failure and the documentation that explains the behavior.

After an approved deployment, Codeflare can verify the checkout flow in the same session that produced the fix. With Cloudflare Browser Rendering configured, Browser Run can read JavaScript-rendered public pages as Markdown or use Chrome DevTools to inspect the live flow at desktop and phone sizes. Screenshots complement the [deterministic checks in CI](documentation/lanes/ci-cd.md).

### Infrastructure operations

For a migration, the plan defines which hosts Codeflare may reach through Zero Trust, how much traffic to move and when to stop. Start with one service and a small share of traffic. If the pilot exceeds the agreed latency limit, Codeflare can halt the rollout and report the measurements. Your team decides whether to proceed or roll back.

![Codeflare governed execution terminals](assets/documentation/bottleneck-grid.gif)

## Why run it in your own estate

Codeflare Enterprise runs as a single tenant in your Cloudflare account. Your organization controls identity, storage, network access and model routing. You don’t have to hand your source code, session storage or credentials to a shared service operated by Codeflare. Your GitHub branch protections and CI remain in place.

<a id="bring-the-agent-and-model-strategy-you-already-have"></a>

<a id="pi-and-your-model-strategy"></a>

## Codeflare and your model strategy

In [Enterprise mode](documentation/lanes/configuration.md#enterprise-mode), Codeflare routes supported model traffic through Cloudflare AI Gateway in your account. Your administrators manage model routes, policies, context limits and user attribution. Teams can keep the same project rules and release checks across approved models.

**[Codeflare Inference Mesh](https://github.com/nikolanovoselec/codeflare-inference-mesh)** pools spare GPU and CPU capacity across machines you own. Deploy it separately to serve open models privately and reuse warm sessions. You can route sensitive work to your own hardware while keeping hosted models available for other tasks.

[![Codeflare Inference Mesh serving an agent session](assets/documentation/inference-mesh.gif)](https://github.com/nikolanovoselec/codeflare-inference-mesh)

## Enterprise control without a second control plane

Cloudflare Access connects to your identity provider and groups. Your security team can use [Strict Gateway Egress](documentation/lanes/security.md#strict-gateway-egress-enterprise-mode) to route outbound web traffic through Cloudflare Gateway and deny direct raw TCP and UDP internet traffic. It’s off by default and has documented exceptions for your own Cloudflare account.

Codeflare injects managed GitHub and Browser Rendering credentials only for approved destinations. One session cannot select another user’s credentials.

[Storage and Sync](documentation/lanes/storage-and-sync.md) explains how `ENCRYPTION_KEY` protects supported secrets and stored objects, and how Governed Mode lets security tools inspect R2 content while retaining Vault and KV secret encryption. Codeflare makes no independent certification or universal audit-log claim.

![Codeflare orchestration and agent observability](assets/documentation/observability.gif)

Engineering leads can follow parallel work, review findings and CI results. Platform teams can check session health, storage synchronization and usage costs for supported models.

![Codeflare attributed cost and usage ledger](assets/documentation/cost-ledger.gif)

<a id="the-workspace-an-agent-actually-needs"></a>

<a id="how-platform-teams-manage-pi-workspaces"></a>

## How platform teams manage Codeflare workspaces

With [Managed Environment](documentation/lanes/architecture.md#managed-environment-data-flow), your platform team can update rules, skills, specialist agents and VS Code extensions without rebuilding Codeflare. Administrators publish signed releases from a private repository. Codeflare verifies each release before applying it, and the repository’s read token stays outside session containers.

![Codeflare session preload](assets/documentation/platform-preload.gif)

For an existing service, `/sdd init` derives a reviewable requirements baseline and a knowledge graph linked to the code. Use `/sdd clean` to reconcile specifications that have drifted from the implementation.

![Codeflare deriving a specification baseline from an existing repository](assets/documentation/legacy-baseline.gif)

## Architecture in one minute

A Cloudflare Worker authenticates requests and routes them to the right session. A Durable Object coordinates each session’s lifecycle. Each session runs in a separate, temporary Cloudflare Container with its own Linux environment, agent runtime, terminals and editor.

D1 stores session records, Workers KV holds configuration and per-user R2 buckets retain selected files between sessions. See [Architecture](documentation/lanes/architecture.md) for request flows and the [API reference](documentation/lanes/api-reference.md) for public endpoints.

## Security model and limits

Isolation limits what a session can reach. It doesn’t undo a push, deployment, API call or infrastructure change when the session ends.

- Restrict network access and repository permissions. Agents can run shell commands inside the container.
- VS Code opens the session’s fixed workspace. This limits editor navigation, not terminal commands or trusted extensions.
- Workspace synchronization is opt-in. Git remains the recommended persistence path for source code; R2 synchronization is periodic, not transactional.
- Strict Gateway Egress is optional and carries a startup-availability trade-off. Review its exceptions before treating it as a mandatory DLP boundary.
- The initial setup endpoint is public until the deployment is claimed. Complete setup promptly and protect the initialization hostname afterward.

Read [Security](documentation/lanes/security.md), [Authentication](documentation/lanes/authentication.md), and the [security policy](SECURITY.md) before approving production use. Report vulnerabilities through the private route in `SECURITY.md`, not a public issue.

## Deploy Codeflare

### Before you begin

**Default** is free for personal, noncommercial use under the [PolyForm Noncommercial license](LICENSE). You can inspect, modify and deploy the public source without access to a private repository. Cloudflare and model providers may charge for usage.

**Enterprise** is the advanced deployment option for organizations. It requires a separate license and access to the private Codeflare deployment repository. [Go to Enterprise deployment](#enterprise-deployment).

### Default self-operated deployment

1. **Fork this repository** and enable GitHub Actions in your fork. Use a Cloudflare account with Workers and Containers enabled.
2. **Create a Cloudflare API token.** Start with the **Edit Cloudflare Workers** template and apply the [required deployment permissions](documentation/lanes/configuration.md#cloudflare-api-token-operator), including **D1: Edit** for database creation and migrations. Copy your account ID from the Cloudflare dashboard.
3. **Add two GitHub Actions secrets** in your fork under **Settings → Secrets and variables → Actions**. Set `CLOUDFLARE_API_TOKEN` to the token and `CLOUDFLARE_ACCOUNT_ID` to your account ID. You can also scope these secrets to the `production` environment.
4. **Run the initial deployment.** In your fork, open **Actions → Deploy → Run workflow**. Select `main`, change the target from `integration` to `production` and run the workflow. It provisions the Worker, KV namespace, D1 database and session container image in your account.
5. **Complete setup promptly.** Open the deployed Worker URL and follow the wizard to configure your domain, users, administrators, R2 storage and Cloudflare Access. Configure the [`ENCRYPTION_KEY` Worker secret](documentation/lanes/configuration.md#default-mode) before storing credentials or using the Vault. Protect the initialization hostname after setup.

Check `/api/health` and `/public/auth/providers` on your deployed domain. Sign in, start a disposable session, open its terminal and delete the session. See [standard deployment and recovery](documentation/lanes/deployment.md#standard-deployment) and [how Codeflare creates storage](documentation/lanes/architecture.md#bucket-creation-and-seeding).

### Enterprise deployment

Licensed administrators with private repository access should start with the [deployment quick start](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/quickstarts.md) and follow the [Enterprise deployment runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/enterprise.md).

1. **Define access.** Connect Cloudflare Access to your identity provider and configure admission and administrator groups. Review [Enterprise provisioning](documentation/lanes/authentication.md#enterprise-jit-provisioning) before inviting users.
2. **Configure Codeflare.** Connect your GitHub organization and AI Gateway. Select the model routes and tools your teams can use. Set storage, encryption and optional Gateway egress policies with your security team.
3. **Deploy through GitHub Actions.** Use the approved Enterprise environment and reviewed revision. Follow the runbook for credentials, deployment permissions, setup and promotion. Complete initial setup promptly and protect the initialization hostname.

The private [deployment library](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/README.md) covers environment layouts, promotion checks and recovery. The public [configuration reference](documentation/lanes/configuration.md#enterprise-mode) describes how Enterprise mode behaves.

<a id="verify-the-deployment"></a>

### Verify the Enterprise deployment

Record the workflow run and commit. Sign in through Cloudflare Access as an authorized user, start a disposable Codeflare session using the Pi runtime and confirm it can use an approved model route. Exercise the changed workflow, then stop and delete the test session. A healthy endpoint alone does not establish that your team can work. Follow the Enterprise runbook for rollback and repeat the original user flow after recovery.

## Verification and release discipline

Pull requests run automated checks for code quality, behavior, dependencies and security. The container pipeline separately checks startup and resource usage, scans the image and publishes a software bill of materials. See [CI/CD and Testing](documentation/lanes/ci-cd.md), including [security probes](documentation/lanes/ci-cd.md#security-probes) and [load testing](documentation/lanes/ci-cd.md#load-testing).

Published releases include source archives, checksums, Sigstore bundles and GitHub provenance. The [deployment workflow](documentation/lanes/deployment.md) verifies the reviewed source tree before promotion.

## Development

The [contribution guide](CONTRIBUTING.md) covers local setup, tests and pull requests to `develop`. Public contributions don’t require access to private operations repositories.

## Documentation

- [Deployment and developer documentation](documentation/README.md) covers configuration, deployment, authentication, storage, lifecycle, CI, troubleshooting, and internals.
- [Getting Started](preseed/tutorials/Getting%20Started.md) introduces terminal sessions, persistence and agent workflows. Your organization’s access and model policies still apply.
- [Worked examples](preseed/tutorials/Examples/) cover specification-driven changes from small tasks through a complete application.

## License

Codeflare is licensed under [PolyForm Noncommercial 1.0.0](LICENSE). It permits the noncommercial use described in its terms. Commercial use, resale, or a paid hosted offering requires a separate written license.
