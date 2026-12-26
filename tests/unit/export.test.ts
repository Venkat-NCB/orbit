import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { layout } from '../../src/engine/dots.ts';
import { createEngine, STARTING } from '../../src/engine/engine.ts';
import { measure } from '../../src/engine/measure.ts';
import type { Measurement, Path, Reading, Target } from '../../src/engine/types.ts';
import { parseRaw, rawExport, resultsCsv, type FailedMeasurement, type RawExport, type Recording, type RunInfo } from '../../src/lab/csv.ts';
import { replay } from '../../src/lab/replay.ts';
import { toReading } from '../../src/sources/eyeSignal.ts';
import { createTaskRun, LABELS, planTask, type TaskKind, type TrialRow } from '../../src/lab/trials.ts';
import { followSignal } from '../../src/sources/synthetic.ts';

const LAP = 3000;
const DELAY = 180;
const START = 20000;
const FRAME = 1000 / 30;
const path: Path = { startAngle: 0, direction: 1, lapMs: LAP, startTime: 5000 };
const signal = { path, delayMs: DELAY, noise: 0.1 };
const rest = followSignal({ ...signal, travel: 0, from: 0, to: 3000, seed: 1001 });
const follow = followSignal({ ...signal, from: 5000, to: 11000, seed: 2001 });

function measured(): Measurement {
  const m = measure(rest, follow, path, STARTING.smoothing);
  if ('failed' in m) throw new Error(m.failed);
  return m;
}

const info: RunInfo = {
  runId: 'run-1',
  build: '7',
  task: 'press',
  dots: 4,
  source: 'synthetic',
  browser: 'Test browser 1',
  path: 'none',
  picturesPerSecond: 29,
  answersPerSecond: 30,
  readingsPerSecond: 30,
  eyesSeen: 0.95,
  faceLostPrompts: [2],
  lapMs: LAP,
  radiusPx: 90,
  ring: 'orbit',
  config: STARTING,
  measurement: measured(),
  comfort: 4,
  light: 'good',
  note: '',
};

const targetsFrom = (startTime: number): Target[] =>
  layout(4).map((place, i) => ({ ...place, id: LABELS[i], cx: 0, cy: 0, radius: 90, lapMs: LAP, startTime }));

const reading = (target: Target, t: number, travel: number): Reading =>
  followSignal({ ...signal, path: target, travel, from: t, to: t + 1, seed: Math.round(t) })[0];

/** A live run on a synthetic signal, recorded as the page records it. */
function live(
  task: TaskKind,
  gaze: (prompt: number, named: string | null) => string | null,
  stopAt = Infinity,
  lost: (prompt: number, movingMs: number) => boolean = () => false,
) {
  const plan = planTask(task, 4, 3);
  const engine = createEngine(STARTING, measured());
  const run = createTaskRun(plan, START);
  const readings: Reading[] = [];
  const events: Recording['events'] = [];
  let targets: Target[] = [];
  const issue = (t: number) => {
    targets = targetsFrom(t + 2000);
    engine.setTargets(targets);
    events.push({ t, targets }, { t, named: run.tick(t).named });
  };
  issue(START);
  let prompt = run.tick(START).prompt;
  for (let i = 1; ; i++) {
    const t = START + i * FRAME;
    if (t >= stopAt) {
      run.interrupt(t);
      events.push({ t, mark: 'interrupted' });
      break;
    }
    const at = gaze(prompt, run.tick(t).named);
    const r = lost(prompt, t - targets[0].startTime)
      ? toReading([], t, { width: 640, height: 480 }, measured().openLevel)
      : reading(targets.find(({ id }) => id === at) ?? targets[0], t, at === null ? 0 : 1);
    readings.push(r);
    const { press } = engine.read(r);
    const view = press === null ? run.tick(t) : run.press(press, t);
    if (view.phase === 'done') break;
    if (task === 'press' && view.prompt !== prompt) issue(t);
    prompt = view.prompt;
  }
  const rec: Recording = { version: 2, kind: 'task', info: { ...info, task }, path, rest, follow, readings, events };
  return { rec, rows: run.rows() };
}

/** Right except for one wrong dot and one prompt with no following. */
const mixed = (prompt: number, named: string | null) =>
  prompt === 3 ? LABELS.find((l) => l !== named)! : prompt === 5 ? null : named;

const outcomes = (rows: TrialRow[]) => rows.map((row) => row.outcome);
const prompts = (rows: TrialRow[]) => rows.map((row) => row.prompt);
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/** No prompt is counted as pressed, and each is either missed or cut short. */
function expectUnpressed({ rows, cutShort }: ReturnType<typeof replay>) {
  expect(outcomes(rows).filter((outcome) => outcome !== 'missed')).toEqual([]);
  expect([...prompts(rows), ...cutShort].sort((a, b) => a - b)).toEqual(ALL);
}

/** Enough of RFC 4180 to read the export back. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [[]];
  const cell = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|$)/y;
  const body = text.replace(/^\uFEFF/, '');
  while (cell.lastIndex < body.length) {
    const [, raw, end] = cell.exec(body)!;
    rows.at(-1)!.push(raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw);
    if (end === '\r\n') rows.push([]);
  }
  rows.pop();
  return rows;
}

function records(text: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(text);
  return rows.map((row) => {
    expect(row).toHaveLength(header.length);
    return Object.fromEntries(header.map((name, i) => [name, row[i]]));
  });
}

/** A measurement that failed because the eyes rested all through it. */
const failed = ((): FailedMeasurement => {
  const still = followSignal({ ...signal, travel: 0, from: 5000, to: 11000, seed: 5 });
  const found = measure(rest, still, path, STARTING.smoothing);
  if (!('failed' in found)) throw new Error('measured');
  const { runId, build, source, browser, path: ran, picturesPerSecond, answersPerSecond, readingsPerSecond, lapMs, radiusPx } = info;
  const origin = { runId, build, source, browser, path: ran, picturesPerSecond, answersPerSecond, readingsPerSecond, lapMs, radiusPx };
  return { version: 2, kind: 'failed measurement', info: origin, ...found, path, rest, follow: still };
})();

const row: TrialRow = { prompt: 1, named: 'Music', pressed: 'Lights', outcome: 'wrong', timeMs: 1500 };

describe('synthetic results CSV', () => {
  it('synthetic: keeps a note with a formula, a comma, quotes and a line break intact and inert', () => {
    const note = '=1+1, "bright"\nsecond line';
    const text = resultsCsv([{ info: { ...info, note }, rows: [row] }]);
    expect(records(text)[0].note).toBe(`'${note}`);
  });

  it.each(['=', '+', '-', '@', '\t', '\r'])('synthetic: guards a text cell that begins with %j', (start) => {
    const text = resultsCsv([{ info: { ...info, note: `${start}x` }, rows: [row] }]);
    expect(records(text)[0].note).toBe(`'${start}x`);
  });

  it('synthetic: starts with a byte order mark and ends every line with CRLF', () => {
    const text = resultsCsv([{ info, rows: [row] }]);
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text.endsWith('\r\n')).toBe(true);
    expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
  });

  it('synthetic: has a column for every field the spec lists, and says synthetic', () => {
    const [only] = records(resultsCsv([{ info, rows: [row] }]));
    expect(only).toEqual({
      'run id': 'run-1',
      build: '7',
      task: 'press',
      'input source': 'synthetic',
      browser: 'Test browser 1',
      'worker or main page': 'none',
      'camera pictures per second': '29',
      'readings per second': '30',
      'share of task eyes were seen': '0.95',
      dots: '4',
      'lap time ms': '3000',
      'orbit radius px': '90',
      ring: 'orbit',
      'window ms': '1000',
      'score needed': '0.8',
      lead: '0.3',
      'fill time ms': '1000',
      'gate form': 'travel',
      smoothing: 'average 100 ms',
      'delay ms': String(info.measurement.delayMs),
      'travel-to-noise ratio': String(info.measurement.ratio),
      'prompt number': '1',
      'named button': 'Music',
      'pressed button': 'Lights',
      outcome: 'wrong',
      'time to press ms': '1500',
      'face lost': 'no',
      'comfort rating': '4',
      light: 'good',
      note: '',
    });
  });

  it('synthetic: says on each prompt whether the face was lost, and on a run with no presses too', () => {
    const rows = records(resultsCsv([
      { info, rows: [row, { ...row, prompt: 2 }] },
      { info: { ...info, task: 'read', faceLostPrompts: [0] }, rows: [] },
    ]));
    expect(rows.map((r) => r['face lost'])).toEqual(['no', 'yes', 'yes']);
  });

  it('synthetic: still exports a read task with no presses, as one row with no outcome', () => {
    const rows = records(resultsCsv([{ info: { ...info, task: 'read' }, rows: [] }]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ task: 'read', 'prompt number': '', outcome: '' });
  });

  it('synthetic: leaves missing numbers empty and keeps negative numbers as numbers', () => {
    const odd: RunInfo = {
      ...info,
      picturesPerSecond: null,
      readingsPerSecond: NaN,
      comfort: null,
      light: null,
      measurement: { ...info.measurement, ratio: -2 },
    };
    const [only] = records(resultsCsv([{ info: odd, rows: [{ ...row, pressed: null, timeMs: null }] }]));
    expect(only).toMatchObject({
      'camera pictures per second': '',
      'readings per second': '',
      'comfort rating': '',
      light: '',
      'pressed button': '',
      'time to press ms': '',
      'travel-to-noise ratio': '-2',
    });
  });
});

describe('synthetic raw export', () => {
  const { rec } = live('press', mixed, START + 5000);

  it('synthetic: reads back what it wrote', () => {
    const all = { tasks: [rec, rec], failedMeasurements: [failed] };
    expect(parseRaw(rawExport(all))).toEqual(all);
    expect(JSON.parse(rawExport(all)).map((r: { kind: string }) => r.kind)).toEqual(['failed measurement', 'task', 'task']);
  });

  it('synthetic: rejects another version in plain words', () => {
    for (const version of [1, 3]) {
      const other = JSON.stringify([{ ...rec, version }]);
      expect(() => parseRaw(other)).toThrow('This file was made by a different version of Orbit.');
    }
  });

  it.each([
    'not json',
    '{}',
    '[null]',
    '[{"version":2}]',
    JSON.stringify([{ ...rec, kind: 'failed measurement' }]),
    JSON.stringify([{ ...failed, kind: 'task' }]),
    JSON.stringify([{ ...failed, follow: [{}] }]),
    JSON.stringify([{ ...failed, info: {} }]),
    JSON.stringify([{ ...failed, info: { ...failed.info, source: 'somebody' } }]),
    JSON.stringify([{ ...rec, info: { ...rec.info, source: 'Eyes' } }]),
    JSON.stringify([{ ...rec, readings: [{}] }]),
    JSON.stringify([{ ...rec, events: [{ t: 1 }] }]),
  ])('synthetic: rejects %#, which is not a raw export, in plain words', (text) => {
    expect(() => parseRaw(text)).toThrow('This file is not an Orbit raw export.');
  });
});

describe('synthetic replay', () => {
  const press = live('press', mixed);

  it('synthetic: a recording replayed with its own settings gives the live rows', () => {
    expect(outcomes(press.rows)).toContain('correct');
    expect(outcomes(press.rows)).toContain('wrong');
    expect(outcomes(press.rows)).toContain('missed');
    const { tasks: [back] } = parseRaw(rawExport({ tasks: [press.rec], failedMeasurements: [] }));
    const result = replay(back, STARTING);
    expect(result.rows).toEqual(press.rows);
    expect(result.measurement).toEqual(info.measurement);
    expect(result.cutShort).toEqual([]);
  });

  it('synthetic: a score no dot can reach leaves every prompt missed or cut short', () => {
    const result = replay(press.rec, { ...STARTING, scoreNeeded: 1.1 });
    expectUnpressed(result);
    // Prompt 5 was not followed, so it ran its full time; the others ended at the live press.
    expect(prompts(result.rows)).toEqual([5]);
    expect(result.rows[0].named).toBe(press.rows[4].named);
  });

  it('synthetic: prompts that all ran their full time are all missed', () => {
    const { rec } = live('press', () => null);
    const { rows, cutShort } = replay(rec, { ...STARTING, scoreNeeded: 1.1 });
    expect(outcomes(rows)).toEqual(Array(10).fill('missed'));
    expect(cutShort).toEqual([]);
  });

  it('synthetic: a prompt whose replayed press would come after the live one is cut short, not missed', () => {
    const { rows, cutShort } = replay(press.rec, { ...STARTING, fillMs: 1500 });
    expect(cutShort).toContain(1);
    expect(prompts(rows)).not.toContain(1);
  });

  it('synthetic: blinks are worked out again from openness', () => {
    const readings = press.rec.readings.map((r, i) => (i % 3 === 0 ? { ...r, openness: 0.05 } : r));
    expectUnpressed(replay({ ...press.rec, readings }, STARTING));
  });

  it('synthetic: a prompt closed after its full time is missed even if the last reading came just before', () => {
    const targets = targetsFrom(START + 2000);
    const end = targets[0].startTime + 10001;
    const readings = [reading(targets[0], end - FRAME, 0)];
    const events: Recording['events'] = [
      { t: START, targets },
      { t: START, named: LABELS[0] },
      { t: end, targets: targetsFrom(end + 2000) },
    ];
    const { rows, cutShort } = replay({ ...press.rec, readings, events }, STARTING);
    expect(outcomes(rows)).toEqual(['missed']);
    expect(cutShort).toEqual([]);
  });

  it('synthetic: a press more than 10 seconds into a prompt does not count', () => {
    const targets = targetsFrom(START + 2000);
    const readings = Array.from({ length: 450 }, (_, i) => {
      const t = START + (i + 1) * FRAME;
      return reading(targets[0], t, t > targets[0].startTime + 10000 ? 1 : 0);
    });
    const events = [{ t: START, named: LABELS[0] }, { t: START, targets }];
    const { rows } = replay({ ...press.rec, readings, events }, STARTING);
    expect(rows).toEqual([{ prompt: 1, named: LABELS[0], pressed: null, outcome: 'missed', timeMs: null }]);
  });

  it.each(['look', 'read'] as const)('synthetic: %s task presses are all accidental, as they were live', (task) => {
    const { rec, rows } = live(task, () => LABELS[1]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.outcome === 'accidental')).toBe(true);
    expect(rows[0].named === null).toBe(task === 'read');
    expect(replay(rec, STARTING).rows).toEqual(rows);
  });

  it.each(['press', 'head'] as const)('synthetic: an interrupted %s task ends as it did live', (task) => {
    const { rec, rows } = live(task, (_, named) => named, START + 9000);
    expect(rows.at(-1)!.outcome).toBe('interrupted');
    expect(replay(rec, STARTING).rows).toEqual(rows);
  });

  it('synthetic: an interruption after an earlier replayed press is recorded against the same prompt', () => {
    const targets = targetsFrom(START + 2000);
    const readings = Array.from({ length: 180 }, (_, i) => reading(targets[0], START + (i + 1) * FRAME, 1));
    const events: Recording['events'] = [
      { t: START, targets },
      { t: START, named: LABELS[0] },
      { t: START + 6500, mark: 'interrupted' },
    ];
    const { rows } = replay({ ...press.rec, readings, events }, STARTING);
    expect(rows).toMatchObject([
      { prompt: 1, named: LABELS[0], outcome: 'correct' },
      { prompt: 1, named: LABELS[0], outcome: 'interrupted' },
    ]);
  });

  it('synthetic: a number JSON cannot hold makes its reading unusable, and the file stays readable', () => {
    // The reading that completed the first live press.
    const pressedAt = press.rec.events[0].t + 2000 + press.rows[0].timeMs!;
    const at = press.rec.readings.findIndex((r) => Math.abs(r.t - pressedAt) < 1);
    const changed = (over: Partial<Reading>) =>
      ({ ...press.rec, readings: press.rec.readings.map((r, i) => (i === at ? { ...r, ...over } : r)) });

    const { tasks: [back] } = parseRaw(rawExport({ tasks: [changed({ x: NaN })], failedMeasurements: [] }));
    const result = replay(back, STARTING);
    expect(result).toEqual(replay(changed({ usable: false }), STARTING));
    // Without that reading the press comes after the live one, so the prompt cannot be judged.
    expect(press.rows[0].outcome).toBe('correct');
    expect(result.cutShort).toEqual([1]);
  });

  it('synthetic: readings of a lost face replay as they were live', () => {
    // A short loss on the first prompt, which keeps the evidence, and a long one on the second, which clears it.
    const lost = (prompt: number, movingMs: number) =>
      (prompt === 1 && movingMs >= 1200 && movingMs < 1400) || (prompt === 2 && movingMs >= 1200 && movingMs < 1900);
    const { rec, rows } = live('press', (_, named) => named, Infinity, lost);
    const gone = rec.readings.filter((r) => !r.usable);
    expect(gone.length).toBeGreaterThan(20);
    expect(gone.every((r) => r.openness === 0 && !r.blink)).toBe(true);
    expect(rows[1].timeMs!).toBeGreaterThan(rows[2].timeMs! + 500);

    const result = replay(parseRaw(rawExport({ tasks: [rec], failedMeasurements: [] })).tasks[0], STARTING);
    expect(result.rows).toEqual(rows);
    expect(result.cutShort).toEqual([]);
  });

  it('synthetic: a recording that cannot be measured gives the reason and no rows', () => {
    const result = replay({ ...press.rec, rest: [] }, STARTING);
    expect(result).toMatchObject({ rows: [], cutShort: [], measurement: { failed: 'too-few-readings' } });
  });
});

describe('synthetic: the replay command', () => {
  const run = (all: RawExport) => {
    const folder = mkdtempSync(join(tmpdir(), 'orbit-replay-'));
    try {
      const file = join(folder, 'raw.json');
      writeFileSync(file, rawExport(all));
      const script = fileURLToPath(new URL('../../scripts/replay.mjs', import.meta.url));
      return spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script, file], { encoding: 'utf8' });
    } finally {
      rmSync(folder, { recursive: true });
    }
  };

  it('synthetic: measures a failed measurement again, and needs no task for it', () => {
    const { stdout, stderr, status } = run({ tasks: [], failedMeasurements: [failed] });
    expect([stderr, status]).toEqual(['', 0]);
    expect(stdout).toContain('run-1, synthetic, lap 3 s, orbit 90 px, eyes-not-travelling when recorded');
    expect(stdout).toMatch(/starting values +eyes-not-travelling, ratio -?\d\.\d\d, agreement -?\d\.\d\d/);
    expect(stdout).toMatch(/no smoothing +eyes-not-travelling/);
    expect(stdout).not.toContain('Cut short');
  });

  it('synthetic: says that a run was read too seldom to judge', () => {
    const { rec } = live('press', mixed);
    const slow = { ...rec, readings: rec.readings.filter((_, i) => i % 5 === 0) };
    expect(run({ tasks: [slow], failedMeasurements: [] }).stdout).toContain('1 read too seldom to judge');
  });

  it('synthetic: gives tasks and failed measurements apart, and never counts an interrupted run as unseen', () => {
    const cut = live('press', (_, named) => named, START + 1000).rec;
    const { stdout, status } = run({ tasks: [cut], failedMeasurements: [failed] });
    expect(status).toBe(0);
    expect(stdout).toContain('press, 4 dots, synthetic');
    expect(stdout).toContain('(1 interrupted)');
    expect(stdout).not.toContain('too little to judge');
    expect(stdout).toContain('eyes-not-travelling when recorded');
  });
});
