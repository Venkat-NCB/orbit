import { createElement, StrictMode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Dot, type DotProps } from '../../src/page/Dot.tsx';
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

/** A positioned area to draw dots in. Each render gives every dot a new onPress. */
function dotStage() {
  const stage = document.createElement('div');
  stage.className = 'stage';
  Object.assign(stage.style, { position: 'relative', width: '640px', height: '640px' });
  document.body.append(stage);
  const root = createRoot(stage);
  const presses: string[] = [];
  return {
    stage,
    presses,
    render(dots: Omit<DotProps, 'onPress'>[]) {
      const elements = dots.map((dot) =>
        createElement(Dot, { ...dot, key: dot.target.id, onPress: () => presses.push(dot.target.id) }),
      );
      flushSync(() => root.render(createElement(StrictMode, null, elements)));
    },
  };
}

const harness = { watchModel, toReading, openCamera, dotStage, ...pictures };

declare global {
  interface Window {
    orbit: typeof harness;
  }
}
window.orbit = harness;
