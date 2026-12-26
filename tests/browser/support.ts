import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type BrowserContext, type Page } from '@playwright/test';
import { START_FAILED } from '../../scripts/test-summary.mjs';
import { HARNESS_URL } from './harnessAddress.ts';
import { FACE_CROP, FRAME } from './pictures.ts';

export const PHOTO = readFileSync(fileURLToPath(new URL('./fixtures/astronaut.png', import.meta.url))).toString('base64');

let eyeModelProblem: Promise<string | null> | undefined;

/** Starts the eye model once, to see whether this engine on this machine can run it at all. */
async function probeEyeModel(context: BrowserContext): Promise<string | null> {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.text().startsWith('Orbit eye model')) errors.push(m.text());
  });
  // Firefox shows an Error that is passed to the console as the word "Error" alone, so it is put into words first.
  await page.addInitScript(() => {
    const log = console.error.bind(console);
    console.error = (...args: unknown[]) =>
      log(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(' '));
  });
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
    return [START_FAILED, ...new Set(errors)].join('. ');
  } finally {
    await page.close();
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
      return real.apply(this, args) ?? (args[0] === 'webgl2' ? {} : null);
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
  const problem = await (eyeModelProblem ??= probeEyeModel(context));
  test.skip(problem !== null, problem ?? '');
}

export type CameraMode = 'face' | 'follower' | 'mirrored' | 'refused' | 'none' | 'busy' | 'silent' | 'late';

declare global {
  interface Window {
    /** Every stream the stand-in camera has given. */
    standInStreams: MediaStream[];
    /** Answers the permission question of the `late` camera. */
    standInAllow(): void;
    /** Takes the face out of the picture. */
    standInFaceless: boolean;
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

      navigator.mediaDevices.getUserMedia = () => {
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
