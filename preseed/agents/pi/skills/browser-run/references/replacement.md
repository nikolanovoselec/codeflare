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
