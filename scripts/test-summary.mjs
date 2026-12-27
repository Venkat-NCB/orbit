// Turns Playwright's JSON report into the job summary: passed, failed and not run for each engine, and why.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ENGINES = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'Playwright WebKit' };
const COLUMN = { expected: 'passed', flaky: 'passed', unexpected: 'failed', skipped: 'notRun' };

const testsIn = (suite) => [...(suite.specs ?? []).flatMap((spec) => spec.tests), ...(suite.suites ?? []).flatMap(testsIn)];
const many = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** How a skip reason begins when the browser has what the eye model needs and it still did not start. */
export const START_FAILED = 'not run: the eye model does not start in this browser';
/** Notes that a test leaves in the report: its browser's WebGL 2, a line of the eye model's, and how it left the page. */
export const WEBGL2 = 'WebGL 2';
export const SAID = 'eye model';
export const LEFT = 'page left';
const LOOK = 'This may be a fault in Orbit and has to be looked at.';

const oneLine = (text) => text.replace(/\s*[\r\n]+\s*/g, ' ');

function whyNotRun(test) {
  const skip = test.annotations.find((a) => a.type === 'skip');
  if (skip) return oneLine(skip.description ?? 'no reason recorded');
  return test.results.length === 0 ? 'never reached' : 'interrupted before it finished';
}

/** For each engine of the run: its counts, how many tests did not run for each reason, and the notes. */
function engines(report, only) {
  const tests = report.suites.flatMap(testsIn);
  return report.config.projects.filter(({ name }) => !only || name === only).map(({ name }) => {
    const count = { passed: 0, failed: 0, notRun: 0 };
    const why = new Map();
    const said = new Map();
    const left = new Map();
    const webgl2 = new Set();
    const more = (map, text) => map.set(text, (map.get(text) ?? 0) + 1);
    for (const test of tests.filter((t) => t.projectName === name)) {
      const column = COLUMN[test.status];
      count[column] += 1;
      if (column === 'notRun') more(why, whyNotRun(test));
      for (const { type, description } of test.annotations) {
        if (type === WEBGL2) webgl2.add(oneLine(description));
        if (type === LEFT) more(left, oneLine(description));
        if (type === SAID) more(said, oneLine(description));
      }
    }
    return { engine: ENGINES[name] ?? name, count, why: [...why], said: [...said], left: [...left], webgl2: [...webgl2] };
  });
}

/** `only` names the engine of a run that had no other. */
export function summary(report, only) {
  const all = engines(report, only);
  const lines = ['## Browser tests', ''];
  const broken = all.filter(({ why }) => why.some(([reason]) => reason.startsWith(START_FAILED)));
  if (broken.length > 0) {
    lines.push(`**The eye model did not start in ${broken.map((e) => e.engine).join(' and ')}. ${LOOK}**`, '');
  }
  lines.push('| Engine | Passed | Failed | Not run |', '| --- | ---: | ---: | ---: |');
  for (const { engine, count } of all) lines.push(`| ${engine} | ${count.passed} | ${count.failed} | ${count.notRun} |`);
  const list = (title, items) => items.length > 0 && lines.push('', title, '', ...items);
  const counted = (name) =>
    all.flatMap((e) => e[name].map(([text, times]) => `- ${e.engine}, ${many(times, 'test')}: ${text}`));
  list('WebGL 2 in each engine:', all.flatMap(({ engine, webgl2 }) => webgl2.map((text) => `- ${engine} ${text}`)));
  list('Not run, and why:', counted('why'));
  list('What the eye model said in tests that failed:', counted('said'));
  list('Where the tests that failed left the page:', counted('left'));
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
  const text = report ? summary(report, process.argv[3]) : 'The browser tests wrote no report.\n';
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  for (const line of report ? warnings(report) : []) console.log(line);
}
