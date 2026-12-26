import { describe, expect, it } from 'vitest';
import { measure } from '../../src/engine/measure.ts';
import type { Path, Reading, Smoothing } from '../../src/engine/types.ts';
import { followSignal } from '../../src/sources/synthetic.ts';

const path: Path = { startAngle: 0, direction: 1, lapMs: 3000, startTime: 0 };
const average: Smoothing = { kind: 'average', ms: 100 };

const still = (to: number, noise = 0.1, seed = 1) =>
  followSignal({ path, delayMs: 0, noise, travel: 0, from: 0, to, seed });
const following = (over: { noise?: number; travel?: number; to?: number; delayMs?: number } = {}) =>
  followSignal({ path, delayMs: 180, noise: 0.1, from: 10000, to: 16000, seed: 2, ...over });

/** Shuts the eyes from each start for 200 ms, throwing the signal off as a lid does. */
const blinking = (readings: Reading[], starts: number[]) =>
  readings.map((r) =>
    starts.some((s) => r.t >= s && r.t < s + 200) ? { ...r, openness: r.openness * 0.2, y: r.y + 3 } : r);

function measured(rest: Reading[], follow: Reading[]) {
  const result = measure(rest, follow, path, average);
  if ('failed' in result) throw new Error(result.failed);
  return result;
}

const numbers = (value: object): number[] =>
  Object.values(value).flatMap((v) => (typeof v === 'number' ? [v] : typeof v === 'object' ? numbers(v) : []));

describe('synthetic measurement', () => {
  it('synthetic: finds delay, travel and ratio from a 6 s follow', () => {
    const m = measured(still(3000), following());
    expect(Math.abs(m.delayMs - 230)).toBeLessThanOrEqual(30);
    expect(Math.abs(m.travel.x - 1)).toBeLessThanOrEqual(0.15);
    expect(Math.abs(m.travel.y - 1)).toBeLessThanOrEqual(0.15);
    expect(m.ratio).toBeGreaterThanOrEqual(8);
    expect(m.ratio).toBeLessThanOrEqual(12);
    expect(m.openLevel).toBe(still(100)[0].openness);
    expect(m.faceSize).toBe(still(100)[0].faceSize);
    expect(m.restNoise.x).toBeLessThan(m.restNoise.rawX);
    expect(m.restNoise.y).toBeLessThan(m.restNoise.rawY);
  });

  it('synthetic: two blinks at rest hardly change the rest noise', () => {
    const clean = measured(still(3000), following()).restNoise;
    const blinked = measured(blinking(still(3000), [700, 1900]), following()).restNoise;
    for (const key of ['x', 'y', 'rawX', 'rawY'] as const) {
      expect(Math.abs(blinked[key] / clean[key] - 1)).toBeLessThanOrEqual(0.2);
    }
  });

  it('synthetic: drops 100 ms either side of a blink', () => {
    // 30 readings, 6 of them shut: 24 would remain without the margins, 18 with them.
    expect(measure(blinking(still(1000), [390]), following(), path, average))
      .toEqual({ failed: 'too-few-readings', ratio: null, agreement: null });
  });

  it('synthetic: says when there are too few readings', () => {
    const few = { failed: 'too-few-readings', ratio: null, agreement: null };
    expect(measure(still(3000).slice(0, 10), following(), path, average)).toEqual(few);
    expect(measure(still(3000), following().slice(0, 10), path, average)).toEqual(few);
    expect(measure([], [], path, average)).toEqual(few);
    const lost = following().map((r) => ({ ...r, usable: false }));
    expect(measure(still(3000), lost, path, average)).toEqual(few);
  });

  it('synthetic: needs 60 follow readings after the first second', () => {
    // 3 s at 30 a second: 90 readings, 60 of them after the first second.
    expect(measure(still(3000), following({ to: 13000 }), path, average)).not.toHaveProperty('failed');
    expect(measure(still(3000), following({ to: 13000 }).slice(0, -1), path, average))
      .toEqual({ failed: 'too-few-readings', ratio: null, agreement: null });
  });

  for (const field of ['x', 'y', 'openness', 'faceSize'] as const) {
    it(`synthetic: a reading with a non-finite ${field} counts as unusable`, () => {
      for (const bad of [NaN, Infinity, -Infinity]) {
        const spoil = (readings: Reading[], over: Partial<Reading>) =>
          readings.map((r, i) => (i % 10 === 5 ? { ...r, ...over } : r));
        const spoilt = measured(spoil(still(3000), { [field]: bad }), spoil(following(), { [field]: bad }));
        const unusable = measured(
          spoil(still(3000), { usable: false }),
          spoil(following(), { usable: false }),
        );
        expect(spoilt).toEqual(unusable);
      }
    });
  }

  it('synthetic: says when the eyes stay still during the follow', () => {
    const travelling = { failed: 'eyes-not-travelling' };
    expect(measure(still(3000), following({ travel: 0 }), path, average)).toMatchObject(travelling);
    expect(measure(still(3000, 0), following({ travel: 0, noise: 0 }), path, average)).toMatchObject(travelling);
  });

  it('synthetic: says when no delay is clear', () => {
    expect(measure(still(3000), following({ noise: 2 }), path, average)).toMatchObject({ failed: 'no-clear-delay' });
  });

  it('synthetic: no number is ever NaN or infinite, even from a noiseless signal', () => {
    const m = measured(still(3000, 0), following({ noise: 0 }));
    expect(numbers(m)).toHaveLength(10);
    expect(numbers(m).every(Number.isFinite)).toBe(true);
    expect(m.restNoise).toEqual({ x: 1e-6, y: 1e-6, rawX: 1e-6, rawY: 1e-6 });
  });
});

describe('synthetic measurement that fails', () => {
  const flipped = (readings: Reading[]) => readings.map((r) => ({ ...r, x: -r.x }));

  it('synthetic: gives the ratio and the best agreement it found', () => {
    const away = measure(still(3000), still(6000, 0.1, 9), path, average);
    expect(away).toMatchObject({ failed: 'eyes-not-travelling' });
    if (!('failed' in away)) return;
    expect(away.ratio!).toBeLessThan(1);
    expect(away.agreement!).toBeLessThan(0.6);
  });

  it('synthetic: names a mirrored camera, and does not measure with it', () => {
    for (const noise of [0.05, 0.1, 0.2]) {
      const result = measure(flipped(still(3000, noise)), flipped(following({ noise })), path, average);
      expect(result).toMatchObject({ failed: 'mirrored-picture' });
      if (!('failed' in result)) return;
      expect(result.agreement!).toBeGreaterThan(0.8);
      expect(result.ratio!).toBeGreaterThan(1);
    }
  });

  it('synthetic: names a mirrored camera at a slower lap and past a blink, but not from less than a lap', () => {
    const at = (lapMs: number) => {
      const o = { path: { ...path, lapMs }, delayMs: 180, noise: 0.1, seed: 3 };
      const follow = blinking(followSignal({ ...o, from: 10000, to: 16000 }), [13000]);
      return measure(flipped(still(2000)), flipped(follow), o.path, average);
    };
    expect(at(3000)).toMatchObject({ failed: 'mirrored-picture' });
    expect(at(4500)).toMatchObject({ failed: 'mirrored-picture' });
    expect(at(6000)).toMatchObject({ failed: expect.stringMatching(/^(eyes-not-travelling|no-clear-delay)$/) });
  });

  it('synthetic: never blames a mirror for wavering eyes that were seen on part of the lap only', () => {
    for (const [lapMs, seenMs] of [[2500, 2100], [3000, 2600], [4500, 2100], [6000, 2100], [6000, 3100]]) {
      for (let seed = 1; seed <= 100; seed++) {
        const o = { path: { ...path, lapMs, startTime: 10000 }, delayMs: 150, from: 10000, to: 10000 + seenMs, rate: 60 };
        const waver = followSignal({ ...o, travel: 0, noise: 0.5, correlatedMs: 1000, seed: seed + 1000 });
        const follow = followSignal({ ...o, noise: 0.1, seed }).map((r, i) => ({ ...r, x: r.x + waver[i].x, y: r.y + waver[i].y }));
        expect(measure(still(2000), follow, o.path, average), `lap ${lapMs}, ${seenMs} ms, seed ${seed}`)
          .not.toMatchObject({ failed: 'mirrored-picture' });
      }
    }
  });

  it('synthetic: never blames a mirror for resting eyes, nor for eyes that follow in heavy noise', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const o = { path, delayMs: 180, noise: seed % 2 ? 0.1 : 0.7, correlatedMs: seed % 3 ? 300 : 0 };
      const rest = followSignal({ ...o, travel: 0, from: 0, to: 2000, seed });
      const follow = followSignal({ ...o, travel: seed % 2 ? 0 : 1, from: 10000, to: 16000, seed: seed + 1000 });
      expect(measure(rest, follow, path, average), `seed ${seed}`).not.toMatchObject({ failed: 'mirrored-picture' });
    }
  });
});
