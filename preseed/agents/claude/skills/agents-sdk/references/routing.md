# Routing

Fetch https://developers.cloudflare.com/agents/api-reference/routing/ for complete documentation.

## Default URL Pattern

`/agents/{kebab-class-name}/{instance-name}`

```typescript
import { routeAgentRequest } from "agents";

export default {
  fetch: async (req, env) =>
    (await routeAgentRequest(req, env)) ?? new Response("Not found", { status: 404 })
};
```

| Class | URL |
|-------|-----|
| `Counter` | `/agents/counter/user-123` |
| `ChatRoom` | `/agents/chat-room/lobby` |
| `MyAgent` | `/agents/my-agent/default` |

Subpaths after the instance name (e.g. `/agents/my-agent/default/api/data`) route to `onRequest`.

## Custom Routing with `getAgentByName`

```typescript
import { getAgentByName, routeAgentRequest } from "agents";

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      const agent = await getAgentByName(env.MyAgent, "singleton");
      return agent.fetch(req);
    }
    return (await routeAgentRequest(req, env)) ?? new Response("Not found", { status: 404 });
  }
};
```

`getAgentByName` is asynchronous. In Agents 0.25+, native async RPC initialization requires named objects; raw `newUniqueId`/`idFromString` objects fail their first async RPC. Use the established named-object path rather than changing an existing object's identity implicitly.

## Options

```typescript
routeAgentRequest(req, env, {
  cors: true,
  prefix: "api/agents",
  locationHint: "enam",
  jurisdiction: "eu",
  props: { userId: "123" },
  onBeforeConnect: async (req) => { /* auth check */ },
  onBeforeRequest: async (req) => { /* auth check */ }
});
```

`props` are delivered to `onStart(props)` on first access.

## Client Side

```tsx
useAgent({
  agent: "MyAgent",
  name: "instance-1",
  host: "https://my-worker.workers.dev",
  prefix: "api/agents",
  path: "/custom-subpath"
});
```

[Agents 0.35.1 and later](https://github.com/cloudflare/agents/releases/tag/agents%400.35.1) return `null` for empty path segments before the instance name. Use matching prefixes without surrounding slashes. If specifying the full instance route via `basePath`, omit its leading slash for compatibility with older clients.

## Common Mistakes

- Class name `MyAgent` becomes kebab `my-agent` in URLs — match exactly
- "Namespace not found" error = the `class_name` in wrangler doesn't match your exported class
- If `sendIdentityOnConnect: false`, the `ready` promise on the client may never resolve — use state sync instead
