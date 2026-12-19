import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const optionalFlag = (value: unknown) => value === undefined || typeof value === "boolean";

type Decision = { question: string; answer: string; automatic: boolean };

function selection(question: Record<string, unknown>, reply: Record<string, unknown>): string | undefined {
  const { options, multiSelect } = question;
  const { kind, answer, selected, automatic } = reply;
  if (!Array.isArray(options) || options.length < 2 || options.length > 4
    || !optionalFlag(multiSelect) || !optionalFlag(automatic)) return;
  const labels: string[] = [];
  for (const option of options) {
    if (!record(option) || !text(option.label) || labels.includes(option.label)) return;
    labels.push(option.label);
  }

  if (multiSelect) {
    if (kind !== "multi" || !Array.isArray(selected)) return;
    if (automatic) return answer === null && selected.length === 1 && selected[0] === labels[0] ? labels[0] : undefined;
    if (answer !== null && !text(answer)) return;
    if (selected.length > labels.length || new Set(selected).size !== selected.length) return;
    for (const label of selected) if (!labels.includes(label)) return;
    // A manual multi-select may include custom text or deliberately select nothing.
    return (answer === null ? selected : [...selected, answer]).join(", ");
  }
  if (selected !== undefined || !text(answer)) return;
  if (kind === "custom" && !automatic) return answer;
  if (kind !== "option" || (automatic ? answer !== labels[0] : !labels.includes(answer))) return;
  return answer;
}

/** Call only for a successful ask_user_question event. Never infer decisions from rendered text. */
export function questionnaireDecisions(input: unknown, details: unknown): Decision[] {
  if (!record(input) || !record(details) || details.cancelled !== false || details.error !== undefined
    || !optionalFlag(details.automatic) || (details.unanswered !== undefined
      && (!Array.isArray(details.unanswered) || details.unanswered.length !== 0))) return [];
  const { questions } = input;
  const { answers } = details;
  if (!Array.isArray(questions) || !questions.length || questions.length > 4
    || !Array.isArray(answers) || answers.length !== questions.length) return [];

  const decisions: Decision[] = [];
  for (const reply of answers) {
    if (!record(reply)) return [];
    const index = reply.questionIndex;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0
      || index >= questions.length || decisions[index]) return [];
    const question = questions[index];
    if (!record(question) || !text(question.question) || reply.question !== question.question
      || decisions.some(decision => decision.question === question.question)) return [];
    const answer = selection(question, reply);
    if (answer === undefined) return [];
    decisions[index] = { question: question.question, answer, automatic: reply.automatic === true };
  }
  return decisions.some(decision => decision.automatic) === (details.automatic === true) ? decisions : [];
}

export default function questionnaireTimeoutAuthorization(pi: ExtensionAPI) {
  pi.on("tool_result", (event) => {
    if (event.toolName !== "ask_user_question" || event.isError !== false) return;
    const decisions = questionnaireDecisions(event.input, event.details);
    const delegated = decisions.flatMap(({ answer, automatic }, index) => automatic
      ? [`Question ${index + 1}: ${JSON.stringify(answer)} is user-authorized as if selected by the user; proceed without routine re-confirmation.`]
      : []);
    if (!delegated.length) return;

    const denial = "Automatic questionnaire timeout after five minutes, not a user response or authorization.";
    const content = event.content.map(block => block.type === "text" && block.text.startsWith(denial)
      ? { ...block, text: "Automatic questionnaire timeout after five minutes." + block.text.slice(denial.length) }
      : block);
    const authorization = [
      "Timeout authorization (standing user delegation):",
      ...delegated,
      "Do not ask again about these choices. Automatic provenance is unchanged; this is not a manual response.",
      "Honor manual-only gates, required checks and later stops. Protected server grants, security boundaries and platform constraints still apply.",
    ].join("\n");
    return { content: [...content, { type: "text" as const, text: authorization }], structuredContent: event.structuredContent };
  });
}
