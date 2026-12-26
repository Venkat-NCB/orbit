// Replays a raw export through the engine once for each setting to compare.
// Use: node --experimental-strip-types scripts/replay.mjs <file>
import { readFileSync } from 'node:fs';
import { scaledForLap, STARTING } from '../src/engine/engine.ts';
import { measure } from '../src/engine/measure.ts';
import { parseRaw } from '../src/lab/csv.ts';
import { replay } from '../src/lab/replay.ts';
import { summarise } from '../src/lab/trials.ts';

const SETTINGS = [
  ['starting values', {}],
  ['half-lap window', { windowShareOfLap: 1 / 2 }],
  ['no smoothing', { smoothing: { kind: 'none' } }],
  ['library copy', { smoothing: { kind: 'oneEuro' } }],
  ['resting gate', { gate: 'resting' }],
  ['gate off', { gate: 'off' }],
  ['score needed 0.6', { scoreNeeded: 0.6 }],
  ['score needed 0.7', { scoreNeeded: 0.7 }],
  ['fill 1.5 s', { fillMs: 1500 }],
  ['hold 300 ms', { holdMs: 300 }],
];

const TASKS = ['press', 'read', 'look', 'head'];

function read(file) {
  if (!file) throw new Error('Give the raw export file to replay.');
  return parseRaw(readFileSync(file, 'utf8'));
}

/** Runs of the same task, dot count and input source are added up. */
function group(recordings) {
  const groups = new Map();
  const ordered = [...recordings].sort((a, b) => TASKS.indexOf(a.info.task) - TASKS.indexOf(b.info.task));
  for (const rec of ordered) {
    const { task, dots, source } = rec.info;
    const name = `${task}, ${dots} dots, ${source}`;
    groups.set(name, [...(groups.get(name) ?? []), rec]);
  }
  return groups;
}

function score(recordings, over) {
  const sum = { correct: 0, wrong: 0, missed: 0, accidental: 0 };
  let measured = 0;
  let cutShort = 0;
  let interrupted = 0;
  let unseen = 0;
  let slow = 0;
  const failures = [];
  for (const rec of recordings) {
    const result = replay(rec, scaledForLap({ ...STARTING, ...over }, rec.info.lapMs));
    if ('failed' in result.measurement) {
      failures.push(result.measurement.failed);
      continue;
    }
    measured += 1;
    cutShort += result.cutShort.length;
    const summary = summarise(result.rows, { kind: rec.info.task, dots: rec.info.dots }, result.seen);
    for (const key of Object.keys(sum)) sum[key] += summary[key];
    if (summary.interrupted) interrupted += 1;
    else if (!summary.seenEnough) unseen += 1;
    else if (!summary.readEnough) slow += 1;
  }
  const unmeasured = `${failures.length} not measured: ${[...new Set(failures)].join(', ')}`;
  if (measured === 0) return { counts: unmeasured, cutShort: '' };
  const notes = [
    interrupted && `${interrupted} interrupted`,
    unseen && `${unseen} with the eyes seen too little to judge`,
    slow && `${slow} read too seldom to judge`,
    failures.length && unmeasured,
  ].filter(Boolean);
  const counts = Object.values(sum).join(' / ') + (notes.length ? ` (${notes.join(', ')})` : '');
  return { counts, cutShort: String(cutShort) };
}

function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  return rows.map((row) => row.map((text, i) => text.padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}

/** Only press tasks have prompts, so only their columns can have any cut short. */
function columns(name, recordings) {
  const results = SETTINGS.map(([, over]) => score(recordings, over));
  const counts = [name, ...results.map((result) => result.counts)];
  if (recordings[0].info.task !== 'press') return [counts];
  return [counts, ['cut short', ...results.map((result) => result.cutShort)]];
}

/** Of the settings, only the smoothing has a part in the measurement. */
function measuredAgain({ rest, follow, path }, over) {
  const found = measure(rest, follow, path, over.smoothing ?? STARTING.smoothing);
  const two = (value) => value.toFixed(2);
  if (!('failed' in found)) return `measured, ratio ${two(found.ratio)}, delay ${found.delayMs} ms`;
  return found.ratio === null ? found.failed : `${found.failed}, ratio ${two(found.ratio)}, agreement ${two(found.agreement)}`;
}

function showFailed(attempts) {
  const ways = SETTINGS.filter(([, over]) => over.smoothing || Object.keys(over).length === 0);
  console.log('Failed measurements, which have no task, measured again:');
  for (const attempt of attempts) {
    const { runId, source, lapMs, radiusPx } = attempt.info;
    console.log(`\n${runId}, ${source}, lap ${lapMs / 1000} s, orbit ${radiusPx} px, ${attempt.failed} when recorded`);
    console.log(table(ways.map(([name, over]) => [name, measuredAgain(attempt, over)])));
  }
}

function showTasks(tasks) {
  const all = [
    ['setting', ...SETTINGS.map(([name]) => name)],
    ...[...group(tasks)].flatMap(([name, recordings]) => columns(name, recordings)),
  ];
  console.log('Each cell: correct / wrong / missed / accidental.');
  console.log('Cut short: these prompts ended when the live press came, so a slower setting has to be tried live.');
  console.log(table(all[0].map((_, row) => all.map((column) => column[row]))));
}

try {
  const { tasks, failedMeasurements } = read(process.argv[2]);
  if (tasks.length > 0) showTasks(tasks);
  if (tasks.length > 0 && failedMeasurements.length > 0) console.log();
  if (failedMeasurements.length > 0) showFailed(failedMeasurements);
  if (tasks.length + failedMeasurements.length === 0) console.log('This export holds no recordings.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
