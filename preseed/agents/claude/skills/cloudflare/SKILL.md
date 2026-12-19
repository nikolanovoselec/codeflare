---
name: cloudflare
description: "Cloudflare platform reference — Workers, Pages, KV/D1/R2, AI/Vectorize/Agents SDK, networking, WAF/DDoS, Terraform/Pulumi. Implementation reference (retrieval-first), NOT the new-project entry point: for a preference-less \"build me X\" request start with the `cloudflare-stack` playbook, and to ship/deploy use the `ship` skill. Use this for Cloudflare platform/API details while building or reviewing."
---

# Cloudflare Platform Skill

Already know the product? Go straight to its live documentation. Otherwise use [product selection](guides/selection.md) to choose, or the [product index](guides/products.md) to find a missing slug. For Worker logs, read [past events vs live tail](guides/logs.md) before querying. Use `wrangler` for CLI operations.

> **Retrieval-first build:** the per-product `references/<product>/` paths in the guides are **doc slugs, not bundled files** — this skill ships the decision trees, not an offline doc mirror. For any `references/<product>/` entry, fetch the live docs with an available reader at `https://developers.cloudflare.com/<product>/` (the authoritative, always-current source).

Your knowledge of Cloudflare APIs, types, limits, and pricing may be outdated. **Prefer retrieval over pre-training** — fetch the live docs before citing specifics.

## Retrieval Sources

Fetch the **latest** information before citing specific numbers, API signatures, or configuration options. Do not rely on baked-in knowledge or these reference files alone.

| Source | How to retrieve | Use for |
|--------|----------------|---------|
| Cloudflare docs | `cloudflare-docs` search tool or `https://developers.cloudflare.com/` | Limits, pricing, API reference, compatibility dates/flags |
| Workers types | `npm pack @cloudflare/workers-types` or check `node_modules` | Type signatures, binding shapes, handler types |
| Wrangler config schema | `node_modules/wrangler/config-schema.json` | Config fields, binding shapes, allowed values |
| Product changelogs | `https://developers.cloudflare.com/changelog/` | Recent changes to limits, features, deprecations |

When a reference file and the docs disagree, **trust the docs**. This is especially important for: numeric limits, pricing tiers, type signatures, and configuration options.

## CLI and access routing

Preserve the project's existing CLI and pinned versions. **Existing Codeflare Wrangler projects stay on Wrangler**; do not migrate, install another CLI, or add `cloudflare.config.ts` during unrelated work. Upstream now documents Cloudflare CLI (`cf`) for new or already-`cf` projects: consult [cf agent guidance](https://developers.cloudflare.com/cf/agents/index.md) and the [Wrangler-to-cf reference](https://developers.cloudflare.com/cf/wrangler/reference/index.md) rather than translating commands from memory. This is product guidance, not authorization to install, migrate, or deploy; keep `cloudflare-stack` and `ship` as the project/deployment entry points.

CLI guidance never overrides Codeflare's managed access. Load `deploy-credentials` for credential and account selection. For non-Enterprise Cloudflare REST calls with a configured `CLOUDFLARE_API_TOKEN`, pass its existing value (`-H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN:?not configured}"`). It may be a direct credential or the `codeflare-oauth` marker that the interceptor replaces with the owner's OAuth token. Never send literal `CF_TOKEN`: this interceptor does not recognize it. Do not print credentials or enable shell tracing. For AI Gateway, use the configured client/URL. Preserve least privilege and tenant isolation; do not search for secrets, bypass managed authentication, or infer permission for protected actions.

## Upstream provenance

Selectively adapted from Cloudflare's Apache-2.0 [platform skill at commit `1f2cd0a19588e2c6197c91dd7c71729df1fb6156`](https://github.com/cloudflare/skills/blob/1f2cd0a19588e2c6197c91dd7c71729df1fb6156/skills/cloudflare/SKILL.md). The adjacent `LICENSE` is retained. This is a Codeflare-specific live-doc router, not a verbatim upstream copy or a bundled upstream skill/reference suite; local routing, managed-access, and authorization policies remain in force.
