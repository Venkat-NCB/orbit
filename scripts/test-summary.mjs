// Turns Playwright's JSON report into the job summary: passed, failed and not run for each engine.
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ENGINES = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'Playwright WebKit' };
const COLUMN = { expected: 'passed', flaky: 'passed', unexpected: 'failed', skipped: 'notRun' };

const testsIn = (suite) => [...(suite.specs ?? []).flatMap((spec) => spec.tests), ...(suite.suites ?? []).flatMap(testsIn)];
const many = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function summary(report) {
  const tests = report.suites.flatMap(testsIn);
  const rows = [];
  const reasons = [];
  for (const { name } of report.config.projects) {
    const engine = ENGINES[name] ?? name;
    const count = { passed: 0, failed: 0, notRun: 0 };
    const why = new Map();
    for (const test of tests.filter((t) => t.projectName === name)) {
      const column = COLUMN[test.status];
      count[column] += 1;
      if (column !== 'notRun') continue;
      const reason = test.annotations.find((a) => a.type === 'skip')?.description ?? 'no reason recorded';
      why.set(reason, (why.get(reason) ?? 0) + 1);
    }
    rows.push(`| ${engine} | ${count.passed} | ${count.failed} | ${count.notRun} |`);
    for (const [reason, times] of why) reasons.push(`- ${engine}, ${many(times, 'test')}: ${reason}`);
  }
  const lines = ['## Browser tests', '', '| Engine | Passed | Failed | Not run |', '| --- | ---: | ---: | ---: |', ...rows];
  if (reasons.length > 0) lines.push('', 'Not run, and why:', '', ...reasons);
  if (report.errors.length > 0) {
    lines.push('', `The run also reported ${many(report.errors.length, 'error')} outside any test: see the log.`);
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  process.stdout.write(existsSync(file) ? summary(JSON.parse(readFileSync(file, 'utf8'))) : 'The browser tests wrote no report.\n');
}
