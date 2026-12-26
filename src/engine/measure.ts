import { axisFit } from './correlate.ts';
import { unitPosition } from './dots.ts';
import { createSmoother } from './smooth.ts';
import type { Measurement, Path, Reading, Smoothing } from './types.ts';

export type MeasureFailure = 'too-few-readings' | 'eyes-not-travelling' | 'no-clear-delay';

export const BLINK_OPENNESS = 0.6;
const BLINK_MARGIN_MS = 100;
const MIN_REST = 20;
const MIN_FOLLOW = 60;
const NOISE_FLOOR = 1e-6;
const MAX_DELAY_MS = 700;
const DELAY_STEP_MS = 10;
const SETTLING_MS = 1000;
const MIN_R = 0.6;
const MIN_RATIO = 1;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/** The median absolute deviation, scaled to match a standard deviation. */
function spread(values: number[]): number {
  const middle = median(values);
  return Math.max(NOISE_FLOOR, 1.4826 * median(values.map((v) => Math.abs(v - middle))));
}

/** A reading whose numbers cannot be worked with is as good as unusable. */
function checked(r: Reading): Reading {
  return [r.x, r.y, r.openness, r.faceSize].every(Number.isFinite) ? r : { ...r, usable: false };
}

function awayFromBlinks(readings: Reading[], openLevel: number): Reading[] {
  const shut = (r: Reading) => Number.isFinite(r.openness) && r.openness < BLINK_OPENNESS * openLevel;
  const blinks = readings.filter(shut).map((r) => r.t);
  return readings.filter((r) => r.usable && blinks.every((t) => Math.abs(r.t - t) > BLINK_MARGIN_MS));
}

export function measure(
  rest: Reading[],
  follow: Reading[],
  path: Path,
  s: Smoothing,
): Measurement | { failed: MeasureFailure } {
  const sound = rest.map(checked);
  const openLevel = median(sound.filter((r) => r.usable).map((r) => r.openness));
  const still = awayFromBlinks(sound, openLevel);
  const moving = awayFromBlinks(follow.map(checked), openLevel);
  const settledFrom = (follow[0]?.t ?? 0) + SETTLING_MS;
  const settledCount = moving.filter((r) => r.t >= settledFrom).length;
  if (still.length < MIN_REST || settledCount < MIN_FOLLOW) return { failed: 'too-few-readings' };

  const smoothedStill = still.map(createSmoother(s));
  const restNoise = {
    x: spread(smoothedStill.map((r) => r.x)),
    y: spread(smoothedStill.map((r) => r.y)),
    rawX: spread(still.map((r) => r.x)),
    rawY: spread(still.map((r) => r.y)),
  };

  const settled = moving.map(createSmoother(s)).filter((r) => r.t >= settledFrom);
  const eyeX = settled.map((r) => r.x);
  const eyeY = settled.map((r) => r.y);
  let best = { r: -Infinity, delayMs: 0, travel: { x: 0, y: 0 } };
  for (let delayMs = 0; delayMs <= MAX_DELAY_MS; delayMs += DELAY_STEP_MS) {
    const dot = settled.map((r) => unitPosition(path, r.t - delayMs));
    const x = axisFit(eyeX, dot.map((p) => p.x));
    const y = axisFit(eyeY, dot.map((p) => p.y));
    const r = Math.min(x.r, y.r);
    if (r > best.r) best = { r, delayMs, travel: { x: x.slope, y: y.slope } };
  }

  const { travel } = best;
  const ratio = (travel.x + travel.y) / (restNoise.rawX + restNoise.rawY);
  if (ratio < MIN_RATIO) return { failed: 'eyes-not-travelling' };
  if (best.r < MIN_R) return { failed: 'no-clear-delay' };
  return {
    restNoise,
    openLevel,
    delayMs: best.delayMs,
    travel,
    faceSize: median(still.map((r) => r.faceSize)),
    ratio,
  };
}
