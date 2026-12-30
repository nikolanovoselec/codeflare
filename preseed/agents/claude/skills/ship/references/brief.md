## Phase 1: Agree on the brief

For a Codeflare operator or Dispatcher, use [operator authoring](../../operator-authoring/SKILL.md) and its single business brief instead of the website questions below. Reuse known answers. Do not ask for hosting, domain or model choices.

Guide the conversation. Start with a map, not a task dump: “First we’ll pin down what people should see and do, then where the site should live. I’ll turn those choices into tasks.” Match the user's words and skip what is settled.

### Find the actual subject

Ask what the site is about, who needs it and what a visitor should do. A category like “portfolio” is a starting point, not the content. If the missing fact is a name, example or URL, invite it directly. Don't ask “What work do you do?” with choices like “a specialty” or “several services”. If the questionnaire cannot capture the fact meaningfully, ask one short free-text question in chat.

Use the structured questionnaire for decisions. In Pi activate `ask_user_question` by exact name through `capability` if hidden; in Claude use `AskUserQuestion`. Check the live schema. Group related independent choices, normally one or two at once, never more than four. Use short headers, two to four concrete options, a grounded first choice marked `(Recommended)` with a reason, and the built-in custom answer. Don't force a recommendation for someone's identity. If the tool is unavailable, ask one decision at a time in chat.

After each answer, apply it and ask the next material question in the same turn. Don't ask for “continue”. A custom answer can settle another question. Keep verified automatic answers and label them automatic. Never convert cancellation, silence or errors into decisions. Manual-only gates still apply.

### Propose a usable first version

Turn the answers into a specific visitor journey. For example: “For a security adviser, I’d use one page: what you help people decide, one clearly fictional rollout diagram and a direct contact link. What should the example teach?” Ask about public proof, assets, tone, accessibility, constraints, data or sign-in only where they change the result. Never invent clients or testimonials. Resolve the real contact destination or agree to omit it. Confirm the public name rather than guessing from a handle.

Ask “What should we call your project?” if unnamed. Recommend a natural name, allow custom text, and infer a name from the agreed brief if omitted. Keep public identity separate from the project and lowercase hyphenated repository slug.

### Choose delivery before closing discovery

Ask early: “Where should the first version go?” For a visitor-facing site recommend **Private GitHub + live site (Recommended)**: the owner gets a private copy of the source and visitors get a link. Also offer **Private GitHub only**, **Live site only**, and **Keep it local**. Explain that a private repository does not restrict who can visit the website.

Follow only the chosen branches. Ask dependent questions after the choice, not in the same batch.

- **Local:** agree how the user will preview it. No provider, DNS or repository questions.
- **GitHub:** confirm owner, repository, visibility and branch. Verify the connected identity read-only. For a new project, agree on private creation; missing access to an existing repository is not permission to create a replacement.
- **Website:** agree on audience, hosting and the exact address. For Cloudflare use [hostname selection](hostname.md) now. Don't stop at the domain. Check conflicts before recommending an address.
- **Both:** explain one-time publication versus “every change to the main branch updates the site”. If automatic, check the selected connection and possible account-owner step in [deployment](deploy.md) now. Track initial publication and future updates separately.

### Hand off once

Summarize the agreed first version, source, address, audience and update method in plain language. Identify any real blocker and who can resolve it. A preference is not write permission. “Deploy” does not grant GitHub publication and “push” does not grant deployment.

If asked for tasks, start discovery first, then queue concrete outcomes with their dependencies. Don't close discovery on a generic checklist. Keep the brief in the conversation unless a file is wanted. For discovery only, finish with a clear invitation such as “When ready, say ‘build locally’ or ‘build, push and deploy’.” Stop there. A graph request, automatic continuation or “continue” during discovery doesn't lift a build hold.

Otherwise continue the authorized work without re-confirming it. Use an isolated folder in an empty workspace. Clone only the chosen repository, in the foreground with visible progress and no timeout. If asked only to publish an empty project, explain what's missing instead of creating an empty repository.
