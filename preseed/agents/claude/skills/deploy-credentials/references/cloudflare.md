## What you can do with CLOUDFLARE_API_TOKEN

Use the configured credential and the appropriate account purpose from the entry for authorized Wrangler operations. Variable presence is not proof of permission; provider/account restrictions still apply:

**Deploy:**
Use the existing required workflow when the project deploys through CI. The examples below assume the project's pinned Wrangler is already installed and direct deployment is both authorized and permitted for the exact target. A blocked local build belongs in approved CI. Do not install an unpinned CLI or change invocation to bypass a guard. For a build-free static Workers site, see Ship's approved [direct deployment recovery](../../ship/references/wrangler-templates.md#direct-deployment-recovery).

A fresh clone may lack `node_modules/.bin/wrangler`. Check the package manifest, lockfile and deployment workflow. Restore the pinned tool with the project's locked install step in approved CI (for example, `npm ci` for an npm lockfile). Do not assume a global Wrangler or run a blocked local install.

If install policy skips `workerd` postinstall, that warning alone need not block an assets-only deploy with a working pinned Wrangler. Do not enable scripts to silence it. If the operation needs a missing binary, use the approved CI or recovery route.

Verify the approved HTTPS hostname and intended content. A sandbox `502 EGRESS_FETCH_FAILED` on `workers.dev` can reflect an egress failure, not a failed deploy. If the approved hostname itself is unreachable, report live verification as unconfirmed rather than substituting another hostname.

- `./node_modules/.bin/wrangler deploy` (deploy Worker to Cloudflare)
- `./node_modules/.bin/wrangler pages deploy <dir>` (deploy Pages project)

**D1 databases:**
- `./node_modules/.bin/wrangler d1 create <name>` (create database, returns database_id for wrangler.toml)
- `./node_modules/.bin/wrangler d1 execute <name> --remote --file=schema.sql` (apply schema)
- `./node_modules/.bin/wrangler d1 execute <name> --remote --command="SELECT * FROM ..."` (run queries)

**R2 storage:**
- `./node_modules/.bin/wrangler r2 bucket create <name>` (create bucket)
- `./node_modules/.bin/wrangler r2 bucket list` (list existing buckets)

**KV namespaces:**
- `./node_modules/.bin/wrangler kv namespace create <name>` (create namespace, returns id for wrangler.toml)
- `./node_modules/.bin/wrangler kv namespace list` (list existing namespaces)
- `./node_modules/.bin/wrangler kv key put --namespace-id=<id> <key> <value>` (set a key)

**Secrets:**
- `printf '%s' "$SECRET" | ./node_modules/.bin/wrangler secret put <name>` (set Worker secret)
- `./node_modules/.bin/wrangler secret list` (list secret names)

**Other:**
- `./node_modules/.bin/wrangler tail` (live-tail Worker logs)
