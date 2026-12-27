## Wrangler 4.153–4.155 compatibility

Read the [version-matched changelog](https://github.com/cloudflare/workers-sdk/blob/wrangler%404.155.0/packages/wrangler/CHANGELOG.md) before upgrading an existing project.

- Since 4.153, dotenv `--secrets-file` input for `deploy`, `versions upload` and `preview` expands `$VAR` / `${VAR}` using process and earlier file values; process values win, including empty values. Treat these files as trusted input because they can read and upload CI credentials. Escape literal dollar signs or use JSON to preserve literal values. JSON and bulk-secret stdin parsing remain literal. Do not inspect or copy secrets as part of migration research.
- Miniflare v5 uses `CLOUDFLARE_DEV_REGISTRY_PATH`, not `MINIFLARE_REGISTRY_PATH`. Vite v2 beta and Wrangler keep different default registry locations; set the same explicit path for both only when authorized local development requires discovery. Shared storage requires an enabled registry. Do not reintroduce retired Codeflare Miniflare workloads.
- In 4.155, `remote: true` on Analytics Engine bindings sends real dataset writes from local development. Never enable it as a harmless local fallback; obtain authorization for remote writes.
- `.assetsignore` must be UTF-8 without null characters; invalid encoding now fails instead of silently losing patterns. Pretty tail output escapes terminal control characters; JSON retains structured values. Do not suppress the resulting warnings or validation failures.

## Wrangler 4.158–4.160 compatibility (upgrade guidance)

Check the installed version before applying these notes; they do not describe 4.157. Read the [version-matched changelog](https://github.com/cloudflare/workers-sdk/blob/wrangler%404.160.0/packages/wrangler/CHANGELOG.md). Preserve the project's pinned Wrangler CLI and configuration; no implicit upgrade or migration to `cf`. Codeflare's managed authentication and account isolation still govern: these features do not authorize login flows, credential discovery, authentication overrides or remote writes.

- **4.158 Artifacts:** with local simulation support, omitted `remote` still selects the **deployed, real repository** in Wrangler/Vite, not local storage. Use `remote: false` for simulation; `wrangler dev --local` also selects it. Workers Vitest instead defaults Artifacts to local when `remote` is omitted; `remote: true` selects the deployed repository. Local Artifacts simulation requires Git >=2.32, not Cloudflare credentials. Never treat a remote write as a harmless fallback.
- **4.159 runtime:** Wrangler and Miniflare require Node.js **>=22.12.0**; check the actual runtime before upgrading.
- **4.159 CLI exits:** signal-terminated CLI children now produce conventional nonzero status rather than false success. Preserve failure handling; do not report a terminated deployment as successful.
- **4.159 profiles:** `CLOUDFLARE_AUTH_PROFILE` carries profile selection to child processes. Explicit profile arguments take precedence, then the variable, directory bindings and default profile. Preserve the intended account and managed access path.
- **4.160 headers:** `CLOUDFLARE_API_HEADERS` accepts a JSON object and overrides unprotected request headers; body/transport headers remain protected. Diagnostics redact header values outside the safe allowlist even when log sanitization is disabled. Do not bypass these protections or use custom headers to replace managed authentication.

## Wrangler 4.163–4.165 compatibility (upgrade guidance)

Check the version on the actual execution path. The [4.165 changelog](https://github.com/cloudflare/workers-sdk/blob/wrangler%404.165.0/packages/wrangler/CHANGELOG.md) covers these changes; they do not apply to older pinned workflow binaries.

- `.cloudflare/output/v<N>/` is `cf` Build Output. Wrangler deploy, upload, and preview reject it; use the repository’s owning deployment tool rather than deleting the output to bypass that check.
- Invalid UTF-8 in `.dev.vars` stops `wrangler dev`; invalid `.env` is skipped with a warning. Correct the encoding without exposing values.
- D1 `--force` skips confirmation, not authorization.

## Wrangler 4.173–4.175 compatibility

- [4.173](https://github.com/cloudflare/workers-sdk/releases/tag/wrangler%404.173.0) raises the Node.js minimum to **22.19.0** and moves Wrangler, Workers Utils and Miniflare to Undici 8. Check the actual binary and its resolved dependencies. A global Undici 7 override can silently downgrade this stack; scope overrides by major when older test or workflow tooling still uses 7.
- [4.174](https://github.com/cloudflare/workers-sdk/releases/tag/wrangler%404.174.0) supports remote `federated_credentials` and `oidc_tokens` in development. These issue real credentials with a `:dev` subject. Do not enable remote access or broaden trust as a local workaround.
- [4.175](https://github.com/cloudflare/workers-sdk/releases/tag/wrangler%404.175.0) can enable logs, sampled traces and Issues when autoconfig supplies observability for a new Worker. Review generated settings before deployment. Existing explicit settings remain authoritative.
