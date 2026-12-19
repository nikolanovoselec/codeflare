## Check-then-fallback

These tokens are optional. When you need GitHub or Cloudflare access:

**Step 1:** check if env vars are set
```bash
echo "${GH_TOKEN:+set}"                # prints "set" if available
echo "${CLOUDFLARE_API_TOKEN:+set}"    # prints "set" if available
```

**Step 2a:** if set, use the configured credential or placeholder for the supported route. If that route fails, distinguish transport or request failure from a confirmed authorization denial. Check approved managed tool coverage for the same operation before asking the user to reconnect or calling it blocked. Do not route around a confirmed denial.

**Step 2b:** if NOT set, first check whether the configured managed connection/tool already supports the operation. Missing raw credentials do not authorize bypassing Enterprise provider or identity restrictions. If access is genuinely unavailable, offer only supported options:
1. **Settings (persistent):** use the deployment's GitHub/Cloudflare connection controls, then restart the session for fresh metadata. Direct Push & Deploy credentials are non-Enterprise only.
2. **User-managed login:** only if permitted on a non-Enterprise deployment, the user may run `BROWSER="" gh auth login --hostname github.com --git-protocol https --web` in their terminal. Never substitute CLI credentials for managed access or request values in chat. Login may persist; a shell export in another terminal does not update the agent's environment.

Retry the required read after reconnection; reconcile uncertain writes first.
