## Templates location

All scaffolding templates live in the adjacent `templates/` directory within this skill. The `sdd-init` skill reads them on demand. Bundled with the skill — no external dependencies.

| Template | Used by |
|---|---|
| `req-shape-example.md` | Read-only exemplar — canonical shape every REQ MUST copy. NOT emitted as a file; consulted before every REQ write. |
| `root-readme.md` | `/sdd init` → `README.md` |
| `sdd-readme.md` | `/sdd init` → `sdd/README.md` |
| `sdd-glossary.md` | `/sdd init` → `sdd/spec/glossary.md` |
| `sdd-constraints.md` | `/sdd init` → `sdd/spec/constraints.md` |
| `sdd-changes.md` | `/sdd init` → `sdd/spec/changes.md` |
| `sdd-config.yml` | `/sdd init` → `sdd/spec/config.yml` |
| `documentation-readme.md` | `/sdd init` → `documentation/README.md` |
| `documentation-architecture.md` | `/sdd init` → `documentation/lanes/architecture.md` (universal lane) |
| `documentation-api-reference.md` | `/sdd init` → `documentation/lanes/api-reference.md` (when source has HTTP routes) |
| `documentation-configuration.md` | `/sdd init` → `documentation/lanes/configuration.md` (when source has env vars / config) |
| `documentation-deployment.md` | `/sdd init` → `documentation/lanes/deployment.md` (when project is deployable) |
| `documentation-security.md` | `/sdd init` → `documentation/lanes/security.md` (when security boundaries exist) |
| `documentation-observability.md` | `/sdd init` → `documentation/lanes/observability.md` (when operational signals exist) |
| `documentation-troubleshooting.md` | `/sdd init` → `documentation/lanes/troubleshooting.md` (when incident evidence exists) |
| `documentation-project-lane.md` | `/sdd init` → an indexed first-level project lane when no canonical lane owns the concern |
| `documentation-decisions-readme.md` | `/sdd init` → `documentation/decisions/README.md` |

Placeholders use `{PLACEHOLDER_NAME}` format. The bundled `sdd-init` renderer selects lane templates and index rows; the agent then substitutes content placeholders from verified project evidence.

## Template conventions

Templates follow `documentation-discipline.md` from the first commit. Conventions baked in:

- **One-line table cells.** Every cell stays on a single line; the 50-word per-cell budget enforced by `doc-updater` Pass 1 begins at scaffolding. If a row needs more than about 50 words, write the long form as body prose and replace the cell with a concise summary and link.
- **Self-contained ADR index rows.** The canonical ledger uses `ID | Decision | Summary | Category | State`. The rendered Decision label is at most 90 characters. Summary is one sentence of 40–180 rendered characters that names the concrete subject and choice plus a body-supported driver or consequence. It never repeats the label or starts with an unexplained pronoun. Historical states name and link the successor, retained scope, or redirect destination.
- **No file-level line budget.** Lane size follows evidenced project complexity; per-element budgets and collection shape remain authoritative.
- **REQ backlinks pre-wired** in `Implements` columns using nested-layout links into `../../sdd/spec/{domain}.md`; flat legacy links remain readable during `/sdd clean` migration.
- **Lane-correct content placeholders.** `architecture.md` template never has an "API endpoints" section (that's `api-reference.md`'s lane).
- **ADR template carries the "What is NOT an ADR" guardrail and explicit state rendering.** `documentation-decisions-readme.md` distinguishes Active, Superseded, Partially superseded, and Redirect anchor records. Fully superseded index IDs and decisions are struck through while their sections remain; redirect anchors name and link their merged or reclassified destination instead of using ambiguous parenthetical shorthand. Every active ADR retains `Alternatives considered:` and `Consequences:`.
- **Security source maps use resolvable references.** Every decision identifier and requirement-domain reference links directly to its ADR anchor or specification file; shorthand such as `Operations SDD` is not emitted.
