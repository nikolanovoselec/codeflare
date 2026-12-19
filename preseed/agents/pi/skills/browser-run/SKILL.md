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

## Interactive routes

One-shot reads stop here. For any interaction, first read [connection, live page check and session lifetime](references/interactive.md). Apply the following additional gates only when relevant:

- For continuity, read [exact-session reattachment](references/reattach.md) before attaching. Never request a session ID from the user or assume a fresh browser restores authentication.
- Before login read [authorized owner login](references/login.md). Require explicit permission, verify the live page before requesting an OTP, and never replay an uncertain action.

- Only for a persistent pre-navigation handshake 404: follow [Enterprise replacement](references/replacement.md) after reconciling prior actions. Require explicit permission for replacement; never replace an unrelated session.

## Notes

- Output is capped (~120k chars) to protect the context window; narrow with `browser_scrape` if a page is huge.
- The read tools are one-shot fetches with no state between calls. For multi-step interactive automation (clicking through a flow, screenshots, viewport e2e), use the configured interactive chrome-devtools surface above and its discovered capabilities.
