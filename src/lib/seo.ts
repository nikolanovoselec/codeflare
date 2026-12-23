/**
 * Discoverability documents for the public marketing surface: robots.txt,
 * sitemap.xml, and llms.txt, served at the deployment root by the Worker
 * (src/index.ts) and gated on the public landing being active (SaaS or
 * onboarding mode). Default and enterprise deployments are private apps, so
 * their robots.txt disallows all crawling and they expose no sitemap or llms
 * manifest. Pure string builders so the content is unit-testable; the Worker
 * only wires them to routes and sets the content types.
 */

/**
 * The canonical public origin for the marketing site. Matches the hardcoded
 * canonical in the landing BaseLayout (REQ-LANDING-003) so the sitemap URLs and
 * the indexable host never disagree, even when the page is served from another
 * domain (an integration host should not advertise itself as canonical).
 */
export const CANONICAL_ORIGIN = 'https://codeflare.ch';

/**
 * Indexable marketing routes. The login page is intentionally noindex (it
 * carries auth ?status / ?error params), so it is omitted. Privacy is served
 * from the landing asset path, matching its own canonical.
 */
export const SITEMAP_PATHS = ['/', '/landing/privacy/'];

/** robots.txt body. Public mode allows crawling of the marketing surface (but
 *  not the app, API, auth, or setup paths) and points at the sitemap;
 *  private mode disallows everything. */
export function buildRobotsTxt(publicMode: boolean): string {
  if (!publicMode) {
    return 'User-agent: *\nDisallow: /\n';
  }
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /app/',
    'Disallow: /api/',
    'Disallow: /auth/',
    'Disallow: /setup',
    '',
    `Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`,
    '',
  ].join('\n');
}

/** sitemap.xml body listing the indexable marketing routes at the canonical origin. */
export function buildSitemapXml(): string {
  const urls = SITEMAP_PATHS.map((p) => `  <url><loc>${CANONICAL_ORIGIN}${p}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** llms.txt body (llmstxt.org convention): an H1 title, a one-paragraph summary
 *  blockquote, context, then linked sections, so an LLM can ground itself on
 *  what Codeflare is and where to look without crawling the rendered page. */
export function buildLlmsTxt(): string {
  return `# Codeflare

> Codeflare is the agentic engineering engine: governed engineering agents that build, test, review, and operate inside your own estate. It is not a coding assistant. The engineer specifies, steers, and judges; the agents do everything else, subject to your identity, policy, and delivery controls.

## Product
- [Codeflare](${CANONICAL_ORIGIN}/): Governed AI agents for software delivery and infrastructure operations in your own estate.
- [Browser workspace](${CANONICAL_ORIGIN}/#workspace): Follow an agent in chat or a terminal and edit files in the browser.
- [Enterprise deployment](${CANONICAL_ORIGIN}/#faq): Where code lives, supported coding agents, identity providers and model routing.
- [Zero Trust](${CANONICAL_ORIGIN}/#security): Isolated sessions and managed credentials on supported routes.
- [Infrastructure operations](${CANONICAL_ORIGIN}/#operations): Approve plans and target hosts for server, firewall and workload changes.
- [Spec-driven delivery](${CANONICAL_ORIGIN}/#delivery): From human intent through review and release approval.
- [Independent evaluation](${CANONICAL_ORIGIN}/#evaluation): How the optional Validator checks a sample of work against the original task.
- [Cost attribution](${CANONICAL_ORIGIN}/#cost): Trace spend by user, team, agent and route.
- [Privacy](${CANONICAL_ORIGIN}/landing/privacy/): Contact form handling and hosting.

## Machine resources
- [Product Markdown](${CANONICAL_ORIGIN}/index.md): Product overview and enterprise questions.
- [Privacy Markdown](${CANONICAL_ORIGIN}/landing/privacy/index.md): Privacy policy.
- [Full text](${CANONICAL_ORIGIN}/llms-full.txt): Both public pages with source links.
- [Sitemap](${CANONICAL_ORIGIN}/sitemap.xml): Canonical HTML pages.

## Source
- [Codeflare on GitHub](https://github.com/nikolanovoselec/codeflare): Public repository. This landing page is itself a Codeflare-governed requirement (REQ-LANDING-001).

## Contact
- [Request a demo](${CANONICAL_ORIGIN}/#contact): Enterprise deployment starts with a conversation; the engine deploys into your own estate where your IdP and access policies are configured.
`;
}
