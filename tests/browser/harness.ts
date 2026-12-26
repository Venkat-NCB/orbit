import { openCamera } from '../../src/sources/camera.ts';
import { startEyeModel, type EyeModel, type EyeModelOptions, type ModelStatus } from '../../src/sources/eyeModel.ts';
import { toReading, type FacePoints } from '../../src/sources/eyeSignal.ts';
import * as pictures from './pictures.ts';
import '../../src/page/styles.css';

const { FRAME } = pictures;

/** Starts the eye model and keeps every status it reports. */
function watchModel(options?: EyeModelOptions, onStatus?: (s: ModelStatus, model: EyeModel) => void) {
  const statuses: ModelStatus[] = [];
  let started: EyeModel | undefined;
  const model = startEyeModel((s) => {
    statuses.push(s);
    // The first status comes before there is a model to hand over.
    if (started) onStatus?.(s, started);
  }, options);
  started = model;
  let t = 0;

  /** Offers the picture, as a camera would, until the model answers. */
  async function faces(picture: OffscreenCanvas | HTMLVideoElement): Promise<FacePoints[]> {
    for (;;) {
      const last = statuses.at(-1);
      if (last?.kind === 'failed') throw new Error(`the eye model failed: ${last.reason}`);
      const answer = await model.read(await createImageBitmap(picture), (t += 33));
      if (answer) return answer;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  return {
    model,
    statuses,
    faces,
    async untilReady(picture: OffscreenCanvas) {
      while (statuses.at(-1)?.kind !== 'ready') await faces(picture);
    },
    async reading(picture: OffscreenCanvas) {
      return toReading(await faces(picture), t, FRAME, null);
    },
  };
}

const harness = { watchModel, toReading, openCamera, ...pictures };

declare global {
  interface Window {
    orbit: typeof harness;
  }
}
window.orbit = harness;
