import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Exact source identities from integrity-verified, reviewed npm archives.
// Reverse every owned replacement and verify the pristine digest on repeat runs.
const layouts = [
  {
    path: 'ask-user-question.ts',
    sha256: '3259729a00ba3fcab4b626b8525fb5b25c76a9583c1b97d51d0e1c6aedad3c26',
    replacements: [
      ['import type { ExtensionAPI, ExtensionContext, Theme }',
        'import { withQuestionnaireDeadline } from "./codeflare-question-timeout.mjs";\nimport type { ExtensionAPI, ExtensionContext, Theme }'],
      ['\tSession: SessionModule["QuestionnaireSession"];',
        '\tSession: SessionModule["QuestionnaireSession"];\n\tdeadline: { start(expire: () => void, cancel: () => void): void };'],
      ['const { ctx, typed, itemsByTab, collapseKey, canReopenWhileHidden, sessionRef, Session } = config;',
        'const { ctx, typed, itemsByTab, collapseKey, canReopenWhileHidden, sessionRef, Session, deadline } = config;'],
      ['\t\tsessionRef.current = session;\n\t\treturn session.component;',
        '\t\tsessionRef.current = session;\n\t\tdeadline.start(() => session.submitDefaults(), () => session.cancel());\n\t\treturn session.component;'],
      ['async function resolveUndefinedResult(ctx: ExtensionContext, typed: QuestionParams)',
        'async function resolveUndefinedResult(ctx: ExtensionContext, typed: QuestionParams, deadline: { dialogs(ui: unknown): DialogUI })'],
      ['return buildQuestionnaireResponse(await runRpcQuestionnaire(ctx.ui, typed), typed);',
        'return buildQuestionnaireResponse(await runRpcQuestionnaire(deadline.dialogs(ctx.ui), typed), typed);'],
      ['\t\t\t// Emit event for external listeners (e.g., notification plugins)',
        '\t\t\treturn withQuestionnaireDeadline(typed, _signal, async (deadline) => {\n\t\t\t// Emit event for external listeners (e.g., notification plugins)'],
      ['return runRpcPath(pi, ctx.ui, typed);', 'return runRpcPath(pi, deadline.dialogs(ctx.ui), typed);'],
      ['\t\t\t\t\t\tSession: QuestionnaireSession,', '\t\t\t\t\t\tSession: QuestionnaireSession,\n\t\t\t\t\t\tdeadline,'],
      ['return resolveUndefinedResult(ctx, typed);', 'return resolveUndefinedResult(ctx, typed, deadline);'],
      ['\t\t\t\temitAskUserBlockedEvent(pi, false);\n\t\t\t}\n\t\t},',
        '\t\t\t\temitAskUserBlockedEvent(pi, false);\n\t\t\t}\n\t\t\t});\n\t\t},'],
    ],
  },
  {
    path: 'state/questionnaire-session.ts',
    sha256: '1e0daccd2238b38e5c27179753ec7f379a84471058c8e5e873e78e4bf8d6f24a',
    replacements: [
      ['import type { Theme }', 'import { defaultQuestionnaireAnswers } from "../codeflare-question-timeout.mjs";\nimport type { Theme }'],
      ['\tdispatch(data: string): void {', `\tcancel(): void {
\t\tthis.commit({ kind: "cancel" });
\t}

\tsubmitDefaults(): void {
\t\tconst notes = new Map(this.state.notesByTab);
\t\tif (this.state.notesVisible) notes.set(this.state.currentTab, this.notesInput.getExpandedText?.() ?? this.notesInput.getText());
\t\tthis.done({
\t\t\tanswers: defaultQuestionnaireAnswers(this.questions, [...this.state.answers.values()]).map(answer =>
\t\t\t\tnotes.has(answer.questionIndex) ? { ...answer, notes: notes.get(answer.questionIndex) } : answer),
\t\t\tcancelled: false,
\t\t\tglobalNote: notes.get(this.questions.length),
\t\t});
\t}

\tdispatch(data: string): void {`],
    ],
  },
];
const candidateDigests = {
  'ask-user-question.ts': 'd565f9fde43a04e6fe071ea6e0c31f16ca740bffd60b3895e9e03f785b6dd559',
  'state/questionnaire-session.ts': 'b64f47c1416aaa9d55fa5af322e2c1f2968f6e6ebe042ea91e7f2e0880f03c3c',
};
const reviewedLayouts = new Map([
  ['2.12.0', layouts],
  ['2.13.8', layouts.map(layout => ({
    ...layout,
    sha256: candidateDigests[layout.path],
    replacements: layout.path !== 'ask-user-question.ts' ? layout.replacements
      : layout.replacements.flatMap(([before, after]) => {
        switch (before) {
          case '\tSession: SessionModule["QuestionnaireSession"];':
            return [
              ['\tsessionRef: SessionRef;\n\tSession: SessionModule["QuestionnaireSession"];\n}) {',
                '\tsessionRef: SessionRef;\n\tSession: SessionModule["QuestionnaireSession"];\n\tdeadline: { start(expire: () => void, cancel: () => void): void };\n}) {'],
              ['\tpresentation: Presentation;\n\tSession: SessionModule["QuestionnaireSession"];\n}): Promise<QuestionnaireResult | undefined> {',
                '\tpresentation: Presentation;\n\tSession: SessionModule["QuestionnaireSession"];\n\tdeadline: { start(expire: () => void, cancel: () => void): void };\n}): Promise<QuestionnaireResult | undefined> {'],
            ];
          case 'const { ctx, typed, itemsByTab, collapseKey, canReopenWhileHidden, sessionRef, Session } = config;':
            return [['const { ctx, typed, itemsByTab, collapseKey, canReopenWhileHidden, presentation, sessionRef, Session } = config;',
              'const { ctx, typed, itemsByTab, collapseKey, canReopenWhileHidden, presentation, sessionRef, Session, deadline } = config;']];
          case '\t\t\t\t\t\tSession: QuestionnaireSession,':
            return [['mountQuestionnaire({ ctx, typed, itemsByTab, collapseKey, presentation: p, Session: QuestionnaireSession });',
              'mountQuestionnaire({ ctx, typed, itemsByTab, collapseKey, presentation: p, Session: QuestionnaireSession, deadline });']];
          default:
            return [[before, after]];
        }
      }),
  }))],
]);
// 2.15 introduces a first-answer-wins channel shared by terminal and inbound
// answers. Keep that gate: timeout/cancel go through the real session done path.
reviewedLayouts.set('2.15.0', [
  {
    path: 'ask-user-question.ts',
    sha256: 'f9c13238db876203522b28a4a392976b7775e326424f93f6fd62ec7fdf13deb9',
    replacements: [
      layouts[0].replacements[0],
      ['\tsessionRef: SessionRef;\n\topen: OpenQuestionnaire;\n\tSession: SessionModule["QuestionnaireSession"];',
        '\tsessionRef: SessionRef;\n\topen: OpenQuestionnaire;\n\tSession: SessionModule["QuestionnaireSession"];\n\tdeadline: { start(expire: () => void, cancel: () => void): void };'],
      ['\tpresentation: Presentation;\n\topen: OpenQuestionnaire;\n\tSession: SessionModule["QuestionnaireSession"];',
        '\tpresentation: Presentation;\n\topen: OpenQuestionnaire;\n\tSession: SessionModule["QuestionnaireSession"];\n\tdeadline: { start(expire: () => void, cancel: () => void): void };'],
      ['\t\tSession,\n\t} = config;', '\t\tSession,\n\t\tdeadline,\n\t} = config;'],
      layouts[0].replacements[3],
      layouts[0].replacements[4],
      layouts[0].replacements[5],
      ['async function runTuiPath(pi: ExtensionAPI, ctx: ExtensionContext, typed: QuestionParams, open: OpenQuestionnaire)',
        'async function runTuiPath(pi: ExtensionAPI, ctx: ExtensionContext, typed: QuestionParams, open: OpenQuestionnaire, deadline: { start(expire: () => void, cancel: () => void): void; dialogs(ui: unknown): DialogUI })'],
      ['\t\t\t\t\tSession: QuestionnaireSession,', '\t\t\t\t\tSession: QuestionnaireSession,\n\t\t\t\t\tdeadline,'],
      ['return await resolveUndefinedResult(ctx, typed);', 'return await resolveUndefinedResult(ctx, typed, deadline);'],
      ['\t\t\tconst viaRpc =', '\t\t\treturn withQuestionnaireDeadline(typed, _signal, async (deadline) => {\n\t\t\tconst viaRpc ='],
      ['return await runRpcPath(pi, ctx.ui, typed, toolCallId);', 'return await runRpcPath(pi, deadline.dialogs(ctx.ui), typed, toolCallId);'],
      ['return await runTuiPath(pi, ctx, typed, open);', 'return await runTuiPath(pi, ctx, typed, open, deadline);'],
      ['\t\t\t\tanswers.close(open);\n\t\t\t}\n\t\t},', '\t\t\t\tanswers.close(open);\n\t\t\t}\n\t\t\t});\n\t\t},'],
    ],
  },
  { ...layouts[1], sha256: '0b452327088858ac04cd1c7000f45a9301ae48a6b4a3b18d147d8068804bcccd' },
]);
// Command contexts do not have executeTool. Reuse the package's two hosts
// without registering a second tool or accepting out-of-band tool answers.
const commandQuestion = `
export async function askCommandQuestion(pi: ExtensionAPI, ctx: ExtensionContext, question: QuestionData, signal: AbortSignal) {
	if (!ctx.hasUI || signal.aborted) return;
	const typed = normalizeQuestionParams({ questions: [question] });
	if (!validateQuestionnaire(typed).ok) return;
	const id = crypto.randomUUID();
	return withQuestionnaireDeadline(typed, signal, async deadline => {
		if (signal.aborted) return rejectWithoutUi();
		emitAskUserPromptEvent(pi, typed, id);
		if (ctx.mode === "rpc" && hasDialogUI(ctx.ui)) return runRpcPath(pi, deadline.dialogs(ctx.ui), typed, id);
		const open = new OpenQuestionnaire(id, typed.questions, "tui");
		return runTuiPath(pi, ctx, typed, open, deadline);
	});
}
`;
const commandEdits = [
  ['import { type OpenQuestionnaire, registerAnswerChannel }', 'import { OpenQuestionnaire, registerAnswerChannel }'],
  ['export { buildQuestionnaireResponse, buildToolResult };', 'export { buildQuestionnaireResponse, buildToolResult };\n' + commandQuestion],
];
// 2.16.0 adds terminal wait status; the timeout integration points are unchanged.
reviewedLayouts.set('2.16.0', [
  ...reviewedLayouts.get('2.15.0').map(layout => layout.path === 'ask-user-question.ts'
    ? { ...layout, sha256: '0e36031c28193d6e137ddce1177af5356e81a4f76faf0232efabb4646d423f3b',
      replacements: [...layout.replacements, ...commandEdits],
      upgrade: { sha256: 'f9405da78a0171cbf334a3f1d1cc360910594f030a7fbcf36b3747ea74937ea1', replacements: commandEdits } }
    : layout),
  {
    path: 'index.ts',
    sha256: 'b02f8592949f3709f5fb585d79643577b4e6421f6b1e3ec3603ebc7715ac5a1d',
    replacements: [['export default function (pi: ExtensionAPI)',
      'export { askCommandQuestion } from "./ask-user-question.ts";\n\nexport default function (pi: ExtensionAPI)']],
  },
  // The header is presentation only. Its length must not reject a valid batch.
  {
    path: 'tool/types.ts',
    sha256: '8fb488b02c914383bb2b47aff338c1b309f8bf14af5e4f450bbbfbe09530a6e1',
    replacements: [
      ['export const MAX_HEADER_LENGTH = 16;', 'export const SUGGESTED_HEADER_LENGTH = 16;'],
      ['\t\tmaxLength: MAX_HEADER_LENGTH,\n\t\tdescription: `MAX ${MAX_HEADER_LENGTH} CHARACTERS — hard limit, requests over the limit are rejected. Very short chip/tag',
        '\t\tdescription: `Aim for ${SUGGESTED_HEADER_LENGTH} characters or fewer. Short chip/tag'],
    ],
  },
  // REQ-AGENT-158: package hooks run after the managed tool filter. Keep
  // headless removal, but let capability own activation in interactive runs.
  {
    path: 'reconcile.ts',
    sha256: 'e296d215027f677a35ad6f5ad090f14a5848b0278778148ef823dca307e19f75',
    replacements: [
      ['\t} else if (ctx.hasUI && !hasTool) {\n\t\tpi.setActiveTools([...active, ASK_USER_QUESTION_TOOL_NAME]);\n\t}',
        '\t} // Codeflare: UI availability alone does not activate an optional tool.'],
    ],
  },
  {
    path: 'rpc-fallback.ts',
    sha256: '11074c840bc13e94cb86817fd14b2d946bb33e46f52180ad456c3183fdb1d7f7',
    replacements: [
      ['export type DialogUI = {', 'import { questionnaireDisplay } from "./codeflare-question-timeout.mjs";\n\nexport type DialogUI = {'],
      ['select: (title: string, options: string[])', 'select: (title: string, options: string[], display?: string)'],
      ['input: (title: string, placeholder?: string)', 'input: (title: string, placeholder?: string, display?: string)'],
      ['const title = `${header}${q.question}${buildPreviewBlock(q)}`;',
        'const prompt = header + q.question;\n\tconst title = prompt + buildPreviewBlock(q);\n'
        + '\tconst firstPreviewLabel = q.options[0].preview ? prompt.length + "\\n\\n--- 1. ".length : 0;'],
      ['await ui.select(title, options);', 'await ui.select(title, options, questionnaireDisplay(header.length, q.options[0].label, 0, 0, firstPreviewLabel, prompt.length));'],
      [[
        'const typed = await ui.input(',
        '\t\t\t`${header}${q.question}\\n\\n${q.options.map(formatOptionLine).join("\\n")}\\n\\n${t("rpc.custom_answer_title", CUSTOM_ANSWER_TITLE)}`,',
        '\t\t\t"",',
        '\t\t);',
      ].join('\n'),
        '\t\tconst reference = header + q.question + "\\n\\n";\n\t\tconst suffix = "\\n\\n" + t("rpc.custom_answer_title", CUSTOM_ANSWER_TITLE);\n'
        + '\t\tconst referenceChoices = q.options.map(formatOptionLine);\n'
        + '\t\tconst typed = await ui.input(reference + referenceChoices.join("\\n") + suffix, "",\n'
        + '\t\t\tquestionnaireDisplay(header.length, q.options[0].label, reference.length, suffix.length, 0, prompt.length, referenceChoices.map(choice => choice.length)));'],
      ['\t\tMULTI_SELECT_PLACEHOLDER,\n\t);', '\t\tMULTI_SELECT_PLACEHOLDER,\n\t\tquestionnaireDisplay(header.length, q.options[0].label, header.length + q.question.length + 2),\n\t);'],
    ],
  },
]);
const digest = source => createHash('sha256').update(source).digest('hex');
function replaceOnce(source, before, after, path) {
  if (source.split(before).length !== 2) throw new Error(`Questionnaire source layout changed: ${path}`);
  return source.replace(before, after);
}
function transform(source, layout) {
  const hash = digest(source);
  if (hash === layout.sha256 || hash === layout.upgrade?.sha256) {
    const edits = hash === layout.sha256 ? layout.replacements : layout.upgrade.replacements;
    return edits.reduce((text, [before, after]) => replaceOnce(text, before, after, layout.path), source);
  }
  const pristine = [...layout.replacements].reverse()
    .reduce((text, [before, after]) => replaceOnce(text, after, before, layout.path), source);
  if (digest(pristine) !== layout.sha256) throw new Error(`Questionnaire source digest changed: ${layout.path}`);
  return source;
}

export function patchQuestionnaireTimeout(root) {
  const destination = join(root, 'codeflare-question-timeout.mjs');
  const manifestPath = join(root, 'package.json');
  const manifestInfo = lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!manifestInfo?.isFile() || manifestInfo.isSymbolicLink()) throw new Error(`Unsafe questionnaire source path: ${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const selectedLayouts = reviewedLayouts.get(manifest.version);
  if (manifest.name !== '@juicesharp/rpiv-ask-user-question' || !selectedLayouts) {
    throw new Error(`Unsupported questionnaire package identity/version; expected @juicesharp/rpiv-ask-user-question ${[...reviewedLayouts.keys()].join(' or ')}`);
  }
  for (const path of [...selectedLayouts.map(layout => join(root, layout.path)), destination]) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info && path === destination) continue;
    if (!info?.isFile() || info.isSymbolicLink()) throw new Error(`Unsafe questionnaire source path: ${path}`);
  }
  // Validate every artifact before any installed-package mutation.
  const files = selectedLayouts.map(layout => ({ path: join(root, layout.path),
    source: transform(readFileSync(join(root, layout.path), 'utf8'), layout) }));
  const helper = fileURLToPath(new URL('./rpiv-question-timeout.mjs', import.meta.url));
  copyFileSync(helper, destination);
  for (const file of files) writeFileSync(file.path, file.source);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('usage: patch-rpiv-question-timeout.mjs QUESTIONNAIRE_PACKAGE_ROOT');
  patchQuestionnaireTimeout(process.argv[2]);
}
