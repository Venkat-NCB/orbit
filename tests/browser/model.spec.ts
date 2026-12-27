import { expect, type Page, type Route } from '@playwright/test';
import { WEBGL2 } from '../../scripts/test-summary.mjs';
import { needsEyeModel, needsModelInWorker, passFeatureCheck, PHOTO, test, webgl2Here, withFaceCamera } from './support.ts';

const HARNESS = 'tests/browser/harness.html';
const WORKER_SCRIPT = /\/assets\/eyeWorker-[^/]*\.js$/;
const FILES_TOTAL = 322082 + 11153641 + 3758596;

/** Opens the harness and records requests, worker starts and policy violations. */
async function open(page: Page) {
  const seen = { requests: [] as string[], workers: 0, violations: [] as string[] };
  page.on('request', (r) => seen.requests.push(r.url()));
  page.on('worker', () => (seen.workers += 1));
  page.on('console', (m) => {
    if (/Content.Security.Policy/i.test(m.text())) seen.violations.push(m.text());
  });
  await page.goto(HARNESS);
  return seen;
}

test('notes what WebGL 2 this browser has', async ({ context, browser, browserName }) => {
  const has = await webgl2Here(context);
  const word = (yes: boolean) => (yes ? 'yes' : 'no');
  const description = `version ${browser.version()}: page ${word(has.page)}, plain worker ${word(has.worker)}`;
  test.info().annotations.push({ type: WEBGL2, description });
  // Where it is known to be there, losing it would turn the model tests into "not run" with nobody told.
  const known = browserName === 'chromium' || (browserName === 'firefox' && process.env.ORBIT_FIREFOX_WINDOW === '1');
  if (known) expect(has).toEqual({ page: true, worker: true });
});

test('finds one face in the worker, and contacts nothing outside Orbit', async ({ page, baseURL, context, browserName }) => {
  await needsModelInWorker(context, browserName);
  const seen = await open(page);
  const result = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { model, statuses, faces, untilReady } = watchModel();
    const picture = await facePicture(photo);
    await untilReady(picture);
    const found = await faces(picture);
    return { statuses, counts: found.map((f) => f.points.length), bytes: model.bytesDownloaded() };
  }, PHOTO);

  expect(result.counts).toEqual([478]);
  expect(result.statuses.at(-1)).toEqual({ kind: 'ready', path: 'worker' });
  expect(page.workers()).toHaveLength(1);

  const shares = result.statuses.flatMap((s) => (s.kind === 'loading' ? [s.share] : []));
  expect(shares).toHaveLength(result.statuses.length - 1);
  expect(shares[0]).toBe(0);
  expect(shares.at(-1)).toBe(1);
  expect(shares).toEqual([...shares].sort((a, b) => a - b));
  expect(result.bytes.stored).toBe(FILES_TOTAL);
  expect(result.bytes.transferred).toBeGreaterThan(0);

  expect(seen.requests.filter((url) => !url.startsWith(baseURL!))).toEqual([]);
  expect(seen.violations).toEqual([]);
});

test('the running worker refuses other addresses', async ({ page, context, browserName }) => {
  await needsModelInWorker(context, browserName);
  await open(page);
  await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    await watchModel().untilReady(await facePicture(photo));
  }, PHOTO);
  const result = await page.workers()[0].evaluate(async (own) => {
    // A reserved name that leads nowhere, in case the guard is ever missing.
    const outside = 'https://outside.invalid/x';
    const scope = self as unknown as { importScripts(url: string): void };
    const calls: Record<string, () => unknown> = {
      fetch: () => fetch(outside),
      XMLHttpRequest: () => new XMLHttpRequest().open('GET', outside),
      WebSocket: () => new WebSocket('wss://outside.invalid/x'),
      EventSource: () => new EventSource(outside),
      importScripts: () => scope.importScripts(outside),
    };
    const said: Record<string, string> = {};
    for (const [name, call] of Object.entries(calls)) {
      try {
        await call();
        said[name] = 'allowed';
      } catch (error) {
        said[name] = (error as Error).message;
      }
    }
    return { said, own: (await fetch(own)).status };
  }, '/orbit/favicon.svg');
  const blocked = 'Orbit blocked a request to another address';
  expect(result).toEqual({
    said: { fetch: blocked, XMLHttpRequest: blocked, WebSocket: blocked, EventSource: blocked, importScripts: blocked },
    own: 200,
  });
});

test('finds one face on the main page when the worker keeps failing', async ({ page, baseURL, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await page.route(WORKER_SCRIPT, (route) => route.abort());
  const seen = await open(page);
  let workerRequests = 0;
  page.on('request', (r) => (workerRequests += WORKER_SCRIPT.test(r.url()) ? 1 : 0));
  const result = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const run = async () => {
      const { model, statuses, faces, untilReady } = watchModel();
      const picture = await facePicture(photo);
      await untilReady(picture);
      const counts = (await faces(picture)).map((f) => f.points.length);
      model.stop();
      return { counts, statuses: statuses.filter((s) => s.kind !== 'loading') };
    };
    return [await run(), await run()];
  }, PHOTO);

  for (const { counts, statuses } of result) {
    expect(counts).toEqual([478]);
    expect(statuses).toEqual([
      { kind: 'restarting' },
      { kind: 'restarting' },
      { kind: 'restarting' },
      { kind: 'ready', path: 'main page' },
    ]);
  }
  expect(workerRequests).toBe(6);
  expect(page.workers()).toHaveLength(0);
  expect(seen.requests.filter((url) => !url.startsWith(baseURL!))).toEqual([]);
  expect(seen.violations).toEqual([]);
});

/** Takes WebGL 2 away from a worker, as in older versions of Safari. */
async function withoutWebgl2(route: Route) {
  const real = await route.fetch();
  await route.fulfill({ response: real, body: `OffscreenCanvas.prototype.getContext = () => null;\n${await real.text()}` });
}

test('a worker without WebGL 2 sends the model to the main page at once', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await page.route(WORKER_SCRIPT, withoutWebgl2);
  const seen = await open(page);
  const result = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { statuses, faces, untilReady } = watchModel();
    const picture = await facePicture(photo);
    await untilReady(picture);
    return { found: (await faces(picture)).length, statuses: statuses.filter((s) => s.kind !== 'loading') };
  }, PHOTO);
  expect(result).toEqual({ found: 1, statuses: [{ kind: 'restarting' }, { kind: 'ready', path: 'main page' }] });
  expect(seen.workers).toBe(1);
  // The model's code came once, for the page.
  expect(seen.requests.filter((url) => /\/faceModel-/.test(url))).toHaveLength(1);
  await expect.poll(() => page.workers().length).toBe(0);
});

/** Replaces the first worker with one that passes the self-test and then does `next` at each later frame. */
async function firstWorker(page: Page, { next, afterSelfTest = '' }: { next: string; afterSelfTest?: string }) {
  let starts = 0;
  await page.route(WORKER_SCRIPT, (route) => {
    starts += 1;
    if (starts > 1) return route.continue();
    return route.fulfill({
      contentType: 'text/javascript',
      body: `let frames = 0;
        onmessage = ({ data }) => {
          if (data.kind === 'load') return postMessage({ kind: 'loaded' });
          frames += 1;
          if (frames > 5) { ${next} }
          else postMessage({ kind: 'faces', faces: [] });
          if (frames === 5) { ${afterSelfTest} }
        };`,
    });
  });
}

const RESTARTED = [{ kind: 'ready', path: 'worker' }, { kind: 'restarting' }, { kind: 'ready', path: 'worker' }];

for (const [what, next] of [
  ['breaks', 'throw new Error("stand-in failure");'],
  ['stops answering', ''],
]) {
  test(`starts a fresh worker when the running one ${what}`, async ({ page, context, browserName }) => {
    await needsModelInWorker(context, browserName);
    await firstWorker(page, { next });
    await open(page);
    const result = await page.evaluate(async (photo) => {
      const { watchModel, facePicture } = window.orbit;
      const { statuses, faces, untilReady } = watchModel({ frameMs: 1000 });
      const picture = await facePicture(photo);
      await untilReady(picture);
      const found = await faces(picture);
      await untilReady(picture);
      return { found: found.length, statuses: statuses.filter((s) => s.kind !== 'loading') };
    }, PHOTO);
    expect(result).toEqual({ found: 1, statuses: RESTARTED });
    expect(page.workers()).toHaveLength(1);
  });
}

test('tries another worker when one after a good one gets no WebGL 2', async ({ page, context, browserName }) => {
  await needsModelInWorker(context, browserName);
  await firstWorker(page, { next: 'throw new Error("stand-in failure");' });
  let starts = 0;
  await page.route(WORKER_SCRIPT, (route) => {
    starts += 1;
    return starts === 2 ? withoutWebgl2(route) : route.fallback();
  });
  await open(page);
  const statuses = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { statuses, faces, untilReady } = watchModel();
    const picture = await facePicture(photo);
    await untilReady(picture);
    await faces(picture);
    await untilReady(picture);
    return statuses.filter((s) => s.kind !== 'loading');
  }, PHOTO);
  expect(statuses).toEqual([
    { kind: 'ready', path: 'worker' },
    { kind: 'restarting' },
    { kind: 'restarting' },
    { kind: 'ready', path: 'worker' },
  ]);
});

test('the check for WebGL 2 gives its own context back', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await page.addInitScript(() => {
    const real = OffscreenCanvas.prototype.getContext as (this: OffscreenCanvas, ...args: unknown[]) => unknown;
    const contexts: WebGL2RenderingContext[] = [];
    Object.assign(window, { contexts });
    OffscreenCanvas.prototype.getContext = function (this: OffscreenCanvas, ...args: unknown[]) {
      const context = real.apply(this, args);
      if (args[0] === 'webgl2') contexts.push(context as WebGL2RenderingContext);
      return context;
    } as typeof OffscreenCanvas.prototype.getContext;
  });
  await open(page);
  const lost = await page.evaluate(async () => {
    window.orbit.watchModel().model.stop();
    // The browser tells of the loss a moment later.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return (window as unknown as { contexts: WebGL2RenderingContext[] }).contexts.map((c) => c.isContextLost());
  });
  expect(lost).toEqual([true]);
});

test('starts a fresh worker when the running one breaks between frames', async ({ page, context, browserName }) => {
  await needsModelInWorker(context, browserName);
  await firstWorker(page, {
    next: '',
    afterSelfTest: 'setTimeout(() => { throw new Error("stand-in failure"); }, 300);',
  });
  await open(page);
  const statuses = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { statuses, untilReady } = watchModel();
    const picture = await facePicture(photo);
    await untilReady(picture);
    // No frame is offered here, so only the worker's own error can bring the restart.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const quiet = statuses.at(-1);
    await untilReady(picture);
    return { quiet, all: statuses.filter((s) => s.kind !== 'loading') };
  }, PHOTO);
  expect(statuses).toEqual({ quiet: { kind: 'restarting' }, all: RESTARTED });
});

test('does not count time in a hidden tab against a frame', async ({ page }) => {
  await passFeatureCheck(page);
  await firstWorker(page, { next: '' });
  await open(page);
  const result = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { model, statuses, untilReady } = watchModel({ frameMs: 500 });
    const picture = await facePicture(photo);
    await untilReady(picture);
    const show = (hidden: boolean) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const pending = model.read(await createImageBitmap(picture), 1e6);
    show(true);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const whileHidden = statuses.at(-1)!.kind;
    show(false);
    return { whileHidden, answer: await pending, after: statuses.at(-1)!.kind };
  }, PHOTO);
  expect(result).toEqual({ whileHidden: 'ready', answer: null, after: 'restarting' });
});

for (const [what, breakIt] of [
  ['no worker can be made', () => {
    window.Worker = class { constructor() { throw new Error('stand-in failure'); } } as unknown as typeof Worker;
  }],
  ['a worker cannot be sent the model', () => {
    Worker.prototype.postMessage = () => { throw new Error('stand-in failure'); };
  }],
] as const) {
  test(`moves to the main page when ${what}`, async ({ page, context, browserName }) => {
    await needsEyeModel(context, browserName);
    await page.addInitScript(breakIt);
    await open(page);
    const statuses = await page.evaluate(async (photo) => {
      const { watchModel, facePicture } = window.orbit;
      const { statuses, untilReady } = watchModel();
      await untilReady(await facePicture(photo));
      return statuses.filter((s) => s.kind !== 'loading');
    }, PHOTO);
    expect(statuses).toEqual([
      { kind: 'restarting' },
      { kind: 'restarting' },
      { kind: 'restarting' },
      { kind: 'ready', path: 'main page' },
    ]);
    await expect.poll(() => page.workers().length).toBe(0);
  });
}

test('answers null for the frame whose failure also stops a restart', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await firstWorker(page, { next: 'throw new Error("stand-in failure");' });
  await open(page);
  const result = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { model, statuses, untilReady } = watchModel();
    const picture = await facePicture(photo);
    await untilReady(picture);
    window.Worker = class { constructor() { throw new Error('stand-in failure'); } } as unknown as typeof Worker;
    const answer = await model.read(await createImageBitmap(picture), 1e6).catch(() => 'rejected');
    // The harness counts its own time from zero, so later frames are offered here.
    for (let t = 1e6 + 1; statuses.at(-1)!.kind !== 'ready'; t++) {
      await model.read(await createImageBitmap(picture), t);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return { answer, last: statuses.at(-1) };
  }, PHOTO);
  expect(result).toEqual({ answer: null, last: { kind: 'ready', path: 'main page' } });
});

test('moves to the main page at once when the self-test takes too long', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await page.route(WORKER_SCRIPT, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: 'onmessage = () => {};' }),
  );
  const seen = await open(page);
  const statuses = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { statuses, untilReady } = watchModel({ selfTestMs: 8000 });
    await untilReady(await facePicture(photo));
    return statuses.filter((s) => s.kind !== 'loading');
  }, PHOTO);
  expect(statuses).toEqual([{ kind: 'restarting' }, { kind: 'ready', path: 'main page' }]);
  expect(seen.workers).toBe(1);
  expect(page.workers()).toHaveLength(0);
});

test('moves to the main page once when told to, and answers null for the frame in hand', async ({ page, context, browserName }) => {
  await needsModelInWorker(context, browserName);
  await open(page);
  const result = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { model, statuses, untilReady } = watchModel();
    const picture = await facePicture(photo);
    await untilReady(picture);
    const inHand = model.read(await createImageBitmap(picture), 1e4);
    model.moveToMainPage();
    const answer = await inHand;
    for (let t = 1e4 + 1; statuses.at(-1)!.kind !== 'ready'; t++) {
      await model.read(await createImageBitmap(picture), t);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    model.moveToMainPage();
    return { answer, statuses: statuses.filter((s) => s.kind !== 'loading') };
  }, PHOTO);
  expect(result).toEqual({
    answer: null,
    statuses: [{ kind: 'ready', path: 'worker' }, { kind: 'restarting' }, { kind: 'ready', path: 'main page' }],
  });
  await expect.poll(() => page.workers().length).toBe(0);
});

test('reads one frame at a time and drops a repeated time stamp', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await open(page);
  const result = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { model, statuses, untilReady } = watchModel();
    const picture = await facePicture(photo);
    await untilReady(picture);
    const frame = () => createImageBitmap(picture);
    const [one, two, three, four] = [await frame(), await frame(), await frame(), await frame()];
    const first = model.read(one, 1e6);
    const whileBusy = await model.read(two, 1e6 + 1);
    const counts = [(await first)?.length, whileBusy];
    const repeated = await model.read(three, 1e6);
    const later = (await model.read(four, 1e6 + 2))?.length;
    return { counts, repeated, later, last: statuses.at(-1)!.kind, closed: [two.width, three.width] };
  }, PHOTO);
  expect(result).toEqual({ counts: [1, null], repeated: null, later: 1, last: 'ready', closed: [0, 0] });
});

for (const path of ['worker', 'main page'] as const) {
  test(`closes a picture that the model on the ${path} was given but could not read`, async ({ page, context, browserName }) => {
    await (path === 'worker' ? needsModelInWorker : needsEyeModel)(context, browserName);
    await open(page);
    const result = await page.evaluate(async ({ photo, path }) => {
      const { watchModel, facePicture } = window.orbit;
      const { model, statuses, untilReady } = watchModel();
      const picture = await facePicture(photo);
      await untilReady(picture);
      if (path === 'main page') {
        model.moveToMainPage();
        await untilReady(picture);
      }
      const read = await createImageBitmap(picture);
      const answered = (await model.read(read, 1e6))?.length;
      const unread = await createImageBitmap(picture);
      Worker.prototype.postMessage = () => { throw new Error('stand-in failure'); };
      if (path === 'main page') model.stop();
      const answer = await model.read(unread, 1e6 + 1);
      model.stop();
      return { path: statuses.findLast((s) => s.kind === 'ready')!.path, answered, answer, widths: [read.width, unread.width] };
    }, { photo: PHOTO, path });
    expect(result).toEqual({ path, answered: 1, answer: null, widths: [0, 0] });
  });
}

test("follows a 2 pixel step in one result, so the library's smoothing is off", async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await open(page);
  const steps = await page.evaluate(async (photo) => {
    const { watchModel, facePicture, shifted, FRAME } = window.orbit;
    const { faces } = watchModel();
    const picture = await facePicture(photo);
    const iris = async (p: OffscreenCanvas) => {
      const { x, y } = (await faces(p))[0].points[468];
      return { x: x * FRAME.width, y: y * FRAME.height };
    };
    const steps = [];
    for (const [dx, dy] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
      let before = await iris(picture);
      for (let i = 0; i < 5; i++) before = await iris(picture);
      const moved = shifted(picture, dx, dy);
      const along = (p: { x: number; y: number }) => ((p.x - before.x) * dx + (p.y - before.y) * dy) / 2;
      const next = along(await iris(moved));
      let settled = next;
      for (let i = 0; i < 10; i++) settled = along(await iris(moved));
      steps.push({ next, settled });
    }
    return steps;
  }, PHOTO);
  for (const { next, settled } of steps) {
    expect(next).toBeGreaterThanOrEqual(1.6);
    expect(Math.abs(settled - next)).toBeLessThan(0.05);
  }
});

test('gives eyes and head the right signs, and flips them in a mirror', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await open(page);
  const r = await page.evaluate(async (photo) => {
    const { watchModel, facePicture, mirrored, pushed, FRAME } = window.orbit;
    const { faces, reading } = watchModel();
    const straight = await facePicture(photo);
    const face = (await faces(straight))[0];
    const at = (i: number) => ({ x: face.points[i].x * FRAME.width, y: face.points[i].y * FRAME.height });
    const eyeWidth = Math.hypot(at(33).x - at(133).x, at(33).y - at(133).y);
    const lookBy = (dx: number, dy: number) =>
      [at(468), at(473)].reduce((p, iris) => pushed(p, iris, eyeWidth / 2, dx * eyeWidth, dy * eyeWidth), straight);
    const NOSE_TIP = 1;
    const nose = (dx: number, dy: number) =>
      pushed(straight, at(NOSE_TIP), eyeWidth * 1.5, dx * eyeWidth, dy * eyeWidth);

    const both = async (p: OffscreenCanvas) => ({ plain: await reading(p), mirror: await reading(mirrored(p)) });
    return {
      straight: await both(straight),
      toPictureLeft: await both(lookBy(-0.12, 0)),
      toPictureRight: await both(lookBy(0.12, 0)),
      down: await reading(lookBy(0, 0.08)),
      up: await reading(lookBy(0, -0.08)),
      noseToPictureRight: await both(nose(0.3, 0)),
      noseToPictureLeft: await both(nose(-0.3, 0)),
      noseDown: await reading(nose(0, 0.3)),
      noseUp: await reading(nose(0, -0.3)),
    };
  }, PHOTO);

  // The unmirrored picture's left is the visitor's right, and so the screen's right.
  const { toPictureLeft: right, toPictureRight: left } = r;
  expect(right.plain.x - left.plain.x).toBeGreaterThan(0.05);
  expect(right.plain.look!.x - left.plain.look!.x).toBeGreaterThan(0.1);
  expect(right.mirror.x - left.mirror.x).toBeLessThan(-0.05);
  expect(right.mirror.look!.x - left.mirror.look!.x).toBeLessThan(-0.1);

  expect(r.down.y).toBeGreaterThan(r.up.y);
  expect(r.down.look!.y).toBeGreaterThan(r.up.look!.y);

  // Yaw is positive as the face turns to the picture's right, and pitch as it tips down.
  expect(r.straight.plain.head.yaw * r.straight.mirror.head.yaw).toBeLessThan(0);
  expect(r.noseToPictureRight.plain.head.yaw).toBeGreaterThan(0);
  expect(r.noseToPictureRight.mirror.head.yaw).toBeLessThan(0);
  expect(r.noseToPictureLeft.plain.head.yaw).toBeLessThan(0);
  expect(r.noseToPictureLeft.mirror.head.yaw).toBeGreaterThan(0);
  expect(r.noseDown.head.pitch).toBeGreaterThan(r.noseUp.head.pitch);
});

test('reads the stand-in camera', async ({ page, context, browserName }) => {
  await needsEyeModel(context, browserName);
  await withFaceCamera(page);
  await open(page);
  const reading = await page.evaluate(async () => {
    const { watchModel, toReading, FRAME } = window.orbit;
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: true });
    await video.play();
    return toReading(await watchModel().faces(video), 0, FRAME, null);
  });
  expect(reading).toMatchObject({ usable: true, faces: 1 });
});

test.describe('stopping', () => {
  const noWorkerStays = async (page: Page) => {
    await expect.poll(() => page.workers().length).toBe(0);
    await page.waitForTimeout(1500);
    expect(page.workers()).toHaveLength(0);
  };

  test('during the download starts no worker and says nothing more', async ({ page }) => {
    await passFeatureCheck(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/*.task', async (route) => {
      await held;
      // The page may have cancelled the request by now.
      await route.continue().catch(() => {});
    });
    const seen = await open(page);
    const asked = page.waitForRequest('**/*.task');
    await page.evaluate(() => {
      const { model, statuses } = window.orbit.watchModel();
      Object.assign(window, { watched: { model, statuses } });
    });
    await asked;
    const watched = (stop: boolean) =>
      page.evaluate((stop) => {
        const { model, statuses } = (window as unknown as { watched: ReturnType<typeof window.orbit.watchModel> }).watched;
        if (stop) model.stop();
        return statuses;
      }, stop);
    const before = await watched(true);
    expect(before.every((s) => s.kind === 'loading' && s.share < 1)).toBe(true);
    release();
    await noWorkerStays(page);
    expect(await watched(false)).toEqual(before);
    expect(seen.workers).toBe(0);
  });

  test('with a frame in flight answers null and ends the worker', async ({ page }) => {
    await passFeatureCheck(page);
    await firstWorker(page, { next: '' });
    const seen = await open(page);
    const result = await page.evaluate(async (photo) => {
      const { watchModel, facePicture } = window.orbit;
      const { model, statuses, untilReady } = watchModel({ frameMs: 500 });
      const picture = await facePicture(photo);
      await untilReady(picture);
      const pending = model.read(await createImageBitmap(picture), 1e6);
      model.stop();
      const answer = await pending;
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return { answer, last: statuses.at(-1) };
    }, PHOTO);
    expect(result).toEqual({ answer: null, last: { kind: 'ready', path: 'worker' } });
    await noWorkerStays(page);
    expect(seen.workers).toBe(1);
  });

  test('while the worker loads the model ends the worker', async ({ page, context, browserName }) => {
    await needsModelInWorker(context, browserName);
    const seen = await open(page);
    const started = page.waitForEvent('worker');
    const stopping = page.evaluate(async () => {
      const { model } = window.orbit.watchModel();
      Object.assign(window, { stopModel: () => model.stop() });
    });
    await started;
    await stopping;
    await page.evaluate(() => (window as unknown as { stopModel(): void }).stopModel());
    await noWorkerStays(page);
    expect(seen.workers).toBe(1);
  });

  test('while the main page loads the model says nothing more, and runs none of it', async ({ page }) => {
    await passFeatureCheck(page);
    await page.route(WORKER_SCRIPT, withoutWebgl2);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/assets/faceModel-*.js', async (route) => {
      await held;
      await route.continue();
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await open(page);
    const asked = page.waitForRequest('**/assets/faceModel-*.js');
    await page.evaluate(() => {
      const { model, statuses } = window.orbit.watchModel();
      Object.assign(window, { watched: { model, statuses } });
    });
    await asked;
    const statuses = (stop: boolean) =>
      page.evaluate((stop) => {
        const { model, statuses } = (window as unknown as { watched: ReturnType<typeof window.orbit.watchModel> }).watched;
        if (stop) model.stop();
        return statuses.filter((s) => s.kind !== 'loading');
      }, stop);
    expect(await statuses(true)).toEqual([{ kind: 'restarting' }]);
    release();
    await noWorkerStays(page);
    expect(await statuses(false)).toEqual([{ kind: 'restarting' }]);
    // This is set just before the model is made.
    expect(await page.evaluate(() => 'Module' in window)).toBe(false);
    expect(errors).toEqual([]);
  });

  test('from inside the restarting status starts no other worker', async ({ page }) => {
    await passFeatureCheck(page);
    await page.route(WORKER_SCRIPT, (route) =>
      route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("stand-in failure");' }),
    );
    const seen = await open(page);
    const statuses = await page.evaluate(async () => {
      const { statuses } = window.orbit.watchModel(undefined, (s, model) => {
        if (s.kind === 'restarting') model.stop();
      });
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return statuses.filter((s) => s.kind !== 'loading');
    });
    expect(statuses).toEqual([{ kind: 'restarting' }]);
    await noWorkerStays(page);
    expect(seen.workers).toBe(1);
  });
});

test.describe('failures', () => {
  const failure = (page: Page) =>
    page.evaluate(async () => {
      const { statuses } = window.orbit.watchModel();
      while (statuses.at(-1)?.kind !== 'failed') await new Promise((resolve) => setTimeout(resolve, 20));
      return statuses.at(-1);
    });

  test('a missing file gives download', async ({ page }) => {
    await passFeatureCheck(page);
    await page.route('**/*.task', (route) => route.fulfill({ status: 404 }));
    const seen = await open(page);
    expect(await failure(page)).toEqual({ kind: 'failed', reason: 'download' });
    expect(seen.workers).toBe(0);
  });

  test('a cut-off file gives download', async ({ page }) => {
    await passFeatureCheck(page);
    await page.route('**/*.task', (route) => route.fulfill({ body: 'short' }));
    await open(page);
    expect(await failure(page)).toEqual({ kind: 'failed', reason: 'download' });
  });

  for (const [reason, take] of [
    ['no-webgl2', () => (OffscreenCanvas.prototype.getContext = () => null)],
    ['no-simd', () => (WebAssembly.validate = () => false)],
  ] as const) {
    test(`a browser without it gives ${reason}, before any download`, async ({ page }) => {
      await passFeatureCheck(page);
      await page.addInitScript(take);
      const seen = await open(page);
      expect(await failure(page)).toEqual({ kind: 'failed', reason });
      expect(seen.requests.filter((url) => /mediapipe|models/.test(url))).toEqual([]);
    });
  }

  test('a model that breaks on both paths gives error', async ({ page }) => {
    await passFeatureCheck(page);
    await page.route(WORKER_SCRIPT, (route) => route.abort());
    await page.route('**/assets/faceModel-*.js', (route) => route.abort());
    await open(page);
    expect(await failure(page)).toEqual({ kind: 'failed', reason: 'error' });
  });
});
