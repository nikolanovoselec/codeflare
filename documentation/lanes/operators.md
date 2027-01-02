<a id="operator-interface-foundation"></a>
<a id="repository-only-dispatcher-transport"></a>
# Operators

**Audience:** Platform and operator developers, Dispatcher package authors, security readers

**Owns:** Enterprise Operator Interface formats; generic Loader, lifecycle, resource, session, synchronization, GitHub/inference and publication-fencing boundaries; parent Dispatcher transport, receipts, response bounds and recovery fences; generic host-side Pi confinement and the existing protected-Action integration adapters.

**Does not own:** Private Flue implementation; Conductor Review packet, orchestration, result, history or publication policy; Dispatcher discovery, claims/retry, phases, Renovate evidence/judgments/effects and results; canonical local-review resources; enterprise permission-grant configuration; managed curation; deployment secrets, operational values or activation.

[Operators specification](../../sdd/spec/operators.md) owns the runtime requirements and their evidence qualifiers. [Conductor requirements](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md) own Review policy. Conductor also owns operating procedure; its separate guide is not available on `develop`. [Dispatcher requirements](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md) own its application behavior. The Root [normative Registry appendix](../../sdd/spec/operators.md#operator-registry-contract) owns the shared data/API/wire/host contract. Historical CI, Git and deployment references remain in requirement verification and existing history, not a new execution-report collection. A fixture, source boundary or diagnostic does not certify complete deployed acceptance.

<a id="contents"></a>
## Contents

- [Identity and restrictive policy](#verified-human-context)
- [Distribution and package formats](#distribution-validation)
- [Operator guided tours](#operator-guided-tours)
- [Registry management and admission](#registrationadmission-ordering)
- [Manage Operators from chat](#manage-operators-from-chat)
- [Private assessment qualification](#private-assessment-qualification-req-operator-229)
- [Trusted Dispatcher hosting](#normal-dispatcher-hosting)
- [Runtime and Dispatcher host](#worker-loader-boundary)
- [Repository-only transport and recovery](#repository-only-transport-and-recovery)
- [Retained Dispatcher causal evidence](#retained-dispatcher-causal-evidence)
- [Owned sessions, resources and persistence](#owned-session-and-structured-pi)
- [Webhook capabilities](#webhook-capability-handoff)
- [Owned activity presentation](#owner-scoped-activity-surface)
- [Protected boundary capabilities](#consumer-contract-and-dependency-inventory)
- [Application control and generic scheduling](#application-control-and-generic-scheduling)
- [Preserved contract details](#preserved-contract-details)
- [Verification boundaries](#verification-boundaries)
- [Requirement and source map](#requirement-and-source-map)
- [Related Documentation](#related-documentation)

<a id="verified-human-context"></a>
<a id="req-operator-045-preserved-clauses"></a>
## Identity and restrictive policy

`src/lib/jwt.ts::verifyHumanAccessJWT(token, authDomain, audience)` returns signed human subject/email/issuer/audiences and actual issued-at/expiry, or null; cryptographic verification is shared with unchanged ordinary email authentication. It returns no token and does not grant eligibility, resolve a bucket or renew authority. <!-- @impl: src/lib/jwt.ts::verifyHumanAccessJWT -->

Interactive and non-delegated Access identity uses documented `user_uuid` before legacy `id`; unrelated extra `id` cannot veto matching UUID/email. Missing `groups` asserts no memberships: explicit email grants may authorize, group-only grants cannot. Bounded group labels and name/email-only records preserve valid matching human metadata but cannot satisfy issuer-bound stable-ID grants. Malformed/oversized supplied groups, invalid stable IDs, identity mismatch, revoked/expired sessions and failed or redirected identity lookups deny. JWT group claims never substitute. Verified platform admins can read catalog/detail without global/per-Operator management grants, but cannot read another owner's Activity or bypass Environment ceilings. Diagnostics expose only closed stage/reason labels and optional numeric HTTP status, never credentials, claims, identifiers, bodies, URLs or exception text. <!-- @impl: src/lib/access.ts::requireOperatorHumanContext --> <!-- @impl: src/routes/operator-management.ts::scopedManager --> <!-- @test: src/__tests__/operators/operator-live-identity.test.ts (REQ-OPERATOR-045: verified admin with %s reads ungranted catalog entries and management details; other managers and invalid admins cannot) -->

Cloudflare returns the full last-known authenticated identity, not a fresh IdP-directory query on every call. Interactive and non-delegated operations require current verification; unavailable evidence withholds authorization without establishing revocation or expiry. See [REQ-OPERATOR-045 AC3](../../sdd/spec/operators.md#req-operator-045-delegated-management-and-invocation). <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan -->

An administrator activates a [shared schedule](../../sdd/spec/operators.md#req-operator-216-explicit-application-schedule-activation). The eligible owner activates a [personal schedule](../../sdd/spec/operators.md#req-operator-240-personal-schedule-consent). Both bind the original authority and exact installation, configuration and release. Acknowledgement retries neither renew consent nor revive retired work.

Shared Enterprise schedules use the original verified memberships until deactivation, local revocation or expiry. Personal schedules recheck the owner’s session and current membership without expanding the original grant. Onboarding always rechecks the signed GitHub session and has no group grants. Every protected boundary still checks current local authority, pins, ownership, policy and generation. Destination authentication remains required. Old registrations are not silently upgraded, and delegation grants no retry or unknown-work replay. Retired business-specific registrations and callbacks cannot activate this path. <!-- @impl: src/operators/application-schedule.ts::activateApplicationSchedule --> <!-- @impl: src/operators/registry.ts::activateApplicationSchedule --> <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan -->

See [Authentication](authentication.md#human-access-claims-for-the-operator-interface), [Cloudflare User Identity](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/#user-identity) and [Access session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/).

<a id="shared-interception-restrictions"></a>
### Shared interception restrictions

`src/operators/interception-policy.ts` is the credential-free shared decision boundary for direct capabilities and container interception. Direct capabilities intersect current human authority with admitted policy. Restored ordinary network/GitHub transports apply admitted restrictions before credential lookup/signing/forwarding, without an independent current-human revalidation on those paths. Exact network hosts and `*.example.test` subdomains are canonical; wildcard excludes apex. Standard/configured GitHub hosts never fall through generic-host permission. Operator sessions cannot acquire the enterprise Browser administrator token by listing `api.cloudflare.com`. Canonical REST `/repos/{owner}/{repo}/…` and Smart HTTP `{owner}/{repo}.git/…` paths require both declared repository and method before token lookup. General egress decisions precede Gateway forwarding.

Own-account R2 GET/HEAD/list require read prefixes; PUT/multipart require write prefixes; copy/delete/unknown controls deny. Multipart abort additionally requires parent proof of activity ownership. Restricted sessions force catch-all through Egress regardless of ordinary strict-egress preference; missing mandatory interception fails startup. Non-operator wiring remains unchanged.

Automatic Access stamping is Off by default, an exact/subdomain-wildcard host list, or All HTTPS destinations with explicit recipient echo/disclosure confirmation, in Security and egress administration's existing preview/run revision flow. `jwt-stamping.ts` strips caller assertions, preserves specialized Authorization, uses manual redirects and stamps a current verified human JWT only on the actual authorized recipient after existing policy/credential decisions. Every redirect destination needs independent authorization. Parent-only props carry current authority; no JWT enters the container environment. Stamping grants no egress and renews no authority; explicit distribution authentication is independent when Off.

<a id="operator-inference-intersection"></a>
### Inference intersection

`resolveOperatorInference` intersects current verified human/group eligible routes with admitted policy, then applies trusted invocation/Pi selection or permitted policy/default inheritance. Reasoning narrows independently; provider-default differs from Off, and an empty reasoning approval list still permits null provider-default. Missing/ineligible/disallowed explicit choices deny before Gateway I/O. Managed chat completions rewrite admitted reasoning; managed Responses rewrites the model but not reasoning. Native factory reasoning remains independently enforced. Child input does not replace trusted route or activity attribution. Direct/container paths share selection; ordinary human fallback remains unchanged. See [REQ-OPERATOR-007](../../sdd/spec/operators.md#req-operator-007-operator-aware-inference-selection). <!-- @impl: src/operators/inference-selection.ts::resolveOperatorInference -->

**Dispatcher uses the execution owner’s Codeflare default.** Set it in Administration → Environment → AI Gateway and routing. A managed default can be a verified native target or a dynamic route. Allowing personal Pi providers does not change it. The operator cannot select a cheaper or more expensive substitute, copy an account default into an installation, or expand permissions to make a run succeed. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorDetail --> <!-- @impl: src/routes/operator-management.ts::app --> <!-- @impl: src/operators/registry.ts::configureManagementInstallation -->

The first matching configured group policy supplies the eligible routes and default. With no matching policy, including users with no groups, configure **Users without a group policy** on the same screen: enable fallback access, grant routes and select its default. Disabled fallback or no eligible routes leaves inference unavailable. A matching group policy with no eligible routes does not fall through to fallback. See [REQ-ENTERPRISE-013](../../sdd/spec/models-and-routing.md#req-enterprise-013-per-group-dynamic-routing). <!-- @impl: src/lib/access.ts::resolveRouteCatalog -->

Dispatcher checks the caller’s verified route eligibility against both admitted and current grants. The shared Flue agent has one provider, `codeflare/owner`; only Activity resolves and pins the selection. Conductor retains its existing default at preparation and binds its managed Pi profile to `codeflare-gateway`. A later default change cannot substitute another route for an admitted run. <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext --> <!-- @impl: src/operators/review-boundary-preparation.ts::prepareVerifiedBoundary --> <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability -->

A managed **Native route** is an administrator-configured AI Gateway target, not a personal Pi provider login. Managed inference does not inherit interactive Pi `/model` or subscription OAuth credentials. Dispatcher receives only parent capability bindings. Conductor’s `inheritUserDefaults` controls managed defaults, never credential inheritance. <!-- @impl: entrypoint.sh::run_operator_startup --> <!-- @impl: src/operators/loader.ts::loadOperatorWorker --> <!-- @impl: src/operators/inference-selection.ts::resolveOperatorInference -->

### Pi-native owner profile

On onboarding, Dispatcher uses **Pi-native only**. In a Pi session, run `/login`, choose your model and reasoning with `/model`, then wait for the settings to sync. Activation checks the selected login and model without a model call. No Gateway fallback or second login is offered. On Enterprise, the configured default still applies, even when both sources are allowed.

For applications that declare GitHub write targets, **Connect GitHub** separately. Give that connection write access to every configured repository. Activation reads repository metadata using your connection, never your login cookie or the release publisher’s token. It checks the exact repository, push permission and reported OAuth scopes. GitHub still enforces token permissions and branch rules at execution.

The **managed versus Pi-native default** is separate from permission to use personal providers. Native execution requires current personal-provider permission **and independent operator and installation native-source approvals**; inheriting a Native default grants neither approval. Installation restrictions cannot widen the operator's allowed sources, including through legacy omission ([REQ-OPERATOR-007 AC4](../../sdd/spec/operators.md#req-operator-007-operator-aware-inference-selection), [REQ-OPERATOR-047 AC1–3](../../sdd/spec/operators.md#req-operator-047-generic-directed-profile-admission)). <!-- @impl: src/operators/review-boundary-preparation.ts::prepareVerifiedBoundary --> <!-- @impl: src/operators/registry.ts::restrictivePolicy --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext -->

Normal Dispatcher reads the execution owner's saved provider/default model from `.pi/agent/settings.json` and resolves only the selected `auth.json` credential through the public SDK, then uses normal Flue provider inference. It loads no Pi coding-agent runtime, extensions or `models.json`, and runs no credential commands. Root resolves saved OAuth through public Pi `createModels`/`getAuth` with a persistent owner-scoped `CredentialStore`; SDK owns freshness and refresh. The existing bucket-owner metadata DO serializes per provider, re-reads under lock and writes the full returned credential by whole-file R2 ETag CAS. Other providers and concurrent login/file changes win; conflicts fail without automatic refresh retry or returning superseded auth. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials -->

The existing private authentication failure record retains only closed SDK stage/exception classifications, supported HTTP status and a standard OAuth error code when safely recoverable; it never retains the original SDK cause, vendor body or token values. Root request-abort state is separate from the SDK's independent refresh timeout. These diagnostics do not establish authentication recovery. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials -->

New Dispatcher Native admissions inherit reasoning from the execution owner’s saved R2 exact-model preference, then saved global preference; when unset, the admitted provider-default remains null, not an invented Off or Medium. Legacy Dispatcher installation reasoning overrides no longer influence new selection and are not exposed by the normal UI. For normal Dispatcher hosting, Gateway reasoning configuration does not restrict this Native inheritance. Native source, personal-provider, owner and execution authorization still apply; no setting is clamped or substituted. Historical Activities keep their original identity and reasoning-origin label. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext -->

With a managed default, Dispatcher uses the owner’s eligible Gateway route and reasoning, with account credentials retained only in Root. Its managed SDK model descriptor carries the existing platform output ceiling of 16,384 tokens and the route's configured context window (the existing 256,000-token platform default when absent), rather than zero limits that the SDK can clamp to one token. These are model metadata, not new operator budgets or permission grants. No user session/container is required. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::readDispatcherSdkFiles --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::dispatcherSdkOwnerContext -->

Conductor retains its existing resolution of the execution owner's saved `.pi/agent/settings.json`, `auth.json` and relevant `models.json` from the owner's R2 storage, without depending on a live Pi session. Pi's native SDK supplies account-login and API-key authentication for its supported built-in providers; Codeflare preserves the saved provider identity rather than substituting another provider with the same model name. No separate provider/auth qualification matrix or custom login flow is introduced. Current source approval and provider/model eligibility still apply. The installation reasoning override precedes the saved exact-model preference, saved global preference and documented Medium fallback. Unsupported levels, including unsupported Off, refuse rather than clamp or substitute a model. Human Pi preferences remain unchanged ([REQ-OPERATOR-007 AC4–7](../../sdd/spec/operators.md#req-operator-007-operator-aware-inference-selection), [REQ-OPERATOR-047 AC1](../../sdd/spec/operators.md#req-operator-047-generic-directed-profile-admission)). <!-- @impl: src/operators/native-pi-profile.ts::createNativePiProfileReader --> <!-- @impl: src/operators/orchestrator.ts::prepareOperatorActivity --> <!-- @impl: src/operators/review-boundary-preparation.ts::prepareVerifiedBoundary -->

Only pinned nonsecret selection enters runtime descriptors and Activity display. Detail currently renders Native selection; Managed selection can be present in the server projection without being rendered. Derived request authentication is private and memory-only; no OAuth refresh token enters the App and no automatic managed fallback is introduced. Dispatcher SDK refresh persistence is confined to owner R2 as described above; Conductor behavior is unchanged. Missing, expired or rejected authentication yields safe `PI_LOGIN_REQUIRED` recovery even with logging OFF: open Pi, run `/login` or update the API key, wait for successful R2 synchronization, then explicitly retry. Do not replay an uncertain historical Activity ([REQ-OPERATOR-007 AC5](../../sdd/spec/operators.md#req-operator-007-operator-aware-inference-selection), [REQ-OPERATOR-047 AC7](../../sdd/spec/operators.md#req-operator-047-generic-directed-profile-admission), [REQ-OPERATOR-102](../../sdd/spec/operators.md#req-operator-102-native-dispatcher-profile-authority)); the [private Structured Pi API](api-reference.md#structured-pi) defines the auth binding and safe recovery envelope. <!-- @impl: src/operators/native-pi-profile.ts::createNativePiProfileReader --> <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability --> <!-- @impl: host/src/operator-pi-auth.ts::OperatorPiAuthBinding --> <!-- @impl: host/src/operator-pi-http.ts::OperatorPiHttpController -->

Credential recovery does not refresh the saved Native provider or model. Successful normal R2 sync saves Pi settings to the existing owner profile, independently of the Sync Workspace Folder switch. Credential recovery is not a substitute for that sync. See [REQ-AGENT-223 AC4](../../sdd/spec/agents.md#req-agent-223-pi-smart-compact-settings-preservation).

Flue owns assessment history and tool continuations. Pi serializes the admitted request and decodes the provider response. Dispatcher disables automatic compaction and sends the full assessment context. For compressed Codex SSE requests the parent checks a bounded, decompressed copy and forwards the unmodified bytes. Malformed input, an unsupported adapter or missing transport cannot authorize another model. See [model delivery fencing](../../sdd/spec/operators.md#req-operator-222-dispatcher-model-permit-delivery-fencing). <!-- @impl: src/operators/dispatcher-native.ts::inspectNativeRequest --> <!-- @impl: src/operators/dispatcher-model.ts::generateModel -->

<a id="protected-execution-context"></a>
### Protected execution context

`execution-context.ts` binds verified current Access authority to exact activity/operator, artifact and policy identities and actual signed expiry. Durable state retains owner provenance and ciphertext, not raw JWT. Parent-safe projection excludes ciphertext. Reopening rechecks pinned identity and expiry. Same-human reauthentication requires matching subject, normalized email, issuer and audiences; it cannot change operator/artifact/policy, admit work or reconcile unknown effects. `prepareAuthorized` persists context with prepared intent; receipt policy/artifact must match before queueing.

<a id="protected-secrets"></a>
### Protected secrets

`sealOperatorSecret`/`openOperatorSecret` reuse AES-256-GCM and `v1:` envelope with authenticated JSON tuple `["operator-secret-v1", purpose, recordId]`. Parent chooses purpose/record; absent/invalid master key, plaintext, wrong context or tampering fails safely, without plaintext migration/logging/persistence or alternate-key fallback. Ordinary credential migration remains unchanged.

`createOperatorWebhookKey` creates 32 random bytes as base64url and seals under `webhook` context. Revision-checked Registry rotation stores ciphertext atomically, returns plaintext only to winner once, and omits both plaintext/ciphertext from ordinary projections. Stale/encryption-failed rotation preserves state; no retired-key fallback. Lost winning response requires explicit new rotation, not secret readback. `getEncryptedWebhookKey` is parent-only. Consumer secret is `CODEFLARE_OPERATOR_WEBHOOK_KEY`, never master encryption key. Retained internal rotation has no production caller and does not reinstate retired HTTP/UI administration or placement UX. Helper outcomes are not deployed retired-key rejection evidence.

<a id="distribution-validation"></a>
<a id="req-operator-044-preserved-clauses"></a>
## Distribution and package formats

`distribution.ts` validates at most 64 KiB discovery JSON and at most 8 MiB exact approved-digest bundle bytes without executing source. Typed errors expose no bytes/credentials. Compiler `npm run compile:operator-package -- <configuration.json> <output-directory>` deterministically emits existing manifest/bundle schemas, exact resource digests/sizes and optional provenance ([REQ-OPERATOR-220](../../sdd/spec/operators.md#req-operator-220-deterministic-operator-package-compilation)); no inferred policy, bindings, credentials, environment or outbound authority. Conductor keeps the version-1 bundle contract. A [Dispatcher application](#dispatcher-application-v3) ships only its v3 modules, not a Flue class, deployment or provider. The platform checks the SDK and generated Worker in its own build.

Dispatcher refresh validates the newest listed release only. It never falls back to another release on validation failure. Previously acquired versions stay pinned; a fresh installation does not need any historical build artifacts. Conductor still checks up to ten releases.

GitHub acquisition verifies canonical repository, immutable assets, approved workflow ID/ref, run path/branch, source commit and digests. Provenance accepts exact path-qualified workflow ref or exact branch ref only with the same verified ID/path/branch. Refresh reuses unchanged verified same-source releases, rejects changed retained identity and keeps newly acquired bytes under aggregate budget before one atomic Registry commit. Installed pins/rollback releases remain. Release assets use exact GitHub CDN allowlist; only authenticated API Actions artifact ZIP endpoints additionally accept `[a-z0-9]{3,24}.blob.core.windows.net`. One uncredentialed HTTPS redirect is permitted; no nondefault ports, userinfo, fragments, lookalikes or onward redirects. PAT remains on locally constructed API URL. Deadlines, bounded bytes and release/build-byte equality remain mandatory; advertised digest alone proves neither publisher authenticity nor human eligibility.

<a id="authenticated-discovery-transport"></a>
### Authenticated discovery transport

`fetchOperatorManifest(endpoint, credentials)` lexically validates a credential-free/fragment-free HTTPS endpoint with a non-IP host, without fully checking DNS labels, requires independently verified unexpired human JWT plus connection secret, sends `cf-access-jwt-assertion` and Bearer Authorization respectively, rejects redirects/non-200/login/non-JSON, streams at most 64 KiB, and aborts within 15 seconds or human expiry. Rejected bodies cancel; authority rechecks after read. No automatic retry/service-token fallback or leaked network diagnostics. `fetchOperatorBundle` re-resolves canonical approved path on registered origin before I/O, streams at most 8 MiB, verifies digest/modules inside deadline and rechecks authority after validation. New discovery cannot replace approved digest. Retained transport is not a user-facing registration revival.

<a id="discovery-v1"></a>
### Discovery v1

```json
{
  "schemaVersion": 1,
  "interfaceVersion": 1,
  "id": "example-operator",
  "name": "Example operator",
  "description": "Platform acceptance fixture",
  "coreVersion": "1.0.0",
  "intentVersion": "1.0.0",
  "inputSchema": { "type": "object" },
  "requiredCapabilities": ["inference", "session", "storage"],
  "artifact": {
    "path": "/bundles/example.json",
    "sha256": "<lowercase SHA-256 of exact bundle bytes>"
  }
}
```

Supported capability names: `session`, `pi`, `storage`, `inference`, `fetch`. Declaration requests compatibility, not permission. Duplicate/unknown capability, schema/interface mismatch and caller identity/binding fields reject. `inputSchema` is bounded inert JSON metadata, not executable interpreter. Artifact path is canonical origin-relative without query/fragment/encoded ambiguity/traversal/backslash and cannot escape origin. Installed packages extend v1 with profile, declared input/output schemas and requests; exact three release files and approval contract live in the normative appendix.

<a id="bundle-v1"></a>
### Bundle v1

```json
{
  "schemaVersion": 1,
  "interfaceVersion": 1,
  "compatibilityDate": "2026-02-05",
  "compatibilityFlags": ["nodejs_compat"],
  "mainModule": "index.js",
  "modules": {
    "index.js": { "js": "export default {};" },
    "resources/intent.txt": { "text": "Approved intent resource" }
  }
}
```

Format example, not functioning operator. At most 128 canonical relative JS/text modules, declared JavaScript main and fixed platform-compatible settings. New compatibility setting needs explicit tested platform change. Parent owns capabilities/outbound; undeclared options/environment/bindings/inherited networking reject. Dispatcher loads the approved private application entry only.

### Dispatcher application v3

Write one TypeScript entry. Import `application` from `./codeflare-dispatcher-v1.js` in the emitted root module, using the [author declarations](../../scripts/operator-package/dispatcher.ts) for type checking. Leave that import external when bundling. Codeflare adds the [client](../../scripts/operator-package/dispatcher-runtime.mjs) to each fresh private Worker after verifying the package. Bundling that module under its reserved name is rejected. Do not copy the client, Flue, Agents, credentials or bindings. Existing v3 `fetch` entries still use the same [private step wire](api-reference.md#application-workflow-control).

The application decides **what** to read, which evidence matters, whether to request a change, and what to report. Codeflare decides **whether the operation is authorized** and owns all transport, identity, persistence, execution and accounting. See the [capability reference](api-reference.md#dispatcher-capabilities) for inputs, return values, limits and recovery. If no operation covers the job, request a platform feature. Do not add a callback server or direct network path.

The shared [CLI](../../scripts/operator-package/cli.mjs) accepts a JSON configuration and a fresh output directory. Set `manifest.profile` to `dispatcher`, declare input/output schemas, `application.controlVersion: 1` and only the required capabilities (`fetch`, `inference`, `storage`, or exact `mcp:portal:tool` requests alongside `fetch`). Supply `bundle: {schemaVersion: 3, sourceCommit, compatibilityDate: "2026-09-10", compatibilityFlags: ["nodejs_compat"], mainModule, modules}`. The named main module must contain JavaScript. Pin `provenance.repositoryId`, `sourceCommit`, `compilerCommit` and the official workflow's `id`, `ref`, `runId` and `runAttempt`. The [release brief fixture](../../src/__tests__/operators/fixtures/release-brief.ts) illustrates the input.

The compiler emits `operator-manifest.json`, `operator-bundle.json` and `operator-provenance.json`. Acquisition verifies the official artifact and source before promotion. Bundles with deployment metadata, SDK classes, foreign source or missing pins are refused. Save configuration, enable, then separately activate automatic runs. The interval accepts seconds, minutes or hours; turning automatic runs off retains the duration. Re-enable and reactivate after editing it.

<a id="registrationadmission-ordering"></a>
<a id="enterprise-registration-backend"></a>
<a id="historical-gate-1-distribution-and-installed-release-management"></a>
## Operator guided tours

Choose **Tour** beside **Operators** to walk through the current view from the beginning ([REQ-TERM-065](../../sdd/spec/terminal.md#req-term-065-operator-guidance)). Open an editor, version, result or confirmation yourself, then choose **Tour** again for that decision. The guide skips hidden and unavailable controls. You only see actions your account can use.

**Next** and **Back** explain controls without activating them. Selecting the highlighted control performs its normal action. Use **Move tour** if the card covers what you need. **Close tour** or Escape dismisses the guide. Typing pauses guidance without discarding your draft. **Finish** records completion for this view.

| Where to start | What to check |
|---|---|
| **Operators → Catalog** | Inspect the exact release, permissions and destinations. Review each proposed update before replacing an installed version. |
| **My Operators** | Create in your current chat or import a private copy. Open **Configure** to review settings. Enabling manual runs, consenting to a schedule and starting a run are separate decisions. Review the effects of removal before confirming. |
| **Runs** | Check whose notifications you’re clearing. Open a result or **Diagnostics** to compare earlier attempts, collection, cleanup and evidence gaps before retrying. |
| **Administration → Operators → Access & Permissions** | Choose a permission to inspect its audience. Check the user or group, effective grants and capability limits before saving. |
| **Administration → Operators → Catalog** | Inspect a submission or manage a registration. Review shared configurations, Persistent assignments, versions, policy, permissions and recovery. **Show removed** lets you restore a listing without republishing. |
| **Submissions** | Choose a version and inspect changes and any delegated review. Approval and publication are separate. Open the audience editor to check who may activate that version. |
| **My activity** | Inspect a prepared run, its saved progress and its outcome. Viewing a run does not continue it. |

**Settings → Guided Tours** lets you resume or replay available dropdown tabs, even with automatic tours off. Management and nested views have their own **Tour** button. Progress follows your account, not a particular installation or run. See [Guided Tours](terminal-and-ide.md#guided-tours) for retry and reset controls. <!-- @impl: web-ui/src/components/tours/OperatorTours.tsx::OperatorTourButton -->

## Registry management and admission

In **Administration → Operators**, use Left, Right, Home or End to focus another section without leaving your current work. Press Enter to open it. Escape closes Catalog search and returns focus to Search. When you return from a Catalog detail, focus goes back to the inspected row if it’s still available.

### What is shared and what stays private

A definition describes the trusted source, policy and audience. An approved release identifies a specific version, manifest, bundle and provenance. Sharing that release never shares an installation. In particular, approval does not grant access to the publisher’s GitHub or inference connections.

| Record | Authority and visibility |
| --- | --- |
| Central installation | Managers configure the pin, settings and restrictions. Invocation uses the separate invoker grant. Existing central installations keep these rules. |
| Personal Dispatcher installation | The parent binds the installation to the verified owner. Its settings, pin, state and schedule are not part of shared management queries, counts or history, even for administrators. Changes to source trust or restrictive platform policy can still stop execution. |
| Activity | Execution uses the initiating owner’s authority, not the package author’s. The parent holds credentials and the original journal. Results and protected diagnostics stay with the execution owner. |

A personal checkpoint belongs to its installation across runs. When an application explicitly coordinates work in the same authorized repository scope, another installation may see its coordination message, not the private value or journal. This also applies to a second installation owned by the same human. Changing installations or versions cannot release an unresolved write. Resolve the original evidence before retrying. Saving a configuration does not activate a schedule.

### Manage your copy

The square number on **Operators** counts unread run notifications, available updates and requested changes. Each run counts once even if it is both new and running. **Catalog** and **My Operators** show the same available updates; the total counts each update just once. **My Operators** also includes changes requested on your submissions. An interrupted PR review awaiting a run summary counts once for its owner ([REQ-OPERATOR-059 AC5](../../sdd/spec/operators.md#req-operator-059-new-activity-observation)). Opening **Runs** acknowledges new arrivals, not ongoing work or failures.

To clear the remaining run badge, choose **Mark all as read** beside **Recent runs** or in **Administration → Operators → My activity**. This applies across all pages, even with a filter. It doesn’t stop runs, delete history or clear updates and submissions. A new run, a newly blocked run or a later failure can bring the badge back, even after the run leaves the list. If the count changed while you were reading, check it and try again.

Administrators also see **Submissions awaiting review**. It includes first releases, updates and flagged submissions, once per pending decision. Use the shortcut to open **Administration → Operators → Submissions**. Counts refresh while the page is visible, without replacing an open form, run or diagnostic view.

Choose **Configure** to focus settings for the named copy. On wide screens its identity stays alongside the editor. Choose **Cancel** beside Save or **Configure** again to collapse it. If you have unsaved changes, **Keep editing** preserves them and **Discard edits** closes that editor without changing saved settings. If you choose **Run once** with unsaved edits on any card, discard them to review the saved settings or keep editing to stay on the page ([REQ-OPERATOR-086 AC1](../../sdd/spec/operators.md#req-operator-086-dropdown-runs-and-installed-workspace)). A preview never starts work.

In **My Operators**, check the [copy name](../../sdd/spec/operators.md#req-operator-243-personal-copy-identity-and-removal), source and version. **Private** and **Catalog** copies are separate, even when they have the same package name. For GitHub and local imports, choose an optional **Copy name** or use the package name. To rename a private copy, open **Configure**, edit **Copy name** and select **Save name**. Save or revert the name before saving settings. Saving the name preserves unsaved settings and changes only the label shown in search and run review, not the package, saved settings, approval or schedule.

**Run once** reviews the [current saved work repository](../../sdd/spec/operators.md#req-operator-244-saved-repository-review) when the package declares a single target. You do not need to enter that optional repository again. To change it, save the new settings and enable the copy before reviewing another run. Required one-run fields remain separate. Opening the review starts nothing. If the installation changes, refresh and review it again before starting.

- Check the **Enabled** switch beside the schedule on each personal copy. Turning it off blocks new manual and scheduled runs, but keeps your settings. Turning it back on restores only manual runs. To stop just the schedule, choose **Stop schedule**. Work already started may finish. Check **Runs** for the outcome.
- Select **Remove** on the Operator card without opening Configure. For a personal Catalog, GitHub or local install, check the exact name, source and version. **Remove copy** retires only that copy, its settings and schedule. **Cancel** changes nothing.
- On a **Shared** entry, select **Remove**, then **Remove from my list**. This hides it only from your list across devices. Shared settings, schedules, access and history stay intact. You can also remove disabled or incompatible entries.
- **Required by administrator** replaces **Remove** for eligible runners while a persistent shared configuration is active. Management access alone doesn’t prevent removal.
- Outstanding work can block removal. If work is unresolved or removal is unconfirmed, check **Runs** and refresh **My Operators**. Never repeat an uncertain removal.
- Removal preserves run history, audit records, review decisions, published releases, other installations and outstanding claims. Reinstalling creates a new disabled copy with empty settings and no schedule.

**Administrators:** Open **Administration → Operators → Catalog → Manage**. Under **Permissions**, assign users or verified Enterprise groups as runners. In **Installed version**, select the configuration and turn on **Persistent** (off by default). This [list setting](api-reference.md#shared-installation-visibility) overrides previous removals for current eligible runners while the configuration is enabled. Turning it off honors earlier removals. It doesn’t activate the configuration, grant access, publish a version, change schedules or consent, or affect personal copies.

### Activate a Catalog release

Open **Operators → Catalog** from the workspace. Catalog search covers all releases you can currently use, not just the current five. The total counts versions, not installations. A direct `/app?operatorRelease=<release ID>` link opens that version only. If it is unavailable, no substitute is selected. Neither opening a link nor reviewing a release installs or runs it.

Select a card to check its purpose, repository, version, actions, possible destinations, setup and limits. Destinations describe the maximum permitted network scope, not a record of requests. Your connections and organization restrictions still apply. **Activate** creates a disabled personal copy and opens that copy in **My Operators**. No shared settings, credentials or history are transferred. **Configure** opens an existing copy. Review and save your settings, then enable it for manual runs. Scheduling requires separate permission and consent.

**Update Available** marks your copy in **My Operators** and highlights the newest eligible release in **Catalog**. Both versions must be available to you. Codeflare compares verified GitHub publication times, not version labels or approval order. Missing dates and ties don’t establish a newer version. Private and shared installations are never included.

- **One copy:** Choose **Review update** in My Operators or open the marked Catalog release. Compare versions, source, permissions and setup. Check **I reviewed the changes**, then **Switch to** the displayed version. A confirmed switch opens your settings.
- **All copies:** Choose **Update All** to review every page, regardless of search. Expand **Source and access** for each copy, review the version and permission changes, and acknowledge each one.
- **Confirm the batch:** Track how many copies you’ve reviewed, then choose **Confirm updates**. Only confirmed updates offer **Configure** in the results.

Each copy updates independently. Check every result. For a conflict or **Not confirmed**, refresh and inspect the copy in **My Operators**. Don’t repeat an uncertain switch. To choose another version or roll back, open that exact release in Catalog.

Updates keep the name and saved settings but disable the copy. Review settings before enabling it again. No run starts, and any schedule needs new consent.

### Submit a private release for review

In **My Operators**, select **Submit to Catalog** on a private GitHub release or a verified local build. Check the version and SHA-256 digest, describe the purpose and choose **Submit for review**. Include no credentials, private settings or personal data in the package or description. Your installation, connections, settings, schedule, state and run history stay private. The [creator submission rules](../../sdd/spec/operators.md#req-operator-236-private-creator-submission) require current **Use** and **Create private** access.

Choose **Catalog status** for a pending or approved build. Copies installed from the Catalog never offer submission, even to the original creator. If the administrator requested changes, read the feedback, correct the description and submit it again. For a follow-up GitHub release, keep GitHub connected even when correcting only the description. If private limits now block that release, you can still read its feedback and propose a compliant newer build while your installed source remains eligible. After a lost response, refresh status before trying again.

For a private GitHub copy, after approval or a request for changes, choose **Check for a newer release**. Codeflare checks the newest immutable release from the original repository using your current GitHub connection. It must come from the same repository, workflow and Operator ID and have a later publication time. Check the version, digest, access, destinations and setup. **Cancel** returns to the previous submission. **Submit for review** verifies the release again and sends that build and description for a separate decision. If the release or permissions changed, refresh and check again.

The submission panel shows the latest review for your private copy. Neither the private copy nor any Catalog installation changes version. Earlier publications keep their audiences. After approval, an administrator must publish the new version before anyone can choose it in the Catalog.

In **Administration → Operators → Submissions**, each Operator has one card. On wide screens, selecting a version opens the review beside the list. On narrow screens the review replaces the list. **Back to submissions** returns focus to the version you opened if it is still available.

Search by name or filter by **Needs review** and **Approved**. An Operator can match both when it has a pending update and an earlier approval. **Review update** opens the exact proposal. Expand **Version history** for other releases, including past approvals and requests for changes.

Check the name and version above the source, digests, permissions, destinations, setup, changes and decision controls. These all belong to the selected version. Local build verification checks the package against the allowed compiler, not the identity of its author. Compare the published and submitted versions when shown.

Choose **Request changes** to open the feedback step, then enter your message and confirm. **Cancel** returns to the review without sending anything. To approve the exact version, choose **Approve** in the review. Approval creates no installation, schedules no work and grants no user access. Use **Choose audience** on the approved version to publish separately using the controls below. An invalid version cannot be published; an existing publication can still be withdrawn.

### Delegate scheduled Catalog review

A [scheduled reviewer](../../sdd/spec/operators.md#req-operator-247-delegated-scheduled-catalog-review) can approve an exact submitted version or leave a concern for an administrator. This applies to first submissions and submitted updates, not unsubmitted GitHub releases. No reviewer is provided or enabled by default.

1. **Author:** Declare a schedule, `inference` and `catalog-review` in a Dispatcher application. Default automatic runs to off. Read [pending versions](api-reference.md#delegated-catalog-review) in application code, not a model tool. Treat submission text as untrusted.
2. After a confirmed answer, validate the evidence in application code. Use the original pin to approve that exact version or flag a concern. Give a reason either way. An assessment never makes the decision.
3. **Administrator:** In **Access & Permissions**, allow **Catalog submission review**, **Inference** and curated automatic runs. Grant the intended manager **Use**, **Schedule** and **Manage shared**. Assign them as a manager of the registered reviewer.
4. Allow both capabilities on the Operator and its installation. Verify and enable the exact shared version with automatic runs off, then publish it to that manager. Private imports and approved submission definitions cannot act as reviewers.
5. **Manager:** Activate the published version in **Catalog**. In **My Operators**, configure your copy, save the interval with automatic runs on and enable it.
6. **Manager:** Choose **Review delegation** and check the copy, interval and decisions allowed. Choose **Delegate review and activate** to authorize decisions on that schedule alone.

Manual runs cannot review. Choose **Stop schedule** to revoke review access. Delegation also ends when the original sign-in expires, a required grant is lost, publication is withdrawn or the copy changes. If activation or revocation is unconfirmed, refresh **My Operators** to check the schedule rather than repeating the request.

The reviewer cannot decide its own package, other reviewer packages or the delegating manager’s submissions. In **Administration → Operators → Submissions**, **Administrator review needed** leaves the version pending. Check the reason and review details before approving or requesting changes. Another automated run cannot decide that flagged submission. **Approved by Operator** records the manager, reviewer release, run, time and reason. Approval never installs or publishes a version.

### Check approved submissions for updates

In **Administration → Operators → Catalog**, choose **Check for updates** to check the approved GitHub submissions on this page. Or open **Inspect** and check just that Operator. Use your own GitHub connection with read access to Contents and Actions. You do not need the creator’s account or a copy in My Operators. Shared registrations use **Manage → Versions & updates → Refresh releases** instead. Local builds have no GitHub update check.

Choose **Review update** to compare the latest approval with the newer GitHub release. Check changed permissions, destinations and setup, then expand **Verified source and SHA-256 digests** for the exact build. A failed check is not an up-to-date result. If the build already has a review, inspect **Submissions**.

Choose **Review safety with Codeflare** or [ask in a running Code or Vibe chat](../references/operator-admin-commands.md#assess-a-github-update): “Review the GitHub update for the Release Brief Operator in the Catalog and assess its safety.” Codeflare verifies the exact build again with your administrator GitHub connection.

Compare new access, destinations, setup and source indicators with the Operator’s purpose. A low-risk result isn’t proof of safety: Codeflare checks packaged JavaScript for common patterns, not the full repository or runtime behavior. If evidence changes, check again. Assessment never approves, publishes, installs or runs a release.

**Approve** verifies the release again and adds only that version to the approved history. For example, approving v0.3.2 leaves v0.3.1 available to its selected audience and v0.3.0 available to everyone with Operator access. The new version has no audience until [published separately](#publish-one-version-to-the-catalog). After an uncertain response, refresh and check the approval history before trying again.

### Remove an Operator from the Catalog

In **Administration → Operators → Catalog**, choose **Remove from Catalog** on any Operator card, including unpublished approvals and disabled registrations ([REQ-OPERATOR-253](../../sdd/spec/operators.md#req-operator-253-recoverable-catalog-removal)). Check the name, published version count and shared automation warning before confirming. If anything changed, refresh and check again.

[Removal](api-reference.md#remove-or-restore-a-catalog-listing) hides the listing and withdraws every published version. Users cannot activate those versions or start new runs of those Catalog copies. Approvals, private copies, settings and history stay intact. **Enabled shared automation can still run.** Choose **Manage** to change its configurations separately.

Choose **Show removed** to manage a registration, inspect an approval or **Restore listing**. Restoring returns the card to the administrator Catalog. It does not publish versions, enable configurations or change access. Choose **Show listed** to return, then publish the desired version separately.

### Publish one version to the Catalog

The administrator Catalog loads independently of registration choices and inference setup. You can switch sections while it loads. For latency diagnosis, compare the Catalog request’s `Server-Timing` entries (`auth`, `identity`, `controls`, `inventory`) with browser elapsed time. The Access and options endpoints report their own final stage instead of `inventory`. These durations do not include browser rendering.

In **Administration → Operators → Catalog**, administrators in Enterprise and onboarding can [search registrations and approved submissions together](../../sdd/spec/operators.md#req-operator-242-administrator-catalog-inventory-and-labels). **Manage** opens a registration. **Inspect** opens only the approved submission history, without the creator’s identity, settings, credentials or runs. Pending reviews stay in **Submissions**. Enabled and Disabled filter shared registrations, not approvals.

To change the label for every version, edit **Catalog display name** and choose **Save display name**. People can search eligible releases by that label or by the authored package name. Check the original name and source in the version details before activating. A label change does not rename anyone’s copy, replace a package or publish a version.

For a registered Dispatcher, first install and enable the approved version in a shared configuration. A reviewed submission needs no shared installation. In **Catalog availability**, check the exact version, digest, eligibility and existing audience. **Not published** means no audience has been set; **Withdrawn** means availability was removed. Neither changes approval. If eligibility has changed, you can still withdraw a saved audience. Only an administrator can publish, even if a manager is also a runner.

1. If several versions are approved, choose the exact one to share. Review **Access & Permissions** first: global Use and curated capability limits must be set.
2. Select **Choose audience**. **Everyone with Operator access** still requires Use. **Selected users or groups** narrows that set. Search for users or verified Enterprise groups and remove selections with the × button. Onboarding supports users only.
3. Choose **Publish to Catalog**. Publication grants no access to the shared configuration, its credentials or history. It does not enroll anyone, change a personal version, start a run or arm a schedule. Publish updates separately.

Use **Edit audience** to narrow access, or **Disable availability** to review withdrawal. Check the version and confirm **Withdraw**. **Cancel** makes no change. People who lose access cannot start new work with that version. Their pins are not replaced. The shared runner grant and central workflows are unchanged. Disabling or replacing the last enabled shared configuration on that version also withdraws it. Re-enabling the shared configuration does not republish it. After a conflict, refresh current state, check the exact version and review the audience again.

### Import from GitHub

In **My Operators → Import → Import from GitHub**, enter the canonical `https://github.com/owner/repository` URL. This requires Use, Create private and administrator-set private limits. Connect your own GitHub account with read access to Contents and Actions, including for a public repository: the build artifact must be downloadable. The credential stays in your connection. The package receives no token, repository grants or manager access.

Codeflare selects only the newest listed release. It must be immutable and match the active `.github/workflows/release.yml` on the default branch, a successful run, the release tag’s commit and the exact `operator-package` artifact. The compiler commit in provenance must match the Codeflare pin in `package.json` (`operatorCompiler`) or, if that key is absent, `config/codeflare-operator-compiler.json` at that same commit. The host compiler must reproduce the three release assets byte for byte. An unavailable artifact, a changed source or an invalid release stops installation. There is no branch execution or fallback to an earlier release.

**Install private copy** pins the verified version disabled. Check the source, requested actions and any restrictions in My Operators before configuring and enabling it. An existing copy with the same package ID or name is never overwritten. Cancel stops the pending request; if the reply was interrupted, refresh My Operators before trying again. Import neither runs nor schedules anything.

### Manage Operators from chat

In the active Vibe or Code chat, ask for a specific outcome, for example “Install Operator ABC from the Catalog” or “Configure and enable the latest Dispatcher for acme/web.” Codeflare checks eligible versions and your existing copies, asks about missing settings and permissions, then presents each proposed action to the original browser for [review](../../sdd/spec/operators.md#req-operator-245-browser-approval-of-operator-proposals). Keep that conversation open. You can decline a lookup before its results reach chat. Use the protected browser fields for credentials and local files, never the message composer.

Installation creates a disabled copy. Saving settings disables it again. Enabling permits manual runs; starting a run, activating a schedule, and submitting a package for review each need their own decision. A test can have real external effects. If a change is unconfirmed, check the original copy or Activity before requesting another action. Never repeat an uncertain write.

An administrator can ask “Add these Operators from GitHub to the Catalog.” Review the verified sources, shared settings, managers, runners, capabilities and versions. Approval is separate from availability. **Allow access to all users** means everyone already eligible to use Operators. **Configure individually in Operator Administration** adds no audience, preserves existing access and links to the audience editor. Neither choice enrolls anyone. See [administration commands](../references/operator-admin-commands.md) and [the browser protocol](api-reference.md#operator-chat-proposals).

### Create with Codeflare

In Enterprise or onboarding, ask in Vibe or Code: “Create a private Operator for owner/project that summarizes the latest stable release. Read only. Test it once.” Or open **Operators → My Operators → Create with Codeflare**, describe the result and resources, then choose **Send to Codeflare**. Both use your active conversation. Check **Active chat** and **Request scope** before sending. In MultiView, focus the intended pane first. Codeflare won’t pick a background session, even if it’s the only one running.

The panel confirms delivery only after the original request is saved once as your message. Look in that chat for the reply. Delivery does not mean installation, activation or testing has started. A build-only request stops before installation. **Enable only** does not request a test.

If the chat is busy, has a pending Code draft, changes or cannot confirm delivery, the form keeps your text. Check the original conversation, **My Operators** and **Runs** before preparing another request. A missing confirmation does not prove nothing happened. Codeflare doesn’t resend on reload. Once installed, your settings, run history, manual runs and separately authorized schedules don’t depend on keeping a chat open or staying in one mode.

For a local Operator, Codeflare writes the application, tests, configuration contract and README in your workspace. No Git repository, commit, compiler checkout or publication is required. Codeflare tests the source, runs the managed packager, then registers and installs that exact build privately. The package starts disabled. A failed build never proceeds to installation. After a confirmed safe failure, Codeflare can correct the same installation, recheck settings and retest. Uncertain actions must be reconciled, not repeated.

For a GitHub-backed Operator, ask “Create a private Operator from https://github.com/acme/brief to report releases for owner/project” or end the description with a separate line `Operator source: acme/brief`. The source is not a runtime destination. For a new release, Codeflare can implement and document the job in the selected repository and use its pinned workflow. Pushing and publishing require separate GitHub authority. With an existing release no new publication is needed. Codeflare uses your connection to verify the latest immutable release and its Actions artifacts before registering and installing the same version privately. If the version changes, delivery stops. A correction needs a new verified release from the same repository and workflow. No local compiler grant is needed for this path.

The administrator must grant **Use** and **Create private**, set private limits and, for local builds, enable [Allow local builds and ZIP imports](#private-builds-and-zips). A package that only reads GitHub can work without inference. A package that needs a model cannot install if private inference is unavailable.

Each submission is bound to the current owner and session generation. Repeating the same words starts a separate request. A delayed response cannot restore an older grant. To stop earlier, say **Install only**, **Configure only** or **Enable only**. A request to leave the copy disabled or provide only source code does not authorize a test.

The request does not delegate administration, scheduling, sharing or publication. Direct requests are read-only. In the creation form, review the access summary before sending. Name each repository as `owner/project`. If needed, put explicit targets on their own lines: `GitHub writes: owner/project`, `HTTPS hosts: api.example.org` or `Portal tools: mcp:portal:tool`. Never put keys or tokens in the description. Unavailable capabilities require a platform change, not a bypass.

The session reports the version, trust source (local integrity or verified GitHub release), requested capabilities, safe settings, and actual test result. Refresh **My Operators** after the agent finishes. While the request still matches your enabled build and settings, **Review test** reads that test’s status and result. **View test run** opens its exact Activity in **Runs** for diagnostics. A missing result does not mean success or failure. If the shortcut is gone, use the Activity ID from your session to find the original run in **Runs**. Sending a request or enabling a copy is not a successful test.

Codeflare never shows an answer that violates the build’s output schema. For a [delegated test](../../sdd/spec/operators.md#req-operator-241-delegated-test-reconciliation), a mismatch counts as **Failed** only while the request is authorized and all operations are accounted for, with no external writes, earlier failures or outstanding issues. Otherwise, including when the response is interrupted, the outcome stays **Unknown**. Inspect the existing run instead of repeating it.

Only if the Activity confirms that correction is safe can the agent replace the build on your private copy, re-enable it and retest. The first run stays in **Runs**. **Cancel request** revokes further work; it does not undo completed effects. A narrower follow-up, cancellation, expired session, changed grants or session replacement stops further delegated actions.

<a id="operator-delegated-delivery-acceptance"></a>
#### Observe delegated delivery in a Pi session

[REQ-AGENT-368: Delegated private Operator delivery](../../sdd/spec/agents.md#req-agent-368-delegated-private-operator-delivery)

Repeat this manual check in both **Vibe** and **Code** with Enterprise Access, then in both modes with an approved onboarding account using the app-signed GitHub session. Use an authorized test workspace and a read-only repository fixture with a known result. Record each combination separately; leave unobserved steps unverified.

1. Ask for a working private Operator summarizing the repository’s latest stable release, including testing and safe correction. Try direct chat and **Create with Codeflare** separately.
2. Verify the exact prompt appears once as a saved user message and the reply appears in that same conversation, including after reload. Repeat with multiple sessions and each focused pane of mixed MultiView.
3. Check no active chat, a busy writer, an existing Code draft, a changed pane or conversation, a refused command, cancellation and a lost acknowledgement. Require no fallback or replay.
4. A transport receipt alone must leave delivery unconfirmed and the draft available. For a delivered request, observe the same agent define, document, implement and qualify the package.
5. **Local:** Start without Git or a compiler checkout. Keep the normal build guard active and verify that the managed wrapper binds the tested inputs to the installed package.
6. **GitHub:** Select an authorized immutable fixture release as the Operator source. Verify the tag, source revision, compiler and asset digests. Source selection must not grant runtime access.
7. **Both paths:** Check private registration and disabled installation. Verify the agent configures only the requested repository, leaves automatic runs off and enables the verified copy.
8. Follow the real isolated test in **Runs**. Match the installation, build and Activity to the session. Verify the agent reads the result and compares it with the fixture, rather than reporting success from a reservation or start.
9. For a repair trial, return a complete report missing a required field, such as `repository`. Require a failed Activity, `repairable: true`, no unresolved operations and no external writes. Otherwise stop, preserve the pin and report the gap.
10. Before correction, confirm the original grant is still valid, unexpired and covers the repair and retest. Stop if any check fails.
11. For the same request and installation, observe the agent fix and requalify the build, verify the new pin and settings, re-enable, retest once and inspect the result. Confirm the original run remains visible.
12. Interrupt a response. Require the agent to check the original request and Activity rather than repeat an uncertain action.
13. In separate trials, request a build only, stop after installation or activation, narrow a pending request, cancel it or revoke permission. Verify the agent stops at each boundary and reports what remains undone.
14. Switch modes and close the chat. Check the same installed copy, settings and history. Verify independently authorized manual and scheduled runs on the fixture do not depend on a chat.

Check the agent’s report of the installation, run IDs, outcomes, effects and gaps against the owner’s run history and observed changes. Require one Activity per tested build, no duplicate effects and no writes outside the request. Verify the copy remains private, unscheduled and unpublished. Activation grants no scheduling, sharing, submission or publication authority.

### Private builds and ZIPs

In **Administration → Operators → Access & Permissions**, grant **Use** and **Create private** to eligible creators and set separate capability limits. Turn on **Allow local builds and ZIP imports** and choose **Save management access**. Local builds start off unless previously authorized. Codeflare manages compiler compatibility and reproduces the exact assets. This does **not** verify the author. Only the GitHub acquisition path verifies a repository and workflow.

Saving other settings preserves an existing compiler approval. Turning the switch off and saving blocks activation and new runs of affected copies without deleting them. A later opt-in uses the current managed compiler; older copies may need rebuilding.

In Enterprise or onboarding, open **My Operators → Import → Import build or ZIP**. Select the three output files together or one ZIP. Review the filenames; **Clear selected package** lets you choose again without losing your copy name. Review the requested actions and the local-build label. Your copy starts disabled with empty settings. Configure it, enable it explicitly and use **Run once** to test. Importing never runs the application, starts a schedule or publishes it. A duplicate application ID for the same owner is rejected rather than replacing an installed copy.

If Cloudflare challenges the request, the import form keeps your selected files and copy name. Ask the administrator to check Security Events for the upload time and `POST /api/operator-activities/packages`. Check **My Operators** before trying again. Codeflare does not retry automatically. <!-- @impl: web-ui/src/components/OperatorImport.tsx::OperatorImport --> <!-- @impl: web-ui/src/lib/operator-presentation.ts::failure -->

- Use the standard Dispatcher v3 compiler with `provenance: { origin: 'local', sourceCommit, compilerCommit }`. The managed packager supplies `compilerCommit`; administrators do not enter a commit.
- For a local build from Git, `sourceCommit` must match the application’s full commit ID.
- Without Git, `sourceCommit` is the first 40 hex digits of SHA-256 over the UTF-8 JSON pair `[TypeScript entry, descriptor text]`. This identifies the local content, not a Git commit.
- The managed packager checks the full tested digest before compilation. The compiler computes both asset digests.
- Omit repository and workflow fields for a local build. Uploading an otherwise compatible GitHub release also results in a **local** copy, never GitHub trust.
- Include exactly `operator-manifest.json` (64 KiB), `operator-bundle.json` (8 MiB) and `operator-provenance.json` (64 KiB), each at or below its limit. The entire request including multipart framing or ZIP metadata is limited to 8 MiB + 256 KiB.
- ZIP entries must be regular files at the root, stored or deflated, with no encryption, additional metadata fields, comments, links or duplicate names.
- To create a new archive, run `zip -X package.zip operator-manifest.json operator-bundle.json operator-provenance.json` in the output directory. Start with no existing `package.zip`.
- No source trees, extra scripts, install hooks or embedded credentials. The platform never loads application modules during intake. The authenticated owner’s connections and the administrator’s current limits apply at runtime.

### Centrally managed setup

For a first Dispatcher installation, follow [Connect an approved application](../../preseed/agents/claude/skills/operator-authoring/references/connect.md). Each change requires separate authority.

1. In **Administration → Operators → Register operator**, enter the canonical GitHub repository URL and a repository-read PAT in the protected form. The token needs read access to metadata, contents and Actions, not execution permissions. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement -->
2. Choose **Dispatcher**, the minimum capabilities, **Initial manager** and **Initial invoker**. **Register source** binds the repository and its active `.github/workflows/release.yml` on the default branch. It does not approve any release. <!-- @impl: src/operators/github-release-management.ts::resolveSource -->
3. In **Versions & updates**, choose **Refresh releases**. First acquisition verifies the newest release against its unexpired Actions artifact. Stop on failure; there is no fallback to older releases. <!-- @impl: src/operators/github-release-management.ts::refreshGithubReleases -->
4. Under **Installed version → Install operator**, choose the verified release. **Install selected version** approves and pins it. Confirm **Installed — not enabled** before configuring permissions and run settings. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::installSelected --> <!-- @impl: src/operators/registry.ts::promoteManagementInstallation -->

### Application recovery

Approved applications may declare optional `recovery: {label, description, prefix}` metadata. The package owns the wording and record interpretation; Root renders the same control in installation settings and the installed-operator card, with hover and keyboard-accessible help. Preview does not start work. Current management and application/work-repository scope authorize shared processing coordination across logins; they do not grant another actor's private values, credentials or execution history. See [application recovery](../../sdd/spec/operators.md#req-operator-210-owner-authorized-application-state-recovery). <!-- @impl: src/operators/distribution.ts::parseOperatorManifest -->

Open the lock-reset icon to inspect **Recovery preview**; a fresh preview focuses that heading without resetting locks, starting work or changing settings. Use **Load more locks** until the preview is complete, then **Reset N locks** (N is the eligible count) explicitly submits the reviewed eligible key/version pairs. Pending, incomplete, stale or unconfirmed previews cannot authorize a new reset. **Cancel**, available when no request is pending, closes the preview and returns focus to its lock-reset icon; it submits no reset and does not undo earlier resets. <!-- @impl: web-ui/src/components/OperatorRecovery.tsx::OperatorRecovery -->

An explicit reset requires unchanged record versions and closed, fully accounted original authority with no external writes. Root selects and verifies the original internally; a different authorized login is not a processing hold. Eligibility uses functional lease/journal bindings, not optional diagnostic bindings. A missing SDK receipt is not proof of non-admission, and abandonment is not fabricated settlement. Root retains original evidence, records the reset outcome, and does not change installation configuration, scheduling or inference. Unknown writes, active claims and unavailable functional proof remain protected. Package and Host support require separate qualification; this source contract is not a deployment or processing-acceptance claim. <!-- @impl: src/operators/registry.ts::recoverApplication --> <!-- @impl: src/operators/application-recovery.ts::releaseApplicationState -->

**Deployment identity.** Enterprise uses a verified human Access application token and current issuer-bound memberships. Onboarding uses the existing app-signed GitHub session and individual permissions only. It binds the numeric GitHub subject to its issuer and login app, checks the active account and role, and never forwards the cookie as Access. Signing in does not connect a repository. The parent seals only the original credential, keeps its expiry and rechecks authorization before protected work. A refreshed browser login does not extend an existing delegation. SaaS and default mode have no Operator surface. Conductor, boundary Actions and webhook admission remain Enterprise-only.

In **Administration → Operators → Access & Permissions**, administrators choose Nobody, Everyone eligible or selected users independently for each permission. Only Enterprise supports verified issuer-bound groups. Everyone excludes anonymous, pending and blocked onboarding accounts. Onboarding starts opt-in. The Enterprise upgrade preserves existing shared assignments and preselects those runners and managers when the administrator first edits the controls.

For **Selected users** or **Selected users or groups**, search by email or verified group ID. Choose a result by touch or with the arrow keys and Enter. Escape closes the results. Typing alone never grants access. Review the count and remove individual selections before saving. An assignment marked **not listed in this session** stays saved unless removed. Registration, manager and runner grants, and Catalog publication use the same picker.

- **Use operators** allows personal activation and execution, subject to the operator’s own access rules.
- **Create private operators** does not grant permission to run them.
- **Schedule operators** additionally requires Use, a supported schedule and explicit consent.
- **Manage shared operators** requires assignment to the operator. Administrators can manage without assignment. Neither role automatically provides invocation, private history or publication rights.

**Operator permissions** shows who can use, create, schedule or manage Operators. Open one row, choose an audience and select **Apply selection** to stage the change. **Cancel** leaves that audience unchanged. Choose **Save permissions** to commit. While the directory loads, the saved rules remain visible but read-only.

Switching Operator sections, including with Back or Forward, asks before dropping unsaved permissions, limits or a draft reply to a submission ([REQ-OPERATOR-049 AC6](../../sdd/spec/operators.md#req-operator-049-operators-management-interface)). **Keep editing** restores the draft. **Discard edits** leaves without saving access changes or sending feedback.

**Capability limits** are separate from who can use an Operator. First choose the environment’s maximum actions. Open **Source-specific limits** and switch between **Private copies** and **Curated Operators** to set narrower limits. **Advanced limits** controls response size, MCP tools and request IDs. Back keeps pending edits; **Cancel** in limits resets only the limits. Check whether the save button includes both permissions and limits before confirming. Private installations require an explicit policy. Existing centrally managed installations retain their restrictions until you save separate limits; then the curated ceiling applies. Reductions affect existing installations, including replay and scheduled delivery.

Allow exact HTTPS hosts or `*.example.com` for subdomains only. GitHub reads and writes have separate controls. Write access also requires a configured repository and the owner’s connected grant. Enter named Portal tools as `mcp:portal:tool` at the environment level and select them per source. A tool still needs a package declaration and installation approval. No setting bypasses egress policy.

<a id="scoped-r2-storage"></a>
**Scoped R2 storage.** In Enterprise and onboarding, turn on **Scoped storage** under **Maximum allowed actions**, then turn on **R2 storage** separately under **Private operators** or **Curated operators** and save. To remove the maximum, turn off both source switches before saving. The package must request it and both the Operator and installation must approve it. A reviewed Catalog copy uses the curated limit, not the creator’s permission. Missing limits deny Dispatcher storage, even for an older shared installation. Turning off R2 also stops cached reads and writes. Existing Enterprise Conductor session and Sync scopes are unchanged. <!-- @impl: src/operators/policy.ts::sourceRestriction --> <!-- @impl: src/operators/catalog-submission.ts::catalogPermissions -->

The [application client](api-reference.md#dispatcher-capabilities) can read and write UTF-8 objects only under a parent-selected prefix in the execution owner’s bucket. A storage-only package can read during preparation. Writes also require an answered assessment, so a writer needs `inference` permission. Runs share data only for the same deployment, owner identity, installation and immutable package pin. Switching release or reinstalling selects a different namespace. No filesystem, Pi files, bucket listing, credentials or deletion are available. The parent checks the bucket’s ready encryption regime before sending and before releasing results. This is a ready-state check, not a migration lock. <!-- @impl: src/operators/dispatcher-storage.ts::prepareDispatcherStorage -->

The Enterprise and onboarding Administration Operators link opens `/operators`; bookmarked `/admin/operators` routes reach that same catalog, never the retired Endpoint URL editor ([REQ-OPERATOR-008](../../sdd/spec/operators.md#req-operator-008-enterprise-operator-administration-surface)).

SQLite-backed `OperatorRegistry` owns local revision/order transactions, not human authorization or network I/O. Create starts disabled/unapproved; approval and enablement are separate current-revision mutations. Distribution replacement validates/encrypts before CAS, disables/clears approval and leaves admitted receipts unchanged. Bad input/encryption preserves state. `getProtectedDistribution` is parent-only. Manifest approval stores full compatible metadata/digest against stable ID/current endpoint; receipt copies it, later changes cannot rewrite it. Bounded `manifestJson` RPC text avoids recursive serialization without weakening validation. Policy JSON is bounded 64 KiB, lists 128, finite supported methods/reasoning, lowercased hosts/repos; unknown identity/bucket, unsafe paths, duplicate or invalid defaults reject. Replacement disables admission and leaves pinned receipts unchanged.

`admit` checks enabled approved revision and absolute human deadline; identical concurrent intent/activity reconciles, changed identity/input/revision/deadline conflicts. <!-- @impl: src/operators/registry.ts::admit --> Receipt-before-disable can reconcile under remaining authority; disable-before-receipt denies. Readback after expiry grants no renewal. No cross-DO transaction or child Registry binding.

Old `/api/admin/operators` registration/discovery/approval/key routes return 404 even Enterprise; `/admin/operators` bookmark redirects to `/operators`. Installed release catalog uses `/api/operator-management` with independent human/grant checks. Enterprise admins use incumbent Administration navigation, eligible non-admin managers standalone entry; navigation below header on mobile is not authority. Gate 1 records are retained but cannot prepare new work; already-prepared fixture loopback denies and deployment does not dispatch it.

<a id="req-operator-008-preserved-clauses"></a>
<a id="req-operator-049-preserved-clauses"></a>
<a id="catalog-profile-pill-colors"></a>
### Catalog and installation presentation

Detail leads with uniquely enabled pin; ambiguous configurations require explicit selection and unavailable pins cannot borrow another purpose/version. First installation pins exact release without enabling, uncertain creation/promotion reconciles existing unpinned installation without duplication. Labels prefer the verified tag, then retained version, then GitHub release ID. Publication time is independent: missing dates stay missing. Each alternative occurs once with description/date; older-pin metadata refresh cannot change enablement. Compatibility/technical identity stay in technical details.

Shared registration status is Enabled/Disabled. Submitted versions show approval and publication separately. Purpose, category, version, date and status remain distinct. Without an administrator label, the verified first-party Conductor can display Pull Request Reviewer and other packages use their authored names. The verified package identity remains available after renaming. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement -->

Search opens beside Register via existing MDI icon, filters while typing without submission, clears on close and ignores stale responses. Catalog profile pills use selected accent; detail pills/muted metadata stay unchanged. REQ-OPERATOR-049's real-browser `checkOperatorPillColors` check remains a manual obligation under two accents, not jsdom evidence. Mobile sections remain horizontal with local action/save feedback; long names/errors must retain focus/scrolling.

Managers/runners/saved grants/unverified choices stay distinct. Selectors use configured users and live verified stable groups, retain saved missing choices until deliberately removed, disable saves when choices unavailable and reload on explicit stale refresh. Environment → Access & Identity links to the global controls under Administration → Operators, not an individual operator. Ceiling edits within Environment limits use exact revision, preserve pins/scope/grants/policies, disable installations and require explicit re-enable; reject rather than clamp. Source/technical disclosures stay outside restrictions. Conductor scope IDs match configured session/storage labels, do not provision profiles; Dispatcher has no session/resource profile. Realm is compatibility metadata, not UI choice/filter/permission boundary. Blank registration limits reject; restriction saves preserve saved unused configuration without JSON editor.

Guided launcher exists only for authorized pinned supported Dispatcher manifests: repository-only journey submits the saved configured repository, displays it read-only, ignores URL/DOM overrides and cannot start without it; it discloses discovery/research/comments/conditional merges. The legacy journey submits an editable repository and positive PR with read-only disclosure. No universal target, start on open or unsupported-schema launcher. Uncertain start blocks another until exact owner Activity reconciles; failed preparation cannot reuse previous Activity. Conductor Review has no ad hoc launcher.

### Operator management interface acceptance

Use authorized Enterprise Integration and onboarding fixtures for the shared controls. For Enterprise-only checks, use a protected Enterprise Integration candidate. Use existing installations/releases, unavailable pins and metadata/error captures. Record revision, viewport, theme and per-row results. Missing states are unavailable. This read-only method authorizes no registration, promotion, enablement, save, invocation, refresh or fixture corruption. [Operator requirements](../../sdd/spec/operators.md) retain separate native and guided-launcher qualifications.

| Contract | Action and required outcome |
|---|---|
| OPERATOR-008 | Open Administration's Operators link and the existing bookmark, then catalog/installed detail. Verify separate controls and exact pinned identity/purpose. An unavailable pin must not borrow another release's purpose. |
| OPERATOR-073 | Compare selected and alternative labels to retained metadata: tag, then retained version, then GitHub release ID. Check UTC publication time independently; never infer a missing date. Do not change pins to obtain a case. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> |
| OPERATOR-049 layout | Inspect long-name detail, Advanced disclosure and existing errors at narrow/medium/wide widths. Focus, scrolling and actions remain reachable; numeric controls use 1/2/3 columns with aligned reset controls. Mobile sections stay horizontal; feedback and repeat-action/logging spacing match the accepted design. |
| OPERATOR-049 appearance | Compare next-manual inference hierarchy, model details, right-aligned selected-accent status and keyboard disclosure with installed-version presentation. Under two accents, use existing `scripts/browser/check-operator-pill-colors.js` on catalog/detail. Every comparison matches; link and warning/error/success semantics remain distinct. Opening disclosure never saves. |
| OPERATOR-049 navigation | Test phone, tablet and desktop widths, default and enlarged type, and two accents across all four sections. Links stay put. Headings, search and actions align and wrap. Center empty, loading and unavailable states, not populated rows or form hints. Verify keyboard access with long labels. |
| OPERATOR-224 | In both supported modes check the selected counts and search by keyboard and touch, including a long email and no matches. Verify issuer-bound choices only in Enterprise. Read disabled switch explanations and compare private and curated storage prerequisites without saving. Choices do not provision resources. |
| OPERATOR-075 | Compare **Your next manual run** to the verified Codeflare default. No model picker or second login appears. Test an incomplete Pi-native setup: activation stays off and identifies the missing session step. Check that Advanced restrictions can block but cannot replace the default. |

Preserve [verification boundaries](#verification-boundaries), including hosted execution and OPERATOR-058 guided-launcher acceptance. Compare saved feedback only with its original authorized operation; never repeat unknown effects.

<a id="activity-admission"></a>
### Activity admission

Activity persists private prepare intent/start SHA-256 verifier/deadlines before Registry reconciliation; raw token is never stored and prepared is not queued. `start` validates capability before I/O, persists pending intent, requests same Activity receipt, and on lost response keeps pending/unconsumed. After matching receipt/fresh expiry one local transaction erases verifier and queues once. <!-- @impl: src/operators/activity.ts::start --> Queued is not started/completed; unknown mutations remain fenced. Future-eligible inference has the separately charged recovery policy below; unknown Activities are never restarted.

## Private assessment qualification (REQ-OPERATOR-229)

Candidate CI and deployment packaging verify **Flue 3.0.0-beta.4** in the main Worker. Build qualification alone is not hosted acceptance. The published plugin selects Agents 0.35.x, not the version on upstream main. Resolve 0.35.1 with the same Pi 1.8.0 family as the runtime and SDK. The workspace agent is a separate installation. The Worker has no public Flue routes, direct child network or new environment binding for the generated class. A build-only Cloudflare configuration contributes the `FlueOperatorAgent` SQLite export. The Wrangler dry run preserves existing bindings and migrations and adds only that class in v5. Do not deploy the qualification fixtures.

The [read-only example](../../src/__tests__/operators/fixtures/brief-child.ts) requests a release summary, reads an approved source through `OPERATOR` and checks the quoted evidence on settlement. Each step runs in a fresh child. The parent persists one intent before sending: the unique request ID and original inputs determine the private object name. A numeric submission is local to that object. Never dispatch a follow-up to reconstruct progress. The parent checks the original admission and receipt before reading or cancelling. A cancelled wait is not a cancelled generation, an abort acknowledgement is not settlement and an unanswered reply carries no proposed result.

The [CI probe](../../scripts/ci/verify-dispatcher-worker.mjs) checks the real entry, namespace, WebSockets and routes. The [upload check](../../scripts/ci/dispatcher-upload.mjs) compares each workerd module's bytes and MIME type with Wrangler's dry-run multipart payload before applying the 64 MiB uncompressed platform ceiling and the separate 6,800 KiB gzip regression budget.

A separate [synthetic entry](../../src/__tests__/operators/fixtures/dispatcher-resume.mjs) uses the same generated class and a disk-backed parent journal. One process stops after the release read commits but before the reply returns; another reopens the original task and retrieves the recorded evidence. A separate interruption during generation must not purchase a retry. The tests use no external provider.

In CI, follow `DISPATCHER_RECOVERY` by scenario and process phase. `journal.recover` confirms a parent lookup and return, not model acceptance (`model.input`). Only `settlement` reports the verified Flue outcome, before any checks on final markers. For example, a `tool.diagnostic` of `non_json_symbol` before `model_error` means the tool reported a strict JSON rejection. Check the RPC boundary: the parent reply carries a non-enumerable disposer, which must not reach Pi’s memo. A started step without an outcome is a gap, not proof it failed.

These synthetic events are not production Activity records. Successful qualification is not deployment, live authorization or permission to replace existing installations.

<a id="normal-dispatcher-hosting"></a>
## Trusted Dispatcher hosting

Installed Dispatcher configuration labels **your next manual run**, using the current invoking caller rather than the operator creator. Existing `GET /api/operator-management/options` accepts optional `installationId`; management visibility and independent invocation rights still apply. Its nonsecret `inference` projection reports `selected`, `blocked`, `unconfigured` or `unavailable`; without installation context, `profile` is caller-owned metadata, not an eligibility promise. Native reads only the caller's saved R2 settings through the normal Dispatcher settings reader and its owner/current-authority/encryption/deadline guards (exact-model reasoning, then global, then provider default). It does not create an Activity, read credentials, resolve SDK authentication, refresh OAuth or send inference. Managed reports the current owner’s effective Codeflare route and reasoning. Responses are no-store.

The accessible colored status describes a **saved selection, not authentication or execution success**; SDK model support and current execution authority are rechecked at run time. Neither source offers a Dispatcher model picker or automatic fallback. Asynchronous status and installation-context changes do not turn unsaved permission or capacity drafts into the displayed effective selection. Source/component tests do not establish rendered narrow/wide acceptance. See [next-manual inference preview](../../sdd/spec/operators.md#req-operator-096-next-manual-dispatcher-inference-preview) and [configuration typography](../../sdd/spec/operators.md#req-operator-049-operators-management-interface).

Codeflare hosts one generated Flue agent in the main Worker. Each assessment has its own named SQLite object. The application supplies only approved TypeScript and data. A fresh private Worker receives `OPERATOR` and no network binding, Flue namespace, identity or credential. The Activity, not the package, checks permissions and owns external-operation receipts.

Selection and enablement commit against the signed expiry of the original request credential, which reauthorization does not renew. The source fence is distinct from evidence of live Access revocation during a Registry write. <!-- @impl: src/lib/jwt.ts::verifyHumanAccessJWT --> <!-- @impl: src/operators/registry.ts::managementFence -->

Flue owns its conversations, task recovery and alarms. The existing Activity owns the original run and its next business decision. Neither a read of an Activity nor a request for diagnostics drives the application.

For an active assessment, Activity verifies the original admission and makes one [Flue submission read](../../src/operators/dispatcher-assessment.ts) without `wait` through an in-process router. There is no public agent URL. A matching `202` (`queued` or `placed`) releases the invocation. The existing five-second Activity recheck observes that same receipt, not a new message. Only a matching `200` proceeds to settlement validation. This keeps Activity from renewing long requests into Flue while Flue calls back for tools and inference. The recheck is separate from both PiHarness recovery and the installation’s discovery interval.

The shared Flue provider calls Activity over private RPC, not through an installed Worker, a user session or an application-facing model endpoint. Pi builds the request from the full transcript. Only the parent handles Gateway credentials, saved Pi authentication and the transport policy. Non-inference steps need no Pi profile. See [the protected operation boundary](#dispatcher-oauth-maintenance-and-phase-projection-boundary).

The private stream carries text, reasoning and tool arguments as deltas. The Activity checks each frame for reflected credentials, including matches split across fragments. The receiver rebuilds Pi’s live partial message; only the original terminal event, committed before delivery, can settle the request. A [replay](../../sdd/spec/operators.md#req-operator-222-dispatcher-model-permit-delivery-fencing) returns that event after an empty start, without rerunning the provider. <!-- @impl: src/operators/dispatcher-model-stream.ts::frameWriter --> <!-- @impl: src/operators/dispatcher-model-stream.ts::readModelEvents -->

The selected Pi adapter must accept a per-request HTTP transport. Unsupported adapters fail before a credential is opened. Neither an application-supplied catalog, `models.json`, a credential command nor a coding-agent extension participates in selection. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::dispatcherNativeModel -->

Dispatcher cannot use an ordinary session for profile discovery, model execution or observation upload. The workspace’s private Review applicability check is separate. <!-- @impl: src/operators/dispatcher-owner-inference.ts::OperatorOwnerInferenceAuthority -->

Session-independent inference is not yet hosted acceptance. The application cannot discover a profile, request credential maintenance or claim an inference attempt. Settings and request authentication come from trusted services in Codeflare.

Exact-source Root and App CI, reviewed deployment and fresh hosted inference/result/collection acceptance establish different outcomes. Prior Host-handoff or managed-seed receipts do not qualify the replacement; existing Conductor and KILL behavior is unchanged.

The approved application and the platform build have different trust boundaries. Codeflare verifies the generated agent and pinned SDK, and reopens the exact application bytes by release digest on every step. An installation does not supply a generated Flue class, host connection or public control route.

Reauthorization verifies the same request JWT, so it cannot extend the signed expiry. Registry selection and enablement check that expiry and the applicable revisions inside their write transactions. Registry writes do not perform a fresh external Access membership check after the route’s final reauthorization; an external revocation in that interval is not independently fenced by the write. The revocation fixture does not exercise that interval. Qualify replacement cleanup separately from inference, settlement and PR processing; none of those outcomes establishes the others. See [revision-checked enablement](api-reference.md#dispatcher-enablement).

A retired installation cannot start a run. Discarding an installation does not resolve a possibly delivered GitHub write. Reconcile remote evidence before any replacement attempt.

<a id="worker-loader-boundary"></a>
<a id="loader"></a>
## Runtime and Dispatcher host

`loadOperatorWorker` uses fresh `LOADER.load()` default entrypoint with only parent `env.OPERATOR`, explicit intercepted outbound or null, no inherited environment, cached `get()`, retry or fallback. Parent owns approval/authority/admission and capability construction; Activity owns durability/cancellation/reconciliation. Production declares Loader and SQLite Activity owner. Synthetic pinned Wrangler/workerd fixture is not live Access/provider/durability proof.

<a id="activity-to-worker-driver"></a>
<a id="request-attached-orchestration"></a>
### Direct execution

CSRF-protected `POST /api/operator-activities` derives the verified owner, selects enabled revision and pins bounded invocation/artifact/policy/context; caller cannot select principal/bucket/credential. Missing parent loopback authority fails before start. Winning start attaches one `runOperatorActivity`; duplicate/rejected starts schedule nothing. It reopens authority, fetches receipt-pinned artifact and drives fresh Worker under generation-bound capability with null outbound. <!-- @impl: src/operators/orchestrator.ts::runOperatorActivity --> <!-- @impl: src/operators/orchestrator.ts::bindOperatorRuntimeCapability -->

Request-attached bundle transport and drive share an absolute deadline capped by human expiry: admitted `driveTimeoutMs` for management Dispatcher (default120seconds),25seconds otherwise. This bounds the attached attempt, not asynchronous completion or physical cleanup. Invalid preparation schema or bounded input rejects before Activity admission. Once a runtime drive is reserved, malformed/oversized updates, expiry or uncertain execution fence it unknown rather than authorize replay. Installed Dispatcher effects use Activity-bound capability; retired Gate1 and unsupported profiles deny without container. <!-- @impl: src/operators/orchestrator.ts::runOperatorActivity --> <!-- @impl: src/operators/operator-runtime-capability.ts::OperatorRuntimeCapability -->

<a id="durable-drive-checkpoints"></a>
### Drive checkpoints

`beginDrive` reserves one admitted generation; only safely waiting checkpoint resumes under new generation. For other profiles, `commitDrive` requires current running generation and valid human authority. Updates are `{ schemaVersion: 1, status, checkpoint, result? }`, status waiting/completed/failed; unknown fields/version/oversize preserve state. <!-- @impl: src/operators/activity.ts::commitDrive -->

A Dispatcher cannot commit a generic drive update. It returns a [private application decision](api-reference.md#application-workflow-control) with a bounded JSON checkpoint. The Activity commits a validated report and its collection state together. Other profiles retain the 64 KiB update limit. <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @impl: src/operators/activity.ts::commitDrive -->

Cancel fences `cancel-requested`; interrupt fences unknown. Neither claims compute stopped. Cleanup must stop only owned compute, honestly retain pending/failed/unknown and forbid post-expiry uploads.

The owner’s cancellation acknowledgement uses the activity-summary contract, not a detail payload. Repeating a never-driven management Dispatcher cancellation without a resource profile and with the same durable proof is idempotent. A never-driven cancellation can report stopped cleanup only from durable proof that no runtime was acquired; an absent lease alone is not proof. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/operators/activity.ts::cancelDrive -->

### Replacement cleanup verification

Installation retirement is a separate, authorized cutover. Identify dedicated Workers and dependent bindings before withdrawing them. Never remove shared resources, owner credentials or remote review history. A missing receipt is not proof of non-delivery. Do not retry an uncertain write until its original effect is reconciled.

<a id="managed-dispatcher-host"></a>
<a id="req-operator-048-preserved-clauses"></a>
<a id="req-operator-048-contract-details"></a>
### Managed Dispatcher host

The Activity persists a delivery and checkpoint before calling application code. It persists the original assessment intent before contacting Flue. Each dispatch has a fresh name and request ID. Numeric submission IDs are local to the named instance; they can repeat across assessments. The Agent's public admission, read and abort operations are the only execution controls. <!-- @impl: src/operators/dispatcher-assessment.ts::prepareAssessment --> <!-- @impl: src/operators/activity.ts::#advanceApplication -->

| Interruption | What the next Activity wake may do |
| --- | --- |
| Dispatch acknowledgement lost | Verify all original bytes, then retry that exact request on that exact instance within the admitted submission limit. |
| Read interrupted | Reopen the original instance, verify the admitted request and resume the same read. Do not dispatch. |
| Decision interrupted | Reopen the pinned application using the persisted checkpoint and settlement. Reauthorize every operation, even a cache hit. |
| Model send or mutation uncertain | Hold completion. Never infer non-delivery or purchase another generation. |
| Grant expired, revoked or cancelled | Fence the generation. No child may use a stale capability. |

A single recurring Activity check covers outstanding business work, separately from the original deadline. It is retired when work settles or is fenced. The Activity never forwards SDK alarms or drives Pi recovery. Cancellation fences before withdrawal. A queued submission can be withdrawn; a placed submission needs an instance abort. Only a matching aborted settlement confirms the stop. This does not prove resource deletion. <!-- @impl: src/operators/activity.ts::#scheduleDispatcherRecheck --> <!-- @impl: src/operators/activity.ts::#stopAssessment -->

<a id="req-operator-051-preserved-clauses"></a>
<a id="req-operator-051-contract-details"></a>
### Enabling inference ([REQ-OPERATOR-075](../../sdd/spec/operators.md#req-operator-075-installation-permission-choices-and-explanation))

1. Review **Your next manual run**. If inference is required, activation checks your default. You need management and invocation permissions. This check sends no model request, does not test the vendor login and never refreshes credentials.

2. For **AI Gateway**, no Pi setup is needed. Ask an administrator to correct a missing or ineligible default. Check operator and installation restrictions under **Advanced settings**.
   - Omitted restrictions permit only the eligible managed default. An explicit empty route list denies every Gateway route.
   - Explicit reasoning levels require approval. Provider default is not Off. Saving a restriction disables new runs until you re-enable the installation.

3. For **Pi-native**, approve the source in both policies. In your own Pi session, use `/model` to choose a supported provider and model, then `/login` to sign in to that provider.
   - Wait for successful sync to R2. You can then close the session. Refresh the installation and activate it again.
   - Dispatcher checks only the selected login and saved model settings. Gateway reasoning restrictions do not set your Pi reasoning.

4. New manual runs use their invoker’s current default. Automatic runs use the original delegating owner’s current default under the unexpired delegation.
   - A changed or revoked selection cannot silently redirect an assessment already in progress. Inspect that Activity before deciding whether to start new work.

Conductor retains its own installation preferences and reasoning override. Ordinary Pi settings and login are unchanged by Dispatcher setup. <!-- @impl: src/routes/operator-management.ts::requireDispatcherSetup --> <!-- @impl: src/operators/inference-selection.ts::resolveDispatcherDefault -->

### Dispatcher OAuth maintenance and phase-projection boundary

Owning contracts: [inference selection](../../sdd/spec/operators.md#req-operator-007-operator-aware-inference-selection), [profile admission](../../sdd/spec/operators.md#req-operator-047-generic-directed-profile-admission), [credential renewal](../../sdd/spec/operators.md#req-operator-100-owner-credential-renewal-boundary), [native profile authority](../../sdd/spec/operators.md#req-operator-102-native-dispatcher-profile-authority), [execution](../../sdd/spec/operators.md#req-operator-048-dispatcher-execution), [repository-only transport](../../sdd/spec/operators.md#req-operator-062-repository-only-dispatcher-transport), and [model permit delivery fencing](../../sdd/spec/operators.md#req-operator-222-dispatcher-model-permit-delivery-fencing).

The shared Flue 3 agent always addresses `codeflare/owner`. This is a fixed private provider, not a credential or a choice exposed to applications. Its object name locates an Activity; only the full assessment, generation, input, release and active delivery can authorize a call. The Activity resolves the profile locally and reopens the original Access identity or sealed delegation. The owner does not need a running session. Neither the old profile endpoint nor a prior installation secret grants access.

| Operation | What the parent checks | What survives interruption |
|---|---|---|
| Research read | Pinned application, declared tool, Pi task ID, current delivery and read-only fetch grant | Each keyed response and digest in the Activity journal. A repeat rechecks permission before returning that task’s exact result. |
| Application effect | Live step, destination, verb, saved write repositories and original request | A confirmed response, or uncertainty. An uncertain write requires later verified readbacks; it cannot be resent. Publisher comparison returns a boolean, never the `/user` profile. |
| Model generation | Admitted profile, full Pi transcript including tools, original assessment and turn | The terminal Pi event after commit, not a second copy of the HTTP stream. Partial output, missing slots or an interrupted send cannot authorize another purchase. |

Only stock Pi constructs and parses model HTTP. The parent supplies its request-local fetch, keeps provider auth and environment out of the application, and forbids redirects. The managed route uses the usual AI Gateway interceptor, including its existing REST 404 compatibility leg. Native generation uses only supported built-in HTTP adapters, validated provider destinations and the configured strict-egress path. Missing strict transport never permits direct fallback. A transport exemption grants no resource rights: there is no application grant to the owner’s private R2 bucket or an undelegated MCP portal.

**Renewal is separate from inference.** Pi 1.8’s refresh methods accept an abort signal but no fetch argument. `scripts/bundle-dispatcher-oauth.mjs` writes the pinned provider factories and OAuth flows with a module-local fetch. Both it and the script-free Worker test configuration use the same [scoped module](../../scripts/dispatcher-oauth.mjs); tests with no generated file load it in memory only. `AsyncLocalStorage.run` binds it to the current renewal only; there is no Worker-wide replacement. The trusted metadata object checks the fixed endpoint and method, current authority and egress policy before each exchange, including the Copilot catalog request. A redirect, unsupported flow, unavailable policy or missing required Gateway stops the operation. Changing the SDK version requires reviewing these paths again.

For GitHub, the interceptor checks the reserved operation and current owner bucket before the token exchange, again before saving a rotated grant and before the repository call. Revocation blocks the remaining steps. It cannot undo an exchange already accepted by GitHub.

For Pi, the existing bucket-owner metadata object serializes renewal for the selected provider. It rereads the owner’s `settings.json` and `auth.json`, preserves unrelated provider entries and conditionally replaces the whole file by ETag. Only derived request authentication crosses the private RPC. The SDK’s public `bun-oauth` registration supplies static flows for bundling; no Bun runtime, SDK patch, interactive login or environment lookup is involved. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::dispatcherOAuthRefresh -->

SDK auth failures retain a fixed auth/oauth message plus the public SDK error code and request-owned abort/timeout classification, never raw SDK messages, causes or token-response bodies. These local classifications do not establish a vendor rejection or repair the underlying authentication failure. Existing read-only R2 errors retain their causal evidence; credential-bearing PUT transport failures retain a fixed persistence error rather than a potentially secret-bearing request/body. An unchanged credential returned by the SDK's locked freshness recheck does not rewrite the R2 object. Literal-key validation, original authority/CAS fences and managed Gateway credential handling remain unchanged. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials -->

Owner, source/selected provider/model, live execution/generation, original deadline and encryption regime/key are checked before persistence and return through request-owned Root RPC authority, revoked when the request ends. SDK starts refresh with its own 15-second timeout and may finish after caller cancellation; that does not grant late write authority. <!-- @impl: src/operators/dispatcher-sdk-services.ts::dispatcherSdkCredentials --> <!-- @impl: src/container/index.ts::dispatcherSdkCredentials -->

The existing AD91 writer protocol is a KV ready-state gate, not mutual exclusion: `isBucketMigrating` only reads status; ordinary upload writers hold no migration barrier, and migration chunk leases do not coordinate them. Credential PUT uses that same ready-state gate plus current key/regime snapshot checks and ETag CAS; it does **not** prove exclusion against a conversion starting between check and PUT. No new writer-lease architecture is introduced. This existing-protocol race remains an explicit security qualification, not a claimed guarantee. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials -->

If upstream rotates a refresh token but cancellation/revocation, CAS conflict, encryption change or storage failure prevents persistence, the old stored token may no longer refresh: reconnect using the existing Pi login/sync recovery and start a new explicitly authorized Run. No stale auth, refresh retry, failed-inference resend or deadline extension is authorized. <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials -->

The former configuration, credential, model-admission and model-fetch callbacks are not an application protocol. A fresh scoped child receives only approved application data. The parent checks an operation’s logical identity independently of the short-lived child call so a reconstructed safe read can recover its original evidence without reviving an old grant. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @impl: src/operators/activity.ts::readAssessmentTool -->

Source/regression coverage does not establish hosted qualification. A vendor refresh rejection does not by itself identify an SDK-version or source-selection defect; this settings slice authorizes no credential, grant or SDK-internal repair.

Provider-mode qualification procedures belong to the [operator diagnostics guide](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/documentation/diagnostics.md#provider-mode-qualification). Root credential and transport checks alone establish neither application acceptance nor the historical cause of a provider rejection.

<a id="legacy-read-only-assessment-boundary"></a>
[Read-only assessment policy](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-operator-051-renovate-dispatcher-assessment) is owned by Dispatcher. Original stored evidence and receipts remain immutable.

<a id="req-operator-047-contract-details"></a>
<a id="req-operator-047-preserved-clauses"></a>
<a id="request-ownership-and-meaning-of-transport"></a>
## Repository-only transport and recovery

```text
Private application step → scoped OPERATOR binding → Activity journal → existing interceptor → approved remote API
```

This path uses Worker service bindings, not a running user container or Pi session. “Protected transport” names the platform's existing authorization and journal boundary, not an additional runtime. Package chooses URL/method/permitted body; parent uses original human and GitHubInterceptor/EgressController credentials, never independent child credential-bearing client/repository mirror. Wrapper response limits are not GitHub or Flue server limits. Application selection and pagination are described in the [operator guide](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/documentation/renovate-use-case.md#which-prs-are-included).

The operator-only “Inference limit (bytes)” applies to both request and response bodies, defaults to 1,048,576 (1 MiB) and accepts positive safe integers through `Number.MAX_SAFE_INTEGER` ([REQ-OPERATOR-045](../../sdd/spec/operators.md#req-operator-045-delegated-management-and-invocation)). Source/result limits and operator-configured operation/deadline gates remain separate. The existing stored `inferenceRequestBytes` field supplies both inference directions; no new setting or migration is required. Platform limits still apply. Package composition/source inventory lives in [Reusable Dispatcher](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/documentation/reusable-dispatcher.md).

Parent-normalized input/resource/release/installation identities precede loading. Every protected effect rechecks generation, current human or explicit bounded Dispatcher delegation, pinned revisions, policy, expiry and cancellation; a captured JWT/workflow identity alone cannot substitute. Loader exposes approved non-secret GitHub API origin, decimal source response allowance and optional closed admitted-target metadata to repository-only code; legacy bindings unchanged. Trusted Activity ID supplies existing native inference replay namespace, with signed tool replay isolated between Activities; it creates no workspace session or new auth. <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @test: src/__tests__/llm-interceptor.test.ts (Dispatcher uses real native inference with stable Activity-isolated signed tool replay) -->

Interactive and non-delegated operator identity resolution distinguishes verification failure from a verified identity with no groups. Invalid, revoked, unavailable, malformed or expired identity denies that authorization even with an explicit email grant; omitted groups on a verified identity can still use the grant. Conductor, Activity reauthentication and delegation issuance retain live verification. Scheduled Dispatcher work instead validates its explicit Codeflare delegation and current local permissions; this is not a cached-verification fallback during an outage. Ordinary human authentication and permission configuration are unchanged. See [REQ-OPERATOR-061](../../sdd/spec/operators.md#req-operator-061-authorized-application-triggers-and-coordination). <!-- @impl: src/operators/operator-runtime-capability.ts::authorizeDispatcherPlan --> <!-- @impl: src/lib/access.ts::resolveOperatorGroupIdentity --> <!-- @test: src/__tests__/operators/dispatcher-source-identity.test.ts (REQ-OPERATOR-047: %s denies the current Dispatcher authorization without poisoning later verified no-group work) -->

All new manual and automatic Dispatcher work enters the same application-owned workflow with immutable input/configuration. Root enforces current authority and exact delivery receipts, not a Renovate singleton, bot/window, phase or merge policy. Retained singleton/admission records are read-only compatibility evidence for the application. Their original actor remains private provenance, not a barrier to authorized shared PR coordination; active authority and uncertainty still prevent unsafe replacement. See [application policy](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md).

**[GitHub branch protection](../../sdd/spec/operators.md#req-operator-232-dispatcher-github-branch-protection-evidence).** A `404` alone cannot distinguish absent classic protection from a hidden resource. For an authorized `GET /repos/{owner}/{repo}/branches/{branch}/protection`, the [GitHub interceptor](../../src/github-interceptor.ts) returns only the fixed `Branch not protected` message when GitHub explicitly reports it in a bounded JSON 404. Repeated top-level `message` or `status` keys make the error ambiguous. Ambiguous errors and responses that reflect credentials in any JSON key or value stay opaque on read and replay, even with JSON escapes. Rulesets can still protect the branch. The application must verify effective rules, checks and the current target before merging. A published `MERGE` verdict is not a merge receipt. If a later check fails, compare the original Activity with GitHub; do not retry an already reviewed head. <!-- @impl: src/github-interceptor.ts::dispatcherGithubError --> <!-- @test: src/__tests__/operators/dispatcher-protected-tools.test.ts (does not turn ambiguous GitHub errors into evidence of absent protection) -->

### How is the operation budget calculated?

The Dispatcher operator's **Operation limit per run** defaults to 1024 and accepts positive safe integers under [REQ-OPERATOR-045](../../sdd/spec/operators.md#req-operator-045-delegated-management-and-invocation). The parent uses the originally admitted operator policy; an installation or package cannot override it. Each distinct journal reservation in the current admitted generation consumes one slot across source reads, discovery, research, inference attempts and effects. A new model turn needs a new reservation. Repeating an uncertain send is forbidden. Completed identical operations reuse their entry; receipt lookups, resolution and finish add none. Authorized recovery reads consume slots; interceptor-internal HTTP requests are not separate reservations. [REQ-OPERATOR-103](../../sdd/spec/operators.md#req-operator-103-dispatcher-operation-accounting) owns this accounting; [REQ-OPERATOR-101](../../sdd/spec/operators.md#req-operator-101-operator-budget-policy) owns admitted capacity policy. <!-- @impl: src/operators/dispatcher-operation-limits.ts::dispatcherOperationLimit --> <!-- @impl: src/operators/activity.ts::dispatcherOperation -->

Receipts supply actual used/limit counts; the default is not guaranteed workload coverage. [Application operation costs](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/documentation/renovate-use-case.md#which-prs-are-included) belong to Dispatcher.

Capability changes require a revision-fenced save and explicit installation re-enablement; effective no-ops preserve revisions/enablement. <!-- @impl: src/operators/registry.ts::setManagementCapabilities --> <!-- @test: src/__tests__/operators/operator-access.test.ts (REQ-OPERATOR-045: persists operator operation limit with revision fencing and unchanged installation policy) -->

<a id="sequential-pr-processing-and-failure-isolation"></a>
### Opaque application continuation

Preparation can read and coordinate but cannot publish. A research tool can only read. A new application invocation consumes a verified proposal or a definite failure, not the SDK reply. Only the consumer of an answer may write, within the saved repository grant. Retain the first claim origin across updates. A comment written while processing assessment A belongs to A, even if the same decision requests assessment B. Until the decision commits, A is not safe to release. <!-- @impl: src/operators/activity.ts::#applicationDecision --> <!-- @impl: src/operators/dispatcher-result.ts::verifiedDeliveries --> <!-- @test: src/__tests__/operators/application-execution.test.ts (links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment) -->

The child composes the report. The Activity checks every original delivery, the journal, the admitted output schema and actual UTF-8 bytes before committing. `model_error` and `faulted` can be reported as failures only after accounting. A missing, contradictory, interrupted, pending, reset or aborted outcome is not a failed row. A verified no-work result needs no submission. Failed rows can be first, middle, last or alone; no final success turn is needed. Owner attention survives even without counts. <!-- @impl: src/operators/activity.ts::applicationJournalAccounting --> <!-- @test: src/__tests__/operators/application-execution.test.ts (REQ-OPERATOR-048/098: collects the full immutable report with owner attention for exact failures (position=$position)) -->

### How do inference retries work?

The submission limit bounds attempts to acknowledge **one identical dispatch**. It is not a model retry limit. The fixed agent disables generation retries and compaction. A turn is identified by the original assessment, selected profile and complete transcript. Only a confirmed terminal event for that turn is replayable, and only under current authority. An interrupted or uncertain send cannot be retried as a fresh turn. <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @impl: src/operators/agents/operator.ts::Operator -->

The [recovery tests](../../src/__tests__/operators/application-execution.test.ts) exercise lost acknowledgements and read interruptions separately. The [Flue tests](../../src/__tests__/operators/fixtures/flue-native-cases.ts) use the public client. Neither establishes hosted acceptance, physical cleanup or permission to resume a historical Activity.

### Configurable parent capacities

Managers can open older Dispatcher registrations without resetting permissions. The registry omits retired limits from management responses and preserves the saved grants and current limits. Submitting retired fields is still rejected. <!-- @impl: src/operators/registry.ts::managementProjection --> <!-- @test: src/__tests__/operators/operator-catalog.test.ts (REQ-OPERATOR-101: projects current policy from a Dispatcher catalog with retired limits) -->

The operator's Runtime permissions form exposes all [admitted capacity defaults](../../sdd/spec/operators.md#dispatcher-capacity-defaults): inference message/tool/token counts, transport/text/readback bounds, assessment size and source/drive timeouts. Every field has a description, explicit default and right-edge reset icon. Numeric fields use one mobile column, two medium-screen columns and three wide-desktop columns; reset changes only its own draft and never saves automatically. See [REQ-OPERATOR-045](../../sdd/spec/operators.md#req-operator-045-delegated-management-and-invocation): operator policy editing owns these controls. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @impl: web-ui/src/styles/operator-management.css::.operator-runtime-fields --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: $label exposes accessible help/default/reset and persists across reopening) -->

The capacities are operator-only, positive safe integers; an incompatible token/default pair is rejected rather than clamped. Saves preserve unspecified settings and installation restrictions, require the exact revision, and disable enabled installations on actual changes. Each run uses its original admitted policy. Provider/platform limits, identifiers, source allowlists, immutable receipts, original deadlines and unknown-write fences remain mandatory; these settings do not change SDK persistence or package/compiler bytes.

Controlled capacity and responsive-layout tests do not establish deployed rendering or hosted acceptance for these settings. Verify those outcomes separately from prior releases.

### Which size limit should I tune?

All three byte fields default to1MiB (1048576 bytes), not extra model context or guaranteed workload capacity. Their input-adjacent MDI autorenew icons reset drafts only; save explicitly. Explicit saved values and restrictive ceilings remain unchanged. A reset above a saved ceiling blocks saving rather than bypassing it. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: explains limit ownership and resets inference to its default without changing other fields) -->

- **Operator source-response ceiling:** recommended 1 MiB (1048576 bytes), Environment permitting. Raise when an installation needs more response allowance than this ceiling permits; an administrator must raise the Environment maximum first if necessary.
- **Installation source-response allowance:** recommended 1 MiB when its operator permits. Tune first for a confirmed source-response size failure; this bounds received HTTP body and headers for this installation, not model input.
- **Inference limit:** one configurable maximum for request bodies (messages/tools) and response bodies, default 1 MiB, not extra model context. Tune confirmed inference request/response body-limit failures; input must still fit the model token budget.

Default resets remain available as draft edits even above a restrictive source ceiling; out-of-ceiling drafts block saving without clamping or bypassing authority. Inference byte limit has no installation override. Raising a byte ceiling never increases a model's token window; JSON/escaping/tools make byte-to-token estimates approximate. Token-context failures need less input; authentication/history failures need separate fixes. <!-- @impl: web-ui/src/components/OperatorManagement.tsx::OperatorManagement --> <!-- @test: web-ui/src/__tests__/operators/operator-source-response-suite.tsx (REQ-OPERATOR-045/049: source default resets update only the selected ceiling or installation draft) -->

<a id="explicit-transport"></a>
### Explicit transport

POST JSON through OPERATOR to `https://operator.internal/v1/dispatcher/source`:

```ts
{ operationId: string, url: string, method?: 'GET' | 'POST' | 'PUT', body?: string }
// Parent HTTP 200; remote rejection is represented in status:
{ url: string, status: number, headers: Record<string,string>, body: string }
```

IDs `[A-Za-z0-9_-]{1,128}`; HTTPS URL bounded by admitted sourceUrlChars (default16384 UTF-16 units), no credentials/fragment/nondefault port (normalized :443 allowed). GET defaults and forbids body; POST/PUT require verbatim string body with parent JSON type. Source body length obeys sourceRequestChars (default262144 UTF-16 units); encoded request obeys dispatcherRequestBytes (default1MiB). Approved sourceResponseBytes applies both UTF-8 upstream body and final encoded envelope including escaping/headers, Activity receipt reader/cache and globalOutbound unwrapping; omitted installation/operator/Environment fields each mean1048576 (1 MiB), no raised inheritance/clamp. Positive safe-integer allowances above1MiB require an authorized Environment ceiling; installation ≤ operator ≤ Environment remains mandatory. The former duplicate fixed1MiB platform ceiling is removed; this is not a verification/status upgrade. Non-inference requests, inference responses, result and SDK bounds remain separate.

Inference responses use the same admitted operator `inferenceRequestBytes` value as requests, not a hardcoded output ceiling or source setting. Other non-source primitive responses obey admitted dispatcherRequestBytes (default1MiB). Output overflow remains unknown and uncollectable, with closed `body-limit` diagnostics instead of generic `body-read`. Setting edits retain CAS/disable/re-enable fences.

POST/PUT only configured GitHub API origin and authenticated GitHubInterceptor; Internet GET only existing approved EgressController/Gateway. Parent selects headers; returned allowlist is content-type, etag, last-modified, date, link, location. Manual redirects. No caller identity/token/transport/header map. Unsupported resource profile denies. Standard Loader fetch uses required `x-codeflare-operator-operation-id`, bounded string body, no credential-bearing request and no caller upstream header control; adapter unwraps source envelope and retains parent error codes. It is intercepted, not direct networking.

Identical complete operations cache. Immutable mismatch is 409 `OPERATOR_OPERATION_CONFLICT`; unknown mutation is 409 `OPERATOR_OPERATION_UNKNOWN`, preserves live generation for authorized reads, never resends/replaces ID, and fences settlement until resolved.

### Closed protected refusals

Eligible parent-boundary failures add `reason` and `disposition` to the existing error `code`, preserving HTTP status. Successful source envelopes, receipts, resolutions and cached historical bytes remain unchanged. The vocabulary is closed:

| Reason | Disposition | Meaning for this operation |
|---|---|---|
| `execution-inactive` | `authority-denied` | Original delivery/generation/deadline is not current. |
| `authority-unverified` | `authority-denied` | The Worker could not verify the current user, installation or destination policy, including unreadable or malformed portal settings. |
| `request-invalid` | `operation-local` | Protected input, route or phase is invalid. |
| `policy-denied` | `operation-local` | An existing capability or target restriction refuses this request. |
| `receipt-unavailable` | `operation-local` | The currently authorized caller lacks the requested own receipt. |
| `operation-conflict` | `operation-local` | Immutable operation arguments or references differ. |
| `operation-limit` | `authority-denied` | Shared admitted operation capacity is exhausted. |
| `effect-uncertain` | `effect-uncertain` | A possible mutation remains unknown; retain its original identity. |
| `upstream-unavailable` | `retryable` | Reserved for an independently supported replay-safe transient class, never permission to resend a write. |
| `operation-failed` | `operation-local` | A bounded operation failed without establishing global authority loss. |

These are failure evidence, not permission or generic retry instructions. `authority-denied` describes the current operation, not proof of permanent user revocation. Actual parent checks still govern every later call. Missing, unknown or malformed metadata grants nothing; possibly attempted writes remain uncertain and cannot blindly resend. Missing receipts prove neither no prior effect nor loss of all authority. Stale callers receive the same denial for existing and absent operations without learning journal state. <!-- @impl: src/operators/dispatcher-refusal.ts::dispatcherRefusal --> <!-- @impl: src/operators/activity.ts::dispatcherOperation -->


<a id="receipt-and-resolution-approved-package-code-only"></a>
### Receipt and resolution (approved package code only)

```ts
// POST /v1/dispatcher/receipt
{ operationId: string }
// HTTP 200
{ operationId: string, generation: number, requestDigest: string,
  method: 'GET' | 'POST' | 'PUT', url: string,
  phase: 'reserved' | 'unknown' | 'completed', responseDigest?: string,
  operationCount: number, operationLimit: number }
```

Request digest is SHA-256 of parsed immutable `JSON.stringify({path, body})`; use returned digest. Response digest covers exact persisted envelope, not inner body. The metadata-only projection exposes no remote body, secret or journal internals. Count is a point-in-time observation of the current admitted-generation journal, including its inference charges; it does not aggregate earlier generations or reserve capacity. Completed entries from earlier generations remain isolated. The separate retained legacy aggregate migration preserves uncertain entries within its generation; receipt reads promise no new migration or cross-generation aggregation.

An authorized metadata-only probe before the first send can return `403 receipt-unavailable`. It spends no operation and is not logged as an authority denial. This does not imply a write is safe to retry. An invalid archive proof, a hidden operation and an expired grant are still refused. <!-- @impl: src/operators/activity.ts::dispatcherOperation -->

Packages can explicitly recover an archived source envelope through the same receipt endpoint:

```ts
// POST /v1/dispatcher/receipt — cached-only, no source execution
{ operationId: string,
  sourceResponse: { generation: number, requestDigest: string,
    responseDigest: string, url: string } }
// HTTP 200: ordinary receipt fields plus
{ sourceResponse: { url: string, status: number,
    headers: Record<string, string>, body: string } }
```

This opt-in requires the original completed GET, matching proof and intact retained bytes. The Worker verifies the pinned fetch grant and the owner's session or delegated administrator role before the receipt transaction. In the transaction it checks the generation and lease before reading the body. After the transaction, it checks the original URL against current destination policy and rechecks the grant and owner authority. The Worker releases bytes only if the generation and lease are still current and neither the lease nor the admission has expired. <!-- @impl: src/operators/activity.ts::dispatcherOperation -->

A blocked destination returns `policy-denied`. If the Worker cannot read or validate the destination settings, it returns `authority-unverified`. Neither refusal sends another GET or consumes a slot. Metadata-only receipts do not release bytes or require a destination lookup.

The regression cases distinguish [deadline expiry during digest verification](../../src/__tests__/operators/dispatcher-retained-source.test.ts#L127-L159), [stale or revoked authority at entry](../../src/__tests__/operators/dispatcher-retained-source.test.ts#L161-L177) and [loss of the session or delegated role during destination lookup](../../src/__tests__/operators/dispatcher-retained-source.test.ts#L179-L205).

Missing/corrupt evidence refuses with `receipt-unavailable`; it never fetches upstream, reserves an operation or resolves uncertainty. The existing source-envelope byte/header restrictions remain. Packages can therefore retain compact evidence references rather than duplicate full bodies in working state. No diagnostic/browser API gains this private-body response ([REQ-OPERATOR-097](../../sdd/spec/operators.md#req-operator-097-retained-dispatcher-source-evidence-reads)). <!-- @impl: src/operators/activity.ts::dispatcherOperation -->

The application validates domain proof under its [operator-owned contract](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-dispatcher-006-original-evidence-get-recovery). Root validates only original operations and later immutable read receipts:

```ts
// POST /v1/dispatcher/resolve
{ operationId: string, requestDigest: string,
  readbacks: Array<{ operationId: string, requestDigest: string, responseDigest: string }> }
// HTTP 200
{ resolved: true, operationId: string, requestDigest: string }
```

From 1 through the admitted `resolutionReadbackLimit` unique references (default128). Valid operator-owned positive-safe-integer overrides apply; installation/package input cannot override the admitted policy. Parent verifies exact original unknown mutation/digest and later reserved immutable completed successful GET receipts in same currently authorized Activity/generation, records references durably and caches resolution. Identical resolution reconciles; changed references conflict. Missing/invalid/unavailable evidence or revoked authority never resolves. Parent does not interpret domain semantics or assert remote success; cached resolved response is resolution object, not fabricated source envelope. Generic path remains separate from legacy read/comment/merge/publisher, grants no blanket admin requirement/anonymous mode and does not alter interceptor auth. Domain safeguards and their limitations are operator-owned.

### Non-authorizing Dispatcher diagnostics

In **Administration → Operators → My activity**, match the Operator and target before opening the run. Use **View progress**, **View result** or **View details** for the selected run. **Back to My activity** returns to the card. Opening a run never continues it. A waiting run requires a separate **Continue** action with current permissions.

Start with **Diagnostics** beside the owned run in Activity history, not **View** or a new run. The [v2 routes](api-reference.md#retained-causal-diagnostics-version2) read only the original Activity’s retained state, operation metadata and bounded diagnostic records. Reopening, paging and exporting cannot acquire a child, call Flue, collect a result or authorize a retry. The smaller v1 snapshot keeps its existing fields and limits; SDK storage is unavailable, not empty. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnostics -->

**Enable logging** is the operator-wide setting for optional metadata and protected capture. The admitted value does not change mid-run. Turning it off leaves functional failures, admission and cancellation fences, original operation outcomes, authenticated settlement and collection intact. A missing credential is still actionable. No prompt, response body, account identifier, token, native address, exception text or private stack belongs in a diagnostic response.

For an unresolved source read with logging enabled, match a completed [`source-fetch`](../../src/operators/operator-runtime-capability.ts) to its `response-commit` record by Activity, generation, operation ordinal and request digest. Started or failed fetches can lack the ordinal. Use the Activity, generation and request digest as clues only. Leave the association unresolved if more than one operation could match. <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation -->

A fetch status alone does not establish a committed response. For example, `Subrequest depth limit exceeded` during a later authority check means the check failed inside Workers; it is not proof of GitHub refusal or an invalid model login. Preserve the journal fence. Do not retry a write, reset locks or raise an operation budget on that evidence.

Read **first failure**, its **preceding success**, and the **current fence** separately. For example, a research read may have been returned from the journal, then rejected by Pi’s strict JSON check. A later `model_error` describes settlement, not a second failed read. A missing tool handoff is not a JSON rejection. `journal-read-denied`, `tool-json-invalid`, `model-input-invalid` and `stream-failed` identify different boundaries. Never repeat a paid request or an uncertain write to improve the evidence.

A **completed** journal entry can hold an immutable refusal. For a protected GET, the original parent `422` distinguishes unavailable transport, an incomplete response or envelope, and a blocked credential reflection. A later child `403` alone cannot establish any of these causes or an authentication failure. An ordinary HTTP response such as a handled `404` is a delivered response. A journal hit is not another send. <!-- @impl: src/operators/operator-runtime-capability.ts::createDispatcherOperation --> <!-- @impl: src/operators/activity.ts::readAssessmentTool -->

A lost status read means the parent has not confirmed settlement. Look for a missing settlement handoff, not a failed delivery. Only the execution wake observes the receipt again. A successful status read clears the gap for that receipt without sending a second assessment. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 -->

A recovered write and a failed assessment can appear in the same report. **Recovered** applies to the original write only. A blocked replay or sibling does not count as another uncertain write. A subsequent unresolved write still needs its own readback. Inspect the failed assessment even when logging was off or the final row succeeded. Do not send the reconciled write again. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics -->

The trigger, authority check, package, application call, Flue dispatch, model and tool work, settlement, collection and cleanup have separate outcomes. **Recorded stages** shows retained step durations. A settings read and parse can both succeed before a final authority check times out. Aggregate elapsed time is not the final check’s duration. An upstream status or request digest is distinct from the caller’s wrapper status. Missing timing stays unknown.

When preparation fails before a reservation, the parent can report `parse` or `capability` and a closed failure class. For a body limit, compare the configured bytes with the consumed lower bound, not a guessed total. A canonical request digest requires complete validation. No reservation means no operation ordinal. If the delivery changes during parsing, the refusal cannot borrow the new assessment’s identity. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (a gated preparation cannot attribute its old parse failure to the successor application delivery) -->

Private validation warnings include up to four fixed rule labels, never arbitrary keys, paths, prompts, URLs or rejected values. A failed warning cannot change the refusal or grant a retry. <!-- @impl: src/operators/operator-runtime-capability.ts::dispatcherWireRules --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences) -->

Parent rejection stages are `reservation`, `effect`, `authority`, `upstream`, `forwarded-upstream`, `commit`; resource is a parsed enum or `unparsed`, with current/expired/unavailable deadline and numeric response status. Reservation403 additionally reports transaction-derived `lease-mismatch` or `operation-limit`, parent-owned Activity/generation and the transaction-observed lease deadline. Exhaustion includes actual journal count and configured limit. Existing receipt/retry/conflict/unknown-resolution ordering is preserved; owner logging failure cannot replace denial or mutate lifecycle. No body/credentials/evidence/arbitrary exception or caller-supplied identifier. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: reservation diagnostic wire reports) --> <!-- @test: src/__tests__/operators/dispatcher-production.test.ts (REQ-OPERATOR-063: owner reservation logging outage preserves) -->

An upstream HTTP 409, a private application refusal and a journal conflict are different observations. Inspect the recorded boundary, operation and original refusal before drawing conclusions. A later wrapper is not the first cause. <!-- @test: src/__tests__/operators/dispatcher-production-lifecycle.test.ts (REQ-OPERATOR-231: preserves a masked child refusal under the original policy, logging=%s) -->

The platform records the application handoff and outcome; it does not subscribe to child tails. Missing or delayed observations do not prove a crash, settlement or recovery. A child cannot submit a diagnostic event through its application binding. <!-- @impl: src/operators/activity.ts::dispatcherOperation --> <!-- @test: src/__tests__/operators/dispatcher-public-diagnostics.test.ts (rejects child %s observations without affecting the original activity) -->

### Protected raw runtime logs

The parent keeps protected observations separate from the metadata above. A private application receives no credentials, archive reader or authority to assert diagnostic events.

[REQ-OPERATOR-090](../../sdd/spec/operators.md#req-operator-090-protected-raw-execution-logs) separates protected raw application logs from the bounded diagnostic wires above. The original admitted logging decision controls capture independently of global log level or later settings changes. When it is OFF, the lazy raw-capture supplier is never evaluated. Enabled protected capture must retain full unredacted errors, requests/responses, public Flue/SDK observations, reasoning/signatures, tool evidence and available stream bytes without application depth, sampling or event-count caps; the application has no archive endpoint and cannot claim successful delivery. Console/browser projections are separate and retain their privacy rules; inaccessible evidence remains explicit when output is available.

Native `Uint8Array` capture uses `{binary:{type:'Uint8Array',encoding:'base64',data}}`: the full observed view bytes, not a per-byte property map or unrelated backing-buffer bytes. Private cold readback must reconstruct those bytes exactly; console projections withhold encoded binary contents. Historical numeric-byte records remain unchanged and readable. The ordinary observation writer retains compact owner, receipt, and artifact pins. The historical archival writer still retains the admission and compares the receipt during its storage authorization check. The pins-only representation applies to ordinary observations, not that historical archival guard. These are retention contracts, not proof that a particular historical reset is fixed; exact-head CI and hosted memory/processing acceptance remain required. <!-- @impl: host/src/operator-raw-logging.ts::captureRawValue --> <!-- @impl: src/operators/activity.ts::OperatorActivity -->

For a running Dispatcher, the Activity stages one inert observation at a time in its existing SQLite storage. It binds encrypted chunks to the original owner, admission, artifact, generation and capture ID. Provider bytes are captured as they pass through the existing stream, with offsets and an explicit EOF, not by opening a second stream. Each private tool call retains its own input and result, not a growing Pi transcript. The interceptor’s write-only return acknowledges staging, not delivery. <!-- @impl: src/operators/dispatcher-model.ts::generateModel --> <!-- @impl: src/operators/activity.ts::readAssessmentTool -->

One [sequential drain](../../src/operators/dispatcher-capture.ts) reads the current record and writes the existing protected owner archive. It verifies the locator, original ID, full bytes, length and SHA-256 before deleting staging. An interrupted write can reuse identical authenticated frames. Conflicting bytes remain held. If storage stops responding, the 25-second observation window releases the waiter, not a second upload slot. Another admitted producer on the same binding can resume retained observations, including after a cold wake. There is no log alarm, functional retry or recovery on a diagnostics GET. <!-- @impl: src/operators/raw-capture-storage.ts::archiveStagedCapture -->

Read **pending** as staged but not yet acknowledged or reported failed. **Unacknowledged** counts distinct observed acknowledgement gaps and remains visible even if the same bytes are later **verified**. Do not add these counts to infer unique events. **Missing** counts known staging losses. Zero means the counter recorded no losses. A null count means that measurement is unavailable. These counters cannot certify unobserved evidence. The [SQLite comparison](../../src/__tests__/operators/dispatcher-capture.test.ts) separates the largest single record from the growing backlog, timing, SQL reads and in-flight work. Heap samples include the harness and garbage collection. They do not prove a universal heap ceiling or hosted delivery. <!-- @impl: src/operators/dispatcher-capture.ts::captureCounts -->

Cloudflare Observability contains bounded console projections, not the raw archive. The [private archive reader](api-reference.md#operator-activities) requires the currently authenticated original-owner administrator. It discovers existing encrypted locators and streams full verified records, including Registry discovery failures before an Activity exists. Existing encryption and original logging-policy bindings remain intact; current settings cannot create missing historical records. Export completion requires a verified final receipt, not HTTP success or EOF. Missing, corrupt or interrupted reads remain incomplete. Retrieval neither initializes SDK work nor starts, recovers, cancels or collects an Activity; bounded public diagnostics remain separate. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: src/operators/raw-capture-storage.ts::exportRawCapture --> <!-- @test: src/__tests__/routes/operator-activities.test.ts (REQ-OPERATOR-091: private original-owner administrator raw read adapter) -->

OFF evaluates no optional payload supplier. ON must preserve decisions, permissions, deadlines, cancellation, results and uncertainty. A failed sink never grants execution or causes a replay. See [protected delivery](../../sdd/spec/operators.md#req-operator-091-protected-raw-logging-transport-and-delivery). Exact-source load comparisons and hosted readback are separate requirements.

<a id="retained-dispatcher-causal-evidence"></a>
## Retained Dispatcher causal evidence

[REQ-OPERATOR-081](../../sdd/spec/operators.md#req-operator-081-retained-dispatcher-causal-evidence) and [REQ-OPERATOR-231](../../sdd/spec/operators.md#req-operator-231-passive-dispatcher-failure-timeline) use the existing Activity transitions and operation journal, not a second history of model messages. A stopped run may have a verified assessment and still lack a collectible result.

<a id="actionable-bounded-diagnostics-and-one-action-export"></a>
### Interpret the handoff, not just the last message <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 -->

In **Runs → Diagnostics**, compare the attempt with the final result. An Operator can report a handler error or fail to encode a result and still finish later work. An older tool response with HTTP 422 alone cannot distinguish those cases. It does not show that GitHub rejected the request. A protected read refused by Codeflare has separate evidence.

**View failure evidence** shows reads linked to that tool call and any omissions. A completed journal entry can contain a refusal. Verified capture means the stored observations passed verification, not that every operation succeeded. Check the timeline and the destination before acting on an unconfirmed change.

**Recorded stages** measures collection from terminal validation through commit separately from planning. A missing duration is not zero. A collected report also says nothing about cleanup. Shared Flue gives no per-run release acknowledgment. A confirmed assessment abort is not proof of a physical stop. For a Conductor session, only the matching owner’s stop record confirms cleanup.

Start with Activity, original generation, artifact and input. Within that binding, match the assessment instance, delivery request and numeric submission together. A Pi task and a parent ordinal identify different work. Numeric submissions and provider tool IDs can repeat. The application step consuming a settlement can publish for that assessment, never for the next one. A reused response is marked as a journal replay. Later progress may be unrelated; only exact recovery evidence resolves the original operation.

The Activity surface prioritizes a plain explanation of the observed failure or precise uncertainty, last confirmed success, failed/unfulfilled transition and a safe next evidence check. Technical identifiers, source/import status and retention details remain available in expandable details rather than substituting for the explanation. Missing source versions and empty correlation fields are not manufactured or repeated. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> Bounded metadata gaps or an unavailable SDK import do not establish that protected raw runtime logs were lost. Later model or tool activity shows only that work continued; cleanup or release does not. Recovery still requires correlated positive evidence. <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics -->

Expand timeline/source/attempt details and request further retained timeline pages as needed. Recovered errors remain associated with their failed attempt rather than becoming a successful successor's terminal cause. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics -->

The owner-scoped diagnostics route grants no replay, renewal, collection, execution or other-owner access. [API read boundary](api-reference.md#retained-causal-diagnostics-version2). See [Activity diagnostics](../../web-ui/src/components/OperatorActivityDiagnostics.tsx).

One **Export metadata** click retrieves all retained cursor parts through the existing authenticated, no-store API and initiates one JSON download only after validation and traversal exhaustion. The client envelope is `{version:1, format:"codeflare-diagnostic-export", activityId, binding, highWater, snapshotDigest, traversal:"complete", retainedStatus, parts}`. `parts` preserves each validated response verbatim, including its part digest, record order and retention-loss information; this does not redesign the backend API. A single download can exceed one API page's byte bound while every individual API read retains its existing limit. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::OperatorActivityDiagnostics --> <!-- @impl: web-ui/src/api/operator-activities.ts::exportOperatorActivityDiagnostics --> The browser keeps record-level provenance, but does not copy summary-only capability or source-provenance objects. <!-- @impl: web-ui/src/components/OperatorActivityDiagnostics.tsx::exportMetadata -->

Cursor cycles, duplicate/out-of-order records, binding/high-water/epoch/snapshot changes, unavailable pages or invalid/private metadata stop the export visibly without a purportedly complete partial download. Component disposal/activity changes abort and invalidate pending export reads; object URLs are released with the component/snapshot. Exhausting retained traversal never establishes complete execution history or absence of retention loss. No polling, automatic execution, replay, authorization expansion or credential action is added.

The existing optional host recorder receives only closed `error.sdkService` classification from the private SDK-service boundary: SDK code/stage, upstream HTTP status, standard OAuth error, exception category, request-aborted flag and wrapper status. It neither parses nor exposes raw vendor/auth bodies at the UI boundary. Root's existing private classifier remains the owner of classification; own data descriptors are copied and validated without arbitrary Error getters. Original generation/binding/current-authority checks and admitted logging remain mandatory. The diagnostic callback never changes SDK response, stream, settlement, cleanup or credentials. <!-- @impl: src/operators/dispatcher-sdk-services.ts::sdkServiceFailure --> <!-- @impl: src/operators/dispatcher-diagnostics-wire.ts::sdkServiceFailureSchema --> <!-- @impl: src/operators/activity.ts::OperatorActivity -->

For a retained OAuth refresh `invalid_grant` with upstream400 and wrapper403, the UI distinguishes the two statuses. That evidence does not determine whether the grant was revoked, expired or reused. The execution owner should log in to the provider in Pi and successfully sync the updated auth to R2 before explicitly starting another run. Cloudflare Access login is a different authorization boundary; do not copy credentials into the interface. No historical record is backfilled, and source/provenance is not inferred from a current SDK release. <!-- @impl: web-ui/src/components/OperatorDiagnosticRecord.tsx::sdkServiceCause -->

A missing selected native-provider credential uses the existing functional `PI_LOGIN_REQUIRED` recovery, even with logging OFF. Run rows identify the provider; detail provides login/API-key recovery. Both replace generic attention when specific authentication evidence exists ([REQ-OPERATOR-057](../../sdd/spec/operators.md#req-operator-057-readable-owned-activity-results)). Unavailable storage reads are not classified as missing credentials; original uncertainty and historical records remain unchanged under [REQ-OPERATOR-218](../../sdd/spec/operators.md#req-operator-218-dispatcher-authentication-receipts-and-settlement). <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials --> <!-- @impl: src/operators/activity.ts::OperatorActivity --> <!-- @impl: web-ui/src/api/operator-activities.ts::piAuthFailureTitle -->

Controlled export tests exercise multi-part traversal; source and component evidence are not hosted acceptance.

Empty-scope interpretation belongs to Dispatcher [REQ-OPERATOR-093 / REQ-DISPATCHER-024](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-operator-093-authenticated-empty-dispatcher-scope). After SDK work, Root requires the original successful final receipt; initial no-work completion follows the separate application-control exception. Both retain bounded output, immutable journal/authority and collection fences without Root parsing a PR target set. An empty result, model turn or app readiness report alone never proves collection. Qualification of the relocated path remains pending.

### Model send claims and collection gates

A journal slot binds one assessment, delivery, profile and full transcript to one turn. Before returning a committed response, the parent rechecks both the current grant and the stored digest. Before accepting another turn it also verifies the previous transcript prefix and tool call. Neither a renamed slot nor a new credential permits a second send. <!-- @impl: src/operators/activity.ts::streamAssessmentModel -->

The last transport claims a send in the same journal before I/O. A pre-send refusal can finish as `not-sent` only if no claim exists. A claimed request without a committed reply remains unresolved; a claim is not evidence that the remote service received or charged it. The stream delivers the final Pi event only after commit. Cancellation also retires a late response whose headers had not arrived. <!-- @impl: src/operators/activity.ts::dispatcherModelEgressCurrent --> <!-- @impl: src/operators/dispatcher-model-stream.ts::modelEventResponse -->

The owner view must distinguish a failure to account for the original operations from missing optional logs. Missing evidence cannot confirm a write, make a run collectible or authorize a retry. <!-- @impl: src/operators/activity.ts::getDispatcherDiagnosticsV2 --> <!-- @impl: src/operators/dispatcher-runtime-diagnostics.ts::projectDispatcherOperationEvidence -->

Hosted terminal collection requires independent qualification; diagnostics add no SDK internals, private client, storage query, replacement ledger, deadline change or policy exception.

### What survives retirement <!-- @impl: src/operators/dispatcher-diagnostics-store.ts::appendDiagnostic -->

Keep the first observed incident and its predecessor, the first missing handoff and any matched recovery in the existing metadata budget. Reserve failure and terminal records separately. Routine eviction, rejected or oversized records, exhaustion and recorder outages remain explicit. An export exhausting the retained set proves traversal only. The first observed failure is not a claim about missing earlier events.

<a id="retained-diagnostics-storage-bounds"></a>
Each event is at most 4,096 encoded bytes. The Activity retains at most 1,536 routine records, 64 failure and 64 generation-terminal capsules (8,192 bytes each); the index and health values are also limited to 8,192 bytes each. A byte ceiling can cause earlier eviction. Pinned events and capsules stay within the 8 MiB metadata budget, excluding storage-engine overhead. Protected archives use separate storage and permissions.

### Source-owned SDK observations

Only the platform invokes the stock Flue 3 runtime. A verified receipt is admission, not settlement. A matching public read can confirm an answer, `model_error`, `faulted` or interruption. If cancellation precedes the admission receipt, the Activity list shows **stopping** until the original submission confirms the abort. That confirmation updates the list without opening the detail view. It does not prove physical resource deletion. No SDK SQL, cursor polling, patched SDK, private transcript, content tracing or reconstructed stack is used. Process-wide `onReport` exposes only a closed kind; it cannot be attributed to an Activity. Child log messages cannot assert a parent failure. <!-- @impl: src/operators/dispatcher-diagnosis.ts::safeBackgroundReport -->

### Persistence and platform limits

The summary uses the original fence, first confirmed failure and preceding handoff, the most recent functional evidence, bounded step metadata and up to eight open operations. A lost observation can leave a receipt pending. Collection does not establish physical cessation. A revoked grant does not erase the original evidence or authorize reopening work.

<a id="retained-diagnostics-noninterference"></a>
[REQ-OPERATOR-081](../../sdd/spec/operators.md#req-operator-081-retained-dispatcher-causal-evidence) prohibits awaited diagnostic I/O after final authorization, awaited reentrant child-to-parent diagnostic callbacks, invented acknowledgements, execution renewal, SDK resurrection and speculative execution repair. A completed inference is not proof of child receipt, canonical persistence, settlement or physical cessation. See [host recorder isolation](../../src/operators/activity.ts) and the [shared provider boundary](../../src/operators/dispatcher-model.ts). <!-- @impl: src/operators/activity.ts::OperatorActivity -->

CPU/memory hard kills, restarts and pre-code termination may lack a JavaScript origin. Their diagnosis requires authoritative platform events correlated by Activity, service, emitting revision, time and trace, or a clear platform-required evidence gap. A wrapper frame, nearby deadline or missing bounded-tail record cannot supply that origin. Future capability qualification and identification of an uncaptured historical failure are independent outcomes under [REQ-OPERATOR-081](../../sdd/spec/operators.md#req-operator-081-retained-dispatcher-causal-evidence); see [platform-required read classification](../../src/operators/dispatcher-diagnostics-read.ts). <!-- @impl: src/operators/dispatcher-diagnostics-read.ts::readActivityDiagnostics -->

<a id="owned-session-and-structured-pi"></a>
## Owned sessions, resources and persistence

`OwnedOperatorSessionService` preserves distinct Activity/Codeflare session/Pi conversation/task identities and durable order before effects. Exact repeats reconcile, changed stable identity conflicts; lost response observes same reservation, uncertain configuration never becomes success/replacement. Stop fences new work and stops only owned session. Bucket/bootstrap reconciles invoking human and supplies fresh scoped credentials/applied managed identity parent-to-container; overlap must not corrupt unrelated operator/human work. Restrictions persist over wake, JWT remains memory-only and same-human rebind required.

`OperatorPiConversation` runs beside ordinary PTY manager, trusted config fixes root/provider/model/reasoning/prompt/tools. Create once/reopen exact canonical recorded JSONL/ID; persist task intent before SDK call. Supports bounded prompt, one pending follow-up/steer, direct pre-authorized active native tool (not model selection), observation and awaited cancellation; there is no separate interactive approval pause, and missing/unknown SDK effect is not replaced/replayed. Memory queue 1024 events/1 MiB and cursor page100 events/64 KiB report gaps. Independent task SDK sessions see finite parent-approved input refs/exact reads/immutable staged bounded outputs, no candidate extension/broader Host authority. Ordinary human root/PTYS unchanged. <!-- @impl: host/src/operator-pi.ts::OperatorPiConversation --> <!-- @impl: host/src/operator-pi-service.ts::createOperatorPiService -->

Filesystem confinement is not established merely by that profile's working directory. The initialized/review paths install path-restricted tools; an uninitialized generic Conductor retains ordinary SDK file tools. [REQ-OPERATOR-050 AC5](../../sdd/spec/operators.md#req-operator-050-generic-conductor-capability) records this distinction. Neither path is an operating-system sandbox; ordinary SDK file tools in the generic path remain a current limitation, not a confinement guarantee. <!-- @impl: host/src/operator-pi-sdk.ts::createProvisionedOperatorPiFactory -->

Restricted PID1 validates paired Pi/sync identity, creates private Activity tree and `~/Operators`, skips whole-home/managed-policy restore, bisync/baseline daemon/Vault/clone ([REQ-OPERATOR-221](../../sdd/spec/operators.md#req-operator-221-restricted-operator-container-startup)). Shutdown drains only accepted explicit upload under unexpired authority and never starts persistence. It awaits owned SDK cancellation; per-operation receipts retain persistence outcomes separately from destruction status. See [Container](container.md#restricted-operator-lifecycle), [Host APIs](api-reference.md#internal-operator-host-apis).

Structured Pi and restricted startup/shutdown tests use injected SDK sessions, controlled runtime boundaries and shell path callouts. The host stop regression holds SDK cancellation and active-prompt settlement independently and observes the public stop promise. Destruction status is not a persistence receipt: inspect each explicit upload's uploaded/unknown outcome separately, including after an uncertain stop. These component checks do not establish deployed authority expiry or physical cessation. Host tests require the normal CI build; source parsing is not execution qualification.

### Component diagnostics evidence review

For [REQ-OPERATOR-081](../../sdd/spec/operators.md#req-operator-081-retained-dispatcher-causal-evidence), compare the original accepted receipt, tool read, Pi handoff, paid turn, public settlement and independently collected report. Use the same Activity ID through reconstruction with optional logging ON and OFF. Check that opening and exporting diagnostics never changes the execution, grant, journal or recipient calls. Component fixtures are not a hosted delivery claim.

### Ordinary PTY coexistence acceptance

Use an already authorized disposable ordinary session and the normal terminal UI. Verify benign input/output and effective root identity, then exercise the owned structured conversation through its existing authenticated interface and recheck the same ordinary terminal. Pass only if ordinary input/output, root identity and session remain unchanged; record image/runtime identity and failures without terminal contents or credentials. This is a manual method, not an executed receipt or permission to create/deploy a session.

<a id="opaque-package-attachment-restore-req-operator-052"></a>
### Opaque package attachment restore

Parent admission owns locators/canonical paths/exact sizes/SHA-256; package cannot choose bucket/destination. Activity persists inert metadata; parent projects bytes digest-and-size verified. After port8080 binds while readiness closed, PID1 restores ≤16 attachments/8 MiB under `/run/codeflare/operator-resources/input/`, rejects path escapes/symlinks and verifies before work. Missing config/port/bytes/identity mismatch fails closed, never enters synchronized human storage; package alone interprets contents. Claimed packet path additionally requires signed claim/current drive, fixed credential-free source Host task, conditional owner-bucket write/readback or verified replay and immutable Activity descriptors. Initialization must match private current-generation checkpoint for claimed packets; reservation binds current attachments and denies later additions. Other initialization retains bounded profile, file, task and authority validation; exact checkpoint matching applies to claimed packets, not universally. <!-- @impl: src/operators/attachments.ts::projectOperatorAttachments --> <!-- @impl: src/container/index.ts::configureOperatorAttachments --> <!-- @impl: scripts/restore-operator-attachments.mjs::restoreOperatorAttachments --> <!-- @impl: entrypoint.sh::restore_operator_attachments -->

<a id="owned-session-and-resource-acceptance"></a>
### Owned-session and resource acceptance

Use a separately approved disposable Integration Operator flow, its existing authenticated parent/Host interfaces and approved fault fixtures.

**Safe execution scope.** Do not create a native workload, invoke a provider, dispatch a protected Action, change an installation or corrupt retained/user data merely to perform this procedure. If the approved flow or required observation/fault control is unavailable, record that case as unexecuted, not passed.

**Evidence privacy.** Keep credentials, packet contents and user data out of evidence. Retain only approved revision/artifact identity, integrity metadata, ordering and per-case pass/fail.

| Contract | Existing normal-flow actions | Pass / fail |
|---|---|---|
| OPERATOR-050 AC2: owned native session | Follow parent session ensure, readiness and structured Pi tasks. Compare admitted profile, Activity/session identity, owner bucket and restored attachment destination with parent-owned metadata. Use the existing invalid-input fixture for package-selected profile, bucket or destination overrides. | Pass only with the exact owned restricted profile and overrides denied before new work. Ordinary human sessions and unrelated storage remain unchanged. Missing native observations are unexecuted. |
| OPERATOR-050 AC3: immutable attachments | Follow existing packet preparation/storage readback when claimed, session ensure and Pi startup. Before the first task, compare each restored regular file at `/run/codeflare/operator-resources/input/<name>` with its admitted descriptor's exact byte count and SHA-256. | Pass only if all bytes match before work and undeclared or changed bytes cannot enter the session. |
| OPERATOR-050 AC4: claimed-packet checkpoint | Through existing parent observations, compare requested initialization with the private current-generation checkpoint. Use matching and changed/missing-checkpoint fixtures. | Pass only if exact matches are accepted and changed or missing claimed-packet checkpoints deny startup. Other initialization retains bounded profile/file/task/authority validation, not universal checkpoint equality. |
| OPERATOR-052 AC4: early inline restore | Follow ordinary owned-session startup with declared inline resources. Inspect `/run/codeflare/operator-resources/<artifactDigest>/<destination>` files against admitted size/SHA-256. Observe early restore, restricted materialization beneath `/home/user/.codeflare/operators/<activityId>/work/`, readiness and first native package task, in order. | Pass only if exact verified bytes precede native package work. Port binding alone is not readiness or work-start evidence; component staging alone does not pass this native-order check. |
| OPERATOR-052 AC6: non-sync root | Inspect the approved sync scope/manifest and disposable synchronized tree without triggering a new sync. | Pass only if resource/staging paths remain outside synchronized human storage, including `~/Operators`, with no resource copies there. |
| OPERATOR-052 AC5: fail closed | Use separate fresh disposable cases and already approved fault controls for malformed projection, missing resource, oversized declaration/bytes, escaping path, symlinked resource and hash mismatch. Follow normal admission/startup; inspect rejection, readiness and tasks without executing package work to probe failure. | Pass each case only if admission/configuration/restore/materialization rejects as appropriate, readiness never authorizes package work and no native package task starts. Accept no escaping write, staged package input or synchronized resource. A thrown component error alone does not establish the native no-work outcome. |

<a id="explicit-scoped-persistence"></a>
<a id="independent-sync-evidence"></a>
### Explicit scoped persistence and independent verification

Parent fixes owner bucket, `~/Operators`, policy digest, private prefix/deadline. Authenticated `/internal/bisync-trigger` is scoped Sync now: persist credential-free receipt before effects, exact regular non-symlink declared files matching hash/size, mirror `Operators/`, private `.codeflare/operators/` manifest last. No implicit delete/whole-home fanout/final sync. Complete identical sync reconciles incl concurrent; changed repeat conflicts, interrupted/lost nonterminal effects become unknown before writes and never replay. Activity prepares scope/exact-key internal stripped-operation write auth/seal/uploaded digest/independent evidence; sealed writes deny.

On restricted shutdown, PID 1 waits up to 120 seconds for receipts already in `uploading`, then signals the host; it neither starts an upload nor runs ordinary bisync. The host awaits Pi abort and active-prompt settlement locally. The DO's Stop awaits platform destruction, not an acknowledgement that the host finished cancelling or draining, so the shell's wait cap is not a guaranteed platform grace period. <!-- @impl: entrypoint.sh::drain_operator_sync_shutdown --> <!-- @impl: host/src/operator-pi.ts::OperatorPiConversation --> <!-- @impl: src/container/index.ts::stopOperatorSession -->

The conversation fixture establishes host-side waiting. The owned container RPC separately awaits destruction; its fixture does not show the host cancellation finishing before that RPC returns. <!-- @impl: src/container/index.ts::stopOperatorSession --> <!-- @test: src/__tests__/container/index.test.ts (REQ-OPERATOR-053: Review child stop requires the owned container destruction to finish) -->

Expiry blocks new permit issuance and sealing. The controlled shutdown fixture releases an already-started data PUT after expiry and observes `unknown` with no subsequent manifest; it does not show that no in-flight write reached R2. These are evidence limits for [REQ-OPERATOR-022](../../sdd/spec/operators.md#req-operator-022-restricted-operator-container-lifecycle), not a substitute for its end-to-end Stop requirements. <!-- @test: host/__tests__/entrypoint-shutdown.test.js (REQ-OPERATOR-022: real shutdown waits for accepted upload settlement or authority expiry) -->

Verifier independently bounds/reads private manifest exact digest/scope then declared objects. V1 manifest binds activity/session/operation/request/policy digest, unique canonical paths/sizes/SHA-256, ≤64-KiB manifest/128 files/8-MiB total. Every hash/size must match; expired/missing/corrupt/out-of-scope denies. Upload success/timestamp is not durability or file-to-R2 restoration proof; restoration requires its own separately authorized deployed observation. Human bisync/final-sync unchanged. <!-- @impl: host/src/operator-sync.ts::OperatorSyncService --> <!-- @impl: host/src/operator-sync-io.ts::OwnedOperatorSyncFiles --> <!-- @impl: src/operators/sync-verification.ts::verifyOperatorSync --> See [Storage](storage-and-sync.md#restricted-operator-persistence).

<a id="webhook-capability-handoff"></a>
## Webhook capabilities

The [webhook contract](api-reference.md#webhook-activity-endpoint-details-req-operator-029) owns methods, request bodies and outcomes. Route/activity/operation/purpose binding grants no independent identity. Protected Review's original read authority can reread the same terminal bytes only until its retained expiry or Activity deadline plus two hours, whichever is earlier, including for older records. It never remints authority, renews a JWT, or restarts execution; valid result authority can outlive JWT expiry or disablement. <!-- @impl: src/operators/activity.ts::redeemWebhookResult -->

Worker-first routing prevents SPA fallback; the managed Access bypass is scoped to the activity path. The handler still validates mode, method, capability and Activity. [Worker-first routes](../../wrangler.toml#L154-L156). <!-- @impl: src/routes/operator-webhook.ts::app --> Provision failure preserves other protection and reports failure. Deleting an incomplete new bypass app is best effort; a failed rollback can leave that app present and does not become successful provisioning. <!-- @impl: src/routes/setup/access.ts::upsertOperatorWebhookBypassAccessApp -->

`createWebhookHandoff` optional AES-GCM uses separately rotated operator key and deployment/operator/activity/workflow/revision/expiry context; without configured key token-only handoff has workflow-input visibility warning. Configured encryption failure cannot downgrade; tokens/keys never logs/candidate-controlled steps. The handoff builder has no production publisher caller; these helper guarantees are not active trusted dispatch or shipped publisher proof. <!-- @impl: src/operators/webhook-handoff.ts::createWebhookHandoff -->

<a id="owner-scoped-activity-surface"></a>
<a id="req-operator-027-preserved-clauses"></a>
## Owned activity presentation

A completed application may include optional `result.resultSummary` display metadata in its existing opaque JSON result: exactly `{ assessed, merged, notMerged, deferred, unknown }`, all nonnegative integers, with `assessed <= 1024` and `merged + notMerged + deferred + unknown === assessed`. Root projects only valid metadata into owner summaries; genuine all-zero counts are retained. Missing, malformed, extra-field, out-of-range or contradictory metadata is omitted, meaning unavailable rather than zero. Non-completed application results supply no counts. <!-- @impl: src/operators/browser-activity.ts::parseOperatorResultSummary --> <!-- @impl: src/operators/activity.ts::getBrowserSummary -->

Root does not interpret application result bodies or rows, derive fallback counts, or change original results or lifecycle state. This metadata grants no execution, effect, collection or cleanup authority and changes no workflow wire, control version or manifest. Historical nonapplication report parsing is unchanged. Hosted projection requires independent qualification of the matching application metadata and deployed Host. <!-- @impl: src/operators/browser-activity.ts::parseOperatorResultSummary --> <!-- @impl: src/operators/activity.ts::getBrowserSummary -->

Both supported deployments derive the signed human owner key, validate durable index ownership before detail/result/cancel/start; CSRF on mutations, no replay. Detail/result GETs are non-consuming and return bounded, secret-free data without invoking explicit collection. A cold owner read can wake the original lease recovery described below. The current browser-detail producer sets source and session ID to null; the UI contract remains conditional on the authorized projection ([REQ-OPERATOR-057](../../sdd/spec/operators.md#req-operator-057-readable-owned-activity-results) AC3). <!-- @impl: src/routes/operator-activities.ts::handleBrowserDetail --> <!-- @impl: src/operators/activity.ts::getBrowserDetail -->

Open **Operators → My Operators** to see your private copies alongside shared installations you can use. The label, pinned version, requested actions and enablement status apply to that copy only. A shared manager or administrator cannot open someone else’s private settings or run history.

For a private copy, **Configure** edits the package’s settings. Saving leaves it disabled. Turning on **Enabled** checks the release, required connections and your inference default when requested. It starts neither work nor a timer. **Run once** shows the inputs and effect description. **Start one run** uses that reviewed revision. If it changed, refresh and review again. Turning the switch off prevents future runs without deleting prior results or undoing external writes. Use **Runs** to inspect your own results and diagnostics. If a response is lost, inspect the existing activity before considering another run.

The header keeps the Operators control for eligible Enterprise and onboarding users even when the panel is empty. On the dashboard it sits between the account control and Settings; on terminal pages it sits between VS Code and Storage. When the header runs out of room, look for **Operators** in Profile instead. My Operators shows **Manage installations** only for manageable shared installations. The management route’s authorization is unchanged. <!-- @impl: web-ui/src/components/Header.tsx::Header -->

The Operator overview explains autonomous background agents. On desktop and tablet the panel opens below the toolbar; on mobile it opens as a bottom sheet. Empty and single-completed Runs stay compact. The larger views use the visible viewport, with scrolling rather than shortened controls. Configuration groups stack to the width of the form. Their switches and interval controls stay with the settings they affect. Manual visual/focus obligations remain independent of component tests. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown.operator-activity-panel -->

Dropdown data loads initially and on explicit opening, navigation, actions, Refresh or retry ([REQ-OPERATOR-217 AC2](../../sdd/spec/operators.md#req-operator-217-owned-activity-browser-lifetimes)). Timer, focus, visibility and reconnect events do not refresh list/detail/diagnostic snapshots; one dropdown diagnostics toggle opens the metadata reader directly, with no second View action, and its contents remain visible until explicit dismissal, navigation or refresh replaces their containing detail. Unrelated dashboard/session refresh is unchanged. <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton -->

Dropdown content uses Codeflare’s configured body text, secondary labels, accent and UI scale, inline search and compact cards/actions ([REQ-OPERATOR-099 AC5](../../sdd/spec/operators.md#req-operator-099-installed-review-invocation-and-presentation)). Search fields are 20% taller, with the accent focus outline drawn inward along their border so scrolling containers cannot clip either side. Local diagnostic section headings, spaced record cards and wrapped metadata keep evidence readable independently of management-page styling; record loading and fetched details appear beside the selected event or operation. Short viewports scroll the panel rather than compressing its controls. Surrounding dashboard styling remains unchanged; desktop trigger anchoring and mobile bottom-sheet positioning are retained, with viewport-bounded panel width and mobile safe-area padding. Rendered focus visibility remains an integration-browser acceptance check, separate from component tests. <!-- @impl: web-ui/src/styles/operator-dropdown.css::.operator-dropdown.operator-activity-panel -->

Installed cards put the version beside the title and a server-identified Dispatcher **D** or Conductor **C** badge in the top-right corner, using the selected accent. Help explains the generic operator type, not this installation’s tasks or granted readiness; Escape or outside interaction dismisses it without work. Cards retain collapsed **Configure**, borderless expanded configuration groups and separate **Run once** actions. Administration owns shared activation. Eligible owners enable their personal copies in **My Operators**; scheduling requires separate consent ([REQ-OPERATOR-099](../../sdd/spec/operators.md#req-operator-099-installed-review-invocation-and-presentation)). <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled -->

Run overview/detail, refresh and diagnostic timestamps follow browser-preferred regional formatting and the saved IANA timezone. Native locale hour-cycle choices are retained: Swiss preferences display 24-hour time without imposing that choice on other regions. Missing timezone uses the browser default; ISO evidence attributes, instants, ordering and durations are unchanged. Explicitly UTC-labelled Administration timestamps remain UTC. <!-- @impl: web-ui/src/lib/operator-time.ts::formatOperatorTimestamp --> <!-- @impl: web-ui/src/lib/operator-time.ts::formatOperatorTime -->

**Navigating Operators.** The same three tabs stay available above the cards on desktop and in the mobile bottom sheet. In Catalog, check the version and origin before choosing **View release**. **Review update** shows the version you have alongside the proposed one. In Runs, check the Operator and target together before choosing **View result** for completed work or **Diagnose** on a failed run. With a tab focused, use Left/Right, Home or End. **Refresh** updates the open list, not the other tabs. Catalog searches approved releases; My Operators and Runs filter the current page.

**Visual checks.** Check that **Configure** expands the desktop panel to place settings beside the copy and stacks settings below it on phones. Only enabled, approved and unrestricted copies should have the success indicator. Verify that update results distinguish **Updated · Disabled** from **Not confirmed** by text and color. In browser proposals, compare the warning treatment of a destructive confirmation with an ordinary one, then cancel both.

Open a run to see its reported result separately from execution status. For a supported release brief, **Open release notes** goes to the exact GitHub tag, not a package-provided URL. Use **Recent runs** to return to the same card.

Escape closes an unlocked panel. With unsaved changes, **Keep editing** or Escape returns to the draft. Only **Discard edits** continues closing or opening Submissions; it does not undo a request already sent. In Administration, use **Access & Permissions** for eligibility, **Catalog** for managed versions and **Submissions** to review packages. Approval and choosing a publication audience remain separate.

<a id="operator-dropdown-visual-acceptance"></a>
**Operator dropdown visual acceptance.** In the existing Chromium job compare the `operators/` captures in `vibe-composer-layouts` with the approved overlay, Catalog, private creation/import, submission/publication and mobile views. Inspect the 1024px and 390px renders for anchor position, accent, wrapping, keyboard focus, separate refresh controls, source warnings, exact test results and consent. The 320px short view checks geometry without a screenshot. The fixture also exercises draft retention, adjacent submission card bounds, feedback cancellation and the pending count before and after approval. These are isolated synthetic accounts and responses, not evidence of deployment or execution.

On desktop, tablet and phone, open **Configure** and increase text size. Verify that settings sit beside the copy when space permits and below it on phones. Focus an input and open the keyboard. Scroll to **Save settings** and **Cancel**. Both must remain reachable without horizontal scrolling.

Use the existing integration-browser acceptance for [REQ-OPERATOR-099 AC5](../../sdd/spec/operators.md#req-operator-099-installed-review-invocation-and-presentation). Inspect Runs, detail, Installed and manual review on desktop, tablet, narrow and short viewports, including loading, empty, denied, stale, long-content and error states. Check search alignment, 20%-taller search fields, an inward focus outline with neither side clipped, general focus visibility, diagnostic section separation, adjacent record details and scrolling. Pass only when those controls remain usable and surrounding dashboard styling is unchanged.

Compare existing authorized unlocked and locked/pending overview states: desktop and tablet must remain anchored popovers; mobile must be bottom-fixed. Escape, outside activation and width changes dismiss an ordinary unlocked overview and return focus to its trigger. A click or tap over Vibe chat, Code terminal, Dashboard or a mixed pane must hit the shade, not the underlying pane. With help open, close only help first. With unsaved settings, decline discard and check the draft, then accept it. Neither resize nor dismissal may lose a pending operation. Verify focus returns to Profile if the original menu item is gone. Missing authorized states remain unverified; do not start work merely to manufacture them.

Also inspect empty and single-completed Runs, working and multiple-completed Runs, Installed, manual-review and detail views at desktop, tablet and mobile sizes. Verify content-sized compact views, larger populated panels with visible margins, usable segmented controls/footer, scrolling and keyboard navigation. At short and tall sizes, change the font, scale and accent; compare all three empty and failed lists. Search for a missing item in each tab. Check that the message is centered in the space above any paging, guidance and management links. Scroll to the last action, clear the search and check that the cards return.

The Chromium fixture also checks that if a refresh fails after a save, the error and **Retry installations** stay centered below the save notice and Retry remains reachable.

With the phone keyboard open, paste a multiline creation prompt and verify five lines, selection, the full access summary and Send remain reachable. Do not send. Open Configure for both private and Catalog copies, toggle scheduling and check the switch stays within its track, the repository spans the form and focus remains on the control.

With Swiss regional preferences and the saved timezone, inspect afternoon and midnight run/detail, refresh, snapshot, fence, history and record labels; pass when local 24-hour dates/times are correct and machine-readable ISO instants are unchanged. Repeat with a 12-hour region and a native explicit hour-cycle preference; pass when those choices are respected rather than globally forced.

These are manual checks, not an acceptance result.

For [REQ-OPERATOR-210 AC6](../../sdd/spec/operators.md#req-operator-210-authorized-application-coordination-recovery), check the lock-reset icon immediately left of **Run once** in Installed and right of **Activate/Deactivate** in Administration. Hover for the package explanation and tab to the button to verify its accessible description. Open the preview with the keyboard: it must appear below the action row and require explicit confirmation before any reset. Close without confirming and verify focus returns to the trigger.

For [REQ-OPERATOR-209 AC7](../../sdd/spec/operators.md#req-operator-209-installed-schema-and-scheduling-safeguards), expand **Configure** and inspect the scheduling fields in Installed and Administration. Fieldsets must have no visible border; tabbing through inputs must still show a visible focus indicator. Do not save settings during this check.

For Installed role help, inspect both top-right badges with mouse, touch and keyboard, including dismissal and returned focus. Check title-adjacent versions, contrasting accent letters and unclipped generic type help. Check that shared cards keep Configure and Run once separate and do not expose administrative availability controls. On a personal copy, check that Enable and schedule consent are distinct. Compare both surfaces’ interval units without mutations. In an authorized test installation, verify Administration Activate works without running workspaces, Deactivate stops future observations and expired activation can be rearmed. Configuration and interval controls follow [REQ-OPERATOR-209](../../sdd/spec/operators.md#req-operator-209-installed-schema-and-scheduling-safeguards); saved settings must not imply a verified running schedule under [REQ-OPERATOR-226](../../sdd/spec/operators.md#req-operator-226-installed-role-and-activation-projection).

Runs and Installed search filter only the currently loaded page ([REQ-OPERATOR-086 AC2](../../sdd/spec/operators.md#req-operator-086-dropdown-runs-and-installed-workspace)); Installed matches the operator name, installation name or repository. Empty matches leave pagination available, and returning from detail or manual review preserves the page and query. Search fetches no additional inventory and grants no invocation or management access. <!-- @impl: web-ui/src/components/OperatorInstalled.tsx::OperatorInstalled -->

Both segments use the same five-entry navigation: **LOAD 5 MORE** advances one page and **NEWER 5** returns to the previous page. Installed pages installation identities, not whole operators, so multiple configurations under one operator and installations across operators remain reachable. User/group invocation grants and eligible management grants are filtered before paging; administrators can manage without gaining invocation. Its opaque cursor identifies the last installation; unknown, foreign or newly revoked cursors fail closed. Readiness and exact release pins remain independent of visibility. <!-- @impl: web-ui/src/components/OperatorActivityPages.tsx::OperatorActivityPages --> <!-- @impl: src/operators/registry.ts::listManagementInstallationPage --> <!-- @impl: web-ui/src/api/operator-management.ts::listOperatorInstallations -->

Result reads use original local data, not a reconstruction of retired Dispatcher writes. Inspect current operation facts through [passive diagnostics](api-reference.md#retained-causal-diagnostics-version2). An incomplete read or missing record cannot establish that a write did not happen.

Five-at-a-time owner history retains≤20 browsable summaries/operator without deleting Activity results. Stable cursor rejects expired/foreign, updates don't skip. Working count covers persisted entries beyond display index; pending no-summary preparation contributes only when displayed. Unread counts new admissions only, opening CSRF-acknowledges observed sequence, later arrivals stay unread, failed ack keeps unread; no result collection/replay. Trusted pinned names and allowlisted admitted repository/PR/progress only; historical five-entry page may recover missing metadata from same-owner pinned Activity without result reads/status/cursor/history rewrite; mismatched/contradictory unavailable never substitutes.

For Dispatcher, the report and collection flag are committed together. **Needs attention** distinguishes a collected report containing a definite failure from a clean report. Unknown billing or writes, missing settlement or revoked authority hold the result instead. No extra inference call or collection action is needed. [Automatic collection](../../sdd/spec/operators.md#req-operator-098-automatic-owned-dispatcher-result-collection) does not prove physical cleanup.

Ordinary owner reads may refresh an existing summary but never resume work, purchase a model turn, send a write or collect a result. Only the original Activity continuation can advance an interrupted decision. [Owner reads](../../sdd/spec/operators.md#req-operator-227-owned-activity-detail-and-result-reads) and diagnostic reads are separate. <!-- @impl: src/operators/activity.ts::getBrowserDetail -->

Detail separately shows execution/cleanup/collection/attention/progress/source/session links; stale observation is not alert. All published Review reports/findings/omissions and settled Dispatcher evidence render safe readable fields beyond preview limits, unavailable unsafe fields explicitly marked; no opaque arbitrary JSON, compatibility-safe never equals merge authorization. An absent decision is labelled **Not reported**, not unreadable; bounded application-reported outcome reasons remain visible without inferring a decision or exposing arbitrary result fields ([REQ-OPERATOR-212](../../sdd/spec/operators.md#req-operator-212-reported-dispatcher-outcome-detail)). Error text “Activity unavailable / Last known state cannot be treated as current” is list-read fallback, not execution state. Nonenterprise renders/requests none; account-switch/mobile acceptance remains qualified by owning requirements. <!-- @impl: src/routes/operator-activities.ts::app --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton --> <!-- @impl: web-ui/src/components/OperatorActivityButton.tsx::OperatorActivityButton -->

<a id="consumer-contract-and-dependency-inventory"></a>
<a id="req-operator-053-contract-details"></a>
<a id="req-operator-054-preserved-clauses"></a>
<a id="req-operator-056-contract-details"></a>
<a id="protected-review-boundary"></a>
## Protected boundary capabilities

<a id="protected-publisher-credential-acceptance"></a>
**Protected publisher credential acceptance.** Inspect an existing, separately authorized protected PR Action run for [REQ-OPERATOR-056 AC1](../../sdd/spec/operators.md#req-operator-056-protected-publication-evidence-and-credential-isolation). Record the run/attempt, protected caller revision and exact maintained runtime SHA. This procedure does not authorize a new run or publication.

1. Read the run's workflow snapshot and effective job-permission metadata. The workflow default grants nothing.
   - `collect` has read-scoped repository/Actions/PR access plus OIDC; only `publish` has `issues: write` and `checks: write`. The collector is not token-free. Fail if a collection or candidate-execution job receives publication write grants. [Configured job permissions](../../.github/workflows/boundary-runtime.yml#L19-L79).
2. Check both jobs' executed checkout/command records: only the exact maintained Codeflare runtime is checked out, with credential persistence disabled. Candidate repository code must not execute in the publication job. Workflow text alone does not establish what an existing run executed.
3. Inspect the bounded collector transfer's schema and nonsecret identity/digest fields without printing bearer values. It contains the frozen claim, Activity generation and result; the consumed start capability is omitted. [Transfer construction and validation](../../scripts/operator-boundary-action.mjs#L429-L467).
   - Match these to the owner-backed publication-preparation receipt and exact original run/attempt. Reject foreign or changed identity, generation or digest.
4. Corroborate the parent-to-Pi and parent-to-child handoff using retained request and environment records from that same admission, with credential values redacted: no publication bearer or credential-bearing capability reaches either recipient.
   - Job-permission logs establish the grant split, not this handoff. Missing or redacted-away evidence leaves credential containment **unverified**.

Pass only when the grant split, executed protected paths, exact transfer/owner binding and credential containment are all established. No suitable run, incomplete handoff evidence, or a successful publication alone is not acceptance. Preserve failed/unverified outcomes; never print credentials or mint a new token to fill an evidence gap.

Generic `consumer-contracts.ts` v1 binds consumer/activity/operator/run/source/revision/input digests, ≤16 opaque non-path attachments/8MiB and parent inference/session/storage references. Exact repeats reconcile; changed stable fields conflict. Bounded JSON rejects nested credentials/authority, recursive operator-to-human admission and foreign origin. `validateOperatorSessionOrigin` remains an inactive helper with no production admission caller ([REQ-OPERATOR-219](../../sdd/spec/operators.md#req-operator-219-operator-session-origin-helper)). Fixtures qualify seams, not active admission or operator policy.

Conductor's [Review domain contract](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md#req-conductor-003-review-domain-ownership) owns packet scope, lane/reviewer orchestration and report/history semantics. Its [publication contract](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md#req-conductor-005-trusted-boundary-reviews-action-and-publisher) owns publication policy. Root still implements the fixed adapters described below, including security-sensitive context and reference validation. Documentation ownership does not remove that implementation, make every adapter profile-neutral, or establish deployed Conductor execution. Existing local Pi `/review` and its canonical resources remain unchanged and are not transferred to Conductor.

**Identity and admission.** The Enterprise boundary reserves one visible actor/installation/exact-PR/protected-Action/inference/resource context. The existing selector admits exactly one remote, confirmed local or unavailable path. It resolves trusted Action applicability, including configured custom workflow paths and explicit inactive enrollment, before requiring the Operator-only session generation, human credential or Activity binding. Confirmed unconfigured/absent or inactive Review remains local; unknown applicability and unavailable active remote execution grant no fallback authority. <!-- @impl: src/operators/review-boundary-preparation.ts::selectVerifiedBoundaryAction --> <!-- @impl: src/operators/review-boundary-preparation.ts::prepareVerifiedBoundary -->

Enrollment endpoints require platform-admin/CSRF authorization, propose only the fixed workflow without protected-base bypass, and verify exact protected-base bytes plus the maintained runtime identity. Verification records inactive trust, never activation. <!-- @impl: src/routes/operator-management.ts::enrollmentContext --> <!-- @impl: src/operators/boundary-action-installation.ts::proposeBoundaryWorkflow --> <!-- @impl: src/operators/boundary-action-installation.ts::verifyBoundaryWorkflow -->

Moved bases, unavailable runtime, unrelated proposal changes or uncertain writes cannot forge trust. The generic registration schema accepts `pull_request_target`, `pull_request`, and `push`, but not `workflow_dispatch`; these are the supported registration events under the current contract. The enrollment verifier records an inactive `pull_request_target` binding; the wider generic registration allowlist does not activate execution. [Generic registration schema](../../src/routes/operator-management.ts#L78-L90); [registry validation](../../src/operators/registry.ts#L976-L997).

**Claim and Stop fences.** Signed discovery is non-consuming and returns no capabilities. The verified caller workflow/ref/SHA and exact maintained `job_workflow_ref` must both match; unverified or unpinned compatibility bindings are inert for discovery, claim, publication and start. Claim independently rechecks current PR, human, installation and D1 session generation. Caller digest/generation cannot select authority. D1 Stop closes claim/start; exact Activity cancellation precedes Stop confirmation or restart, including late admission. Lost cancellation retains pending Stop; a lost accepted claim never redelivers or replaces start authority. Parent Access and GitHub credentials never enter Action responses, Pi or child execution. <!-- @impl: src/operators/review-boundary-claim.ts::claimVerifiedBoundaryAction --> <!-- @impl: src/operators/boundary-action-oidc.ts::verifyBoundaryActionOidc -->

**Immutable input and runtime binding.** The parent rechecks claim/human/installation/PR/session/drive authority before Git upload-pack, a fixed credential-free source Host task, and output acceptance. The ordinary source Host authenticates with its container token, which alone grants no claim authority. Conditional owner-bucket writes, exact readback or verified replay, immutable Activity descriptors and digest/size-verified restore precede owned Pi work. The current adapter also validates bounded finding-linked references against independently authenticated original publications before sealing; it does not grant the submitter clearance. Claimed initialization must match the private current-generation checkpoint. <!-- @impl: src/operators/conductor-production.ts::createConductorProductionCapability -->

After the real claim and drive reservation, only the local invocation copy receives verified boundary/round, workflow/run/attempt, publisher identity and original input/package/resource/policy digests. Persisted intent and input digest are not rewritten; the original invocation remains the request-digest source. Current claim, actor, session, installation, drive and deadlines are rechecked around identity lookup. Missing identity or changed authority fails closed; ordinary consumers retain their existing path. This controlled composition is not live reviewer or physical-cleanup proof. <!-- @impl: src/operators/conductor-production.ts::bindClaimedConductorInvocation --> <!-- @test: src/__tests__/operators/conductor-prepared-runtime.test.ts -->

**Evidence and publication fences.** Parent publication preparation independently checks current signed claim, consumed terminal generation, frozen admission/package/resource/packet/session initialization and exact result digest. The PR-wide journal retains opaque pending effect digests and external IDs across reconstruction. Repeats do not authorize writes; IDs bind once; lost acknowledgements reconcile the original receipt; newer reservations fence older completion. There is no lock spanning GitHub I/O. Parent-authenticated history reads are fixed, bounded and actor/session-associated. Detected missing, foreign or incomplete evidence is unavailable, and reads grant neither start nor new authority. Explicit artifact pages discard provider total counts and use a short page as completion; an inconsistent short page can therefore hide another matching artifact. Cleanup stays uncertain until exact container destruction is confirmed. <!-- @impl: src/operators/review-boundary-claim.ts::prepareBoundaryPublication --> <!-- @impl: src/operators/review-boundary-claim.ts::operateBoundaryPublication --> <!-- @impl: src/operators/review-history-transport.ts::readPublishedReview -->

Root's `scripts/operator-boundary-action.mjs` and `.github/workflows/boundary-runtime.yml` remain a protected compatibility adapter, including independent publisher credential isolation and exact-ID readback. [Conductor owns publication-format policy](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md#req-conductor-005-trusted-boundary-reviews-action-and-publisher), but this remaining compatibility implementation has not moved in the docs-only change; parity with the package publisher is not implied. Adapter tests and a compiled Conductor fixture are not proof that the package's protected entrypoint is deployed. See [verification boundaries](#verification-boundaries).

<a id="fenced-renovate-publication"></a>
<a id="separately-fenced-renovate-publication"></a>
<a id="req-operator-060-contract-details"></a>
<a id="req-operator-061-contract-details"></a>
<a id="application-policy-and-generic-scheduling"></a>
<a id="application-control-and-generic-scheduling"></a>
## Application control and generic scheduling

The publication fragment aliases above lead to [Dispatcher-owned policy](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/sdd/spec/renovate.md#req-operator-060-fenced-renovate-publication).

Manual and automatic triggers deliver the same immutable configuration/input to the same application workflow. Activation gates timer delivery; automatic OFF preserves authorized manual runs. Original records, owner identities and unknown effects remain fenced unless authoritative original evidence permits a state change; no deletion, re-keying or fabricated safe proof.

### Configuration and activation

The scheduling and write-scope fields are `manifest.application = { controlVersion: 1, configurationSchema?, githubWriteRepositoriesPath?, schedule?: { enabledPath, intervalSecondsPath } }`. Optional recovery is specified under [Application recovery](#application-recovery). Schedule and write-repository fields point into saved configuration. GitHub mutations require a declared repository selector and remain inside those repositories; omission denies writes. Root reads declared scalar fields/defaults and validates generic shape/bounds; the application owns their meaning. Existing styles, accessible simple fields and explicit Save/Activate/Deactivate remain; there is no form framework or Renovate-specific policy branch. See [REQ-OPERATOR-061](../../sdd/spec/operators.md#req-operator-061-authorized-application-triggers-and-coordination).

In **Configure**, you can type or correct text in a nested field without losing focus or moving the caret to the end. Toggling automatic runs shows or hides the interval and keeps keyboard focus on the toggle. Editing does not save the draft. See [REQ-OPERATOR-209 AC5](../../sdd/spec/operators.md#req-operator-209-installed-schema-and-scheduling-safeguards).

Saving preserves unrelated settings, disables new runs until explicit enablement and invalidates old callback authority. Save, opening/refreshing and ordinary availability enablement do not arm a timer. Both [shared activation](../../sdd/spec/operators.md#req-operator-216-explicit-application-schedule-activation) and [personal consent](../../sdd/spec/operators.md#req-operator-240-personal-schedule-consent) bind the current installation, configuration and release to the original human delegation and expiry without a user workspace. Unconfirmed responses require original-identity readback, not duplicate consent. Deactivation, expiry, revoked local permissions or changed pins stop subsequent delivery; temporary dependency unavailability grants no work or renewed expiry. These generic contracts are being integrated and need exact-source/UI/hosted qualification.

**Personal schedules.** In **My Operators**, choose **Configure**, turn on the declared automatic setting and choose a repeat interval. Save, check the settings and enable your copy for manual use. Choose **Review schedule** to check the copy and interval. **Activate schedule** is separate and requires Use, Schedule, invocation rights and automation allowed for the source. It can start the first run shortly after activation, even with no workspace open. The saved interval determines subsequent deliveries. Shared activation stays in Administration and requires a current administrator with invocation rights.

**Stop schedule** keeps manual runs available. Changing the saved settings or switching version disables your copy and requires new consent. A schedule ends at the original session expiry; signing in again does not renew it. Use **Reauthorize schedule** to grant new consent. If the result is uncertain, use **Refresh installations** before another action. A blocked account, lost membership, withdrawn release or revoked capability prevents new work. Stopping does not undo completed effects or discard unresolved writes.

### State and workflow handoff

The [authenticated plan and state contracts](api-reference.md#application-workflow-control) use the Activity, Registry and private application binding. The state service returns absent, owned version/value, a Root-verified versioned vacancy or opaque conflict and atomically checks all expected versions before writing. A verified owner release permits a fresh exact-version claim without disclosing prior private history; ordinary package-written reset values grant no such authority. Root derives scope and ownership; applications choose record shape/work keys. The application namespace starts empty. No old alias or timer is imported. A malformed record is not a vacancy.

Root persists original dispatch key/payload and opaque checkpoint, then calls the shared Flue 3 agent through its public SDK. Before subsequent planner I/O, it retains compact original per-delivery settlement, fencing and effect-accounting proof. An authorized historical delivery read is independent of unrelated later run completion or collection; missing proof never authorizes an effect replay. The application receives independently confirmed completed or failed settlement evidence and selects the next opaque dispatch or final result under the [exact wire contract](api-reference.md#application-workflow-control). Root retains the original generation/deadline, current grants and immutable operation/receipt fences. It does not parse PRs, dispositions or phase policy. Source functions are not proof of runtime qualification.

### Capture remains a runtime obligation

Saved native configuration reads retain the existing storage timeout and original Activity deadline. A storage liveness refusal carries closed private cause metadata (`incoming-abort`, `local-timeout` or `original-deadline`), its read boundary and elapsed time; private archival follows the original admitted logging policy (OFF captures none). A generic public 403 alone does not establish lost owner permission or invalid credentials. Current grants and generation checks remain at protected reads, with full owner/source checks before reading and before returning configuration. Credential refresh and persistence retain their original owner/source authorization. See [REQ-OPERATOR-048](../../sdd/spec/operators.md#req-operator-048-dispatcher-execution), [REQ-OPERATOR-090](../../sdd/spec/operators.md#req-operator-090-protected-raw-execution-logs) and [REQ-OPERATOR-091](../../sdd/spec/operators.md#req-operator-091-protected-raw-logging-transport-and-delivery). <!-- @impl: src/operators/dispatcher-sdk-storage.ts::transport --> <!-- @impl: src/operators/dispatcher-owner-inference.ts::discoverDispatcherOwnerProfile --> <!-- @impl: src/operators/dispatcher-sdk-services.ts::failure --> <!-- @impl: src/operators/dispatcher-sdk-services.ts::dispatcherSdkCredentials --> <!-- @impl: src/operators/dispatcher-sdk-storage.ts::handleDispatcherSdkCredentials -->

REQ-OPERATOR-063/076/077/090/091 remain generic Root obligations. Original logging policy, full private capture, bounded safe public projection, first-failure correlation and non-interference survive the ownership move. Capture failure never changes an original return/exception, grants work, resolves an uncertain effect or authorizes retry.

Retained admission/receiver digests, labels and inner failure stages remain paired with the original event, not a later observation. A missing checkpoint is not proof of a crash; constructor/admission-read completion is not SDK execution or collection. Full capture/private export and bounded diagnostics remain documented in their owning sections above, with original privacy and authority fences.

<a id="preserved-contract-details"></a>
## Preserved contract details

Legacy preserved-clause and contract-detail fragment aliases above now lead to their durable concern owners; they do not collect campaign histories. Concrete Registry records/API/Dispatcher wire/host obligations remain in the [normative Operators appendix](../../sdd/spec/operators.md#operator-registry-contract). Requirement status and historical proof remain in original verification records; this consolidation does not upgrade incomplete live identity/egress/R2/restore/settlement/physical cleanup/Action/publication/visual acceptance. It authorizes no activation, deploy, pin or ABI change.

### Protected publication and reassessment

The [Conductor publication contract](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md#req-conductor-005-trusted-boundary-reviews-action-and-publisher) owns publication format and Review outcome policy. Root retains the compatibility publisher in `scripts/operator-boundary-action.mjs::publishBoundaryResult`; its adapter tests cover exact identities, unresolved findings and stale revisions. This ownership split does not establish deployed Conductor publication or genuine protected-Action credential isolation ([REQ-OPERATOR-056](../../sdd/spec/operators.md#req-operator-056-independent-review-publication)).

The [Conductor reassessment contract](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md#req-conductor-007-authenticated-independent-reassessment) owns next-round resolution. Root validates retained finding references; the compiled fixture and simulated external reviewer outputs do not establish native or hosted reviewer acceptance ([REQ-OPERATOR-074](../../sdd/spec/operators.md#req-operator-074-finding-linked-rejection-and-independent-reassessment)).

### Dispatcher inference recovery constraints

- A turn consumes one journal slot before any possible provider I/O. The last transport claims it atomically. A proven pre-send failure stays `not-sent` and consumes capacity; it produces no model answer.
- The only second physical leg is the existing managed Gateway compatibility route after REST 404. It needs a new authority check on the same slot. A cancellation, redirect, access loss or timeout does not authorize another send.
- Flue’s automatic retries, compaction, deferred generation and nested provider retries are disabled. Reopening the exact same turn can replay a committed terminal event. Another turn requires the preceding committed tool call from that same assessment.
- Moving a journal entry, losing the receipt or adding assistant messages cannot turn an uncertain generation into permission to send again. Neither replay nor model settlement resolves a repository write. <!-- @impl: src/operators/activity.ts::streamAssessmentModel --> <!-- @impl: src/operators/activity.ts::dispatcherModelEgressCurrent --> <!-- @impl: src/operators/agents/operator.ts::Operator -->

<a id="verification"></a>
## Verification boundaries

<a id="owned-activity-cancellation-acceptance"></a>
**Owned activity cancellation acceptance.** Verify owned compute stops, cleanup receipts and no post-expiry uploads on a separately authorized fresh activity; a cancellation fence alone is insufficient. Abort delivery and SDK release bookkeeping do not establish physical cessation. Do not replay an unknown historical activity to perform this check.

For the never-driven management Dispatcher branch of [REQ-OPERATOR-016 AC6](../../sdd/spec/operators.md#req-operator-016-durable-activity-admission-and-cleanup), inspect an authorized retained cancellation record for an activity without a resource profile. Compare the owner summary (`cancel-requested`, cleanup `stopped`, collection `unavailable`) with generation-zero durable proof of no acquired runtime. If the record includes repeat or reconstruction observations, require the same acknowledgement and original proof, including its timestamp. An absent lease alone does not qualify; missing proof or repeat records leave those checks unverified. Do not cancel or reconstruct a live activity for this record review.

Signed-token/parsers prove identity and input boundaries; native Loader/generated SDK fixtures prove only exercised native composition. Instrumented parent transport is not authenticated upstream or deployed end-to-end evidence. Host upload is not independent durability, fencing is not physical cessation, child warning is not root-cause diagnosis, compatible assessment is not merge readiness. Owning requirements separately qualify exact-head CI, native eviction/alarm, deployed effects/collection/cleanup, browser/manual and protected Action evidence. No campaign head or prior deployment is asserted as current.

The retired Miniflare/ProxyWorker large, submission-limit, recovered-attempt and composed ordinary/supplemental, committed-reset, duplicate-inference and precommit-reset/incomplete/native-error table workloads provide no current coverage. The one-attempt persistent-interruption case is retired; its two-attempt control remains active but does not restore one-attempt native coverage. Saved-submission-limit1/17 and recovered-attempt-limit workloads are retired too. Do not retry, instrument, recreate, rename or replace retired workloads. Retirement and deletion prove neither default-budget behavior nor recovery, a Dispatcher repair or hosted acceptance. Historical SDK storage, uncertain Activities and their operations remain untouched; bookkeeping release is not physical cessation.

Native fixtures qualify only their selected immutable artifact and exercised composition, not the normal-host public-SDK contract; separate Node coverage and prior Host-dependent CI do not qualify that contract. Hosted original-phase recovery, sequential actual outcomes, successful inference, collection/recollection, SDK release and independent physical cessation remain unverified.

For [REQ-OPERATOR-007 AC4/AC5](../../sdd/spec/operators.md#req-operator-007-operator-aware-inference-selection), synthetic transport responses and prior Host-dependent tests do not establish hosted Pi-native or Gateway acceptance. See [Trusted Dispatcher hosting](#normal-dispatcher-hosting).

<a id="requirement-and-source-map"></a>
## Requirement and Source Map

| Concern | Requirements and source/evidence |
|---|---|
| Human/policy/interception | REQ-OPERATOR-001/003/004/007/014/019/028/100/102: `src/lib/jwt.ts`, `src/lib/access.ts`, `execution-context.ts`, `interception-policy.ts`, `jwt-stamping.ts`, `inference-selection.ts`; adjacent signed-token/interceptor tests |
| Distribution/management/admission | REQ-OPERATOR-002/010/011/013/030/032/034/035/043–046/101: `distribution.ts`, `distribution-client.ts`, `github-release-management.ts`, `registry.ts`, `src/routes/operator-management.ts`; parser/catalog/access/promotion/acquisition tests |
| Runtime/transport/diagnostics | REQ-OPERATOR-015–018/039/047/048/062/063/076–084/103–106: `loader.ts`, `orchestrator.ts`, `runtime.ts`, `activity.ts`, `operator-runtime-capability.ts`, `dispatcher-result.ts`, `dispatcher-source-limits.ts`; Loader/native/production/source-identity/result/Tail tests |
| Session/resources/persistence | REQ-OPERATOR-005/009/020–024/037/038/050/052: owned-session/bootstrap/resources/attachments/consumer/sync modules, `host/src/operator-pi.ts`, `host/src/operator-sync.ts`, restore scripts/PID1; adjacent Host/session/sync tests |
| Webhook/edge | REQ-OPERATOR-006/012/025/026/029/031: protected secrets/handoff/Activity, webhook route/setup/Worker-first assets; adjacent edge/capability/setup tests |
| Catalog/invocation | REQ-OPERATOR-008/049/058/066–068/070/073/075: management routes/Registry and `OperatorManagement.tsx`/`OperatorManagementActivity.tsx`; management-flow/redesign/launcher tests and manual browser checks |
| Owner activity | REQ-OPERATOR-027/033/036/040–042/057/059/069: Activity/Registry/owner routes, `OperatorActivityButton.tsx`; owner-page/result/UI tests and manual isolation/visual boundaries |
| Protected boundary capabilities | REQ-OPERATOR-053–056/064/065/072/074: enrollment/claim/OIDC/reservation, authenticated evidence, credential isolation and publication fences; fixed adapters remain Root source. Conductor owns packet/lane/report/reassessment/publication policy; adjacent anchors retain qualification limits. |
| Application policy / generic triggers | REQ-OPERATOR-051/060/071/093 relocate to Dispatcher; REQ-OPERATOR-061 retains Root scheduling/coordination. Exact-source and hosted qualification are pending. |

Paths without directory qualification above are under `src/operators/`. Detailed original `@impl`, `@test`, `@manual`, statuses, dependencies and verification qualifiers remain in [Operators](../../sdd/spec/operators.md), not replaced by this map. Package references own package inventories.

<a id="related-documentation"></a>
## Related Documentation

- [Normative Operators and Registry appendix](../../sdd/spec/operators.md#operator-registry-contract)
- [Container — Restricted Operator Lifecycle](container.md#restricted-operator-lifecycle)
- [Storage & Sync — Restricted Operator Persistence](storage-and-sync.md#restricted-operator-persistence)
- [Authentication — Human Access claims](authentication.md#human-access-claims-for-the-operator-interface)
- [API Reference — Operator APIs](api-reference.md)
- [Conductor Review — requirements](https://github.com/nikolanovoselec/codeflare-operator-conductor/blob/develop/sdd/spec/conductor.md)
- [Reusable Dispatcher package](https://github.com/nikolanovoselec/codeflare-operator-dispatcher/blob/develop/documentation/reusable-dispatcher.md)
- [Private operator library](https://github.com/nikolanovoselec/codeflare-private/blob/main/docs/README.md) for non-default operational values and runbooks
