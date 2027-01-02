---
name: mcp-portal-execution
description: Execute discovered portal Code Mode methods safely with sequential await, independent parallel batches, compact projections and no replay of uncertain writes.
disable-model-invocation: true
---

# Execute portal workflows

For portal calls, complete [bootstrap](../mcp-portal-connect/SKILL.md) and [live discovery](../mcp-portal-discovery/SKILL.md) first. Discover the actual originating portal's execute tool and read its current JSON schema. Use the native `mcp` proxy with `tool` and `args`, or activate a verified deferred wrapper through `capability`. Every method name and argument object must come from that portal's live definitions.

## Private Code Mode transfer

When an authorized task requires passing a secret between MCP servers or endpoints, verify the source, destination, identity and permissions **before reading**. Use one Code Mode invocation that can privately call both tools. Within a single portal use its execute wrapper. Across portals or to a separate MCP server, use Pi’s `codemode` with the activated tools and each portal’s own wrapper. A portal cannot call another server merely because Pi can. For direct MCP tools only, use their live schemas; no portal setup is needed.

Read, validate and pass only the required value as data in memory. Recheck the destination before submitting. Never put the value in submitted source, transcript-visible arguments or results, logs, snapshots, files or saved state. Catch errors inside the invocation and return only a fixed status, never raw responses or exceptions. If either tool can expose the value or no private bridge exists, stop before retrieval and request private user entry. Never relay through chat. This does not authorize exporting credentials, cookies or grants.

A status-only outer return does not protect nested tool arguments or results. Check the actual wrappers and their trace or indexing behavior with harmless synthetic data before handling secrets. If plaintext could appear in a nested call, use a verified private handoff that keeps plaintext inside the approved endpoints, or stop before retrieval for private user entry.

## Single call and dependent steps

For a direct wrapper accepting `code`, this JSON envelope illustrates invocation mechanics only. Through the proxy, place the same argument object inside `{"tool":"<exact returned execute tool>","args":{"code":"<schema-valid code>"}}`. Replace the labelled placeholders with an actual returned sanitized name and valid arguments:

```json
{"code":"async () => { const actualName = '<name returned by this portal search>'; const args = {}; return await codemode[actualName](args); }"}
```

Use sequential `await` for dependent operations. Define inputs inside the submitted function; external imports, SDK replay and approval hooks are not part of this contract. Inspect the first result before using any field. A method may return structured data or MCP content blocks such as `[{type: "text", text: "..."}]`. Parse a text block with `JSON.parse` only when JSON is expected. Plain text, multiple blocks, malformed data and tool errors need separate handling. Never interpret a missing field or failed parse as an empty list or a successful write.

## Multiple content blocks

Only use this pattern for a read whose contract promises **one JSON result per text block**. Replace the method name and arguments from discovery. Check the whole envelope and every block before returning any result:

```javascript
async () => {
  const raw = await codemode['<actual sanitized read name>']({});
  if (raw?.isError) throw new Error('Portal reported a tool error');
  const blocks = Array.isArray(raw) ? raw : raw?.content;
  if (!Array.isArray(blocks) || !blocks.length) throw new Error('Expected content blocks');
  return blocks.map((block, index) => {
    if (block?.type !== 'text' || typeof block.text !== 'string') throw new Error(`Unexpected block ${index}`);
    const item = JSON.parse(block.text);
    if (item?.success !== true || item.error || typeof item.id !== 'string' || !item.id) {
      throw new Error(`Invalid or failed result at block ${index}`);
    }
    return item.id;
  });
}
```

Adapt the success and ID checks to the actual schema. For plain text, keep the blocks separate without parsing. For `structuredContent`, validate the documented structure directly. Never concatenate fragments speculatively, skip a failed block, or treat a partial list as proof of a write.

## Worked example: verify a Worker without changing it

Each snippet is the **value of the named wrapper’s `code` string**. Use only a portal approved for the requested read. The names below are examples, not registrations to assume.

**1. Portal search.** After the [name search](../mcp-portal-discovery/SKILL.md#two-discovery-layers), read both definitions in the same catalogue. Confirm their arguments, globals and return formats before continuing.

```javascript
async () => (await codemode.tools()).filter(t =>
  t.name === 'cloudflare_search' || t.name === 'cloudflare_execute')
```

**2. Portal execute.** Use the discovered Cloudflare search method to confirm the GET paths and parameters. `spec` exists only inside its inner function.

```javascript
async () => codemode.cloudflare_search({
  code: `async () => ['/accounts', '/accounts/{account_id}/workers/scripts'].map(path => {
    const op = spec.paths[path].get;
    return { path, summary: op.summary, parameters: op.parameters?.map(p => p.name) };
  })`
})
```

**3. Portal execute.** `GET /accounts` needs no `account_id`. If needed, page through the authorized accounts to match the approved target. Do not select the first result by default. With exactly one authorized account, `cloudflare_execute` can supply `accountId` automatically for account-scoped requests. Otherwise pass the confirmed `account_id` as a method argument, not a wrapper argument.

```javascript
async () => codemode.cloudflare_execute({
  code: `async () => {
    const r = await cloudflare.request({ method: 'GET', path: '/accounts', query: { page: 1 } });
    if (!r.success) throw new Error('Account lookup failed');
    return { accounts: r.result.map(({ id, name }) => ({ id, name })), page: r.result_info };
  }`
})
```

**4. Portal execute.** Replace the account placeholder and the example Worker name with the approved values. Serialize the name as data, never as raw code. Return only the match and page metadata. This method can return a structured result or a JSON text block.

```javascript
async () => {
  const target = 'example-worker';
  const raw = await codemode.cloudflare_execute({
    account_id: '<confirmed account ID>',
    code: `async () => {
      const r = await cloudflare.request({ method: 'GET', path: '/accounts/' + accountId + '/workers/scripts' });
      if (!r.success || !Array.isArray(r.result) || !r.result.every(w => typeof w?.id === 'string')) {
        throw new Error('Worker lookup failed or returned an unexpected list');
      }
      return { listed: r.result.some(w => w.id === ${JSON.stringify(target)}), page: r.result_info };
    }`
  });
  const data = Array.isArray(raw) && raw.length === 1 && raw[0]?.type === 'text'
    ? JSON.parse(raw[0].text) : raw;
  if (typeof data?.listed !== 'boolean') throw new Error('Inspect the Worker response');
  return { target, listed: data.listed, page: data.page };
}
```

`listed: false` means no match in the inspected results only. Confirm complete coverage before claiming absence. For a separately authorized deletion, verify the exact account and script first, inspect the API outcome, then read back the same target. An external HTTP 502 does not prove deletion. Do not replay an uncertain write.

## Independent parallel reads and partial failure

Batch only independent operations that the user authorized. This example assumes structured object results. For content blocks, unwrap and validate each job’s result before projecting fields.

```javascript
async () => {
  const jobs = [
    { name: '<actual sanitized independent read name>', args: {} },
    { name: '<another actual independent read name>', args: {} },
  ]; // Replace names and fill each argument object from its live schema.
  const results = await Promise.all(jobs.map(async (job) => {
    try {
      const value = await codemode[job.name](job.args);
      const fields = ['<relevant output field>'];
      const projected = Object.fromEntries(fields.filter(key => value != null && typeof value === 'object' && key in value).map(key => [key, value[key]]));
      return { name: job.name, ok: true, value: projected };
    } catch {
      return { name: job.name, ok: false, error: 'Read failed; inspect portal status' };
    }
  }));
  return results;
}
```

Use compact projections (IDs, status, relevant fields and bounded excerpts), not full unbounded catalogues/payloads. Keep enough provenance to distinguish failures per portal/job. A batch is not atomic. A fulfilled tool result may itself report an error: inspect the actual result contract as well as caught exceptions. Never use `Promise.all` for operations whose order or dependency matters.

## Writes, retries and authorization

- Exposed write schemas are not permission to mutate arbitrary resources. Obtain explicit current-user authorization for destructive, production, billing, credential and user-data actions, and keep scope to the approved target.
- The Worker refreshes credentials out of band. It does **not** replay MCP writes. A connection retry or refreshed token is not evidence the previous operation failed before taking effect.
- After any timeout, transport failure or partial batch failure involving a write, **read back the target state before deciding whether another write is safe**. If readback cannot establish the outcome, report uncertainty and stop; do not replay automatically.
- A downstream authorization URL comes from the same portal user/grant. Preserve it as returned, do not print secret-bearing URL values, and ask the owner to authorize the required browser flow. Do not create a different grant or copy browser cookies.
- Preserve meaningful upstream statuses/results and partial failures in the report. Do not claim hosted execution, downstream OAuth, refresh or revocation success from synthetic tests or local skill loading.
