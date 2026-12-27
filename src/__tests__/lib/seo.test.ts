import { describe, it, expect } from 'vitest';
import { buildRobotsTxt, buildSitemapXml, buildLlmsTxt, CANONICAL_ORIGIN } from '../../lib/seo';

describe('SEO discoverability documents (REQ-LANDING-003)', () => {
  describe('buildRobotsTxt', () => {
    // REQ-LANDING-008 AC3
    it('advertises the marketing surface + sitemap while excluding private routes', () => {
      const robots = buildRobotsTxt(true);
      expect(robots).toContain('User-agent: *');
      expect(robots).toContain('Allow: /');
      expect(robots).toContain(`Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`);
      // The private surfaces stay out of the index even on a public deployment.
      expect(robots).toContain('Disallow: /app/');
      expect(robots).toContain('Disallow: /api/');
      expect(robots).toContain('Disallow: /setup');
      // Login stays crawlable so its noindex response directive can be observed.
      expect(robots).not.toContain('Disallow: /login');
    });

    it('disallows all crawling and omits the sitemap in private mode', () => {
      const robots = buildRobotsTxt(false);
      expect(robots).toBe('User-agent: *\nDisallow: /\n');
      expect(robots).not.toContain('Sitemap:');
      expect(robots).not.toContain('Allow:');
    });
  });

  // REQ-LANDING-008 AC1
  describe('buildSitemapXml', () => {
    it('requests hourly recrawling for the homepage only', () => {
      const entries = buildSitemapXml().match(/<url>[\s\S]*?<\/url>/g) ?? [];
      const hourly = entries.filter(entry => entry.includes('<changefreq>hourly</changefreq>'));
      expect(hourly).toHaveLength(1);
      expect(hourly[0]).toContain(`<loc>${CANONICAL_ORIGIN}/</loc>`);
      const privacy = entries.find(entry => entry.includes(`<loc>${CANONICAL_ORIGIN}/landing/privacy/</loc>`));
      expect(privacy).toBeDefined();
      expect(privacy).not.toContain('<changefreq>');
    });

    it('is a valid urlset listing the indexable routes at the canonical origin', () => {
      const xml = buildSitemapXml();
      expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
      expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
      expect(xml.match(/<loc>/g)).toHaveLength(2);
      expect(xml).toContain(`<loc>${CANONICAL_ORIGIN}/</loc>`);
      expect(xml).toContain(`<loc>${CANONICAL_ORIGIN}/landing/privacy/</loc>`);
      // The noindex login page must never appear in the sitemap.
      expect(xml).not.toContain('/login');
    });
  });

  describe('buildLlmsTxt', () => {
    it('links buyer questions and machine resources', () => {
      const links = Array.from(buildLlmsTxt().matchAll(/\]\((https:[^)]+)\)/g), match => match[1]);
      for (const path of ['/#security', '/#operations', '/#evaluation', '/#workspace', '/#cost', '/#faq',
        '/#delivery', '/#try', '/#enterprise', '/#docs', '/#inference-mesh',
        '/#overview', '/#deployment', '/#egress', '/#handover', '/#governance', '/#portals', '/#pricing', '/#inference', '/#patching',
        '/sitemap.xml', '/index.md', '/landing/privacy/index.md', '/llms-full.txt']) {
        expect(links).toContain(CANONICAL_ORIGIN + path);
      }
      expect(links).not.toContain(`${CANONICAL_ORIGIN}/login`);
    });

    it('follows the llms.txt convention: H1 title, a summary blockquote, and linked sections', () => {
      const llms = buildLlmsTxt();
      expect(llms.startsWith('# Codeflare')).toBe(true);
      expect(llms).toMatch(/\n> .+/); // a summary blockquote exists (llms.txt convention), without pinning its copy
      expect(llms).toContain(`(${CANONICAL_ORIGIN}/)`);
      expect(llms).toContain('https://github.com/nikolanovoselec/codeflare');
      expect(llms).toContain('## Contact');
    });

    it('contains no em-dash or en-dash (the landing copy tripwire applies to served prose)', () => {
      expect(buildLlmsTxt()).not.toMatch(/[–—]/);
    });
  });
});
