export type ReviewScopeMode = "diff" | "all";

export type ReviewScopeContract = {
  mode: ReviewScopeMode;
  workSet: "changed-hunks-and-direct-invalidations" | "whole-requested-tree";
};

export function scopeContract(mode: ReviewScopeMode): ReviewScopeContract {
  return {
    mode,
    workSet: mode === "diff" ? "changed-hunks-and-direct-invalidations" : "whole-requested-tree",
  };
}

// Admission and the isolated Bash guard must interpret the same root declarations.
export function reviewerRepositories(prompt: string): string[] {
  const labels = prompt.matchAll(/^(?:Project|Repository) root:[ \t]*(\/[^\r\n]*)/gm);
  const assignments = prompt.matchAll(/^repo=(\/[^\r\n]*?)(?=[ \t]+(?:scope|review_range|pr|head)=|$)/gm);
  return [...labels, ...assignments].map(match => match[1]!);
}

function parseReviewScope(args: string): { mode?: ReviewScopeMode; error?: string } {
  const modes = new Set<ReviewScopeMode>();
  for (const token of args.split(/\s+/)) {
    if (token === "--diff" || token === "--scope=diff") modes.add("diff");
    else if (token === "--all" || token === "--scope=all") modes.add("all");
    else if (token.startsWith("--scope=")) return { error: `Unsupported review scope: ${token}` };
  }
  if (modes.size > 1) return { error: "Conflicting review scope flags: choose diff or all." };
  return { mode: [...modes][0] };
}

export function resolveReviewScope(args: string): ReviewScopeMode | undefined {
  return parseReviewScope(args).mode;
}

export function reviewScopeFlagError(args: string): string | undefined {
  return parseReviewScope(args).error;
}

export default function reviewScopeExtension(_pi?: unknown): void {
  // Shared pure scope contract imported by Pi command and boundary extensions.
}
