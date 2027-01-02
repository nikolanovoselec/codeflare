/** Scope comes from the owner's submission, never a package, URL query or tool call. */
const repository = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;
const creationVerbs = ['create', 'make', 'build', 'implement'];
const reportAction = /(?:reports?|(?:notify|alert|tell) me|let me know)/;
const report = new RegExp(String.raw`\b${reportAction.source} (?:when|if)\b`, 'i');
const reportIntent = new RegExp(String.raw`(?:^|\s)${reportAction.source}\s`, 'i');
const inlineJob = new RegExp(String.raw`^(?:and\s+)?(?:also\s+)?(?:(?:to|that|which)\s+)?(?:${reportAction.source}|reads?|monitors?|checks?|lists?|reviews?|summarizes?|watch(?:es)?)\b`, 'i');
const inlineTarget = /^(?:for|(?:to|that|which)\s+\S.*\s(?:for|in|on|to))(?:\s+(?:the\s+)?(?:github\s+)?repo(?:sitory)?)?\s*[`(]?$/i;
const inlineField = /^(?:repo(?:sitory)?:|github writes:)\s*[`(]?$/i;
const explicit = (text: string, label: string) => text.split(/\r?\n/).flatMap(line => {
  const prefix = `${label}:`;
  return line.toLowerCase().startsWith(prefix) ? line.slice(prefix.length).trim().split(/[,\s]+/).filter(Boolean) : [];
});
export function operatorScope(input: string) {
  const original = input.trim();
  if (!original || original.length > 4096) return null;
  // Package acquisition is not runtime egress. Only a separate, final source field or
  // the explicit creation prefix selects a repository. Never infer it from the job.
  const prefix = opening(original.toLowerCase()) ?? '';
  const from = prefix ? /^(?:codeflare[ \t]+)?operator[ \t]+from[ \t]+https:\/\/github\.com\/(\S+)/i.exec(original.slice(prefix.length)) : null;
  const field = /(?:^|\n|[.!][ \t]+)operator[ \t]+source:[ \t]*(?:https:\/\/github\.com\/)?(\S+)$/i.exec(original);
  const githubSource = (field?.[1] ?? from?.[1])?.toLowerCase();
  if (githubSource && (!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/.test(githubSource)
    || githubSource.endsWith('.') || githubSource.endsWith('.git'))) return null;
  const repositoryRef = /(?:^|[\s`(]|https:\/\/github\.com\/)([a-z0-9_-][a-z0-9_.-]*\/[a-z0-9_-][a-z0-9_.-]*)(?=$|[\s`,;:!?)])/gi;
  let text = field ? original.slice(0, field.index).trim() : original;
  if (from) {
    if (field) return null;
    const job = original.slice(prefix.length + from[0].length);
    // Require a distinct job or target before the first runtime repository.
    // A later report instruction cannot authorize an earlier package choice.
    const next = job.search(repositoryRef);
    if (next >= 0) {
      const lead = job.slice(0, next).trim();
      if (!inlineJob.test(lead) && !inlineTarget.test(lead) && !inlineField.test(lead)) return null;
    }
    text = `${prefix}operator${job}`;
  }
  // Any source clause left after consuming one is malformed or ambiguous. Never
  // let the destination collector turn an unconsumed source into runtime access.
  if (!text || /\boperator\s+(?:from|source)\b/i.test(text)) return null;
  // A condition can describe the report, never permission to install or run. Do not
  // infer which action it modifies if the same instruction also names a lifecycle step.
  const lifecycle = /\b(?:install\w*|configur\w*|enabl\w*|activat\w*|deploy\w*|start\w*|test\w*|run|runs|running|execut\w*)\b/i;
  const fieldVerb = /^(?:(?:build|download|install|deploy|start|test)(?:s|ing)?|(?:configur|enabl|activat|execut)(?:es?|ing)|run(?:s|ning)?|verify(?:ing)?)$/;
  const conditional = /\b(?:when|if|provided|as long as|subject to|after|until|once(?=\s+(?!and\b)\w))\b/i;
  const requestTarget = /(?:^|\s)(?:operator\s+for|repo(?:sitory)?|read|monitor)\s+[`(]?$/i;
  const reportTarget = /\b(?:reports?|when|if)\s+(?:there\s+(?:are|is)\s+)?(?:no\s+)?(?:releases?|issues?|pull requests?|updates?|changes?|results?)\s+(?:in|from|for|on)\s+(?:the\s+)?((?:github\s+)?repo(?:sitory)?\s+)?[`(]?$/i;
  // Treat conjunctions as list separators. A following instruction like “read owner/repo”
  // still ends the list because “read” is not followed by a separator.
  const modeList = /\bmodes?:?\s+(?:[`(]?[\w.-]+(?:\/[\w.-]+[`)]?[\s,;]+|[`)]?\s*[,;]\s*))*[`(]?$/i;
  const conjunction = /(?:[,;]\s*|\s)(?:and|or)\s+/gi;
  // Line wrapping and punctuation inside values such as v1.2 do not end a prerequisite.
  const destinations = new Set<string>();
  for (const sentence of text.split(/[.!](?=\s|$)/)) {
    const fields: string[] = [];
    const prose = sentence.replace(/^(repo(?:sitory)?|github writes):[ \t]+.+$/gim, (line, label: string) => {
      const names = explicit(line, label.toLowerCase()).map(name => name.toLowerCase());
      if (!names.length || !names.every(name => repository.test(name))) return line;
      fields.push(...names);
      return ' ';
    });
    // A complete release report can end with separate fields. If removing a field
    // changes the middle of the instruction, keep it visible to the approval check.
    const prerequisite = conditional.test(prose.replace(report, ''));
    const timing = prose.search(conditional);
    // A leading lifecycle verb is ambiguous even with an unknown second word.
    // Keep rejecting download/install without treating Acme/Test as an action.
    if (timing >= 0 && fields.some(name => {
      const [first, second] = name.split('/');
      return fieldVerb.test(first) && (lifecycle.test(first) || (fieldVerb.test(second) && lifecycle.test(second)));
    })) return null;
    const trailingReportFields = fields.length > 0 && timing > 0 && sentence.startsWith(prose.trimEnd())
      && reportIntent.test(prose.slice(0, timing))
      && /^after\s+(?:(?:a|each|every|the)\s+)?releases?:?\s*$/i.test(prose.slice(timing));
    const independentFields = !prerequisite || trailingReportFields;
    const instruction = independentFields ? prose : sentence;
    const condition = instruction.search(conditional);
    const conditions = instruction.match(/\b(?:when|if)\b/gi);
    if (conditions && (conditions.length !== 1 || !report.test(instruction))) return null;
    // Only collect the same occurrences we classify as resources. Modes and ambiguous
    // actions stay visible to the lifecycle check and never become destinations.
    const actions = instruction.replace(repositoryRef, (span, name: string, offset: number) => {
      const end = offset + span.length;
      const prefix = instruction.slice(0, end - name.length);
      const suffix = instruction.slice(end);
      const github = /^https:\/\/github\.com\//i.test(span);
      const mode = /^[`)]?\s+(?:(?:output|display)\s+)?modes?\b/i.test(suffix)
        || modeList.test(prefix.replace(conjunction, ', '));
      if (!github && mode) return span;
      const output = /\bresults?\s+in\s+[`(]?$/i.test(prefix);
      if (!github && (output || (condition >= 0 && lifecycle.test(name)))) {
        const target = reportTarget.exec(prefix);
        const emptyReport = !prerequisite && report.test(prefix) && /^[`)]?\s*(?:[,;]|$)/.test(suffix);
        const subject = condition > end && requestTarget.test(prefix)
          && /\b(?:reports?|notify|alert|tell|let me know)\b/i.test(instruction.slice(end, condition));
        if (!subject && !target?.[1] && !(target && emptyReport)) return span;
      }
      destinations.add(name.replace(/\.$/, '').toLowerCase());
      return ' ';
    });
    if (condition >= 0 && lifecycle.test(actions)) return null;
    if (independentFields) {
      for (const name of fields) destinations.add(name);
    }
  }
  // Check surrounding clauses separately; never join fragments into a new instruction.
  // An explicit choice of repo-free packaging is not a request to skip an action.
  // Require the end of the sentence so “without a repository write” stays restrictive.
  const qualifiers = /\b(?:(?:without (?:a |an )?|with no )(?:(?:git|github) )?repo(?:sitory)?(?=\s*(?:[.!]|$))|read[ -]only|(?:no|without) (?:ai|inference|model)|(?:when|if) there (?:are|is) no (?=releases?\b|issues?\b|pull requests?\b|updates?\b|changes?\b|results?\b))\b/i;
  const ceiling = /\b(?:(install|configure|enable|activate) only|only (install|configure|enable|activate))\b/gi;
  const restriction = /\b(?:only|disabled|inactive|uninstalled|unconfigured|off|nothing else|just|except|unless|otherwise|before|wait|stop|later|hold|ask me|not|never|without|skip|no|don['’]t|avoid|leave|defer|refrain)\b/i;
  const reserved = /\b(?:keep (?:it|this) local|(?:i will|i['’]ll|let me|i want to) (?:handle|do|take care of|install|configure|activate|enable|test|run)|myself|up to me)\b/i;
  if (reserved.test(text)) return null;
  let bound: string | undefined;
  for (const clause of text.split(qualifiers)) {
    const [limit, extra] = clause.matchAll(ceiling);
    if (extra || (limit && bound)) return null;
    if (!limit) {
      if (restriction.test(clause)) return null;
      continue;
    }
    if (restriction.test(clause.slice(0, limit.index)) || restriction.test(clause.slice(limit.index + limit[0].length))) return null;
    bound = (limit[1] ?? limit[2]).toLowerCase();
  }
  const writeRepositories = explicit(text, 'github writes').map(name => name.toLowerCase());
  if (writeRepositories.some(name => !repository.test(name)) || writeRepositories.length && /\bread[ -]only\b/i.test(text)) return null;
  for (const name of writeRepositories) destinations.add(name);
  const repositories = [...destinations];
  const through = bound === 'install' || bound === 'configure' ? bound : bound ? 'enable' : 'test';
  return { through, repositories, writeRepositories, ...(githubSource && { githubSource }), inference: !/\b(?:no|without) (?:ai|inference|model)\b/i.test(text),
    httpHosts: explicit(text, 'https hosts').map(host => host.toLowerCase()), portalTools: explicit(text, 'portal tools') };
}

// Freeze order at the user gesture, before hashing, network requests or session checks.
let lastSubmission = 0;
export function newOperatorSubmission(generation: number) {
  lastSubmission = Math.max(lastSubmission + 1, Math.floor((performance.timeOrigin + performance.now()) * 1000));
  return `${generation}.${lastSubmission}.${crypto.randomUUID()}`;
}

// A trusted click or key alone isn't a submission (e.g. completion selection). Bind only
// the matching synchronous send; never edit a draft or attach to a later callback.
export function bindOperatorSend(editor: { onSend?: (text: string, ...args: unknown[]) => unknown }, text: string,
  generation: number, delegate: (submission: string) => void, gesture: Event) {
  const original = editor.onSend;
  const manage = operatorManagementRequest(text);
  if (!original || !manage && !directOperatorRequest(text)) return;
  const restore = () => { if (editor.onSend === send) editor.onSend = original; };
  function send(value: string, ...args: unknown[]) {
    restore();
    if (!gesture.eventPhase || value !== text || args.some(arg => arg !== undefined)) return original!.call(editor, value, ...args);
    const submission = newOperatorSubmission(generation);
    const result = original!.call(editor, `${text}\n[codeflare-${manage ? 'proposal' : 'request'}:${submission}]`, ...args);
    // Pi Web returns false for a rejected or undispatched prompt. A receipt must refer to this send.
    void Promise.resolve(result).then(accepted => { if (accepted === true) delegate(submission); }, () => {});
    return result;
  }
  editor.onSend = send;
  // Native dispatch may run microtasks between capture and the editor's target listener.
  setTimeout(restore, 0);
}

// Use one opening vocabulary in both writers. Code can discard unrelated input as soon as the prefix differs.
const prefixes = creationVerbs.flatMap(verb => ['a ', 'an ', 'my ', ''].flatMap(article =>
  ['', 'please '].flatMap(start => ['private ', 'working private ', 'working '].map(kind => `${start}${verb} ${article}${kind}`))));
const opening = (lower: string) => prefixes.find(prefix => lower.startsWith(prefix));

// This opens a review channel only. It never grants a private install, run, or admin action.
const managementPrefixes = ['add', 'install', 'import', 'activate', 'enable', 'deactivate', 'disable', 'remove', 'delete',
  'upgrade', 'update', 'adapt', 'repair', 'configure', 'reconfigure', 'rename', 'set up', 'change', 'manage', 'schedule',
  'start', 'stop', 'cancel', 'continue', 'resume', 'test', 'run', 'inspect', 'check', 'show', 'list', 'find', 'search',
  'diagnose', 'submit', 'review', 'approve', 'publish', 'withdraw', 'unpublish', 'grant', 'revoke', 'reset', 'register']
  .flatMap(verb => [`${verb} `, `please ${verb} `]);
export function operatorManagementRequest(input: string): boolean {
  const text = input.trim().toLowerCase();
  return text.length <= 4096 && managementPrefixes.some(prefix => text.startsWith(prefix))
    && /\b(?:operators?|dispatchers?|conductors?|operator catalog)\b/.test(text)
    && !/[?\r\n;|]|\b(?:if|unless|except|not|instead|maybe|example|kubernetes|before|wait|later|hypothetical|dry run)\b/.test(text);
}

/** Cursor motion, edits, mixed control sequences and multi-line pastes disqualify the line. */
export function privateRequestLine() {
  let candidate: string | undefined = '';
  return (chunk: string) => {
    if (chunk === '\r' || chunk === '\n' || chunk === '\u0003') {
      const text = candidate;
      candidate = '';
      return chunk !== '\u0003' && text && (operatorManagementRequest(text) || directOperatorRequest(text)) ? text : undefined;
    }
    if (candidate === undefined) return;
    if (chunk.startsWith('\u001b[200~') && chunk.endsWith('\u001b[201~')) chunk = chunk.slice(6, -6);
    if (candidate.length + chunk.length > 4096 || Array.from(chunk).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
      candidate = undefined;
      return;
    }
    const next = candidate + chunk;
    const lower = next.toLowerCase();
    candidate = opening(lower) || prefixes.some(prefix => prefix.startsWith(lower))
      || managementPrefixes.some(prefix => prefix.startsWith(lower) || lower.startsWith(prefix)) ? next : undefined;
  };
}

/** Outside the explicit creation panel, only unambiguous creation requests get a read-only test. */
export function directOperatorRequest(input: string) {
  const text = input.trim();
  const prefix = opening(text.toLowerCase());
  if (!prefix || !/^(?:codeflare[ \t]+)?operator\b/i.test(text.slice(prefix.length))
    || /[?\r\n]|https?:\/\/(?!github\.com\/)|\b(?:example|template|instead|except|unless|not|only if|later|first ask|just|preview|before|wait|stop|cancel|hold)\b/i.test(text)) return null;
  const scope = operatorScope(text);
  return scope && !scope.writeRepositories.length && !scope.httpHosts.length && !scope.portalTools.length ? scope : null;
}
