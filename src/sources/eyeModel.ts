import { eyeFileUrl, type EyeFile } from './eyeFiles.ts';
import type { FacePoints } from './eyeSignal.ts';
import type { FromWorker, ToWorker } from './eyeWorker.ts';

export type ModelStatus =
  | { kind: 'loading'; share: number }
  | { kind: 'ready'; path: 'worker' | 'main page' }
  | { kind: 'restarting' }
  | { kind: 'failed'; reason: 'download' | 'no-webgl2' | 'no-simd' | 'error' };

export interface EyeModel {
  /**
   * Takes over the frame and closes it. Null means that the frame was skipped.
   * Offer frames from the start: the first results are the self-test that leads to `ready`.
   */
  read(frame: ImageBitmap, t: number): Promise<FacePoints[] | null>;
  stop(): void;
  bytesDownloaded(): { transferred: number; stored: number };
}

type Bytes = { wasm: ArrayBuffer; model: Uint8Array };

/** One running copy of the model. Both promises reject if it breaks; `end` may come at any time. */
interface Runner {
  path: 'worker' | 'main page';
  loaded: Promise<void>;
  detect(frame: ImageBitmap, t: number): Promise<FacePoints[]>;
  end(): void;
}

const SELF_TEST_RESULTS = 5;
const RESTARTS = 2;

const FILE_NAMES = Object.keys(__EYE_FILES__) as EyeFile[];

/** A tiny program that uses one SIMD instruction. */
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

function missingFeature(): 'no-webgl2' | 'no-simd' | null {
  if (typeof OffscreenCanvas === 'undefined' || !new OffscreenCanvas(1, 1).getContext('webgl2')) return 'no-webgl2';
  return WebAssembly.validate(SIMD_PROBE) ? null : 'no-simd';
}

async function download(onShare: (share: number) => void, signal: AbortSignal): Promise<Bytes> {
  const total = FILE_NAMES.reduce((sum, name) => sum + __EYE_FILES__[name].bytes, 0);
  let received = 0;

  const fetchFile = async (name: EyeFile) => {
    const { bytes } = __EYE_FILES__[name];
    const response = await fetch(eyeFileUrl(name), { signal });
    if (!response.ok || !response.body) throw new Error(`the ${name} file gave status ${response.status}`);
    const content = new Uint8Array(bytes);
    let at = 0;
    const reader = response.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      content.set(part.value, at);
      at += part.value.length;
      received += part.value.length;
      onShare(received / total);
    }
    if (at !== bytes) throw new Error(`the ${name} file has ${at} bytes, not ${bytes}`);
    return content;
  };

  // The loader script is run from its own address later; fetching it here counts it in the progress.
  const [wasm, model] = await Promise.all([fetchFile('wasm'), fetchFile('model'), fetchFile('loader')]);
  return { wasm: wasm.buffer, model };
}

function runInWorker(bytes: Bytes): Runner {
  const worker = new Worker(new URL('./eyeWorker.ts', import.meta.url), { type: 'module' });
  const send = (message: ToWorker, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  type Waiting<T> = { resolve(value: T): void; reject(error: Error): void };
  let load: Waiting<void>;
  let answer: Waiting<FacePoints[]> | undefined;
  const loaded = new Promise<void>((resolve, reject) => (load = { resolve, reject }));

  const broke = (message: string) => {
    const error = new Error(message);
    load.reject(error);
    answer?.reject(error);
  };
  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (data.kind === 'loaded') load.resolve();
    else if (data.kind === 'faces') answer?.resolve(data.faces);
    else broke(data.message);
  };
  worker.onerror = (event) => broke(event.message || 'the worker could not start');
  worker.onmessageerror = () => broke('a message from the worker could not be read');
  send({ kind: 'load', ...bytes });

  return {
    path: 'worker',
    loaded,
    detect(frame, t) {
      return new Promise((resolve, reject) => {
        answer = { resolve, reject };
        send({ kind: 'frame', frame, t }, [frame]);
      });
    },
    end() {
      worker.terminate();
      broke('the worker was ended');
    },
  };
}

function runOnPage(bytes: Bytes): Runner {
  let ended = false;
  const model = (async () => {
    const { createFaceModel } = await import('./faceModel.ts');
    const loader = await import(/* @vite-ignore */ eyeFileUrl('loader'));
    if (ended) throw new Error('the model was ended');
    Object.assign(self, { ModuleFactory: loader.default });
    return createFaceModel(bytes.wasm, bytes.model, '');
  })();

  return {
    path: 'main page',
    loaded: model.then(() => {}),
    async detect(frame, t) {
      try {
        return (await model).detect(frame, t);
      } finally {
        frame.close();
      }
    },
    end() {
      ended = true;
      model.then((m) => m.close()).catch(() => {});
    },
  };
}

export function startEyeModel(
  onStatus: (s: ModelStatus) => void,
  { selfTestMs = 15_000 }: { selfTestMs?: number } = {},
): EyeModel {
  type Attempt = { runner: Runner; loaded: boolean; busy: boolean; results: number; timed: boolean; timer?: number };
  const startedAt = performance.now();
  const downloads = new AbortController();
  let bytes: Bytes;
  let attempt: Attempt | null = null;
  let restarts = 0;
  let stopped = false;
  let lastT = -Infinity;

  const report = (status: ModelStatus) => {
    if (!stopped) onStatus(status);
  };

  function start(run: (bytes: Bytes) => Runner) {
    const mine: Attempt = { runner: run(bytes), loaded: false, busy: false, results: 0, timed: false };
    attempt = mine;
    mine.runner.loaded.then(
      () => (mine.loaded = true),
      (error) => broke(mine, error),
    );
  }

  function end() {
    clearTimeout(attempt?.timer);
    const runner = attempt?.runner;
    attempt = null;
    runner?.end();
  }

  function broke(mine: Attempt, error: unknown, tooSlow = false) {
    if (attempt !== mine) return;
    console.error(`Orbit eye model (${mine.runner.path}):`, error);
    end();
    if (mine.runner.path === 'main page') return report({ kind: 'failed', reason: 'error' });
    report({ kind: 'restarting' });
    if (stopped) return;
    start(!tooSlow && restarts++ < RESTARTS ? runInWorker : runOnPage);
  }

  /** Time counts only while frames can arrive: from the first one offered, and not in a hidden tab. */
  function timeSelfTest(mine: Attempt) {
    mine.timed = true;
    clearTimeout(mine.timer);
    if (mine.results >= SELF_TEST_RESULTS || document.hidden) return;
    mine.timer = window.setTimeout(
      () => broke(mine, new Error(`the self-test took over ${selfTestMs} ms`), true),
      selfTestMs,
    );
  }
  const onVisibility = () => {
    if (attempt?.timed) timeSelfTest(attempt);
  };
  document.addEventListener('visibilitychange', onVisibility);

  async function load() {
    report({ kind: 'loading', share: 0 });
    const missing = missingFeature();
    if (missing) return report({ kind: 'failed', reason: missing });
    try {
      const onShare = (share: number) => {
        if (!downloads.signal.aborted) report({ kind: 'loading', share });
      };
      bytes = await download(onShare, downloads.signal);
    } catch (error) {
      if (stopped) return;
      downloads.abort();
      console.error('Orbit eye model (download):', error);
      return report({ kind: 'failed', reason: 'download' });
    }
    if (!stopped) start(runInWorker);
  }
  void load();

  return {
    async read(frame, t) {
      const mine = attempt;
      if (mine && !mine.timed) timeSelfTest(mine);
      if (!mine?.loaded || mine.busy || !(t > lastT)) {
        frame.close();
        return null;
      }
      lastT = t;
      mine.busy = true;
      try {
        const faces = await mine.runner.detect(frame, t);
        if (attempt !== mine) return null;
        mine.results += 1;
        if (mine.results === SELF_TEST_RESULTS) {
          clearTimeout(mine.timer);
          report({ kind: 'ready', path: mine.runner.path });
        }
        return faces;
      } catch (error) {
        broke(mine, error);
        return null;
      } finally {
        mine.busy = false;
      }
    },
    stop() {
      stopped = true;
      downloads.abort();
      document.removeEventListener('visibilitychange', onVisibility);
      end();
    },
    bytesDownloaded() {
      const urls = FILE_NAMES.map(eyeFileUrl);
      const entries = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(
        (e) => e.startTime >= startedAt && e.initiatorType === 'fetch' && urls.includes(e.name),
      );
      return {
        transferred: entries.reduce((sum, e) => sum + e.transferSize, 0),
        stored: entries.reduce((sum, e) => sum + e.decodedBodySize, 0),
      };
    },
  };
}
