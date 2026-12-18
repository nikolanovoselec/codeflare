---
name: wrangler
description: Cloudflare Wrangler CLI — deploy/dev/manage Workers, KV, R2, D1, Vectorize, Queues, Workflows, Containers, Secrets. Load before running wrangler commands. Retrieval-first.
---

# Wrangler CLI

Your knowledge of Wrangler CLI flags, config fields, and subcommands may be outdated. **Prefer retrieval over pre-training** for any Wrangler task.

## Retrieval Sources

Fetch the **latest** information before writing or reviewing Wrangler commands and config. Do not rely on baked-in knowledge for CLI flags, config fields, or binding shapes.

| Source | How to retrieve | Use for |
|--------|----------------|---------|
| Wrangler docs | `https://developers.cloudflare.com/workers/wrangler/` | CLI commands, flags, config reference |
| Wrangler config schema | `node_modules/wrangler/config-schema.json` | Config fields, binding shapes, allowed values |
| Cloudflare docs | Search tool or `https://developers.cloudflare.com/workers/` | API reference, compatibility dates/flags |

## Before using the CLI

Use the repository-pinned Wrangler 4.x path for every `wrangler` example. Verify `--version` there. If missing, check the lockfile and required CI path; never install locally or fetch a substitute. Use `deploy-credentials` for account and access checks. For platform details or direct API access consult `cloudflare`. Reuse completed checks. Test the intended operation, not token validity. Respect local execution restrictions; build, dev-server and test examples apply only in permitted environments.

Confirm account, environment, resource and remote effects. No implicit provisioning, deletion, secret changes or deployment. Use `ship` before publication. Stop on unclear authority or an uncertain write; verify actual state before retrying. Never pass secret values in arguments or logs.

## Read only the requested operations

- [Create or configure, bindings and types](references/configuration.md) · [Development and testing](references/development.md)
- [Workers and Pages delivery, secrets, versions and rollback](references/deployment.md) · [Secrets Store](references/secrets.md)
- [KV](references/kv.md) · [R2](references/r2.md) · [D1](references/d1.md) · [Vectorize, Hyperdrive and Workers AI](references/data.md)
- [Queues, Workflows and Pipelines](references/events.md) · [Containers and images](references/containers.md)
- [Live logs and troubleshooting](references/diagnostics.md). Historical events belong to `cloudflare`.
- [Version-specific changes](references/compatibility.md) before upgrading, changing auth profiles or headers, using secrets files or testing remote bindings. Check the actual pin; local development can still write production data. `--force` never supplies authorization.

For mixed requests, verify each prerequisite before the dependent operation. Return the target, sanitized result and unresolved gaps.
