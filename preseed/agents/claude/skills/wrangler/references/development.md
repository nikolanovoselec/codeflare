## Local Development

Before starting, check [version-specific remote effects](compatibility.md), especially Artifacts and Analytics Engine. Do not start a development server in a restricted environment.

### Start Dev Server

```bash
# Default mode: check binding-specific remote effects first
wrangler dev

# With specific environment
wrangler dev --env staging

# Force local-only (disable remote bindings)
wrangler dev --local

# Remote mode - runs on Cloudflare edge (legacy)
wrangler dev --remote

# Custom port
wrangler dev --port 8787

# Live reload for HTML changes
wrangler dev --live-reload

# Test scheduled/cron handlers
wrangler dev --test-scheduled
# Then visit: http://localhost:8787/__scheduled
```

### Remote Bindings for Local Dev

Use `remote: true` in binding config to connect to real resources while running locally:

```jsonc
{
  "r2_buckets": [
    { "binding": "BUCKET", "bucket_name": "my-bucket", "remote": true }
  ],
  "ai": { "binding": "AI", "remote": true },
  "vectorize": [
    { "binding": "INDEX", "index_name": "my-index", "remote": true }
  ]
}
```

Check whether AI, Vectorize, Browser Rendering, mTLS or Images require remote access. Use real bindings only when explicitly authorized.

### Local Secrets

Use an ignored `.dev.vars` for authorized local development secrets, never committed config. Example values only:

```
API_KEY=local-dev-key
DATABASE_URL=postgres://localhost:5432/dev
```

---

## Testing

### Version-Aware Testing with Vitest

Start with the repository's installed Vitest and `@cloudflare/vitest-pool-workers` versions and existing configuration. Configuration exports, pool options, runtime imports and isolation guarantees vary by integration version; do not apply `defineWorkersConfig`/`poolOptions` as a universal setup or migrate an existing suite merely to add a test.

Retrieve the current [Vitest integration documentation](https://developers.cloudflare.com/workers/testing/vitest-integration/) and follow its setup, migration, test-API and isolation guidance for the installed version. Use the repository's approved CI/test route; this reference does not authorize installs, local servers or broad test runs.

### Test Scheduled Events

```bash
# Enable in dev
wrangler dev --test-scheduled

# Trigger via HTTP
curl http://localhost:8787/__scheduled
```

---
