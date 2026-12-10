import { randomUUID } from 'node:crypto';

// Image-owned policy for the reviewed RPIV questionnaire; no SDK or UI replacement.
export const QUESTIONNAIRE_TIMEOUT_MS = 300_000;

export function defaultQuestionnaireAnswers(questions, completed) {
  return questions.map((question, questionIndex) => completed.find(answer => answer.questionIndex === questionIndex)
    ?? (question.multiSelect
      ? { questionIndex, question: question.question, kind: 'multi', answer: null, selected: [question.options[0].label], automatic: true }
      : { questionIndex, question: question.question, kind: 'option', answer: question.options[0].label, automatic: true,
        preview: question.options[0].preview || undefined }));
}

// The pinned RPC fallback knows the exact header, first label and localized
// input suffix boundaries. Carry offsets only, never different answer strings.
export function questionnaireDisplay(headerLength, firstLabel, referenceOffset = 0, suffixLength = 0, previewLabelOffset = 0,
  questionEnd = referenceOffset ? referenceOffset - 2 : undefined, referenceLengths = []) {
  const marker = /[ \t]*\(recommended\)$/i.exec(firstLabel);
  return [headerLength, marker ? referenceOffset + 3 + marker.index : 0, marker?.[0].length ?? 0, suffixLength,
    marker && previewLabelOffset ? previewLabelOffset + marker.index : 0,
    ...(questionEnd === undefined ? [] : [questionEnd, ...referenceLengths])].join(',');
}

export async function withQuestionnaireDeadline(params, signal, run) {
  const cancelled = () => ({ content: [{ type: 'text', text: 'User declined to answer questions' }],
    details: { answers: [], cancelled: true } });
  if (signal?.aborted) return cancelled();
  const controller = new AbortController();
  let timer;
  let deadlineAt;
  let expired = false;
  let cancelTui;
  const abort = () => { controller.abort(); cancelTui?.(); };
  signal?.addEventListener('abort', abort, { once: true });
  const start = (expire = () => {}, cancel) => {
    cancelTui = cancel;
    if (controller.signal.aborted) { cancel?.(); return; }
    if (deadlineAt !== undefined) return;
    deadlineAt = Date.now() + QUESTIONNAIRE_TIMEOUT_MS;
    timer = setTimeout(() => {
      expired = true;
      // RPC must release its original native wait; TUI must use its real done path.
      controller.abort();
      expire();
    }, QUESTIONNAIRE_TIMEOUT_MS);
  };
  const answeredDialogs = [];
  const dialogs = ui => {
    const wait = async (method, title, input, display) => {
      if (controller.signal.aborted) return Promise.resolve(undefined);
      start();
      const token = process.env.CODEFLARE_PI_WEB_DAEMON === '1' ? randomUUID() : undefined;
      const tag = token ? `[cf-question:${token}${display ? `;${display}` : ''}]` : '';
      const answer = await ui[method](tag + title, input,
        { signal: controller.signal, timeout: Math.max(1, deadlineAt - Date.now()) });
      if (token && typeof answer === 'string') {
        const reply = answer.trim();
        // The RPC select always appends its custom-answer choice last.
        const customChoice = method === 'select' && (answer === input.at(-1)
          || (/^\d+\.?$/.test(reply) && parseInt(reply, 10) === input.length));
        if (!customChoice && (reply || (method === 'input' && input === '1,3; custom answer'))) answeredDialogs.push(token);
      }
      return answer;
    };
    return { select: (title, options, display) => wait('select', title, options, display),
      input: (title, placeholder, display) => wait('input', title, placeholder, display) };
  };
  try {
    const result = await run({ start, dialogs });
    if (!expired) return answeredDialogs.length && result.details?.cancelled === false
      ? { ...result, details: { ...result.details, codeflareDialogIds: answeredDialogs } } : result;
    const answers = defaultQuestionnaireAnswers(params.questions, result.details.answers);
    return {
      content: [{ type: 'text', text: 'Automatic questionnaire timeout after five minutes, not a user response or authorization. '
        + 'Kept completed answers and selected option 1 for unanswered questions.\n' + JSON.stringify(answers)
        + (result.details.globalNote ? `\nGlobal note: ${result.details.globalNote}` : '') }],
      details: { ...result.details, answers, cancelled: false, automatic: true,
        ...(answeredDialogs.length && { codeflareDialogIds: answeredDialogs }) },
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    cancelTui = undefined;
  }
}
