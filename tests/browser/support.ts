import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { FACE_CROP, FRAME } from './pictures.ts';

export const PHOTO = readFileSync(fileURLToPath(new URL('./fixtures/astronaut.png', import.meta.url))).toString('base64');

export type CameraMode = 'face' | 'refused' | 'none' | 'busy' | 'silent';

/** Replaces the camera, before any page script runs, with the face photo at 30 frames a second or with a problem. */
export async function withFaceCamera(page: Page, mode: CameraMode = 'face'): Promise<void> {
  await page.addInitScript(
    ({ mode, photo, crop, frame }) => {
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
        const draw = () =>
          context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, frame.width, frame.height);
        draw();
        // A canvas stream gives a new frame only when the canvas is drawn again.
        setInterval(draw, 1000 / 30);
        return canvas.captureStream(30);
      }

      navigator.mediaDevices.getUserMedia = () => {
        if (mode === 'silent') return new Promise(() => {});
        if (mode === 'face') return faceStream();
        return Promise.reject(new DOMException('stand-in camera', problems[mode]));
      };
    },
    { mode, photo: PHOTO, crop: FACE_CROP, frame: FRAME },
  );
}
