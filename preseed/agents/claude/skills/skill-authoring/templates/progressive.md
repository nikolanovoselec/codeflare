# Common path with optional detail

Copy the block to `SKILL.md`. Keep the opt-out unless automatic discovery is intended. Replace the example link with the actual detail file. Include only the exceptional procedure and its return condition there.

```markdown
---
name: <stable-name>
description: "<Action, subject and distinguishing trigger.>"
disable-model-invocation: true
---

# <Outcome>

Use for <request>, not <near miss>.

1. Verify <inputs and permission>. Stop on <unsafe condition>.
2. Check <observable condition>. Only if <exception>, read [detail](references/detail.md) and require <evidence> before continuing. Otherwise skip that file.
3. <Complete the common task>. Verify <result>. On failure <recover or stop>.

Return <result, evidence and limits>.
```
