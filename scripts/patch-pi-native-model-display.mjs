#!/usr/bin/env node
// Reviewed Pi releases retain primary IDs alongside secondary names. Patch presentation
// in both the SDK and CLI bundle without changing routing identity. On 1.7.0,
// also honor an extension's startup abort before the agent reaches inference.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const label = 'model.provider === "codeflare-gateway" ? (model.name || model.id) : model.id';
const bundledLabel = 'model.provider==="codeflare-gateway"?(model.name||model.id):model.id';
const abortBeforePrompt = [
  'try {\n            await this.agent.prompt(messages);',
  'try {\n            if (this._agentRunAbortRequested) return;\n            messages.splice(messages[0]?.role === "system" ? 2 : 1, 0, ...this._pendingNextTurnMessages.splice(0));\n            await this.agent.prompt(messages);',
];
const bundledAbortBeforePrompt = [
  'try{for(await this.agent.prompt(messages);!this._agentRunAbortRequested;)',
  'try{if(this._agentRunAbortRequested)return;messages.splice(messages[0]?.role==="system"?2:1,0,...this._pendingNextTurnMessages.splice(0));for(await this.agent.prompt(messages);!this._agentRunAbortRequested;)',
];
// Keep the original message order, but drain the queue only once startup is accepted.
const prepareNextTurn = [
  'messages.push(...this._pendingNextTurnMessages);\n        this._pendingNextTurnMessages = [];',
  '// Queued nextTurn messages are consumed at accepted startup.',
];
const bundledPrepareNextTurn = [
  'messages.push(...this._pendingNextTurnMessages),this._pendingNextTurnMessages=[];',
  '/* queued nextTurn messages are consumed at accepted startup */',
];
// The signed legacy Hermes adapters claim ownership in their factory. In Pi
// Web, defer only those exact adapters until the foreground conversation binds.
const legacyHermesForeground = [
  '        await factory(load.api);',
  `        const legacyHermes = process.env.CODEFLARE_PI_WEB_DAEMON === "1" &&
            process.env.CODEFLARE_HERMES_PERSISTENCE === "legacy" &&
            resolvedPath === path.join(getAgentDir(), "extensions", "hermes-memory-runtime.ts") &&
            ["022e0ccae29f5235e4931829802e5656432111efe83f4c0c07b2cf22f1ca6a75",
                "d6e0420a7a73120a48a457f38bce4a941a4c658fb7799ed89f8785f875735395"]
                .includes(process.getBuiltinModule("node:crypto").createHash("sha256").update(fs.readFileSync(resolvedPath)).digest("hex"));
        if (legacyHermes) {
            const stop = load.api.on("session_start", async (event, ctx) => {
                const parent = ctx.sessionManager?.getHeader?.()?.parentSession;
                if (ctx.mode !== "rpc" || (typeof parent === "string" && parent.length > 0)) return;
                stop();
                const startHandlers = [];
                let binding = true;
                await factory({ ...load.api, on(name, handler) {
                    if (binding && name === "session_start") startHandlers.push(handler);
                    return load.api.on(name, handler);
                } });
                binding = false;
                // The runner snapshots handlers at dispatch. Run the new startup handlers once.
                for (const handler of startHandlers) await handler(event, ctx);
            });
        } else {
            await factory(load.api /* ordinary extension */);
        }`,
];
// Use Pi's resource loader after a committed managed skill write, without
// running a second lifecycle or replaying unrelated before_agent_start hooks.
const refreshHermesSkills = String.raw`
        if (toolCall.name === "skill_manage" && !isError && result.details?.success === true &&
            ["create", "patch", "update", "edit"].includes(args?.action)) {
            const { resolve, join } = process.getBuiltinModule("node:path");
            const agentDir = resolve(process.env.PI_CODING_AGENT_DIR || join(process.getBuiltinModule("node:os").homedir(), ".pi", "agent"));
            const extensions = this._resourceLoader.getExtensions().extensions;
            const owner = extensions.find(ext => ext.resolvedPath === join(agentDir, "extensions", "hermes-memory-runtime.ts") &&
                ext.tools.get("skill_manage")?.definition === this.getToolDefinition("skill_manage"));
            const id = result.details.skillId;
            if (owner && typeof id === "string" && /^global:[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
                const root = join(agentDir, "pi-hermes-memory", "skills");
                const file = join(root, id.slice(7), "SKILL.md");
                if (result.details.path === file) {
                    this._resourceLoader.extendResources({ skillPaths: this.buildExtensionResourcePaths([{ path: root, extensionPath: owner.path }]) });
                    this._rebuildSystemPrompt(this.getActiveToolNames());
                    const options = this._baseSystemPromptOptions;
                    const learned = options.skills.find(skill => skill.filePath === file);
                    if (learned && this._runSystemPromptOptions) {
                        const skills = this._runSystemPromptOptions.skills;
                        const previous = skills.findIndex(skill => skill.filePath === file);
                        if (previous >= 0) this._runSystemPromptOptions.skills = skills.map((skill, i) => i === previous ? learned : skill);
                        else if (args.action === "create" && !skills.some(skill => skill.name === learned.name)) {
                            this._runSystemPromptOptions.skills = [...skills, learned];
                        }
                    }
                    // The signed capability extension caches Pi's eligible list in
                    // this hook. Update only its snapshot, including within a run.
                    const capability = extensions.find(ext => ext.resolvedPath === join(agentDir, "extensions", "capability.ts") &&
                        ext.tools.get("capability")?.definition === this.getToolDefinition("capability"));
                    for (const handler of capability?.handlers.get("before_agent_start") ?? []) {
                        await handler({ systemPromptOptions: options }, this._extensionRunner.createContext());
                    }
                }
            }
        }`;
const sdkSkillRefresh = [
  'async _afterToolCall({ toolCall, args, result, isError }, parentToolCallId) {\n        const runner',
  `async _afterToolCall({ toolCall, args, result, isError }, parentToolCallId) {${refreshHermesSkills}\n        const runner`,
];
const cliSkillRefresh = [
  'async _afterToolCall({toolCall,args,result,isError},parentToolCallId){let runner=',
  `async _afterToolCall({toolCall,args,result,isError},parentToolCallId){${refreshHermesSkills}\n        let runner=`,
];
const files = (bundle, needsStartupAbort, originalHashes) => [
  ...(originalHashes['dist/core/extensions/loader.js'] ? [['dist/core/extensions/loader.js', [legacyHermesForeground]]] : []),
  ...(needsStartupAbort ? [['dist/core/agent-session.js', [abortBeforePrompt, prepareNextTurn,
    ...(originalHashes['dist/core/extensions/loader.js'] ? [sdkSkillRefresh] : [])]]] : []),
  ['dist/modes/interactive/components/model-selector.js', [
    [
    'const modelText = isSelected ? theme.fg("accent", item.id) : item.id;',
    'const codeflareModelLabel = item.provider === "codeflare-gateway" ? (item.model.name || item.id) : item.id;\n            const modelText = isSelected ? theme.fg("accent", codeflareModelLabel) : codeflareModelLabel;',
    ],
    ['const name = getDistinctModelName({ id: item.id, name: item.model.name });',
      'const name = item.provider === "codeflare-gateway" ? undefined : getDistinctModelName({ id: item.id, name: item.model.name });'],
  ]],
  ['dist/modes/interactive/components/settings-selector.js', [
    ['function modelDisplayLabel(model) {\n    return `${model.id} [${model.provider}]`;\n}',
      `function modelDisplayLabel(model) {\n    const label = ${label};\n    return \`\${label} [\${model.provider}]\`;\n}`],
    ['function modelItemLabel(model) {\n    return `${model.id} ${theme.fg("muted", `[${model.provider}]`)}`;\n}',
      `function modelItemLabel(model) {\n    const label = ${label};\n    return \`\${label} \${theme.fg("muted", \`[\${model.provider}]\`)}\`;\n}`],
  ]],
  ['dist/modes/interactive/interactive-mode.js', [
    ['this.showStatus(`Model: ${model.id}`);',
      `this.showStatus(\`Model: \${${label}}\`);`],
    ['this.showStatus(persist ? `Default model: ${model.provider}/${model.id}` : `Model: ${model.id}`);',
      `this.showStatus(persist ? \`Default model: \${model.provider}/\${${label}}\` : \`Model: \${${label}}\`);`],
  ]],
  [bundle, [
    ...(needsStartupAbort ? [bundledAbortBeforePrompt, bundledPrepareNextTurn] : []),
    ...(originalHashes['dist/core/extensions/loader.js'] ? [cliSkillRefresh] : []),
    ['name=getDistinctModelName({id:item.id,name:item.model.name})',
      'name=item.provider==="codeflare-gateway"?void 0:getDistinctModelName({id:item.id,name:item.model.name})'],
    ['modelText=isSelected?theme.fg("accent",item.id):item.id',
      'codeflareModelLabel=item.provider==="codeflare-gateway"?(item.model.name||item.id):item.id,modelText=isSelected?theme.fg("accent",codeflareModelLabel):codeflareModelLabel'],
    ['function modelDisplayLabel(model){return`${model.id} [${model.provider}]`}',
      `function modelDisplayLabel(model){let label=${bundledLabel};return\`\${label} [\${model.provider}]\`}`],
    ['function modelItemLabel(model){return`${model.id} ${theme.fg("muted",`[${model.provider}]`)}`}',
      `function modelItemLabel(model){let label=${bundledLabel};return\`\${label} \${theme.fg("muted",\`[\${model.provider}]\`)}\`}`],
    ['this.showStatus(`Model: ${model.id}`)',
      `this.showStatus(\`Model: \${${bundledLabel}}\`)`],
    ['this.showStatus(persist?`Default model: ${model.provider}/${model.id}`:`Model: ${model.id}`)',
      `this.showStatus(persist?\`Default model: \${model.provider}/\${${bundledLabel}}\`:\`Model: \${${bundledLabel}}\`)`],
  ]],
];

// Registry SHA-512-verified archives; check complete original bytes, not just anchors.
// Reviewed releases share the display transforms but have distinct source admission.
const reviewedVersions = {
  '1.5.0': {
    bundle: 'dist/bundle/chunks/chunk-44DLKSKE.js',
    originalHashes: {
      'dist/modes/interactive/components/model-selector.js': '9a2f5d17db853130845d2b98cd5329a900923a3e107ecbb0142a38e9b7716384',
      'dist/modes/interactive/components/settings-selector.js': '4d50aef1f9cc3579bcb1300f090036b590e5cc8fad0b32f63dc26ec282f11109',
      'dist/modes/interactive/interactive-mode.js': '718980c4931aa457ba8f531c07c0f2ef4d2c8f1f660f044028029f59f11daa2c',
      'dist/bundle/chunks/chunk-44DLKSKE.js': 'e52d27d064df05fe8ec15f05db07d7c895051597551a0d62b2fe77208d88e942',
    },
  },
  '1.5.2': {
    bundle: 'dist/bundle/chunks/chunk-VEJDBY3O.js',
    originalHashes: {
      'dist/modes/interactive/components/model-selector.js': '4c8f97c1a586a1d34d836c1792f65e14de2c48326287e3551612161c8f47b0d3',
      'dist/modes/interactive/components/settings-selector.js': '4d50aef1f9cc3579bcb1300f090036b590e5cc8fad0b32f63dc26ec282f11109',
      'dist/modes/interactive/interactive-mode.js': 'a316502682c68544e1950b80e3b19d584c7a43331cfb7029765b5c04d18e4465',
      'dist/bundle/chunks/chunk-VEJDBY3O.js': 'effbbd5d6247983dc11c7ae5796eb24bda88f9ebf78c707d3f92ca73cbb8b51e',
    },
  },
  '1.7.0': {
    bundle: 'dist/bundle/chunks/chunk-Q6QBNASS.js',
    needsStartupAbort: true,
    originalHashes: {
      'dist/core/agent-session.js': '3b3fd8453952e6c892d80f1e04f38462736c4758681a38ca1a865bf73ccb844f',
      'dist/modes/interactive/components/model-selector.js': '540e1aa66416ad2677977f061c4dc96fe6a42f0cdc364d559c0695080abaae56',
      'dist/modes/interactive/components/settings-selector.js': '27691bbfaeef1c1d77d54a367f364f717040ef1efbf033845c6fd9f283374a64',
      'dist/modes/interactive/interactive-mode.js': '7e5b0d760ee281e0b6c263a7460c716ab2806c5b1f576a21d2aea0780e03f388',
      'dist/bundle/chunks/chunk-Q6QBNASS.js': 'd4a719850db037494812e37ee19f73e61fd141a67d7e7e5149a4bf137a24a00e',
    },
  },
  '1.8.0': {
    bundle: 'dist/bundle/chunks/chunk-F5RK6SS3.js',
    needsStartupAbort: true,
    originalHashes: {
      'dist/core/agent-session.js': '6ded6b225eaf0d9e4c33b8df2e7828f62cee45e13f6dee2ea370ef77fee64584',
      'dist/core/extensions/loader.js': '5683c2a96a8eb6e311a10cf9dd11b82aaa5ddbffbf404bfca59906de7338e4e9',
      'dist/modes/interactive/components/model-selector.js': '540e1aa66416ad2677977f061c4dc96fe6a42f0cdc364d559c0695080abaae56',
      'dist/modes/interactive/components/settings-selector.js': '27691bbfaeef1c1d77d54a367f364f717040ef1efbf033845c6fd9f283374a64',
      'dist/modes/interactive/interactive-mode.js': 'ae3f7116e661657cb001e8fd0c1428d8438ec627ecb92191d2f03686f46ac56d',
      'dist/bundle/chunks/chunk-F5RK6SS3.js': '4120cb71e00fc51c29cadc41933984f8db9b524c87e21954d5d27c9d01f494b0',
    },
  },
};

export function patchPiNativeModelDisplay(root) {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (manifest.name !== '@earendil-works/pi-coding-agent' || !Object.hasOwn(reviewedVersions, manifest.version)) {
    throw new Error(`Native model display patch requires a reviewed Pi version (${Object.keys(reviewedVersions).join(', ')})`);
  }
  const { bundle, originalHashes, needsStartupAbort } = reviewedVersions[manifest.version];
  const states = new Set();
  const staged = files(bundle, needsStartupAbort, originalHashes).map(([relative, replacements]) => {
    const path = join(root, relative);
    let source = readFileSync(path, 'utf8');
    for (const [before, after] of replacements) {
      const oldCount = source.split(before).length - 1;
      const newCount = source.split(after).length - 1;
      if (oldCount === 1 && newCount === 0) {
        states.add('original');
        source = source.replace(before, after);
      } else if (oldCount === 0 && newCount === 1) states.add('patched');
      else throw new Error(`Native model display anchor drift: ${relative}`);
    }
    const original = [...replacements].reverse().reduce((text, [before, after]) => text.replace(after, before), source);
    if (createHash('sha256').update(original).digest('hex') !== originalHashes[relative]) {
      throw new Error(`Native model display source hash drift: ${relative}`);
    }
    return { path, source };
  });
  if (states.size !== 1) throw new Error('Incomplete native model display patch');
  if (states.has('original')) for (const { path, source } of staged) writeFileSync(path, source);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw new Error('usage: patch-pi-native-model-display.mjs PI_PACKAGE_ROOT');
  patchPiNativeModelDisplay(process.argv[2]);
}
