import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TODO_LOOP_SOURCE = /^npm:@dumbmice\/pi-todo-loop(?:@|$)/;

export default function registerLoopCommand(pi: ExtensionAPI) {
  // Pi normally asks for argument choices only after a space. Request those
  // same choices one keystroke earlier, keeping the bare command first so
  // Enter still shows status. Pi inserts the full command on Tab or selection.
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.addAutocompleteProvider(current => ({
      async getSuggestions(lines, row, col, options) {
        const input = lines[0];
        if (lines.length !== 1 || row !== 0 || (input !== "/loop" && input !== "/validator") || col !== input.length) {
          return current.getSuggestions(lines, row, col, options);
        }
        const choices = await current.getSuggestions([`${input} `], row, col + 1, options);
        if (!choices?.items.length) return current.getSuggestions(lines, row, col, options);
        const name = input.slice(1);
        return { prefix: input, items: [
          { value: name, label: name, description: "Show status" },
          ...choices.items.map(({ value, label }) => ({ value: `${name} ${value}`, label })),
        ] };
      },
      applyCompletion: (...args) => current.applyCompletion(...args),
      shouldTriggerFileCompletion: (...args) => current.shouldTriggerFileCompletion?.(...args) ?? true,
    }));
  });
  pi.registerCommand("loop", {
    description: "Show or control Todo Loop (status, pause, resume, reset)",
    getArgumentCompletions(prefix) {
      return ["status", "pause", "resume", "reset"]
        .filter(value => value.startsWith(prefix) && value !== prefix)
        .map(value => ({ value, label: value }));
    },
    handler(args, ctx) {
      const command = pi.getCommands().find(({ name, source, sourceInfo }) =>
        /^todoloop(?::[1-9]\d*)?$/.test(name) && source === "extension" && TODO_LOOP_SOURCE.test(sourceInfo.source));
      if (!command) {
        ctx.ui.notify("Todo Loop is not available in this session.", "warning");
        return;
      }
      const suffix = args.trim();
      pi.sendUserMessage(`/${command.name}${suffix ? ` ${suffix}` : ""}`, { expandPromptTemplates: true });
    },
  });
}
