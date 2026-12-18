# Create

1. If another skill owns the same outcome, extend it within scope or recommend consolidation. For independent branches or ordered phases use [routing](routing-bundles.md) instead.
2. If every request takes the same path, use the [atomic template](../templates/atomic.md). If an uncommon decision needs extra detail, use the [progressive template](../templates/progressive.md). Read only the chosen template. Replace placeholders, remove empty sections and make every example link resolve in the result.
3. Match the directory and `name`: lowercase letters, digits and single internal hyphens, at most 64 characters. Use a single-line quoted description with an action, object and distinguishing condition. Put the key distinction first; aim for 80 characters for managed Pi. Example: “Inspect R2 object metadata without downloading object contents.”
4. Use `disable-model-invocation: true` for explicit maintenance or internal helpers. Omit it only for an intentionally discoverable, independently safe skill. Preserve existing invocation policy on revisions. A description routes a request; it grants no access.
5. Put a concrete observation after each consequential action. For an uncertain write, reconcile the target before retrying. Include one example only when it resolves a real ambiguity. Keep validations, permissions and stop rules at the action they protect.

Deliver the entry and only the support files its cases require. For a draft request, return the draft without installation or publication.
