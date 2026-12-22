/**
 * Structural / behavioural tests for the composed landing page (REQ-LANDING-001).
 *
 * The page is now pure composition (Section / SectionHead / Terminal / Transcript
 * / GateSteps / FeatureGrid / ...). These tests render it through the Container
 * API and assert the STRUCTURE the composition must produce — section order, the
 * count and wiring of every terminal, the two animation stylers in place, grid
 * column counts, the live data hooks, and content invariants — rather than
 * matching copy strings. They double as the migration oracle: identical
 * structure proves the inline-to-component refactor preserved the page.
 */
import { readFileSync } from 'node:fs';

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import IndexPage from '../pages/index.astro';
import PrivacyPage from '../pages/privacy.astro';
import { dom, decodeEntities, documentDom } from './_helpers/dom';
import { enhanceProofViews } from '../scripts/proof-views';
import { APP_LINKS } from '../config';
import { DESIGN_READY_SCRIPT } from '../../../src/lib/design-ready';
import {
  AGENTS,
  COST,
  DOGFOOD,
  EGRESS,
  EXECUTION,
  FAQ_ITEMS,
  HERO,
  IDE,
  INFERENCE_MESH,
  METHOD,
  ORCHESTRATION,
  PIPELINE,
  SECURITY,
  TERMINAL,
  TRUSTED,
} from '../content/site';

const SECTION_ORDER = [
  'workspace',
  'delivery',
  'evaluation',
  'memory',
  'execution',
  'security',
  'method',
  'legacy',
  'context',
  'pipeline',
  'cost',
  'platform',
  'mcp',
  'dogfood',
  'faq',
  'contact',
];

let html: string;
let body: HTMLElement;
let text: string;

beforeAll(async () => {
  const container = await AstroContainer.create();
  html = await container.renderToString(IndexPage);
  body = dom(html);
  text = decodeEntities(html);
});

describe('landing page composition (REQ-LANDING-001)', () => {
  it('server-renders the flare visual mode when the flare field exists', () => {
    expect(html).toMatch(/<html[^>]*class="flare-on"/);
    expect(html).toMatch(/<div class="flare-field"[^>]*data-flare-fluid/);
  });

  it('renders exactly one shared ambient glow layer and no legacy per-hero glow', () => {
    // The glow is now a single fixed layer owned by BaseLayout (shared with /login),
    // not the old absolutely-positioned .hero-glow element inside the hero.
    expect(body.querySelectorAll('.page-ambient-glow')).toHaveLength(1);
    expect(body.querySelector('.hero-glow')).toBeNull();
  });

  it('omits the Cloudflare Web Analytics beacon when no PUBLIC_CF_BEACON_TOKEN is configured', () => {
    const doc = documentDom(html);
    expect(
      doc.querySelector('script[src="https://static.cloudflareinsights.com/beacon.min.js"]'),
    ).toBeNull();
  });

  it('emits the Web Analytics beacon carrying the configured token when PUBLIC_CF_BEACON_TOKEN is set', async () => {
    vi.stubEnv('PUBLIC_CF_BEACON_TOKEN', 'tok_test_123');
    try {
      const container = await AstroContainer.create();
      const withToken = await container.renderToString(IndexPage);
      const doc = documentDom(withToken);
      const beacon = doc.querySelector(
        'script[src="https://static.cloudflareinsights.com/beacon.min.js"]',
      );
      expect(beacon).not.toBeNull();
      expect(beacon!.hasAttribute('defer')).toBe(true);
      const cfg = JSON.parse(beacon!.getAttribute('data-cf-beacon')!) as { token: string };
      expect(cfg.token).toBe('tok_test_123');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('renders every top-level section, in order, via <Section>', () => {
    const ids = Array.from(body.querySelectorAll('main > section')).map((s) => s.id);
    expect(ids).toEqual(SECTION_ORDER);
  });

  it('opens every section with a <SectionHead> (kicker + heading)', () => {
    for (const section of Array.from(body.querySelectorAll('main > section'))) {
      const head = section.querySelector('.section-head');
      expect(head, `#${section.id} has a section head`).not.toBeNull();
      expect(head!.querySelector('.kicker'), `#${section.id} head has a kicker`).not.toBeNull();
      expect(
        section.querySelector('.section-head:not(.substation) h2'),
        `#${section.id} has a top-level h2`
      ).not.toBeNull();
    }
  });

  it('renders exactly three folded substations (e2e, tenancy, runs-everywhere)', () => {
    expect(body.querySelectorAll('.section-head.substation')).toHaveLength(3);
    for (const sub of Array.from(body.querySelectorAll('.section-head.substation'))) {
      expect(sub.querySelector('h3')).not.toBeNull();
      expect(sub.querySelector('h2')).toBeNull();
    }
  });

  it('renders the full set of terminals, each armed for the proof reveal', () => {
    expect(body.querySelectorAll('.terminal[data-proof]')).toHaveLength(17);
    expect(body.querySelector('#shift')).toBeNull();
  });
});

describe('hero top line (capability ticker)', () => {
  it('is the first hero-copy element and keeps the headline directly below it', () => {
    const heroCopy = body.querySelector('.hero-copy')!;
    const children = Array.from(heroCopy.children);
    expect(children[0].hasAttribute('data-hero-kicker')).toBe(true);
    expect(children[1].classList.contains('hero-headline')).toBe(true);
  });

  it('renders the rotating capability words as one data-driven stack', () => {
    const ticker = body.querySelector('[data-hero-kicker]')!;
    const words = ticker.querySelectorAll('[data-hero-kicker-word]');
    expect(words).toHaveLength(HERO.kicker.words.length);
    expect(words[0].getAttribute('data-active')).toBe('true');
    expect(Array.from(words).map((word) => word.textContent?.trim())).toEqual(HERO.kicker.words);
  });

  it('renders a single hero CTA as the shared micro-cta link from the content model, no button', () => {
    const copy = body.querySelector('.hero-copy')!;
    const links = copy.querySelectorAll('.micro-cta a');
    expect(links).toHaveLength(1);
    expect(links[0].textContent?.trim()).toBe(HERO.primaryCta.label);
    expect(links[0].getAttribute('href')).toBe(HERO.primaryCta.href);
    // No filled/ghost buttons remain in the hero.
    expect(copy.querySelector('.btn')).toBeNull();
  });
});

describe('hero terminal (the reel, looping)', () => {
  it('carries the full run array on data-ft-loop and shuffles, with no play-once (it loops)', () => {
    const hero = body.querySelector('.hero-terminal .terminal')!;
    expect(JSON.parse(hero.getAttribute('data-ft-loop')!)).toEqual(TERMINAL.run);
    expect(hero.hasAttribute('data-ft-shuffle')).toBe(true);
    // #39: the reel loops now; data-ft-once would stop it on the last beat.
    expect(hero.hasAttribute('data-ft-once')).toBe(false);
  });

  it('renders the typed command slot resting on run[0] and the animated statusline foot', () => {
    const hero = body.querySelector('.hero-terminal .terminal')!;
    expect(hero.querySelector('.ft-typed[data-ft-typed]')?.textContent).toBe(TERMINAL.run[0]);
    expect(hero.querySelector('.terminal-foot[data-agentfoot] [data-tf-ctx]')).not.toBeNull();
    expect(hero.querySelector('.terminal-foot[data-agentfoot] [data-tf-reason]')).not.toBeNull();
  });

  it('opts the marketing page into the scramble, fluid, and proof client hooks', () => {
    expect(body.querySelector('[data-flare-fluid]')).not.toBeNull();
    expect(body.querySelector('.hero-headline .flare[data-scramble]')).not.toBeNull();
    expect(body.querySelector('.terminal[data-proof]')).not.toBeNull();
    expect(body.querySelector('[data-agentfoot]')).not.toBeNull();
  });
});

describe('proof terminals type their last line in on view (#32)', () => {
  it('every proof transcript ends with one caret and a [data-typeline] last line', () => {
    const proofs = body.querySelectorAll('.proof-terminal');
    expect(proofs).toHaveLength(3); // legacy + context web + context e2e
    for (const p of Array.from(proofs)) {
      const lines = p.querySelectorAll('.terminal-body .t-line');
      expect(p.querySelectorAll('.terminal-body .t-caret')).toHaveLength(1);
      const last = lines[lines.length - 1];
      expect(last.querySelector('.t-caret')).not.toBeNull();
      // The last line's text is wrapped for type-on-view.ts; no earlier line is.
      expect(p.querySelectorAll('.terminal-body [data-typeline]')).toHaveLength(1);
      expect(last.querySelector('[data-typeline]')).not.toBeNull();
    }
  });
});

describe('rolling-row artifacts (styler 2)', () => {
  it('method gate rolls one row per enforcement step, with fail + pass states and the caption foot', () => {
    const gate = body.querySelector('#method .gate')!;
    expect(gate.querySelectorAll('.gate-steps[data-roll] .gate-step')).toHaveLength(METHOD.gate.steps.length);
    expect(gate.querySelector('.gate-step.is-fail')).not.toBeNull();
    expect(gate.querySelector('.gate-step.is-pass')).not.toBeNull();
    expect(gate.querySelector('.terminal-foot.tf-static')?.textContent).toContain(METHOD.gate.caption);
  });

  it('security boundary is one terminal: boundary rows, a command echo, then egress rows', () => {
    const boundary = body.querySelector('#security .boundary')!;
    const lists = boundary.querySelectorAll('.gate-steps[data-roll]');
    expect(lists).toHaveLength(2);
    expect(lists[0].querySelectorAll('.gate-step')).toHaveLength(SECURITY.boundary.rows.length);
    expect(lists[1].querySelectorAll('.gate-step')).toHaveLength(EGRESS.rows.length);
    expect(boundary.querySelector('.gate-echo')).not.toBeNull();
    expect(boundary.querySelector('.gate-step.is-deny')).not.toBeNull();
    expect(boundary.querySelector('.gate-step.is-redact')).not.toBeNull();
  });

  it('distinguishes the managed credential boundary from execution and evaluation', () => {
    const security = body.querySelector('#security')!.textContent;
    expect(security).toMatch(/managed credentials.*outside the agent/i);
    expect(security).toMatch(/placeholder/i);
    expect(security).toMatch(/gateway.*inject/i);
    expect(security).toMatch(/isolated context/i);
    expect(security).toMatch(/attributed/i);
  });

  it('presents the review results and running agents in one pipeline frame', () => {
    const pipeline = body.querySelector('#pipeline')!;
    expect(pipeline.querySelectorAll('.terminal')).toHaveLength(1);
    expect(pipeline.querySelectorAll('#review-results .board-lane')).toHaveLength(PIPELINE.lanes.length);
    for (const lane of PIPELINE.lanes) {
      expect(pipeline.querySelector('#review-results')?.textContent).toContain(lane.agent);
      expect(pipeline.querySelector('#review-results')?.textContent).toContain(lane.note);
    }
    expect(pipeline.querySelector('#review-results')?.textContent).toMatch(/CI green[\s\S]*approval/);
    expect(pipeline.querySelector('#orchestration')?.textContent).toMatch(/3 running[\s\S]*3 complete/);
  });

  it('switches Pipeline in place and preserves the selected phone run across resize', () => {
    const root = dom(html);
    const win = root.ownerDocument.defaultView!;
    const small = Object.assign(new win.EventTarget(), { matches: true });
    Object.assign(win, { matchMedia: () => small });
    const panel = (id: string) => root.querySelector<HTMLElement>('#' + id)!;
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`button[aria-controls="${id}"]`)!;
    for (const id of ['review-results', 'orchestration', 'software', 'operations']) {
      expect(panel(id).closest('[hidden]')).toBeNull();
      expect(button(id).closest('[hidden]')).not.toBeNull();
    }
    root.querySelectorAll<HTMLElement>('[data-proof-views]').forEach(nav => enhanceProofViews(nav));
    expect(panel('review-results').hidden).toBe(false);
    expect(panel('orchestration').hidden).toBe(true);
    button('review-results').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(root.ownerDocument.activeElement).toBe(button('orchestration'));
    expect(panel('review-results').hidden).toBe(true);
    expect(panel('orchestration').hidden).toBe(false);
    button('review-results').click();
    expect(panel('orchestration').hidden).toBe(true);
    expect(panel('software').hidden).toBe(false);
    expect(panel('operations').hidden).toBe(true);
    button('operations').click();
    expect(panel('software').hidden).toBe(true);
    expect(panel('operations').hidden).toBe(false);
    small.matches = false;
    small.dispatchEvent(new win.Event('change'));
    expect(button('operations').closest('[hidden]')).not.toBeNull();
    expect(panel('software').hidden).toBe(false);
    expect(panel('operations').hidden).toBe(false);
    small.matches = true;
    small.dispatchEvent(new win.Event('change'));
    expect(panel('software').hidden).toBe(true);
    expect(button('operations').getAttribute('aria-pressed')).toBe('true');
  });

  it('cost ledger rolls a row per sampled call and pins the totals, with the accent unattributed line', () => {
    const ledger = body.querySelector('#cost .ledger')!;
    expect(ledger.querySelectorAll('.ledger-rows[data-roll] .ledger-row')).toHaveLength(COST.ledger.rows.length);
    expect(ledger.querySelectorAll('.ledger-totals .ledger-total')).toHaveLength(COST.ledger.totals.length);
    expect(ledger.querySelector('.ledger-total.is-accent')).not.toBeNull();
  });

  it('the orchestration tree is live (data-orch) with one ticking row per agent', () => {
    const orch = body.querySelector('#pipeline #orchestration[data-orch]')!;
    expect(orch).not.toBeNull();
    expect(orch.querySelectorAll('[data-orch-agent]')).toHaveLength(ORCHESTRATION.agents.length);
  });
});

describe('dogfood terminal (roll-middle styler)', () => {
  it('pins the first + last line and rolls the middle of the status output', () => {
    const dogBody = body.querySelector('.dogfood-terminal .terminal-body')!;
    const roll = dogBody.querySelector('[data-roll]')!;
    expect(roll).not.toBeNull();
    expect(roll.querySelectorAll('.t-line')).toHaveLength(DOGFOOD.lines.length - 2);
  });
});

describe('grids, chips, nav, social proof, faq', () => {
  it('keeps the cost and runs-everywhere grids without repeating operations', () => {
    expect(body.querySelectorAll('.feature-grid--2')).toHaveLength(0);
    expect(body.querySelectorAll('.feature-grid--3')).toHaveLength(2);
  });

  it('renders one agent chip per supported agent', () => {
    expect(body.querySelectorAll('.agent-chips span')).toHaveLength(AGENTS.length);
  });

  it('renders the pillar nav and the Sign in entry point', () => {
    const links = Array.from(body.querySelectorAll<HTMLAnchorElement>('.site-nav .nav-links li a'));
    expect(links.map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Workspace', '#workspace'], ['Delivery', '#delivery'], ['Eval', '#evaluation'],
      ['Memory', '#memory'], ['Security', '#security'],
    ]);
    for (const link of links) {
      const target = body.querySelector(link.getAttribute('href')!);
      expect(target?.querySelector('h2')?.textContent?.trim()).toBeTruthy();
    }
    expect(body.querySelector('.nav-signin')?.getAttribute('href')).toBe(APP_LINKS.signIn);
  });

  it('renders one trusted logo link per logo and one FAQ item per question', () => {
    expect(body.querySelectorAll('.trusted-logos .trusted-logo-link')).toHaveLength(TRUSTED.logos.length);
    expect(body.querySelectorAll('.faq .faq-item')).toHaveLength(FAQ_ITEMS.length);
  });
});

describe('content invariants', () => {
  it('has no em-dash or en-dash anywhere in the rendered copy (CI tripwire)', () => {
    expect(text).not.toMatch(/[–—]/);
  });

  it('the privacy page still renders and carries no em/en dash', async () => {
    const container = await AstroContainer.create();
    const privacy = await container.renderToString(PrivacyPage);
    expect(privacy.length).toBeGreaterThan(0);
    expect(decodeEntities(privacy)).not.toMatch(/[–—]/);
  });
});

describe('REQ-LANDING-004: dark first paint (anti-flash contract)', () => {
  // BaseLayout declares the dark color scheme + paints the root dark inline so a
  // full-page navigation (landing <-> /login) never flashes the browser's white
  // default. Asserted as contract values on the head, not copy.
  let doc: Document;
  beforeAll(() => {
    doc = documentDom(html);
  });

  it('AC1: declares color-scheme dark in the head', () => {
    const meta = doc.querySelector('meta[name="color-scheme"]');
    expect(meta).not.toBeNull();
    expect(meta!.getAttribute('content')).toBe('dark');
  });

  it('AC1: paints the document root dark inline, before any external stylesheet', () => {
    const rootPaint = [...doc.querySelectorAll('style')]
      .map((s) => (s.textContent ?? '').replace(/\s+/g, ''))
      .find((css) => /^html\{[^}]*background-color:#0a0a0c(?:;|\})/i.test(css));
    // Intentional emitted first-paint contract, not just any (possibly white) hex.
    expect(rootPaint, 'inline html{} paints the approved #0a0a0c canvas').toBeTruthy();
    const elements = [...doc.querySelectorAll('*')];
    const paint = [...doc.querySelectorAll('style')].find(style =>
      (style.textContent ?? '').replace(/\s+/g, '') === rootPaint);
    expect(paint?.textContent).toMatch(/color-scheme:\s*dark\s+only\s*(?:;|\})/);
    const scheme = doc.querySelector('meta[name="color-scheme"]');
    const body = doc.querySelector('body');
    expect(body).not.toBeNull();
    for (const boundary of [...doc.querySelectorAll('link[rel="stylesheet"]'), body!]) {
      expect(elements.indexOf(scheme!), 'dark scheme precedes stylesheets and body').toBeLessThan(elements.indexOf(boundary));
      expect(elements.indexOf(paint!), 'inline root paint precedes stylesheets and body').toBeLessThan(elements.indexOf(boundary));
    }
  });

  it('AC1: also paints body dark inline so the page body never flashes white', () => {
    const bodyPaint = [...doc.querySelectorAll('style')]
      .map((s) => (s.textContent ?? '').replace(/\s+/g, ''))
      .find((css) => /(?:^|\})body\{[^}]*background-color:#0a0a0c(?:;|\})/i.test(css));
    expect(bodyPaint, 'inline body{} paints the approved #0a0a0c canvas').toBeTruthy();
  });

  it('AC4: hides rendered content before the design-ready gate can run', () => {
    const criticalPaint = [...doc.querySelectorAll('style')]
      .map((style) => (style.textContent ?? '').replace(/\s+/g, ''))
      .find((css) => css.includes('html.design-loadingbody{visibility:hidden}'));
    expect(criticalPaint).toBeTruthy();

    const gate = doc.querySelector('script[data-design-ready]');
    expect(gate).not.toBeNull();
    expect(gate!.textContent).toBe(DESIGN_READY_SCRIPT);
  });

  it('AC5: keeps the server-rendered document visible when JavaScript does not run', () => {
    expect(doc.documentElement.classList.contains('design-loading')).toBe(false);
    expect(doc.body.textContent?.trim().length).toBeGreaterThan(0);
  });
});

describe('inference mesh family hero (REQ-LANDING-005)', () => {
  it('offers both products at the top before delivery, with no second Mesh band', () => {
    const main = body.querySelector('main')!;
    const panels = main.firstElementChild!;
    expect(panels.querySelector('.hero-copy')).not.toBeNull();
    expect(panels.querySelector(`#${INFERENCE_MESH.id} .hero-copy`)).not.toBeNull();
    expect(main.querySelectorAll(`#${INFERENCE_MESH.id}`)).toHaveLength(1);
    expect(panels.nextElementSibling?.id).toBe('workspace');
  });

  it('pairs the Mesh attribute reel with a second scramble headline, preserving a single h1', () => {
    const band = body.querySelector('#inference-mesh')!;
    const ticker = band.querySelector('[data-hero-kicker]')!;
    const attributes = [
      'private', 'sovereign', 'distributed', 'scalable', 'flexible',
      'efficient', 'secure', 'adaptive', 'independent',
    ];
    expect(Array.from(ticker.querySelectorAll('[data-hero-kicker-word]'), word => word.textContent?.trim())).toEqual(attributes);
    expect(ticker.firstElementChild?.textContent).toBe('Your');
    expect(ticker.querySelector('[data-active="true"]')?.textContent?.trim()).toBe('private');
    expect(ticker.lastElementChild?.textContent).toBe('Inference Mesh');
    expect(ticker.getAttribute('aria-label')).toBe(
      'Your private, sovereign, distributed, scalable, flexible, efficient, secure, adaptive, and independent Inference Mesh',
    );
    const headline = band.querySelector('h2.hero-headline')!;
    expect(headline.textContent).toContain('Your data. Your models.');
    expect(headline.querySelector('.flare[data-scramble]')?.textContent).toBe('Your rules.');
    expect(body.querySelectorAll('h1')).toHaveLength(1);
    expect(body.querySelector('h1')!.closest('#codeflare')).not.toBeNull();
  });

  it('REQ-LANDING-005 AC3: renders the approved optional-capacity and provider-choice claims', () => {
    const description = body.querySelector('#inference-mesh .hero-def')?.textContent;
    expect(description).toBe(
      'Inference Mesh pools idle GPUs and CPUs you already own. Run open models at lower cost, ' +
      'keep sensitive code on your machines and reuse warm sessions. Hosted providers can still be your default or fallback.',
    );
  });

  it('renders the GitHub CTA as the shared micro-cta text link (matching the dogfood CTA), external', () => {
    const band = body.querySelector(`#${INFERENCE_MESH.id}`)!;
    const link = band.querySelector<HTMLAnchorElement>('.hero-copy .micro-cta a')!;
    expect(link).not.toBeNull();
    // Intentional label/destination contract, independent of the content model.
    expect(link.textContent?.trim()).toBe('See it on GitHub');
    expect(link.getAttribute('href')).toBe('https://github.com/nikolanovoselec/codeflare-inference-mesh');
    expect(Array.from(band.querySelectorAll('a[href]'))).toEqual([link]);
    expect(band.querySelector('button, [role="button"]')).toBeNull();
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    // No filled button any more.
    expect(band.querySelector('.btn-primary')).toBeNull();
  });

  it('orders the copy reel -> headline -> description -> CTA, with no product subtitle line', () => {
    const band = body.querySelector(`#${INFERENCE_MESH.id}`)!;
    const copy = band.querySelector('.hero-copy')!;
    expect(copy.querySelector('.mesh-hero-product')).toBeNull();
    const order = Array.from(copy.children);
    const reel = copy.querySelector('[data-hero-kicker]')!;
    const headline = copy.querySelector('.hero-headline')!;
    const def = copy.querySelector('.hero-def')!;
    const cta = copy.querySelector('.micro-cta')!;
    expect(order.indexOf(reel)).toBeLessThan(order.indexOf(headline));
    expect(order.indexOf(headline)).toBeLessThan(order.indexOf(def));
    expect(order.indexOf(def)).toBeLessThan(order.indexOf(cta));
  });

  it('pairs each hero terminal with its workflow caption below the frame', () => {
    const caption = (id: string) => {
      const strip = body.querySelector(`#${id} .hero-terminal > .terminal + .hero-spine`)!;
      return Array.from(strip.children, item => item.textContent?.trim());
    };
    expect(caption('codeflare')).toEqual(['REQ-PAY-014', 'spec', 'build', 'prove', 'ship', 'PR #207']);
    expect(caption('inference-mesh')).toEqual(['54d0b803', 'route', 'reuse', 'infer', 'stream', 'gpu-01']);
  });

  it('drives the shared typed reel on the terminal command line, looping over the beats', () => {
    const band = body.querySelector(`#${INFERENCE_MESH.id}`)!;
    const terminal = band.querySelector('.hero-terminal .terminal[data-proof]')!;
    expect(terminal).not.toBeNull();
    expect(terminal.querySelector('.terminal-title')?.textContent).toBe(INFERENCE_MESH.terminal.title);
    // The static proof lines plus exactly one typed reel command line.
    expect(terminal.querySelectorAll('.terminal-body .t-line')).toHaveLength(
      INFERENCE_MESH.terminal.lines.length + 1,
    );
    // Reel contract: the full loop rides data-ft-loop, the command line is seeded
    // with the first beat, and it loops (no play-once) so feature-terminals.ts
    // cycles it instead of resting.
    expect(JSON.parse(terminal.getAttribute('data-ft-loop')!)).toEqual(INFERENCE_MESH.terminal.loop);
    expect(terminal.querySelector('.ft-typed[data-ft-typed]')?.textContent).toBe(
      INFERENCE_MESH.terminal.loop[0],
    );
    expect(terminal.hasAttribute('data-ft-once')).toBe(false);
    expect(terminal.querySelector('.terminal-title')?.textContent).toBe('AI Gateway · Inference Mesh');
    const rows = Array.from(terminal.querySelectorAll('.t-line:not(:last-child)'), row => row.textContent?.trim());
    expect(rows).toEqual([
      'pi --session 54d0b803',
      'Session: Inference latency audit',
      'Provider: Codeflare Inference Mesh',
      'Model: codeflare-mesh',
      '✓ Zero Trust agent connected',
      '✓ Node agent reachable',
      '✻ vLLM serving Qwen4-35B-A3B',
      '✓ Back on warm node gpu-01',
      'Why was this turn faster?',
      '✻ Reasoning enabled',
      '✓ Reused the cached prompt prefix',
    ]);
    const metrics = terminal.querySelector('.terminal-foot')!.textContent;
    expect(metrics).not.toContain('Demo');
    expect(metrics).toContain('First token: 1.7 s');
    expect(metrics).toMatch(/\d+ tokens\/s/);
  });
});

describe('execution overview reel (REQ-LANDING-010)', () => {
  it('orders Hero -> Workspace -> Delivery -> Evaluation -> Memory -> Execution -> Security', () => {
    const children = Array.from(body.querySelector('main')!.children);
    expect(children[0].querySelector('.hero-copy')).not.toBeNull();
    expect(children.slice(1, 7).map((child) => child.id)).toEqual([
      'workspace', 'delivery', 'evaluation', 'memory', EXECUTION.id, 'security',
    ]);
  });

  it('keeps operations within Execution with scoped access and verified rollout', () => {
    expect(body.querySelector('#execution .lead')?.textContent).toMatch(/approve.*hosts/i);
    const run = body.querySelector('#execution #operations')!;
    expect(body.querySelector('#execution .lead')?.textContent).toMatch(/Zero Trust/i);
    expect(run.textContent).toContain('sshd healthy 31/31');
    expect(body.querySelectorAll('#operations')).toHaveLength(1);
  });

  it('keeps every owner-approved row in both coherent execution timelines', () => {
    const softwareTimeline = [...EXECUTION.software.context, ...EXECUTION.software.events];
    const infrastructureTimeline = [
      ...EXECUTION.infrastructure.context,
      ...EXECUTION.infrastructure.events,
    ];

    expect(EXECUTION.software.context).toHaveLength(8);
    expect(EXECUTION.software.events).toHaveLength(12);
    expect(EXECUTION.infrastructure.context).toHaveLength(8);
    expect(EXECUTION.infrastructure.events).toHaveLength(12);
    expect(softwareTimeline.map((line) => line.text)).toEqual([
      't.anderson@metacortex.ai $ Clone codeflare-inference-mesh from production and switch to develop.',
      'clone complete · develop checked out · graph current\nHEAD matches origin/develop · worktree clean',
      'Enter planning mode for Inference Mesh routing.',
      'planning mode · 6 tasks · SDD requirements linked · TDD principles enforced',
      'Execute the plan.\nStop if the approved scope changes.',
      'implementation complete · TDD suite green · worktree ready\n6/6 tasks complete · requirement anchors updated',
      'Trigger review agents.',
      'code-reviewer: fallback assertion missing · doc-updater: clean · spec-reviewer: clean',
      'Fix it and rerun review.\nShow me the final diff when review is clean.',
      'code-reviewer: clean · doc-updater: clean · spec-reviewer: clean',
      'Push the reviewed head and open a PR to main.',
      'PR #1 opened · required checks green · ready to merge\nhttps://github.com/nikolanovoselec/codeflare-inference-mesh/pull/1',
      'Deploy develop to integration.',
      'integration deploy green · dynamic/codeflare-mesh route live · private node path ready',
      'Run the end-to-end inference path on integration.',
      'AI Gateway → Inference Router → cf1:network Mesh → Zero Trust Client → private node\nstream complete · reservation released · audit event recorded',
      'Approve, update the PR body, and squash-merge to main.\nKeep the implementation and verification details in the PR body.',
      'PR #1 squash-merged · main updated · PR closed\nmain @ 8ef188a · production deploy queued',
      'Reset develop to origin/main and force-push.',
      'develop aligned with origin/main · worktree clean\norigin/develop updated with --force-with-lease · 8ef188a',
    ]);
    expect(infrastructureTimeline.map((line) => line.text)).toEqual([
      't.anderson@metacortex.ai $ Trace CVE-2024-6387 across every internet-facing Linux host. Discovery only.',
      'CMDB: 2,418 hosts scanned · 186 publicly exposed · 37 running affected OpenSSH versions',
      'SSH to all 37 candidates in parallel. Confirm package version, glibc, and live sshd exposure.',
      '37 checked in 42s · 31 confirmed vulnerable · 6 false positives removed',
      'Enter planning mode. Build a canary-first rollout for the 31 vulnerable hosts, with rollback and stop conditions.',
      'Ubuntu 18 · Debian 8 · RHEL 5 · 3 canaries · 7 rollout batches',
      'Show the rollback path and automatic stop conditions.',
      'rollback role rendered · serial: 5 · max_fail_percentage: 0\nSSH reconnect and sshd health required after every host',
      'List every host in the canary batch.',
      'ansible-playbook openssh-cve-2024-6387.yml --limit cve-2024-6387-canary --list-hosts\n  hosts (3): aws-fra-edge-03 · azure-fra-edge-02 · azure-zrh-bastion-01',
      'Show me the batch timeline before I approve.',
      'canary 45s · 6 rollout batches × 30s · final rescan 45s\nestimated 4m 30s · rolling sshd restart · no host reboot',
      'Execute the approved rollout.\nStop before fleet batches unless all three canaries pass.',
      'canaries 3/3 patched · fixed OpenSSH packages verified\nSSH reconnect 3/3 · sshd healthy 3/3 · fleet gate open',
      'batch 1/7 passed · remaining six batches released automatically · 28 hosts remaining',
      '7 batches completed in 3m 31s · 31/31 patched · failed 0\nSSH reconnect 31/31 · sshd healthy 31/31',
      '31 hosts healthy · rescanning all 2,418 CMDB assets for CVE-2024-6387 exposure',
      '2,418 hosts rescanned · vulnerable hosts 0 · public exposure 0\n31 fixed versions verified · rollback used 0',
      'Publish the discovery, rollout, and rescan evidence, then close SEC-4821.',
      'SEC-4821 closed · CMDB inventory, host evidence, package diffs, and rollout logs attached\nelapsed 4m 18s · 31 hosts remediated · remaining exposure 0',
    ]);
    expect(EXECUTION.software.foot).toEqual(['PR #1 merged', 'CI green', 'develop synced']);
    expect(EXECUTION.infrastructure.foot).toEqual(['SEC-4821 closed', '4m 18s', 'fleet verified']);
    expect(softwareTimeline).toHaveLength(20);
    expect(infrastructureTimeline).toHaveLength(20);
    for (const line of [...softwareTimeline, ...infrastructureTimeline]) {
      if (line.tone === 'cmd') {
        expect(line.intent).toMatch(/^(request|approval)$/);
      } else {
        expect(line.intent).toBeUndefined();
      }
    }
    expect(softwareTimeline.filter((line) => line.text.includes('t.anderson@metacortex.ai')))
      .toHaveLength(1);
    expect(infrastructureTimeline.filter((line) => line.text.includes('t.anderson@metacortex.ai')))
      .toHaveLength(1);
    expect(softwareTimeline.find((line) => line.href)?.href).toBe(
      'https://github.com/nikolanovoselec/codeflare-inference-mesh/pull/1',
    );
    const firstPushIndex = softwareTimeline.findIndex((line) => /^Push\b/.test(line.text));
    const cleanReviewIndex = softwareTimeline.findIndex((line) =>
      /code-reviewer: clean.*doc-updater: clean.*spec-reviewer: clean/.test(line.text),
    );
    expect(firstPushIndex).toBeGreaterThan(cleanReviewIndex);
  });

  it('renders the real merged PR as a terminal-styled external link', () => {
    const document = documentDom(html);
    const style = document.createElement('style');
    style.textContent = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
    document.head.append(style);
    const link = document.querySelector<HTMLAnchorElement>(
      '#execution a[href="https://github.com/nikolanovoselec/codeflare-inference-mesh/pull/1"]',
    )!;
    expect(link).not.toBeNull();
    expect(link.classList.contains('terminal-inline-link')).toBe(true);
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noopener');
    expect(link.closest('.transcript-feed-semantic')).not.toBeNull();
    const rules = Array.from(style.sheet?.cssRules ?? []).filter(
      (rule): rule is CSSStyleRule => 'selectorText' in rule,
    );
    const linkRule = rules.find((rule) => rule.selectorText.startsWith('.terminal-inline-link,'))!;
    expect(linkRule.style.getPropertyValue('color')).toBe('inherit');
    expect(linkRule.style.getPropertyValue('text-decoration')).toBe('none');
    const focusRule = rules.find(
      (rule) => rule.selectorText === '.execution-terminal .transcript-feed-semantic:focus-within',
    )!;
    expect(focusRule.style.getPropertyValue('width')).toBe('auto');
    expect(focusRule.style.getPropertyValue('height')).toBe('auto');
    expect(focusRule.style.getPropertyValue('overflow')).toBe('visible');
    expect(focusRule.style.getPropertyValue('clip')).toBe('auto');
    const focusedItemRule = rules.find(
      (rule) => rule.selectorText
        === '.transcript-feed-semantic:focus-within > li:not(:focus-within)',
    )!;
    expect(focusedItemRule.style.getPropertyValue('display')).toBe('none');
  });

  it('keeps every authored continuation non-empty', () => {
    const runs = [
      { run: EXECUTION.software, continuationCount: 9 },
      { run: EXECUTION.infrastructure, continuationCount: 8 },
    ];
    for (const { run, continuationCount } of runs) {
      const continuations = [...run.context, ...run.events]
        .flatMap((line) => line.text.split('\n').slice(1));
      expect(continuations).toHaveLength(continuationCount);
      expect(continuations.every((line) => line.trim().length > 0)).toBe(true);
    }
  });

  it('sizes fixed scrolling logs from resolved then initial states without row gaps', () => {
    for (const prepared of [false, true]) {
      const document = documentDom(html);
      if (prepared) {
        document.querySelectorAll('#execution .terminal-body').forEach((terminalBody) => {
          terminalBody.classList.add('is-feed-prepared');
        });
      }
      const style = document.createElement('style');
      style.textContent = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
      document.head.append(style);
      const view = document.defaultView!;
      const card = document.querySelector<HTMLElement>('#execution .execution-card')!;
      const faces = document.querySelectorAll<HTMLElement>('#execution .execution-face');
      const standardBody = document.querySelector<HTMLElement>(
        '.terminal:not(.execution-terminal) .terminal-body',
      )!;
      const standardJustification = view.getComputedStyle(standardBody).justifyContent;
      const expectFirstGridCell = (element: HTMLElement) => {
        expect(view.getComputedStyle(element).gridArea).toMatch(/^1\s*\/\s*1(?:\s*\/|$)/);
      };
      const expectStandardLineRhythm = (element: HTMLElement) => {
        expect(view.getComputedStyle(element).justifyContent).toBe(standardJustification);
      };

      expect(view.getComputedStyle(card).alignItems).toBe('stretch');
      expect(faces).toHaveLength(2);
      faces.forEach((face) => {
        const terminal = face.querySelector<HTMLElement>('.execution-terminal')!;
        const terminalBody = terminal.querySelector<HTMLElement>('.terminal-body')!;
        const sizeReserve = terminalBody.querySelector<HTMLElement>('[data-feed-size-reserve]')!;
        const feed = terminalBody.querySelector<HTMLElement>('[data-feed-events]')!;
        expect(view.getComputedStyle(face).display).toBe('flex');
        expect(view.getComputedStyle(terminal).display).toBe('flex');
        expect(view.getComputedStyle(terminal).flexGrow).toBe('1');
        const terminalBodyStyle = view.getComputedStyle(terminalBody);
        expect(terminalBodyStyle.display).toBe('grid');
        expect(terminalBodyStyle.flexGrow).toBe('1');
        expect(terminalBodyStyle.minHeight).toBe('0');
        expect(terminalBodyStyle.gridTemplateRows).toBe('minmax(0, 1fr)');
        expect(terminalBodyStyle.overflow).toBe('hidden');
        expect(view.getComputedStyle(sizeReserve).display).toBe('grid');
        expect(view.getComputedStyle(sizeReserve).visibility).toBe('hidden');
        expectFirstGridCell(sizeReserve);
        const sizeWindows = Array.from(
          sizeReserve.querySelectorAll<HTMLElement>('[data-feed-size-window]'),
        );
        expect(sizeWindows.length).toBeGreaterThan(1);
        sizeWindows.forEach((window) => {
          expectFirstGridCell(window);
          expectStandardLineRhythm(window);
        });
        expect(view.getComputedStyle(sizeWindows[0]).display).toBe(prepared ? 'flex' : 'none');
        expect(view.getComputedStyle(sizeWindows.at(-1)!).display).toBe(prepared ? 'none' : 'flex');
        expectFirstGridCell(feed);
        expectStandardLineRhythm(feed);
        expect(view.getComputedStyle(feed).contain).toContain('size');
        expect(view.getComputedStyle(feed).overflow).toBe('hidden');
        expect(view.getComputedStyle(feed.querySelector<HTMLElement>('.t-line')!).flexShrink).toBe('0');
      });
    }
  });

  it('composes two shared Transcript simulations with full eight-row viewports', () => {
    const reel = body.querySelector('#execution [data-execution-reel]')!;
    const faces = reel.querySelectorAll('[data-execution-face]');
    expect(faces).toHaveLength(2);
    expect(faces[0].getAttribute('data-execution-face')).toBe('software');
    expect(faces[1].getAttribute('data-execution-face')).toBe('infrastructure');

    const runs = [EXECUTION.software, EXECUTION.infrastructure];
    faces.forEach((face, index) => {
      const terminal = face.querySelector('.terminal.execution-terminal[data-proof]')!;
      const feed = terminal.querySelector<HTMLElement>('[data-roll][data-feed-events]')!;
      expect(terminal).not.toBeNull();
      const expectedVariant = index === 0 ? 'software' : 'infrastructure';
      expect(terminal.classList.contains(`execution-terminal--${expectedVariant}`)).toBe(true);
      expect(runs[index].context.length).toBeGreaterThanOrEqual(8);
      expect(runs[index].events.length).toBeGreaterThan(0);
      expect(feed.querySelectorAll(':scope > .t-line')).toHaveLength(8);
      expect(JSON.parse(feed.dataset.feedContext!)).toEqual(runs[index].context);
      expect(JSON.parse(feed.dataset.feedEvents!)).toEqual(runs[index].events);
      expect(face.querySelectorAll('[data-feed-accessible-line]')).toHaveLength(
        runs[index].context.length + runs[index].events.length,
      );
    });
  });

  it('renders execution and operations without preview badges', () => {
    expect(body.querySelector('#execution [data-private-preview]')).toBeNull();
    expect(body.querySelector('#operations [data-private-preview]')).toBeNull();
  });
});

describe('browser IDE continuity band (REQ-LANDING-007)', () => {
  it('places the browser IDE in Workspace on the shared terminal frame', () => {
    expect(body.querySelector('#workspace #ide figcaption')?.textContent).toContain('VS Code');
    expect(body.querySelector('#ide .terminal.code-editor')).not.toBeNull();
  });

  it('drives the integrated terminal on the shared reel (data-ft-loop seeded on the first beat)', () => {
    const editor = body.querySelector('#ide .terminal.code-editor')!;
    expect(JSON.parse(editor.getAttribute('data-ft-loop')!)).toEqual(IDE.stream);
    expect(editor.querySelector('.ce-term .ft-typed[data-ft-typed]')?.textContent).toBe(IDE.stream[0]);
    expect(editor.querySelector('.terminal-foot.ce-status')).not.toBeNull();
  });
});
