# Wrangler Configuration & Worker Templates

Always replace `my-project` with the actual project name (lowercase, hyphenated — use the repo name or directory name). Replace `YYYY-MM-01` with the first of the current month (e.g., `2026-04-01` if it is April 2026).

## Workers with TypeScript

```toml
name = "my-project"
main = "src/index.ts"
compatibility_date = "YYYY-MM-01"
```

## Workers with JavaScript

```toml
name = "my-project"
main = "src/index.js"
compatibility_date = "YYYY-MM-01"
```

## Static Site (Workers Assets)

For static HTML/CSS/JS projects. Always use a dedicated directory like `./public` — never use `./` as it would expose `wrangler.toml`, `package.json`, and other config files as public assets.

```toml
name = "my-project"
compatibility_date = "YYYY-MM-01"

[assets]
directory = "./public"
```

If HTML files are in the project root, move them to a `public/` directory before deploying. Ensure `index.html` and every referenced local asset are inside it. Don't add a Worker entry point for a purely static site.

## Direct deployment recovery

1. Keep the approved product, account, project, hostname and audience. Check the actual upload and binding, not just list access. A CLI guard, rejected bearer header, and write denial are different failures. Follow `deploy-credentials`: use the bearer form supported by the current managed transport. If it rejects a generic placeholder, check whether this session supports direct requests with its configured `CLOUDFLARE_API_TOKEN` before calling authentication unavailable. Where native tools don't cover the operation, use `mcp-portals` to discover a managed operation and inspect its schema. Never print, replace or extract credentials, or bypass a local guard.
2. For a static Workers site when Wrangler cannot run, use Cloudflare's [Workers Assets direct upload](https://developers.cloudflare.com/workers/static-assets/direct-upload/) if the approved transport supports it. Make the manifest from the dedicated public directory, start an upload session for the exact Worker, send the requested file bodies, then finalize the release with the upload-completion token as documented. Never expose that temporary token or send local files to an arbitrary service. For projects that need a build, use the verified artifact from approved CI or tooling; don't deploy source or a hand-written substitute for an unbuilt app.
3. For a Worker with code, use the existing release artifact and the documented module upload format; the `main_module` must match the uploaded module part exactly. Never assume a portal that lists scripts accepts multipart uploads. If a write result is uncertain, read the exact script/version or domain binding before any retry. Never replay blindly or create a second service because a response was lost.
4. After confirming the intended release, ensure the approved [Workers Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) points to that Worker. Check for conflicts again before attaching and never enable takeover. Verify the binding and serve the expected page and asset at that hostname. Keep an existing Pages site on Pages; do not substitute a preview URL or switch hosting products to get a success.

## Workers with KV Binding

```toml
name = "my-project"
main = "src/index.ts"
compatibility_date = "YYYY-MM-01"

[[kv_namespaces]]
binding = "MY_KV"
id = "create-via-wrangler-kv-namespace-create"
```

If the project needs KV and provisioning is authorized, create the namespace in the verified management account:
```bash
npx -y wrangler kv namespace create MY_KV
```
Capture the namespace `id` from the output and replace the placeholder in wrangler.toml.

## Workers with R2 Bucket

```toml
name = "my-project"
main = "src/index.ts"
compatibility_date = "YYYY-MM-01"

[[r2_buckets]]
binding = "MY_BUCKET"
bucket_name = "my-bucket"
```

If the project needs R2 and provisioning is authorized, create the bucket in the verified management account:
```bash
npx -y wrangler r2 bucket create my-bucket
```

## Workers with D1 Database

```toml
name = "my-project"
main = "src/index.ts"
compatibility_date = "YYYY-MM-01"

[[d1_databases]]
binding = "DB"
database_name = "my-database"
database_id = "create-via-wrangler-d1-create"
```

If the project needs D1 and provisioning is authorized, create the database in the verified management account:
```bash
npx -y wrangler d1 create my-database
```
Capture the `database_id` from the output and replace the placeholder in wrangler.toml.

## Workers with Durable Objects

```toml
name = "my-project"
main = "src/index.ts"
compatibility_date = "YYYY-MM-01"

[[durable_objects.bindings]]
name = "MY_DO"
class_name = "MyDurableObject"

[[migrations]]
tag = "v1"
new_classes = ["MyDurableObject"]
```

## Minimal Worker Entry Point (TypeScript)

```typescript
interface Env {}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return new Response("Hello World!");
  },
};
```

## Minimal Worker Entry Point (JavaScript)

```javascript
export default {
  async fetch(request, env, ctx) {
    return new Response("Hello World!");
  },
};
```

## Environment Variables

Non-sensitive config goes in `[vars]`:

```toml
[vars]
ENVIRONMENT = "production"
```

Sensitive values go in GitHub Secrets and are accessed via `wrangler-action`. For Workers-specific secrets, use interactive mode (never echo values):

```bash
npx -y wrangler secret put SECRET_NAME
```
