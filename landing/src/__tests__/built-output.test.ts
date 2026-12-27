import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { documentDom } from './_helpers/dom';
import { LOGIN } from '../content/site';
import { buildLlmsTxt, buildSitemapXml } from '../../../src/lib/seo';

const output = fileURLToPath(new URL('../../../web-ui/dist/landing/', import.meta.url));

// Intentional generated-artifact contract: the actual static site remains
// readable without JavaScript and its externally served assets are complete.
describe('REQ-LANDING-016: dependency remediation preserves built static pages', () => {
  it.each(['index.html', 'login/index.html', 'privacy/index.html'])('REQ-LANDING-016: %s retains server-rendered content and complete self-hosted assets', (page) => {
    const document = documentDom(readFileSync(resolve(output, page), 'utf8'));
    expect(document.title.trim().length).toBeGreaterThan(0);
    expect(document.querySelectorAll('link[rel="stylesheet"][href]').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('link[rel="preload"][as="font"][href]').length).toBeGreaterThan(0);
    const analyticsBeacon = 'https://static.cloudflareinsights.com/beacon.min.js';
    if (page !== 'privacy/index.html') {
      expect(Array.from(document.querySelectorAll('script[src]'))
        .some(script => script.getAttribute('src') !== analyticsBeacon)).toBe(true);
    }
    const assets = Array.from(document.querySelectorAll('script[src], link[rel="stylesheet"][href], link[rel="preload"][as="font"][href]'));
    for (const asset of assets) {
      const href = asset.getAttribute('src') ?? asset.getAttribute('href');
      const url = new URL(href!, 'https://codeflare.ch');
      // BaseLayout's optional analytics beacon is not an application bundle.
      if (asset.tagName === 'SCRIPT' && href === analyticsBeacon) continue;
      expect(url.origin).toBe('https://codeflare.ch');
      expect(url.pathname.startsWith('/landing/_astro/')).toBe(true);
      expect(statSync(resolve(output, decodeURIComponent(url.pathname.slice('/landing/'.length)))).size).toBeGreaterThan(0);
    }
    document.querySelectorAll('script, style').forEach(node => node.remove());
    const main = document.querySelector('main');
    expect(main).not.toBeNull();
    expect(main!.textContent!.trim().length).toBeGreaterThan(0);
    expect(main!.querySelector('h1')).not.toBeNull();
    if (page === 'index.html') {
      // Public navigation/form and native trust-logo artifact contracts.
      expect(main!.querySelector('#contact form')).not.toBeNull();
      const markdown = readFileSync(resolve(output, '../index.md'), 'utf8');
      const privacy = readFileSync(resolve(output, 'privacy/index.md'), 'utf8');
      expect(readFileSync(resolve(output, '../llms-full.txt'), 'utf8')).toBe(`${markdown}\n${privacy}`);
      for (const id of ['enterprise', 'try', 'docs', 'inference-mesh', 'delivery', 'security', 'operations', 'evaluation', 'workspace']) {
        expect(main!.querySelectorAll(`#${id}`)).toHaveLength(1);
        expect(markdown).toContain(`](https://codeflare.ch/#${id})`);
      }
      expect(markdown).not.toMatch(/ROTATEPHONE|<script|\/app\/|\/auth\/|\/landing\/login/);
      const logos = Array.from(main!.querySelectorAll('img[src]'))
        .map(image => new URL(image.getAttribute('src')!, 'https://codeflare.ch'))
        .filter(url => url.pathname.startsWith('/landing/customers/'));
      expect(logos.length).toBeGreaterThan(0);
      for (const url of logos) {
        expect(statSync(resolve(output, decodeURIComponent(url.pathname.slice('/landing/'.length)))).size).toBeGreaterThan(0);
      }
    } else if (page === 'login/index.html') {
      expect(Array.from(main!.querySelectorAll('a[href]')).some(link => link.getAttribute('href') === LOGIN.github.href)).toBe(true);
      expect(main!.querySelector('p')).not.toBeNull();
    } else {
      expect(main!.querySelector('article h2')).not.toBeNull();
      expect(main!.querySelector('article p')).not.toBeNull();
    }
  });
});

describe('Public reference surfaces', () => {
  const built = (path: string) => readFileSync(resolve(output, path), 'utf8');
  const text = (element: Element) => element.textContent!.replace(/\s+/g, ' ').trim();

  it('resolves agent guide fragments against the two canonical HTML documents', () => {
    const canonical = 'https://codeflare.ch/';
    const home = documentDom(built('index.html'));
    const privacy = documentDom(built('privacy/index.html'));
    const urls = [home, privacy].map(page => page.querySelector('link[rel="canonical"]')!.getAttribute('href'));
    expect(urls).toEqual([canonical, `${canonical}landing/privacy/`]);
    expect(Array.from(buildSitemapXml().matchAll(/<loc>([^<]+)<\/loc>/g), match => match[1])).toEqual(urls);
    for (const [, href] of buildLlmsTxt().matchAll(/\]\((https:[^)]+)\)/g)) {
      const url = new URL(href);
      if (!url.hash || url.host !== 'codeflare.ch') continue;
      const fragment = url.hash;
      url.hash = '';
      expect(urls).toContain(url.href);
      const page = url.href === canonical ? home : privacy;
      expect(page.querySelectorAll(fragment), href).toHaveLength(1);
    }
  });

  it('selects only the public reference on each generated page', () => {
    const home = documentDom(built('index.html'));
    const privacy = documentDom(built('privacy/index.html'));
    const article = 'main > article.prose';
    expect(home.querySelector(article)).toBeNull();
    expect(privacy.querySelector('#faq')).toBeNull();
    for (const [page, selector] of [[home, '#faq'], [privacy, article]] as const) {
      const matches = page.querySelectorAll(selector);
      expect(matches).toHaveLength(1);
      const reference = matches[0];
      expect(reference.closest('[hidden], [aria-hidden="true"]')).toBeNull();
      expect(reference.querySelector('header, footer, nav, form, button, script, style, dialog, .terminal, .shot, [hidden], [aria-hidden="true"]')).toBeNull();
      expect(text(reference)).not.toMatch(/@context|Open Codeflare|Send message|ROTATEPHONE|Patch OpenSSH|SEC-4821|Push all local changes|GPU-03/);
    }
    const faq = home.querySelector('#faq')!;
    const editorial = Array.from(faq.querySelectorAll('.kicker, h2, details > summary, details > p'), text);
    expect(text(faq).replace(/\s/g, '')).toBe(editorial.join('').replace(/\s/g, ''));
    const policy = privacy.querySelector(article)!;
    expect(text(policy)).toMatch(/Cloudflare Web Analytics.*page views.*load.*layout shifts/);
    expect(text(policy)).toMatch(/IP address.*email.*not stored.*retained.*Turnstile/);
    const markdown = built('privacy/index.md');
    for (const paragraph of policy.querySelectorAll('p')) {
      expect(markdown.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')).toContain(text(paragraph));
    }
  });

  it('answers product and access questions within the selected FAQ', () => {
    const faq = documentDom(built('index.html')).querySelector('#faq')!;
    function answer(id: string, ...facts: RegExp[]) {
      const row = faq.querySelector(`#${id}`)!.closest('details')!;
      for (const fact of facts) expect(text(row), id).toMatch(fact);
    }
    answer('overview', /coding assistant/i, /agentic engineering engine.*software delivery.*infrastructure engineering.*operations/i,
      /review.*CI.*human approval/i, /authorized hosts/i);
    answer('try', /hosted demo disables.*Zero Trust/i, /GitHub.*approved.*same account/i, /session.*\/login.*supported.*subscription or API key/i);
    answer('providers', /OpenAI.*subscription.*API key/i, /agent.*plan/i, /\/login/);
    expect(text(faq.querySelector('#providers')!)).toMatch(/OpenAI.*subscription.*API key/i);
    answer('deployment', /AWS.*Azure.*No/, /Enterprise.*your own Cloudflare account.*identity.*access/i, /license.*private deployment repository/i);
    answer('handover', /switch.*Vibe Mode.*Code Mode/i, /supported Enterprise.*Pi.*Classic Terminal.*saved conversation.*handover/i, /VS Code.*same workspace files.*not.*chat/i);
    answer('context-history', /existing repository.*\/sdd init.*requirements/i, /memory.*enabled.*decisions.*sessions/i);
    answer('adlc', /agentic delivery lifecycle.*intent.*specification.*tests/i, /optional Validator.*sample/i,
      /independent review.*CI.*same revision/i, /branch protections.*human.*release.*verif/i);
    answer('patching', /infrastructure operations/i, /approv.*plan.*not.*access.*hosts.*authoriz/i,
      /patch.*canary.*batches/i, /health checks.*rescan.*ticket/i, /rollback.*escalat/i);
    answer('governance', /Zero Trust.*AI agents/i, /Enterprise.*identity.*entitlements/i, /isolated container.*reach/i,
      /supported routes.*managed credentials.*outside/i);
    answer('egress', /optional Strict Gateway Egress.*supported web traffic.*off by default.*exceptions/i);
    answer('portals', /MCP Portal.*hosted demo.*No/i, /Enterprise.*administrator.*owner.*authoriz.*policy/i);
    answer('inference', /inspect.*hosted demo/i, /directly.*provider.*without.*Enterprise.*inspection/i,
      /supported.*AI Gateway.*manage/i, /failover.*configured.*available fallback/i);
    answer('mesh', /Inference Mesh.*optional/i, /hosted provider.*private.*GPU.*CPU/i);
    answer('storage', /Enterprise.*R2.*model routes.*tools/i);
    answer('analytics', /Cloudflare Web Analytics.*page views.*load.*layout shifts/i, /IP address.*email.*not stored.*retain/i);
    answer('pricing', /Enterprise license.*quote/i, /separate.*infrastructure.*inference.*usage.*configuration.*rates/i, /ledger.*example/i);
    expect(text(faq.querySelector('#deployment')!)).toMatch(/Cloudflare account.*not.*AWS.*Azure/i);
    expect(text(faq)).not.toMatch(/per seat|\$\d|runs no analytics/i);
    answer('docs', /examples.*not.*benchmarks.*customer deployments/i);
    const repo = 'https://github.com/nikolanovoselec/codeflare';
    for (const href of [repo, `${repo}/releases`]) expect(faq.querySelector(`#docs a[href="${href}"]`)).not.toBeNull();
    expect(faq.querySelector('#docs a[href^="https://www.cloudflare.com/connect/"]')).not.toBeNull();
    expect(faq.querySelector('#analytics a[href="/landing/privacy/"]')).not.toBeNull();
    expect(faq.querySelector('#pricing a[href="#contact"]')).not.toBeNull();
  });

  it('preserves every visible answer in linked Markdown', () => {
    const home = documentDom(built('index.html'));
    const markdown = built('../index.md');
    const origin = 'https://codeflare.ch/';
    const questions = home.querySelectorAll('#faq details');
    expect(questions.length).toBeGreaterThan(0);
    for (const row of questions) {
      const name = text(row.querySelector('summary')!);
      const answer = row.querySelector('p[id]')!;
      const url = `${origin}#${answer.id}`;
      expect(home.querySelectorAll(`#${answer.id}`)).toHaveLength(1);
      const linked = answer.cloneNode(true) as Element;
      for (const link of linked.querySelectorAll('a[href]')) {
        const href = link.getAttribute('href')!;
        if (href.startsWith('#')) expect(home.querySelectorAll(href)).toHaveLength(1);
        link.textContent = `[${text(link)}](${new URL(href, origin).href})`;
      }
      expect(markdown.split(`### [${name}](${url})\n\n${text(linked)}\n`)).toHaveLength(2);
    }
  });
});
