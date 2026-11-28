import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TODO_LOOP_SOURCE = /^npm:@dumbmice\/pi-todo-loop(?:@|$)/;

export default function registerLoopCommand(pi: ExtensionAPI) {
  pi.registerCommand("loop", {
    description: "Show or control Todo Loop (status, pause, resume, reset)",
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
