import { readFileSync } from 'node:fs';
import { WORDMARK } from './src/lib/brand';
import { defineConfig } from 'vite';
import solidPlugin from '@solidjs/vite-plugin';

export default defineConfig({
  plugins: [solidPlugin(), {
    name: 'app-boot',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const script = readFileSync(new URL('./boot.js', import.meta.url), 'utf8');
        const name = WORDMARK.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
        if (!html.includes('<!-- app-boot -->') || !html.includes('<html ')) throw new Error('Missing application boot slot');
        return html.replace('<html ', () => `<html data-wordmark="${name}" `)
          .replace('<!-- app-boot -->', () => `<script>${script}</script>`);
      },
    },
  }],
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
      '/terminal': {
        target: 'ws://localhost:8787',
        ws: true,
      },
    },
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
  },
});
