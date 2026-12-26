import { unitPosition } from '../engine/dots.ts';
import type { Path, Reading } from '../engine/types.ts';

const OPENNESS = 0.3;
const FACE_SIZE = 0.3;

/** Mulberry32: numbers in [0, 1) that depend only on the seed. */
function uniform(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Box-Muller. */
function gaussian(seed: number): () => number {
  const next = uniform(seed);
  return () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

/** One made-up reading of eyes at a place given in the dot's own units. */
function madeUp(t: number, at: { x: number; y: number }, noise: number, jitter: () => number): Reading {
  return {
    t,
    x: at.x + jitter() * noise,
    y: at.y + jitter() * noise,
    usable: true,
    blink: false,
    openness: OPENNESS,
    head: { yaw: 0, pitch: 0, x: 0, y: 0 },
    faceSize: FACE_SIZE,
    faces: 1,
  };
}

/** Made-up eyes for a running page: each call gives one reading, following `path` or resting. */
export function liveSignal(o: { delayMs: number; noise: number; seed: number }) {
  const jitter = gaussian(o.seed);
  return (t: number, path: Path | null): Reading =>
    madeUp(t, path ? unitPosition(path, t - o.delayMs) : { x: 0, y: 0 }, o.noise, jitter);
}

/** Made-up readings of eyes that follow one dot, `delayMs` behind it. */
export function followSignal(o: {
  path: Path;
  delayMs: number;
  noise: number;
  travel?: number;
  from: number;
  to: number;
  rate?: number;
  seed: number;
}): Reading[] {
  const { path, delayMs, noise, travel = 1, from, to, rate = 30, seed } = o;
  const jitter = gaussian(seed);
  const readings: Reading[] = [];
  for (let i = 0; from + (i * 1000) / rate < to; i++) {
    const t = from + (i * 1000) / rate;
    const dot = unitPosition(path, t - delayMs);
    readings.push(madeUp(t, { x: dot.x * travel, y: dot.y * travel }, noise, jitter));
  }
  return readings;
}
