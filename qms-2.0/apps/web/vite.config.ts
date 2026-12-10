import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { qmsLoadingDelay, qmsLoadingGlyphs } from './src/components/qms-loading-glyphs';

const qmsStartup: Plugin = {
  name: 'qms-startup',
  transformIndexHtml(html) {
    if (!html.includes('<!--qms-loading-matrix-->')) return;
    const styles = readFileSync(new URL('./src/components/qms-loading.css', import.meta.url), 'utf8');
    const matrix = qmsLoadingGlyphs.map((glyph, letter) => `<span class="qms-loading-glyph">${glyph.map((dot, index) => dot === '1'
      ? `<span class="qms-loading-lit" style="animation-delay:${qmsLoadingDelay(letter, index)}"></span>` : '<span></span>').join('')}</span>`).join('');
    return {
      html: html.replace('<!--qms-loading-matrix-->', matrix)
        .replace(/<link rel="stylesheet"(?=[^>]*href="[^"]*\/assets\/index-[^"]+\.css")/g, '<link rel="stylesheet" media="print" fetchpriority="high" data-qms-app-styles'),
      tags: [{ tag: 'style', children: styles, injectTo: 'head-prepend' }],
    };
  },
};

const qmsRouteStyles: Plugin = {
  name: 'qms-route-styles',
  apply: 'build',
  transform(code, id) {
    if (id !== '\0vite/preload-helper.js') return;
    const reuse = 'if (dep in seen) return;';
    const load = 'return new Promise((res, rej) => {';
    const fail = '() => rej(new Error(`Unable to preload CSS for ${dep}`))';
    if (![reuse, load, fail].every(fragment => code.split(fragment).length === 2)) {
      this.error('Vite CSS preload helper changed; review QMS route stylesheet recovery.');
    }
    return code.replace(reuse, 'if (dep in seen) return seen[dep];')
      .replace(load, 'return seen[dep] = new Promise((res, rej) => {')
      .replace(fail, '() => { delete seen[dep]; link.remove(); rej(new Error(`Unable to preload CSS for ${dep}`)); }');
  },
};

export default defineConfig({
  plugins: [react(), qmsStartup, qmsRouteStyles],
  experimental: {
    renderBuiltUrl(filename, { hostType, type }) {
      if (hostType !== 'html' && type === 'asset' && filename.startsWith('assets/')) return { relative: true };
    },
  },
  build: {
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: { '/api/': process.env.QMS_DEV_API_URL ?? 'http://127.0.0.1:3000' },
  },
  test: {
    maxWorkers: 2,
    testTimeout: 10000,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
