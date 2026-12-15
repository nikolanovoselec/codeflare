---
name: mcp-portal-discovery
description: Discover approved portal catalogues through the native MCP adapter and search live Code Mode definitions with explicit partial coverage.
disable-model-invocation: true
---

# Discover portal tools

First follow [connect/bootstrap](../mcp-portal-connect/SKILL.md). Never choose a portal by its name. A missing connection means incomplete catalogue coverage.

## Two discovery layers

1. Native `mcp` searches its cached registered-server catalogues. Use its live `search` schema to find the actual originating portal's Code Mode search/execute tools, then `describe` the exact returned name. Search-activated deferred tools may also be discovered and activated through `capability`. Names and collision handling belong to the adapter; never guess or truncate them.
2. The portal search tool searches the **remote inner catalogue**. Its upstream methods are not separate Pi tools; repeatedly searching `capability` for an inner method cannot discover them.

Optional tools reset between Pi turns. If a wrapper disappears or returns “Tool not found”, check its registration with `capability` and activate the exact name again (`capability({name: "<registered wrapper>"})`). If it is still missing, revisit bootstrap and catalogue coverage. If an **inner** name fails, check that portal’s live catalogue instead. Never retry an uncertain write just because a wrapper was reactivated.

Through the native `mcp` proxy, use `{"tool":"<exact returned wrapper>","args":{"code":"<schema-valid code>"}}` for a wrapper accepting `code`. A directly activated wrapper receives only the inner `args` object.

Read each discovered wrapper's **live JSON input schema first**. If it exposes `code: string`, a JSON call can look like this (adapt the schema, not just the name):

```json
{"code":"async () => { const tools = await codemode.tools(); return tools.filter(t => /workers|cloudflare/i.test(t.name)).map(t => t.name); }"}
```

## Which code runs where?

| Scope | Available here |
|---|---|
| Portal **search** wrapper | `await codemode.tools()` lists definitions. Project names first, then read the matching descriptions and input/output schemas. This API is search-only. |
| Portal **execute** wrapper | `await codemode[actualName](args)` invokes a discovered method, for example `await codemode.cloudflare_execute({ code, account_id })`. There is no generic `codemode.execute(name, args)`. Use the proxy methods, not outer `fetch`, guessed headers or `env` bindings. |
| Inner method accepting code | Only that method’s declared globals apply. For example, `cloudflare_execute` supplies `cloudflare.request` and resolves `accountId` here. Its `fetch` is restricted to the Cloudflare API. `typeof cloudflare === 'undefined'` in the outer wrapper is normal. |

For these Code Mode wrappers and Cloudflare’s inner `code`, supply **one async arrow-function expression per code string**: `async () => { const n = 1; return n; }`. Bare statements such as `const n = 1; return n;` are rejected. The inner function does not capture outer variables. Follow the live schema for other methods; do not assume they accept code or use an Agents SDK API. See the [worked example](../mcp-portal-execution/SKILL.md#worked-example-verify-a-worker-without-changing-it).

## Catalogue coverage

Search independent connected catalogues in parallel where useful, but keep every result labelled with its originating portal ID, exact endpoint/configuration, search/execute wrapper and current schema. A schema from portal A is not executable through portal B. Do not conclude “no tool available” unless every approved portal has been searched successfully; otherwise report precisely the missing coverage.

An unavailable Code Mode wrapper may mean the portal is not configured for Code Mode, not that no upstream tools exist. Administration supports `?codemode=search_and_execute`; changing an endpoint requires a fresh matching grant. Ask the administrator rather than inventing a proxy.

## Authorization context

Definitions can expose writes without granting permission to perform them. The GitHub upstream registration uses the full `https://api.githubcopilot.com/mcp/` endpoint (not `/readonly`) and **Require user auth ON**. The owner's upstream grant and current-user approval still govern writes. Preserve any portal-issued downstream authorization URL and its portal context; never switch to a shared service/admin identity. Real downstream OAuth acceptance remains a hosted check, not a discovery claim.

Next: [execution](../mcp-portal-execution/SKILL.md).
