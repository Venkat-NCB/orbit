import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page } from '@playwright/test';
import { layout, unitPosition } from '../../src/engine/dots.ts';
import { parseRaw } from '../../src/lab/csv.ts';
import { needsEyeModel, test, webgl2Here, withFaceCamera } from './support.ts';

const LAPTOP = { width: 1366, height: 768 };
test.use({ baseURL: 'http://localhost:4175/orbit/', viewport: LAPTOP });

const SYNTHETIC = '?input=synthetic&fast=1';
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });

let violations: string[];
let outside: string[];
test.beforeEach(async ({ page, baseURL }) => {
  violations = [];
  outside = [];
  page.on('console', (m) => {
    if (/Content.Security.Policy/i.test(m.text())) violations.push(m.text());
  });
  page.on('pageerror', (error) => violations.push(String(error)));
  page.on('request', (r) => {
    if (!r.url().startsWith(baseURL!) && !r.url().startsWith(`blob:${new URL(baseURL!).origin}`)) outside.push(r.url());
  });
});
test.afterEach(() => {
  expect(violations).toEqual([]);
  expect(outside).toEqual([]);
});

/** From the first page to the choice of a task, with the made-up signal. */
async function syntheticToTasks(page: Page) {
  await page.goto(SYNTHETIC);
  await button(page, 'Start with the synthetic signal').click();
  await button(page, 'Go on to measuring').click();
  await button(page, 'Start measuring').click();
  await expect(page.getByText('Travel-to-noise ratio')).toBeVisible({ timeout: 15_000 });
  await button(page, 'Go on to the tasks').click();
}

/** The same with the camera: the face photo, its irises slid in step with the dot. */
async function cameraToTasks(page: Page) {
  await withFaceCamera(page, 'follower');
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await startMeasuring(page);
  const [measured, failed] = [button(page, 'Go on to the tasks'), page.getByRole('alert')];
  await expect(measured.or(failed)).toBeVisible({ timeout: 20_000 });
  if (await failed.isVisible()) throw new Error(`the measurement failed: ${await failed.innerText()}`);
  await measured.click();
}

/** Measuring takes 12 readings a second or more, so this waits until the model is up to speed. */
async function upToSpeed(page: Page) {
  const rate = page.locator('dt', { hasText: 'Eye readings a second' }).locator('+ dd');
  await expect(rate).toHaveText(/^(1[4-9]|[2-9]\d)/, { timeout: 30_000 });
}

async function startMeasuring(page: Page) {
  await upToSpeed(page);
  await button(page, 'Go on to measuring').click();
  await button(page, 'Start measuring').click();
}

const inTask = (page: Page) => expect(page.getByText('Now press:')).toBeVisible();
/** A task begins with its first reading, which gives the dots their start time. One that is cut off earlier leaves no run. */
async function runBegun(page: Page) {
  await inTask(page);
  const startsIn = () =>
    page.evaluate(() => {
      const turn = document.querySelector('.orbit-turn')?.getAnimations()[0];
      return turn ? (turn.startTime as number) - (document.timeline.currentTime as number) : Infinity;
    });
  await expect.poll(startsIn, { timeout: 15_000 }).toBeLessThan(60_000);
}
const status = (page: Page) => page.locator('.status');

async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

async function saved(page: Page, name: string, source: 'synthetic' | 'eyes' = 'synthetic'): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  expect(download.suggestedFilename().includes('synthetic')).toBe(source === 'synthetic');
  return readFileSync(await download.path(), 'utf8');
}

/** Leaves as a visitor does, so that the page may ask first. A question that is dismissed keeps the page open. */
const leave = (page: Page) => page.close({ runBeforeUnload: true });

const nothingKept = (page: Page) =>
  page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    databases: (await indexedDB.databases()).length,
    caches: (await caches.keys()).length,
    cookies: document.cookie,
    workers: (await navigator.serviceWorker.getRegistrations()).length,
  }));
const NOTHING = { local: 0, session: 0, databases: 0, caches: 0, cookies: '', workers: 0 };

test('a synthetic signal goes from Start to ten prompts and both exports, all labelled synthetic', async ({ page }) => {
  await syntheticToTasks(page);
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1);
  await expect(page.getByText('Synthetic signal: not a person')).toBeVisible();
  await button(page, 'Start the task').click();
  await inTask(page);
  await expect(page.locator('.orbit')).toHaveCount(4);
  await expect(page.getByText('Synthetic signal: not a person')).toBeVisible();
  // Scores stay out of sight until they are asked for, and showing them moves no dot.
  await expect(page.locator('.scores')).toHaveCount(0);
  const places = () => page.locator('.orbit').evaluateAll((all) => all.map((o) => o.getAttribute('style')));
  const before = await places();
  await button(page, 'Show scores').click();
  await expect(page.locator('.scores')).toContainText('Lead');
  expect(await places()).toEqual(before);

  await expect(page.getByRole('heading', { name: '10 of 10 correct, 0 wrong, 0 missed' })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText('Nothing is saved unless you export it.')).toBeVisible();
  await expect(page.getByText(/^(9\d|100)% of the time$/)).toBeVisible();
  await expect(page.getByText('In no prompt')).toBeVisible();
  await button(page, '4').click();
  await page.getByLabel('Note on light and glasses').fill('=1+1, "thin" glasses');

  const csv = (await saved(page, 'Export CSV')).trimEnd().split('\r\n');
  expect(csv).toHaveLength(11);
  const source = csv[0].split(',').indexOf('input source');
  for (const line of csv.slice(1)) {
    expect(line.split(',')[source]).toBe('synthetic');
    expect(line).toContain(`"'=1+1, ""thin"" glasses"`);
  }
  const { tasks } = parseRaw(await saved(page, 'Export raw eye numbers'));
  expect(tasks.map(({ info }) => [info.source, info.path, info.comfort])).toEqual([['synthetic', 'none', 4]]);
  expect(await nothingKept(page)).toEqual(NOTHING);
});

test('eyes that do not move fail the measurement in plain words, with no broken number', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  const path = (await webgl2Here(context)).worker ? 'worker' : 'main page';
  await withFaceCamera(page);
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await expect(page.getByText('One face in view')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^Downloaded \d+\.\d MB \(15\.2 MB unpacked\)$/)).toBeVisible();
  await expect(page.locator('.indicator')).toHaveText('Camera on');
  for (const name of ['Camera pictures a second', 'Eye readings a second']) {
    await expect(page.locator('dt', { hasText: name }).locator('+ dd')).toHaveText(/^\d+/);
  }

  // The one video lies over its frame, mirrored, and still plays.
  const video = page.locator('video');
  await expect(video).toHaveCount(1);
  await expect(video).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
  expect(await video.boundingBox()).toEqual(await page.locator('.camera-frame').boundingBox());
  await video.evaluate((v) => Object.assign(window, { first: v }));

  await upToSpeed(page);
  await button(page, 'Go on to measuring').click();
  expect((await video.boundingBox())!.width).toBe(1);
  await button(page, 'Start measuring').click();
  await expect(page.getByRole('alert')).toContainText('Your eyes were not travelling with the dot', { timeout: 20_000 });
  await expect(button(page, 'Measure again')).toBeEnabled();
  for (const name of ['Travel-to-noise ratio', 'Best agreement with the dot']) {
    await expect(page.locator('dt', { hasText: name }).locator('+ dd')).toHaveText(/^−?\d\.\d\d$/);
  }
  await expect(page.locator('body')).not.toContainText(/NaN|Infinity|undefined/);
  expect(await video.evaluate((v) => v === (window as unknown as { first: Element }).first && !(v as HTMLVideoElement).paused)).toBe(true);

  // The attempt can be taken away, and the browser asks before it is lost.
  let asked = 0;
  page.on('dialog', (dialog) => {
    asked += 1;
    void dialog.dismiss();
  });
  await leave(page);
  await expect.poll(() => asked).toBe(1);
  const { tasks, failedMeasurements } = parseRaw(await saved(page, 'Export raw eye numbers', 'eyes'));
  expect(tasks).toEqual([]);
  expect(failedMeasurements).toHaveLength(1);
  expect(failedMeasurements[0]).toMatchObject({ failed: 'eyes-not-travelling', info: { source: 'eyes', path } });
  await Promise.all([page.waitForEvent('close'), leave(page)]);
  expect(asked).toBe(1);
});

test('real library, synthetic picture: a mirrored camera is named, and the visitor is not blamed', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await withFaceCamera(page, 'mirrored');
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await startMeasuring(page);
  await expect(page.getByRole('alert')).toHaveText(
    'Your camera seems to send a mirrored picture. Turn mirroring off in the camera’s settings, then measure again.',
    { timeout: 20_000 },
  );
  const { failedMeasurements } = parseRaw(await saved(page, 'Export raw eye numbers', 'eyes'));
  expect(failedMeasurements.map(({ failed }) => failed)).toEqual(['mirrored-picture']);
});

test('real library, synthetic picture: a lost camera interrupts the task, and is not a miss', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await cameraToTasks(page);
  await button(page, 'Start the task').click();
  await inTask(page);
  await expect(status(page)).toHaveText(/^Following \w+\. Ring \d0% full\.$/, { timeout: 15_000 });
  // As when a camera is unplugged: the track ends, and the browser says so.
  await page.evaluate(() => {
    for (const track of window.standInStreams.at(-1)!.getTracks()) {
      track.stop();
      track.dispatchEvent(new Event('ended'));
    }
  });
  await expect(page.getByRole('heading', { name: /^Interrupted: the camera stopped/ })).toBeVisible();
  await expect(status(page)).toHaveText('Task interrupted. The camera stopped. Turn it on again to use your eyes.');
  await expect(page.locator('main')).not.toContainText('missed');
  await expect(page.locator('.indicator')).toHaveText('Camera off');
  await expect.poll(() => page.workers().length).toBe(0);

  // The measurement is kept, so turning the camera on again is enough.
  await button(page, 'Turn on the camera').click();
  await button(page, 'Next task').click();
  await expect(button(page, 'Start the task')).toBeEnabled({ timeout: 30_000 });
});

test('Stop camera ends every track and the worker, and leaves nothing in the browser', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await withFaceCamera(page);
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await expect(page.getByText('One face in view')).toBeVisible({ timeout: 30_000 });
  expect(page.workers()).toHaveLength((await webgl2Here(context)).worker ? 1 : 0);
  await button(page, 'Stop camera').click();
  await expect(page.locator('.indicator')).toHaveText('Camera off');
  await expect(status(page)).toHaveText('Camera off.');
  const tracks = await page.evaluate(() =>
    window.standInStreams.flatMap((stream) => stream.getTracks().map((track) => track.readyState)),
  );
  expect(tracks).toEqual(['ended']);
  await expect.poll(() => page.workers().length).toBe(0);
  expect(await nothingKept(page)).toEqual(NOTHING);
});

test('a camera that gives no more pictures is found within a few seconds, though its track never ends', async ({ page }) => {
  await withFaceCamera(page);
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await expect(page.locator('dt', { hasText: 'Camera pictures a second' }).locator('+ dd')).toHaveText(/^[1-9]/);
  await page.evaluate(() => (window.standInFrozen = true));
  await expect(status(page)).toHaveText('The camera stopped. Turn it on again to use your eyes.', { timeout: 8000 });
  await expect(page.locator('.indicator')).toHaveText('Camera off');
});

const trackStates = (page: Page) =>
  page.evaluate(() => window.standInStreams.flatMap((stream) => stream.getTracks().map((track) => track.readyState)));

test('Stop answers the open permission question for good, and a late Allow turns nothing on', async ({ page }) => {
  await withFaceCamera(page, 'late');
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await expect(page.locator('.indicator')).toHaveText('Waiting for the camera');
  await button(page, 'Stop camera').click();
  await expect(page.locator('.indicator')).toHaveText('Camera off');
  await expect(button(page, 'Start with my camera')).toBeFocused();
  await page.evaluate(() => window.standInAllow());
  await expect.poll(() => trackStates(page)).toEqual(['ended']);
  await expect(page.locator('.indicator')).toHaveText('Camera off');
  expect(page.workers()).toHaveLength(0);

  await button(page, 'Start with my camera').click();
  await page.evaluate(() => window.standInAllow());
  await expect(page.locator('.indicator')).toHaveText('Camera on');
});

test('Stop during the download ends the camera, and it can be turned on again', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await withFaceCamera(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/*.task', async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await expect(page.getByText(/^Downloading, \d+%$/)).toBeVisible();
  await button(page, 'Stop camera').click();
  await expect(page.locator('.indicator')).toHaveText('Camera off');
  await expect(button(page, 'Turn on the camera')).toBeFocused();
  expect(await trackStates(page)).toEqual(['ended']);
  release();
  await page.waitForTimeout(1000);
  expect(page.workers()).toHaveLength(0);

  await button(page, 'Turn on the camera').click();
  await expect(page.getByText('One face in view')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.indicator')).toHaveText('Camera on');
});

/**
 * Each dot's angle, clockwise from the top, with its animation's start time and the animation clock. A model on the page
 * can hold up a drawing midway. WebKit then works the angle out for the real time, while the clock still says when the
 * drawing began. So of 20 drawings this gives the one that was held up least.
 */
const dotAngles = (page: Page) =>
  page.evaluate(async () => {
    const drawing = () =>
      new Promise<{ held: number; t: number; dots: { angle: number; startTime: number }[] }>((resolve) =>
        requestAnimationFrame(() => {
          const t = document.timeline.currentTime as number;
          const dots = [...document.querySelectorAll('.orbit-turn')].map((turn) => {
            const { a, b } = new DOMMatrix(getComputedStyle(turn).transform);
            return { angle: (Math.atan2(b, a) * 180) / Math.PI, startTime: turn.getAnimations()[0].startTime as number };
          });
          resolve({ held: performance.now() - t, t, dots });
        }),
      );
    let best = await drawing();
    for (let i = 1; i < 20; i++) {
      const next = await drawing();
      if (next.held < best.held) best = next;
    }
    return best;
  });
const apart = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

async function followsFormula(page: Page, startTimes: number[]) {
  for (let moment = 0; moment < 3; moment++) {
    const { t, dots } = await dotAngles(page);
    expect(dots.map((dot) => dot.startTime)).toEqual(startTimes);
    for (const [i, place] of layout(4).entries()) {
      const expected = unitPosition({ ...place, lapMs: 3000, startTime: startTimes[i] }, t);
      expect(apart(dots[i].angle, (Math.atan2(expected.x, -expected.y) * 180) / Math.PI)).toBeLessThan(1);
    }
    await page.waitForTimeout(230);
  }
}

test('dots stand still while the face is lost, and are back on their formula when it returns', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await cameraToTasks(page);
  await button(page, 'Look without following').click();
  await button(page, 'Start the task').click();
  await expect(status(page)).toHaveText(/^Following/, { timeout: 15_000 });
  const startTimes = (await dotAngles(page)).dots.map((dot) => dot.startTime);
  await followsFormula(page, startTimes);

  await page.evaluate(() => (window.standInFaceless = true));
  await expect(status(page)).toHaveText('I can’t see your face. Paused.', { timeout: 10_000 });
  await expect(page.locator('footer [role=status]')).toHaveText('I can’t see your face. Paused.');
  const stood = (await dotAngles(page)).dots.map((dot) => dot.angle);
  await page.waitForTimeout(700);
  for (const [i, dot] of (await dotAngles(page)).dots.entries()) expect(apart(dot.angle, stood[i])).toBeLessThan(0.1);

  await page.evaluate(() => (window.standInFaceless = false));
  await expect(status(page)).not.toHaveText('I can’t see your face. Paused.', { timeout: 10_000 });
  await followsFormula(page, startTimes);

  await page.keyboard.press('Escape');
  await expect(page.getByText('Yes, for a second or more')).toBeVisible();
});

test('the camera controls, both exports and the list of runs work from the keyboard', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await cameraToTasks(page);
  for (let run = 0; run < 2; run++) {
    await byKeyboard(page, 'Start the task');
    await runBegun(page);
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    if (run === 0) await byKeyboard(page, 'Next task');
  }
  for (const name of ['Export CSV', 'Export raw eye numbers']) {
    await Promise.all([page.waitForEvent('download'), byKeyboard(page, name)]);
  }
  await byKeyboard(page, 'Show run 1');
  await expect(page.getByText(/^Run 1:/)).toBeVisible();
  await byKeyboard(page, 'Stop camera');
  await expect(page.locator('.indicator')).toHaveText('Camera off');
  await expect(button(page, 'Turn on the camera')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.indicator')).toHaveText('Camera on');

  // A task stopped from the bar leaves the focus there too, not on the results.
  await byKeyboard(page, /Tasks$/);
  await byKeyboard(page, 'Start the task');
  await runBegun(page);
  await page.waitForTimeout(300);
  await byKeyboard(page, 'Stop camera');
  await expect(page.getByRole('heading', { name: /^Interrupted: the camera was turned off/ })).toBeVisible();
  await expect(button(page, 'Turn on the camera')).toBeFocused();
});

test('a hidden tab interrupts the task, and Esc and Credits do too', async ({ page }) => {
  await syntheticToTasks(page);
  const cuts: [() => Promise<unknown>, string][] = [
    [async () => (await setHidden(page, true), page.waitForTimeout(1500), setHidden(page, false)), 'the tab was hidden'],
    [() => page.keyboard.press('Escape'), 'you paused'],
    [() => page.getByRole('link', { name: 'Credits' }).click(), 'you opened another page'],
    [() => page.setViewportSize({ width: 1300, height: 768 }), 'the window changed size'],
  ];
  for (const [cut, reason] of cuts) {
    await button(page, 'Start the task').click();
    await inTask(page);
    await page.waitForTimeout(700);
    await cut();
    if (reason.includes('another')) await page.getByRole('link', { name: 'Back to the test page' }).first().click();
    await expect(page.getByRole('heading', { name: new RegExp(`^Interrupted: ${reason}`) })).toBeVisible();
    await expect(status(page)).toHaveText(/^Task interrupted/);
    await expect(page.locator('main')).not.toContainText('missed');
    await button(page, 'Next task').click();
  }
  await page.getByRole('button', { name: 'Results' }).click();
  await expect(page.locator('.runs tbody tr')).toHaveCount(4);
});

test('leaving with runs that are not in a CSV asks first, and not once they are', async ({ page }) => {
  await syntheticToTasks(page);
  await button(page, 'Start the task').click();
  await inTask(page);
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  const asked: string[] = [];
  page.on('dialog', (dialog) => {
    asked.push(dialog.type());
    void dialog.dismiss();
  });
  await leave(page);
  await expect.poll(() => asked).toEqual(['beforeunload']);
  await saved(page, 'Export CSV');
  await Promise.all([page.waitForEvent('close'), leave(page)]);
  expect(asked).toHaveLength(1);
});

test('six large dots fit a 1366 by 768 window with nothing overlapping or scrolling', async ({ page }) => {
  await syntheticToTasks(page);
  await page.getByRole('group', { name: 'Dots' }).getByRole('button', { name: '6' }).click();
  await expect(button(page, 'Half a lap')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Large')).toHaveAttribute('aria-pressed', 'true');
  // 641 is what a browser's own bars leave of the same screen.
  for (const height of [768, 641]) {
    await page.setViewportSize({ ...LAPTOP, height });
    await button(page, 'Start the task').click();
    await inTask(page);
    await button(page, 'Show scores').click();
    const seen = await page.evaluate(() => {
      const box = (e: Element) => {
        const { left, top, right, bottom } = e.getBoundingClientRect();
        return { left, top, right, bottom };
      };
      const { scrollHeight, scrollWidth } = document.documentElement;
      return {
        scrolls: scrollHeight > innerHeight || scrollWidth > innerWidth,
        orbits: [...document.querySelectorAll('.orbit')].map(box),
        others: ['.top-bar', '.bottom-bar', '.score-panel'].map((s) => box(document.querySelector(s)!)),
        parts: ['.indicator', '.task-line', '.status', '.about'].map((s) => box(document.querySelector(s)!)),
        window: { width: innerWidth, height: innerHeight },
      };
    });
    expect(seen.scrolls).toBe(false);
    expect(seen.orbits).toHaveLength(6);
    for (const { left, right } of seen.orbits) expect(right - left).toBe(264);
    const all = [...seen.orbits, ...seen.others];
    for (const [i, a] of all.entries()) {
      expect(a.left >= 0 && a.top >= 0 && a.right <= seen.window.width && a.bottom <= seen.window.height).toBe(true);
      for (const b of all.slice(i + 1)) {
        const apart = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
        expect(apart, `${JSON.stringify(a)} and ${JSON.stringify(b)}`).toBe(true);
      }
    }
    for (const part of seen.parts) {
      expect(seen.others.slice(0, 2).some((bar) => part.top >= bar.top && part.bottom <= bar.bottom)).toBe(true);
    }
    await page.keyboard.press('Escape');
    await button(page, 'Next task').click();
  }
});

/**
 * Tabs from the top of the page until the control has the focus. Going on from the last control instead could leave the
 * page: in a Firefox with a window, Tab then goes into the browser's own bar and may not come back.
 */
async function tabTo(page: Page, control: Locator, name: string | RegExp) {
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
  });
  for (let presses = 0; presses < 60; presses++) {
    await page.keyboard.press('Tab');
    if (await control.evaluate((e) => e === document.activeElement)) return;
  }
  throw new Error(`Tab never reached ${name}`);
}

async function byKeyboard(page: Page, name: string | RegExp, role: 'button' | 'link' = 'button') {
  const control = page.getByRole(role, { name, exact: typeof name === 'string' }).first();
  await expect(control).toBeEnabled({ timeout: 15_000 });
  await tabTo(page, control, name);
  await page.keyboard.press('Enter');
}

test('every control can be reached with Tab and works with Enter', async ({ page }) => {
  await page.goto(SYNTHETIC);
  await byKeyboard(page, 'Start with the synthetic signal');
  await byKeyboard(page, 'Pause');
  await byKeyboard(page, 'Resume');
  await byKeyboard(page, 'Go on to measuring');
  await byKeyboard(page, /Position$/);
  await byKeyboard(page, /Measure$/);
  await byKeyboard(page, 'Start measuring');
  await byKeyboard(page, 'Go on to the tasks');
  // Every open choice on the step, one after another.
  const names = await page.locator('.choice button:enabled').allTextContents();
  expect(names.length).toBeGreaterThan(15);
  for (const [group, name] of [['Task', 'Look without following'], ['Dots', '2'], ['Dots', '6'], ['Dots', '4'], ['Ring', 'Around the label'], ['Window of readings', 'Half a lap'], ['Light in the room', 'Poor']]) {
    const choice = page.getByRole('group', { name: group, exact: true }).getByRole('button', { name, exact: true });
    await tabTo(page, choice, `${group}: ${name}`);
    await page.keyboard.press('Enter');
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
  }
  await byKeyboard(page, 'Start the task');
  await expect(page.locator('.orbit')).toHaveCount(4);
  await byKeyboard(page, 'Lights');
  await expect(page.locator('.task-line')).toContainText('Pressed by hand, so not counted');
  await expect(page.locator('footer [role=status]')).toHaveText('Pressed by hand, so not counted.');
  await byKeyboard(page, 'Show scores');
  await expect(page.getByRole('heading', { name: '0 accidental presses in 4 seconds' })).toBeVisible({ timeout: 15_000 });
  await byKeyboard(page, '5');
  await expect(button(page, '5')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Note on light and glasses')).toBeFocused();
  await byKeyboard(page, 'Privacy', 'link');
  await expect(page.getByText('logs the IP address of every visitor')).toBeVisible();
  await expect(page.getByText('every page at venkat-ncb.github.io')).toBeVisible();
  await byKeyboard(page, 'Credits', 'link');
  await expect(page.getByRole('heading', { name: 'Eye model' })).toBeVisible();
  await byKeyboard(page, 'Back to the test page', 'link');
  await byKeyboard(page, 'Next task');
  await expect(page.getByRole('heading', { name: 'Choose a task' })).toBeVisible();
});

for (const [mode, words] of [
  ['refused', 'The camera is not allowed yet'],
  ['none', 'No camera was found'],
  ['busy', 'Close the other program and try again.'],
] as const) {
  test(`a camera that is ${mode} says what to do and offers another try`, async ({ page }) => {
    await withFaceCamera(page, mode);
    await page.goto('');
    await button(page, 'Start with my camera').click();
    await expect(page.getByRole('alert')).toContainText(words);
    await expect(button(page, 'Try again')).toBeEnabled();
  });
}

test('an unanswered camera question waits, then says what to try', async ({ page }) => {
  await withFaceCamera(page, 'silent');
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await expect(page.getByText('Waiting for your answer to the camera question')).toBeVisible();
  await expect(page.getByText('If no question appeared, open this page in your browser.')).toBeVisible({ timeout: 8000 });
  await expect(button(page, 'Copy the link')).toBeVisible();
});

test('a browser with no camera feature is told so at once', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'mediaDevices', { value: undefined }));
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await expect(page.getByRole('alert')).toContainText('Open in your browser');
  await expect(button(page, 'Copy the link')).toBeVisible();
});

test('the licence texts and the notices are part of the site', async ({ page }) => {
  await page.goto('#credits');
  const links = await page.locator('a[href*="/licences/"]').evaluateAll((all) => all.map((a) => (a as HTMLAnchorElement).href));
  expect(links).toHaveLength(4);
  const texts = await page.evaluate((links) => Promise.all(links.map(async (l) => (await fetch(l)).text())), links);
  for (const [i, words] of ['Apache License', 'Note added by Orbit', 'MIT License', 'SIL Open Font License'].entries()) {
    expect(texts[i]).toContain(words);
  }
  expect(texts[1]).not.toContain('send metrics');
  for (const link of await page.locator('a[target="_blank"]').all()) await expect(link).toHaveAttribute('rel', 'noreferrer');
});
