import { unitPosition } from '../engine/dots.ts';
import type { Path, Reading } from '../engine/types.ts';
import { seeded } from '../random.ts';

const OPENNESS = 0.3;
const FACE_SIZE = 0.3;

interface Noise {
  noise: number;
  /** How long the noise takes to forget itself. Without it, each reading's noise is its own. */
  correlatedMs?: number;
  seed: number;
}

/** Box-Muller. */
function gaussian(seed: number): () => number {
  const next = seeded(seed);
  return () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

/** Noise of the same size at any time, on two axes that know nothing of each other. */
function createNoise({ noise, correlatedMs = 0, seed }: Noise): (t: number) => { x: number; y: number } {
  const draw = gaussian(seed);
  let last = -Infinity;
  let held = { x: 0, y: 0 };
  return (t) => {
    const kept = correlatedMs > 0 ? Math.exp((last - t) / correlatedMs) : 0;
    const fresh = Math.sqrt(1 - kept * kept) * noise;
    held = { x: kept * held.x + fresh * draw(), y: kept * held.y + fresh * draw() };
    last = t;
    return held;
  };
}

/** One made-up reading of eyes at a place given in the dot's own units. */
const madeUp = (t: number, at: { x: number; y: number }, off: { x: number; y: number }): Reading => ({
  t,
  x: at.x + off.x,
  y: at.y + off.y,
  usable: true,
  blink: false,
  openness: OPENNESS,
  head: { yaw: 0, pitch: 0, x: 0, y: 0 },
  faceSize: FACE_SIZE,
  faces: 1,
});

/** What the eyes are wanted on: a dot, the middle of its orbit, or something else on the page, such as a button. */
export type Gaze = Path | null | 'away';

/** The page's buttons are a few orbits below the still mark. */
const AWAY = { x: 0, y: 4 };

/** Made-up eyes for a running page: each call gives one reading. They come to a new place `lateMs` after it is wanted. */
export function liveSignal(o: Noise & { delayMs: number; lateMs?: number }) {
  const { delayMs, lateMs = 0 } = o;
  const noise = createNoise(o);
  let at: Gaze | undefined;
  let wanted: Gaze | undefined;
  let since = -Infinity;
  return (t: number, gaze: Gaze): Reading => {
    if (gaze !== wanted) {
      if (wanted === undefined) at = gaze;
      else if (t - since >= lateMs) at = wanted;
      wanted = gaze;
      since = t;
    }
    if (t - since >= lateMs) at = wanted;
    return madeUp(t, at === 'away' ? AWAY : at ? unitPosition(at, t - delayMs) : { x: 0, y: 0 }, noise(t));
  };
}

/** Made-up readings of eyes that follow one dot, `delayMs` behind it. */
export function followSignal(o: Noise & {
  path: Path;
  delayMs: number;
  travel?: number;
  from: number;
  to: number;
  rate?: number;
}): Reading[] {
  const { path, delayMs, travel = 1, from, to, rate = 30 } = o;
  const noise = createNoise(o);
  const readings: Reading[] = [];
  for (let i = 0; from + (i * 1000) / rate < to; i++) {
    const t = from + (i * 1000) / rate;
    const dot = unitPosition(path, t - delayMs);
    readings.push(madeUp(t, { x: dot.x * travel, y: dot.y * travel }, noise(t)));
  }
  return readings;
}
