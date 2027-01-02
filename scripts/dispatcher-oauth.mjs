// Pi 1.8's public OAuth methods use an unqualified fetch. Give only this ESM
// module a lexical fetch binding. No Worker-wide inject, SDK edits or eval.
import { build } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sdk = '@earendil-works/pi-ai';
const output = resolve(root, 'src/operators/dispatcher-oauth.generated.mjs');

export async function dispatcherOAuthSource() {
  const dist = dirname(fileURLToPath(import.meta.resolve(`${sdk}/bun-oauth`)));
  // Re-audit all refresh destinations and unqualified fetch calls before an upgrade.
  if (JSON.parse(readFileSync(resolve(dist, '../package.json'), 'utf8')).version !== '1.8.0') {
    throw new Error('Review Pi OAuth transport before changing the SDK');
  }
  const flows = {
    openai: 'openaiProvider', 'openai-codex': 'openaiCodexProvider', anthropic: 'anthropicProvider',
    'kimi-coding': 'kimiCodingProvider', xai: 'xaiProvider', meta: 'metaProvider', 'github-copilot': 'githubCopilotProvider',
  };
  const result = await build({
    absWorkingDir: root, write: false,
    bundle: true, platform: 'node', format: 'esm', target: 'es2022',
    // Registration and the provider factories share one private flow registry.
    // The actual SDK, catalogs and inference adapters stay in the main graph.
    plugins: [{ name: 'share-pi-public-modules', setup(builder) {
      builder.onResolve({ filter: /^\.\.?\// }, ({ path, resolveDir }) => {
        const name = relative(dist, resolve(resolveDir, path)).split(sep).join('/').replace(/\.js$/, '');
        if (/^(?:models|api\/[\w.-]+|providers\/[\w-]+\.models)$/.test(name)) {
          return { path: `${sdk}/${name}`, external: true };
        }
      });
    } }],
    banner: { js: `import { AsyncLocalStorage } from 'node:async_hooks';
const transport = new AsyncLocalStorage();
function fetch(...args) {
  const send = transport.getStore();
  if (!send) throw new Error('No authorized OAuth transport');
  return send(...args);
}` },
    stdin: { resolveDir: dist, sourcefile: 'dispatcher-oauth-entry.mjs', contents: `
    import { registerBunOAuthFlows } from '${sdk}/bun-oauth';
    ${Object.entries(flows).map(([id, factory]) => `import { ${factory} } from '${sdk}/providers/${id}';`).join('\n')}
    registerBunOAuthFlows();
    const factories = new Map([${Object.entries(flows).map(([id, factory]) => `['${id}', ${factory}]`).join(',')}]);
    export async function refresh(provider, credential, signal, send) {
      const factory = factories.get(provider);
      if (!factory) throw new Error('Unsupported OAuth transport');
      return transport.run(send, () => factory().auth.oauth.refresh(credential, signal));
    }` },
  });
  return result.outputFiles[0].text;
}

// A script-free test installation lacks the generated file. Only transform the
// SDK import at its real consumer, in memory, on demand. No lifecycle hooks.
export function testDispatcherOAuth() {
  if (existsSync(output)) return false;
  const owner = resolve(root, 'src/operators/dispatcher-sdk-storage.ts');
  return {
    name: 'test-dispatcher-oauth',
    enforce: 'pre',
    resolveId(id, importer) {
      if (importer === owner && id === './dispatcher-oauth.generated.mjs') return output;
    },
    load(id) {
      if (id === output) return dispatcherOAuthSource();
    },
  };
}
