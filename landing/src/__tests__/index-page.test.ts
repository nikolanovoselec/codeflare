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
import { resolve } from 'node:path';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import IndexPage from '../pages/index.astro';
import PrivacyPage from '../pages/privacy.astro';
import { dom, decodeEntities, documentDom } from './_helpers/dom';
import { enhanceProofViews } from '../scripts/proof-views';
import { APP_LINKS } from '../config';
import { DESIGN_READY_SCRIPT } from '../../../src/lib/design-ready';
import {
  BROWSER,
  COST,
  DOGFOOD,
  EGRESS,
  FAQ_ITEMS,
  HERO,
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
  'operations',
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
  'try',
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
  it.each([320, 390, 760, 850, 851, 1440])('matches primary terminal text to the hero at %ipx', width => {
    const page = dom(html);
    const doc = page.ownerDocument;
    const view = doc.defaultView!;
    Object.defineProperty(view, 'innerWidth', { configurable: true, value: width });
    // Load the cascade in page order without fetching font files in Happy DOM.
    for (const file of ['tokens', 'global', 'onboarding']) {
      const style = doc.createElement('style');
      style.textContent = readFileSync(resolve(process.cwd(), `src/styles/${file}.css`), 'utf8')
        .replace(/^@import[^;]+;\s*$/gm, '');
      doc.head.append(style);
    }
    const terminals = page.querySelectorAll('.terminal');
    expect(terminals).toHaveLength(14);
    for (const terminal of terminals) {
      const content = terminal.querySelectorAll(
        '.t-line, .ft-typed, .gate-actor, .gate-text, .gate-echo, .board-lane strong, .lane-note, '
        + '.orch-details strong, [data-orch-activity], .orch-task, .ledger-row span, .total-value',
      );
      expect(content.length).toBeGreaterThan(0);
      for (const item of content) {
        const computed = view.getComputedStyle(item);
        expect(computed.fontFamily.split(',')[0].trim().replace(/['"]/g, '')).toBe('JetBrains Mono Variable');
        expect(['14px', '0.875rem']).toContain(computed.fontSize);
      }
      for (const label of terminal.querySelectorAll('.terminal-title, .orch-meta, .lane-result')) {
        expect(['11.52px', '0.72rem']).toContain(view.getComputedStyle(label).fontSize);
      }
      for (const detail of terminal.querySelectorAll('.terminal-foot, .gate-state, .ledger-head, .total-label')) {
        expect(['10.4px', '0.65rem']).toContain(view.getComputedStyle(detail).fontSize);
      }
    }
  });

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

  it('links hosted access, enterprise ownership and public resources without JavaScript', () => {
    for (const id of ['try', 'enterprise', 'docs']) {
      expect(body.querySelectorAll(`#${id}`)).toHaveLength(1);
      expect(body.querySelector(`#${id} :is(h2,h3)`)?.textContent?.trim()).toBeTruthy();
      expect(body.querySelector(`a[href="#${id}"]`)).not.toBeNull();
    }
    expect(body.querySelector('#try a[href="/login"]')).not.toBeNull();
    expect(body.querySelector('#try')?.textContent).toMatch(/GitHub[\s\S]*\/login[\s\S]*API key/);
    expect(body.querySelector('#enterprise')?.textContent).toContain('Cloudflare account');
    for (const destination of ['#security', '#cost', '#contact']) {
      expect(body.querySelector(`#enterprise a[href="${destination}"]`)).not.toBeNull();
    }
    expect(body.querySelector('#docs a[href$="/releases"]')).not.toBeNull();
    expect(body.querySelector('#docs a[href*="codeflare-private"]')).toBeNull();
  });

  it('renders two folded substations (tenancy and runs-everywhere)', () => {
    expect(body.querySelectorAll('.section-head.substation')).toHaveLength(2);
    for (const sub of Array.from(body.querySelectorAll('.section-head.substation'))) {
      expect(sub.querySelector('h3')).not.toBeNull();
      expect(sub.querySelector('h2')).toBeNull();
    }
  });

  it('renders the full set of terminals, each armed for the proof reveal', () => {
    expect(body.querySelectorAll('.terminal[data-proof]')).toHaveLength(14);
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

  it('fits both hero transcripts and every rotating command in the same mobile row budget', () => {
    const terminals = Array.from(body.querySelectorAll('.hero-terminal .terminal'));
    const rows = terminals.map(term => term.querySelectorAll('.t-line:not(:last-child)'));
    expect(rows[0].length).toBe(rows[1].length);
    // At 320px the inner transcript fits 28 full 14px mono cells. Reserve
    // two cells for the command prompt and one more for the typing caret.
    for (const lines of rows) {
      for (const line of lines) {
        const prompt = line.classList.contains('t-cmd') ? 2 : 0;
        expect(line.textContent!.length + prompt).toBeLessThanOrEqual(28);
      }
    }
    for (const term of terminals) {
      for (const command of JSON.parse(term.getAttribute('data-ft-loop')!)) {
        expect(command.length + 3).toBeLessThanOrEqual(28);
      }
    }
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
    expect(proofs).toHaveLength(3); // operations + legacy + context web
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

  it('switches Pipeline in place by keyboard and pointer', () => {
    const root = dom(html);
    const win = root.ownerDocument.defaultView!;
    const panel = (id: string) => root.querySelector<HTMLElement>('#' + id)!;
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`button[aria-controls="${id}"]`)!;
    for (const id of ['review-results', 'orchestration']) {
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
  });

  it('introduces tenancy between the ledger and its three cost categories', () => {
    const cost = body.querySelector('#cost')!;
    const headings = Array.from(cost.querySelectorAll('h2, h3'), heading => heading.textContent?.trim());
    expect(headings.slice(1)).toEqual(['Deployed in your own estate.', 'Environment', 'Inference', 'Agent tools']);
    expect(cost.querySelector('.ledger ~ .substation h3')).not.toBeNull();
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

describe('grids, platform, nav, social proof, faq', () => {
  it('keeps the cost and runs-everywhere grids without repeating operations', () => {
    expect(body.querySelectorAll('.feature-grid--2')).toHaveLength(0);
    expect(body.querySelectorAll('.feature-grid--3')).toHaveLength(2);
  });

  it('keeps the Platform session and browser content without listing agent names', () => {
    const platform = body.querySelector('#platform')!;
    expect(platform.querySelector('.terminal')).not.toBeNull();
    expect(platform.querySelector('h3')?.textContent?.trim()).toBe(BROWSER.title);
    expect(platform.querySelector('[aria-label="Supported agents"]')).toBeNull();
    const labels = Array.from(platform.querySelectorAll('span'), span => span.textContent?.trim());
    for (const name of ['claude-code', 'codex', 'copilot', 'pi', 'antigravity', 'opencode']) {
      expect(labels).not.toContain(name);
    }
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

  it('links the Vibeit mark to its site from In good company', () => {
    const link = body.querySelector('.trusted-logos a[href="https://vibeit.now/"]');
    expect(link?.querySelector('img')?.getAttribute('alt')).toBe('Vibeit');
    expect(link?.getAttribute('aria-label')).toContain('Vibeit');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toContain('noopener');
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
      'Inference latency audit',
      'Codeflare Inference Mesh',
      'Model: codeflare-mesh',
      '✓ Zero Trust agent connected',
      '✓ Node agent reachable',
      '✻ vLLM serving Qwen4-35B-A3B',
      '✓ Back on warm node gpu-01',
      'Why was this turn faster?',
      '✻ Reasoning enabled',
      '✓ Cached prefix reused',
    ]);
    const metrics = terminal.querySelector('.terminal-foot')!.textContent;
    expect(metrics).not.toContain('Demo');
    expect(metrics).toContain('First token: 1.7 s');
    expect(metrics).toMatch(/\d+ tokens\/s/);
  });
});

describe('Infrastructure Operations (REQ-LANDING-010)', () => {
  it('shows one infrastructure example between Memory and Security and keeps web reading in Context', () => {
    const children = Array.from(body.querySelector('main')!.children);
    expect(children[0].querySelector('.hero-copy')).not.toBeNull();
    expect(children.slice(1, 7).map(child => child.id)).toEqual([
      'workspace', 'delivery', 'evaluation', 'memory', 'operations', 'security',
    ]);
    expect(body.querySelectorAll('#operations .terminal')).toHaveLength(1);
    expect(body.querySelector('#operations .kicker')?.textContent).toBe('Infrastructure Operations');
    expect(body.querySelectorAll('#context .terminal')).toHaveLength(1);
    expect(body.querySelector('#context')?.textContent).toContain('12 kB clean markdown');
    expect(body.textContent).not.toContain('From reading pages to driving them.');
    expect(body.textContent).not.toContain('codeflare · software delivery');
  });

  it('shows the approved scope and verifies the fleet after canaries', () => {
    const run = body.querySelector('#operations')!;
    expect(run.querySelector('.lead')?.textContent).toMatch(/approve.*hosts.*Zero Trust/i);
    expect(run.textContent).toMatch(/rollback|roll back/i);
    for (const target of ['security', 'delivery']) expect(run.querySelector(`a[href="#${target}"]`)).not.toBeNull();
    const rows = Array.from(run.querySelectorAll('.t-line'), row => row.textContent);
    expect(rows).toEqual([
      'Patch OpenSSH on the approved hosts.', '✻ 31 affected hosts · 3 canaries',
      '✓ Canaries healthy · SSH verified', '✓ 7 batches complete · 31/31 healthy',
      '✓ Rescan complete · 0 exposed hosts',
    ]);
    expect(run.querySelector('.terminal-foot')?.textContent).toContain('SEC-4821 closed');
  });
});

describe('VS Code gallery (REQ-LANDING-007)', () => {
  it('links the captioned VS Code photograph to its full-size image without JavaScript', () => {
    const editor = body.querySelector('#workspace #ide')!;
    expect(editor.querySelector('figcaption')?.textContent).toContain('VS Code');
    const link = editor.querySelector<HTMLAnchorElement>('a[aria-label*="VS Code"]')!;
    const image = link.querySelector('img')!;
    expect(image.alt).toContain('VS Code');
    expect(link.href).toBe(image.src);
  });
});
