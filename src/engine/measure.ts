import { axisFit } from './correlate.ts';
import { unitPosition } from './dots.ts';
import { createSmoother } from './smooth.ts';
import type { Measurement, Path, Reading, Smoothing } from './types.ts';

export type MeasureFailure = 'too-few-readings' | 'eyes-not-travelling' | 'no-clear-delay' | 'mirrored-picture' | 'perhaps-mirrored';

export interface FailedMeasure {
  failed: MeasureFailure;
  /** What was found, or null where the readings were too few to look. For a mirrored picture, found with x turned round. */
  ratio: number | null;
  agreement: number | null;
}

const BLINK_OPENNESS = 0.6;
/** The one rule for a blink: the lids are this far below the level of the visitor's own open eyes. */
export const isShut = (openness: number, openLevel: number) =>
  Number.isFinite(openness) && openness < BLINK_OPENNESS * openLevel;

const BLINK_MARGIN_MS = 100;
const MIN_REST = 20;
const MIN_FOLLOW = 60;
const NOISE_FLOOR = 1e-6;
const MAX_DELAY_MS = 700;
const DELAY_STEP_MS = 10;
const SETTLING_MS = 1000;
/** The least agreement between the eyes and the dot, and the least travel-to-noise ratio, that can be measured with. */
export const MIN_AGREEMENT = 0.6;
export const MIN_RATIO = 1;
/** Well above the least, because this blames the camera. */
const MIRRORED_AGREEMENT = 0.8;

/** On part of a lap, an arc can fit its own mirror image by chance. A blink at a 3 s lap leaves a gap of 0.13. */
const MIRRORED_LAP_GAP = 0.15;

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
  const blinks = readings.filter((r) => isShut(r.openness, openLevel)).map((r) => r.t);
  return readings.filter((r) => r.usable && blinks.every((t) => Math.abs(r.t - t) > BLINK_MARGIN_MS));
}

/** The delay at which the eyes agree best with the dot, on the worse of the two axes. */
function bestDelay(eyeX: number[], eyeY: number[], times: number[], path: Path) {
  let best = { agreement: -Infinity, delayMs: 0, travel: { x: 0, y: 0 } };
  for (let delayMs = 0; delayMs <= MAX_DELAY_MS; delayMs += DELAY_STEP_MS) {
    const dot = times.map((t) => unitPosition(path, t - delayMs));
    const x = axisFit(eyeX, dot.map((p) => p.x));
    const y = axisFit(eyeY, dot.map((p) => p.y));
    const agreement = Math.min(x.r, y.r);
    if (agreement > best.agreement) best = { agreement, delayMs, travel: { x: x.slope, y: y.slope } };
  }
  return best;
}

/** The largest share of the lap, in one piece, for which there is no reading. */
function lapGap(times: number[], { lapMs, startTime }: Path): number {
  const places = times.map((t) => (((t - startTime) / lapMs) % 1 + 1) % 1).sort((a, b) => a - b);
  return Math.max(...places.map((place, i) => (places[i + 1] ?? places[0] + 1) - place));
}

export function measure(
  rest: Reading[],
  follow: Reading[],
  path: Path,
  s: Smoothing,
): Measurement | FailedMeasure {
  const sound = rest.map(checked);
  const openLevel = median(sound.filter((r) => r.usable).map((r) => r.openness));
  const still = awayFromBlinks(sound, openLevel);
  const moving = awayFromBlinks(follow.map(checked), openLevel);
  const settledFrom = (follow[0]?.t ?? 0) + SETTLING_MS;
  const settledCount = moving.filter((r) => r.t >= settledFrom).length;
  if (still.length < MIN_REST || settledCount < MIN_FOLLOW) {
    return { failed: 'too-few-readings', ratio: null, agreement: null };
  }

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
  const times = settled.map((r) => r.t);
  const found = (x: number[]) => {
    const best = bestDelay(x, eyeY, times, path);
    return { ...best, ratio: (best.travel.x + best.travel.y) / (restNoise.rawX + restNoise.rawY) };
  };

  const { agreement, delayMs, travel, ratio } = found(eyeX);
  if (ratio < MIN_RATIO || agreement < MIN_AGREEMENT) {
    const turned = found(eyeX.map((x) => -x));
    if (turned.ratio >= MIN_RATIO && turned.agreement >= MIRRORED_AGREEMENT) {
      if (lapGap(times, path) > MIRRORED_LAP_GAP) return { failed: 'perhaps-mirrored', ratio, agreement };
      return { failed: 'mirrored-picture', ratio: turned.ratio, agreement: turned.agreement };
    }
    return { failed: ratio < MIN_RATIO ? 'eyes-not-travelling' : 'no-clear-delay', ratio, agreement };
  }
  return {
    restNoise,
    openLevel,
    delayMs,
    travel,
    faceSize: median(still.map((r) => r.faceSize)),
    ratio,
  };
}
