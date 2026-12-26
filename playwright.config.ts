import { defineConfig, devices } from '@playwright/test';
import { HARNESS_PORT, HARNESS_URL } from './tests/browser/harnessAddress.ts';

/** The built site itself, for page.spec.ts: only a build has the policy tag. */
const SITE_PORT = 4175;
/** A Chromium already on this machine; without it, all three engines run. */
const chromium = process.env.ORBIT_CHROMIUM;
/** Serve dist/ as it is: the workflow publishes the very files these tests ran against. */
const built = process.env.ORBIT_BUILT === '1';

/** Firefox has no WebGL without a window (Mozilla bug 1375585). The workflow gives it one, on a screen that is not real. */
const firefoxWindow = process.env.ORBIT_FIREFOX_WINDOW === '1';

const engine = (name: 'chromium' | 'firefox' | 'webkit', device: string) => ({
  name,
  // These two draw WebGL in software, which takes most of a machine, so their tests run one at a time and may take
  // longer. In Firefox that also keeps its windows apart: one window covers another on the made-up screen, and Firefox
  // slows the drawing of a covered window until a test waits for it in vain.
  ...(name !== 'chromium' && { workers: 1, timeout: 120_000 }),
  use: {
    ...devices[device],
    ...(name === 'firefox' && firefoxWindow && { headless: false }),
    ...(chromium && { launchOptions: { executablePath: chromium } }),
  },
});

export default defineConfig({
  testDir: 'tests/browser',
  outputDir: 'test-results',
  timeout: 60_000,
  // Ends a slow run while there is time left, of the job's 20 minutes, to write and keep the report.
  globalTimeout: process.env.CI ? 14 * 60_000 : 0,
  // The tests wait far more than they work, so they can share a machine.
  workers: 3,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  use: { baseURL: `http://localhost:${HARNESS_PORT}/orbit/` },
  projects: chromium
    ? [engine('chromium', 'Desktop Chrome')]
    : [
        engine('chromium', 'Desktop Chrome'),
        engine('firefox', 'Desktop Firefox'),
        engine('webkit', 'Desktop Safari'),
      ],
  // Started one after the other. Vite allows one preview for a project unless it is told otherwise.
  webServer: [
    {
      command: [
        'node scripts/copy-assets.mjs',
        'npx vite build --config tests/browser/vite.config.ts',
        `npx vite preview --config tests/browser/vite.config.ts --port ${HARNESS_PORT} --strictPort --bypass-lock`,
      ].join(' && '),
      url: HARNESS_URL,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `${built ? '' : 'npx vite build && '}npx vite preview --port ${SITE_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${SITE_PORT}/orbit/`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
