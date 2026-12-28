# Observability

Fetch https://developers.cloudflare.com/agents/api-reference/observability/ for complete documentation.

Agents emit structured events via Node.js `diagnostics_channel`. Subscribe in development or forward via Tail Workers in production.

## Agents 0.37: review OTLP before upgrading

Without `tracing`, the SDK does not discover an OTLP binding or send to it. Keep tracing off unless export is authorized. With `tracing: { exporter }`, **PiHarness and `piTracing()` switch from metadata only to content on by default**. For authorized metadata-only export, use `tracing: { exporter: env.OTLP, content: false }` or `piTracing({ exporter: env.OTLP, content: false })`. Review existing switches: `storeMessages` and `storeTools` alone do not exclude system instructions, tool definitions or error text. Never send private payloads to diagnose a migration.

Workers custom spans no longer populate the dashboard’s Agents view. That view requires account agent tracing and an explicit OTLP binding. With AI SDK v6/v7 use `wrapAISDK(ai, { tracing })`; in a plain Worker create `tracing` with `otlpTracing()` from `agents/observability` and schedule `ctx.waitUntil(tracing.flush())`. Agents flush automatically. Update Think queries to `invoke_agent` with `chat` and `execute_tool` children instead of the former startup, submission and turn spans. See the [versioned migration notes](https://github.com/cloudflare/agents/blob/agents%400.37.0/docs/agents/migration-to-otlp-tracing.md).

## Subscribe to Events

Pass the short key to the SDK; `agents:` is part of the underlying diagnostics channel name, not the `subscribe` argument.

```typescript
import { subscribe } from "agents/observability";

subscribe("rpc", (event) => {
  console.log(`RPC call: ${event.payload.method}`);
});

subscribe("state", (event) => {
  console.log(`State event: ${event.type}`);
});
```

## Available Channels

| Channel | Events |
|---------|--------|
| `agents:state` | State changes |
| `agents:rpc` | `@callable` invocations |
| `agents:message` | WebSocket messages |
| `agents:schedule` | Schedule triggers |
| `agents:lifecycle` | Connect, disconnect, destroy |
| `agents:workflow` | Workflow progress, completion, errors |
| `agents:mcp` | MCP server connections, tool calls |
| `agents:email` | Email received |

## Per-Agent Override

```typescript
export class MyAgent extends Agent<Env, State> {
  observability = undefined; // disable for this agent
}
```

## Production: Tail Workers

In production, events appear as `diagnosticsChannelEvents` on the Tail Worker `event` object. Attach a Tail Worker to your agent's Worker to forward events to your observability platform.
