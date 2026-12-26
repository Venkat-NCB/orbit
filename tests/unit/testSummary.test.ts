import { expect, test } from 'vitest';
import { summary } from '../../scripts/test-summary.mjs';

const ran = (projectName: string, status: string, reason?: string) => ({
  projectName,
  status,
  annotations: reason ? [{ type: 'skip', description: reason }] : [],
});

const report = {
  config: { projects: [{ name: 'chromium' }, { name: 'firefox' }, { name: 'webkit' }] },
  suites: [
    {
      specs: [{ tests: [ran('chromium', 'expected'), ran('firefox', 'skipped', 'not run: no WebGL 2')] }],
      suites: [
        {
          specs: [
            { tests: [ran('chromium', 'unexpected'), ran('firefox', 'skipped', 'not run: no WebGL 2')] },
            { tests: [ran('chromium', 'flaky'), ran('firefox', 'expected'), ran('webkit', 'skipped')] },
          ],
        },
      ],
    },
  ],
  errors: [],
};

test('counts each engine, nested groups included, and says why tests did not run', () => {
  const text = summary(report);
  expect(text).toContain('| Chromium | 2 | 1 | 0 |');
  expect(text).toContain('| Firefox | 1 | 0 | 2 |');
  expect(text).toContain('| Playwright WebKit | 0 | 0 | 1 |');
  expect(text).toContain('- Firefox, 2 tests: not run: no WebGL 2');
  expect(text).toContain('- Playwright WebKit, 1 test: no reason recorded');
  expect(text).not.toContain('Safari');
});

test('says when the run broke outside any test, and keeps an engine with no results in the table', () => {
  const text = summary({ config: report.config, suites: [], errors: [{ message: 'no web server' }] });
  expect(text).toContain('| Firefox | 0 | 0 | 0 |');
  expect(text).toContain('1 error outside any test');
});
