import { expect, test, type Page } from '@playwright/test';
import { PHOTO, withFaceCamera } from './support.ts';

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

test.beforeEach(async ({ page, browserName }) => {
  if (browserName === 'chromium') return;
  const webgl2 = await page.evaluate(
    () => typeof OffscreenCanvas !== 'undefined' && !!new OffscreenCanvas(1, 1).getContext('webgl2'),
  );
  test.skip(!webgl2, 'not run: no WebGL 2');
});

test('finds one face in the worker, and contacts nothing outside Orbit', async ({ page, baseURL }) => {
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

test('finds one face on the main page when the worker keeps failing', async ({ page, baseURL }) => {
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

test('starts a fresh worker when the model breaks while running', async ({ page }) => {
  let starts = 0;
  await page.route(WORKER_SCRIPT, (route) => {
    starts += 1;
    if (starts > 1) return route.continue();
    return route.fulfill({
      contentType: 'text/javascript',
      body: `let frames = 0;
        onmessage = ({ data }) => {
          if (data.kind === 'load') postMessage({ kind: 'loaded' });
          else if (++frames <= 5) postMessage({ kind: 'faces', faces: [] });
          else throw new Error('stand-in failure');
        };`,
    });
  });
  await open(page);
  const result = await page.evaluate(async (photo) => {
    const { watchModel, facePicture } = window.orbit;
    const { statuses, faces, untilReady } = watchModel();
    const picture = await facePicture(photo);
    await untilReady(picture);
    const found = await faces(picture);
    await untilReady(picture);
    return { found: found.length, statuses: statuses.filter((s) => s.kind !== 'loading') };
  }, PHOTO);
  expect(result).toEqual({
    found: 1,
    statuses: [{ kind: 'ready', path: 'worker' }, { kind: 'restarting' }, { kind: 'ready', path: 'worker' }],
  });
  expect(page.workers()).toHaveLength(1);
});

test('moves to the main page at once when the self-test takes too long', async ({ page }) => {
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

test('reads one frame at a time and drops a repeated time stamp', async ({ page }) => {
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

test("follows a 2 pixel step in one result, so the library's smoothing is off", async ({ page }) => {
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

test('gives eyes and head the right signs, and flips them in a mirror', async ({ page }) => {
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

test('reads the stand-in camera', async ({ page }) => {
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
    const seen = await open(page);
    const kinds = await page.evaluate(async () => {
      const { model, statuses } = window.orbit.watchModel();
      await new Promise((resolve) => setTimeout(resolve, 20));
      model.stop();
      const before = statuses.length;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return { extra: statuses.length - before, ready: statuses.some((s) => s.kind !== 'loading') };
    });
    expect(kinds).toEqual({ extra: 0, ready: false });
    expect(seen.workers).toBe(0);
    await noWorkerStays(page);
  });

  test('while the worker loads the model ends the worker', async ({ page }) => {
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

  test('during a restart starts no other worker', async ({ page }) => {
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
    expect(seen.workers).toBeLessThanOrEqual(2);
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
    await page.route('**/*.task', (route) => route.fulfill({ status: 404 }));
    const seen = await open(page);
    expect(await failure(page)).toEqual({ kind: 'failed', reason: 'download' });
    expect(seen.workers).toBe(0);
  });

  test('a cut-off file gives download', async ({ page }) => {
    await page.route('**/*.task', (route) => route.fulfill({ body: 'short' }));
    await open(page);
    expect(await failure(page)).toEqual({ kind: 'failed', reason: 'download' });
  });

  for (const [reason, take] of [
    ['no-webgl2', () => (OffscreenCanvas.prototype.getContext = () => null)],
    ['no-simd', () => (WebAssembly.validate = () => false)],
  ] as const) {
    test(`a browser without it gives ${reason}, before any download`, async ({ page }) => {
      await page.addInitScript(take);
      const seen = await open(page);
      expect(await failure(page)).toEqual({ kind: 'failed', reason });
      expect(seen.requests.filter((url) => /mediapipe|models/.test(url))).toEqual([]);
    });
  }

  test('a model that breaks on both paths gives error', async ({ page }) => {
    await page.route(WORKER_SCRIPT, (route) => route.abort());
    await page.route('**/assets/faceModel-*.js', (route) => route.abort());
    await open(page);
    expect(await failure(page)).toEqual({ kind: 'failed', reason: 'error' });
  });
});
