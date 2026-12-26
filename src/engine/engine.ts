import { axisFit } from './correlate.ts';
import { unitPosition } from './dots.ts';
import { createSmoother } from './smooth.ts';
import type { EngineConfig, EngineOutput, Measurement, Reading, State, Target } from './types.ts';

export const STARTING: EngineConfig = {
  windowShareOfLap: 1 / 3,
  scoreNeeded: 0.8,
  lead: 0.3,
  fillMs: 1000,
  drainMs: 1000,
  holdMs: 0,
  gate: 'travel',
  releaseLevel: 0.3,
  releaseMs: 500,
  blinkHoldMs: 500,
  blinkMarginMs: 100,
  faceLostMs: 1000,
  smoothing: { kind: 'average', ms: 100 },
};

const MIN_READINGS = 8;
const MIN_SPAN = 0.9;
const RATE_OVER_MS = 2000;
const GAP_MS = 500;
const MAX_STEP_MS = 100;
const TRAVEL_RANGE = [0.4, 2.5];
const MIN_SPREAD = 3;
const MAX_SLOPE_RATIO = 3;
const JUMP = 0.5;
const HEAD_DEGREES = 8;
const WEAK_MS = 1000;
const LOST_MATCH_PEAK = 0.2;
const LOST_MATCH_MS = 3000;
/** Allows for rounding when many small steps add up to a full ring. */
const FULL = 1 - 1e-9;

interface Fit {
  score: number;
  /** Eye travel per unit of dot travel. */
  slope: { x: number; y: number };
  eyeVar: { x: number; y: number };
  /** How far the eye spread in step with the dot. */
  explained: { x: number; y: number };
}

function fitDot(target: Target, window: Reading[], delayMs: number): Fit {
  const dot = window.map((r) => unitPosition(target, r.t - delayMs));
  const x = axisFit(window.map((r) => r.x), dot.map((p) => p.x));
  const y = axisFit(window.map((r) => r.y), dot.map((p) => p.y));
  return {
    score: Math.min(x.r, y.r),
    slope: { x: x.slope, y: y.slope },
    eyeVar: { x: x.eyeVar, y: y.eyeVar },
    explained: { x: Math.abs(x.r) * Math.sqrt(x.eyeVar), y: Math.abs(y.r) * Math.sqrt(y.eyeVar) },
  };
}

function gateOpen(gate: EngineConfig['gate'], fit: Fit, window: Reading[], m: Measurement): boolean {
  if (gate === 'off') return true;
  const { slope, eyeVar, explained } = fit;
  if (gate === 'resting') {
    const x = Math.abs(slope.x);
    const y = Math.abs(slope.y);
    return explained.x >= m.restNoise.x && explained.y >= m.restNoise.y
      && Math.max(x, y) <= MAX_SLOPE_RATIO * Math.min(x, y);
  }
  const faceSize = window.reduce((sum, r) => sum + r.faceSize, 0) / window.length;
  const inRange = (axis: 'x' | 'y') => {
    const share = slope[axis] / (m.travel[axis] * (faceSize / m.faceSize));
    return share >= TRAVEL_RANGE[0] && share <= TRAVEL_RANGE[1];
  };
  return inRange('x') && inRange('y')
    && Math.sqrt(eyeVar.x + eyeVar.y) >= MIN_SPREAD * Math.hypot(m.restNoise.x, m.restNoise.y);
}

function headMoved(window: Reading[]): boolean {
  const span = (angles: number[]) => Math.max(...angles) - Math.min(...angles);
  return window.length > 0
    && (span(window.map((r) => r.head.yaw)) > HEAD_DEGREES || span(window.map((r) => r.head.pitch)) > HEAD_DEGREES);
}

function jumped(from: Reading, to: Reading): boolean {
  const moved = Math.hypot(to.head.x - from.head.x, to.head.y - from.head.y);
  return moved > JUMP * Math.min(from.faceSize, to.faceSize);
}

export function createEngine(config: EngineConfig, m: Measurement) {
  let targets: Target[] = [];
  let windowMs = 0;
  let paused = false;

  let smooth = createSmoother(config.smoothing);
  let window: Reading[] = [];
  let windowFrom: number | undefined;
  let fewSince: number | undefined;

  let times: number[] = [];
  let last: { t: number; state: State } | undefined;
  let face: Reading | undefined;
  let blinkAt = -Infinity;
  /** Set from the first reading without open eyes until one is accepted again. */
  let unseen: { since: number; state: 'blink' | 'face-lost' } | undefined;

  const evidence = new Map<string, { level: number; filledAt: number }>();
  let attempt: { id: string; peak: number } | undefined;
  let lost: { peak: number; until: number } | undefined;
  let lock: { id: string; lowMs: number } | undefined;

  function clearWindow() {
    window = [];
    smooth = createSmoother(config.smoothing);
  }

  function clearEvidence() {
    evidence.clear();
    attempt = undefined;
    lost = undefined;
  }

  /** Starts over, so the window is given its full length to refill before it is called weak. */
  function clearAll() {
    clearWindow();
    clearEvidence();
    windowFrom = undefined;
    fewSince = undefined;
  }

  function readingsPerSecond(): number {
    return times.length > 1 ? ((times.length - 1) * 1000) / (times[times.length - 1] - times[0]) : 0;
  }

  function enoughReadings(): boolean {
    const needed = Math.max(MIN_READINGS, (readingsPerSecond() * windowMs) / 1000 / 2);
    return window.length >= needed && window[window.length - 1].t - window[0].t >= MIN_SPAN * windowMs;
  }

  function output(t: number, state: State, over: Partial<EngineOutput> = {}): EngineOutput {
    last = { t, state };
    return {
      t,
      state,
      leader: null,
      lead: 0,
      locked: lock?.id ?? null,
      evidence: Object.fromEntries(targets.map(({ id }) => [id, evidence.get(id)?.level ?? 0])),
      scores: Object.fromEntries(targets.map(({ id }) => [id, null])),
      press: null,
      lostAt: null,
      readingsPerSecond: readingsPerSecond(),
      ...over,
    };
  }

  /** The best dot, its lead, and whether it passes everything but the lead. */
  function compare(t: number) {
    const fits = new Map<string, Fit>();
    if (enoughReadings()) {
      for (const target of targets) {
        if (t >= target.startTime) fits.set(target.id, fitDot(target, window, m.delayMs));
      }
    }
    const scores = Object.fromEntries(targets.map(({ id }) => [id, fits.get(id)?.score ?? null]));
    const [best, second] = [...fits].sort(([, a], [, b]) => b.score - a.score);
    if (!best) return { scores, leader: null, lead: 0, matches: false };
    const [leader, fit] = best;
    // A dot without a score cannot be ruled out, so there is no lead over it.
    const lead = fits.size < targets.length ? 0 : fit.score - (second ? second[1].score : 0);
    const matches = fit.score >= config.scoreNeeded && gateOpen(config.gate, fit, window, m);
    return { scores, leader, lead, matches };
  }

  function updateLock(scores: Record<string, number | null>, dt: number) {
    if (!lock) return;
    const score = scores[lock.id];
    if (score === null) return;
    lock.lowMs = score < config.releaseLevel ? lock.lowMs + dt : 0;
    if (lock.lowMs >= config.releaseMs) lock = undefined;
  }

  function updateEvidence(filling: string | null, t: number, dt: number) {
    for (const [id, ring] of evidence) {
      if (id === filling || t - ring.filledAt <= config.holdMs) continue;
      ring.level -= dt / config.drainMs;
      if (ring.level <= 0) evidence.delete(id);
    }
    if (filling === null) return;
    const level = (evidence.get(filling)?.level ?? 0) + dt / config.fillMs;
    evidence.set(filling, { level: level >= FULL ? 1 : level, filledAt: t });
  }

  function updateAttempt(filling: string | null, t: number) {
    if (filling !== null) {
      const level = evidence.get(filling)!.level;
      const peak = attempt?.id === filling ? Math.max(attempt.peak, level) : level;
      attempt = { id: filling, peak };
      lost = undefined;
      return;
    }
    if (attempt && !lost && attempt.peak >= LOST_MATCH_PEAK) lost = { peak: attempt.peak, until: t + LOST_MATCH_MS };
    if (attempt && !evidence.has(attempt.id)) attempt = undefined;
    if (lost && t >= lost.until) lost = undefined;
  }

  function isWeak(t: number): boolean {
    windowFrom ??= t;
    if (targets.length === 0 || enoughReadings() || t < windowFrom + windowMs) fewSince = undefined;
    else fewSince ??= t;
    return fewSince !== undefined && t - fewSince > WEAK_MS;
  }

  function readUnseen(r: Reading): EngineOutput {
    unseen ??= { since: r.t, state: 'blink' };
    if (r.blink) {
      blinkAt = r.t;
      window = window.filter((p) => r.t - p.t > config.blinkMarginMs);
      smooth = createSmoother(config.smoothing);
    }
    const goneMs = r.t - unseen.since;
    if (goneMs > config.blinkHoldMs) clearAll();
    unseen.state = goneMs >= config.faceLostMs ? 'face-lost' : 'blink';
    return output(r.t, unseen.state);
  }

  function readEyes(r: Reading, dt: number): EngineOutput {
    unseen = undefined;
    window = [...window.filter((p) => r.t - p.t <= windowMs), smooth(r)];
    const { scores, leader, lead, matches } = compare(r.t);
    updateLock(scores, dt);

    const clear = matches && lead >= config.lead;
    const filling = clear && leader !== lock?.id ? leader : null;
    updateEvidence(filling, r.t, dt);
    updateAttempt(filling, r.t);
    const weak = isWeak(r.t);

    if (filling !== null && evidence.get(filling)!.level === 1) {
      clearAll();
      lock = { id: filling, lowMs: 0 };
      return output(r.t, 'following', { leader, lead, scores, press: filling });
    }
    let state: State = 'listening';
    if (filling !== null) state = 'following';
    else if (matches && !clear) state = 'close-call';
    else if (!clear && headMoved(window)) state = 'head-moving';
    else if (weak) state = 'weak-signal';
    else if (lost) state = 'lost-match';
    return output(r.t, state, { leader, lead, scores, lostAt: state === 'lost-match' ? lost!.peak : null });
  }

  return {
    setTargets(next: Target[]): void {
      targets = [...next];
      windowMs = config.windowShareOfLap * Math.max(0, ...targets.map((target) => target.lapMs));
      lock = undefined;
      clearAll();
    },

    read(r: Reading): EngineOutput {
      if (paused) return output(r.t, 'paused');
      if (last && r.t <= last.t) return output(last.t, last.state);

      const sinceLast = last ? r.t - last.t : 0;
      if (sinceLast > GAP_MS) {
        clearWindow();
        clearEvidence();
        times = [];
      }
      times = [...times.filter((t) => r.t - t <= RATE_OVER_MS), r.t];

      if (r.usable) {
        if (face && jumped(face, r)) clearAll();
        face = r;
      }
      if (!r.usable || r.blink) return readUnseen(r);
      if (r.t - blinkAt <= config.blinkMarginMs) return output(r.t, unseen?.state ?? 'blink');
      return readEyes(r, Math.min(sinceLast, MAX_STEP_MS));
    },

    setPaused(next: boolean): void {
      paused = next;
      if (!paused) return;
      clearAll();
      times = [];
      last = undefined;
      face = undefined;
      unseen = undefined;
      blinkAt = -Infinity;
    },
  };
}
