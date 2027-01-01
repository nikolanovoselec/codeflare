import { readFileSync, openSync, closeSync, readSync, fstatSync, lstatSync, realpathSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PolicyContext } from "./guard-helpers";

export type RegisteredTool = { name: string; description?: string };

export type ToolActivationPi = {
  getActiveTools(): string[];
  getAllTools(): RegisteredTool[];
  setActiveTools(names: string[]): void;
};

type SessionEntry = { type?: string; customType?: string; data?: unknown };
export type SessionContext = PolicyContext & {
  sessionManager?: {
    getSessionFile?(): string | undefined;
    getHeader?(): { parentSession?: unknown } | null | undefined;
    getBranch?(): SessionEntry[];
    getEntries?(): SessionEntry[];
  };
};
type InitialToolFilterPi = ToolActivationPi & {
  on(event: string, handler: (event: unknown, ctx: SessionContext) => void): void;
  events?: { emit(channel: string, data: unknown): void };
};

export const SUBMIT_REVIEW_TRIAGE = "submit_review_triage";
export const REQUEST_REVIEW_TRIAGE_EXPOSURE = "codeflare:review-triage-exposure";
export type ReviewTriageExposureRequest = { ctx: SessionContext; includeTriage(): void };

export type CapabilityMatch = {
  kind: "tool" | "skill";
  name: string;
  description: string;
  filePath?: string;
  nextAction:
    | { action: "activate-tool"; name: string }
    | { action: "read-skill"; path: string };
};

type CapabilityCandidate = Omit<CapabilityMatch, "nextAction">;

// Pi loads every TypeScript file in the extensions directory. This support
// module therefore exports a side-effect-free extension as well as its helpers.
export default function capabilityHelpersExtension(): void {}

const CORE_TOOL_NAMES = [
  "read",
  "bash",
  "edit",
  "write",
  "capability",
  // Upstream registers these only in children, independently of ordinary tools.
  "ask_parent",
  "notify_parent",
] as const;

const TOOL_ACTIVATION_GROUPS: Readonly<Record<string, readonly string[]>> = {
  subagent: ["subagent", "get_subagent_result", "steer_subagent"],
};
const GOAL_STATE_ENTRY_TYPE = "goal-state";
const PLAN_STATE_ENTRY_TYPE = "plan-mode-state";
const INLINE_EDIT_RESULT_TOOL = "codeflare_submit_inline_result";
const DISABLED_TOOL_NAMES = new Set(["goal_wait", "smart_compact"]);

export function isToolDisabledByPolicy(name: string): boolean {
  return DISABLED_TOOL_NAMES.has(name);
}
const GOAL_TERMINAL_TOOLS = ["goal_complete", "goal_blocked", "goal_progress"] as const;
const PLAN_HELPER_TOOLS = ["plan_mode_question", "plan_mode_complete"] as const;

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function initialActiveTools(pi: ToolActivationPi): string[] {
  const registered = new Set(pi.getAllTools().map((tool) => tool.name));
  return CORE_TOOL_NAMES.filter((name) => registered.has(name) && !DISABLED_TOOL_NAMES.has(name));
}

export function isExclusiveActiveTool(activeTools: ReadonlySet<string>, toolName: string): boolean {
  return activeTools.size === 1 && activeTools.has(toolName);
}

type GoalToolVisibility = "always" | "after-first-goal";

export function resolveAgentDir(
  override = process.env.PI_CODING_AGENT_DIR,
  home = homedir(),
): string {
  if (!override) return join(home, ".pi", "agent");
  if (override === "~") return home;
  if (override.startsWith("~/") || (process.platform === "win32" && override.startsWith("~\\"))) {
    return join(home, override.slice(2));
  }
  return override;
}

function configuredGoalToolVisibility(): GoalToolVisibility | undefined {
  try {
    const agentDir = resolveAgentDir();
    const parsed = JSON.parse(readFileSync(join(agentDir, "pi-goal.json"), "utf8"));
    return parsed?.toolVisibility === "always" || parsed?.toolVisibility === "after-first-goal"
      ? parsed.toolVisibility
      : undefined;
  } catch {
    return undefined;
  }
}

function sessionEntries(ctx: SessionContext): SessionEntry[] {
  try {
    return ctx.sessionManager?.getBranch?.() ?? ctx.sessionManager?.getEntries?.() ?? [];
  } catch {
    return [];
  }
}

function latestCustomEntry(ctx: SessionContext, customType: string): SessionEntry | undefined {
  return sessionEntries(ctx).filter((entry) => (
    entry.type === "custom" && entry.customType === customType
  )).at(-1);
}

function latestGoalStatus(ctx: SessionContext): string | undefined {
  const latest = latestCustomEntry(ctx, GOAL_STATE_ENTRY_TYPE);
  if (!latest?.data || typeof latest.data !== "object") return undefined;
  const goal = Reflect.get(latest.data, "goal");
  if (!goal || typeof goal !== "object") return undefined;
  const id = Reflect.get(goal, "id");
  const status = Reflect.get(goal, "status");
  return typeof id === "string" && id.length > 0 && typeof status === "string"
    ? status
    : undefined;
}

function registeredTools(pi: ToolActivationPi, names: readonly string[]): string[] {
  const registered = new Set(pi.getAllTools().map((tool) => tool.name));
  return unique([...names]).filter((name) => registered.has(name) && !DISABLED_TOOL_NAMES.has(name));
}

function activePlanTools(pi: ToolActivationPi, ctx: SessionContext): string[] | undefined {
  const latest = latestCustomEntry(ctx, PLAN_STATE_ENTRY_TYPE);
  if (!latest?.data || typeof latest.data !== "object" || Reflect.get(latest.data, "enabled") !== true) {
    return undefined;
  }
  const policy = Reflect.get(latest.data, "workflowToolPolicy");
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) return initialActiveTools(pi);
  const kind = Reflect.get(policy, "kind");
  const allowedNames = Reflect.get(policy, "allowedNames");
  if ((kind !== "automatic" && kind !== "explicit") || typeof Reflect.get(policy, "resolved") !== "boolean"
    || !Array.isArray(allowedNames) || !allowedNames.every((name) => typeof name === "string")) return initialActiveTools(pi);
  if (kind === "explicit") {
    const desiredNames = Reflect.get(policy, "desiredNames");
    if (!Array.isArray(desiredNames) || !desiredNames.every((name) => typeof name === "string")) return initialActiveTools(pi);
  }
  return registeredTools(pi, [...allowedNames, ...PLAN_HELPER_TOOLS]);
}

function reviewTriageAllowed(ctx: SessionContext, active: ReadonlySet<string>, planActive: boolean): boolean {
  return !ctx.sessionManager?.getHeader?.()?.parentSession && !planActive
    && !isExclusiveActiveTool(active, INLINE_EDIT_RESULT_TOOL);
}

// A Git boundary can open Review after the run's initial filter has fired.
export function exposeReviewTriageInCurrentRun(pi: ToolActivationPi, ctx: SessionContext): void {
  if (reviewTriageAllowed(ctx, new Set(pi.getActiveTools()), activePlanTools(pi, ctx) !== undefined)) {
    activateRegisteredTools(pi, [SUBMIT_REVIEW_TRIAGE]);
  }
}

export function registerInitialToolFilter(
  pi: InitialToolFilterPi,
  goalToolVisibility: () => GoalToolVisibility | undefined = configuredGoalToolVisibility,
): void {
  const alwaysVisible = goalToolVisibility() === "always";
  const goalTools = () => registeredTools(pi, [...initialActiveTools(pi), ...GOAL_TERMINAL_TOOLS]);
  pi.on("before_agent_start", (_event, ctx) => {
    const activeBeforeFilter = new Set(pi.getActiveTools());
    // Inline Chat deliberately narrows the provider to one host-owned result tool.
    // The final exposure filter runs later and must not replace that exclusive mode.
    if (isExclusiveActiveTool(activeBeforeFilter, INLINE_EDIT_RESULT_TOOL)) return;
    const parentSession = ctx.sessionManager?.getHeader?.()?.parentSession;
    // The native child allowlist already admitted this exclusive scoped tool.
    // Preserve it and existing parent channels; never activate an absent tool.
    if (typeof parentSession === "string" && parentSession.length > 0 && activeBeforeFilter.has("transcript_trim")
      && [...activeBeforeFilter].every(name => ["transcript_trim", "ask_parent", "notify_parent"].includes(name))) return;
    const planTools = activePlanTools(pi, ctx);
    const tools = (planTools ?? (alwaysVisible || latestGoalStatus(ctx) !== undefined
      ? goalTools() : initialActiveTools(pi))).filter(name => name !== SUBMIT_REVIEW_TRIAGE);
    if (reviewTriageAllowed(ctx, activeBeforeFilter, planTools !== undefined)) {
      // Query the live owner on the session's event bus; independently loaded
      // extensions need not share JavaScript module state.
      const request: ReviewTriageExposureRequest = { ctx, includeTriage: () => { tools.push(SUBMIT_REVIEW_TRIAGE); } };
      pi.events?.emit(REQUEST_REVIEW_TRIAGE_EXPOSURE, request);
    }
    pi.setActiveTools(registeredTools(pi, tools));
  });
}

export function activationGroup(name: string): string[] {
  return [...(TOOL_ACTIVATION_GROUPS[name] ?? [name])];
}

export function activateRegisteredTools(pi: ToolActivationPi, requested: string[]): string[] {
  const registered = new Set(pi.getAllTools().map((tool) => tool.name));
  const active = pi.getActiveTools();
  const activeSet = new Set(active);
  const added = unique(requested).filter((name) => (
    registered.has(name) && !DISABLED_TOOL_NAMES.has(name) && !activeSet.has(name)
  ));
  if (added.length > 0) pi.setActiveTools([...active, ...added]);
  return added;
}

const STOP_WORDS = new Set("a an the and or to of for in on with by from please can could would should i we you my our me us it this that these those help need want".split(" "));

function tokens(value: string): string[] {
  return [...new Set((value.normalize("NFKC").replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((term) => !STOP_WORDS.has(term)))];
}

function purpose(description: string): string {
  const first = description.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
  return (first.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? first).replace(/\s+/g, " ").trim();
}

export function cleanCapabilityText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
}

export function clipCapabilityText(value: string, limit: number): string {
  const points = [...value];
  return points.length <= limit ? value : `${points.slice(0, limit - 1).join("")}…`;
}

export function parseCapabilityQuery(value: string): { query: string; kind?: "tool" | "skill" } {
  const query = value.trim();
  const prefix = query.match(/^(tool|skill):/i);
  return prefix
    ? { query: query.slice(prefix[0].length).trim(), kind: prefix[1].toLowerCase() as "tool" | "skill" }
    : { query };
}

export type SkillCandidate = { name: string; description: string; filePath: string };
export type LoadedSkill = SkillCandidate & {
  disableModelInvocation: boolean;
  sourceInfo: { scope: string; origin: string };
};

// Hermes gives all three mutations the same generic first sentence. Describe
// the operation for ranking and display, but only for tools Pi actually lists.
const discoveryPurposes = new Map([
  ["memory_search", "Recall saved preferences and durable facts from Hermes memory."],
  ["memory_add", "Save or remember a new durable fact or preference in Hermes memory."],
  ["memory_replace", "Correct or update a saved preference or fact in Hermes memory."],
  ["memory_remove", "Forget a preference or delete a saved fact from Hermes memory."],
  ["smart_recall", "Recall project continuity, prior decisions, files and attempts."],
]);

export function searchCapabilities(input: {
  query: string;
  tools: RegisteredTool[];
  skills?: SkillCandidate[];
  limit?: number;
}): CapabilityMatch[] {
  const { query, kind } = parseCapabilityQuery(input.query);
  const candidates: CapabilityCandidate[] = [
    ...input.tools.map((tool) => ({
      kind: "tool" as const, name: tool.name,
      description: discoveryPurposes.get(tool.name) ?? tool.description ?? "",
    })),
    ...(input.skills ?? []).map((skill) => ({ kind: "skill" as const, ...skill })),
  ].filter((candidate) => (!kind || kind === candidate.kind) && !DISABLED_TOOL_NAMES.has(candidate.name));
  const order = (a: CapabilityCandidate, b: CapabilityCandidate) => {
    const left = `${a.kind}:${a.name}`, right = `${b.kind}:${b.name}`;
    return left < right ? -1 : left > right ? 1 : 0;
  };
  const limit = Math.max(0, Math.min(input.limit ?? 3, 3));
  const exact = candidates.filter((candidate) => candidate.name.normalize("NFKC").toLowerCase() === query.normalize("NFKC").toLowerCase());
  const result = (candidate: CapabilityCandidate): CapabilityMatch => ({
    ...candidate,
    description: clipCapabilityText(cleanCapabilityText(purpose(candidate.description)), 100),
    nextAction: candidate.kind === "tool"
      ? { action: "activate-tool", name: candidate.name }
      : { action: "read-skill", path: candidate.filePath! },
  });
  if (exact.length > 0) return exact.sort(order).slice(0, limit).map(result);
  // The exact managed mode is a wrapper lookup; natural Operator requests still go to authoring.
  if (query.toLowerCase() === "operator-build") {
    return candidates.filter(candidate => candidate.kind === "skill" && candidate.name === "safe-local-checks").slice(0, limit).map(result);
  }

  const terms = tokens(query);
  if (terms.length === 0) return [];
  // Exact names won above. A shared word alone should not route deployment
  // to credentials or repository graph queries to the Todo execution graph.
  const taskGraph = terms.some(term => term === "task" || term === "tasks");
  // A Dispatcher is distinct from a Kubernetes controller or an existing
  // Review invocation. Generic verbs like “create” do not select an operator.
  const recurringReview = terms.includes("renovate") && terms.some(term => ["review", "reviewer", "assess"].includes(term))
    && (terms.some(term => ["hourly", "daily", "scheduled"].includes(term))
      || (terms.includes("every") && terms.some(term => ["hour", "hours", "day", "days"].includes(term))))
    && !terms.some(term => ["configure", "configuration"].includes(term));
  const dispatcher = terms.some(term => term === "dispatcher" || term === "dispatchers") || recurringReview;
  const operator = terms.some(term => term === "operator" || term === "operators")
    && !terms.some(term => term === "kubernetes" || term === "k8s")
    && !(terms.includes("review") && (terms.includes("run") || terms.includes("existing")));
  const skillTerms = new Map([
    ["operator-authoring", recurringReview ? "renovate reviewer review assess hourly daily scheduled every"
      : "operator authoring dispatcher" + (operator && terms.includes("portal") ? " mcp portal" : "")],
    ["deploy-credentials", "credentials"],
    ["execution-graph", taskGraph ? "execution graph" : "execution"],
    // Distinctive mode terms that do not fit in the compact skill description.
    ["safe-local-checks", "safe-local-checks oxlint eslint biome prettier yaml json typebox consistency preseed" + (terms.includes("test") || terms.includes("tests") ? " missing test dependencies setup" : "")],
  ]);
  const prepared = candidates.filter(candidate => candidate.kind !== "skill"
    || candidate.name !== "operator-authoring" || dispatcher || operator).map((candidate) => ({
    candidate,
    name: tokens(candidate.kind === "skill" ? skillTerms.get(candidate.name) ?? candidate.name : candidate.name),
    summary: tokens(purpose(candidate.description)),
    full: tokens(candidate.description),
  }));
  const matches = (term: string, values: string[]): "exact" | "prefix" | undefined => {
    if (values.includes(term)) return "exact";
    if (term.length < 4) return undefined;
    return values.some((value) => value.length >= 4 && (value.startsWith(term) || term.startsWith(value)))
      ? "prefix"
      : undefined;
  };
  const rarity = new Map(terms.map((term) => {
    const frequency = prepared.filter(({ full, name }) => matches(term, [...name, ...full])).length;
    return [term, 1 + Math.log2((prepared.length + 1) / (frequency + 1))];
  }));
  const scored = prepared.map(({ candidate, name, summary, full }) => {
    let score = 0, matched = 0, nameHits = 0, strong = 0, strongestRarity = 0;
    for (const term of terms) {
      const weight = rarity.get(term)!;
      const nameMatch = matches(term, name);
      const summaryMatch = matches(term, summary);
      const fullMatch = matches(term, full);
      if (nameMatch) {
        score += (nameMatch === "exact" ? 12 : 8) * weight;
        matched++; nameHits++; strong++; strongestRarity = Math.max(strongestRarity, weight);
      } else if (summaryMatch) {
        score += (summaryMatch === "exact" ? 6 : 4) * weight;
        matched++; strong++; strongestRarity = Math.max(strongestRarity, weight);
      } else if (fullMatch) {
        score += (fullMatch === "exact" ? 3 : 2) * weight;
        matched++; strongestRarity = Math.max(strongestRarity, weight);
      }
    }
    return { candidate, score, matched, nameHits, strong, strongestRarity };
  }).filter((item) => (
    item.score >= 6
    && (item.strong > 0 || item.matched >= 2 || item.strongestRarity >= 2)
  ));
  const best = Math.max(0, ...scored.map(({ score }) => score));
  const ranked = scored
    .filter((item) => item.score >= Math.max(6, best * 0.4))
    // Prefer full query coverage in the name or purpose over incidental matches in examples.
    .sort((a, b) => Number(b.strong === terms.length) - Number(a.strong === terms.length)
      || b.score - a.score || b.nameHits - a.nameHits || order(a.candidate, b.candidate))
    .map((item) => item.candidate);
  return ranked.slice(0, limit).map(result);
}

export function formatCapabilityMatches(matches: CapabilityMatch[]): string {
  let limit = 100;
  const render = () => matches.map((match, index) => {
    const label = index === 0 ? "Recommended" : "Alternative";
    const purposeText = limit ? `: ${clipCapabilityText(match.description, limit)}` : "";
    const summary = `${label} ${match.kind} ${cleanCapabilityText(match.name)}${purposeText}`;
    if (index > 0) return summary;
    const next = match.nextAction.action === "read-skill"
      ? `read(${JSON.stringify(match.nextAction.path)})`
      : `capability({name:${JSON.stringify(match.nextAction.name)}}), then use its exposed schema`;
    return `${summary}\nNext: ${next}`;
  }).join("\n");
  let text = render();
  while ([...text].length > 600 && limit > 0) { limit--; text = render(); }
  return text;
}

function readSkillPolicy(agentDir: string): Map<string, boolean> {
  const policy = new Map<string, boolean>();
  let fd: number | undefined;
  try {
    const file = join(realpathSync(agentDir), "capability-skill-policy.json");
    if (realpathSync(file) !== file) return policy;
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    const maximum = 1024 * 1024;
    if (!stat.isFile() || stat.size > maximum) return policy;
    const buffer = Buffer.alloc(stat.size + 1);
    let used = 0;
    while (used < buffer.length) {
      const count = readSync(fd, buffer, used, buffer.length - used, null);
      if (!count) break;
      used += count;
    }
    if (used > maximum) return policy;
    const value = JSON.parse(buffer.subarray(0, used).toString("utf8"));
    if (value?.version !== 1 || !Array.isArray(value.skills)) return policy;
    for (const entry of value.skills) {
      if (!entry || typeof entry.name !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name)
        || entry.path !== `skills/${entry.name}/SKILL.md` || typeof entry.modelInvocable !== "boolean"
        || policy.has(entry.name)) return new Map();
      policy.set(entry.name, entry.modelInvocable);
    }
    return policy;
  } catch {
    return new Map();
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function learnedSkillPath(agentDir: string, name: string): string | undefined {
  // Hermes trims edges before truncating; only a truncated slug may end in '-'.
  if (name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name.length === 64 ? name.replace(/-$/, "") : name)) {
    return resolve(agentDir, "pi-hermes-memory", "skills", name, "SKILL.md");
  }
}

export async function liveLearnedSkills(snapshot: readonly SkillCandidate[], loadedNames: ReadonlySet<string>,
  saved: ReadonlyMap<string, string>, agentDir = resolveAgentDir()): Promise<SkillCandidate[]> {
  const stable = snapshot.filter(skill => skill.filePath !== learnedSkillPath(agentDir, skill.name));
  const live = snapshot.filter(skill => skill.filePath === learnedSkillPath(agentDir, skill.name));
  for (const [name, filePath] of saved) {
    if (!loadedNames.has(name)) live.push({ name, filePath, description: "" });
  }
  const canonical = live.filter(({ filePath }) => {
    try {
      return realpathSync(filePath) === filePath && lstatSync(filePath).isFile();
    } catch { return false; }
  });
  if (!canonical.length) return stable;
  const { loadSkills } = await import("@earendil-works/pi-coding-agent");
  const expected = new Map(canonical.map(skill => [skill.filePath, skill.name]));
  const refreshed = loadSkills({ cwd: agentDir, agentDir, includeDefaults: false, skillPaths: [...expected.keys()] }).skills;
  return [...stable, ...refreshed.filter(skill => !skill.disableModelInvocation && expected.get(skill.filePath) === skill.name)
    .map(({ name, description, filePath }) => ({ name, description, filePath }))];
}

export function eligibleSkillSnapshot(skills: readonly LoadedSkill[], trusted: boolean, agentDir = resolveAgentDir()): SkillCandidate[] {
  const policy = readSkillPolicy(agentDir);
  return skills.filter((skill) => {
    if (skill.sourceInfo.scope === "project" && !trusted) return false;
    if (!skill.disableModelInvocation) return true;
    if (skill.sourceInfo.scope !== "user" || skill.sourceInfo.origin !== "top-level" || policy.get(skill.name) !== true) return false;
    try {
      return realpathSync(skill.filePath) === join(realpathSync(agentDir), "skills", skill.name, "SKILL.md");
    } catch { return false; }
  }).map(({ name, description, filePath }) => ({ name, description, filePath }));
}
