import { createEngine } from '../engine/engine.ts';
import { isShut, measure, type FailedMeasure } from '../engine/measure.ts';
import type { EngineConfig, Measurement, Reading, Target } from '../engine/types.ts';
import type { Recording } from './csv.ts';
import { eyesSeen, type Seen } from './seen.ts';
import { ANSWER_MS, IDLE_MS, type TrialRow } from './trials.ts';

/** A number the file could not hold makes its reading unusable. */
function reread(r: Reading, openLevel: number): Reading {
  const usable = r.usable && [r.x, r.y, r.openness, r.faceSize].every(Number.isFinite);
  return { ...r, usable, blink: usable && isShut(r.openness, openLevel) };
}

function scorer(task: Recording['info']['task']) {
  const rows: TrialRow[] = [];
  const cutShort: number[] = [];
  let targets: Target[] = [];
  let count = 0;
  let named: string | null = null;
  /** Set while a prompt waits for its press: when it was named. */
  let openSince: number | undefined;
  let idleFrom: number | undefined;
  let readTo = -Infinity;

  /** The press task's targets start moving after the prompt's still period. */
  const moving = () =>
    openSince !== undefined && targets[0] && targets[0].startTime > openSince ? targets[0].startTime : undefined;

  function decide(outcome: TrialRow['outcome'], pressed: string | null, timeMs: number | null) {
    rows.push({ prompt: count, named, pressed, outcome, timeMs });
    openSince = undefined;
  }

  /** A prompt with no press is missed only if the recording covers its whole answer time. */
  function close(at: number) {
    if (openSince === undefined) return;
    const liveFrom = moving();
    if (liveFrom !== undefined && at - liveFrom >= ANSWER_MS) return decide('missed', null, null);
    cutShort.push(count);
    openSince = undefined;
  }

  return {
    targets(next: Target[], t: number) {
      const liveFrom = moving();
      if (liveFrom !== undefined && t >= liveFrom) close(t);
      targets = next;
      idleFrom ??= next[0]?.startTime;
    },
    named(label: string | null, t: number) {
      if (task === 'press') {
        if (label === null) return;
        close(readTo);
        count += 1;
        openSince = t;
      }
      named = label;
    },
    reading(t: number) {
      readTo = t;
    },
    press(id: string, t: number) {
      if (task === 'press') {
        const from = moving();
        if (from === undefined || t < from || t - from > ANSWER_MS) return;
        decide(id === named ? 'correct' : 'wrong', id, t - from);
      } else {
        if (idleFrom === undefined || t < idleFrom || t - idleFrom > IDLE_MS[task]) return;
        decide('accidental', id, t - idleFrom);
      }
    },
    // On the prompt the live run was on, even if the replay has already answered it.
    interrupt() {
      decide('interrupted', null, null);
    },
    end() {
      close(readTo);
      return { rows, cutShort };
    },
  };
}

export function replay(
  rec: Recording,
  config: EngineConfig,
): { rows: TrialRow[]; cutShort: number[]; seen: Seen; measurement: Measurement | FailedMeasure } {
  const measurement = measure(rec.rest, rec.follow, rec.path, config.smoothing);
  const { task } = rec.info;
  if ('failed' in measurement) {
    return { rows: [], cutShort: [], seen: { share: null, lostPrompts: [], readEnough: false }, measurement };
  }

  const readings = rec.readings.map((r) => reread(r, measurement.openLevel));
  const engine = createEngine(config, measurement);
  const score = scorer(task);
  let next = 0;
  let interrupted = false;

  /** A reading comes before an event of the same time: live, the event answered the reading. */
  function applyEvents(before: number) {
    while (!interrupted && next < rec.events.length && rec.events[next].t < before) {
      const event = rec.events[next++];
      if ('targets' in event) {
        score.targets(event.targets, event.t);
        engine.setTargets(event.targets);
      } else if ('mark' in event && event.mark === 'stalled') {
        engine.setPaused(true);
        engine.setPaused(false);
      } else if ('mark' in event) {
        score.interrupt();
        interrupted = true;
      } else score.named(event.named, event.t);
    }
  }

  for (const r of readings) {
    applyEvents(r.t);
    if (interrupted) break;
    score.reading(r.t);
    const { press } = engine.read(r);
    if (press !== null) score.press(press, r.t);
  }
  applyEvents(Infinity);
  const seen = eyesSeen(readings, rec.events, task === 'press', config.windowShareOfLap);
  return { ...score.end(), seen, measurement };
}
