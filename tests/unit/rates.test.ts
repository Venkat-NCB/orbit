import { describe, expect, test } from 'vitest';
import { adviceFor, createMeter, createRollingRate, slowCause, slowText } from '../../src/page/rates.ts';

const rates = (pictures: number | null, answers: number | null, readings: number | null, path: 'worker' | 'main page' = 'worker') => ({
  picturesPerSecond: pictures,
  answersPerSecond: answers,
  readingsPerSecond: readings,
  path,
});

describe('why readings are few', () => {
  test('nothing is said at 20 a second or more, or before anything is known', () => {
    for (const fine of [rates(30, 30, 20), rates(19.6, 20, 20), rates(null, null, null), rates(null, 30, 30)]) {
      expect(slowCause(fine)).toBeNull();
      expect(slowText(fine)).toBeNull();
    }
  });

  test('a slow camera is put down to the light, whatever the computer does', () => {
    for (const slow of [rates(15, 15, 15), rates(15, 8, 0), rates(19.4, 19.4, 19.4)]) {
      expect(slowText(slow)).toBe('Fewer than 20 camera pictures a second. More light on your face may help.');
    }
  });

  test('few pictures are not put down to the light alone when the model holds up the page that takes them', () => {
    expect(slowText(rates(8, 7, 7, 'main page'))).toBe(
      'Fewer than 20 camera pictures a second. More light on your face, or closing other programs, may help.',
    );
    expect(slowCause(rates(30, 7, 7, 'main page'))).toBe('computer');
  });

  test('a computer that cannot keep up with the camera is not put down to the light', () => {
    for (const slow of [rates(30, 15, 15), rates(30, 15, 3), rates(null, 15, 15)]) {
      expect(slowText(slow)).toBe(
        'Fewer than 20 eye readings a second. This computer is busy. Closing other programs and plugging the laptop in may help.',
      );
    }
  });

  test('pictures that are read in time but show no eyes are put down to neither', () => {
    expect(slowText(rates(30, 30, 0))).toBe(
      'Your eyes were found in fewer than 20 pictures a second. More light, and keeping your whole face in view, may help.',
    );
  });

  test('where the numbers show no cause, the advice is about being seen', () => {
    expect(adviceFor(rates(30, 30, 30))).toBe('More light, and keeping your whole face in view, may help.');
    expect(adviceFor(rates(30, 10, 10))).toMatch(/^This computer is busy/);
    expect(adviceFor(rates(12, 10, 10))).toBe('More light on your face may help.');
  });
});

test('the rolling rate counts two seconds, and says nothing for the first', () => {
  const rolling = createRollingRate();
  expect(rolling.rate(0)).toBeNull();
  // The first may stand for pictures from before anyone was counting.
  rolling.add(0, 500);
  for (let t = 50; t <= 900; t += 50) rolling.add(t);
  expect(rolling.rate(900)).toBeNull();
  for (let t = 950; t <= 5000; t += 50) rolling.add(t);
  expect(rolling.rate(5000)).toBeCloseTo(20, -0.5);
  for (let t = 5100; t <= 8000; t += 100) rolling.add(t, 2);
  expect(rolling.rate(8000)).toBeCloseTo(20, -0.5);
  expect(rolling.rate(10_100)).toBe(0);
  rolling.reset();
  expect(rolling.rate(10_200)).toBeNull();
});

test('pictures that came while the page stood still never make the rate jump', () => {
  const rolling = createRollingRate();
  for (let t = 0; t <= 3000; t += 50) rolling.add(t);
  let now = 3000;
  for (const stood of [600, 1900, 1900, 10_000, 2500, 50]) {
    now += stood;
    rolling.add(now, stood / 50);
    expect(rolling.rate(now), `after ${stood} ms`).toBeGreaterThan(18);
    expect(rolling.rate(now), `after ${stood} ms`).toBeLessThan(22);
  }
});

test('a meter gives the rate between its first and last picture', () => {
  const meter = createMeter();
  expect(meter.rate()).toBeNull();
  meter.add(1000, 40);
  expect(meter.rate()).toBeNull();
  meter.add(1100, 2);
  meter.add(1200, 1);
  expect(meter.rate()).toBeCloseTo(15);
});
