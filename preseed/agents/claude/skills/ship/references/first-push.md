## First publication prerequisites

Only for a first push or new private repository. Require approved GitHub delivery and the intended owner and destination. Use the `deploy-credentials` GitHub preflight before committing. Reuse an existing authorized repository without changing visibility.

1. **Write the README.** Create or improve `README.md` before the first push. Lead with the chosen project name, what it does, and who it's for. Include the implemented features, actual setup/run and test commands, and deployment instructions when applicable. Link the live URL only once verified. Preserve useful existing instructions and licenses; don't invent badges, screenshots, features, or public links. Keep it concise and professional.
2. If not yet tracked, initialize Git in the project’s own directory on `main`. Never reinitialize an existing repository.
3. **New remote only: create privately.** Validate the owner and slug. From the project root with no `origin`, use `gh repo create "$owner/$slug" --private --source=. --remote=origin` (without `--push`). On a confirmed collision, leave the existing repo untouched, select a related unused slug within a bounded number of attempts, and keep the display name. On a timeout or ambiguous write, read back the exact repo first; don't assume a collision or create duplicates. Verify the owner, remote and `PRIVATE` visibility with `gh api "repos/$owner/$slug" --jq '{full_name,visibility,html_url}'` before pushing.

Return the confirmed remote, visibility and branch to the publication procedure. Do not push from this step.
