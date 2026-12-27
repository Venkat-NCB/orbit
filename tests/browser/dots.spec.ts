import { expect, test, type Page } from '@playwright/test';
import { unitPosition } from '../../src/engine/dots.ts';
import type { Target } from '../../src/engine/types.ts';
import type { DotProps } from '../../src/page/Dot.tsx';

const HARNESS = 'tests/browser/harness.html';

type Shown = Omit<DotProps, 'onPress'>;

declare global {
  interface Window {
    dots: ReturnType<Window['orbit']['dotStage']>;
    violations: string[];
  }
}

const TARGET: Target = {
  id: 'lights',
  cx: 200,
  cy: 180,
  radius: 100,
  startAngle: 0,
  direction: 1,
  lapMs: 3000,
  startTime: 0,
};

const shown = (target: Partial<Target> = {}, over: Partial<Shown> = {}): Shown => ({
  target: { ...TARGET, ...target },
  label: 'Lights',
  evidence: 0,
  pressed: false,
  ring: 'orbit',
  ...over,
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.violations = [];
    addEventListener('securitypolicyviolation', (e) => window.violations.push(e.violatedDirective), true);
  });
  await page.goto(HARNESS);
  await page.evaluate(() => (window.dots = window.orbit.dotStage()));
});

const render = (page: Page, ...dots: Shown[]) => page.evaluate((dots) => window.dots.render(dots), dots);
const now = (page: Page) => page.evaluate(() => performance.now());

/** The dot's angle on screen, clockwise from the top, and the animation clock's time in the same frame. */
function read(page: Page, target: Target) {
  return page.evaluate(
    ({ cx, cy }) =>
      new Promise<{ angle: number; distance: number; t: number }>((resolve) =>
        requestAnimationFrame(() => {
          const stage = window.dots.stage.getBoundingClientRect();
          const dot = window.dots.stage.querySelector('.orbit-dot')!.getBoundingClientRect();
          const x = dot.x + dot.width / 2 - stage.x - cx;
          const y = dot.y + dot.height / 2 - stage.y - cy;
          resolve({
            angle: (Math.atan2(x, -y) * 180) / Math.PI,
            distance: Math.hypot(x, y),
            t: document.timeline.currentTime as number,
          });
        }),
      ),
    target,
  );
}

const apart = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

async function followsFormula(page: Page, target: Target) {
  for (let moment = 0; moment < 5; moment++) {
    const seen = await read(page, target);
    const expected = unitPosition(target, seen.t);
    const angle = (Math.atan2(expected.x, -expected.y) * 180) / Math.PI;
    expect(apart(seen.angle, angle), `moment ${moment}: ${seen.angle} against ${angle}`).toBeLessThan(1);
    expect(Math.abs(seen.distance - target.radius)).toBeLessThan(1);
    await page.waitForTimeout(370);
  }
}

for (const [name, direction, startAngle] of [
  ['clockwise', 1, 0],
  ['counter-clockwise', -1, 180],
] as const) {
  test(`the ${name} dot is drawn where the engine expects it`, async ({ page }) => {
    const dot = shown({ direction, startAngle, startTime: await now(page) });
    await render(page, dot);
    await followsFormula(page, dot.target);
  });
}

test('a new start time or lap time gives a new animation, and the old one is cancelled', async ({ page }) => {
  const first = shown({ startTime: await now(page) });
  await render(page, first);
  await page.waitForTimeout(500);
  for (const change of [{ startTime: (await now(page)) + 100 }, { lapMs: 4500 }]) {
    const next = shown({ ...first.target, ...change });
    await page.evaluate(() => {
      const turn = window.dots.stage.querySelector('.orbit-turn')!;
      Object.assign(window, { old: turn.getAnimations()[0] });
    });
    await render(page, next);
    const animations = await page.evaluate(() => ({
      old: (window as unknown as { old: Animation }).old.playState,
      count: window.dots.stage.querySelector('.orbit-turn')!.getAnimations().length,
    }));
    expect(animations).toEqual({ old: 'idle', count: 1 });
    await page.waitForTimeout(150);
    await followsFormula(page, next.target);
    Object.assign(first.target, next.target);
  }
});

test('the dot stands still at its start angle before its start time', async ({ page }) => {
  const dot = shown({ startAngle: 120, startTime: (await now(page)) + 5000 });
  await render(page, dot);
  for (let moment = 0; moment < 3; moment++) {
    expect(apart((await read(page, dot.target)).angle, 120)).toBeLessThan(1);
    await page.waitForTimeout(250);
  }
});

test('new evidence, a new onPress or an equal new target does not restart the animation', async ({ page }) => {
  const dot = shown({ startTime: await now(page) });
  await render(page, dot);
  const same = await page.evaluate((dot) => {
    const animation = () => window.dots.stage.querySelector('.orbit-turn')!.getAnimations()[0];
    const first = animation();
    window.dots.render([{ ...dot, target: { ...dot.target }, evidence: 0.4 }]);
    window.dots.render([{ ...dot, evidence: 0.7, pressed: true }]);
    return animation() === first && first.playState === 'running';
  }, dot);
  expect(same).toBe(true);
});

/** The arc: its length in degrees of its own circle, and points along it from its first end, from the orbit centre. */
function arc(page: Page, target: Target, fractions: number[]) {
  return page.evaluate(
    ({ target, fractions }) =>
      new Promise<{ radius: number; degrees: number; points: { x: number; y: number }[]; t: number } | null>(
        (resolve) =>
          requestAnimationFrame(() => {
            const path = window.dots.stage.querySelector<SVGPathElement>('.orbit-ring');
            if (!path) return resolve(null);
            const stage = window.dots.stage.getBoundingClientRect();
            const length = path.getTotalLength();
            const start = path.getPointAtLength(0);
            const radius = Math.hypot(start.x, start.y);
            const points = fractions.map((f) => {
              const p = path.getPointAtLength(f * length).matrixTransform(path.getScreenCTM()!);
              return { x: p.x - stage.x - target.cx, y: p.y - stage.y - target.cy };
            });
            const degrees = (length / radius) * (180 / Math.PI);
            resolve({ radius, degrees, points, t: document.timeline.currentTime as number });
          }),
      ),
    { target, fractions },
  );
}

for (const [name, direction] of [
  ['clockwise', 1],
  ['counter-clockwise', -1],
] as const) {
  test(`the ring trails behind the ${name} dot, as long as the evidence`, async ({ page }) => {
    const target = { ...TARGET, radius: 90, direction, startTime: (await now(page)) - 10_000 };
    for (const evidence of [0.25, 0.6, 1]) {
      await render(page, shown(target, { evidence }));
      const ring = (await arc(page, target, [0, 0.5, 1]))!;
      expect(ring.radius).toBeCloseTo(target.radius, 1);
      expect(Math.abs(ring.degrees - evidence * 360)).toBeLessThan(1);
      // Each point of the arc is where the dot was that long ago.
      for (const [i, fraction] of [0, 0.5, 1].entries()) {
        const was = unitPosition(target, ring.t - fraction * evidence * target.lapMs);
        const gap = Math.hypot(ring.points[i].x - was.x * target.radius, ring.points[i].y - was.y * target.radius);
        expect(gap, `${evidence} at ${fraction}`).toBeLessThan(2);
      }
    }
    await render(page, shown(target));
    expect(await arc(page, target, [])).toBeNull();
  });
}

test('a ring around the label starts at the top, encloses the label and stays put', async ({ page }) => {
  const target = { ...TARGET, direction: -1 as const, startTime: (await now(page)) - 1000 };
  await render(page, shown(target, { evidence: 0.25, ring: 'label' }));
  const ring = (await arc(page, target, [0, 1]))!;
  expect(Math.abs(ring.degrees - 90)).toBeLessThan(1);
  expect(ring.radius).toBeLessThan(target.radius - 10);
  expect(ring.points[0].x).toBeCloseTo(0, 0);
  expect(ring.points[0].y).toBeCloseTo(-ring.radius, 0);
  expect(ring.points[1].x).toBeCloseTo(ring.radius, 0);
  expect(ring.points[1].y).toBeCloseTo(0, 0);
  const button = (await page.getByRole('button').boundingBox())!;
  expect(Math.hypot(button.width / 2, button.height / 2)).toBeLessThan(ring.radius);
});

for (const ring of ['orbit', 'label'] as const) {
  test(`a press closes the ${ring} ring with a tick for 600 ms`, async ({ page }) => {
    const dot = shown({ startTime: await now(page) }, { ring });
    await render(page, dot);
    await expect(page.locator('.orbit-tick')).toHaveCount(0);
    for (const stays of [true, false]) {
      const seen = await page.evaluate(
        ({ dot, stays }) =>
          new Promise<{ degrees: number; shownMs: number; ringAfter: boolean }>((resolve) => {
            const { stage } = window.dots;
            window.dots.render([{ ...dot, pressed: false }]);
            const from = performance.now();
            window.dots.render([{ ...dot, pressed: true }]);
            const path = stage.querySelector<SVGPathElement>('.orbit-ring')!;
            const radius = Math.hypot(path.getPointAtLength(0).x, path.getPointAtLength(0).y);
            const degrees = (path.getTotalLength() / radius) * (180 / Math.PI);
            if (!stays) window.dots.render([{ ...dot, pressed: false }]);
            new MutationObserver((_, observer) => {
              if (stage.querySelector('.orbit-tick')) return;
              observer.disconnect();
              const shownMs = performance.now() - from;
              resolve({ degrees, shownMs, ringAfter: !!stage.querySelector('.orbit-ring') });
            }).observe(stage, { childList: true, subtree: true });
          }),
        { dot, stays },
      );
      expect(Math.abs(seen.degrees - 360)).toBeLessThan(1);
      expect(seen.shownMs).toBeGreaterThanOrEqual(590);
      expect(seen.shownMs).toBeLessThan(900);
      expect(seen.ringAfter).toBe(false);
    }
  });
}

test('the label is a square-outlined button, pressed by Enter, Space and click', async ({ page }) => {
  await render(page, shown({ startTime: await now(page) }));
  const button = page.getByRole('button', { name: 'Lights', exact: true });
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS('outline-style', 'solid');
  await expect(button).toHaveCSS('border-radius', '0px');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await button.click();
  expect(await page.evaluate(() => window.dots.presses)).toEqual(['lights', 'lights', 'lights']);
  for (const svg of await page.locator('.stage svg').all()) await expect(svg).toHaveAttribute('aria-hidden', 'true');
});

test('a long label moves neither the orbit nor the tick off its place', async ({ page }) => {
  const target = { ...TARGET, radius: 60, startTime: await now(page) };
  const label = 'Turn the kitchen lights off and on again';
  await render(page, shown(target, { label, pressed: true, ring: 'label' }));
  const seen = await page.evaluate(() => {
    const box = (selector: string) => window.dots.stage.querySelector(selector)!.getBoundingClientRect().toJSON();
    return { stage: window.dots.stage.getBoundingClientRect().toJSON(), orbit: box('.orbit-path'), button: box('button'), tick: box('.orbit-tick') };
  });
  expect(seen.button.height).toBeGreaterThan(70);
  expect(seen.orbit.x + seen.orbit.width / 2 - seen.stage.x).toBeCloseTo(target.cx, 0);
  expect(seen.orbit.y + seen.orbit.height / 2 - seen.stage.y).toBeCloseTo(target.cy, 0);
  expect(seen.tick.top).toBeGreaterThanOrEqual(seen.button.bottom);
});

test('a close call puts a small mark beside the label', async ({ page }) => {
  await render(page, shown({}, { closeCall: true }));
  const mark = page.locator('.orbit-close');
  await expect(mark).toHaveAttribute('aria-hidden', 'true');
  const [m, b] = [(await mark.boundingBox())!, (await page.getByRole('button').boundingBox())!];
  expect(m.y + m.height).toBeLessThanOrEqual(b.y + 1);
  await render(page, shown());
  await expect(mark).toHaveCount(0);
});

test('the dot keeps moving when reduced motion is asked for', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const dot = shown({ startTime: await now(page) });
  await render(page, dot);
  await followsFormula(page, dot.target);
});

test('drawing dots and rings breaks no part of the policy', async ({ page }) => {
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1);
  const startTime = await now(page);
  await render(page, shown({ startTime }, { evidence: 0.6 }));
  await render(page, shown({ startTime }, { pressed: true, ring: 'label' }));
  await page.waitForTimeout(100);
  await expect(page.locator('.orbit')).toHaveCSS('position', 'absolute');
  expect(await page.evaluate(() => window.violations)).toEqual([]);
});
