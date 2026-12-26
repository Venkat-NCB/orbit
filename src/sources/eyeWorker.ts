import { installGuard } from './guard.ts';
import { eyeFileUrl } from './eyeFiles.ts';
import type { FacePoints } from './eyeSignal.ts';
import type { FaceModel } from './faceModel.ts';
import { hasWebgl2 } from './webgl2.ts';

installGuard(self, import.meta.env.BASE_URL);

export type ToWorker =
  | { kind: 'load'; wasm: ArrayBuffer; model: Uint8Array }
  | { kind: 'frame'; frame: ImageBitmap; t: number };
export type FromWorker =
  | { kind: 'loaded' }
  /** Older versions of Safari give WebGL 2 to pages but not to workers. */
  | { kind: 'no-webgl2' }
  | { kind: 'faces'; faces: FacePoints[] }
  | { kind: 'error'; message: string };

const send = (message: FromWorker) => self.postMessage(message);
let model: FaceModel | undefined;

self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  try {
    if (data.kind === 'load') {
      if (!hasWebgl2()) return send({ kind: 'no-webgl2' });
      // Imported here so that the guard is in place before the library's code first runs.
      const { createFaceModel } = await import('./faceModel.ts');
      model = await createFaceModel(data.wasm, data.model, { loader: eyeFileUrl('loader'), wasm: eyeFileUrl('wasm') });
      send({ kind: 'loaded' });
    } else {
      if (!model) throw new Error('a frame came before the model was loaded');
      send({ kind: 'faces', faces: model.detect(data.frame, data.t) });
    }
  } catch (error) {
    send({ kind: 'error', message: String(error) });
  } finally {
    if (data.kind === 'frame') data.frame.close();
  }
};
