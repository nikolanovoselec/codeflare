---
name: browser-run
description: Read public pages with Browser Run or diagnose configured Chrome DevTools MCP navigation; explicit authorization required for owner login.
---

# Browser Run (Pi)

A real headless browser (Cloudflare Browser Run, headless Chrome) for public web pages that the built-in web fetch can't read or that you need to *interact* with. There are **two surfaces**, and picking the cheaper one is the point — a real browser session is the most expensive way to touch a page.

| Surface | Tools | Cost | Use it for |
|---|---|---|---|
| **Markdown / read** (one-shot) | native `browser_markdown`, `browser_content`, `browser_scrape` | Cheap — one request, no live session | **Reading** a page: article/doc content, verifying rendered text/structure, pulling specific elements. The default when you just need to *see what the page says*. |
| **Interactive** | `chrome-devtools` via pi-mcp-adapter proxy/deferred tools (`navigate_page`, `take_snapshot`, `take_screenshot`, `click`, `fill`, `evaluate_script`, `resize_page`) | Expensive — opens a remote Chrome/CDP session | **Driving** a page: multi-step flows, clicking/typing, screenshots, viewport testing, e2e. |

Managed Browser Run is Advanced-only and requires configured Browser Rendering access (**Browser Rendering – Edit**). Discover the two surfaces independently: absent native `browser_*` read tools do not prove the configured interactive MCP is unavailable. A Browser Run API token authorizes the browser service, not owner login to a website.

## Decision order (cheapest that does the job)

1. **Find pages on the web** → `web_search` (pi-web-access), not Browser Run.
2. **Static / normal page** → use `ctx_index({ url: "https://…" })` when context-mode is available; otherwise use `fetch_content` (pi-web-access). Plain HTTP, no JS — fast and cheap. Context-mode is optional.
3. **Raw HTTP / JSON API** → `curl`.
4. **Blocked or JS-only, but you only need to READ it** → `browser_markdown` (clean Markdown — smallest, best for content), `browser_content` (rendered HTML/DOM), or `browser_scrape` (specific CSS selectors). One-shot, no session — **prefer this over chrome-devtools whenever you don't need to interact.** Don't retry `curl` on a page you already know needs JS.
5. **You need to INTERACT** — navigate a multi-step flow, click/fill, take a screenshot, test a viewport → drive `chrome-devtools` through pi-mcp-adapter (see the `pi-mcp-adapter` skill: explicitly connect, discover tools, then activate their exact registered names). This is where e2e lives; see the `browser-e2e` skill.
6. Public URLs only; never internal hosts, `localhost`, or private IPs. One-shot reads must not import user sessions or credentials. Interactive owner login requires explicit current-user authorization for the public site and flow; follow the boundaries below.

## Read tools

| Tool | Use it for |
|---|---|
| `browser_markdown` | The default. Returns the page as clean Markdown — best for reading article/doc content. |
| `browser_content` | Returns the fully-rendered HTML (after JS). Use when you need raw DOM/structure that Markdown drops. |
| `browser_scrape` | Returns text + HTML + attributes for specific CSS selectors. Use to pull structured bits without ingesting the whole page. |

All three take `url` and an optional `wait_until`. For JS-heavy pages or SPAs, pass `wait_until: "networkidle0"` so content has rendered before capture.

## Interactive preflight and recovery

For a new task, open a fresh disposable browser context (e.g. `new_page` with `isolatedContext`). When continuity is needed, discover and verify the existing Cloudflare browser yourself. **Never ask the user for a browser session ID.** Begin at **1920×1080** and verify the viewport; resize smaller only for explicit responsive checks, then restore desktop size.

1. Read the `pi-mcp-adapter` skill. Activate native `mcp` through `capability`, inspect status/catalogues with `{}`, and connect using `{"connect":"chrome-devtools"}` when needed. Search/describe actual tools through that proxy, or discover and activate verified deferred tools through `capability`. Inspect live input schemas; use `tool`/`args` only for the proxy and direct arguments for activated wrappers. If connected tools are inactive, activate them rather than assuming reconnect will override exposure policy. Do not guess qualified names or arguments.
2. Activate `chrome-devtools_list_pages` and call it before navigating, resizing, or logging in. MCP connection only exposes tools; a successful `list_pages` proves Chrome is reachable. Use the returned live page IDs. Reuse a verified tab for continuity or open a fresh isolated context with `new_page`, then keep that tab through login and testing. Treat `No page found` as a stale tab ID: list again, never reuse a cached ID.
3. If a Browser Run WebSocket handshake returns HTTP 404, treat it as an attachment failure, not a website 404 or proof of expiry. Do not loop reconnects or request an OTP before a live page is confirmed. A fresh isolated context can continue an authorized fresh login; replacing the retained browser itself follows [Enterprise browser replacement](#enterprise-browser-replacement).
4. Use a meaningful bounded long timeout supported by the discovered schema (120000 ms was successful for navigation). If `new_page` aborts, refresh discovery/list pages and check whether the intended isolated page exists before retrying. Never navigate an unrelated tab as recovery. Stop if that bounded recovery fails; report the operation, timeout and concrete sanitized error. An abort is not proof of credential expiry or an underlying transport cause.
5. Preserve the configured command, CA, headers, credentials and retention settings. Do not request Pi reload, install `npx @latest`, change npm/symlinks/configuration, patch the SDK, write a custom CDP client, kill browsers/servers, or warm Pi/Enterprise compute sessions as browser recovery. Missing tools do not authorize authentication bypass. Performance traces may send URLs to Google's CrUX service; do not submit private URLs or sensitive traces without authorization.

### Enterprise browser replacement

For a persistent pre-navigation handshake 404, replace only the unreachable browser owned by this Codeflare session. First resolve any earlier browser mutation with an uncertain outcome. Replace only with explicit current-user authorization covering replacement and loss of access to the retained tabs and sign-in. If the task already includes that authorization, no separate approval is needed. Permission to use or reconnect the browser is not enough. Do not replace a reachable browser, replace a browser for a website error, or switch accounts. In an Enterprise session with managed Browser Run configured, make one owner-bound request. Allow up to 390 seconds to cover the 360-second provider budget and surrounding checks:

```bash
set -o pipefail
: "${CLOUDFLARE_ACCOUNT_ID:?Managed Browser Run account is not configured}"
curl --silent --show-error --fail --max-time 390 \
  -H 'Authorization: Bearer codeflare-enterprise' \
  -H 'Content-Type: application/json' \
  --data '{}' \
  "https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/browser-rendering/devtools/browser" |
  jq -e 'if (.sessionId | type) == "string" and
            (.webSocketDebuggerUrl | type) == "string"
         then "Managed browser replacement confirmed"
         else error("Browser replacement unconfirmed") end'
```

`codeflare-enterprise` is the non-secret Enterprise Browser Run placeholder; `CF_TOKEN` is for a different credential route. Do not print the response body or browser reference. If the request fails or times out, report the sanitized error and do not retry an uncertain replacement. After confirmed replacement, call `list_pages` again to verify Chrome, then use `navigate_page` or `new_page` as appropriate. A fresh browser does not recover the old sign-in.

## Reattach to a specific Browser Run session

- **Reattach is not acquire.** `chrome-devtools_list_pages` lists tabs in the attached browser only, not Browser Run sessions. The generic `/devtools/browser` WebSocket endpoint can acquire a fresh browser. Do not use it to recover a known signed-in session, and do not navigate a fresh browser to sign-in as a substitute.
- With an approved **caller-owned** Browser Run credential, inventory active CDP browsers using `GET /client/v4/accounts/{account_id}/browser-rendering/devtools/session` (singular). Check the expected browser ID and its tabs via `GET .../devtools/browser/{session_id}/json/list`; report only origins and paths, never query strings, tokens, or DevTools URLs. If account inventory is not available through the configured credential, do not try another account or bypass the session's ownership policy.
- Managed Enterprise credentials do not allow account-wide inventory or attachment to another browser. Use the exact reference only if you already know it belongs to the current workspace. If the owned reference is unknown or unreachable, continue in a fresh isolated context when fresh login is authorized and supported; preserve the old browser. If continuity is essential or fresh access is unavailable, report that limitation without requesting an ID.
- Attach the installed Chrome DevTools MCP client to the **exact** `wss://api.cloudflare.com/client/v4/accounts/{account_id}/browser-rendering/devtools/browser/{session_id}` endpoint using the configured credential and existing trust settings. On images with the attach launcher, configure an invocation-scoped MCP stdio client to run `node /opt/codeflare/scripts/browser-run-attach.mjs <session_id>`. The launcher uses the configured Browser Run account and credential and cannot acquire a browser. It speaks MCP stdio; launching it without an MCP client does not verify attachment. On older images use an existing supported per-client endpoint selection; do not rewrite live MCP configuration. If neither is available, report that limitation. Never treat the generic endpoint as a fallback for exact attachment; a separate disposable context is a new session, not recovery. List pages again, verify the expected application tab and authenticated status by status only, then resume work there.
- A certificate-chain error before navigation is a client trust failure, not proof the provider session expired. Check whether the launched Node process inherits the platform-mounted CA, especially in Vibe where Pi Web does not source a shell profile. Keep TLS verification enabled; do not restart the user's workspace to recover a browser.
- With caller-owned access, close a different browser only when explicitly authorized and after independently identifying it by ID and tab inventory. Use the exact browser's DELETE endpoint, then check inventory again; closing a tab is not the same as closing its browser. Do not close or replace a preserved signed-in browser.

## Session lifetime and sequencing

Finish long non-browser build and release prerequisites before requesting an OTP. Perform consecutive authorized owner actions in the same live browser context. After an idle interval, obtain live page inventory and verify protected access again; do not assume a cached page ID or prior login still works. Do not use blind keep-alive pings or export sessions to avoid reauthentication.

The managed continuity profile separates `keep_alive=1200000` (twenty-minute provider inactivity) from `requestTimeoutMs: 360000` (six-minute request timeout, reset by progress in the native adapter). Reconnect reuses the retained provider reference and existing browser context only while the same owner, session, generation and relevant configuration remain authorized. Do not choose another account session, export cookies/profiles, or add health pings. Acquisition time alone does not prove inactivity expiry; real browser activity may have kept the provider session alive.

A failed mutating call is not replayed merely because transport reconnects; verify its outcome first. If the retained browser is unavailable, report lost or uncertain state honestly: a new blank browser is not recovered login. Website expiry/revocation still applies. Verify deployment/reload adoption before assuming a running client has this continuity profile. Historical six-minute context loss did not prove owner-credential expiry or the underlying abort cause; request fresh authorized login only when current access requires it.

## Authorized public owner login

Only with explicit current-user authorization, navigate the public site in the configured interactive browser. Inspect a bounded DOM projection of input types and button labels only, not full URLs, field values, page dumps, cookies, tokens or challenge metadata. Check which sign-in methods the deployed environment actually offers. If it offers only an identity provider, do not assume email OTP is available or switch to a different environment or identity. When email OTP is offered and authorized, fill the owner email in the actual form and use **Send login code**. Confirm the verification prompt and its stated validity window before asking for the current code. Use the user-provided code only in that site's actual **Verify** form, submit once, and observe the result; do not replay an uncertain submission or automatically resend codes. Stop for renewed user input if rejected or expired.

Verify the expected application path and, when authorized, a protected owner GET. For Codeflare acceptance, verify `/api/user` succeeds and matches the expected disposable identity and bucket before changing anything. Compare in the browser and report status and match results only; a redirect or HTTP 200 alone does not establish the right identity. Never export sessions/tokens, bypass Access, substitute token API authentication for owner login, or persist email, OTP, token, cookies or challenge URL metadata in docs/logs/artifacts. Authorization to log in does not authorize unrelated protected actions.

## Verified recovery evidence

In the observed session, `new_page` repeatedly aborted at 120000 ms and cached page 2 returned `No page found`. Connecting refreshed the catalog; live `list_pages` returned page 1 (`about:blank`). Reusing that tab with `navigate_page` at 120000 ms reached Cloudflare Access. After explicitly authorized email submission, the prompt confirmed a ten-minute OTP window; a current user-provided code was submitted once through Verify, redirecting to `/app/`. A protected owner GET returned HTTP 200. Observed Chrome DevTools MCP 1.10.1 and adapter 5.3.1 are evidence, not version requirements. No configuration edits or server kill were needed; the underlying abort cause was not proved.

## Notes

- Output is capped (~120k chars) to protect the context window; narrow with `browser_scrape` if a page is huge.
- The read tools are one-shot fetches with no state between calls. For multi-step interactive automation (clicking through a flow, screenshots, viewport e2e), use the configured interactive chrome-devtools surface above and its discovered capabilities.
