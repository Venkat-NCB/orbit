import { FaceLandmarker } from '@mediapipe/tasks-vision';
import type { FacePoints } from './eyeSignal.ts';

export interface FaceModel {
  detect(frame: ImageBitmap, t: number): FacePoints[];
  close(): void;
}

/**
 * The addresses of the library's own files are passed in, because a module shared with the worker's entry file would be
 * built into that file. An empty loader address means that the caller has already set `self.ModuleFactory`.
 */
export async function createFaceModel(
  wasm: ArrayBuffer,
  model: Uint8Array,
  urls: { loader: string; wasm: string },
): Promise<FaceModel> {
  Object.assign(self, { Module: { wasmBinary: wasm } });
  const landmarker = await FaceLandmarker.createFromOptions(
    { wasmLoaderPath: urls.loader, wasmBinaryPath: urls.wasm },
    {
      baseOptions: { modelAssetBuffer: model, delegate: 'CPU' },
      canvas: new OffscreenCanvas(1, 1),
      runningMode: 'VIDEO',
      // More than one face also turns the library's own smoothing off.
      numFaces: 2,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    },
  );
  return {
    detect(frame, t) {
      const result = landmarker.detectForVideo(frame, t);
      return result.faceLandmarks.map((points, i) => ({
        points: points.map(({ x, y }) => ({ x, y })),
        look: Object.fromEntries(
          (result.faceBlendshapes[i]?.categories ?? [])
            .filter((c) => c.categoryName.startsWith('eyeLook'))
            .map((c) => [c.categoryName, c.score]),
        ),
        matrix: Array.from(result.facialTransformationMatrixes[i]?.data ?? []),
      }));
    },
    close: () => landmarker.close(),
  };
}
