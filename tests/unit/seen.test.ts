import { describe, expect, test } from 'vitest';
import { layout } from '../../src/engine/dots.ts';
import { createEngine, STARTING } from '../../src/engine/engine.ts';
import type { Measurement, Target } from '../../src/engine/types.ts';
import type { Recording } from '../../src/lab/csv.ts';
import { eyesSeen } from '../../src/lab/seen.ts';
import { followSignal } from '../../src/sources/synthetic.ts';

const [place] = layout(1);
const target: Target = { ...place, id: 'a', cx: 0, cy: 0, radius: 1, lapMs: 3000, startTime: 2000 };
const events: Recording['events'] = [{ t: 0, targets: [target] }, { t: 12_000, targets: [] }];
const shareAt = (rate: number) =>
  eyesSeen(followSignal({ path: target, delayMs: 0, noise: 0, from: 10, to: 12_001, rate, seed: 1 }), events, false, STARTING.windowShareOfLap).share!;

describe('synthetic: how long readings speak for', () => {
  test('synthetic: a steady reading rate is seen throughout, down to 4 a second', () => {
    for (const rate of [30, 10, 4]) expect(shareAt(rate), `${rate}`).toBeGreaterThan(0.97);
    // A timer that runs a little late must not turn 100% into nothing.
    expect(shareAt(3.9)).toBeGreaterThan(0.95);
  });

  test('synthetic: a longer gap counts for its last quarter of a second only', () => {
    expect(shareAt(2)).toBeCloseTo(0.5, 1);
    expect(shareAt(1)).toBeCloseTo(0.25, 1);
  });
});

describe('synthetic: whether the readings came often enough for a press', () => {
  const m: Measurement = {
    restNoise: { x: 0.01, y: 0.01, rawX: 0.01, rawY: 0.01 },
    openLevel: 0.3,
    delayMs: 0,
    travel: { x: 1, y: 1 },
    faceSize: 0.3,
    ratio: 100,
  };
  const signal = (rate: number) => followSignal({ path: target, delayMs: 0, noise: 0, from: 0, to: 12_001, rate, seed: 1 });

  test('synthetic: says no exactly where the engine never presses for eyes that follow perfectly', () => {
    const answers = new Set<boolean>();
    for (const windowShareOfLap of [1 / 3, 1 / 2]) {
      for (const rate of [4, 4.5, 5, 6, 6.8, 7.2, 8, 10, 15, 30]) {
        const engine = createEngine({ ...STARTING, windowShareOfLap }, m);
        engine.setTargets([target]);
        const readings = signal(rate);
        const pressed = readings.some((r) => engine.read(r).press !== null);
        const { readEnough } = eyesSeen(readings, events, false, windowShareOfLap);
        expect(readEnough, `${rate} a second, window ${windowShareOfLap}`).toBe(pressed);
        answers.add(pressed);
      }
    }
    expect(answers.size).toBe(2);
  });

  test('synthetic: one short stretch of good readings does not make up for a slow run', () => {
    const readings = [...signal(6).filter((r) => r.t < 9000), ...signal(30).filter((r) => r.t >= 9000)];
    expect(eyesSeen(readings, events, false, 1 / 3)).toMatchObject({ readEnough: false });
  });
});
