import { unitPosition } from './dots.ts';
import type { Path } from './types.ts';

const STEP_MS = 10;
const SAMPLE_MS = 1000 / 30;

/** Deviations from the mean. Taken from the first value, so that a flat series gives exact zeros. */
function centred(values: number[]): number[] {
  const offsets = values.map((v) => v - values[0]);
  const mean = offsets.reduce((sum, v) => sum + v, 0) / offsets.length;
  return offsets.map((v) => v - mean);
}

const dotProduct = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);

/** Pearson r of two equally long series, and the eye's travel per unit of the dot's. */
export function axisFit(eye: number[], dot: number[]): { r: number; slope: number; eyeVar: number } {
  const e = centred(eye);
  const d = centred(dot);
  const eyeSquares = dotProduct(e, e);
  const dotSquares = dotProduct(d, d);
  const eyeVar = eye.length ? eyeSquares / eye.length : 0;
  if (eyeSquares === 0 || dotSquares === 0) return { r: 0, slope: 0, eyeVar };
  const shared = dotProduct(e, d);
  return { r: shared / Math.sqrt(eyeSquares * dotSquares), slope: shared / dotSquares, eyeVar };
}

/**
 * The highest score any other dot reaches while a perfect follower follows one dot,
 * the eye running `delayErrorMs` later than allowed for. A lone dot gives -1.
 */
export function worstOtherScore(paths: Path[], windowMs: number, delayErrorMs: number): number {
  const samples = Math.round(windowMs / SAMPLE_MS);
  // Late enough that no sample falls before a dot starts moving.
  const origin = Math.max(...paths.map((p) => p.startTime)) + Math.abs(delayErrorMs);
  let worst = -1;
  for (const followed of paths) {
    for (let start = 0; start < followed.lapMs; start += STEP_MS) {
      const times = Array.from({ length: samples }, (_, i) => origin + start + i * SAMPLE_MS);
      const eye = times.map((t) => unitPosition(followed, t - delayErrorMs));
      const eyeX = eye.map((p) => p.x);
      const eyeY = eye.map((p) => p.y);
      for (const other of paths) {
        if (other === followed) continue;
        const dot = times.map((t) => unitPosition(other, t));
        const x = axisFit(eyeX, dot.map((p) => p.x)).r;
        const y = axisFit(eyeY, dot.map((p) => p.y)).r;
        worst = Math.max(worst, Math.min(x, y));
      }
    }
  }
  return worst;
}
