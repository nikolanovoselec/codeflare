#!/usr/bin/env node
// Reviewed Pi releases retain primary IDs alongside secondary names. Patch presentation
// in both the SDK and CLI bundle without changing routing identity. Where needed,
// also honor an extension's startup abort before the agent reaches inference.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { boundaryPreviewEdit, sessionHistoryEdits } from './pi-session-preview.mjs';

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
const files = (bundle, needsStartupAbort, preview) => [
  ...(preview ? [['dist/core/session-manager.js', sessionHistoryEdits(false)]] : []),
  ...(needsStartupAbort ? [['dist/core/agent-session.js', [abortBeforePrompt, prepareNextTurn, ...(preview ? [boundaryPreviewEdit] : [])]]] : []),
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
    ...(preview ? [...sessionHistoryEdits(true), boundaryPreviewEdit] : []),
    ...(needsStartupAbort ? [bundledAbortBeforePrompt, bundledPrepareNextTurn] : []),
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
      'dist/modes/interactive/components/model-selector.js': '540e1aa66416ad2677977f061c4dc96fe6a42f0cdc364d559c0695080abaae56',
      'dist/modes/interactive/components/settings-selector.js': '27691bbfaeef1c1d77d54a367f364f717040ef1efbf033845c6fd9f283374a64',
      'dist/modes/interactive/interactive-mode.js': 'ae3f7116e661657cb001e8fd0c1428d8438ec627ecb92191d2f03686f46ac56d',
      'dist/bundle/chunks/chunk-F5RK6SS3.js': '4120cb71e00fc51c29cadc41933984f8db9b524c87e21954d5d27c9d01f494b0',
    },
  },
  '1.10.0': {
    bundle: 'dist/bundle/chunks/chunk-A6IMDCBN.js',
    needsStartupAbort: true,
    originalHashes: {
      'dist/core/agent-session.js': 'a0468f1cd0ac56c235df4b88d57771c24b44f0088aca2b4c5c1ba7ec1a30496f',
      'dist/modes/interactive/components/model-selector.js': 'f2deb8dd51525d6093f55d79f54d1e0d57c8019f336475ff4feb51b13819a59e',
      'dist/modes/interactive/components/settings-selector.js': '27691bbfaeef1c1d77d54a367f364f717040ef1efbf033845c6fd9f283374a64',
      'dist/modes/interactive/interactive-mode.js': '68afc9835bcebaf433b56222ac8ee5f6405312140b4bf13576c56a0ba786607f',
      'dist/bundle/chunks/chunk-A6IMDCBN.js': '2175d4ef778df5a818e2a7a6a167f53d594c4d704a1b38a0589bee58a5f5abe6',
    },
  },
  '1.11.0': {
    bundle: 'dist/bundle/chunks/chunk-MQWENWES.js',
    needsStartupAbort: true,
    originalHashes: {
      'dist/core/agent-session.js': '42588b99d34df4d394907941e724936febcbd54d71eb63d3518c05bbfba545ec',
      'dist/modes/interactive/components/model-selector.js': 'f2deb8dd51525d6093f55d79f54d1e0d57c8019f336475ff4feb51b13819a59e',
      'dist/modes/interactive/components/settings-selector.js': 'ab88422333fecd5659e5a831249c512ba2eeb44418f201150e6638d7363b9dba',
      'dist/modes/interactive/interactive-mode.js': '8122e534ea881666df0c9f4451fb9c5bf65c7455f5c4ec6b0fe3c937fcbd100a',
      'dist/bundle/chunks/chunk-MQWENWES.js': '95e8cbd2e2e44e9544f671331e5e98f44a6b62520bdaf419366a0061808be1ab',
    },
  },
  '1.12.0': {
    bundle: 'dist/bundle/chunks/chunk-I52WLI6L.js',
    needsStartupAbort: true,
    preview: true,
    originalHashes: {
      'dist/core/session-manager.js': 'f1462173fd279b6761716fa20d9b89a4a159a864cbec389ff3c85ede1151b4cf',
      'dist/core/agent-session.js': '42588b99d34df4d394907941e724936febcbd54d71eb63d3518c05bbfba545ec',
      'dist/modes/interactive/components/model-selector.js': 'f2deb8dd51525d6093f55d79f54d1e0d57c8019f336475ff4feb51b13819a59e',
      'dist/modes/interactive/components/settings-selector.js': 'ab88422333fecd5659e5a831249c512ba2eeb44418f201150e6638d7363b9dba',
      'dist/modes/interactive/interactive-mode.js': '98b4ecfe760702d879d1ad496683002857031fcdb25e5dcbf26d5212828b0b51',
      'dist/bundle/chunks/chunk-I52WLI6L.js': 'b09a8ea00185618da5f1327528d330c9db9a18f73eb6dcbb15d94bf26f8cbbcb',
    },
  },
};

export function patchPiNativeModelDisplay(root) {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (manifest.name !== '@earendil-works/pi-coding-agent' || !Object.hasOwn(reviewedVersions, manifest.version)) {
    throw new Error(`Native model display patch requires a reviewed Pi version (${Object.keys(reviewedVersions).join(', ')})`);
  }
  const { bundle, originalHashes, needsStartupAbort, preview } = reviewedVersions[manifest.version];
  const states = new Set();
  const staged = files(bundle, needsStartupAbort, preview).map(([relative, replacements]) => {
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
