// Turns Playwright's JSON report into the job summary: passed, failed and not run for each engine.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ENGINES = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'Playwright WebKit' };
const COLUMN = { expected: 'passed', flaky: 'passed', unexpected: 'failed', skipped: 'notRun' };

const testsIn = (suite) => [...(suite.specs ?? []).flatMap((spec) => spec.tests), ...(suite.suites ?? []).flatMap(testsIn)];
const many = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** How a skip reason begins when the browser has what the eye model needs and it still did not start. */
export const START_FAILED = 'not run: the eye model does not start in this browser';
const LOOK = 'This may be a fault in Orbit and has to be looked at.';

function whyNotRun(test) {
  const skip = test.annotations.find((a) => a.type === 'skip');
  if (skip) return skip.description ?? 'no reason recorded';
  return test.results.length === 0 ? 'never reached' : 'interrupted before it finished';
}

/** For each engine of the run: its counts, and how many tests did not run for each reason. */
function engines(report) {
  const tests = report.suites.flatMap(testsIn);
  return report.config.projects.map(({ name }) => {
    const count = { passed: 0, failed: 0, notRun: 0 };
    const why = new Map();
    for (const test of tests.filter((t) => t.projectName === name)) {
      const column = COLUMN[test.status];
      count[column] += 1;
      if (column !== 'notRun') continue;
      const reason = whyNotRun(test);
      why.set(reason, (why.get(reason) ?? 0) + 1);
    }
    return { engine: ENGINES[name] ?? name, count, why: [...why] };
  });
}

export function summary(report) {
  const all = engines(report);
  const lines = ['## Browser tests', ''];
  const broken = all.filter(({ why }) => why.some(([reason]) => reason.startsWith(START_FAILED)));
  if (broken.length > 0) {
    lines.push(`**The eye model did not start in ${broken.map((e) => e.engine).join(' and ')}. ${LOOK}**`, '');
  }
  lines.push('| Engine | Passed | Failed | Not run |', '| --- | ---: | ---: | ---: |');
  for (const { engine, count } of all) lines.push(`| ${engine} | ${count.passed} | ${count.failed} | ${count.notRun} |`);
  const reasons = all.flatMap(({ engine, why }) => why.map(([reason, times]) => `- ${engine}, ${many(times, 'test')}: ${reason}`));
  if (reasons.length > 0) lines.push('', 'Not run, and why:', '', ...reasons);
  if (report.errors.length > 0) {
    lines.push('', `The run also reported ${many(report.errors.length, 'error')} outside any test: see the log.`);
  }
  return `${lines.join('\n')}\n`;
}

// A workflow command is one line, so these characters are written as codes.
const escaped = (text) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

/** Annotations for the workflow run, to be printed to its log. */
export function warnings(report) {
  return engines(report).flatMap(({ engine, why }) =>
    why
      .filter(([reason]) => reason.startsWith(START_FAILED))
      .map(
        ([reason, times]) =>
          `::warning title=Eye model did not start::${escaped(`${engine}, ${many(times, 'test')}. ${LOOK} ${reason}`)}`,
      ),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  const report = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const text = report ? summary(report) : 'The browser tests wrote no report.\n';
  // In the workflow the summary goes to its file, which leaves the log for the warnings.
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  else process.stdout.write(text);
  for (const line of report ? warnings(report) : []) console.log(line);
}
