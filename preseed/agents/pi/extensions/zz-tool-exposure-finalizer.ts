import { blockTool } from "./guard-helpers";
import { registerInitialToolFilter } from "./capability-helpers";

export function finalizeToolExposure(...args: Parameters<typeof registerInitialToolFilter>): void {
  registerInitialToolFilter(...args);
  args[0].on("tool_call", (event, ctx) => {
    if (event && typeof event === "object" && Reflect.get(event, "toolName") === "goal_wait") {
      return blockTool(ctx, "goal_wait is disabled by Codeflare policy.");
    }
  });
}

export default finalizeToolExposure;
