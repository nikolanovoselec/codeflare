## Phase 6 — Documentation lane emission and audit (binding)

Phase 6 generates `documentation/` from the source evidence accumulated in Phase 5 plus targeted per-lane probes. Lane files are organised by **natural axis** (security: per-control, observability: per-signal, architecture: per-component category) — never per-domain. Domain coverage is verified via the post-emit backlink audit below, not via per-domain sections.

### Conditional lane emission

Use direct source evidence. Graph queries in this table are optional and require explicit Graphify authorization; never probe or build implicitly. Each lane emits ONLY when source evidence justifies it. Empty lane → file not emitted, no triage entry needed (an empty `security.md` on a project with zero auth code would just be filler).

| Lane | Emit condition (probe) |
|---|---|
| `documentation/lanes/architecture.md` | **Universal** — always emit. Phase 5a ownership and flow evidence drives component dossiers, state authority, data flows, and recovery ownership; do not emit an exhaustive source-file inventory. |
| `documentation/lanes/api-reference.md` | `mcp__graphify__query_graph("HTTP handler\|route\|endpoint")` returns ≥1 node, OR source has framework-specific route files (`pages/api/`, `routes/`, `handlers/`, `cmd/server/`, etc.) |
| `documentation/lanes/api-reference-admin.md` | Admin endpoints exist (route prefix detection: `/admin/`, `/api/admin/`, etc.) AND admin-route count ≥ 3 |
| `documentation/lanes/configuration.md` | Env var consumers exist (grep `env\.\|process\.env\|os\.environ\|std::env`), OR config files exist (`wrangler.toml`, `.env.example`, `config.yml` not under sdd/) |
| `documentation/lanes/deployment.md` | Project is deployable (presence of `wrangler.toml`, `Dockerfile`, `.github/workflows/deploy*.yml`, `fly.toml`, `app.yaml`, etc.) |
| `documentation/lanes/security.md` | `mcp__graphify__query_graph("auth\|csrf\|csp\|jwt\|session")` returns ≥1 node, OR auth-related source files exist |
| `documentation/lanes/observability.md` | Structured logging exists (`console.log` with JSON, `log(` calls, `slog`, `tracing`, `metrics.`, OpenTelemetry imports) |
| `documentation/lanes/troubleshooting.md` | Commit messages reference incidents (`grep -iE 'fix:\|incident\|outage\|bug:'` against `git log --pretty=%s --since='3 months ago'` returns ≥3 matches), OR `RUNBOOK.md` / `INCIDENTS.md` exist at repo root |
| `documentation/decisions/README.md` | **Always emit** — minimum 3 founding ADRs from Phase 5c |

### Per-lane content generation

Within each emitted lane, generate sections by natural axis from the source evidence. Every load-bearing fact in every lane file carries an inline `<!-- @impl: <path>::<symbol> -->` anchor; `Implements:` fields link to the relevant REQs in `sdd/spec/{domain}.md`. Same triage rule as Phase 5: claim without source evidence → triage entry, never fabricated content.

- **architecture.md:** purpose and ownership, system overview, component dossiers, invariants, state authority, cross-component flows, failure/recovery ownership, observability and security boundaries, and a requirement/decision map. Source links name load-bearing owners, not every file.
- **api-reference.md:** shared conventions, compact grouped endpoint registers (`Method | Path | Auth | Implements | Description`), and detailed request/response/error/source records only where a register row cannot carry the contract safely.
- **configuration.md:** source precedence plus grouped variable registers (`Variable | Purpose | Default | Required | Consumed by | Implements`); secrets never include values.
- **deployment.md:** actual runbooks use `When`, optional `Prerequisites`, `Action`, `Verify`, and `Rollback`. Development references and private-operations aliases remain distinct.
- **security.md:** threat, residual-risk, and verification/source collections using the bundled template; thematic control prose is allowed between those collections.
- **observability.md:** signal register using `Signal`, `Meaning / non-evidence`, `Observed at`, `Escalate when`, and `Runbook`.
- **troubleshooting.md:** detailed recipes use Symptom, Diagnose, Cause, Fix, Verify, and Escalate; summary indexes may use `Symptom | Cause | Fix`.
- **project lanes:** use `documentation-project-lane.md` for the shared audience/ownership/navigation/evidence envelope, then organize the subject-specific body by its natural axis. Emit only first-level files explicitly indexed by the renderer.

### Post-emit backlink-coverage audit

After lane files are written, verify each spec domain's REQs appear via `Implements:` backlinks in the lanes where they belong:

| Domain hint | Expected lanes |
|---|---|
| `auth*`, `session*`, `oauth*`, `csrf*` | security.md, observability.md, api-reference.md |
| `upload*`, `download*`, `file*` | api-reference.md, architecture.md |
| `email*`, `notification*`, `dispatch*` | architecture.md, configuration.md, observability.md |
| `*log*`, `*activity*`, `*metric*`, `*trace*` | observability.md, architecture.md |
| `share*`, `intent*`, `deep-link*` | architecture.md (mobile-shape projects: api-reference.md too) |
| `theme*`, `ui*`, `pwa*`, `design*` | architecture.md (web/mobile), configuration.md (when build-time toggle) |
| `connectivity*`, `network*` | architecture.md, observability.md |
| `deploy*`, `build*`, `config*` | configuration.md, deployment.md |

Domain with zero backlinks in any expected lane → emit MEDIUM finding to `sdd/spec/.review-queue.md` with the domain name and the missing lane(s). The user resolves via Resume Mode (either extend the relevant lane to backlink the domain's REQs, or correct the domain hint mapping for the project).

### Phase 7a + Iterate-to-clean against enforcement skills (binding)

This section is the operational detail of greenfield-flow steps 7 (Phase 7a verifier), 8 (Phase 7b enumeration-coverage verifier), and 9 (iterate-to-clean). It is BINDING — every `/sdd init` run, every mode, every project. Skipping any of them is itself a finding: skipping Phase 7a = CRITICAL `phase-7a-*` (see step 7); skipping Phase 7b = CRITICAL `phase-7b-*` (see step 8); skipping step 9 = HIGH `enforcement-skill-not-invoked`.

**Anti-substitution rule (repeated for emphasis).** A structural sanity check (file existence + REQ-ID uniqueness + template-field presence) is necessary but NOT sufficient. The actual truth-check is the programmatic Phase 7a verifier — `references/verify-source-anchors.py` walks every `<!-- @impl: path::symbol -->` anchor and produces a machine-readable JSON report with `parsed`, `resolved`, `orphaned`, `drifted` counts. **The agent does not "verify by reading" or "spot-check the load-bearing anchors" — the agent runs the verifier and copies its output into the commit body.** Substituting a structural check or an agent self-attestation for the verifier output is itself a CRITICAL finding (`phase-7a-self-attestation` / `phase-7a-incomplete-coverage` / `phase-7a-pipeline-inversion` / `phase-7a-tooling-bypass` — see step 7 catalogue). The "Execute Full Plan" user-memory directive is about not pausing between phases for confirmation — it is NOT authority to drop the verifier or substitute it with reading.

**Phase 7a (CRITICAL gate, BEFORE the two enforcement skills).** Run `python3 ~/.claude/skills/sdd-init/references/verify-source-anchors.py --root . --json-out .verify-anchors.json`. Block commit on `exit_code != 0` until every failure is fixed or escalated to triage. Copy the verifier summary line into the commit body verbatim. See step 7 of the greenfield flow for the full catalogue of CRITICAL findings (`phase-7a-self-attestation`, `phase-7a-incomplete-coverage`, `phase-7a-pipeline-inversion`, `phase-7a-tooling-bypass`, `phase-7a-evidence-missing`).

**Spec side (downstream of Phase 7a).** Invoke `spec-enforce` with `scope=all`. Always-runs rows (the 24-row manifest):
- CQ-SOURCE — Source-anchor truth-check (row 17): consumes the Phase 7a verifier JSON (`.verify-anchors.json`). HIGH `cq-source-anchor-orphaned` and `cq-source-value-drift` findings are surfaced from `failures[]` already, so this row is mechanically aggregating Phase 7a output rather than re-deriving. NEVER gated by `enforce_tdd` or transition state.
- CQ-1, CQ-2, CQ-3 (row 18): REQ-test truth-check, vendor drift, content-preservation.
- Per-REQ structural rows 1-14: forbidden content, status drift, AC granularity, etc.
- Backlog re-triage (row 22): walk existing triage entries; reclassify against current rules.
- Import-triage substantive guidance (row 23): run the executable validator even during transition; invalid guidance blocks the import commit.

**Doc side (downstream of Phase 7a).** Invoke `doc-enforce` with `scope=all`. Always-runs rows (the 16-row manifest):
- Pass 15 — Doc source-anchor truth-check: consumes the same Phase 7a verifier JSON (the verifier walks both `sdd/**/*.md` and `documentation/**/*.md` in one pass). Always runs, never gated.
- Pass 8 — Verification truth-check, Pass 9 — Implements-vs-AC cross-walk, Pass 10 — Stale code-block detection, Pass 11 — Content-preservation on trim.
- Pass 1, 13, 14 — per-element budgets, within-section semantic consistency, authoring quality.
- Pass 12 — Stranger cold-read (caches on commit SHA — first /sdd init run is uncached).

**Mode-dependent action on findings:**
- Mechanical findings (template field missing, lane violation pattern, REQ-backlink missing, shape inconsistency): auto-fix in `auto`/`unleashed`, prompt in `interactive`.
- Truth-check findings (CQ-SOURCE, Pass 8/9/10, Pass 15): NEVER silently rewrite. Escalate to `sdd/spec/.review-queue.md` with concrete Context (file:line, symbol attempted, why it didn't resolve) and Recommendation (best-guess corrected anchor, or "abandon claim").
- Stranger cold-read findings (Pass 12): escalate to `sdd/spec/.review-queue.md`.

**Block-emit at /sdd init time.** HIGH Truth findings BLOCK the file write. Source-scan for plausible anchors, regenerate the section, attempt emit again. On second-pass failure, the section content becomes a triage entry rather than committed prose. The block-emit gate is `/sdd init`-specific — steady-state doc-updater on existing files cannot rewrite history; it flags and escalates.

**Exit criteria.** Zero CRITICAL/HIGH findings remain (every truth-check anchor either resolves OR escalates to triage with concrete Context + Recommendation). Re-run both skills until findings stabilize (typically 1-2 cycles).

**Visible audit trail (binding).** The step-10 commit body MUST include four lines (in order):
- `Phase 7a verifier: parsed=N resolved=N orphaned=N drifted=N malformed=N unreadable=N exit_code=0|1` (CRITICAL — see step 7)
- `Phase 7b enum verifier: enumerated=N accounted=N unaccounted=N coverage_pct=P exit_code=0|1` (CRITICAL — see step 8)
- `spec-enforce: ran (N REQs, M anchors verified, V drift, O orphaned) — auto-fixed F, escalated E`
- `doc-enforce: ran (D docs, A anchors verified, V drift, O orphaned, U unanchored) — auto-fixed F, escalated E`

Absence of any line is itself a finding on the next PR-boundary review (CRITICAL for the Phase 7a / Phase 7b lines, HIGH `enforcement-skill-not-invoked` for the other two). The lines are the cheap-to-verify proof that steps 7, 8, and 9 actually ran rather than being substituted with reading or a structural check.

The iterate-to-clean loop is the depth-floor mechanism: every mandatory field that doc-enforce-shape Pass 5/6/7 demands either has a source-anchored value (real content) or becomes a triage entry (visible to the user as a question). The output cannot be vacuously thin AND structurally complete.
