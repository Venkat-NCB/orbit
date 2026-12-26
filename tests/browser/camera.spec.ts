import { expect, type Page } from '@playwright/test';
import { test, withFaceCamera, type CameraMode } from './support.ts';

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

test('reports ended once when the track ends from outside', async ({ page, browserName }) => {
  await open(page);
  const heard = await page.evaluate(() => {
    const [track] = document.createElement('canvas').captureStream().getTracks();
    let heard = false;
    track.addEventListener('ended', () => (heard = true));
    track.stop();
    track.dispatchEvent(new Event('ended'));
    return heard;
  });
  // Mozilla bug 1473457. The browser's own event, as when a camera is unplugged, is said to arrive, but no test shows it.
  test.skip(browserName === 'firefox' && !heard, 'not run: this browser gives listeners no made-up "ended" event');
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
    let problem = 'none';
    const camera = await window.orbit.openCamera(
      (_, t) => (times.push(t), gaps.push(Math.abs(performance.now() - t))),
      (p) => (problem = p),
    );
    if (!camera) throw new Error(`the camera did not open: ${problem}`);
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

interface Unsteady {
  /** After how many pictures the video sticks, each time that a camera is put on it. Later ones go on for good. */
  sticksAfter: number[];
  /** The least time between two pictures. */
  paceMs: number;
  /** Keeps every picture back. */
  held: boolean;
  /** How often a camera was put on the video. */
  attached: number;
  shown: number;
}
declare global {
  interface Window {
    unsteady: Unsteady;
  }
}

/**
 * Has the video tell of pictures as the settings say, which a test may change as it goes. A timer gives them, 30 a
 * second, because WebKit's own video may really stick.
 */
async function unsteadyVideo(page: Page, settings: Partial<Unsteady>) {
  await page.evaluate((settings) => {
    const source = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject')!;
    const video = (window.unsteady = { sticksAfter: [], paceMs: 0, held: false, attached: 0, shown: 0, ...settings });
    let sinceAttached = 0;
    let last = -Infinity;
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
      ...source,
      set(stream: MediaStream | null) {
        if (stream) {
          video.attached += 1;
          sinceAttached = 0;
        }
        source.set!.call(this, stream);
      },
    });
    HTMLVideoElement.prototype.requestVideoFrameCallback = (callback) => {
      const timer = window.setInterval(() => {
        const now = performance.now();
        const stuck = sinceAttached >= (video.sticksAfter[video.attached - 1] ?? Infinity);
        if (stuck || video.held || now - last < video.paceMs) return;
        clearInterval(timer);
        last = now;
        sinceAttached += 1;
        video.shown += 1;
        callback(now, {} as VideoFrameCallbackMetadata);
      }, 33);
      return timer;
    };
    HTMLVideoElement.prototype.cancelVideoFrameCallback = (timer) => clearInterval(timer);
  }, settings);
}
const unsteady = (page: Page) => page.evaluate(() => window.unsteady);

test('puts a working camera back on a video that stopped showing it', async ({ page }) => {
  await open(page);
  await unsteadyVideo(page, { sticksAfter: [3] });
  await page.evaluate(() => window.orbit.openCamera(() => {}, () => {}));
  await expect.poll(async () => (await unsteady(page)).shown, { timeout: 5000 }).toBeGreaterThan(20);
  expect((await unsteady(page)).attached).toBe(2);
});

test('puts the camera back each time that a video sticks after going well', async ({ page }) => {
  await open(page);
  await unsteadyVideo(page, { sticksAfter: [15, 15, 15, 15] });
  await page.evaluate(() => window.orbit.openCamera(() => {}, () => {}));
  await expect.poll(async () => (await unsteady(page)).shown, { timeout: 15_000 }).toBeGreaterThan(70);
  expect((await unsteady(page)).attached).toBe(5);
});

test('stops putting a camera back that works but is very slow', async ({ page }) => {
  await open(page);
  await unsteadyVideo(page, { paceMs: 650 });
  await page.evaluate(() => window.orbit.openCamera(() => {}, () => {}));
  await expect.poll(async () => (await unsteady(page)).shown, { timeout: 30_000 }).toBeGreaterThan(15);
  expect((await unsteady(page)).attached).toBeLessThanOrEqual(3);
});

test('leaves the video alone when the first picture comes late, and after a long mute', async ({ page }) => {
  await open(page);
  await unsteadyVideo(page, { held: true });
  const attached = await page.evaluate(async () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const ready = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState')!;
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { ...ready, get: () => 0 });
    const camera = (await window.orbit.openCamera(() => {}, () => {}))!;
    /** The picture comes a moment after the video or the track is ready for it. */
    const showSoon = async () => {
      await wait(150);
      window.unsteady.held = false;
      await wait(400);
      return window.unsteady.attached;
    };
    await wait(1200);
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', ready);
    const afterFirst = await showSoon();

    const [track] = (camera.video.srcObject as MediaStream).getVideoTracks();
    // Held, because WebKit may otherwise throw away the object that this is set on.
    Object.assign(window, { track });
    Object.defineProperty(track, 'muted', { configurable: true, value: true });
    window.unsteady.held = true;
    await wait(1200);
    Object.defineProperty(track, 'muted', { configurable: true, value: false });
    return { afterFirst, afterMute: await showSoon(), shown: window.unsteady.shown > 1 };
  });
  expect(attached).toEqual({ afterFirst: 1, afterMute: 1, shown: true });
});

test('leaves the video alone while the page is held up, and while the track is muted', async ({ page }) => {
  await open(page);
  await unsteadyVideo(page, { sticksAfter: [3] });
  await page.evaluate(async () => {
    const camera = (await window.orbit.openCamera(() => {}, () => {}))!;
    while (window.unsteady.shown < 3) await new Promise((r) => setTimeout(r, 20));
    // Two seconds in which the page draws only now and then.
    for (let i = 0; i < 3; i++) {
      for (const end = performance.now() + 600; performance.now() < end; );
      await new Promise(requestAnimationFrame);
    }
    const [track] = (camera.video.srcObject as MediaStream).getVideoTracks();
    Object.defineProperty(track, 'muted', { value: true });
    // Held, because WebKit may otherwise throw away the object that this is set on.
    Object.assign(window, { track });
  });
  await page.waitForTimeout(2000);
  expect((await unsteady(page)).attached).toBe(1);
});

test('a failed test can tell how the video was when its camera was put back and when it was closed', async ({ page }) => {
  await open(page);
  const history = await page.evaluate(async () => {
    let shown = 0;
    const camera = (await window.orbit.openCamera(() => (shown += 1), () => {}))!;
    while (shown < 1) await new Promise((r) => setTimeout(r, 10));
    const { video } = camera;
    const stream = video.srcObject;
    video.srcObject = null;
    video.srcObject = stream;
    camera.stop();
    return window.cameraHistory;
  });
  const state = {
    ready: expect.any(Number),
    paused: expect.any(Boolean),
    at: expect.any(Number),
    tracks: ['live'],
    sincePictureMs: expect.any(Number),
    putBack: 1,
  };
  expect(history).toEqual([{ what: 'put back', ...state }, { what: 'closed', ...state }]);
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

test('counts the pictures that came while the page was busy', async ({ page }) => {
  await open(page);
  const counts = await page.evaluate(async () => {
    let frame: VideoFrameRequestCallback = () => {};
    HTMLVideoElement.prototype.requestVideoFrameCallback = (callback) => ((frame = callback), 1);
    const counts: number[] = [];
    const camera = (await window.orbit.openCamera((_video, _t, arrived) => counts.push(arrived), () => {}))!;
    const at = (now: number, presentedFrames?: number) => frame(now, { presentedFrames } as VideoFrameCallbackMetadata);
    at(100, 10);
    at(200, 13);
    at(200, 14); // no later than the frame before: skipped, and counted with the next
    at(300, 16);
    at(400);
    at(500, 20);
    camera.stop();
    return counts;
  });
  expect(counts).toEqual([1, 3, 3, 1, 1]);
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

interface FakeLocks {
  /** Lock requests not yet answered. */
  asks: (() => void)[];
  /** Releases not yet finished. */
  releases: (() => void)[];
  held: boolean[];
}

declare global {
  interface Window {
    locks: FakeLocks;
  }
}

/** A wake lock whose requests and releases finish only when the test says so. */
async function openWithSlowLocks(page: Page) {
  await open(page);
  await page.evaluate(() => {
    const locks: FakeLocks = { asks: [], releases: [], held: [] };
    window.locks = locks;
    Object.defineProperty(navigator, 'wakeLock', {
      value: {
        request: () =>
          new Promise((resolve) =>
            locks.asks.push(() => {
              const i = locks.held.push(true) - 1;
              resolve({
                release: () =>
                  new Promise<void>((done) => locks.releases.push(() => ((locks.held[i] = false), done()))),
              });
            }),
          ),
      },
    });
  });
}

/** Answers every waiting request and finishes every waiting release, then lists which locks are held. */
function settleLocks(page: Page) {
  return page.evaluate(async () => {
    const { asks, releases, held } = window.locks;
    for (let i = 0; i < 5; i++) {
      for (const answer of asks.splice(0)) answer();
      for (const finish of releases.splice(0)) finish();
      await new Promise((r) => setTimeout(r, 10));
    }
    return held;
  });
}

test('releases every lock when stopped while one lock is replacing another', async ({ page }) => {
  await openWithSlowLocks(page);
  await page.evaluate(async () => {
    const settle = () => new Promise((r) => setTimeout(r, 10));
    const camera = (await window.orbit.openCamera(() => {}, () => {}))!;
    window.locks.asks.shift()!();
    await settle();
    document.dispatchEvent(new Event('visibilitychange'));
    window.locks.asks.shift()!();
    await settle();
    camera.stop();
  });
  expect(await settleLocks(page)).toEqual([false, false]);
});

test('releases every lock when the tab returns twice before the first answer', async ({ page }) => {
  await openWithSlowLocks(page);
  await page.evaluate(async () => {
    const settle = () => new Promise((r) => setTimeout(r, 10));
    const camera = (await window.orbit.openCamera(() => {}, () => {}))!;
    window.locks.asks.shift()!();
    await settle();
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));
    for (const answer of window.locks.asks.splice(0)) answer();
    await settle();
    for (const finish of window.locks.releases.splice(0)) finish();
    await settle();
    camera.stop();
  });
  expect(await settleLocks(page)).toEqual([false, false, false]);
});

test('releases a lock that is granted after stop', async ({ page }) => {
  await openWithSlowLocks(page);
  await page.evaluate(async () => (await window.orbit.openCamera(() => {}, () => {}))!.stop());
  expect(await settleLocks(page)).toEqual([false]);
});

test('stops the session before when the camera is opened again', async ({ page }) => {
  await openWithSlowLocks(page);
  const seen = await page.evaluate(async () => {
    const problems: string[] = [];
    let firstFrames = 0;
    const settle = () => new Promise((r) => setTimeout(r, 100));
    const tracksOf = (video: HTMLVideoElement) => (video.srcObject as MediaStream).getTracks();
    const report = (p: string) => problems.push(p);
    const first = (await window.orbit.openCamera(() => (firstFrames += 1), report))!;
    const tracks = tracksOf(first.video);
    for (const answer of window.locks.asks.splice(0)) answer();
    await settle();
    const second = (await window.orbit.openCamera(() => {}, report))!;
    const before = firstFrames;
    tracks.push(...tracksOf(second.video));
    await settle();
    second.stop();
    return { states: tracks.map((t) => t.readyState), more: firstFrames - before, problems };
  });
  expect(seen).toEqual({ states: ['ended', 'ended'], more: 0, problems: [] });
  expect(await settleLocks(page)).toEqual([false, false]);
});

test('keeps only the later call when the earlier permission arrives last', async ({ page }) => {
  await open(page);
  const seen = await page.evaluate(async () => {
    const stand = navigator.mediaDevices.getUserMedia;
    const streams = [await stand({ video: true }), await stand({ video: true })];
    const answers: ((s: MediaStream) => void)[] = [];
    navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => answers.push(resolve));
    const problems: string[] = [];
    let firstFrames = 0;
    const report = (p: string) => problems.push(p);
    const settle = () => new Promise((r) => setTimeout(r, 100));
    const states = () => streams.map((s) => s.getTracks()[0].readyState);
    const first = window.orbit.openCamera(() => (firstFrames += 1), report);
    const second = window.orbit.openCamera(() => {}, report);
    answers[1](streams[1]);
    const camera = (await second)!;
    answers[0](streams[0]);
    const firstResult = await first;
    await settle();
    const open = { states: states(), shown: camera.video.srcObject === streams[1] };
    camera.stop();
    return { firstResult, open, stopped: states(), firstFrames, problems };
  });
  expect(seen).toEqual({
    firstResult: null,
    open: { states: ['ended', 'live'], shown: true },
    stopped: ['ended', 'ended'],
    firstFrames: 0,
    problems: [],
  });
});

test('leaves no listener on the signal once nothing is open', async ({ page }) => {
  await open(page);
  const counts = await page.evaluate(async () => {
    const { signal } = new AbortController();
    const listeners = new Set<unknown>();
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (...args: Parameters<typeof add>) => (listeners.add(args[1]), add(...args));
    signal.removeEventListener = (...args: Parameters<typeof remove>) => (listeners.delete(args[1]), remove(...args));
    const call = () => window.orbit.openCamera(() => {}, () => {}, signal);

    const camera = (await call())!;
    const whileOpen = listeners.size;
    camera.stop();
    const afterStop = listeners.size;
    await call();
    await window.orbit.openCamera(() => {}, () => {});
    const afterReplaced = listeners.size;
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
    await call();
    return { whileOpen, afterStop, afterReplaced, afterRefusal: listeners.size };
  });
  expect(counts).toEqual({ whileOpen: 1, afterStop: 0, afterReplaced: 0, afterRefusal: 0 });
});
