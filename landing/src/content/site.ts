/**
 * All landing-page copy and structure, typed. Components render this data;
 * none carry their own content. Leads may contain inline HTML (em/strong) and
 * are build-time trusted content rendered via set:html.
 */
import { CONTACT_TOPICS, type ContactTopic } from '../../../src/lib/contact-topics';

export interface NavLink {
  label: string;
  href: string;
}

export interface Cta {
  label: string;
  href: string;
}

export interface Card {
  title: string;
  body: string;
}

export interface FaqItem {
  question: string;
  answer: string;
}

/** A row in the self-healing enforcement gate (method section proof artifact). */
export interface GateStep {
  actor: string;
  /** fail = drift caught (coral), work = agent correcting (cyan), pass = green. */
  state: 'fail' | 'work' | 'pass';
  text: string;
}

/** A row in the egress-inspection strip (security section proof artifact):
 *  one outbound model call inspected at the AI Gateway boundary. */
export interface EgressRow {
  actor: string;
  /** pass = control satisfied (green); redact = DLP masked a field (amber). */
  state: 'pass' | 'redact';
  label: string;
  text: string;
}

/** A row in the security boundary artifact: an approved path (pass, green) or a
 *  path the architecture makes impossible (deny, coral). Same gate grammar as
 *  the enforcement gate and egress strip, so security reads as one receipt. */
export interface BoundaryRow {
  actor: string;
  state: 'pass' | 'deny';
  label: string;
  text: string;
}

/** A lane in the parallel review board (pipeline section proof artifact). */
export interface ReviewLane {
  agent: string;
  /** clean = verified straight through; finding = caught, fixed, re-proven. */
  result: 'clean' | 'finding';
  note: string;
}

/** A row in the cost attribution ledger (cost section proof artifact). */
export interface LedgerRow {
  time: string;
  user: string;
  team: string;
  agent: string;
  route: string;
  cost: string;
}

/** A grouped total in the cost ledger footer. */
export interface LedgerTotal {
  label: string;
  value: string;
  /** The "unattributed $0.00" line is accented as the load-bearing claim. */
  accent?: boolean;
}

export interface TopicOption {
  value: ContactTopic;
  label: string;
}

/** A single static terminal line with its display tone (CSS suffix). */
export interface TranscriptLine {
  tone: 'cmd' | 'agent' | 'info' | 'ok' | 'dim' | 'warn' | 'deny';
  text: string;
}

/** A coding-agent statusline footer under a terminal: context / model /
 *  reasoning, the segments a real session shows. The hero foot is gently
 *  animated (context ticks, an occasional compaction beat); reduced motion
 *  leaves it static. */
export interface TerminalFoot {
  ctx: string;
  model: string;
  reason: string;
  note?: string;
}

// Follow the opening walkthrough, then jump to the enterprise trust boundary.
export const NAV_LINKS: NavLink[] = [
  { label: 'Workspace', href: '#workspace' },
  { label: 'Delivery', href: '#delivery' },
  { label: 'Eval', href: '#evaluation' },
  { label: 'Memory', href: '#memory' },
  { label: 'Security', href: '#security' },
];

/** The accessible name includes the visible label and identifies the sign-in action. */
export const HEADER_SIGN_IN = {
  label: 'Open Codeflare',
  phoneLabel: 'Sign in',
  a11y: 'Open Codeflare: Sign in',
};

/**
 * Per-section eyebrow labels ("the kicker spine"). A small uppercase accent
 * label opens every top-level section: the calm structural cue that replaced the
 * old numbered spine, so a reader can feel where each section starts without a
 * counter or a divider rule. Keyed by section id; rendered uppercase.
 */
export const SECTION_KICKERS: Record<string, string> = {
  method: 'Quality',
  legacy: 'Adoption',
  operations: 'Infrastructure Operations',
  security: 'Security',
  context: 'Context',
  pipeline: 'Pipeline',
  cost: 'Cost',
  platform: 'Platform',
  mcp: 'Tooling',
  dogfood: 'Proof',
  faq: 'FAQ',
  contact: 'get-started',
};

export const PRODUCT_DESCRIPTION = 'Codeflare is the agentic engineering engine for software delivery and infrastructure operations. Try the hosted demo or deploy Enterprise in your Cloudflare account.';

export const HERO = {
  kicker: {
    prefix: 'The agentic',
    words: ['coding', 'operations', 'testing', 'review', 'orchestration', 'deployment', 'toolchain', 'security', 'inference'],
    suffix: 'engine',
  },
  headline: { plain: 'This is not', flare: 'a coding assistant.' },
  definition:
    'Codeflare runs engineering agents on your infrastructure. Ask Codeflare to fix a payment bug ' +
    'or roll out a security patch. Your team sets the acceptance criteria, reviews the evidence ' +
    'and decides when to release.',
  // One CTA, rendered as the shared .micro-cta text link (same treatment as the
  // dogfood and Inference Mesh "See it on GitHub ->" links), pointing at the contact form.
  primaryCta: { label: 'Get in touch', href: '#contact' } satisfies Cta,
};

/**
 * The spine: one real pull request followed from intent to merge across the
 * whole page. The same IDs recur verbatim in the hero terminal, the enforcement
 * gate, the review board, and the cost ledger, so four proof artifacts read as
 * four camera angles on one change moving through the engine. Sourced once here
 * so the IDs can never drift out of sync between artifacts.
 */
export const SPINE = {
  req: 'REQ-PAY-014',
  ac: 'AC3',
  pr: 'PR #207',
  user: 't.anderson',
  team: 'payments',
  service: 'payments-service',
};

// Illustrative single-node session. Timings are examples, not measured benchmarks.
const meshSessionId = '54d0b803';
const meshNode = 'gpu-01';
export const INFERENCE_MESH = {
  id: 'inference-mesh',
  kicker: {
    prefix: 'Your',
    words: [
      'private', 'sovereign', 'distributed', 'scalable', 'flexible',
      'efficient', 'secure', 'adaptive', 'independent',
    ],
    suffix: 'Inference Mesh',
  },
  headline: { plain: 'Your data. Your models.', flare: 'Your rules.' },
  description:
    'Inference Mesh pools idle GPUs and CPUs you already own. Run open models at lower cost, ' +
    'keep sensitive code on your machines and reuse warm sessions. Hosted providers can still be your default or fallback.',
  primaryCta: {
    label: 'See it on GitHub',
    href: 'https://github.com/nikolanovoselec/codeflare-inference-mesh',
  } satisfies Cta,
  terminal: {
    title: 'AI Gateway · Inference Mesh',
    sessionId: meshSessionId,
    node: meshNode,
    lines: [
      { tone: 'cmd', text: `pi --session ${meshSessionId}` },
      { tone: 'info', text: '  Inference latency audit' },
      { tone: 'agent', text: '  Codeflare Inference Mesh' },
      { tone: 'agent', text: '  Model: codeflare-mesh' },
      { tone: 'ok', text: '✓ Zero Trust agent connected' },
      { tone: 'ok', text: '✓ Node agent reachable' },
      { tone: 'agent', text: '✻ vLLM serving Qwen4-35B-A3B' },
      { tone: 'ok', text: `✓ Back on warm node ${meshNode}` },
      { tone: 'cmd', text: 'Why was this turn faster?' },
      { tone: 'agent', text: '✻ Reasoning enabled' },
      { tone: 'info', text: '✓ Cached prefix reused' },
    ] satisfies TranscriptLine[],
    loop: ['Show GPU usage', 'Show token rate', 'List active nodes'],
  },
};

export const TERMINAL = {
  title: `codeflare · ${SPINE.service}`,
  lines: [
    { tone: 'cmd', text: `/sdd implement ${SPINE.req}` },
    { tone: 'agent', text: '✻ Isolated workspace ready' },
    { tone: 'agent', text: '✻ TDD: tests set the rules' },
    { tone: 'warn', text: '⚠ Spec drift blocks release' },
    { tone: 'agent', text: '✻ Browser extracted Markdown' },
    { tone: 'cmd', text: '/review --deep · 6 agents' },
    { tone: 'deny', text: '✕ Direct model call blocked' },
    { tone: 'dim', text: '  → Routed via AI Gateway' },
    { tone: 'ok', text: '✓ DLP rules enforced' },
    { tone: 'ok', text: '✓ Spec, code and docs agree' },
    { tone: 'ok', text: `✓ ${SPINE.pr}: CI OK, you merge` },
  ] satisfies TranscriptLine[],
  foot: {
    ctx: 'context 18%',
    model: 'opus-4.8',
    reason: 'reasoning high',
    note: SPINE.service,
  } satisfies TerminalFoot,
  // The hero prompt's bottom line is a capability reel: one highlight per beat,
  // typed/held/deleted and shuffled on each load (data-ft-shuffle in Hero.astro),
  // looping continuously so the reel never stops. Reduced motion / no JS: run[0]
  // is the server-rendered resting state, fully legible.
  run: [
    'enforce the spec',
    'map a legacy codebase',
    'run agents in CI',
    'block scope drift',
    'query the knowledge graph',
    'track costs by task',
    'codeflare built this page',
  ],
};

export const OPERATIONS = {
  id: 'operations',
  title: 'Roll out changes across your fleet.',
  lead:
    'Go beyond generating a Terraform file. You approve a rollout plan naming the target hosts. ' +
    'Your administrator separately authorizes access through Zero Trust.',
  example:
    'Example: patch OpenSSH on 31 servers. Codeflare tests fresh SSH connections on three canaries before ' +
    'continuing in batches. If a check fails, stop and roll back under the approved plan or escalate to the operator. ' +
    'Attach the health checks and rescan to the change ticket to show the vulnerable version is gone.',
  links: [
    { label: 'Access controls', href: '#security' },
    { label: 'Delivery lifecycle', href: '#delivery' },
  ],
  terminal: {
    title: 'example · infrastructure',
    lines: [
      { tone: 'cmd', text: 'Patch OpenSSH on the approved hosts.' },
      { tone: 'agent', text: '✻ 31 affected hosts · 3 canaries' },
      { tone: 'ok', text: '✓ Canaries healthy · SSH verified' },
      { tone: 'ok', text: '✓ 7 batches complete · 31/31 healthy' },
      { tone: 'ok', text: '✓ Rescan complete · 0 exposed hosts' },
    ] satisfies TranscriptLine[],
    foot: 'SEC-4821 closed · 31 hosts patched · 4m 18s',
  },
};

export const METHOD = {
  id: 'method',
  title: 'Spec, tests, and docs, enforced as one.',
  lead:
    'In a spec-driven project, Codeflare checks the proposed change against its requirements, tests and documentation.',
  pillars: [
    {
      title: 'Approve the intent first',
      body: 'Agree on the behavior and its acceptance criteria before implementation. Use /sdd init to draft a baseline for an existing project.',
    },
    {
      title: 'Enforcement is a loop',
      body: 'Reviewers flag gaps at the pull request. Codeflare can address accepted findings and submit the new revision for review. Your branch protections still apply.',
    },
  ] satisfies Card[],
  // The self-healing loop made concrete: a drift caught at the PR boundary and
  // corrected before a human looks. Rendered as a sequenced enforcement gate
  // (proof artifact), not a flat log. This is the move neither competitor dares:
  // showing the agent fail, then the platform catch and fix it.
  gate: {
    req: SPINE.req,
    criterion: `${SPINE.ac}: duplicate payment requests stay idempotent`,
    pr: SPINE.pr,
    caption:
      'Drift is a blocking finding: caught, corrected, and re-verified before a human ever looks.',
    steps: [
      { actor: 'spec-enforce', state: 'fail', text: 'AC3 is not covered by a test' },
      { actor: 'tdd-enforce', state: 'fail', text: 'an assertion-free test is rejected as theater' },
      { actor: 'agent', state: 'work', text: 'corrects to the plan, writes the missing case' },
      { actor: 'reverify', state: 'pass', text: 'AC3 now verified, 10 of 10 green' },
      { actor: 'merge', state: 'pass', text: 'allowed, zero deviations from the spec' },
    ] satisfies GateStep[],
  },
};

/**
 * Legacy rescue: the enterprise blocker is not greenfield, it is the
 * code you already have. /sdd init reverse-engineers a legacy codebase into a
 * spec-driven baseline, and /sdd clean realigns a spec that has drifted. The
 * behavior is real (sdd-init Import/Resume modes, sdd-clean rescue); the counts
 * are illustrative, consistent with the page's other example figures.
 */
export const LEGACY = {
  id: 'legacy',
  title: 'Legacy code, reverse-engineered into a spec-driven baseline.',
  lead:
    'Use /sdd init to draft requirements and acceptance criteria from existing code. ' +
    'Ask Codeflare to run Graphify if you want a knowledge graph. Use /sdd clean to reconcile drift.',
  terminal: {
    title: 'codeflare · /sdd init',
    lines: [
      { tone: 'cmd', text: '/sdd init --import legacy-payments' },
      { tone: 'agent', text: '✻ reading the codebase · mapping behavior' },
      { tone: 'agent', text: '✻ enumerating behavior → requirements with acceptance criteria' },
      { tone: 'warn', text: '⚠ 38 requirements drafted · 12 flagged for triage' },
      { tone: 'ok', text: '✓ spec baseline approved and committed' },
      { tone: 'cmd', text: '/sdd clean' },
      { tone: 'ok', text: '✓ spec realigned to the code' },
    ] satisfies TranscriptLine[],
    foot: 'legacy in · spec-driven baseline out',
  },
};

export const SECURITY = {
  id: 'security',
  title: 'Built on a Zero Trust foundation.',
  lead:
    'In Enterprise, your team configures identity and access policies. Each session runs in an isolated container. ' +
    'On supported routes, Codeflare keeps managed credentials outside the agent’s environment. ' +
    'The agent uses a placeholder. The gateway checks the session and destination before it injects the credential.',
  controls:
    'Choose approved model routes in AI Gateway and review usage logs. Optional Strict Gateway Egress routes supported ' +
    'web traffic through Cloudflare Gateway. It is off by default and has exceptions for your own account. ' +
    'Test allowed and denied destinations separately from checking whether a task met its goal.',
  microCta: 'Request the security architecture briefing',
  // The boundary as one proof artifact: the approved paths (pass) and the paths
  // the architecture makes impossible (deny), in the same gate grammar as the
  // enforcement gate and egress strip, so security reads as one coherent receipt.
  boundary: {
    title: 'example · configured Enterprise policies',
    rows: [
      { actor: 'identity', state: 'pass', label: 'authenticated', text: 'your IdP · authorized group' },
      { actor: 'container', state: 'pass', label: 'isolated', text: 'session container in your account' },
      { actor: 'model', state: 'pass', label: 'approved', text: 'model route permitted for this group' },
      { actor: 'egress', state: 'pass', label: 'inspected', text: 'your AI Gateway · guardrails · DLP' },
      { actor: 'credentials', state: 'pass', label: 'injected', text: 'managed token attached only for the approved account and host' },
      { actor: 'wrong host', state: 'deny', label: 'denied', text: 'request blocked before the gateway attaches a credential' },
      { actor: 'evaluation', state: 'pass', label: 'isolated', text: 'Validator checks task intent in an isolated context, without the working chat' },
    ] satisfies BoundaryRow[],
    // The boundary and one real call through it now read as one receipt: a
    // left-aligned command echo (EGRESS.call) above a thin divider issues the
    // call, the egress rows inspect it below, and the merged caption closes the
    // single terminal (see #7 in the round-2 owner feedback).
    caption: 'Example: usage on this model route is attributed to the session owner.',
  },
};

/** Egress-inspection strip: one outbound model call inspected at the boundary,
 *  turning DLP and guardrails into auditable evidence rather than asserted
 *  claims. Structural twin of the enforcement gate; the DLP redaction is the
 *  one amber beat. */
export const EGRESS = {
  call: 'POST /v1/chat/completions',
  rows: [
    { actor: 'guardrails', state: 'pass', label: 'passed', text: 'prompt and tool calls within policy' },
    {
      actor: 'DLP',
      state: 'redact',
      label: 'redacted',
      text: '1 cardholder PAN masked before the request leaves the boundary',
    },
    { actor: 'route', state: 'pass', label: 'approved', text: 'sent to an approved model, every token attributed' },
  ] satisfies EgressRow[],
  caption: 'Example of a configured model route with inspection and attribution.',
};

/** A row in the MCP-portal artifact (the tool-governance proof terminal). Same
 *  gate grammar as the security boundary so it reads as one more receipt; the
 *  code-mode row uses `work` for a cyan accent that draws the eye. */
export interface McpRow {
  actor: string;
  state: 'pass' | 'work';
  label: string;
  text: string;
}

/**
 * MCP portals: the external tools an agent can reach, governed. Many MCP servers
 * collapse behind one portal endpoint; every call is made as the signed-in user
 * with least privilege and is attributed; and code mode collapses the whole tool
 * surface into a single typed `code` tool the agent drives in an isolated worker.
 * Rendered as a dynamic proof terminal (rolling governance rows in the gate
 * grammar), the page's terminal idiom, not prose.
 */
export const MCP = {
  id: 'mcp',
  title: 'Control which tools an agent can reach.',
  lead:
    'A configured MCP portal can route calls to multiple servers. Your team defines which identities, ' +
    'tools and logs each integration supports. Code Mode can expose those tools through one typed interface.',
  portal: {
    title: 'mcp portal · one endpoint',
    rows: [
      { actor: 'portal', state: 'pass', label: 'unified', text: 'internal and SaaS MCP servers on one endpoint' },
      { actor: 'identity', state: 'pass', label: 'as the user', text: 'the agent authenticates as you, scoped to least privilege' },
      { actor: 'policy', state: 'pass', label: 'scoped', text: 'each group sees only the tools it is entitled to' },
      { actor: 'code mode', state: 'work', label: '40 → 1', text: 'the whole tool surface becomes one typed `code` tool' },
      { actor: 'sandbox', state: 'pass', label: 'isolated', text: 'agent-written code runs in a throwaway worker' },
      { actor: 'audit', state: 'pass', label: 'attributed', text: 'every tool call logged to your tenancy, by name' },
    ] satisfies McpRow[],
    caption: 'Example · user-scoped portal with audit logging',
  },
};

const GITHUB_URL = 'https://github.com/nikolanovoselec/codeflare';

/** Dogfooding proof: this very page is REQ-LANDING-001, built by Codeflare under
 *  its own spec / test / review enforcement. The @impl and @test anchors are
 *  real (they live in sdd/spec/landing.md) and load-bearing in the pipeline, so
 *  this is the most credible artifact on the page: it is literally true. */
export const DOGFOOD = {
  id: 'dogfood',
  title: 'Codeflare built this page.',
  lead:
    'The page you are reading is REQ-LANDING-001 in the Codeflare spec. It shipped through the ' +
    'same spec, test, and review gates described above, and every anchor below points at the real file.',
  terminalTitle: 'REQ-LANDING-001 · sdd/spec/landing.md',
  lines: [
    { tone: 'cmd', text: 'sdd status REQ-LANDING-001' },
    { tone: 'ok', text: '✓ Status: Implemented' },
    { tone: 'dim', text: '@impl landing/src/pages/index.astro' },
    { tone: 'dim', text: '@impl landing/src/components/Hero.astro' },
    { tone: 'dim', text: '@impl landing/src/components/Workspace.astro' },
    { tone: 'dim', text: '@impl landing/src/content/site.ts' },
    { tone: 'dim', text: '@test landing/src/__tests__/index-page.test.ts' },
    { tone: 'ok', text: '✓ shipped via PR #533 · reviewed at the boundary · CI green' },
  ] satisfies TranscriptLine[],
  foot: 'real anchors · enforced at every PR boundary',
  cta: { label: 'See it on GitHub', href: GITHUB_URL },
};

export const BROWSER = {
  id: 'browser',
  tag: 'platform/runs-everywhere',
  title: 'No client to install. Just a browser.',
  lead:
    'Codeflare runs in your own estate. The laptop or phone in front of an engineer is only a window ' +
    'onto the session, with no local toolchain to install, patch, or wipe.',
  cards: [
    {
      title: 'A hosted Linux workspace',
      body:
        'Open a Linux session from your browser and use its installed tools without setting up a local development environment.',
    },
    {
      title: 'Access starts in your IdP',
      body:
        'In Enterprise, map your identity provider groups to access policies. Review group membership and active sessions when removing access.',
    },
    {
      title: 'Check in from anywhere',
      body:
        'Long-running sessions keep working whether you watch or not. Review findings, redirect ' +
        'an agent, or approve the next step from whatever device you have on you.',
    },
  ] satisfies Card[],
};

export const PLATFORM = {
  id: 'platform',
  title: 'Your context, guidelines, and best practices, preloaded.',
  lead:
    'Start with your project conventions and saved decisions. In Enterprise Pi sessions, load skills on demand and delegate checks to specialist reviewers.',
  // The "arrives equipped" proof, shown the way the rest of the page trades: a
  // session boot log. Each capability is loaded before the first prompt and rolls
  // in as a checklist (data-roll) in the terminal idiom, so this section carries a
  // live artifact like every other one instead of a wall of prose cards.
  seed: {
    title: 'codeflare · session',
    meta: 'cold start → equipped',
    rows: [
      { actor: 'scaffolding', label: 'attached', text: 'your standards, patterns, and history' },
      { actor: 'skills', label: '30+', text: 'spec-driven dev · CI · deploy · security, loaded on demand' },
      { actor: 'subagents', label: '11', text: 'architect · reviewer · security · TDD guide, delegated in parallel' },
      { actor: 'memory', label: 'graph', text: 'repos · docs · decisions, queryable, so prior calls still hold' },
      { actor: 'policy', label: 'loaded', text: 'review requirements for this project' },
    ],
    caption: 'example · project context and review policy',
  },
};

export const CONTEXT = {
  id: 'context',
  title: 'The web, the way an agent reads it.',
  lead:
    "Heavy pages are mostly chrome an agent can't use. Codeflare loads each one in an isolated, " +
    'ephemeral browser, runs the scripts, resolves the gate, and returns clean markdown, turning ' +
    'a 1.9 MB page into 12 kB worth reading.',
  // One real fetch from the spine run shown as a proof terminal: the open web
  // crosses an isolation boundary the remote page never breaches, then resolves
  // to agent-ready markdown. The headline beat is the context-economics win: a
  // heavy page reduced to a fraction an agent can read without drowning.
  terminal: {
    title: 'codeflare · web',
    lines: [
      { tone: 'cmd', text: 'agent → docs.vendor.com/idempotency-keys' },
      { tone: 'agent', text: '✻ throwaway browser · JS runs · gate resolved' },
      { tone: 'deny', text: '✕ scripts · trackers · page chrome · never cross' },
      { tone: 'ok', text: '✓ 1.9 MB page → 12 kB clean markdown' },
      { tone: 'ok', text: '✓ into the graph · context spent on the work' },
    ] satisfies TranscriptLine[],
    foot: 'throwaway per fetch · never your network · never the container',
  },
};

export const PIPELINE = {
  id: 'pipeline',
  title: 'Agents work inside your pipeline, not around it.',
  lead: 'Watch six reviewers check one pull request. Inspect their findings before you approve the merge.',
  trigger: '/review --deep',
  lanes: [
    { agent: 'code-reviewer', result: 'finding', note: 'Both findings fixed and verified.' },
    { agent: 'security-reviewer', result: 'clean', note: 'No secrets exposed.' },
    { agent: 'spec-reviewer', result: 'clean', note: 'REQ-PAY-014 criteria met.' },
    { agent: 'tdd-enforce', result: 'finding', note: 'Replaced an ineffective test.' },
    { agent: 'doc-updater', result: 'clean', note: 'Updated api-reference.md.' },
    { agent: 'deep-reviewer', result: 'clean', note: 'Behavior matches the spec.' },
  ] satisfies ReviewLane[],
  verdict: ['6 verified', 'CI green', 'Ready for approval'],
};

export interface AgentRun {
  agent: string;
  task: string;
  toolUses: number;
  tokens: number; // thousands of tokens; rendered as `${tokens.toFixed(1)}k`
  activities: string[]; // activities[0] is the resolved/no-JS line; orch.ts cycles the rest
}

/** Round two of the same review, with three of the six agents still active. */
export const ORCHESTRATION = {
  id: 'orchestration',
  agents: [
    {
      agent: 'code-reviewer',
      task: 'Code and tests',
      toolUses: 13,
      tokens: 45.0,
      activities: [
        'Reading src/payments/idempotency.ts',
        'grep -rn "Idempotency-Key" src/',
        'Running 12 tests…',
        'Writing 2 findings',
      ],
    },
    {
      agent: 'spec-reviewer',
      task: 'Acceptance criteria',
      toolUses: 2,
      tokens: 36.6,
      activities: [
        'Reading sdd/spec/payments.md',
        'Checking AC3 acceptance criteria',
        'Verifying REQ-PAY-014 coverage',
      ],
    },
    {
      agent: 'doc-updater',
      task: 'API documentation',
      toolUses: 4,
      tokens: 34.2,
      activities: [
        'Reading api-reference.md',
        'Editing api-reference.md',
        'Checking REQ backlinks',
      ],
    },
  ] satisfies AgentRun[],
  foot: ['3 running', '3 complete', 'Round 2'],
};

export const COST = {
  id: 'cost',
  title: 'What did this change cost?',
  lead:
    'Compare infrastructure use with model usage on supported routes. This illustrative ledger follows one pull request. ' +
    'Your actual costs depend on workload, provider rates and configuration.',
  // The attribution claim made concrete: an audited ledger where every line
  // carries an owner, and the last total reads zero unattributed.
  ledger: {
    // Bound to the spine run so the ledger reads as the literal bill for PR #207,
    // not a generic table. The rows are a representative sample; the totals cover
    // the whole run, so the sample note reconciles the two (the visible rows sum
    // to less than the totals by design).
    meta: `${SPINE.pr} · ${SPINE.user} · ${SPINE.team}`,
    sample: 'showing 4 of 41 model calls · totals cover the full run',
    columns: ['time', 'user', 'team', 'agent', 'route', 'cost'],
    rows: [
      { time: '09:41:03', user: 't.anderson', team: 'payments', agent: 'spec-enforce', route: 'gateway / openai', cost: '$0.08' },
      { time: '09:41:11', user: 't.anderson', team: 'payments', agent: 'code-reviewer', route: 'gateway / anthropic', cost: '$0.21' },
      { time: '09:41:19', user: 't.anderson', team: 'payments', agent: 'container', route: 'edge-container', cost: '$0.03' },
      { time: '09:41:25', user: 't.anderson', team: 'payments', agent: 'browser-fetch', route: 'isolated-render', cost: '$0.01' },
    ] satisfies LedgerRow[],
    totals: [
      { label: 'environment', value: '$0.34' },
      { label: 'inference', value: '$2.81' },
      { label: 'agent tools', value: '$0.46' },
      { label: 'unattributed', value: '$0.00', accent: true },
    ] satisfies LedgerTotal[],
  },
  cards: [
    {
      title: 'Environment',
      body:
        'Your Cloudflare account covers runtime and storage. Session size, active time and retained data affect the bill.',
    },
    {
      title: 'Inference',
      body:
        'Set approved models and routes in AI Gateway. Failover depends on a configured fallback and its availability.',
    },
    {
      title: 'Agent tools',
      body:
        'Include charges for connected services such as browser rendering. Check the provider’s bill for usage outside the model ledger.',
    },
  ] satisfies Card[],
};

export const TENANCY = {
  id: 'enterprise',
  tag: 'cost/enterprise',
  title: 'Deployed in your own estate.',
  lead:
    'Your team deploys Codeflare Enterprise in your Cloudflare account. You configure identity, ' +
    'network policies and model routes. You choose how far to scale and pay for infrastructure ' +
    'and inference on your own accounts.',
  setup:
    'Enterprise requires a license and access to the private deployment repository. ' +
    'Start with a conversation about your identity provider, security requirements and first workload.',
  links: [
    { label: 'Security controls', href: '#security' },
    { label: 'Example costs', href: '#cost' },
    { label: 'Discuss deployment', href: '#contact' },
  ],
};

export const HOSTED = {
  id: 'try',
  tag: 'Hosted evaluation',
  title: 'Try Codeflare.',
  lead:
    'Request access with GitHub. Once approved, sign in with the same GitHub account and start a Codeflare session.',
  provider:
    'Run /login inside the session to connect a supported inference provider with your own subscription or API key.',
  boundary:
    'The hosted demo is not an Enterprise deployment. Enterprise controls that depend on your Zero Trust configuration are disabled here.',
  signIn: 'Continue with GitHub',
  compare: 'Compare Enterprise',
  invitation: 'Try the hosted demo',
};

export const RESOURCES = {
  id: 'docs',
  tag: 'Resources',
  title: 'Docs and talks.',
  invitation: 'Technical resources',
  links: [
    { label: 'Documentation', href: `${GITHUB_URL}/blob/main/documentation/README.md` },
    { label: 'Codeflare source', href: GITHUB_URL },
    { label: 'Release notes', href: `${GITHUB_URL}/releases` },
    { label: 'Architecture', href: `${GITHUB_URL}/blob/main/documentation/lanes/architecture.md` },
    { label: 'Codeflare Inference Mesh', href: INFERENCE_MESH.primaryCta.href },
    { label: 'Cloudflare Connect 2026: From YOLO Mode to Zero Trust',
      href: 'https://www.cloudflare.com/connect/2026/session/from-yolo-mode-to-zero-trust-building-an-agentic-engineering-control-plane/' },
  ],
};

export const FAQ_SECTION = {
  id: 'faq',
  title: 'The answers, up front.',
};

export const FAQ_ITEMS: FaqItem[] = [
  {
    question: 'Where do our code and data live?',
    answer:
      'In Enterprise, sessions run in your Cloudflare account and workspace files sync to your storage. ' +
      'Your model routes and connected tools determine what data leaves that account.',
  },
  {
    question: 'How do agents reach model providers?',
    answer:
      'Enterprise routes supported requests through your AI Gateway. Choose approved models, configure inspection ' +
      'and review usage. Failover requires a configured, available fallback.',
  },
  {
    question: 'Do we have to use Inference Mesh?',
    answer:
      'No. Use a supported hosted provider or route selected work to open models running on your own GPUs and CPUs with Codeflare Inference Mesh.',
  },
  {
    question: 'How does authentication work with our identity provider?',
    answer:
      'Your administrators can connect Cloudflare Access to your identity provider and set group policies. Signing in does not grant access to every system.',
  },
  {
    question: 'How do we limit what an agent can reach?',
    answer:
      'Use isolated sessions, restrict the credentials and tools available to each session, and configure network policies. Verify the restrictions against your own destinations.',
  },
  {
    question: 'Can agents operate infrastructure, not just write code?',
    answer:
      'Yes. With the right tools and separately authorized access, Codeflare can patch servers, check a pilot and report the results before a wider rollout.',
  },
  {
    question: 'Can we switch between chat, the terminal and the IDE?',
    answer:
      'Yes. The full Enterprise handoff uses Pi with Classic Terminal. Vibe Mode and Code Mode share the saved conversation. VS Code opens the same workspace files.',
  },
  {
    question: 'What does it cost to run?',
    answer:
      'Enterprise requires a license. Contact us for terms. You control the scale of your deployment and pay your infrastructure and inference providers for usage.',
  },
  {
    question: 'Does this replace our existing SDLC tooling?',
    answer:
      'It works through your existing tooling rather than replacing it. Agents commit through your ' +
      'git, run your CI, and obey your branch protections; the review pipeline layers extra gates ' +
      'on top and removes none of yours.',
  },
];

/** A logo in the social-proof strip. */
export interface TrustedLogo {
  src: string;
  alt: string;
  name: string;
  href: string;
}

/** Social proof: a calm logo strip just before the contact CTA. The eyebrow is
 *  deliberately relationship-neutral ("In good company") so each mark reads as
 *  association rather than a stated customer or vendor claim. Logos are ordered
 *  alphabetically by name; assets ship from the landing public root and each
 *  links to the brand site. */
export const TRUSTED = {
  label: 'In good company',
  logos: [
    { src: '/landing/customers/cloudflare.svg', alt: 'Cloudflare', name: 'Cloudflare', href: 'https://www.cloudflare.com' },
    { src: '/landing/customers/graymatter.svg', alt: 'Gray Matter', name: 'Gray Matter', href: 'https://graymatter.ch' },
    { src: '/landing/customers/swiss-post.svg', alt: 'Swiss Post', name: 'Swiss Post', href: 'https://www.post.ch' },
    { src: '/landing/customers/vibeit.svg', alt: 'Vibeit', name: 'Vibeit', href: 'https://vibeit.now/' },
    { src: '/landing/customers/ztsolutions.png', alt: 'ZT Solutions', name: 'ZT Solutions', href: 'https://ztsolutions.io' },
  ] satisfies TrustedLogo[],
};

const TOPIC_LABELS: Record<ContactTopic, string> = {
  'enterprise-deployment': 'Enterprise deployment',
  'pilot-poc': 'Pilot / proof of concept',
  'security-compliance': 'Security & compliance review',
  partnership: 'Partnership',
  general: 'General inquiry',
};

export const CONTACT_FORM = {
  id: 'contact',
  title: 'Deploy Codeflare in your environment.',
  aside: [
    "New to engineering agents, scoping a pilot, or reviewing the security model? Tell us about " +
      "your environment and we'll take it from there.",
    'Your message goes directly to the team that builds Codeflare. Expect a reply within 1 to 2 ' +
      'business days. Submissions are protected against bots and are not stored. ' +
      'Your data is never sold or shared.',
  ],
  topics: CONTACT_TOPICS.map((value) => ({ value, label: TOPIC_LABELS[value] })) satisfies TopicOption[],
};

/** An enterprise SSO provider button. The buttons look real but are CTAs: the
 *  product offers GitHub sign-in today; enterprise SSO is a sales conversation,
 *  so tapping one expands a "get in touch" panel rather than starting an OIDC
 *  flow. `id` drives the monogram chip and a stable data attribute for tests. */
export interface SsoProvider {
  id: string;
  name: string;
}

/**
 * The onboarding-mode sign-in page (landing/src/pages/login.astro), served at
 * /login when the deployment runs in onboarding mode. Same design system as the
 * marketing landing (tokens, fonts, splash) so the two flow into one another.
 * Everyone enters via GitHub: an approved account goes straight to the app, a
 * new visitor is told their access request was submitted and is emailed a
 * confirmation. Enterprise SSO is shown as expand-to-CTA buttons that deep-link
 * to the contact form. No em/en dashes in any rendered copy.
 */
export const LOGIN = {
  title: 'Sign in to Codeflare',
  sub: 'Hosted evaluation. Sign in with the GitHub account you used to request access.',
  github: { label: 'Continue with GitHub', href: '/auth/github/login' },
  ssoHeading: 'Enterprise SSO',
  ssoProviders: [
    { id: 'entra', name: 'Microsoft Entra ID' },
    { id: 'okta', name: 'Okta' },
    { id: 'ping', name: 'Ping Identity' },
    { id: 'google', name: 'Google Workspace' },
  ] satisfies SsoProvider[],
  sso: {
    body:
      "comes with Codeflare Enterprise, set up when it's deployed into your own estate " +
      'alongside your identity provider and access policies. That is why it starts with a conversation.',
    cta: { label: 'Get in touch', href: '/landing/?topic=enterprise-deployment#contact' },
  },
  helper:
    'New here? Request access with GitHub. Once approved, run /login in a session to connect your own inference provider. ' +
    'Enterprise controls that require your Zero Trust configuration are disabled here.',
  // The post-OAuth "access request submitted" state (login.astro reads ?status=requested).
  requested: {
    title: "You're on the list",
    body:
      "We've sent a confirmation to your inbox. You'll hear from us as soon as " +
      'your workspace is approved.',
  },
  back: { label: 'Back to codeflare.ch', href: '/landing/' },
  // OAuth-flow error copy, keyed by the ?error=<code> the Worker redirects with.
  // Hyphen codes are Worker-emitted; underscore codes pass through from GitHub.
  errors: {
    'session-expired': 'Your sign-in took too long. Please try again.',
    'no-verified-email':
      'Your GitHub account has no verified primary email. Verify it on GitHub and try again.',
    access_denied: 'Sign-in was cancelled.',
    redirect_uri_mismatch: 'Sign-in configuration error. Please contact support.',
    application_suspended: 'The sign-in app is suspended. Please contact support.',
    default: 'Sign-in failed. Please try again.',
  } as Record<string, string>,
};

