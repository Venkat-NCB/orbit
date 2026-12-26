import { createEngine } from '../engine/engine.ts';
import { BLINK_OPENNESS, measure, type MeasureFailure } from '../engine/measure.ts';
import type { EngineConfig, Measurement, Reading, Target } from '../engine/types.ts';
import type { Recording } from './csv.ts';
import { ANSWER_MS, IDLE_MS, PROMPTS, type TrialRow } from './trials.ts';

/** A number the file could not hold makes its reading unusable. */
function reread(r: Reading, openLevel: number): Reading {
  const usable = r.usable && [r.x, r.y, r.openness, r.faceSize].every(Number.isFinite);
  return { ...r, usable, blink: usable && r.openness < BLINK_OPENNESS * openLevel };
}

function scorer(task: Recording['info']['task']) {
  const rows: TrialRow[] = [];
  let targets: Target[] = [];
  let count = 0;
  /** The prompt still waiting for its press. */
  let open: { named: string; at: number } | undefined;
  let named: string | null = null;
  let idleFrom: number | undefined;

  /** The press task's targets start moving after the prompt's still period. */
  const moving = () => (open && targets[0] && targets[0].startTime > open.at ? targets[0].startTime : undefined);

  function decide(outcome: TrialRow['outcome'], pressed: string | null, timeMs: number | null) {
    rows.push({ prompt: count, named: open ? open.named : named, pressed, outcome, timeMs });
    open = undefined;
  }

  const miss = () => open && decide('missed', null, null);

  return {
    targets(next: Target[], t: number) {
      const liveFrom = moving();
      if (liveFrom !== undefined && t >= liveFrom) miss();
      targets = next;
      idleFrom ??= next[0]?.startTime;
    },
    named(label: string | null) {
      if (task !== 'press') named = label;
    },
    prompt(label: string, t: number) {
      miss();
      count += 1;
      open = { named: label, at: t };
    },
    press(id: string, t: number) {
      if (task === 'press') {
        const from = moving();
        if (from === undefined || t < from || t - from > ANSWER_MS) return;
        decide(id === open!.named ? 'correct' : 'wrong', id, t - from);
      } else {
        if (idleFrom === undefined || t < idleFrom || t - idleFrom > IDLE_MS[task]) return;
        decide('accidental', id, t - idleFrom);
      }
    },
    interrupt() {
      // The replay may have decided a prompt live did not: the interruption then goes on the next one.
      if (task === 'press' && !open) {
        if (count === PROMPTS) return;
        count += 1;
      }
      decide('interrupted', null, null);
    },
    end: (): TrialRow[] => {
      miss();
      return rows;
    },
  };
}

export function replay(
  rec: Recording,
  config: EngineConfig,
): { rows: TrialRow[]; measurement: Measurement | { failed: MeasureFailure } } {
  const measurement = measure(rec.rest, rec.follow, rec.path, config.smoothing);
  if ('failed' in measurement) return { rows: [], measurement };

  const { task } = rec.info;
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
      } else if ('mark' in event) {
        score.interrupt();
        interrupted = true;
      } else if (task === 'press' && event.named !== null) score.prompt(event.named, event.t);
      else score.named(event.named);
    }
  }

  for (const r of rec.readings) {
    applyEvents(r.t);
    if (interrupted) break;
    const { press } = engine.read(reread(r, measurement.openLevel));
    if (press !== null) score.press(press, r.t);
  }
  applyEvents(Infinity);
  return { rows: score.end(), measurement };
}
