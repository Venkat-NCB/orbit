import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test as base, type BrowserContext, type Page } from '@playwright/test';
import { LEFT, SAID, START_FAILED } from '../../scripts/test-summary.mjs';
import { HARNESS_URL } from './harnessAddress.ts';
import { FACE_CROP, FRAME } from './pictures.ts';

export const PHOTO = readFileSync(fileURLToPath(new URL('./fixtures/astronaut.png', import.meta.url))).toString('base64');

/** Collects what the eye model writes to the console. */
async function listen(page: Page): Promise<Set<string>> {
  const lines = new Set<string>();
  page.on('console', (m) => {
    if (m.text().startsWith('Orbit eye model')) lines.add(m.text());
  });
  // Firefox shows an Error that is passed to the console as the word "Error" alone, so it is put into words first.
  await page.addInitScript(() => {
    const log = console.error.bind(console);
    console.error = (...args: unknown[]) =>
      log(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(' '));
  });
  return lines;
}

/** How the video was just before its camera was closed or put on it again. */
interface CameraMoment {
  what: 'closed' | 'put back';
  ready: number;
  paused: boolean;
  at: number;
  tracks: string[];
  /** Null before the first picture, and where the browser has no callback for pictures. */
  sincePictureMs: number | null;
  /** How often the camera has been put back since it was opened. */
  putBack: number;
}

/** Notes each such moment from outside Orbit's code, because a closed video no longer shows what went wrong. */
async function watchCamera(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.cameraHistory = [];
    const source = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject')!;
    let tracks: string[] = [];
    let taken: { stream: MediaStream; moment: CameraMoment } | null = null;
    let picture: number | null = null;
    let putBack = 0;
    const statesOf = (stream: MediaStream) =>
      stream.getTracks().map((track) => track.readyState + (track.muted ? ' muted' : ''));

    // Orbit ends the tracks before it empties the video, so their state is noted when it does.
    const stop = MediaStreamTrack.prototype.stop;
    MediaStreamTrack.prototype.stop = function () {
      const stream = document.querySelector('video')?.srcObject as MediaStream | null | undefined;
      if (stream?.getTracks().includes(this)) tracks = statesOf(stream);
      stop.call(this);
    };
    const request = HTMLVideoElement.prototype.requestVideoFrameCallback;
    if (request) {
      HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
        return request.call(this, (now, metadata) => {
          picture = performance.now();
          callback(now, metadata);
        });
      };
    }
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
      ...source,
      set(this: HTMLMediaElement, next: MediaStream | null) {
        const stream = source.get!.call(this) as MediaStream | null;
        if (stream && !next) {
          const moment: CameraMoment = {
            what: 'closed',
            ready: this.readyState,
            paused: this.paused,
            at: this.currentTime,
            tracks: tracks.length ? tracks : statesOf(stream),
            sincePictureMs: picture && Math.round(performance.now() - picture),
            putBack,
          };
          window.cameraHistory.push(moment);
          taken = { stream, moment };
        } else if (next && next === taken?.stream) {
          putBack += 1;
          Object.assign(taken.moment, { what: 'put back', putBack });
        } else if (next) {
          putBack = 0;
          picture = null;
        }
        if (next) tracks = [];
        source.set!.call(this, next);
      },
    });
  });
}

/** What the page shows, and whether its video, its drawing and its WebGL still work, in one line. */
async function howItStands(page: Page): Promise<string> {
  const look = page.evaluate(async () => {
    const text = (at: string) => document.querySelector<HTMLElement>(at)?.innerText.replace(/\s*\n\s*/g, ' | ');
    const video = document.querySelector('video');
    const tracks = (video?.srcObject as MediaStream | null)?.getTracks().map((t) => t.readyState + (t.muted ? ' muted' : ''));
    const count = { drawings: 0, pictures: 0 };
    const start = video?.currentTime;
    const drawn = () => void ((count.drawings += 1), requestAnimationFrame(drawn));
    const seen = () => void ((count.pictures += 1), video?.requestVideoFrameCallback?.(seen));
    requestAnimationFrame(drawn);
    video?.requestVideoFrameCallback?.(seen);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return JSON.stringify({
      ...count,
      video: video && { paused: video.paused, ready: video.readyState, moved: video.currentTime - start!, tracks },
      hidden: document.hidden,
      webgl2: !!new OffscreenCanvas(1, 1).getContext('webgl2'),
      // The last few are enough, and keep the line short.
      camera: window.cameraHistory?.slice(-5),
      indicator: text('.indicator'),
      status: text('.status'),
      main: text('main')?.slice(0, 400),
    });
  });
  const tooLong = new Promise<string>((resolve) => setTimeout(() => resolve('the page gave no answer for 5 seconds'), 5000));
  return Promise.race([look, tooLong]).catch((error: Error) => `the page could not be asked: ${error.message}`);
}

/** A test that did not pass leaves what the eye model said in the report, which the summary puts in the log. */
export const test = base.extend<{ eyeModelSaid: void }>({
  eyeModelSaid: [
    async ({ page }, use, info) => {
      const lines = await listen(page);
      await watchCamera(page);
      await use();
      if (info.status === 'passed') return;
      for (const description of lines) info.annotations.push({ type: SAID, description });
      if (info.status === 'skipped') return;
      const where = `${info.titlePath[0]}:${info.line}`;
      info.annotations.push({ type: LEFT, description: `${where}: ${await howItStands(page)}` });
    },
    { auto: true },
  ],
});

let webgl2: Promise<{ page: boolean; worker: boolean }> | undefined;

/** Whether this browser gives WebGL 2 to a page and to a worker that hold none of Orbit's code. */
export function webgl2Here(context: BrowserContext) {
  return (webgl2 ??= (async () => {
    // A browser of its own, because a WebGL context that is still held somewhere can keep another from starting.
    const browser = await context.browser()!.browserType().launch();
    const page = await browser.newPage();
    const has = "typeof OffscreenCanvas !== 'undefined' && !!new OffscreenCanvas(1, 1).getContext('webgl2')";
    try {
      await page.route('**/plain.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
      await page.route('**/plain.js', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: `postMessage(${has})` }),
      );
      await page.goto(new URL('plain.html', HARNESS_URL).href);
      const inWorker = await page.evaluate(
        () =>
          new Promise<boolean>((resolve, reject) => {
            const worker = new Worker('plain.js', { type: 'module' });
            worker.onmessage = ({ data }) => (worker.terminate(), resolve(data));
            worker.onerror = (event) => reject(new Error(`the plain worker broke: ${event.message}`));
          }),
      );
      // After the worker has ended: one WebGL context can keep another from starting.
      return { page: await page.evaluate<boolean>(has), worker: inWorker };
    } finally {
      await browser.close();
    }
  })());
}

let eyeModelProblem: Promise<string | null> | undefined;

/** Starts the eye model once, to see whether this engine on this machine can run it at all. */
async function probeEyeModel(context: BrowserContext): Promise<string | null> {
  const browser = await context.browser()!.browserType().launch();
  const page = await browser.newPage();
  const errors = await listen(page);
  try {
    await page.goto(HARNESS_URL);
    const failure = await page.evaluate(async (photo) => {
      if (typeof OffscreenCanvas === 'undefined') return 'no-webgl2';
      const { watchModel, facePicture } = window.orbit;
      const { model, statuses, untilReady } = watchModel();
      try {
        await untilReady(await facePicture(photo));
        return null;
      } catch (error) {
        const last = statuses.at(-1);
        // A file that does not arrive says nothing about the browser.
        if (last?.kind !== 'failed' || last.reason === 'download') throw error;
        return last.reason;
      } finally {
        model.stop();
      }
    }, PHOTO);
    if (failure === null) return null;
    // The two limits of a browser that Orbit knows of. Anything else may be Orbit's own fault.
    if (failure === 'no-webgl2') return 'not run: no WebGL 2';
    if (failure === 'no-simd') return 'not run: no WebAssembly SIMD';
    return [START_FAILED, ...errors].join('. ');
  } finally {
    await browser.close();
  }
}

/**
 * For a test that uses no working model but must get past the app's own check for what the model needs:
 * where this engine lacks it, the check is answered with a yes.
 */
export async function passFeatureCheck(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const real = OffscreenCanvas.prototype.getContext as (this: OffscreenCanvas, ...args: unknown[]) => unknown;
    OffscreenCanvas.prototype.getContext = function (this: OffscreenCanvas, ...args: unknown[]) {
      return real.apply(this, args) ?? (args[0] === 'webgl2' ? { getExtension: () => null } : null);
    } as typeof OffscreenCanvas.prototype.getContext;
    WebAssembly.validate = () => true;
  });
}

/**
 * For a test that needs the eye model. Chromium always runs it, so a model that is missing there fails.
 * In the other engines the test is reported as not run, with the reason, where the model cannot run.
 */
export async function needsEyeModel(context: BrowserContext, browserName: string): Promise<void> {
  if (browserName === 'chromium') return;
  // The first test of a worker waits for the probe as well as for itself.
  if (!eyeModelProblem) test.setTimeout(test.info().timeout + 45_000);
  // First, because the model holds a WebGL context too.
  await webgl2Here(context);
  const problem = await (eyeModelProblem ??= probeEyeModel(context));
  test.skip(problem !== null, problem ?? '');
}

/**
 * For a test that needs the eye model to run in its worker. A model that ends up on the page instead makes the test
 * fail, unless a worker without any of Orbit's code gets no WebGL 2 here either.
 */
export async function needsModelInWorker(context: BrowserContext, browserName: string): Promise<void> {
  await needsEyeModel(context, browserName);
  if (browserName === 'chromium') return;
  test.skip(!(await webgl2Here(context)).worker, 'not run: a plain worker gets no WebGL 2 in this browser');
}

export type CameraMode = 'face' | 'follower' | 'mirrored' | 'refused' | 'none' | 'busy' | 'silent' | 'late';

declare global {
  interface Window {
    /** Holds the object that the stand-in is set on. WebKit may otherwise throw it away, and the real camera answers. */
    standInDevices: MediaDevices;
    cameraHistory: CameraMoment[];
    /** Every stream the stand-in camera has given. */
    standInStreams: MediaStream[];
    /** Answers the permission question of the `late` camera. */
    standInAllow(): void;
    /** Takes the face out of the picture. */
    standInFaceless: boolean;
    /** Stops the pictures while the track stays live, as when another program takes the camera. */
    standInFrozen: boolean;
  }
}

/** Where the irises are in the 640 by 480 picture. */
const IRISES = [{ x: 270.7, y: 231.9 }, { x: 369.7, y: 236.5 }];

/**
 * Replaces the camera, before any page script runs, with the face photo at 30 frames a second or with a problem.
 * The follower's irises are slid in step with the dot that the page wants followed: a synthetic picture. The mirrored
 * camera sends the same picture turned left to right.
 */
export async function withFaceCamera(page: Page, mode: CameraMode = 'face'): Promise<void> {
  await page.addInitScript(
    ({ mode, photo, crop, frame, irises }) => {
      window.standInStreams = [];
      const problems: Record<string, string> = {
        refused: 'NotAllowedError',
        none: 'NotFoundError',
        busy: 'NotReadableError',
      };

      async function faceStream(): Promise<MediaStream> {
        const bytes = Uint8Array.from(atob(photo), (c) => c.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = Object.assign(document.createElement('canvas'), frame);
        const context = canvas.getContext('2d')!;
        context.imageSmoothingQuality = 'high';
        const face = () =>
          context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, frame.width, frame.height);
        face();

        // Each iris on its own, fading out at the edge, to be laid over the photo a little to one side.
        const size = 34;
        const patches = irises.map(({ x, y }) => {
          const patch = new OffscreenCanvas(size, size);
          const c = patch.getContext('2d')!;
          c.drawImage(canvas, x - size / 2, y - size / 2, size, size, 0, 0, size, size);
          const fade = c.createRadialGradient(size / 2, size / 2, size / 4, size / 2, size / 2, size / 2);
          fade.addColorStop(0, '#000');
          fade.addColorStop(1, 'transparent');
          c.globalCompositeOperation = 'destination-in';
          c.fillStyle = fade;
          c.fillRect(0, 0, size, size);
          return patch;
        });
        const draw = () => {
          if (window.standInFrozen) return;
          if (window.standInFaceless) return context.fillRect(0, 0, frame.width, frame.height);
          face();
          if (mode !== 'follower' && mode !== 'mirrored') return;
          const named = document.querySelector('.task-line strong')?.textContent;
          const orbits = [...document.querySelectorAll('.orbit')];
          const orbit = named ? orbits.find((o) => o.querySelector('button')?.textContent === named) : document.querySelector('.lone-dot .orbit');
          const turn = orbit?.querySelector('.orbit-turn');
          if (turn) {
            const { a, b } = new DOMMatrix(getComputedStyle(turn).transform);
            const angle = Math.atan2(b, a);
            // The visitor's right is the unmirrored picture's left.
            const [dx, dy] = [-4 * Math.sin(angle), -3.5 * Math.cos(angle)];
            irises.forEach(({ x, y }, i) => context.drawImage(patches[i], x - size / 2 + dx, y - size / 2 + dy));
          }
          if (mode !== 'mirrored') return;
          context.setTransform(-1, 0, 0, 1, frame.width, 0);
          context.drawImage(canvas, 0, 0);
          context.resetTransform();
        };
        // A canvas stream gives a new frame only when the canvas is drawn again.
        setInterval(draw, 1000 / 30);
        const stream = canvas.captureStream(30);
        window.standInStreams.push(stream);
        return stream;
      }

      window.standInDevices = navigator.mediaDevices;
      window.standInDevices.getUserMedia = () => {
        if (mode === 'silent') return new Promise(() => {});
        if (mode === 'late') {
          const answer = new Promise<void>((resolve) => (window.standInAllow = resolve));
          return answer.then(faceStream);
        }
        if (mode === 'face' || mode === 'follower' || mode === 'mirrored') return faceStream();
        return Promise.reject(new DOMException('stand-in camera', problems[mode]));
      };
    },
    { mode, photo: PHOTO, crop: FACE_CROP, frame: FRAME, irises: IRISES },
  );
}
