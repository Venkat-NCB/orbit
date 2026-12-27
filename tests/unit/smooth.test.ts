import { describe, expect, it } from 'vitest';
import { axisFit } from '../../src/engine/correlate.ts';
import { unitPosition } from '../../src/engine/dots.ts';
import { createSmoother } from '../../src/engine/smooth.ts';
import type { Path, Reading } from '../../src/engine/types.ts';
import { followSignal } from '../../src/sources/synthetic.ts';

const path: Path = { startAngle: 0, direction: 1, lapMs: 3000, startTime: 0 };
const signal = followSignal({ path, delayMs: 0, noise: 0, from: 0, to: 1000, seed: 1 });
const at = (t: number, x: number, over: Partial<Reading> = {}): Reading =>
  ({ ...signal[0], t, x, y: 2 * x, ...over });

function oneEuroLag(travel: number, axis: 'x' | 'y'): number {
  const smooth = createSmoother({ kind: 'oneEuro' });
  const out = followSignal({ path, delayMs: 0, noise: 0, travel, from: 0, to: 33000, seed: 1 })
    .map(smooth)
    .filter((r) => r.t >= 3000);
  let best = { lag: 0, r: -1 };
  for (let lag = 0; lag <= 700; lag += 5) {
    const dot = out.map((s) => unitPosition(path, s.t - lag)[axis]);
    const { r } = axisFit(out.map((s) => s[axis]), dot);
    if (r > best.r) best = { lag, r };
  }
  return best.lag;
}

describe('synthetic smoothing', () => {
  it('synthetic: none returns its input unchanged', () => {
    const smooth = createSmoother({ kind: 'none' });
    for (const r of followSignal({ path, delayMs: 0, noise: 0.2, from: 0, to: 500, seed: 2 })) {
      expect(smooth(r)).toEqual(r);
    }
  });

  it('synthetic: a short average lags a ramp by half its length', () => {
    const smooth = createSmoother({ kind: 'average', ms: 200 });
    const step = 1000 / 30;
    for (let i = 0; i < 60; i++) {
      const t = i * step;
      const out = smooth(at(t, t));
      if (t < 200) continue;
      expect(Math.abs(t - out.x - 100)).toBeLessThanOrEqual(step);
      expect(out.y).toBeCloseTo(2 * out.x);
      expect(out.t).toBe(t);
    }
  });

  for (const kind of ['average', 'oneEuro'] as const) {
    const make = () => createSmoother(kind === 'average' ? { kind, ms: 1000 } : { kind });

    it(`synthetic: ${kind} is reset by a gap over 500 ms, and not by one of 500 ms`, () => {
      const short = make();
      short(at(0, 0));
      expect(short(at(500, 1)).x).toBeLessThan(1);
      const long = make();
      long(at(0, 0));
      expect(long(at(501, 1)).x).toBe(1);
    });

    it(`synthetic: ${kind} passes an unusable reading through and keeps nothing of it`, () => {
      const smooth = make();
      smooth(at(0, 1));
      const lost = at(33, 50, { usable: false });
      expect(smooth(lost)).toEqual(lost);
      expect(smooth(at(66, 1)).x).toBeCloseTo(1);
    });
  }

  it('synthetic: the one-euro copy smooths its first change from 0, at the start and after a reset', () => {
    const smooth = createSmoother({ kind: 'oneEuro' });
    const second = (from: number) => {
      smooth(at(from, 0));
      return smooth(at(from + 100, 0.01));
    };
    for (const out of [second(0), second(1000)]) {
      expect(out.x).toBeCloseTo(0.0029546, 6);
      expect(out.y).toBeCloseTo(0.0089336, 6);
    }
  });

  for (const axis of ['x', 'y'] as const) {
    it(`synthetic: the one-euro copy lags small eye movement on ${axis} as worked out`, () => {
      expect(Math.abs(oneEuroLag(0.0125, axis) - 310)).toBeLessThanOrEqual(30);
      expect(Math.abs(oneEuroLag(0.025, axis) - 205)).toBeLessThanOrEqual(30);
    });
  }
});
