import { describe, expect, it } from 'vitest';
import { layout, unitPosition } from '../../src/engine/dots.ts';
import { createEngine, STARTING } from '../../src/engine/engine.ts';
import { measure } from '../../src/engine/measure.ts';
import type { EngineConfig, Path, Target } from '../../src/engine/types.ts';
import { followSignal, liveSignal } from '../../src/sources/synthetic.ts';

const path: Path = { startAngle: 0, direction: 1, lapMs: 3000, startTime: 0 };
const FRAME = 1000 / 30;

describe('synthetic noise that is correlated in time', () => {
  const noiseOf = (correlatedMs: number) =>
    followSignal({ path, delayMs: 0, noise: 0.1, travel: 0, from: 0, to: 60_000, seed: 3, correlatedMs }).map((r) => r.x);
  const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
  const likeness = (values: number[]) =>
    mean(values.slice(1).map((v, i) => v * values[i])) / mean(values.map((v) => v * v));

  it('synthetic: keeps its size, and each reading is like the one before', () => {
    const smooth = noiseOf(100);
    expect(Math.sqrt(mean(smooth.map((v) => v * v)))).toBeCloseTo(0.1, 1);
    expect(Math.abs(likeness(smooth) - Math.exp(-FRAME / 100))).toBeLessThan(0.06);
    expect(Math.abs(likeness(noiseOf(0)))).toBeLessThan(0.06);
  });

  // Printed for whoever weighs up the movement gate. Nothing here says which gate is right.
  it('synthetic: prints how each movement gate does with it', () => {
    const lines: string[] = [];
    for (const noise of [0.1, 0.15, 0.2]) {
      for (const gate of ['travel', 'resting', 'off'] as EngineConfig['gate'][]) {
        const counts = { right: 0, wrong: 0, none: 0, 'not measured': 0 };
        for (let seed = 1; seed <= 50; seed++) counts[onePress(noise, gate, seed)] += 1;
        expect(Object.values(counts).reduce((sum, n) => sum + n)).toBe(50);
        lines.push(`noise ${noise}, ${gate} gate: ${Object.entries(counts).map(([name, n]) => `${n} ${name}`).join(', ')}`);
      }
    }
    console.log(['Synthetic, noise correlated over 100 ms, 50 tries each:', ...lines].join('\n'));
  });

  function onePress(noise: number, gate: EngineConfig['gate'], seed: number): 'right' | 'wrong' | 'none' | 'not measured' {
    const signal = { delayMs: 180, noise, correlatedMs: 100 };
    const rest = followSignal({ ...signal, path, travel: 0, from: 0, to: 2000, seed });
    const follow = followSignal({ ...signal, path, from: 3500, to: 9500, seed: seed + 1000 });
    const m = measure(rest, follow, path, STARTING.smoothing);
    if ('failed' in m) return 'not measured';
    const engine = createEngine({ ...STARTING, gate }, m);
    const targets: Target[] = layout(4).map((place, i) => ({ ...path, ...place, id: `${i}`, cx: 0, cy: 0, radius: 1 }));
    engine.setTargets(targets);
    for (const r of followSignal({ ...signal, path: targets[2], from: 0, to: 10_000, seed: seed + 2000 })) {
      const { press } = engine.read(r);
      if (press !== null) return press === '2' ? 'right' : 'wrong';
    }
    return 'none';
  }
});

describe('synthetic eyes that arrive late', () => {
  it('synthetic: stay where they were for that long after they are wanted elsewhere', () => {
    const signal = liveSignal({ delayMs: 0, noise: 0, seed: 1, lateMs: 1000 });
    const other: Path = { ...path, direction: -1 };
    const places = [signal(0, 'away'), signal(100, null), signal(1000, null), signal(1200, null), signal(1300, path), signal(2200, path), signal(2400, path), signal(2500, other), signal(3600, other)];
    const away = { x: 0, y: 4 };
    const rest = { x: 0, y: 0 };
    const wanted = [away, away, away, rest, rest, rest, unitPosition(path, 2400), unitPosition(path, 2500), unitPosition(other, 3600)];
    for (const [i, { x, y }] of places.entries()) {
      expect(x, `${i}`).toBeCloseTo(wanted[i].x);
      expect(y, `${i}`).toBeCloseTo(wanted[i].y);
    }
  });

  it('synthetic: go at once if they are not late', () => {
    const signal = liveSignal({ delayMs: 0, noise: 0, seed: 1 });
    expect(signal(0, 'away').y).toBe(4);
    expect(signal(10, null).y).toBe(0);
  });
});
