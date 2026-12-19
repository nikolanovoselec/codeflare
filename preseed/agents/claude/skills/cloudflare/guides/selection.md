## Quick Decision Trees

### "I need feature flags"

```
Need feature flags?
└─ Feature toggles, targeting rules, percentage rollouts → flagship/
   ├─ Evaluate in Workers → Flagship binding (env.FLAGS)
   ├─ Evaluate in Node.js / browser → OpenFeature SDK (@cloudflare/flagship)
   └─ Manage flags via API → Flagship REST API
```

### "I need to run code"

```
Need to run code?
├─ Serverless functions at the edge → workers/
├─ New static site, SPA, or full-stack app → workers/ + static-assets/
├─ Maintain an existing Pages deployment → pages/ (preserve unless migration requested)
├─ Git-triggered Worker builds → Workers Builds (see live routes below)
├─ Stateful coordination/real-time → durable-objects/
├─ Long-running multi-step jobs → workflows/
├─ Run containers → containers/
├─ Isolated runtime-loaded/generated code → dynamic-workers/ (check egress/bindings/limits)
├─ Agent shell, filesystem, or Linux tools → sandbox/ (inspect existing SDK line first)
├─ Multi-tenant (customers deploy code) → workers-for-platforms/
├─ Customer domains, TLS, and origin routing → Cloudflare for SaaS (see live routes below)
├─ Scheduled tasks (cron) → cron-triggers/
├─ Lightweight edge logic (modify HTTP) → snippets/
├─ Process Worker execution events (logs/observability) → tail-workers/
└─ Optimize latency to backend infrastructure → smart-placement/
```

### "I need to store data"

```
Need storage?
├─ Key-value (config, sessions, cache) → kv/
├─ Relational SQL → d1/ (SQLite) or hyperdrive/ (existing Postgres/MySQL)
├─ Object/file storage (S3-compatible) → r2/
├─ Versioned file trees (repos, build outputs, checkpoints) → artifacts/ (confirm beta access)
├─ Message queue (async processing) → queues/
├─ Vector embeddings (AI/semantic search) → vectorize/
├─ Strongly-consistent per-entity state → durable-objects/ (DO storage)
├─ Secrets management → secrets-store/
├─ Streaming ETL to R2 → basin-pipelines/ (formerly Pipelines)
├─ Managed Apache Iceberg catalog on R2 → basin-catalog/ (formerly R2 Data Catalog)
├─ Serverless SQL analytics over Iceberg tables → basin-sql/ (formerly R2 SQL)
├─ Durable event log with independent readers → k2/
├─ Application response caching → Workers Cache (see live routes below)
└─ Persistent cache (long-term retention) → cache-reserve/
```

### "I need AI/ML"

```
Need AI?
├─ Run inference (LLMs, embeddings, images) → workers-ai/
├─ Vector database for RAG/search → vectorize/
├─ Build stateful AI agents → agents-sdk/
├─ Gateway for any AI provider (caching, routing) → ai-gateway/
└─ Managed search/answers over your content (RAG) → ai-search/
```

### "I need networking/connectivity"

```
Need networking?
├─ Expose local service to internet → tunnel/
├─ TCP/UDP proxy (non-HTTP) → spectrum/
├─ WebRTC TURN server → turn/
├─ Private network connectivity → network-interconnect/
├─ Worker access to private services → workers-vpc/
├─ Domain records/resolution → dns/
├─ HTTPS/certificates → ssl/
├─ Origin health checks/failover → load-balancing/
├─ Optimize routing → argo-smart-routing/
├─ Optimize latency to backend (not user) → smart-placement/
└─ Real-time video/audio → realtimekit/ or realtime-sfu/
```

### "I need security"

```
Need security?
├─ Web Application Firewall → waf/
├─ DDoS protection → ddos/
├─ Bot detection/management → bot-management/
├─ API protection → api-shield/
├─ CAPTCHA alternative → turnstile/ (validate tokens server-side)
├─ Identity-based internal app access → Cloudflare Access (see live routes below)
├─ Admission control during traffic spikes → waiting-room/
└─ Credential leak detection → waf/ (managed ruleset)
```

### "I need media/content"

```
Need media?
├─ Image optimization/transformation → images/
├─ Video streaming/encoding → stream/
├─ Browser automation/screenshots/rendered extraction → browser-rendering/ (Browser Run)
└─ Third-party script management → zaraz/
```

### "I need analytics/metrics data"

```
Need analytics?
├─ Query across all Cloudflare products (HTTP, Workers, DNS, etc.) → graphql-api/
├─ Custom high-cardinality metrics from Workers → analytics-engine/
├─ Client-side (RUM) performance data → web-analytics/
├─ Workers Logs and real-time debugging → observability/
├─ SQL over Iceberg data lake (logs, events) → basin-sql/ (+ basin-pipelines/, basin-catalog/)
└─ Raw logs (Logpush to external tools) → Cloudflare docs
```

### "I need infrastructure-as-code"

```
Need IaC? → pulumi/ (Pulumi), terraform/ (Terraform), or api/ (REST API)
```

### Additional live-doc routes

These are live documentation links, not bundled references. Use the [product directory](https://developers.cloudflare.com/directory/index.md) for needs not listed; recommend only products that meet a concrete requirement and confirm current availability, limits, and pricing.

| Need | Live docs / deciding guidance |
|------|------------------------------|
| New websites/apps | [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/index.md); preserve existing Pages deployments |
| Next.js on Workers | [Current Next.js guide](https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/index.md); upstream recommends vinext for new projects, not incidental migration of existing apps |
| Customer code / customer domains | [Workers for Platforms](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/index.md) / [Cloudflare for SaaS](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/index.md) |
| Worker-to-backend latency | [Workers placement](https://developers.cloudflare.com/workers/configuration/placement/index.md): explicit region hints or traffic-based Smart Placement |
| Application caching | [Workers Cache](https://developers.cloudflare.com/workers/cache/index.md); check [patterns](https://developers.cloudflare.com/workers/cache/examples/index.md) and [limitations](https://developers.cloudflare.com/workers/cache/limitations/index.md) before choosing Cache API or KV instead |
| Internal app access | [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/index.md); preserve authentication and authorization boundaries |
| Build / preview / release | [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/index.md), [Previews](https://developers.cloudflare.com/workers/previews/index.md), [versions and deployments](https://developers.cloudflare.com/workers/versions-and-deployments/index.md); check resource sharing/isolation, and remember rollback does not restore connected data |
| Send / forward / process email | [Email Service](https://developers.cloudflare.com/email-service/index.md), [routing](https://developers.cloudflare.com/email-service/get-started/route-emails/index.md), [email handler](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/index.md) |

Browser Run is the current product name for Browser Rendering; the `browser-rendering/` doc slug below is retained, as in upstream's reference route. This rename is not an instruction to change Codeflare's browser backend. For Sandbox, preserve the existing stable/preview SDK line; consult live migration guidance only when migration is requested.
