import type { Reading, Smoothing } from './types.ts';

const GAP_MS = 500;

type Step = (r: Reading) => Reading;

function shortAverage(ms: number): Step {
  let recent: Reading[] = [];
  return (r) => {
    recent = [...recent.filter((p) => r.t - p.t <= ms), r];
    const mean = (axis: 'x' | 'y') => recent.reduce((sum, p) => sum + p[axis], 0) / recent.length;
    return { ...r, x: mean('x'), y: mean('y') };
  };
}

// The library's settings, from MediaPipe v0.10.35 one_euro_filter.cc.
const MIN_CUTOFF = 0.05;
const BETA = 80;
const DERIVATIVE_CUTOFF = 1;
const FIRST_RATE = 30;
/** A rough eye width over face size: the library measures change in face sizes. */
const EYE_PER_FACE = 0.2;

const alpha = (cutoff: number, rate: number) => 1 / (1 + rate / (2 * Math.PI * cutoff));
const blend = (next: number, held: number, a: number) => a * next + (1 - a) * held;

function oneEuroAxis() {
  let held: { raw: number; value: number; change?: number } | undefined;
  return (raw: number, rate: number): number => {
    if (!held) {
      held = { raw, value: raw };
      return raw;
    }
    const change = (raw - held.raw) * EYE_PER_FACE * rate;
    const smoothed =
      held.change === undefined ? change : blend(change, held.change, alpha(DERIVATIVE_CUTOFF, rate));
    const value = blend(raw, held.value, alpha(MIN_CUTOFF + BETA * Math.abs(smoothed), rate));
    held = { raw, value, change: smoothed };
    return value;
  };
}

function oneEuro(): Step {
  const x = oneEuroAxis();
  const y = oneEuroAxis();
  let rate = FIRST_RATE;
  let last: number | undefined;
  return (r) => {
    if (last !== undefined && r.t > last) rate = 1000 / (r.t - last);
    last = r.t;
    return { ...r, x: x(r.x, rate), y: y(r.y, rate) };
  };
}

function start(s: Smoothing): Step {
  if (s.kind === 'average') return shortAverage(s.ms);
  if (s.kind === 'oneEuro') return oneEuro();
  return (r) => r;
}

/** Unusable readings pass through and are not remembered. */
export function createSmoother(s: Smoothing): (r: Reading) => Reading {
  let step = start(s);
  let last: number | undefined;
  return (r) => {
    if (!r.usable) return r;
    if (last !== undefined && r.t - last > GAP_MS) step = start(s);
    last = r.t;
    return step(r);
  };
}
