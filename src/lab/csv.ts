import type { EngineConfig, Measurement, Path, Reading, Smoothing, Target } from '../engine/types.ts';
import type { TaskKind, TrialRow } from './trials.ts';

export interface Rates {
  /** Null where no camera was used, or too few pictures came to tell. */
  picturesPerSecond: number | null;
  /** Pictures the eye reader dealt with, whether or not it found eyes in them. */
  answersPerSecond: number;
  /** Pictures it found the eyes in. */
  readingsPerSecond: number;
}

export interface RunInfo extends Rates {
  runId: string;
  build: string;
  task: TaskKind;
  dots: number;
  source: 'eyes' | 'synthetic';
  browser: string;
  path: 'worker' | 'main page' | 'none';
  /** The share of the time with moving dots in which the eyes could be read. */
  eyesSeen: number | null;
  /** The prompts in which the face was lost. A task without prompts counts as prompt 0. */
  faceLostPrompts: number[];
  lapMs: number;
  radiusPx: number;
  ring: 'orbit' | 'label';
  config: EngineConfig;
  measurement: Measurement;
  comfort: number | null;
  light: 'good' | 'poor' | null;
  note: string;
}

export interface Recording {
  version: 1;
  info: RunInfo;
  path: Path;
  rest: Reading[];
  follow: Reading[];
  readings: Reading[];
  events: (
    | { t: number; targets: Target[] }
    | { t: number; named: string | null }
    | { t: number; mark: 'interrupted' }
    /** Readings stopped coming after this moment, and the engine started afresh with the next one. */
    | { t: number; mark: 'stalled' }
  )[];
}

type Cell = string | number | null;

const smoothingName = (s: Smoothing) => (s.kind === 'average' ? `average ${s.ms} ms` : s.kind === 'oneEuro' ? 'one-euro' : 'none');

const COLUMNS: [string, (info: RunInfo, row: TrialRow | undefined) => Cell][] = [
  ['run id', (i) => i.runId],
  ['build', (i) => i.build],
  ['task', (i) => i.task],
  ['input source', (i) => i.source],
  ['browser', (i) => i.browser],
  ['worker or main page', (i) => i.path],
  ['camera pictures per second', (i) => i.picturesPerSecond],
  ['readings per second', (i) => i.readingsPerSecond],
  ['share of task eyes were seen', (i) => i.eyesSeen],
  ['dots', (i) => i.dots],
  ['lap time ms', (i) => i.lapMs],
  ['orbit radius px', (i) => i.radiusPx],
  ['ring', (i) => i.ring],
  ['window ms', (i) => i.config.windowShareOfLap * i.lapMs],
  ['score needed', (i) => i.config.scoreNeeded],
  ['lead', (i) => i.config.lead],
  ['fill time ms', (i) => i.config.fillMs],
  ['gate form', (i) => i.config.gate],
  ['smoothing', (i) => smoothingName(i.config.smoothing)],
  ['delay ms', (i) => i.measurement.delayMs],
  ['travel-to-noise ratio', (i) => i.measurement.ratio],
  ['prompt number', (_, r) => r?.prompt ?? null],
  ['named button', (_, r) => r?.named ?? null],
  ['pressed button', (_, r) => r?.pressed ?? null],
  ['outcome', (_, r) => r?.outcome ?? null],
  ['time to press ms', (_, r) => r?.timeMs ?? null],
  ['face lost', (i, r) => (i.faceLostPrompts.includes(r?.prompt ?? 0) ? 'yes' : 'no')],
  ['comfort rating', (i) => i.comfort],
  ['light', (i) => i.light],
  ['note', (i) => i.note],
];

/** A leading apostrophe stops a spreadsheet from running typed text as a formula. */
function cell(value: Cell): string {
  if (value === null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function resultsCsv(runs: { info: RunInfo; rows: TrialRow[] }[]): string {
  const lines = [COLUMNS.map(([name]) => name)];
  for (const { info, rows } of runs) {
    for (const row of rows.length ? rows : [undefined]) {
      lines.push(COLUMNS.map(([, value]) => cell(value(info, row))));
    }
  }
  return `\uFEFF${lines.map((line) => `${line.join(',')}\r\n`).join('')}`;
}

export function rawExport(recordings: Recording[]): string {
  return JSON.stringify(recordings);
}

const NOT_AN_EXPORT = 'This file is not an Orbit raw export.';
const OTHER_VERSION = 'This file was made by a different version of Orbit.';

type Loose = Record<string, unknown>;

const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown) => typeof v === 'number';
/** JSON writes a number it cannot hold as null. */
const isSample = (v: unknown) => v === null || isNumber(v);
const listOf = (v: unknown, is: (item: Loose) => boolean) => Array.isArray(v) && v.every((item) => isObject(item) && is(item));

const isPath = (p: Loose) => [p.startAngle, p.direction, p.lapMs, p.startTime].every(isNumber);
const isTarget = (t: Loose) => isPath(t) && typeof t.id === 'string' && [t.cx, t.cy, t.radius].every(isNumber);

const isReading = (r: Loose) =>
  isNumber(r.t) && typeof r.usable === 'boolean' && [r.x, r.y, r.openness, r.faceSize].every(isSample)
  && isObject(r.head) && [r.head.yaw, r.head.pitch, r.head.x, r.head.y].every(isSample);

const isEvent = (e: Loose) =>
  isNumber(e.t)
  && (listOf(e.targets, isTarget) || e.named === null || typeof e.named === 'string' || e.mark === 'interrupted' || e.mark === 'stalled');

function isRecording(r: Loose): boolean {
  const { info } = r;
  return isObject(info)
    && ['press', 'read', 'look', 'head'].includes(info.task as string)
    && typeof info.source === 'string'
    && [info.dots, info.lapMs].every(isNumber)
    && isObject(info.config) && isObject(info.measurement)
    && isObject(r.path) && isPath(r.path)
    && [r.rest, r.follow, r.readings].every((readings) => listOf(readings, isReading))
    && listOf(r.events, isEvent);
}

export function parseRaw(text: string): Recording[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(NOT_AN_EXPORT);
  }
  if (!Array.isArray(data)) throw new Error(NOT_AN_EXPORT);
  for (const item of data) {
    if (!isObject(item) || item.version === undefined) throw new Error(NOT_AN_EXPORT);
    if (item.version !== 1) throw new Error(OTHER_VERSION);
    if (!isRecording(item)) throw new Error(NOT_AN_EXPORT);
  }
  return data as Recording[];
}
