import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const vibe = '(ctx.mode === "rpc" && process.env.CODEFLARE_PI_WEB_DAEMON === "1")';
const layouts = [
  ['advisor/command.ts', 'a04a548261a5c42722e7d7fc6690bc7de070424f53e322149974ef19dc6dea2e', [
    ['export function registerAdvisorCommand(pi: ExtensionAPI): void {', `// Pi Web's stock select accepts at most 24 unique strings, including navigation.
async function pickAdvisorInWeb(ctx: ExtensionContext, title: string, items: SelectItem[]) {
	const pageSize = 22;
	const pages = Math.ceil(items.length / pageSize);
	const previous = "← Previous page";
	const next = "Next page →";
	let page = 0;
	while (page >= 0 && page < pages) {
		const start = page * pageSize;
		const choices = new Map(items.slice(start, start + pageSize).map((item, index) =>
			[\`\${start + index + 1}. \${item.label.slice(0, 960)}\`, item.value] as const));
		const answer = await ctx.ui.select(pages === 1 ? title : \`\${title} (\${page + 1}/\${pages})\`,
			[...choices.keys(), ...(page > 0 ? [previous] : []), ...(page + 1 < pages ? [next] : [])]);
		if (answer === previous && page > 0) page--;
		else if (answer === next && page + 1 < pages) page++;
		else return answer === undefined ? undefined : choices.get(answer);
	}
}

export function registerAdvisorCommand(pi: ExtensionAPI): void {`],
    ['const choice = await showAdvisorPicker(ctx, buildModelItems(availableModels, currentKey));', `const inWeb = ${vibe};
			const items = buildModelItems(availableModels, currentKey);
			const choice = inWeb
				? await pickAdvisorInWeb(ctx, "Advisor Tool", items.map(item => item.value === NO_ADVISOR_VALUE
					? item : { ...item, label: \`\${item.value} — \${item.label}\` }))
				: await showAdvisorPicker(ctx, items);`],
    ['const effortResult = await showEffortPicker(\n\t\t\t\t\tctx,\n\t\t\t\t\tbuildEffortItems(picked),\n\t\t\t\t\tgetAdvisorEffort(),\n\t\t\t\t\tDEFAULT_EFFORT,\n\t\t\t\t);', `const items = buildEffortItems(picked);
				const effortResult = inWeb
					? await pickAdvisorInWeb(ctx, "Reasoning Level", items)
					: await showEffortPicker(ctx, items, getAdvisorEffort(), DEFAULT_EFFORT);
				if (inWeb && !effortResult) return;`],
  ]],
  ['advisor/handlers.ts', 'fb385d4f88878ede951fff7f135d435554eded2b6722fe6bcd450bc24ff01621',
    ['disabled', 'restored'].map(key => [
      `if (opts.notify && ctx.hasUI) ctx.ui.notify(opts.notify.${key}, "info");`,
      `if (opts.notify && ctx.hasUI && !${vibe}) ctx.ui.notify(opts.notify.${key}, "info");`,
    ])],
  ['advisor/restore.ts', 'c2411345b202d4e946ad469f4918cca7e3e051d95f3744924c51d79a0eea80a1', [
    ['if (!ctx.hasUI || restoreAnnounced) return;', `if (!ctx.hasUI || restoreAnnounced || (${vibe} && level === "info")) return;`],
  ]],
];

const digest = source => createHash('sha256').update(source).digest('hex');
function readRegular(path) {
  if (!lstatSync(path).isFile()) throw new Error(`Unsafe RPIV Advisor file: ${path}`);
  return readFileSync(path, 'utf8');
}

export function patchRpivAdvisorPicker(root) {
  const manifest = JSON.parse(readRegular(join(root, 'package.json')));
  if (manifest.name !== '@juicesharp/rpiv-advisor' || !['2.15.0', '2.16.0'].includes(manifest.version)) {
    throw new Error(`RPIV Advisor ${manifest.version} is not qualified for the Vibe picker. Review the candidate, update or retire the compatibility patch, and rerun qualification.`);
  }
  // Validate the complete transform before writing. Reversing a previously applied
  // transform must produce the exact locked upstream source, even after repair.
  const files = layouts.map(([path, sha, replacements]) => {
    const file = join(root, path);
    const source = readRegular(file);
    const pristine = digest(source) === sha;
    const converted = (pristine ? replacements : [...replacements].reverse()).reduce((text, [from, to]) => {
      const [before, after] = pristine ? [from, to] : [to, from];
      if (text.split(before).length !== 2) throw new Error(`RPIV Advisor Vibe picker layout changed: ${path}`);
      return text.replace(before, () => after);
    }, source);
    if (!pristine && digest(converted) !== sha) throw new Error(`RPIV Advisor Vibe picker source changed: ${path}`);
    return { file, source, update: pristine ? converted : source };
  });
  for (const { file, source, update } of files) if (update !== source) writeFileSync(file, update);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('usage: patch-rpiv-advisor-picker.mjs ADVISOR_PACKAGE_ROOT');
  patchRpivAdvisorPicker(process.argv[2]);
}
