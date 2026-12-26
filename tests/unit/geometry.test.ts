import { describe, expect, test } from 'vitest';
import { fits, frame, passageBox, placeDots, RADIUS, SIZES } from '../../src/page/geometry.ts';

const LAPTOP = { width: 1366, height: 768 };
/** The same screen with a browser's own bars taken off. */
const LAPTOP_WINDOW = { width: 1366, height: 641 };
const PHONE = { width: 390, height: 740 };

describe('placing the dots', () => {
  test('dots that fit never touch each other, the bars or the scores', () => {
    let checked = 0;
    for (const win of [LAPTOP, LAPTOP_WINDOW, PHONE, { width: 1920, height: 1080 }, { width: 800, height: 500 }]) {
      const { stage } = frame(win);
      for (const dots of [1, 2, 4, 6]) {
        for (const size of SIZES) {
          const half = RADIUS[size] + 12;
          const places = placeDots(dots, RADIUS[size], stage);
          if (!places) continue;
          checked += 1;
          expect(places).toHaveLength(dots);
          for (const [i, a] of places.entries()) {
            expect(a.cx - half).toBeGreaterThanOrEqual(0);
            expect(a.cx + half).toBeLessThanOrEqual(stage.width);
            expect(a.cy - half).toBeGreaterThanOrEqual(0);
            expect(a.cy + half).toBeLessThanOrEqual(stage.height);
            for (const b of places.slice(i + 1)) {
              expect(Math.max(Math.abs(a.cx - b.cx), Math.abs(a.cy - b.cy))).toBeGreaterThanOrEqual(2 * half - 1e-9);
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(40);
  });

  test('six large dots fit a 1366 by 768 screen, with or without the browser bars', () => {
    expect(fits('press', 6, 'large', LAPTOP)).toBe(true);
    expect(fits('press', 6, 'large', LAPTOP_WINDOW)).toBe(true);
  });

  test('a phone fits small dots only, and no passage', () => {
    expect(fits('press', 4, 'small', PHONE)).toBe(true);
    expect(fits('press', 4, 'large', PHONE)).toBe(false);
    expect(fits('read', 4, 'small', PHONE)).toBe(false);
  });
});

test('the passage sits between the dots of the same four-dot layout, clear of them', () => {
  const { stage } = frame(LAPTOP);
  const box = passageBox(RADIUS.large, stage)!;
  const [left, right] = placeDots(4, RADIUS.large, stage)!;
  expect(box.width).toBeGreaterThan(450);
  expect(box.left).toBeGreaterThan(left.cx + RADIUS.large + 12);
  expect(box.left + box.width).toBeLessThan(right.cx - RADIUS.large - 12);
});
