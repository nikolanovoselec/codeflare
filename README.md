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
  <a href="#enterprise-deployment">Enterprise deployment</a> ·
  <a href="documentation/README.md">Documentation</a> ·
  <a href="documentation/lanes/architecture.md">Architecture</a> ·
  <a href="SECURITY.md">Security</a>
</p>

**Codeflare is enterprise-first.** In Enterprise mode, Pi is the agent runtime. Your platform team connects Codeflare to the repositories, models and infrastructure your organization approves. Engineers and colleagues who don’t use a terminal can direct Codeflare from a desktop or phone.

Your team sets the acceptance criteria and decides when to release. Codeflare works in an isolated session and takes the change from [intent to verified delivery](https://codeflare.ch/#delivery).

- **Software delivery:** Ask Codeflare why checkout charged a customer twice. It can reproduce the failure, fix the retry logic and open a pull request with the specification, regression test and documentation. Independent reviewers and CI check the same revision before your team decides whether to merge.
- **Infrastructure operations:** Ask Codeflare which workload to migrate first. Approve the target hosts, pilot and rollback conditions. Codeflare can run the pilot, compare error rates and latency with the baseline, and stop before a wider rollout if the checks fail.

Your organization chooses where inference runs. Connect Codeflare to approved hosted models or run open models on your own GPUs and CPUs with [Codeflare Inference Mesh](https://github.com/nikolanovoselec/codeflare-inference-mesh).

## Anatomy of a Codeflare session

[![Anatomy of a session: highlighted controls for navigation, chat, files and task execution](assets/documentation/workspace-anatomy.gif)](https://codeflare.ch/#workspace)

Each animation shows two sessions with the divider fixed in the middle. [Open the interactive tour on codeflare.ch](https://codeflare.ch/#workspace) to move the divider, pause playback or enlarge a view.

## Vibe & Code Mode

**Vibe Mode** lets you work in plain language. Attach a design, ask Codeflare to build a product launch page and inspect the changes in the file browser. You don’t need to know terminal commands.

**Vibe Mode simplifies the interface, not the engineering.** Stay in chat for an entire migration, from mapping dependencies to checking latency after a pilot. You have the same tools, memory and permissions as in Code Mode. Your organization controls where the work runs, which systems Codeflare can reach and which changes need approval.

[![Vibe Mode conversations about launching a landing page and making an API discoverable](assets/documentation/workspace-vibe.gif)](https://codeflare.ch/#workspace)

**Code Mode** puts the terminal in front of you when you prefer to run commands, inspect diffs or follow test output directly. In a [supported workspace using the Pi runtime](documentation/lanes/terminal-and-ide.md#pi-chat-handoff-acceptance), switch between chat and terminal with the same saved conversation.

[![Code Mode following a pull request review and investigating an HTTP timeout](assets/documentation/workspace-code.gif)](https://codeflare.ch/#workspace)

**VS Code** — Ready to put the pedal to the metal? From your running session, one click on the Visual Studio Code icon opens the full editor in your browser. You’re working on the same files as your agent, with nothing to install or configure locally. Edit the code yourself, ask Codeflare about a selection in Inline Chat or request a review from the editor.

[![Light and dark VS Code workspaces with Codeflare investigating checkout retries in the terminal](assets/documentation/workspace-editor.gif)](https://codeflare.ch/#workspace)

## Mobile

**Codeflare is mobile-native.** Open a session in your phone’s browser. You can write a follow-up while Codeflare works, check which task is blocking a rollout and open the migration runbook in storage. Switch to Code Mode when you need the terminal. The commands run in the session container, so your phone needs no local toolchain.

[![Three phones showing a payment conversation, task dependencies and the switch from storage to a migration terminal](assets/documentation/workspace-mobile.gif)](https://codeflare.ch/#workspace)

## Dashboard

Start or resume a Codeflare session, check resource usage and review GitHub activity and storage for your work. Choose the default mode for new sessions in the dashboard and adjust session defaults in Settings. Code Mode adds GitHub and storage browsers below the session list.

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

Codeflare Enterprise runs as a single tenant in your Cloudflare account. There is no Codeflare-operated shared execution plane that needs custody of source code, session storage, or agent credentials. The component and tenancy boundaries are documented in [Architecture](documentation/lanes/architecture.md).

Each session gets a separate ephemeral container, authenticated route, terminal set, and agent process tree. Agents can run powerful shell commands inside that container. Limit what they can reach through your network, identity and repository policies.

Your platform team chooses the identity provider, GitHub organization, storage regime, model routes, and egress policy. Existing branch protection and CI remain the delivery system. Destroying a session removes its transient processes and state, but it cannot undo a Git push, deployment, API call, synchronized file, or infrastructure change that already happened. [Security](documentation/lanes/security.md) documents that residual boundary.

<a id="bring-the-agent-and-model-strategy-you-already-have"></a>

<a id="pi-and-your-model-strategy"></a>

## Codeflare and your model strategy

Codeflare gives your teams a consistent way to work across models. A team investigating a payment incident can use the same project rules, review process and release gates whether it uses a hosted model or one you run privately.

In [Enterprise mode](documentation/lanes/configuration.md#enterprise-mode), Codeflare routes supported model traffic through Cloudflare AI Gateway in your account. Your administrators manage model routes, policies, context limits and user attribution.

**[Codeflare Inference Mesh](https://github.com/nikolanovoselec/codeflare-inference-mesh)** pools spare GPU and CPU capacity across machines you own. Deploy it separately to serve open models privately and reuse warm sessions. You can route sensitive work to your own hardware while keeping hosted models available for other tasks.

<p align="center">
  <img src="assets/documentation/inference-mesh.gif" width="46%" alt="Codeflare Inference Mesh serving an agent session">
  <img src="assets/documentation/legacy-baseline.gif" width="52%" alt="Codeflare deriving a specification baseline from an existing repository">
</p>

To bring an existing service under spec-driven delivery, start with its current code. `/sdd init` derives a reviewable requirements baseline and source-linked knowledge graph from the implementation. `/sdd clean` reconciles specifications that have drifted from the code.

## Enterprise control without a second control plane

Cloudflare Access protects Enterprise deployments and can federate to your identity provider and groups. Per-user R2 persistence carries selected data between disposable sessions. D1 owns session lifecycle records; Workers KV holds configuration and other control-plane state. After a container stops, a later start restores selected durable files into fresh ephemeral local storage.

When configured, Strict Gateway Egress sends direct-internet HTTP, HTTPS, and WebSocket traffic through your Cloudflare Gateway and denies raw TCP and UDP internet egress. It is off by default and has documented own-account Cloudflare exceptions. Enterprise GitHub and Browser Rendering credentials are injected only at their allowlisted egress boundary; one session cannot select another user's credential. See [Strict Gateway Egress](documentation/lanes/security.md#strict-gateway-egress-enterprise-mode) for the exact boundary.

`ENCRYPTION_KEY` enables AES-256-GCM protection for supported KV secrets and SSE-C for R2 objects. Governed Mode can make R2 content inspectable by customer security tooling while retaining Vault and KV secret encryption. Codeflare makes no independent certification or universal audit-log claim. The storage contracts are documented in [Storage and Sync](documentation/lanes/storage-and-sync.md).

![Codeflare orchestration and agent observability](assets/documentation/observability.gif)

Engineering leads can follow parallel work, review findings and CI results. Platform teams can check session health, storage synchronization and usage costs for supported models.

![Codeflare attributed cost and usage ledger](assets/documentation/cost-ledger.gif)

<a id="the-workspace-an-agent-actually-needs"></a>

<a id="how-platform-teams-manage-pi-workspaces"></a>

## How platform teams manage Codeflare workspaces

Your platform team can distribute project rules, reusable skills, specialist agents and approved tools to Codeflare sessions. Codeflare loads context as needed. Persistent notes and knowledge graphs carry decisions across disposable runtimes.

With Managed Environment enabled, administrators publish signed, immutable releases from a private repository. At startup, Codeflare checks that the session environment matches the active verified release. If the cache is temporarily unavailable, only a previously verified release for the same resolved mode can be used. Fresh or mismatched environments must reconcile before startup.

Skills, rules, agents, and required Browser IDE extensions change without rebuilding Codeflare, and the image-baked preseed remains an independent fallback. The Worker verifies repository identity, asset digests, signature, and release sequence before any content reaches user storage; the release repository’s read token does not enter session containers. See [Managed Environment data flow](documentation/lanes/architecture.md#managed-environment-data-flow).

Your organization manages its own release repository and controls when updates reach engineers.

![Codeflare session preload](assets/documentation/platform-preload.gif)

In Code Mode, the classic terminal workspace offers six terminal tabs and tiling. Users may opt future sessions into a single outer Herdr surface with Herdr-owned tabs and panes. Both modes support MultiView, GitHub repository and pull-request workflows, per-user R2 persistence, and mobile-oriented terminal access without a local agent toolchain.

Engineers can choose Terminal or VS Code as the default for new sessions. Terminal workspaces start the editor on demand. With VS Code as the default, the dashboard waits for the editor to warm up and the engineer clicks **Open**. With the Pi runtime, the editor includes native Codeflare Chat, Inline Chat and **Review with Codeflare**.

A bounded snapshot preserves theme, the selected web keyboard layout, Explorer expansion, and open files. A separate bounded extension manifest preserves eligible extension-contributed global User settings and restores them after extension registration. Credentials, authentication, settings outside these persistence boundaries, extension state, editor databases, chat history, and logs remain temporary. See [Browser IDE architecture](documentation/lanes/architecture.md) for the owned state boundary.

![Codeflare Enterprise VS Code workspace](assets/documentation/browser-vscode.gif)

The [conversation handoff](documentation/lanes/terminal-and-ide.md#pi-chat-handoff-acceptance) between Vibe Mode and Code Mode works independently of VS Code in eligible Classic Terminal workspaces using the Pi runtime. Herdr stays on its native terminal path.

## Architecture in one minute

A Hono Worker authenticates HTTP and WebSocket traffic, serves application APIs, routes sessions, and applies control-plane policy. One Container Durable Object coordinates each session lifecycle. Each session runs in a Cloudflare Container with its own Linux environment, agent runtime, terminals and on-demand editor.

Workers KV stores control-plane records. Per-user R2 stores the explicitly selected persistent data. Enterprise egress interceptors keep supported credentials and model routes at the Worker boundary when their contracts require it. The detailed component model and request flows live in [Architecture](documentation/lanes/architecture.md); public API contracts live in the [API reference](documentation/lanes/api-reference.md).

## Security model and limits

Codeflare reduces standing and cross-session exposure around powerful agents. It does not claim that an unrestricted engineering agent is safe merely because it runs in a browser.

- Each session has its own container, authenticated route, lifecycle-scoped proxy token, terminal set, and agent process tree.
- VS Code opens on a fixed workspace and rejects browser-supplied workspace selectors.

  The server snapshots that choice when it creates the session, so changing the future default cannot convert existing sessions. This confines navigation, not terminal commands or trusted extensions.
- Workspace synchronization is opt-in. Git remains the recommended persistence path for source code; R2 synchronization is periodic, not transactional.
- Strict Gateway Egress is optional and carries a startup-availability trade-off. Review its exceptions before treating it as a mandatory DLP boundary.
- The initial setup endpoint is public until the deployment is claimed. Complete setup promptly and protect the initialization hostname afterward.

Read [Security](documentation/lanes/security.md), [Authentication](documentation/lanes/authentication.md), and the [security policy](SECURITY.md) before approving production use. Report vulnerabilities through the private route in `SECURITY.md`, not a public issue.

## Deploy Codeflare

### Before you begin

Enterprise deployment is an administrative workflow. Confirm your [license](#license), Cloudflare Workers and Containers access, and GitHub Actions environment. Licensed administrators should follow the private [deployment quick start](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/quickstarts.md) and [Enterprise deployment runbook](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/deployment/enterprise.md). Both require access.

### Enterprise deployment

1. **Define access.** Connect Cloudflare Access to your identity provider and configure admission and administrator groups. Review [Enterprise provisioning](documentation/lanes/authentication.md#enterprise-jit-provisioning) before inviting users.
2. **Configure Codeflare.** Connect your GitHub organization and AI Gateway. Select the model routes and tools your teams can use. Set storage, encryption and optional Gateway egress policies with your security team.
3. **Deploy through GitHub Actions.** Use the approved Enterprise environment and reviewed revision. Follow the runbook for credentials, deployment permissions, setup and promotion. Complete initial setup promptly and protect the initialization hostname.

The private [deployment library](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/README.md) covers environment layouts, promotion checks and recovery. The public [configuration reference](documentation/lanes/configuration.md#enterprise-mode) describes how Enterprise mode behaves.

### Verify the deployment

Record the workflow run and commit. Sign in through Cloudflare Access as an authorized user, start a disposable Codeflare session using the Pi runtime and confirm it can use an approved model route. Exercise the changed workflow, then stop and delete the test session. A healthy endpoint alone does not establish that your team can work. Follow the Enterprise runbook for rollback and repeat the original user flow after recovery.

## Verification and release discipline

This repository uses the same delivery controls it gives to agents. PR Checks cover lint, types, audits, backend and frontend behavior, host integration, dependency review, workflow analysis, bundle limits, and Browser IDE extension package build, types and tests. The deploy-called container-image pipeline owns complete-image Browser IDE host discovery, cold readiness, process and RSS qualification. Container publication verifies content-addressed inputs, scans fixable HIGH and CRITICAL findings, and emits an SBOM and provenance for fresh images. These pipeline responsibilities are not receipts of a completed deployment. The maintained gate is documented in [CI/CD and Testing](documentation/lanes/ci-cd.md).

Published releases include deterministic source archives, checksums, keyless Sigstore bundles, and GitHub provenance. Deployment verifies the reviewed source tree before promoting Worker assets and the session image. Rollback begins from a known successful deployment and closes only when the original failed user flow passes. Release and rollback procedures live in [CI/CD and Testing](documentation/lanes/ci-cd.md) and [Deployment](documentation/lanes/deployment.md).

The verification model is documented in [CI & Testing](documentation/lanes/ci-cd.md), including distinct [security-probe](documentation/lanes/ci-cd.md#security-probes) and [load-testing](documentation/lanes/ci-cd.md#load-testing) methodology. Dated observations remain in the existing Git, PR and CI records rather than defining current product guarantees.

## Development

Start with the [contribution guide](CONTRIBUTING.md) for the public fork-to-`develop` workflow, lane-specific runtime requirements, dependency setup, and separate Workers, Node, and package suites. It distinguishes workstation commands from managed-agent execution restrictions and explains the verification evidence to include in a pull request.

Public contributions do not require access to private curation or operator repositories. Maintainers coordinate any related private changes separately; keep public source, tests, and behavior documentation in this repository.

## Documentation

- [Deployment and developer documentation](documentation/README.md) covers configuration, deployment, authentication, storage, lifecycle, CI, troubleshooting, and internals.
- [Getting Started](preseed/tutorials/Getting%20Started.md) introduces terminal sessions, persistence and agent workflows. Your organization’s access and model policies still apply.
- [Worked examples](preseed/tutorials/Examples/) cover specification-driven changes from small tasks through a complete application.

## License

Codeflare is licensed under [PolyForm Noncommercial 1.0.0](LICENSE). It permits the noncommercial use described in its terms. Commercial use, resale, or a paid hosted offering requires a separate written license.
