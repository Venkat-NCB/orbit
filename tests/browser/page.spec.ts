import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { parseRaw } from '../../src/lab/csv.ts';
import { withFaceCamera } from './support.ts';

const LAPTOP = { width: 1366, height: 768 };
test.use({ baseURL: 'http://localhost:4175/orbit/', viewport: LAPTOP });

const SYNTHETIC = '?input=synthetic&fast=1';
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });

/** As in model.spec.ts: an engine without WebGL 2 on this machine cannot run the eye model. */
async function needsEyeModel(page: Page, browserName: string) {
  if (browserName === 'chromium') return;
  const webgl2 = await page.evaluate(
    () => typeof OffscreenCanvas !== 'undefined' && !!new OffscreenCanvas(1, 1).getContext('webgl2'),
  );
  test.skip(!webgl2, 'not run: no WebGL 2');
}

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
  await button(page, 'Go on to measuring').click({ timeout: 30_000 });
  await button(page, 'Start measuring').click();
  await button(page, 'Go on to the tasks').click({ timeout: 20_000 });
}

const inTask = (page: Page) => expect(page.getByText('Now press:')).toBeVisible();
const status = (page: Page) => page.locator('.status');

async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

async function saved(page: Page, name: string): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  expect(download.suggestedFilename()).toContain('synthetic');
  return readFileSync(await download.path(), 'utf8');
}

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
  await button(page, '4').click();
  await page.getByLabel('Note on light and glasses').fill('=1+1, "thin" glasses');

  const csv = (await saved(page, 'Export CSV')).trimEnd().split('\r\n');
  expect(csv).toHaveLength(11);
  const source = csv[0].split(',').indexOf('input source');
  for (const line of csv.slice(1)) {
    expect(line.split(',')[source]).toBe('synthetic');
    expect(line).toContain(`"'=1+1, ""thin"" glasses"`);
  }
  const raw = parseRaw(await saved(page, 'Export raw eye numbers'));
  expect(raw.map(({ info }) => [info.source, info.path, info.comfort])).toEqual([['synthetic', 'none', 4]]);
  expect(await nothingKept(page)).toEqual(NOTHING);
});

test('eyes that do not move fail the measurement in plain words, with no broken number', async ({ page, browserName }) => {
  await needsEyeModel(page, browserName);
  await withFaceCamera(page);
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await expect(page.getByText('One face in view')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^Downloaded \d+\.\d MB \(15\.2 MB unpacked\)$/)).toBeVisible();
  await expect(page.locator('.indicator')).toHaveText('Camera on');

  // The one video lies over its frame, mirrored, and still plays.
  const video = page.locator('video');
  await expect(video).toHaveCount(1);
  await expect(video).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
  expect(await video.boundingBox()).toEqual(await page.locator('.camera-frame').boundingBox());
  await video.evaluate((v) => Object.assign(window, { first: v }));

  await button(page, 'Go on to measuring').click();
  expect((await video.boundingBox())!.width).toBe(1);
  await button(page, 'Start measuring').click();
  await expect(page.getByRole('alert')).toContainText('Your eyes were not travelling with the dot', { timeout: 20_000 });
  await expect(button(page, 'Measure again')).toBeEnabled();
  await expect(page.locator('body')).not.toContainText(/NaN|Infinity|undefined/);
  expect(await video.evaluate((v) => v === (window as unknown as { first: Element }).first && !(v as HTMLVideoElement).paused)).toBe(true);
});

test('real library, synthetic picture: a lost camera interrupts the task, and is not a miss', async ({ page, browserName }) => {
  await needsEyeModel(page, browserName);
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

test('Stop camera ends every track and the worker, and leaves nothing in the browser', async ({ page, browserName }) => {
  await needsEyeModel(page, browserName);
  await withFaceCamera(page);
  await page.goto('');
  await button(page, 'Start with my camera').click();
  await expect(page.getByText('One face in view')).toBeVisible({ timeout: 30_000 });
  expect(page.workers()).toHaveLength(1);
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
  await page.goto('about:blank').catch(() => {});
  expect(asked).toEqual(['beforeunload']);
  await saved(page, 'Export CSV');
  await page.goto('about:blank');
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

/** Tabs from the top of the page until the control has the focus, and presses Enter. */
async function byKeyboard(page: Page, name: string | RegExp, role: 'button' | 'link' = 'button') {
  const control = page.getByRole(role, { name, exact: typeof name === 'string' }).first();
  await expect(control).toBeEnabled({ timeout: 15_000 });
  for (let presses = 0; presses < 60; presses++) {
    if (await control.evaluate((e) => e === document.activeElement)) return page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${name}`);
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
    for (let i = 0; i < 60 && !(await choice.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
  }
  await byKeyboard(page, 'Start the task');
  await expect(page.locator('.orbit')).toHaveCount(4);
  await byKeyboard(page, 'Lights');
  await expect(page.getByText('Pressed by hand, so not counted')).toBeVisible();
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
