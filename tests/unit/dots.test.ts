import { describe, expect, test } from 'vitest';
import { axisFit, worstOtherScore } from '../../src/engine/correlate.ts';
import { layout, unitPosition } from '../../src/engine/dots.ts';
import type { Path } from '../../src/engine/types.ts';

const paths = (dots: { startAngle: number; direction: 1 | -1 }[]): Path[] =>
  dots.map((dot) => ({ ...dot, lapMs: 3000, startTime: 0 }));

describe('layout', () => {
  const places = (count: number) => layout(count).map((d) => [d.startAngle, d.direction]);

  test('pairs opposite directions at evenly spaced start angles', () => {
    expect(places(1)).toEqual([[0, 1]]);
    expect(places(2)).toEqual([[0, 1], [0, -1]]);
    expect(places(4)).toEqual([[0, 1], [0, -1], [180, 1], [180, -1]]);
    expect(places(6)).toEqual([[0, 1], [0, -1], [120, 1], [120, -1], [240, 1], [240, -1]]);
  });

  test('an odd count is the next even layout without its last dot', () => {
    expect(places(3)).toEqual(places(4).slice(0, 3));
  });

  test('refuses no dots', () => {
    expect(() => layout(0)).toThrow(RangeError);
  });
});

describe('unitPosition', () => {
  const path: Path = { startAngle: 0, direction: 1, lapMs: 3000, startTime: 1000 };

  test('turns clockwise from the top with y growing downward', () => {
    const quarter = unitPosition(path, 1750);
    expect(quarter.x).toBeCloseTo(1);
    expect(quarter.y).toBeCloseTo(0);
    expect(unitPosition({ ...path, direction: -1 }, 1750).x).toBeCloseTo(-1);
  });

  test('stays at the start angle before startTime', () => {
    expect(unitPosition(path, 250)).toEqual(unitPosition(path, 1000));
    expect(unitPosition(path, 250)).toEqual({ x: 0, y: -1 });
  });
});

describe('axisFit', () => {
  const series = [0, 0.3, 0.9, 0.4, -0.5, -1];

  test('a series fits itself and opposes its negative', () => {
    const same = axisFit(series, series);
    expect(same.r).toBeCloseTo(1);
    expect(same.slope).toBeCloseTo(1);
    expect(axisFit(series, series.map((v) => -v)).r).toBeCloseTo(-1);
  });

  test('slope is eye travel per unit of dot travel, eyeVar the eye variance', () => {
    const fit = axisFit([0, 2, 4], [0, 1, 2]);
    expect(fit.slope).toBeCloseTo(2);
    expect(fit.eyeVar).toBeCloseTo(8 / 3);
  });

  test('a flat series gives r 0 and slope 0', () => {
    // 0.1 has no exact binary form, so its computed mean is not exactly 0.1.
    const flat = series.map(() => 0.1);
    for (const fit of [axisFit(series, flat), axisFit(flat, series), axisFit(flat, flat), axisFit([], [])]) {
      expect(fit.r).toBe(0);
      expect(fit.slope).toBe(0);
    }
    expect(axisFit(flat, series).eyeVar).toBe(0);
  });
});

describe('synthetic dot-set check, 3000 ms lap', () => {
  const worst = (count: number, windowMs: number, errorMs = 0) =>
    worstOtherScore(paths(layout(count)), windowMs, errorMs);

  test('synthetic: in 2 and 4 dots every other dot mirrors the followed one', () => {
    expect(Math.abs(worst(2, 1000) + 1)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(worst(4, 1000) + 1)).toBeLessThanOrEqual(0.01);
  });

  test('synthetic: 6 dots score 0.62 over a third of a lap and 0.28 over half', () => {
    expect(Math.abs(worst(6, 1000) - 0.62)).toBeLessThanOrEqual(0.02);
    expect(Math.abs(worst(6, 1500) - 0.28)).toBeLessThanOrEqual(0.02);
  });

  test('synthetic: 6 dots over half a lap stay under 0.5 with the delay 70 ms out', () => {
    for (const errorMs of [-70, 0, 70]) expect(worst(6, 1500, errorMs)).toBeLessThan(0.5);
  });

  test('synthetic: quarter-spaced dots with alternating directions are confusable', () => {
    const quarters = paths([0, 90, 180, 270].map((startAngle, i) => ({ startAngle, direction: i % 2 ? -1 : 1 })));
    expect(worstOtherScore(quarters, 1000, 0)).toBeGreaterThan(0.8);
  });
});
