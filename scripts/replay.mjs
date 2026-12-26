// Replays a raw export through the engine once for each setting to compare.
// Use: node --experimental-strip-types scripts/replay.mjs <file>
import { readFileSync } from 'node:fs';
import { STARTING } from '../src/engine/engine.ts';
import { parseRaw } from '../src/lab/csv.ts';
import { replay } from '../src/lab/replay.ts';
import { summarise } from '../src/lab/trials.ts';

/** STARTING's fill and drain times are for this lap; the engine leaves the scaling to its caller. */
const LAP_MS = 3000;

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

/** Runs of the same task and dot count are added up; synthetic ones are never mixed with others. */
function group(recordings) {
  const groups = new Map();
  const ordered = [...recordings].sort((a, b) => TASKS.indexOf(a.info.task) - TASKS.indexOf(b.info.task));
  for (const rec of ordered) {
    const { task, dots, source } = rec.info;
    const name = `${task}, ${dots} dots${source === 'synthetic' ? ', synthetic' : ''}`;
    groups.set(name, [...(groups.get(name) ?? []), rec]);
  }
  return groups;
}

function scale(rec, over) {
  const config = { ...STARTING, ...over };
  const by = rec.info.lapMs / LAP_MS;
  return { ...config, fillMs: config.fillMs * by, drainMs: config.drainMs * by };
}

function score(recordings, over) {
  const sum = { correct: 0, wrong: 0, missed: 0, accidental: 0 };
  let measured = 0;
  let cutShort = 0;
  let interrupted = 0;
  for (const rec of recordings) {
    const result = replay(rec, scale(rec, over));
    if ('failed' in result.measurement) continue;
    measured += 1;
    cutShort += result.cutShort.length;
    const summary = summarise(result.rows, { kind: rec.info.task, dots: rec.info.dots });
    for (const key of Object.keys(sum)) sum[key] += summary[key];
    if (summary.interrupted) interrupted += 1;
  }
  if (measured === 0) return { counts: 'not measured', cutShort: '' };
  const notes = [
    interrupted && `${interrupted} interrupted`,
    measured < recordings.length && `${recordings.length - measured} not measured`,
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

try {
  const groups = group(read(process.argv[2]));
  const all = [
    ['setting', ...SETTINGS.map(([name]) => name)],
    ...[...groups].flatMap(([name, recordings]) => columns(name, recordings)),
  ];
  console.log('Each cell: correct / wrong / missed / accidental.');
  console.log('Cut short: these prompts ended when the live press came, so a slower setting has to be tried live.');
  console.log(table(all[0].map((_, row) => all.map((column) => column[row]))));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
