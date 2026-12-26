import { describe, expect, test } from 'vitest';
import { layout } from '../../src/engine/dots.ts';
import type { Target } from '../../src/engine/types.ts';
import type { Recording } from '../../src/lab/csv.ts';
import { eyesSeen } from '../../src/lab/seen.ts';
import { followSignal } from '../../src/sources/synthetic.ts';

const [place] = layout(1);
const target: Target = { ...place, id: 'a', cx: 0, cy: 0, radius: 1, lapMs: 3000, startTime: 2000 };
const events: Recording['events'] = [{ t: 0, targets: [target] }, { t: 12_000, targets: [] }];
const shareAt = (rate: number) =>
  eyesSeen(followSignal({ path: target, delayMs: 0, noise: 0, from: 10, to: 12_001, rate, seed: 1 }), events, false).share!;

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
