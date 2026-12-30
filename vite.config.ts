import { fileURLToPath } from 'node:url';
import { cloudflare } from '@cloudflare/vite-plugin';
import { flue, flueWorkerConfig } from '@flue/vite';
import { defineConfig } from 'vite';
import { verifySdkGraph } from './scripts/ci/dispatcher-package.mjs';

// Flue contributes the SQLite namespace on the Worker's own exports. Do not mount
// a router, register built-in model credentials, or discover customer packages.
export default defineConfig({
  root: fileURLToPath(new URL('./src/', import.meta.url)),
  envDir: false,
  publicDir: false,
  plugins: [
    flue({ target: 'cloudflare', app: 'index.ts', agents: 'operators/agents/operator.ts', providers: [] }),
    cloudflare({ remoteBindings: false, config: flueWorkerConfig(), types: { generate: false } }),
    {
      name: 'verify-worker-sdk',
      applyToEnvironment: environment => environment.name !== 'client',
      generateBundle() { verifySdkGraph(this.getModuleIds()); },
    },
  ],
  build: {
    minify: true,
    sourcemap: false,
    rolldownOptions: { output: { keepNames: true } },
  },
});
