Only for authorized GitHub work. Confirm the repository, identity and operation. A configured credential never authorizes publication or deletion.

## Git identity preflight

Before committing, check `git config --get user.name` and `git config --get user.email` in the intended checkout. A fresh clone can fetch successfully without a Git author. Preserve approved settings.

If either value is missing, use `gh api user --jq '{login, id, name}'` to check the connected account. Confirm it is the intended author, not a bot or another user. Use the approved commit name and exact GitHub noreply address. If unclear, ask. Never guess, copy another commit's author or use a private email.

Set only missing values in this checkout, substituting the approved values:

```bash
git config --local user.name 'Approved commit name'
git config --local user.email 'Approved GitHub noreply address'
```

## What you can do with GH_TOKEN

Use the configured credential or placeholder. Check the actual operation and grant.

**Git operations:**
- `git push`, `git pull`, `git clone` (HTTPS remotes, auto-authenticated via credential helper)
- Before an Advanced Pi managed push, follow `pr-workflow` handover and use its dedicated single-ref command. Use the user’s approved Git identity; do not copy the last commit author.

**Repository and CI:** Use `gh api` for repository, pull request and Actions queries. For explicitly approved new repositories follow `ship` (private creation without push); for PR authoring or a managed push follow `pr-workflow`, including its required foreground commands and boundary stops. Never merge, cancel a run or delete anything without authorization.

## Authorized draft release assets

Uploading an asset and publishing the draft require separate authorization. Verify the repository, exact commit, draft, filenames and official artifact digest first. Download an Actions artifact ZIP with the default `gh api` headers. Validate the archive members before using them; never execute the contents.

Use the draft’s verified `uploads.github.com` endpoint, URL-encode the asset name and set the intended content type. Give `gh api --input` a regular file containing the exact bytes in a private temporary directory. Streaming stdin can fail with `400 Bad Content-Length`. Reconcile an uncertain response against the existing assets before any retry; never overwrite a match. Verify the asset ID, state, size and digest. Download `releases/assets/{asset_id}` with `Accept: application/octet-stream` and compare the bytes before publication. Remove temporary copies.

## Sensitive configuration

**Actions secrets:** Only on explicit request, have the user supply a protected file in a separate terminal and redirect it into `gh secret set NAME < file`. Verify the name only. Never put secrets into chat, command arguments, a pipeline or the working tree.
