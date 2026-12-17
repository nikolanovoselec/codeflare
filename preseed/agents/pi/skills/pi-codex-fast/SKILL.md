---
name: pi-codex-fast
description: Use Pi's native Fast and Ultrafast controls for supported OpenAI models.
---

# Pi Fast and Ultrafast

Codeflare preinstalls `@calesennett/pi-codex-fast` in the image's managed Pi dependency tree. Do not run `pi install` or npm against `~/.pi/agent/npm` to enable it: that path links to the image's shared dependency cache.

Use the package's native commands in an interactive Pi session:

- `/codex-fast` toggles Fast mode.
- `/codex-ultrafast` toggles Ultrafast mode.
- Turning the active mode off restores normal requests.

With `pi-codex-fast` 0.1.16, toggles persist in the current session, not in settings. Without a session override, `pi-codex-fast.mode` in trusted project settings takes precedence over the global default (`off`, `fast`, or `ultrafast`). Do not change the user's mode unless requested.

On both `openai` and `openai-codex`, version 0.1.16 supports Fast for `gpt-6.3-astra`, not Ultrafast. Both modes remain available for `gpt-6.2-sol` and `gpt-6.2-astra`. Check the command's response: the footer shows the selected mode even on an unsupported model. Provider entitlement still applies.

The commands do not change provider, credentials, reasoning level or model. Do not substitute `openai-codex` or treat an OAuth token as an API key.

This Pi-session extension does not configure separately hosted Operator SDK inference. Installation and source checks do not establish provider acceptance or deployed activation.
