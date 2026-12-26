import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { LEFT, SAID, START_FAILED, summary, warnings, WEBGL2 } from '../../scripts/test-summary.mjs';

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
  expect(lines).toContain(`- Firefox, 2 tests: ${START_FAILED}. Orbit eye model (worker): Error: 100% broken second line`);
  expect(warnings(report)).toHaveLength(2);
  expect(warnings(report)[0]).toBe(
    '::warning title=Eye model did not start::Firefox, 2 tests. This may be a fault in Orbit and has to be looked at. ' +
      'not run: the eye model does not start in this browser. Orbit eye model (worker): Error: 100%25 broken second line',
  );
});

test('gives each engine’s WebGL 2, and what the eye model said in the tests that failed', () => {
  const noted = (projectName: string, status: string, ...annotations: { type: string; description: string }[]) => ({
    ...ran(projectName, status),
    annotations,
  });
  const line = { type: SAID, description: 'Orbit eye model (worker): Error: one\r\ntwo' };
  const text = summary(
    reportOf(
      noted('firefox', 'expected', { type: WEBGL2, description: 'version 150: page yes, plain worker no' }),
      noted('webkit', 'unexpected', line),
      noted('webkit', 'unexpected', line, { type: SAID, description: 'Orbit eye model (main page): Error: three' }),
    ),
  );
  expect(text).toContain('WebGL 2 in each engine:\n\n- Firefox version 150: page yes, plain worker no\n');
  expect(text).toContain(
    'What the eye model said in tests that failed:\n\n' +
      '- Playwright WebKit, 2 tests: Orbit eye model (worker): Error: one two\n' +
      '- Playwright WebKit, 1 test: Orbit eye model (main page): Error: three\n',
  );
  const left = summary(reportOf(noted('webkit', 'unexpected', { type: LEFT, description: 'a.spec.ts:1: Camera off\nvideo' })));
  expect(left).toContain('Where the tests that failed left the page:\n\n- Playwright WebKit, 1 test: a.spec.ts:1: Camera off video\n');
  expect(summary(report)).not.toMatch(/left the page|WebGL 2 in each|What the eye model said/);
});

test('the command writes the same text to the log and to the summary page', () => {
  const folder = mkdtempSync(join(tmpdir(), 'orbit-summary-'));
  try {
    const [file, page] = [join(folder, 'report.json'), join(folder, 'page.md')];
    writeFileSync(file, JSON.stringify(report));
    const script = fileURLToPath(new URL('../../scripts/test-summary.mjs', import.meta.url));
    const run = spawnSync(process.execPath, [script, file], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: page } });
    expect(run.stdout).toBe(summary(report));
    expect(readFileSync(page, 'utf8')).toBe(summary(report));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a run of one engine lists that engine only', () => {
  const text = summary({ ...reportOf(ran('firefox', 'expected')), errors: [] }, 'firefox');
  expect(text).toContain('| Firefox | 1 | 0 | 0 |');
  expect(text).not.toMatch(/Chromium|WebKit/);
});
