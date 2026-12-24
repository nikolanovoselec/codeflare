---
name: curation-release
description: "Check Codeflare Curation prompt limits and protected seed delivery."
disable-model-invocation: true
---

# Codeflare Curation preflight

Use before changing shared Codeflare guidance or publishing managed content, not for application-only changes. This procedure grants no release authority.

1. Read Codeflare `documentation/lanes/preseed.md` and Curation `docs/operator-runbook.md`. Check live `main` rules with `gh api repos/nikolanovoselec/codeflare-curation/rules/branches/main`, both branch tips and open PRs. Compare tip trees after squash merges. Preserve the automation-owned compiler pin. Use the existing `develop` → `main` content PR or open one when authorized. Never push directly to protected `main`.
2. Before editing, find the last green **Managed seed CI** measurements (`default: prompt=` and `advanced: prompt=`). For protected log downloads, filter to these lines and strip control sequences before display. Keep secrets and raw logs out of chat.
3. Compare generated Pi `SYSTEM.md` and `AGENTS.md` character deltas per mode against that same baseline before pushing. With unchanged runtime and framing, add the delta to each measured total. Stop on a projected overrun of **14,000 characters** in either mode. If uncertain, avoid growing the controlled prompt. Keep mandatory boundaries; move procedures to on-demand skills. File bytes, schema sizes and `pi-preseed` success are not runtime measurements.
4. Regenerate Codeflare's tracked fallback with `node scripts/generate-agent-seed.mjs`. Compare all eligible source bytes, executable bits, modes and retirements against Curation using the runbook exclusions. Require exact-head CI for the real prompt measurements. Never relax gates or run private builds locally.
5. Follow the normal push and review workflow. After an authorized merge, verify both main workflows on the merged SHA. Check the immutable tag, embedded source, fixed asset digests, signature and consuming image compatibility. Verify activation separately. Reconcile uncertain writes before proceeding; do not replay publication.
