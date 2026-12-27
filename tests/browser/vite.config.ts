import { mergeConfig } from 'vite';
import site from '../../vite.config.ts';

/** Builds the page the browser tests run in, with the site's own settings, outside dist/. */
export default mergeConfig(site, {
  build: {
    outDir: 'node_modules/.cache/orbit-harness',
    rollupOptions: { input: 'tests/browser/harness.html' },
  },
});
