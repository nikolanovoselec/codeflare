import { randomBytes } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { questionnaireDecisions } from './questionnaire-timeout-authorization.ts';

const modes = ['vitest', 'node-test', 'ts-syntax', 'yaml', 'oxlint', 'eslint', 'biome', 'prettier', 'actionlint', 'shellcheck'];
type Args = { directory?: string; mode: string };
type Plan = { directory: string; mode: string; id: string; ready: boolean; tools: string[]; edits: string[]; peakMiB: number; freeMiB: number };
type Provider = {
  planChecks(directory: string, mode: string): Promise<Plan>;
  prepareChecks(plan: Plan, signal?: AbortSignal): Promise<unknown>;
};

async function target(cwd: string, path = '.') {
  if (typeof path !== 'string' || !path.trim() || isAbsolute(path) || path.split(sep).includes('..') || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) {
    throw Error('Use a relative directory under the working directory.');
  }
  const root = await realpath(cwd);
  const directory = await realpath(resolve(root, path));
  const local = relative(root, directory);
  if (local.split(sep)[0] === '..' || isAbsolute(local) || !(await stat(directory)).isDirectory()) {
    throw Error('Expected a directory inside the workspace.');
  }
  return directory;
}

function question(plan: Plan, path: string) {
  const { mode, tools, edits, peakMiB, freeMiB } = plan;
  const priority = (tool: string) => tool.startsWith(`${mode}@`) ? 0
    : /^(?:@cloudflare\/vitest-plugin|wrangler|@solidjs\/vite-plugin|jsdom)@/.test(tool) ? 1 : 2;
  const packages = tools.length <= 3 ? tools.join(', ')
    : `${tools.length} packages including ${tools.toSorted((a, b) => priority(a) - priority(b)).slice(0, 3).join(', ')} (full list in tool result)`;
  const downloads = packages ? `Install ${packages}.` : 'No downloads.';
  const changes = edits.length ? `Edit ${edits.join(', ')}.` : 'No repository edits.';
  // Distinguish repeated offers for identical plans without retaining a history of answers.
  return { questions: [{ header: 'Local checks', multiSelect: false,
    question: `Prepare ${mode} in ${JSON.stringify(path)} (request ${randomBytes(6).toString('hex')})?`,
    options: [
      { label: 'Yes', description: `${downloads} ${changes} Peak ${peakMiB} MiB; ${freeMiB} MiB free.` },
      { label: 'No', description: 'Skip setup and leave files unchanged.' },
    ],
  }] };
}

const result = (text: string, details: object = {}) => ({ content: [{ type: 'text' as const, text }], details });

export function registerSafeCheckApproval(pi: ExtensionAPI, provider: Provider) {
  type Offer = { session: string; args: Args; plan: Plan; questionnaire: ReturnType<typeof question>; origin?: 'automatic' | 'manual' };
  let pending: Offer | undefined;
  const interactive = (ctx: ExtensionContext) => ctx.hasUI && !pi.getAllTools().some(tool => tool.name === 'ask_parent');
  const clear = () => { pending = undefined; };
  pi.on('session_start', clear);
  pi.on('session_tree', clear);
  pi.on('agent_end', clear);
  pi.on('tool_result', (event, ctx) => {
    if (!pending || event.toolName !== 'ask_user_question') return;
    const offer = pending;
    clear();
    if (offer.origin || event.isError !== false || event.parentToolCallId !== undefined || !interactive(ctx)
      || offer.session !== ctx.sessionManager.getSessionId() || !isDeepStrictEqual(event.input, offer.questionnaire)) return;
    // The managed questionnaire owns the five-minute timer. Its structured result, not prose or tool arguments, carries provenance.
    const [decision] = questionnaireDecisions(event.input, event.details);
    const row = (event.details as { answers?: { kind: string }[] } | undefined)?.answers?.[0];
    if (row?.kind === 'option' && decision?.answer === 'Yes') {
      pending = { ...offer, origin: decision.automatic ? 'automatic' : 'manual' };
    }
  });

  pi.registerTool({
    name: 'prepare_local_checks', label: 'Prepare local checks', defaultActive: false, exposure: 'model-only', executionMode: 'sequential',
    description: 'Plan and prepare missing safe local check dependencies for one project and mode after questionnaire approval.',
    parameters: { type: 'object', additionalProperties: false, required: ['mode'], properties: {
      directory: { type: 'string', description: 'Project directory relative to cwd (default: .)' }, mode: { type: 'string', enum: modes },
    } } as const,
    async execute(_id, args: Args, signal, _update, ctx) {
      const offer = pending;
      clear(); // Spend before any await, including failed or overlapping attempts.
      if (!modes.includes(args.mode) || Object.keys(args).some(key => key !== 'directory' && key !== 'mode')) {
        return { ...result('Supply only a supported mode and optional directory.'), isError: true };
      }
      signal?.throwIfAborted();
      const session = ctx.sessionManager.getSessionId();
      const directory = await target(ctx.cwd, args.directory);
      const plan = await provider.planChecks(directory, args.mode);
      signal?.throwIfAborted();
      if (plan.directory !== directory || plan.mode !== args.mode) throw Error('Unexpected local check target.');
      if (plan.ready) {
        if (args.mode === 'vitest' || args.mode === 'node-test') {
          return result(`No missing supported ${args.mode} packages detected. Run the bounded check to verify collection. `
            + 'If an import already failed, check the owning package, lock, configuration and image support. '
            + 'Do not repeat unchanged setup or use an unapproved installer; report unresolved imports for CI.');
        }
        return result(`${args.mode} is ready. No setup needed.`);
      }
      if (!interactive(ctx)) throw Error('Setup requires an interactive foreground session.');
      // Free space fluctuates; the provider checks available capacity again at preparation.
      if (offer?.origin && offer.session === session && isDeepStrictEqual(offer.args, args)
        && isDeepStrictEqual({ ...offer.plan, freeMiB: plan.freeMiB }, plan)) {
        await provider.prepareChecks(plan, signal);
        return result(`Prepared ${args.mode} with ${offer.origin} approval.`, { automatic: offer.origin === 'automatic' });
      }
      const questionnaire = question(plan, args.directory ?? '.');
      pending = structuredClone({ session, args, plan, questionnaire });
      return result(`Tools: ${plan.tools.join(', ') || 'No downloads.'}\nActivate ask_user_question via capability if needed. Call it with exactly ${JSON.stringify(questionnaire)}\n`
        + 'Only after Yes, repeat prepare_local_checks with the same arguments.', { questionnaire });
    },
  });
}

export default function safeCheckApproval(pi: ExtensionAPI) {
  const image = '/opt/codeflare/safe-checks/provision.mjs';
  registerSafeCheckApproval(pi, {
    planChecks: async (...args) => (await import(image)).planChecks(...args),
    prepareChecks: async (...args) => (await import(image)).prepareChecks(...args),
  });
}
