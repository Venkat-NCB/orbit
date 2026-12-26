import { beforeAll, describe, expect, it } from 'vitest';
import { layout } from '../../src/engine/dots.ts';
import { createEngine, scaledForLap, STARTING } from '../../src/engine/engine.ts';
import { measure } from '../../src/engine/measure.ts';
import type { EngineConfig, EngineOutput, Measurement, Path, Reading, Target } from '../../src/engine/types.ts';
import { followSignal } from '../../src/sources/synthetic.ts';

const LAP = 3000;
const DELAY = 180;
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const HALF_LAP: EngineConfig = { ...STARTING, windowShareOfLap: 1 / 2 };
const topDot: Path = { startAngle: 0, direction: 1, lapMs: LAP, startTime: 0 };

const dots = (count: number, startTime = 0): Target[] =>
  layout(count).map((place, i) => ({ ...place, id: `dot${i}`, cx: 0, cy: 0, radius: 90, lapMs: LAP, startTime }));

type Change = (r: Reading) => Partial<Reading>;
const change = (readings: Reading[], how: Change) => readings.map((r) => ({ ...r, ...how(r) }));
const between = (from: number, to: number, how: Change): Change => (r) => (r.t >= from && r.t < to ? how(r) : {});

const following = (path: Path, over: Partial<Parameters<typeof followSignal>[0]> = {}) =>
  followSignal({ path, delayMs: DELAY, noise: 0.1, from: 0, to: 10000, seed: 1, ...over });
const still = (over: Partial<Parameters<typeof followSignal>[0]> = {}) => following(topDot, { travel: 0, ...over });
const shut: Change = (r) => ({ blink: true, openness: 0.05, y: r.y + 3 });
const gone: Change = () => ({ usable: false, x: 0, y: 0, faces: 0 });

function measured(seed: number, config = STARTING, rate = 30): Measurement {
  const rest = still({ to: 3000, seed: seed + 1000, rate });
  const follow = following(topDot, { from: 5000, to: 11000, seed: seed + 2000, rate });
  const m = measure(rest, follow, topDot, config.smoothing);
  if ('failed' in m) throw new Error(m.failed);
  return m;
}

function run(targets: Target[], readings: Reading[], config = STARTING, m = measured(1, config)) {
  const engine = createEngine(config, m);
  engine.setTargets(targets);
  return readings.map(engine.read);
}

const presses = (outputs: EngineOutput[]) => outputs.filter((o) => o.press !== null);
const pressed = (outputs: EngineOutput[]) => presses(outputs).map((o) => o.press);
const until = (outputs: EngineOutput[], id: string, level: number) => {
  const found = outputs.find((o) => o.evidence[id] >= level);
  if (!found) throw new Error(`${id} never reached ${level}`);
  return found.t;
};
const at = (outputs: EngineOutput[], t: number) => outputs.findLast((o) => o.t <= t)!;
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
};

/** Follows a different dot for each seed up to the first press, and gives the times. */
function timesToPress(count: number, config = STARTING, rate = 30, from = 0) {
  const targets = dots(count);
  return SEEDS.map((seed) => {
    const followed = targets[seed % count];
    const outputs = run(targets, following(followed, { seed, rate, from }), config, measured(seed, config, rate));
    const first = presses(outputs)[0];
    expect(first?.press, `seed ${seed}`).toBe(followed.id);
    return first.t;
  });
}

describe('synthetic following', () => {
  it.each([2, 4])('synthetic: presses the followed one of %i dots in about 2 s', (count) => {
    const time = median(timesToPress(count));
    expect(time).toBeGreaterThanOrEqual(1700);
    expect(time).toBeLessThanOrEqual(2300);
  });

  it('synthetic: presses the followed one of 6 dots in about 2.5 s with half-lap windows', () => {
    const time = median(timesToPress(6, HALF_LAP));
    expect(time).toBeGreaterThanOrEqual(2200);
    expect(time).toBeLessThanOrEqual(2800);
  });

  it('synthetic: after a settle time on the still dot, a press still takes a full window and the fill time', () => {
    const times = timesToPress(4, STARTING, 30, -1500);
    expect(Math.min(...times)).toBeGreaterThanOrEqual(1700);
    expect(median(times)).toBeGreaterThanOrEqual(1700);
    expect(median(times)).toBeLessThanOrEqual(2300);
  });

  it('synthetic: a dot has no score until its window has filled since it began to move', () => {
    const outputs = run(dots(4), following(dots(4)[0], { from: -1500 }));
    const scored = outputs.find((o) => o.scores.dot0 !== null)!;
    expect(scored.t).toBeGreaterThanOrEqual(900);
    expect(outputs.some((o) => o.state === 'weak-signal')).toBe(false);
  });

  it('synthetic: still presses the right dot at 15 readings a second', () => {
    timesToPress(4, STARTING, 15);
  });

  it('synthetic: never presses at 6 readings a second and says the signal is weak', () => {
    for (const seed of SEEDS) {
      const outputs = run(dots(4), following(dots(4)[seed % 4], { seed, rate: 6 }), STARTING, measured(seed));
      expect(pressed(outputs)).toEqual([]);
      expect(outputs.at(-1)!.state).toBe('weak-signal');
      expect(outputs.at(-1)!.readingsPerSecond).toBeCloseTo(6);
    }
  });

  it('synthetic: presses once for 5 s more of following, and again after a 1 s stop', () => {
    for (const seed of SEEDS) {
      const targets = dots(4);
      const path = targets[seed % 4];
      const m = measured(seed);
      const first = presses(run(targets, following(path, { seed }), STARTING, m))[0].t;
      const stop = first + 5000;
      const rest = (r: Reading) => r.t >= stop && r.t < stop + 1000;
      const quiet = still({ seed: seed + 50, to: 20000 });
      const readings = following(path, { seed, to: 20000 }).map((r, i) => (rest(r) ? quiet[i] : r));
      const outputs = run(targets, readings, STARTING, m);
      expect(pressed(outputs.filter((o) => o.t < stop + 1000)), `seed ${seed}`).toEqual([path.id]);
      expect(pressed(outputs), `seed ${seed}`).toEqual([path.id, path.id]);
    }
  });

  it('synthetic: gives no press when new dots appear and the eyes keep to the old orbit for 1 s', () => {
    for (const seed of SEEDS) {
      const m = measured(seed);
      const old = dots(4)[seed % 4];
      const switchAt = presses(run(dots(4), following(old, { seed }), STARTING, m))[0].t;
      const engine = createEngine(STARTING, m);
      engine.setTargets(dots(4));
      const quiet = still({ seed: seed + 50 });
      const later: EngineOutput[] = [];
      following(old, { seed }).forEach((r, i) => {
        const output = engine.read(r.t <= switchAt + 1000 ? r : quiet[i]);
        if (r.t > switchAt) later.push(output);
        if (output.press && r.t === switchAt) engine.setTargets(dots(4, switchAt + 1500));
      });
      expect(pressed(later)).toEqual([]);
      const waiting = later.filter((o) => o.t < switchAt + 1500);
      expect(waiting.every((o) => Object.values(o.scores).every((s) => s === null))).toBe(true);
      expect(waiting.every((o) => Object.values(o.evidence).every((e) => e === 0))).toBe(true);
    }
  });

  it('synthetic: leaning back still presses, but a shrunken eye movement alone does not', () => {
    for (const seed of SEEDS) {
      const targets = dots(4);
      const path = targets[seed % 4];
      const m = measured(seed);
      const back = change(following(path, { seed, travel: 0.6 }), (r) => ({ faceSize: r.faceSize * 0.6 }));
      expect(pressed(run(targets, back, STARTING, m))[0], `seed ${seed}`).toBe(path.id);
      expect(pressed(run(targets, following(path, { seed, travel: 0.3 }), STARTING, m))).toEqual([]);
    }
  });

  it('synthetic: eye movement three times the measured travel does not press', () => {
    for (const seed of SEEDS) {
      const targets = dots(4);
      const readings = following(targets[seed % 4], { seed, travel: 3 });
      expect(pressed(run(targets, readings, STARTING, measured(seed))), `seed ${seed}`).toEqual([]);
    }
  });

  it('synthetic: a signal under three times the resting noise does not press, even with fitting slopes', () => {
    const targets = dots(4);
    const m = measured(1);
    // Following spreads the eye signal by at most 1 in total, so 0.4 on each axis asks for 1.7.
    const noisy: Measurement = { ...m, restNoise: { ...m.restNoise, x: 0.4, y: 0.4 } };
    for (const seed of SEEDS) {
      const path = targets[seed % 4];
      const readings = following(path, { seed });
      expect(pressed(run(targets, readings, STARTING, m))[0]).toBe(path.id);
      expect(pressed(run(targets, readings, STARTING, noisy))).toEqual([]);
    }
  });

  it('synthetic: a lead of 2.5 stops six dots from ever pressing', () => {
    for (const seed of SEEDS) {
      const readings = following(dots(6)[seed % 6], { seed });
      const outputs = run(dots(6), readings, { ...HALF_LAP, lead: 2.5 }, measured(seed, HALF_LAP));
      expect(pressed(outputs)).toEqual([]);
      expect(outputs.at(-1)!.state).toBe('close-call');
    }
  });

  it('synthetic: gives identical outputs for the same readings', () => {
    const readings = change(following(dots(4)[2]), between(1500, 1700, shut));
    expect(run(dots(4), readings)).toEqual(run(dots(4), readings));
  });
});

describe('synthetic idle eyes', () => {
  const idle = (move: (t: number, seed: number) => { x: number; y: number }) => (seed: number) =>
    change(still({ seed, to: 120000 }), (r) => {
      const { x, y } = move(r.t, seed);
      return { x: r.x + x, y: r.y + y };
    });
  const jumps = new Map(SEEDS.map((seed) => [
    seed, following(topDot, { travel: 0, noise: 0.7, rate: 1000 / 300, to: 121000, seed: seed + 500 }),
  ]));

  const patterns: [string, (seed: number) => Reading[]][] = [
    ['still eyes', idle(() => ({ x: 0, y: 0 }))],
    ['a reading pattern', idle((t) => {
      const line = Math.floor(t / 3000);
      const step = Math.min(7, Math.floor((t % 3000) / (2750 / 8)));
      return { x: t % 3000 < 2750 ? -1 + (2 * step) / 7 : -1, y: -1 + (line % 15) / 7 };
    })],
    ['slow drift', idle((t, seed) => ({
      x: 0.5 * Math.sin((2 * Math.PI * t) / 13000 + seed),
      y: 0.5 * Math.sin((2 * Math.PI * t) / 11000 + 2 * seed),
    }))],
    ['random jumps', idle((t, seed) => jumps.get(seed)![Math.floor(t / 300)])],
    ['17 blinks a minute', (seed) =>
      change(still({ seed, to: 120000 }), (r) => (r.t % (60000 / 17) < 200 ? shut(r) : {}))],
  ];

  it.each(patterns)('synthetic: no press in 120 s of %s', (_name, signal) => {
    for (const seed of SEEDS) {
      expect(pressed(run(dots(4), signal(seed), STARTING, measured(seed))), `seed ${seed}`).toEqual([]);
    }
  }, 60000);

  it.each(patterns)('synthetic: no press in 120 s of %s with 6 dots and half-lap windows', (_name, signal) => {
    for (const seed of SEEDS.slice(0, 5)) {
      expect(pressed(run(dots(6), signal(seed), HALF_LAP, measured(seed, HALF_LAP))), `seed ${seed}`).toEqual([]);
    }
  }, 60000);
});

describe('synthetic blinks and lost faces', () => {
  const targets = dots(4);
  const path = targets[0];
  let half: number;
  beforeAll(() => {
    half = until(run(targets, following(path)), path.id, 0.5);
  });

  it('synthetic: a 300 ms blink half-way leaves evidence unchanged', () => {
    for (const seed of SEEDS) {
      const m = measured(seed);
      const clean = following(path, { seed });
      const start = until(run(targets, clean, STARTING, m), path.id, 0.5) + 1;
      const outputs = run(targets, change(clean, between(start, start + 300, shut)), STARTING, m);
      const before = at(outputs, start).evidence;
      const across = outputs.filter((o) => o.t >= start && o.t < start + 360);
      expect(before[path.id]).toBeGreaterThanOrEqual(0.5);
      expect(across.length).toBeGreaterThanOrEqual(10);
      expect(across.every((o) => o.state === 'blink')).toBe(true);
      for (const o of across) expect(o.evidence).toEqual(before);
      expect(pressed(outputs)[0]).toBe(path.id);
    }
  });

  it('synthetic: 700 ms of closed eyes empties the ring, and is not yet a lost face', () => {
    const outputs = run(targets, change(following(path), between(half + 1, half + 701, shut)));
    expect(at(outputs, half + 500).evidence[path.id]).toBeGreaterThanOrEqual(0.5);
    expect(at(outputs, half + 700).evidence[path.id]).toBe(0);
    expect(outputs.some((o) => o.state === 'face-lost')).toBe(false);
  });

  it.each([
    ['average', STARTING.smoothing],
    ['longer average', { kind: 'average', ms: 300 }],
    ['one-euro', { kind: 'oneEuro' }],
  ] as const)('synthetic: values beside a blink never reach later scores (%s)', (_name, smoothing) => {
    const config: EngineConfig = { ...STARTING, smoothing };
    const blinked = change(following(path), between(2000, 2200, shut));
    const lids = change(blinked, (r) =>
      (r.t >= 1905 && r.t < 2000) || (r.t >= 2200 && r.t < 2260) ? { x: r.x - 2, y: r.y + 2 } : {});
    const scores = (readings: Reading[]) =>
      run(targets, readings, config, measured(1)).filter((o) => o.t > 2000).map((o) => o.scores);
    expect(scores(lids)).toEqual(scores(blinked));
    expect(scores(lids).some((s) => s[path.id] !== null)).toBe(true);
  });

  it('synthetic: a face gone for 1200 ms is reported lost from 1000 ms', () => {
    const outputs = run(targets, change(following(path), between(half + 1, half + 1201, gone)));
    const first = outputs.find((o) => o.t > half)!.t;
    expect(outputs.find((o) => o.state === 'face-lost')!.t - first).toBeCloseTo(1000, 0);
    expect(at(outputs, half + 1200).state).toBe('face-lost');
    expect(at(outputs, half + 1200).evidence[path.id]).toBe(0);
    expect(at(outputs, half + 1250).state).toBe('listening');
  });

  it('synthetic: one missing face reading holds the ring', () => {
    const outputs = run(targets, change(following(path), between(half + 1, half + 35, gone)));
    expect(at(outputs, half + 35).evidence).toEqual(at(outputs, half).evidence);
    expect(at(outputs, half + 35).state).toBe('blink');
  });

  it('synthetic: a face jump clears evidence at once', () => {
    const jump = (by: number) => run(targets, change(following(path), (r) =>
      r.t > half ? { head: { ...r.head, x: by * r.faceSize } } : {}));
    expect(at(jump(0.4), half + 34).evidence[path.id]).toBeGreaterThan(0.5);
    const outputs = jump(0.6);
    expect(at(outputs, half + 34).evidence[path.id]).toBe(0);
    expect(at(outputs, half + 34).scores[path.id]).toBeNull();
    expect(pressed(outputs)[0]).toBe(path.id);
  });

  it('synthetic: more than 500 ms without readings clears evidence', () => {
    const gap = (ms: number) => {
      const outputs = run(targets, following(path).filter((r) => r.t <= half || r.t > half + ms));
      return outputs.find((o) => o.t > half)!;
    };
    expect(gap(400).evidence[path.id]).toBeGreaterThan(0.3);
    expect(gap(510).evidence[path.id]).toBe(0);
    expect(gap(510).scores[path.id]).toBeNull();
  });

  it.each([['closed eyes', shut], ['a missing face', gone]])(
    'synthetic: %s then a gap in readings clear the ring once they pass 500 ms together', (_name, how) => {
      const firstOpen = (closedMs: number, gapMs: number) => {
        const open = half + closedMs + gapMs;
        const readings = change(following(path), between(half + 1, half + closedMs, how))
          .filter((r) => r.t < half + closedMs || r.t >= open);
        return run(targets, readings).filter((o) => o.t >= open);
      };
      const long = firstOpen(450, 450);
      expect(long[0].evidence[path.id]).toBe(0);
      expect(long[0].scores[path.id]).toBeNull();
      expect(firstOpen(300, 100)[0].evidence[path.id]).toBeGreaterThan(0.4);
    });

  it('synthetic: closed eyes just under 500 ms keep the ring, margin included', () => {
    const outputs = run(targets, change(following(path), between(half + 1, half + 490, shut)));
    expect(at(outputs, half + 560)).toMatchObject({ state: 'blink', evidence: at(outputs, half).evidence });
    expect(at(outputs, half + 640).evidence[path.id]).toBeGreaterThan(0.4);
  });

  it('synthetic: pausing clears evidence and ignores readings', () => {
    const engine = createEngine(STARTING, measured(1));
    engine.setTargets(targets);
    const outputs = following(path).map((r) => {
      if (r.t > half) engine.setPaused(r.t < half + 600);
      return engine.read(r);
    });
    const paused = outputs.filter((o) => o.t > half && o.t < half + 600);
    expect(paused.every((o) => o.state === 'paused' && o.evidence[path.id] === 0)).toBe(true);
    expect(at(outputs, half + 600).scores[path.id]).toBeNull();
    expect(presses(outputs)[0].t).toBeGreaterThan(half + 600 + 1800);
  });
});

describe('synthetic engine rules', () => {
  const targets = dots(4);
  const path = targets[0];

  it('synthetic: a press empties every ring and locks its button until the eyes leave it', () => {
    const readings = following(path).map((r, i) => (r.t < 5000 ? r : still({ seed: 9 })[i]));
    const outputs = run(targets, readings);
    const press = presses(outputs)[0];
    expect(Object.values(press.evidence)).toEqual([0, 0, 0, 0]);
    expect(press.locked).toBe(path.id);
    expect(at(outputs, press.t + 34).scores[path.id]).toBeNull();
    expect(at(outputs, 5400).locked).toBe(path.id);
    expect(outputs.at(-1)!.locked).toBeNull();
  });

  it('synthetic: missing scores do not count towards release', () => {
    const pressAt = presses(run(targets, following(path)))[0].t;
    const readings = change(following(path), (r) => (r.t > pressAt ? { usable: false } : {}));
    expect(run(targets, readings).at(-1)!.locked).toBe(path.id);
  });

  it('synthetic: another button can be pressed while one is locked', () => {
    const second = following(targets[2]);
    const outputs = run(targets, following(path).map((r, i) => (r.t < 2500 ? r : second[i])));
    expect(pressed(outputs)).toEqual([path.id, targets[2].id]);
  });

  it('synthetic: a lone dot presses, and a still second dot blocks a lead instead of counting as zero', () => {
    expect(pressed(run([path], following(path)))).toEqual([path.id]);
    const outputs = run([path, { ...targets[1], startTime: 1e9 }], following(path));
    expect(pressed(outputs)).toEqual([]);
    expect(outputs.at(-1)!.scores[targets[1].id]).toBeNull();
    expect(outputs.at(-1)!.lead).toBe(0);
  });

  it('synthetic: says when following stopped before the ring closed, for 3 s', () => {
    const readings = following(path).map((r, i) => (r.t < 1500 ? r : still({ seed: 9 })[i]));
    const outputs = run(targets, readings);
    expect(pressed(outputs)).toEqual([]);
    const peak = Math.max(...outputs.map((o) => o.evidence[path.id]));
    const lost = outputs.filter((o) => o.state === 'lost-match');
    expect(peak).toBeGreaterThanOrEqual(0.2);
    expect(lost.at(-1)!.lostAt).toBe(peak);
    expect(lost.at(-1)!.t - outputs.findLast((o) => o.state === 'following')!.t).toBeCloseTo(3000, -2);
    expect(outputs.at(-1)!).toMatchObject({ state: 'listening', lostAt: null });
  });

  it('synthetic: says when the head is moving and nothing is clear', () => {
    const states = (axis: 'yaw' | 'pitch', degrees: number) => run(targets, change(still(), (r) => ({
      head: { ...r.head, [axis]: (degrees / 2) * Math.sin((2 * Math.PI * r.t) / 2000) },
    }))).map((o) => o.state);
    for (const axis of ['yaw', 'pitch'] as const) {
      expect(states(axis, 12)).toContain('head-moving');
      expect(states(axis, 6)).not.toContain('head-moving');
    }
  });

  it('synthetic: the resting gate presses for following and stops a one-sided movement', () => {
    const config: EngineConfig = { ...STARTING, gate: 'resting' };
    expect(pressed(run(targets, following(path), config))[0]).toBe(path.id);
    const flat = change(following(path, { noise: 0.01 }), (r) => ({ y: r.y * 0.25 }));
    const quiet: Measurement = { ...measured(1), restNoise: { x: 0.01, y: 0.01, rawX: 0.01, rawY: 0.01 } };
    expect(pressed(run(targets, flat, { ...config, gate: 'off' }, quiet))[0]).toBe(path.id);
    expect(pressed(run(targets, flat, config, quiet))).toEqual([]);
  });

  it('synthetic: a repeated or late reading adds nothing', () => {
    const readings = following(path, { to: 1500 });
    const engine = createEngine(STARTING, measured(1));
    engine.setTargets(targets);
    const before = readings.map(engine.read).at(-1)!.evidence;
    expect(before[path.id]).toBeGreaterThan(0);
    for (const r of readings.slice(-5)) expect(engine.read(r)).toMatchObject({ press: null, evidence: before });
  });

  it('synthetic: no dots gives no press and no complaint', () => {
    const last = run([], following(path)).at(-1)!;
    expect(last).toMatchObject({ state: 'listening', leader: null, press: null, evidence: {}, scores: {} });
  });

  it('synthetic: a hold delays the drain', () => {
    const stop = until(run(targets, following(path)), path.id, 0.6);
    const readings = following(path).map((r, i) => (r.t <= stop ? r : still({ seed: 9 })[i]));
    const level = (holdMs: number) =>
      at(run(targets, readings, { ...STARTING, holdMs }), stop + 800).evidence[path.id];
    expect(level(400)).toBeGreaterThan(level(0) + 0.3);
  });

  it('synthetic: the first second of a half-lap window is not called a weak signal', () => {
    const outputs = run(dots(6), still({ to: 5000 }), HALF_LAP);
    expect(outputs.some((o) => o.state === 'weak-signal')).toBe(false);
  });
});

describe('scaledForLap', () => {
  it('scales fill and drain times with the lap and leaves the rest', () => {
    expect(scaledForLap(STARTING, 4500)).toEqual({ ...STARTING, fillMs: 1500, drainMs: 1500 });
    expect(scaledForLap({ ...STARTING, fillMs: 1500, holdMs: 300 }, 2000)).toEqual(
      { ...STARTING, fillMs: 1000, drainMs: STARTING.drainMs * (2000 / 3000), holdMs: 300 },
    );
  });
});
