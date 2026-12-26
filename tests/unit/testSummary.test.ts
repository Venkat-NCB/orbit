import { expect, test } from 'vitest';
import { START_FAILED, summary, warnings } from '../../scripts/test-summary.mjs';

const ran = (projectName: string, status: string, reason?: string, results = [status]) => ({
  projectName,
  status,
  annotations: reason ? [{ type: 'skip', description: reason }] : [],
  results: results.map((status) => ({ status })),
});
const skippedWith = (annotations: { type: string; description?: string }[], results: string[]) => ({
  projectName: 'webkit',
  status: 'skipped',
  annotations,
  results: results.map((status) => ({ status })),
});
const reportOf = (...tests: object[]) => ({
  config: { projects: [{ name: 'chromium' }, { name: 'firefox' }, { name: 'webkit' }] },
  suites: [{ specs: [{ tests }] }],
  errors: [],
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
            { tests: [ran('chromium', 'flaky'), ran('firefox', 'expected'), skippedWith([{ type: 'skip' }], ['skipped'])] },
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

test('says which tests were interrupted and which were never reached', () => {
  const text = summary(
    reportOf(
      skippedWith([], ['interrupted']),
      // What a run that hit its global time limit reports for the test in hand.
      skippedWith([], ['skipped']),
      skippedWith([], []),
    ),
  );
  expect(text).toContain('- Playwright WebKit, 2 tests: interrupted before it finished');
  expect(text).toContain('- Playwright WebKit, 1 test: never reached');
  expect(text).not.toContain('no reason recorded');
});

test('a known browser limit is plainly not run, with no warning', () => {
  const report = reportOf(
    ran('firefox', 'skipped', 'not run: no WebGL 2'),
    ran('webkit', 'skipped', 'not run: no WebAssembly SIMD'),
  );
  expect(summary(report)).toContain('- Firefox, 1 test: not run: no WebGL 2');
  expect(summary(report)).not.toContain('fault in Orbit');
  expect(warnings(report)).toEqual([]);
});

test('a model that does not start heads the summary and raises a warning for each engine', () => {
  const reason = `${START_FAILED}. Orbit eye model (worker): Error: 100% broken\nsecond line`;
  const report = reportOf(
    ran('firefox', 'skipped', reason),
    ran('firefox', 'skipped', reason),
    ran('webkit', 'skipped', reason),
  );
  const lines = summary(report).split('\n');
  expect(lines[2]).toBe(
    '**The eye model did not start in Firefox and Playwright WebKit. This may be a fault in Orbit and has to be looked at.**',
  );
  expect(warnings(report)).toHaveLength(2);
  expect(warnings(report)[0]).toBe(
    '::warning title=Eye model did not start::Firefox, 2 tests. This may be a fault in Orbit and has to be looked at. ' +
      'not run: the eye model does not start in this browser. Orbit eye model (worker): Error: 100%25 broken%0Asecond line',
  );
});
