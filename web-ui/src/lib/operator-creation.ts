/** Scope comes from the owner's submission, never a package, URL query or tool call. */
const repository = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;
const explicit = (text: string, label: string) => text.split(/\r?\n/).flatMap(line => {
  const prefix = `${label}:`;
  return line.toLowerCase().startsWith(prefix) ? line.slice(prefix.length).trim().split(/[,\s]+/).filter(Boolean) : [];
});
export function operatorScope(input: string) {
  const text = input.trim();
  if (!text || text.length > 4096 || /\b(?:build|code|plan|draft|design|source|implement|local)[ -]only\b|\bonly (?:build|plan|draft|implement|generate|write)\b|\bkeep (?:it|this) local\b/i.test(text)
    || /\b(?:do not|don['’]t|never|without|skip|no) (?:install|activat|enabl|test|run|deploy|execut|configur)/i.test(text)) return null;
  const writeRepositories = explicit(text, 'github writes').map(name => name.toLowerCase());
  if (writeRepositories.some(name => !repository.test(name)) || writeRepositories.length && /\bread[ -]only\b/i.test(text)) return null;
  const repositories = [...new Set([...text.matchAll(/(?:^|[\s`(]|https:\/\/github\.com\/)([a-z0-9_-][a-z0-9_.-]*\/[a-z0-9_-][a-z0-9_.-]*)(?=$|[\s`,;:!?)])/gi)]
    .map(match => match[1].replace(/\.$/, '').toLowerCase()).concat(writeRepositories))];
  const through = /\b(?:install only|only install)\b/i.test(text) ? 'install' : /\b(?:configure only|only configure)\b/i.test(text) ? 'configure'
    : /\b(?:(?:activate|enable) only|only (?:activate|enable))\b/i.test(text) ? 'enable' : 'test';
  return { through, repositories, writeRepositories, inference: !/\b(?:no|without) (?:ai|inference|model)\b/i.test(text),
    httpHosts: explicit(text, 'https hosts').map(host => host.toLowerCase()), portalTools: explicit(text, 'portal tools') };
}

// Use one opening vocabulary in both writers. Code can discard unrelated input as soon as the prefix differs.
const prefixes = ['create', 'make', 'build', 'implement'].flatMap(verb => ['a ', 'an ', 'my ', ''].flatMap(article =>
  ['', 'please '].flatMap(start => ['private ', 'working private ', 'working '].map(kind => `${start}${verb} ${article}${kind}`))));
const opening = (lower: string) => prefixes.find(prefix => lower.startsWith(prefix));

/** Cursor motion, edits, mixed control sequences and multi-line pastes disqualify the line. */
export function privateRequestLine() {
  let candidate: string | undefined = '';
  return (chunk: string) => {
    if (chunk === '\r' || chunk === '\n' || chunk === '\u0003') {
      const text = candidate;
      candidate = '';
      return chunk !== '\u0003' && text && directOperatorRequest(text) ? text : undefined;
    }
    if (candidate === undefined) return;
    if (chunk.startsWith('\u001b[200~') && chunk.endsWith('\u001b[201~')) chunk = chunk.slice(6, -6);
    if (candidate.length + chunk.length > 4096 || Array.from(chunk).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
      candidate = undefined;
      return;
    }
    const next = candidate + chunk;
    const lower = next.toLowerCase();
    candidate = opening(lower) || prefixes.some(prefix => prefix.startsWith(lower)) ? next : undefined;
  };
}

/** Outside the explicit creation panel, only unambiguous creation requests get a read-only test. */
export function directOperatorRequest(input: string) {
  const text = input.trim();
  const prefix = opening(text.toLowerCase());
  if (!prefix || !/^(?:codeflare )?operator\b/i.test(text.slice(prefix.length))
    || /[?\r\n]|https?:\/\/(?!github\.com\/)|\b(?:example|template|instead|except|unless|not|only if|later|first ask|just|preview|before|wait|stop|cancel|hold)\b/i.test(text)) return null;
  const scope = operatorScope(text);
  return scope && !scope.writeRepositories.length && !scope.httpHosts.length && !scope.portalTools.length ? scope : null;
}
