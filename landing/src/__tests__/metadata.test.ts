/**
 * External-metadata contract tests for the landing page (REQ-LANDING-003).
 *
 * BaseLayout.astro carries the canonical SEO / social / structured-data metadata
 * for the enterprise positioning. These tests render the home page through the
 * Astro Container API and parse the FULL rendered document (head included) via
 * documentDom, then assert the metadata CONTRACT: which tags exist, their fixed
 * contract values (og:type, og:site_name, twitter:card, JSON-LD @type), and that
 * copy-bearing tags carry non-empty content (without pinning the prose itself).
 *
 * Each test fails if the corresponding tags are removed from BaseLayout's <head>.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import IndexPage from '../pages/index.astro';
import PrivacyPage from '../pages/privacy.astro';
import { publicDocuments } from '../../scripts/discovery.mjs';
import { FAQ_ITEMS, HERO, HOSTED, OPERATIONS, SECURITY, TENANCY } from '../content/site';
import { documentDom } from './_helpers/dom';

let doc: Document;

beforeAll(async () => {
  const container = await AstroContainer.create();
  const html = await container.renderToString(IndexPage);
  doc = documentDom(html);
});

describe('REQ-LANDING-003: external metadata (SEO, social, structured data)', () => {
  it('connects canonical pages to their Markdown and software identities', async () => {
    const container = await AstroContainer.create();
    const privacy = documentDom(await container.renderToString(PrivacyPage));
    for (const [page, path] of [[doc, '/'], [privacy, '/landing/privacy/']] as const) {
      const url = `https://codeflare.ch${path}`;
      expect(page.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '').not.toMatch(/noindex/i);
      expect(page.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
      expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(url);
      expect(page.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(url);
      expect(page.querySelector('link[rel="alternate"][type="text/markdown"]')?.getAttribute('href')).toBe(`${url}index.md`);
      const graph = JSON.parse(page.querySelector('script[type="application/ld+json"]')!.textContent!)['@graph'];
      const webPage = graph.find((item: Record<string, string>) => item['@type'] === 'WebPage');
      expect(webPage).toMatchObject({ '@id': `${url}#webpage`, url, name: page.title, description: page.querySelector('meta[name="description"]')!.getAttribute('content') });
      if (page === doc) {
        const software = graph.find((item: Record<string, string>) => item['@type'] === 'SoftwareApplication');
        expect(software['@id']).toBe(`${url}#software`);
        expect(webPage.mainEntity['@id']).toBe(software['@id']);
        expect(software.featureList).toEqual(expect.arrayContaining([SECURITY.lead, OPERATIONS.lead]));
      } else expect(webPage.mainEntity).toBeUndefined();
    }
  });

  it('discloses Cloudflare Web Analytics in the privacy page and public reading formats', async () => {
    const container = await AstroContainer.create();
    const policy = await container.renderToString(PrivacyPage);
    const files = publicDocuments(await container.renderToString(IndexPage), policy);
    const article = documentDom(policy).querySelector('main article')!.textContent!;
    for (const text of [article, files['landing/privacy/index.md'], files['llms-full.txt']]) {
      expect(text).toContain('Cloudflare Web Analytics');
      expect(text).toMatch(/page views/i);
      expect(text).toMatch(/layout shifts/i);
      expect(text).not.toMatch(/runs no analytics/i);
    }
  });

  it('publishes the two canonical sources without the application or demo controls', async () => {
    const container = await AstroContainer.create();
    const files = publicDocuments(await container.renderToString(IndexPage), await container.renderToString(PrivacyPage));
    const home = files['index.md'];
    const privacy = files['landing/privacy/index.md'];
    expect(home).toContain('[Source](https://codeflare.ch/)');
    expect(home).toContain(HERO.definition);
    expect(home).toContain(OPERATIONS.lead);
    expect(home).toContain(HOSTED.answer);
    expect(home).toContain(TENANCY.lead);
    expect(home).toContain('https://github.com/nikolanovoselec/codeflare/releases');
    for (const id of ['workspace', 'delivery', 'evaluation', 'operations', 'security', 'cost', 'try', 'enterprise', 'docs', 'inference-mesh']) {
      expect(home.split('\n').filter(line => line.startsWith('##') && line.endsWith(`](https://codeflare.ch/#${id})`))).toHaveLength(1);
    }
    expect(home).not.toMatch(/\]\(https:\/\/codeflare\.ch\/(login|app|auth)\b|Patch OpenSSH on the approved hosts|ROTATEPHONE/);
    expect(home).toContain(`[${HERO.primaryCta.label}](https://codeflare.ch/${HERO.primaryCta.href})`);
    for (const item of FAQ_ITEMS) {
      expect(home).toContain(item.question);
      expect(home).toContain(item.answer);
    }
    expect(privacy).toContain('[Source](https://codeflare.ch/landing/privacy/)');
    expect(privacy).toContain('as an email to the Codeflare team');
    expect(privacy).toContain('Submissions are not stored by this site');
    expect(files['llms-full.txt']).toBe(`${home}\n${privacy}`);
    expect(files['llms-full.txt']).not.toMatch(/ROTATEPHONE|<script|\/landing\/login|\/app\//);
  });

  it('preserves editorial lists, links and table cells once without hidden or interactive content', () => {
    const page = (path: string, content: string) => `<html><head><title>Public</title>
      <link rel="canonical" href="https://codeflare.ch${path}"><meta name="description" content="Intro"></head>
      <body><main>${content}</main></body></html>`;
    const home = publicDocuments(page('/', `
      <ol><li><p>First step</p></li><li>Next <a href="#docs">resource</a></li></ol>
      <ul><li>Standalone item</li></ul>
      <table><tr><th>Plan</th><th>Owner</th></tr><tr><td>A|B</td><td><p>Platform team</p></td></tr></table>
      <p hidden>Excluded</p><form><p>Excluded</p></form><div class="terminal"><p>Excluded</p></div>`),
      page('/landing/privacy/', '<p>Privacy</p>'))['index.md'];
    expect(home).toContain('1. First step\n2. Next [resource](https://codeflare.ch/#docs)');
    expect(home).toContain('- Standalone item');
    expect(home).toContain('| Plan | Owner |\n| --- | --- |\n| A\\|B | Platform team |');
    for (const phrase of ['First step', 'resource', 'Platform team']) expect(home.split(phrase)).toHaveLength(2);
    expect(home).not.toContain('Excluded');
  });

  it('REQ-LANDING-003 AC1: emits the Open Graph meta tags with their contract values', () => {
    // Fixed-value OG tags (contract, not copy).
    const ogType = doc.querySelector('meta[property="og:type"]');
    expect(ogType, 'og:type meta exists').not.toBeNull();
    expect(ogType!.getAttribute('content')).toBe('website');

    const ogSiteName = doc.querySelector('meta[property="og:site_name"]');
    expect(ogSiteName, 'og:site_name meta exists').not.toBeNull();
    expect(ogSiteName!.getAttribute('content')).toBe('Codeflare');

    const ogImage = doc.querySelector('meta[property="og:image"]');
    expect(ogImage, 'og:image meta exists').not.toBeNull();
    expect(ogImage!.getAttribute('content')).toBe('https://codeflare.ch/og.png');

    const ogUrl = doc.querySelector('meta[property="og:url"]');
    expect(ogUrl, 'og:url meta exists').not.toBeNull();
    expect(ogUrl!.getAttribute('content')).toBe('https://codeflare.ch/');

    for (const [property, expected] of [
      ['og:image:type', 'image/png'],
      ['og:image:width', '1200'],
      ['og:image:height', '630'],
      ['og:locale', 'en_US'],
    ]) {
      const tag = doc.querySelector(`meta[property="${property}"]`);
      expect(tag, `${property} meta exists`).not.toBeNull();
      expect(tag!.getAttribute('content')).toBe(expected);
    }

    // Copy-bearing OG tags: assert presence + non-empty content, not the prose.
    for (const prop of ['og:title', 'og:description', 'og:image:alt']) {
      const tag = doc.querySelector(`meta[property="${prop}"]`);
      expect(tag, `${prop} meta exists`).not.toBeNull();
      expect((tag!.getAttribute('content') ?? '').trim().length).toBeGreaterThan(0);
    }
  });

  it('REQ-LANDING-003 AC2: emits the Twitter Card meta tags', () => {
    const card = doc.querySelector('meta[name="twitter:card"]');
    expect(card, 'twitter:card meta exists').not.toBeNull();
    expect(card!.getAttribute('content')).toBe('summary_large_image');

    const image = doc.querySelector('meta[name="twitter:image"]');
    expect(image, 'twitter:image meta exists').not.toBeNull();
    expect(image!.getAttribute('content')).toBe('https://codeflare.ch/og.png');

    // Copy-bearing Twitter tags: presence + non-empty content only.
    for (const name of ['twitter:title', 'twitter:description', 'twitter:image:alt']) {
      const tag = doc.querySelector(`meta[name="${name}"]`);
      expect(tag, `${name} meta exists`).not.toBeNull();
      expect((tag!.getAttribute('content') ?? '').trim().length).toBeGreaterThan(0);
    }
  });

  it('REQ-LANDING-003 AC3: emits a canonical link with a non-empty href', () => {
    const canonical = doc.querySelector('link[rel="canonical"]');
    expect(canonical, 'canonical link exists').not.toBeNull();
    const href = canonical!.getAttribute('href') ?? '';
    expect(href.trim().length).toBeGreaterThan(0);
    expect(href).toBe('https://codeflare.ch/');
  });

  it('REQ-LANDING-003 AC4: emits a meta description with non-empty content', () => {
    const desc = doc.querySelector('meta[name="description"]');
    expect(desc, 'meta description exists').not.toBeNull();
    const summary = 'Codeflare is the agentic engineering engine for software delivery and infrastructure operations. Try the hosted demo or deploy Enterprise in your Cloudflare account.';
    for (const selector of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) {
      expect(doc.querySelector(selector)?.getAttribute('content')).toBe(summary);
    }
    const data = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!);
    const graph = data['@graph'] as Array<Record<string, unknown>>;
    expect(graph.find(node => node['@type'] === 'Organization')?.description).toBe(
      'The agentic engineering engine: governed engineering agents that build, test, review, and operate inside your own estate.',
    );
    expect(graph.find(node => node['@type'] === 'SoftwareApplication')?.description).toBe(
      'Codeflare is the agentic engineering engine for software delivery and infrastructure operations. Try the hosted demo or deploy Enterprise in your Cloudflare account.',
    );
  });

  it('REQ-LANDING-003 AC5: emits a JSON-LD block that parses to a schema.org @graph', () => {
    const script = doc.querySelector('script[type="application/ld+json"]');
    expect(script, 'JSON-LD script exists').not.toBeNull();

    const parsed = JSON.parse(script!.textContent ?? '');
    expect(parsed).toBeTypeOf('object');
    expect(parsed).not.toBeNull();
    expect(parsed['@context']).toBe('https://schema.org');

    expect(Array.isArray(parsed['@graph'])).toBe(true);
    const graph = parsed['@graph'] as Array<Record<string, unknown>>;
    const types = graph.map((node) => node['@type']);
    expect(types).toContain('Organization');
    expect(types).toContain('WebSite');
    expect(types).toContain('SoftwareApplication');

    const organization = graph.find((node) => node['@type'] === 'Organization');
    expect(organization?.name).toBe('Codeflare');
    expect(organization?.['@id']).toBe('https://codeflare.ch/#organization');
    expect(organization?.logo).toBe('https://codeflare.ch/icon-512.png');
    expect(organization?.sameAs).toEqual(['https://github.com/nikolanovoselec/codeflare']);

    const application = graph.find((node) => node['@type'] === 'SoftwareApplication');
    expect(application?.publisher).toEqual({ '@id': 'https://codeflare.ch/#organization' });
  });

  it('REQ-LANDING-003 AC7: emits theme-color meta and an apple-touch-icon link', () => {
    const themeColor = doc.querySelector('meta[name="theme-color"]');
    expect(themeColor, 'theme-color meta exists').not.toBeNull();
    expect(themeColor!.getAttribute('content')).toBe('#0a0a0c');

    const appleIcon = doc.querySelector('link[rel="apple-touch-icon"]');
    expect(appleIcon, 'apple-touch-icon link exists').not.toBeNull();
    expect((appleIcon!.getAttribute('href') ?? '').trim().length).toBeGreaterThan(0);
  });
});
