import { WorkerEntrypoint } from 'cloudflare:workers';
import type { DispatcherApplication } from '../../../operators/distribution';

/** The only upstream in this fixture is a synthetic release. Scope comes from loopback props. */
export class FixtureBriefSource extends WorkerEntrypoint {
  async fetch(request: Request) {
    const { principal, generation } = this.ctx.props as { principal: string; generation: number };
    if (generation !== 1 || request.method !== 'GET' || request.url !== `https://api.github.com/repos/${principal}/releases/latest`) {
      return new Response(null, { status: 403 });
    }
    return Response.json({ tag_name: 'v3', draft: false, prerelease: false, body: `Fix for ${principal}.` });
  }
}

// Minimal application code. The function is serialized into the private child, never
// invoked in the host. A caller supplies only the current step, not a workflow stack.
type BriefStep = { repository: string } & (
  | { kind: 'prepare' }
  | { kind: 'tool'; name: 'read_release' }
  | { kind: 'settled'; evidence: { tag: string; body: string }; answer: { summary: string; quote: string } }
);
async function releaseBrief(step: BriefStep, sourceReader: Fetcher) {
  const { repository } = step;
  const source = `https://api.github.com/repos/${repository}/releases/latest`;
  if (step.kind === 'prepare') return Response.json({ instructions: `Cite a published release for ${repository}`,
    tools: [{ name: 'read_release', description: `Read the latest stable release for ${repository}` }] });
  if (step.kind === 'tool' && step.name === 'read_release') {
    const response = await sourceReader.fetch(source);
    if (!response.ok) return new Response(null, { status: response.status });
    const release = await response.json<{ tag_name: string; body: string; draft: boolean; prerelease: boolean }>();
    if (release.draft !== false || release.prerelease !== false) throw new Error('Unpublished');
    return Response.json({ tag: release.tag_name, body: release.body });
  }
  if (step.kind !== 'settled') return new Response(null, { status: 403 });
  const { summary, quote } = step.answer;
  if (typeof summary !== 'string' || !summary.trim() || typeof quote !== 'string' || !quote.trim()
    || !step.evidence.body.includes(quote)) return new Response(null, { status: 422 });
  return Response.json({ repository, source, tag: step.evidence.tag, summary, quote });
}

// Package code runs exclusively inside the Loader. Inspect the actual child-visible surface,
// not the parent loader configuration. No Customer/OperatorActivity or Flue facet here.
export const briefBundle: DispatcherApplication = { schemaVersion: 3, sourceCommit: 'a'.repeat(40), compatibilityDate: '2026-09-10',
  compatibilityFlags: ['nodejs_compat'], mainModule: 'brief.js', modules: { 'brief.js': { js: `
    import { application } from './codeflare-dispatcher-v1.js';
    const brief = ${releaseBrief.toString()};
    let used = false;
    export default { async fetch(request, env) {
      if (used || Object.keys(env).join() !== 'OPERATOR' || request.headers.has('authorization') ||
          request.headers.has('cf-access-jwt-assertion')) throw Error('Child state or authority leaked');
      used = true;
      const value = await request.json();
      if (value.kind === 'scoped') {
        return application({ plan: async () => ({ kind: 'complete', result: { isolated: true }, checkpoint: null }) })
          .fetch(new Request(request.url, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ kind: 'prepare', initialData: { settings: { sourceResponseBytes: 512 } } }) }), env);
      }
      if (value.kind === 'handler-failure') {
        const fail = () => {
          if (value.fault === 'serialization') return { private: 1n };
          if (value.fault === 'syntax') throw new SyntaxError('PRIVATE_SYNTAX');
          if (value.fault === 'type') throw new TypeError('PRIVATE_TYPE');
          if (value.fault === 'range') throw new RangeError('PRIVATE_RANGE');
          throw Object.defineProperties({}, { message: { get() { throw Error('PRIVATE_GETTER'); } },
            name: { get() { throw Error('PRIVATE_GETTER'); } } });
        };
        return application({ plan: fail, tool: fail }).fetch(new Request(request.url, { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: value.phase, args: {},
            initialData: { settings: { sourceResponseBytes: 512 } } }) }), env);
      }
      if (value.kind === 'probe') {
        let denied = false;
        try { const r = await fetch('https://unbound.invalid/'); denied = !r.ok; } catch { denied = true; }
        return Response.json({ denied, input: value, bindings: Object.keys(env) });
      }
      return brief(value, env.OPERATOR);
    }};` } } };
