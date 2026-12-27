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
  const urls = SITEMAP_PATHS.map((path) => {
    // Without a freshness hint, AI Search revisits the homepage only once a day.
    const frequency = path === '/' ? '<changefreq>hourly</changefreq>' : '';
    return `  <url><loc>${CANONICAL_ORIGIN}${path}</loc>${frequency}</url>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** llms.txt body (llmstxt.org convention): an H1 title, a one-paragraph summary
 *  blockquote, context, then linked sections, so an LLM can ground itself on
 *  what Codeflare is and where to look without crawling the rendered page. */
export function buildLlmsTxt(): string {
  return `# Codeflare

> Codeflare is the agentic engineering engine for software delivery and infrastructure operations. Try the hosted demo or deploy Enterprise in your Cloudflare account.

## Product
- [Codeflare](${CANONICAL_ORIGIN}/): [How it differs from a coding assistant](${CANONICAL_ORIGIN}/#overview), from reviewed software delivery to authorized infrastructure operations.
- [Hosted evaluation](${CANONICAL_ORIGIN}/#try): Sign in with the approved GitHub account. Run /login in a session to connect a supported provider subscription or API key. Enterprise controls that require your Zero Trust configuration are disabled here.
- [Enterprise deployment](${CANONICAL_ORIGIN}/#enterprise): [Where Codeflare runs](${CANONICAL_ORIGIN}/#deployment), licensing and customer-managed access policies.
- [Workspace](${CANONICAL_ORIGIN}/#workspace): [Handover](${CANONICAL_ORIGIN}/#handover) between Vibe Mode and Code Mode shares the conversation in supported Enterprise Pi Classic Terminal sessions. VS Code opens the same files.
- [Agentic delivery lifecycle](${CANONICAL_ORIGIN}/#delivery): From intent through independent review, CI and human release approval to verification.
- [Independent evaluation](${CANONICAL_ORIGIN}/#evaluation): How the optional Validator checks a sample of work against the original task.
- [Infrastructure operations](${CANONICAL_ORIGIN}/#operations): Authorize hosts separately from plan approval. See [canary testing and rollback](${CANONICAL_ORIGIN}/#patching).
- [Zero Trust](${CANONICAL_ORIGIN}/#security): [Governance](${CANONICAL_ORIGIN}/#governance), managed credentials, [optional egress controls](${CANONICAL_ORIGIN}/#egress) and [Enterprise MCP Portal access](${CANONICAL_ORIGIN}/#portals).
- [Cost attribution](${CANONICAL_ORIGIN}/#cost): Infrastructure, tools and inference costs illustrated by one pull request.
- [Inference Mesh](${CANONICAL_ORIGIN}/#inference-mesh): Route selected work to open models on your own GPUs and CPUs.
- [Technical resources](${CANONICAL_ORIGIN}/#docs): Public documentation, architecture, release notes and the Cloudflare Connect talk.
- [FAQ](${CANONICAL_ORIGIN}/#faq): [Hosted and Enterprise inference privacy](${CANONICAL_ORIGIN}/#inference), storage and [license pricing](${CANONICAL_ORIGIN}/#pricing).
- [Privacy](${CANONICAL_ORIGIN}/landing/privacy/): Cloudflare Web Analytics, contact form handling and hosting.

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
