# Explain one run without starting work

Require the exact owned Activity ID and permission to inspect it. If either is missing, ask for that ID or the owner's sanitized diagnostics. Never enumerate IDs, open the child, trigger collection, reset, change configuration or retry to gather evidence.

1. In the owned run open **Diagnostics**, or use an authorized read-only `GET /api/operator-activities/:activityId/diagnostics/v2`. Keep the original generation, version and operation references. Read the first failure, preceding success, current blocker, unresolved effects, settlement, collection, cleanup and suggested next check separately.
2. Only if needed follow `/history` beneath that URL, then `/records/:recordId` for a returned record. Use only a returned opaque cursor for history or `/export`. Respect retention gaps. A 401/403/404 on inspection means access or visibility is unconfirmed, not that execution failed. On 409 discard the stale snapshot. A 503 is unavailable evidence, not zero incidents.
3. A confirmed authority refusal points to that owner's current session or delegated expiry, invoker rights, enabled pin and applicable grants. Name the first observed refusal and the relevant administrator or owner check. A tool failure before `model_error` matters; do not infer provider rejection from settlement alone. Distinguish an answered assessment from a verified effect and a collected report.
4. A pending or unknown mutation stays unresolved until the original journal and exact positive readback agree. A missing log, lost response or empty search never proves no write. Stop before any retry. Report cancellation separately from confirmed cessation.
5. Optional capture may be disabled, missing, pending or unacknowledged. Later verification does not erase an earlier gap. Never sum overlapping counters. An absent tail or timeout alone cannot prove a platform kill. Request a matching trace, service and revision from an authorized operator if platform evidence is required.

Return the confirmed sequence, remaining uncertainty and one safe next check. Keep secrets, private payloads, raw errors and account identifiers out of the report.
