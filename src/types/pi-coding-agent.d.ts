// Ambient declaration for the container-only Pi coding-agent SDK.
//
// The Pi extensions under preseed/agents/pi/extensions/ are reached by the root
// `tsc --noEmit` because src tests import them (e.g.
// src/__tests__/lib/review-enforcement.test.ts). The SDK
// (`@earendil-works/pi-coding-agent`) is not installed with the backend
// dependencies. A separate Pi CI check checks Review against the declarations
// in the lock-matched SDK. This file only supplies the backend-facing subset.
//
// Only the surface the reached extensions use is modelled. Members are loosely
// typed (the real SDK is far richer); the command-handler signature IS typed so
// the handler parameters are contextually typed and noImplicitAny is satisfied.
declare module "@earendil-works/pi-coding-agent" {
  import type { Static, TSchema } from "typebox";

  export type NotifyLevel = "info" | "warning" | "error";

  export function loadSkills(options: {
    cwd: string;
    agentDir: string;
    includeDefaults: boolean;
    skillPaths: string[];
  }): { skills: Array<{ name: string; description: string; filePath: string; disableModelInvocation: boolean }> };

  export interface ExtensionUIDialogOptions {
    signal?: AbortSignal;
    timeout?: number;
    blockedKind?: "permission" | "question" | "auth";
  }

  export interface ExtensionContext {
    cwd: string;
    hasUI: boolean;
    mode: string;
    sessionManager: {
      getSessionFile(): string | undefined;
      getHeader(): { parentSession?: string } | null;
      getBranch(): Record<string, any>[];
      getEntries(): Record<string, any>[];
      [key: string]: any;
    };
    ui: {
      confirm(title: string, message: string, options?: unknown): Promise<boolean>;
      select(title: string, options: string[], opts?: ExtensionUIDialogOptions): Promise<string | undefined>;
      notify(message: string, level?: NotifyLevel): void;
      [key: string]: any;
    };
    [key: string]: any;
  }

  export type ExtensionCommandContext = ExtensionContext;

  // Only the fields read by Review at the actionable turn boundary are modelled.
  export interface TurnEndEvent {
    type: "turn_end";
    outcome: "completed" | "aborted" | "error";
    message: { role: "assistant"; content: Array<{ type: string }> }
      | { role: "user" | "toolResult" | "system" };
    toolResults: Array<{ toolCallId: string; toolName: string; isError: boolean }>;
    entries: unknown[];
  }

  export interface TurnEndEventResult {
    entries?: unknown[];
    continue?: boolean;
  }

  export interface AgentToolResult<T> {
    content: Array<{ type: "text"; text: string } | { type: "image"; [key: string]: any }>;
    details: T;
    isError?: boolean;
  }

  export interface ToolDefinition<TParams extends TSchema = TSchema, TDetails = unknown> {
    name: string;
    label: string;
    description: string;
    parameters: TParams;
    execute(toolCallId: string, params: Static<TParams>, signal: AbortSignal | undefined,
      onUpdate: ((result: AgentToolResult<TDetails>) => void) | undefined, ctx: ExtensionContext): Promise<AgentToolResult<TDetails>>;
    [key: string]: any;
  }

  export interface ExtensionAPI {
    registerCommand(
      name: string,
      config: {
        description: string;
        getArgumentCompletions?: (prefix: string) => any;
        handler: (args: string, ctx: ExtensionCommandContext) => void | Promise<void>;
      },
    ): void;
    registerTool<TParams extends TSchema = TSchema, TDetails = unknown>(tool: ToolDefinition<TParams, TDetails>): void;
    events: {
      emit(channel: string, data: unknown): void;
      on(channel: string, handler: (data: unknown) => void): () => void;
    };
    on(event: string, handler: (event: any, ctx: ExtensionContext) => any): void | (() => void);
    sendMessage(message: { customType: string; content: string; display?: boolean; details?: unknown },
      options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" }): void;
    appendEntry<T = unknown>(customType: string, data?: T): void;
    getAllTools(): Array<{
      name: string;
      sourceInfo?: { path: string; source: string; [key: string]: any };
      [key: string]: any;
    }>;
    [key: string]: any;
  }
}
