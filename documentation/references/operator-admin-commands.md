# Operator administration via chat

Send one JSON object with `action` and only the fields listed below. `?` means optional. Use current IDs and revisions from the authenticated browser, never a name, guessed ID, URL endpoint, credential, approval flag or caller identity. The browser asks for each change separately. Stop on cancellation. If a change is unconfirmed, read the current state; **do not replay it**.

## Find the target

| Action | Fields | Result |
| --- | --- | --- |
| `admin.list` | `query?`, `cursor?`, `profile?` (`dispatcher` or `conductor`), `realm?` (`internal` or `external`), `state?` (`enabled` or `disabled`) | Authorized registrations and approved definitions, next cursor. |
| `admin.detail` | `operatorId` | Operator revision, release IDs, versions, approvals, publication revisions and shared installation IDs/revisions. |
| `admin.assessUpdate` | `operatorId`, Operator `revision`, baseline `releaseId`, `fingerprint?` | [Read-only safety assessment](#assess-a-github-update) of one newer build. Admin only. |
| `admin.options` | None | Registration and group availability, public capability names. |
| `admin.access` | None | Global revision, permission modes and public limits. Admin only. |
| `admin.submissions` | `cursor?` | Submitted versions, status, submission IDs and revisions. Admin only. |

Use the cursor **sent for** a submission page when reviewing one of its rows, not its next cursor. Catalog-only definitions have no shared management controls. Delegated managers need global eligibility and assignment. Onboarding supports Dispatcher and individual identities only; verified issuer-bound groups and Conductor require Enterprise.

## Assess a GitHub update

For an approved GitHub submission (`catalogOnly: true`), copy `operatorId` and `revision` from `admin.detail`. Use `releases[0].releaseId` as the **baseline**: the latest approved build by GitHub publication time, regardless of audience. Don’t use the proposed update’s ID. Shared registrations and local builds are ineligible.

Send `"action": "admin.assessUpdate"` with `operatorId`, `revision` and `releaseId`. Both IDs are strings of 1–128 ASCII letters, digits, underscores or hyphens. `revision` is a positive safe integer. To restrict the check to a known candidate, add its exact `fingerprint` (64 lowercase hexadecimal characters). No other fields are accepted, including `controlsRevision`, credentials or approval flags. <!-- @impl: web-ui/src/api/operator-admin-commands.ts::parseAdminCommand -->

The browser reloads the Operator, checks its revision and matches the baseline and current controls revision to `operator.updatePin`. It checks for a newer release with the administrator’s GitHub connection, then revalidates that exact candidate by fingerprint for assessment. A missing candidate or mismatched repository, pin, fingerprint, source commit or bundle digest leaves the assessment unconfirmed. Refresh the details; never substitute another build. <!-- @impl: web-ui/src/api/operator-admin-proposals.ts::assessUpdate --> <!-- @impl: web-ui/src/api/operator-management.ts::assessCatalogUpdate -->

Chat returns the candidate fingerprint, build evidence, added access, number of new setup requirements, static signals and a recommendation (`hold`, `review` or `low-risk`). It omits module text and release prose. This is not a safety guarantee or a decision.

[REQ-OPERATOR-246](../../sdd/spec/operators.md#req-operator-246-read-only-catalog-update-safety-review) AC1–4 defines the read-only review. Assessment never approves, publishes, installs or runs a release. [Approve a GitHub update in Catalog](../lanes/operators.md#check-approved-submissions-for-updates) separately. `admin.review` decides a pending submission; `admin.publish` sets an approved version’s audience.

## Approve and publish one version

For a private GitHub Dispatcher, use the owner's separate `github` command to import privately, then `submission` and `submit` for that exact version. Each newer version needs its own submission, approval and audience. Do not register a shared source as a substitute.

- `admin.review`: `submissionId`, `revision`, `cursor?`, `decision` (`approve` or `changes`); include nonempty `feedback` **only** for `changes`. The browser checks the pending package and binds both digests. Approval creates no audience. Read `admin.detail` for the approved Operator.
- `admin.publish`: `operatorId`, Operator `revision`, `releaseId`, `publicationRevision` (`0` if never published), `audience?`. For a new verified GitHub Operator, **omit `audience`** to open the protected audience prompt.
- `admin.withdraw`: the same four IDs/revisions as publication, **no** audience. Removes availability for just that version, not approval or existing copies.
- `admin.rename`: `operatorId`, Operator `revision`, `displayName`. Changes the Catalog label for all versions, not the authored identity or personal names.

Choose **Everyone eligible** or **Individual** in the browser. Individual returns the Operator Administration link and exact `releaseId` without adding or removing access. The link grants nothing. Select that version there to configure it later.

For a custom audience, send `"audience": { "mode": "selected", "users": ["user@example.test"], "groups": [] }`. This replaces the version’s audience. Registered Dispatchers need that exact approved version enabled centrally; reviewed submissions do not.

These are administrator decisions. No command enrolls a user, invokes an Operator or starts an Activity.

## Shared registrations

A grant is `{ "users": ["manager@example.test"], "groups": [] }`. A group is `{ "issuer": "https://access.example.test", "id": "verified-id" }`. Use exact verified choices. Empty lists mean no assignment; never assume a manager is an invoker. A policy requires `capabilities` (array) and `resourceProfileId` (`null` for Dispatcher); optional `sourceResponseBytes` and `inference` must fit the current ceilings.

- `admin.register`: `repositoryUrl` (`https://github.com/owner/repository`), `profile`, `managers`, `invokers`, `policy`. Enter the read-only GitHub PAT **only in the browser**. Registering binds the source, not a version.
- `admin.refresh`: `operatorId`, Operator `revision`. Discover verified releases without approving them.
- `admin.source`: `operatorId`, Operator `revision`, `repositoryUrl`. Replace trust and the credential in the browser. This disables installations.
- `admin.grants`: `operatorId`, Operator `revision`, complete replacements for `managers` and `invokers`.
- `admin.capabilities`: `operatorId`, Operator `revision`, `capabilities`. Optional: `inference`, `sourceResponseBytes`, `loggingEnabled`, Dispatcher `operationLimit`, `inferenceRequestBytes`, `submissionAttemptLimit` or named Dispatcher capacity fields. Changed limits disable enabled installations.
- `admin.createInstallation`: `operatorId`, Operator `revision`, `name`, `policy`, `piReasoningOverride?` (Conductor only). Creates an unpinned, disabled shared installation.

For each command below use `operatorId`, `installationId`, and the **installation revision**. Refresh after each change. Disabling the last enabled shared pin withdraws that version's availability; enabling does not republish it.

| Action | Additional fields | Effect |
| --- | --- | --- |
| `admin.promote` | `releaseId` | Approve and pin one verified version, disabled. |
| `admin.configure` | One or more of `configuration`, `policy`, `piReasoningOverride` | Merge declared nonsecret settings; replace supplied policy; `null` clears a Conductor override. Disables the installation. |
| `admin.enable` | `enabled` (boolean) | Enable or disable this pin, not a run or enrollment. |
| `admin.recoveryPreview` | None | Read eligible and blocked counts and a `preview` fingerprint. |
| `admin.recoveryReset` | `preview` from that exact preview | Recheck and explicitly confirm up to 64 eligible locks. Blocked, skipped and unsubmitted locks are not reset. Preview again before any further batch. |

## Global access

`admin.setAccess` requires the `revision` from `admin.access` and at least one of `permissions`, `ceiling`, `capabilityLimits`, `allowLocalBuilds` (boolean). Specify only permission rules being replaced: `use`, `createPrivate`, `schedule`, `manageShared`. Each uses `mode` (`nobody`, `everyone`, `selected`) plus `users` and `groups`; only `selected` takes members and requires at least one. `ceiling` accepts `capabilities`, `resourceProfileIds`, `sourceResponseBytes`. If replacing `capabilityLimits`, provide both `private` and `curated`, each with booleans `inference`, `githubRead`, `githubWrite`, `r2`, `automatic` and arrays `httpHosts`, `portalTools`. The browser shows the full changes; do not infer missing identities or permissions from summary results. See [Operator management](../lanes/operators.md#centrally-managed-setup).
