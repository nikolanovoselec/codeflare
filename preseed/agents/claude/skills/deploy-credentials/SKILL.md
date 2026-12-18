---
name: deploy-credentials
description: GitHub and Cloudflare credential reference. Use when gh/wrangler access, managed credentials or Browser Run versus selected OAuth account context is unclear. Covers environment hints, account discovery, operation checks and secret handling.
version: 1.0.0
---

# Deploy Credentials

GitHub and Cloudflare access is **optional** and may use a configured managed connection rather than a raw token. Non-Enterprise deployments also support direct credentials in Settings > Push & Deploy; Enterprise uses its managed connection flows, not manual credential substitution. Check the supported operation before requesting authentication.

## Environment Variables

Availability depends on the deployment and current session. Never print credential values.

| Variable | Purpose |
|---|---|
| `GH_TOKEN` | GitHub credential or managed placeholder consumed by `gh` and the git credential helper. |
| `CLOUDFLARE_API_TOKEN` | Existing Cloudflare credential/managed placeholder; routing chooses the real credential. Do not replace it to select an account. |
| `CLOUDFLARE_ACCOUNT_ID` | Existing account semantics; in Enterprise this is the administrator's Browser Run account. Leave browser consumers unchanged. |
| `CLOUDFLARE_OAUTH_ACCOUNT_ID` | Non-secret selected account from the owner's stored OAuth connection, when available. A startup hint, not a current authorization check or the full account list. |

## Cloudflare account purpose

For management without an explicit user target, prefer the selected OAuth hint when present. For Wrangler, override the account **for that command only**, never globally or in Browser Run configuration:

```bash
# Only when the hint is present and the user has not selected another target:
CLOUDFLARE_ACCOUNT_ID="$CLOUDFLARE_OAUTH_ACCOUNT_ID" ./node_modules/.bin/wrangler deployments list
```

If the hint is absent or access is uncertain, use the supported managed credential path to read `/client/v4/accounts`; do not silently choose among multiple accounts or replace an explicit target. Use the configured credential/client, not an invented bearer literal. A missing raw token does not prove managed OAuth is unavailable. Test the required operation rather than token-verification endpoints.

Connect, disconnect and account selection take effect in shell metadata after session restart. Existing shells can be stale; live discovery may be needed. Keep Browser Run's account and credential routing independent. The Connect account list is for connection and selection; it does not narrow the Cloudflare grant. Use `GET /client/v4/zones` with `account.id` when discovery is for a known management account. Older deployments that enforce the Connect policy on API requests can require that filter. Treat `CF_ACCOUNT_BLOCKED` as a Codeflare policy response, not a missing OAuth scope. Do not use the Browser Run account as a substitute.

## Select by operation

- For Git identity or GitHub access read [Git identity and GitHub access](references/github.md). Advanced Pi managed pushes always require `pr-workflow` handover.
- For management reads, use the account checks above and the applicable service guidance. For deployment, provisioning or secret writes also read [Cloudflare prerequisites](references/cloudflare.md). Use `ship` for delivery; examples confer no permission.
- Check availability without revealing values. If access is missing or fails, read [connection recovery](references/recovery.md) before requesting authentication. Stop at confirmed denials; report the operation, route and redacted result. Never replay an uncertain write.

## Security

- Safest way to handle secrets is for the user to run commands manually in a separate terminal tab. Keeps secrets out of the AI conversation history. When a command involves a secret value, give the user the exact command to paste in a terminal tab rather than running it yourself in the chat.
- Always use `printf '%s'` (not `echo`) when piping secrets to commands.
- Never log or redisplay token values after receiving them.

## Important notes

- Always use `BROWSER=""` prefix when running `gh auth login` or any CLI that might try to open a browser.
- When creating Cloudflare resources, capture the output IDs and update the existing Wrangler configuration with real values.
- Durable Objects do not need pre-provisioning; wrangler handles them automatically during deploy.
- After changing connection settings, restart for fresh shell metadata.
- In CI, reuse the repository’s approved workflow and pinned Wrangler version.
