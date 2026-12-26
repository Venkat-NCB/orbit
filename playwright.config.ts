import { defineConfig, devices } from '@playwright/test';

const PORT = 4174;
/** A Chromium already on this machine; without it, all three engines run. */
const chromium = process.env.ORBIT_CHROMIUM;

const engine = (name: 'chromium' | 'firefox' | 'webkit', device: string) => ({
  name,
  use: { ...devices[device], ...(chromium && { launchOptions: { executablePath: chromium } }) },
});

export default defineConfig({
  testDir: 'tests/browser',
  outputDir: 'test-results',
  timeout: 60_000,
  workers: 1,
  forbidOnly: !!process.env.CI,
  use: { baseURL: `http://localhost:${PORT}/orbit/` },
  projects: chromium
    ? [engine('chromium', 'Desktop Chrome')]
    : [
        engine('chromium', 'Desktop Chrome'),
        engine('firefox', 'Desktop Firefox'),
        engine('webkit', 'Desktop Safari'),
      ],
  webServer: {
    command: [
      'node scripts/copy-assets.mjs',
      'npx vite build --config tests/browser/vite.config.ts',
      `npx vite preview --config tests/browser/vite.config.ts --port ${PORT} --strictPort`,
    ].join(' && '),
    url: `http://localhost:${PORT}/orbit/tests/browser/harness.html`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
