/**
 * Codeflare Pi /review command.
 *
 * This is the user-invoked review workflow. It is intentionally separate
 * from PR-boundary enforcement: /review reviews a chosen scope; enforcement
 * decides when a PR HEAD must have been reviewed.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { findGitRoot, recallActiveRepo } from "./active-repo-memory";
import { activateRegisteredTools, type ToolActivationPi } from "./capability-helpers";
import { resolveReviewScope, scopeContract, type ReviewScopeContract } from "./review-scope";

function skillPrompt(name: string, fallback: string): string {
  const candidates = [
    join(process.cwd(), ".pi", "agent", "skills", name, "SKILL.md"),
    join("/home/user/.pi/agent/skills", name, "SKILL.md"),
  ];
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  return fallback;
}

function helpText(): string {
  return [
    "USAGE",
    "  /review                                    Show this help",
    "  /review --all  [flags] [scope]             Review the entire codebase",
    "  /review --diff [flags] [scope]             Review the current diff vs base",
    "",
    "FLAGS",
    "  --deep          Include behavioral REQ-vs-code verification guidance",
    "  --verify-high   Include external/second-opinion verification guidance where available",
  ].join("\n");
}

async function sendUserPrompt(pi: ExtensionAPI, ctx: ExtensionCommandContext, message: string): Promise<void> {
  await ctx.waitForIdle();
  const contextSender = (ctx as ExtensionCommandContext & { sendUserMessage?: (content: string) => void | Promise<void> }).sendUserMessage;
  if (typeof contextSender === "function") {
    await contextSender.call(ctx, message);
    return;
  }
  pi.sendUserMessage(message);
}

export type ReviewCommandDecision =
  | { kind: "help" }
  | { kind: "workflow"; command: string; scope: ReviewScopeContract };

export type ReviewDocumentationSurfaceDecision =
  | { kind: "review" }
  | { kind: "no-op"; report: string };

export const REVIEW_EXECUTION = {
  mode: "report-only",
  reviewerDelivery: "return-to-root",
  reviewerFileWrites: false,
  persistenceOwner: "root",
  sourceMutations: false,
  rootOwnedPhases: [7, 8, 9, 10],
} as const;

export function reviewDocumentationSurfaceDecision(
  hasSdd: boolean,
  hasDocumentation: boolean,
): ReviewDocumentationSurfaceDecision {
  return hasSdd && hasDocumentation
    ? { kind: "review" }
    : { kind: "no-op", report: "no-op (vibe-coding mode: no sdd/ or no documentation/)" };
}

export type ReviewWorkflowDecision =
  | { kind: "help" }
  | { kind: "error"; message: string }
  | { kind: "workflow"; command: string; scope: ReviewScopeContract; repo: string };

export function reviewCommandDecision(args: string): ReviewCommandDecision {
  const trimmed = args.trim();
  // Only /review owns these options; /sdd clean shares the scope parser but has different flags.
  const unsupported = trimmed.split(/\s+/).some(token =>
    token.startsWith("--") && token !== "--deep" && token !== "--verify-high" && !resolveReviewScope(token));
  if (unsupported) return { kind: "help" };
  const mode = resolveReviewScope(trimmed);
  if (!mode) return { kind: "help" };
  return { kind: "workflow", command: `/review ${trimmed}`, scope: scopeContract(mode) };
}

export function reviewWorkflowDecision(
  args: string,
  cwd: string,
  rememberedRepo = recallActiveRepo(),
): ReviewWorkflowDecision {
  const decision = reviewCommandDecision(args);
  if (decision.kind === "help") return decision;
  const repo = findGitRoot(cwd) ?? (rememberedRepo ? findGitRoot(rememberedRepo) : undefined);
  if (!repo) return { kind: "error", message: "/review needs an active Git repository." };
  return { ...decision, repo };
}

type ReviewCommandPi = ExtensionAPI & ToolActivationPi;

export async function dispatchReview(
  pi: ReviewCommandPi,
  args: string,
  ctx: ExtensionCommandContext,
  decide: (args: string, cwd: string) => ReviewWorkflowDecision = reviewWorkflowDecision,
): Promise<void> {
  const decision = decide(args, ctx.cwd);
  if (decision.kind === "help") {
    ctx.ui.notify(helpText(), "warning");
    return;
  }
  if (decision.kind === "error") {
    ctx.ui.notify(decision.message, "error");
    return;
  }

  const documentationSurface = reviewDocumentationSurfaceDecision(
    existsSync(join(decision.repo, "sdd")),
    existsSync(join(decision.repo, "documentation")),
  );
  activateRegisteredTools(pi, ["subagent"]);
  const reviewInstructions = [
    skillPrompt("review", "Run the Codeflare multi-phase review workflow for the requested scope and report findings."),
    "",
    "This is the user-invoked /review command, not the PR-boundary enforcement hook.",
    `Project root: ${decision.repo}`,
    `repo=${decision.repo}`,
    `Review execution: ${JSON.stringify(REVIEW_EXECUTION)}`,
    `Documentation lane: ${JSON.stringify(documentationSurface)}`,
    `Resolved scope: ${JSON.stringify(decision.scope)}`,
    `User command: ${decision.command}`,
  ].join("\n");

  await sendUserPrompt(pi, ctx, reviewInstructions);
}

export default function (pi: ReviewCommandPi) {
  pi.registerCommand("review", {
    description: "Run Codeflare review workflow",
    handler: (args, ctx) => dispatchReview(pi, args, ctx),
  });
}
