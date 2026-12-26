import { expect, test, type Page } from '@playwright/test';
import { withFaceCamera, type CameraMode } from './support.ts';

const HARNESS = 'tests/browser/harness.html';

async function open(page: Page, mode: CameraMode = 'face') {
  await withFaceCamera(page, mode);
  await page.goto(HARNESS);
}

/** Opens the camera and reports what came back; `'pending'` after half a second. */
function outcome(page: Page) {
  return page.evaluate(async () => {
    const problems: string[] = [];
    const opened = window.orbit.openCamera(() => {}, (p) => problems.push(p));
    const result = await Promise.race([
      opened.then((camera) => (camera ? 'open' : 'null')),
      new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 500)),
    ]);
    return { result, problems };
  });
}

for (const [mode, problem] of [
  ['refused', 'refused'],
  ['none', 'none'],
  ['busy', 'busy'],
] as const) {
  test(`reports ${problem} when the camera is ${mode}`, async ({ page }) => {
    await open(page, mode);
    expect(await outcome(page)).toEqual({ result: 'null', problems: [problem] });
  });
}

test('opens when the camera answers, and stays pending while it does not', async ({ page }) => {
  await open(page);
  expect(await outcome(page)).toEqual({ result: 'open', problems: [] });
  await open(page, 'silent');
  expect(await outcome(page)).toEqual({ result: 'pending', problems: [] });
});

for (const [name, problem] of [
  ['SecurityError', 'refused'],
  ['OverconstrainedError', 'none'],
  ['AbortError', 'busy'],
  ['TypeError', 'busy'],
] as const) {
  test(`reports ${problem} for ${name}`, async ({ page }) => {
    await open(page);
    await page.evaluate((name) => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('stand-in camera', name));
    }, name);
    expect(await outcome(page)).toEqual({ result: 'null', problems: [problem] });
  });
}

test('reports unsupported where the browser has no camera feature', async ({ page }) => {
  await open(page);
  await page.evaluate(() => Object.defineProperty(navigator, 'mediaDevices', { value: undefined }));
  expect(await outcome(page)).toEqual({ result: 'null', problems: ['unsupported'] });
});

test('asks for the front camera at 640 by 480 with no microphone, as ideals', async ({ page }) => {
  await open(page);
  const asked = await page.evaluate(async () => {
    const stand = navigator.mediaDevices.getUserMedia;
    let constraints: MediaStreamConstraints | undefined;
    navigator.mediaDevices.getUserMedia = (c) => ((constraints = c), stand(c));
    (await window.orbit.openCamera(() => {}, () => {}))!.stop();
    return constraints;
  });
  expect(asked).toEqual({
    audio: false,
    video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 480 } },
  });
});

test('keeps one muted inline video in the page at a tiny size', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async () => {
    const first = (await window.orbit.openCamera(() => {}, () => {}))!;
    const { video } = first;
    const box = video.getBoundingClientRect();
    const facts = {
      parent: video.parentElement?.tagName,
      muted: video.muted,
      inline: video.playsInline,
      autoplay: video.autoplay,
      display: getComputedStyle(video).display,
      small: box.width > 0 && box.width <= 2 && box.height > 0 && box.height <= 2,
    };
    first.stop();
    const keptAfterStop = video.isConnected;
    const second = (await window.orbit.openCamera(() => {}, () => {}))!;
    return { ...facts, keptAfterStop, same: second.video === video, videos: document.querySelectorAll('video').length };
  });
  expect(seen).toEqual({
    parent: 'BODY',
    muted: true,
    inline: true,
    autoplay: true,
    display: expect.not.stringMatching('none'),
    small: true,
    keptAfterStop: true,
    same: true,
    videos: 1,
  });
});

test('ends every track on stop, sends no more frames and reports nothing', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async () => {
    const problems: string[] = [];
    let frames = 0;
    const camera = (await window.orbit.openCamera(() => (frames += 1), (p) => problems.push(p)))!;
    while (frames < 2) await new Promise((r) => setTimeout(r, 20));
    const tracks = (camera.video.srcObject as MediaStream).getTracks();
    camera.stop();
    camera.stop();
    const atStop = frames;
    await new Promise((r) => setTimeout(r, 200));
    return {
      states: tracks.map((t) => t.readyState),
      source: camera.video.srcObject,
      after: frames - atStop,
      problems,
    };
  });
  expect(seen).toEqual({ states: ['ended'], source: null, after: 0, problems: [] });
});

test('stops from inside a frame callback', async ({ page }) => {
  await open(page);
  const frames = await page.evaluate(async () => {
    let frames = 0;
    let stop = () => {};
    const camera = (await window.orbit.openCamera(() => ((frames += 1), stop()), () => {}))!;
    stop = camera.stop;
    await new Promise((r) => setTimeout(r, 300));
    return frames;
  });
  expect(frames).toBe(1);
});

test('leaves no live track when stopped while permission is pending', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    let answer = (_: MediaStream) => {};
    navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => (answer = resolve));
    const problems: string[] = [];
    let frames = 0;
    const abort = new AbortController();
    const opened = window.orbit.openCamera(() => (frames += 1), (p) => problems.push(p), abort.signal);
    abort.abort();
    const result = await opened;
    answer(stream);
    await new Promise((r) => setTimeout(r, 100));
    return { result, states: stream.getTracks().map((t) => t.readyState), frames, problems };
  });
  expect(seen).toEqual({ result: null, states: ['ended'], frames: 0, problems: [] });
});

test('reports nothing when a refusal arrives after the abort', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async () => {
    let refuse = () => {};
    navigator.mediaDevices.getUserMedia = () =>
      new Promise((_, reject) => (refuse = () => reject(new DOMException('late', 'NotAllowedError'))));
    const problems: string[] = [];
    const abort = new AbortController();
    const opened = window.orbit.openCamera(() => {}, (p) => problems.push(p), abort.signal);
    abort.abort();
    refuse();
    const result = await opened;
    await new Promise((r) => setTimeout(r, 50));
    return { result, problems };
  });
  expect(seen).toEqual({ result: null, problems: [] });
});

test('does not ask when already aborted', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async () => {
    let asked = 0;
    navigator.mediaDevices.getUserMedia = () => ((asked += 1), new Promise(() => {}));
    const result = await window.orbit.openCamera(() => {}, () => {}, AbortSignal.abort());
    return { result, asked };
  });
  expect(seen).toEqual({ result: null, asked: 0 });
});

test('stops when aborted after opening', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async () => {
    const problems: string[] = [];
    const abort = new AbortController();
    const camera = (await window.orbit.openCamera(() => {}, (p) => problems.push(p), abort.signal))!;
    const tracks = (camera.video.srcObject as MediaStream).getTracks();
    abort.abort();
    return { states: tracks.map((t) => t.readyState), source: camera.video.srcObject, problems };
  });
  expect(seen).toEqual({ states: ['ended'], source: null, problems: [] });
});

test('reports ended once when the track ends from outside', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async () => {
    const problems: string[] = [];
    const camera = (await window.orbit.openCamera(() => {}, (p) => problems.push(p)))!;
    const [track] = (camera.video.srcObject as MediaStream).getTracks();
    // What an unplugged camera does: the track is over, then the event says so.
    track.stop();
    track.dispatchEvent(new Event('ended'));
    track.dispatchEvent(new Event('ended'));
    camera.stop();
    return { problems, source: camera.video.srcObject };
  });
  expect(seen).toEqual({ problems: ['ended'], source: null });
});

/** Collects frame times, each with how far it was from the page clock when it arrived. */
function frameTimes(page: Page) {
  return page.evaluate(async () => {
    const times: number[] = [];
    const gaps: number[] = [];
    const camera = (await window.orbit.openCamera(
      (_, t) => (times.push(t), gaps.push(Math.abs(performance.now() - t))),
      () => {},
    ))!;
    while (times.length < 20) await new Promise((r) => setTimeout(r, 20));
    camera.stop();
    return { times, worst: Math.max(...gaps) };
  });
}

function expectClockTimes({ times, worst }: { times: number[]; worst: number }) {
  expect(times.slice(1).filter((t, i) => t <= times[i])).toEqual([]);
  expect(worst).toBeLessThan(1000);
}

test('gives strictly increasing frame times on the page clock', async ({ page }) => {
  await open(page);
  expectClockTimes(await frameTimes(page));
});

test('uses animation frames where video frame callbacks are missing', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    delete (HTMLVideoElement.prototype as Partial<HTMLVideoElement>).requestVideoFrameCallback;
  });
  expectClockTimes(await frameTimes(page));
});

test('stamps the capture time only when it is near the callback time', async ({ page }) => {
  await open(page);
  const times = await page.evaluate(async () => {
    let frame: VideoFrameRequestCallback = () => {};
    HTMLVideoElement.prototype.requestVideoFrameCallback = (callback) => ((frame = callback), 1);
    const times: number[] = [];
    const camera = (await window.orbit.openCamera((_, t) => times.push(t), () => {}))!;
    const at = (now: number, captureTime?: number) => frame(now, { captureTime } as VideoFrameCallbackMetadata);
    at(5000, 4990);
    at(5100);
    at(5200, NaN);
    at(5300, 4200);
    at(5400, 6500);
    at(5500, 5400); // no later than the frame before: skipped
    at(5600, 5590);
    camera.stop();
    return times;
  });
  expect(times).toEqual([4990, 5100, 5200, 5300, 5400, 5590]);
});

test('holds a screen wake lock while open, and asks again when the tab returns', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async () => {
    const log: string[] = [];
    Object.defineProperty(navigator, 'wakeLock', {
      value: {
        request: async (type: string) => (log.push(`request ${type}`), { release: async () => log.push('release') }),
      },
    });
    const returnToTab = () => document.dispatchEvent(new Event('visibilitychange'));
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const camera = (await window.orbit.openCamera(() => {}, () => {}))!;
    await settle();
    returnToTab();
    await settle();
    camera.stop();
    returnToTab();
    await settle();
    return log;
  });
  // The second release is of the lock the browser had already dropped.
  expect(seen).toEqual(['request screen', 'request screen', 'release', 'release']);
});

test('opens when the wake lock is refused or missing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await open(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: () => Promise.reject(new DOMException('no', 'NotAllowedError')) },
    });
  });
  expect(await outcome(page)).toEqual({ result: 'open', problems: [] });
  await page.evaluate(() => Object.defineProperty(navigator, 'wakeLock', { value: undefined }));
  expect(await outcome(page)).toEqual({ result: 'open', problems: [] });
  expect(errors).toEqual([]);
});
