import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { EYE_FILES } from './scripts/copy-assets.mjs';

const POLICY =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'";

// Build only: the dev server relies on inline script and style that the policy would refuse.
function policyTag(): Plugin {
  const charset = '<meta charset="utf-8" />';
  return {
    name: 'orbit-policy-tag',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        if (!html.includes(charset)) throw new Error(`index.html must contain ${charset}`);
        return html.replace(charset, `${charset}\n    <meta http-equiv="Content-Security-Policy" content="${POLICY}" />`);
      },
    },
  };
}

export default defineConfig({
  base: '/orbit/',
  plugins: [react(), policyTag()],
  define: {
    __BUILD__: JSON.stringify(process.env.GITHUB_RUN_NUMBER || 'local'),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
    __EYE_FILES__: JSON.stringify(
      Object.fromEntries(Object.entries(EYE_FILES).map(([name, { path, bytes }]) => [name, { path, bytes }])),
    ),
  },
  build: {
    assetsInlineLimit: 0,
  },
  worker: {
    format: 'es',
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
});
