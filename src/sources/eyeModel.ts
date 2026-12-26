import { eyeFileUrl, type EyeFile } from './eyeFiles.ts';
import type { FacePoints } from './eyeSignal.ts';
import type { FromWorker, ToWorker } from './eyeWorker.ts';
import { hasWebgl2 } from './webgl2.ts';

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
  /** Gives up on the worker, for a caller who sees that its answers are no use. */
  moveToMainPage(): void;
  stop(): void;
  bytesDownloaded(): { transferred: number; stored: number };
}

export interface EyeModelOptions {
  /** How long the self-test may take. */
  selfTestMs?: number;
  /** How long the running model may take over one frame. */
  frameMs?: number;
}

type Bytes = { wasm: ArrayBuffer; model: Uint8Array };

/**
 * One running copy of the model. `end` may come at any time. In a worker it rejects a waiting `detect`, and `loaded` is
 * then left unsettled. On the page a frame in hand is finished first, and ending while it loads may reject `loaded`.
 */
interface Runner {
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
  if (!hasWebgl2()) return 'no-webgl2';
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

/** `onBroke` hears of failures that no waiting call would see, and whether another try would be no use. */
type StartRunner = (bytes: Bytes, onBroke: (error: Error, hopeless?: boolean) => void) => Runner;

const runInWorker: StartRunner = (bytes, onBroke) => {
  const worker = new Worker(new URL('./eyeWorker.ts', import.meta.url), { type: 'module' });
  const send = (message: ToWorker, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  type Waiting<T> = { resolve(value: T): void; reject(error: Error): void };
  let answer: Waiting<FacePoints[]> | undefined;
  let load = () => {};
  const loaded = new Promise<void>((resolve) => (load = resolve));

  const broke = (message: string) => onBroke(new Error(message));
  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (data.kind === 'loaded') load();
    else if (data.kind === 'faces') answer?.resolve(data.faces);
    else if (data.kind === 'no-webgl2') onBroke(new Error('no WebGL 2 in the worker'), true);
    else broke(data.message);
  };
  worker.onerror = (event) => broke(event.message || 'the worker could not start');
  worker.onmessageerror = () => broke('a message from the worker could not be read');
  try {
    send({ kind: 'load', ...bytes });
  } catch (error) {
    worker.terminate();
    throw error;
  }

  return {
    loaded,
    detect(frame, t) {
      return new Promise((resolve, reject) => {
        answer = { resolve, reject };
        send({ kind: 'frame', frame, t }, [frame]);
      });
    },
    end() {
      worker.terminate();
      answer?.reject(new Error('the worker was ended'));
    },
  };
};

const runOnPage: StartRunner = (bytes) => {
  let ended = false;
  const model = (async () => {
    const { createFaceModel } = await import('./faceModel.ts');
    const loader = await import(/* @vite-ignore */ eyeFileUrl('loader'));
    if (ended) throw new Error('the model was ended');
    Object.assign(self, { ModuleFactory: loader.default });
    return createFaceModel(bytes.wasm, bytes.model, { loader: '', wasm: eyeFileUrl('wasm') });
  })();

  return {
    loaded: model.then(() => {}),
    detect: async (frame, t) => (await model).detect(frame, t),
    end() {
      ended = true;
      model.then((m) => m.close()).catch(() => {});
    },
  };
};

export function startEyeModel(
  onStatus: (s: ModelStatus) => void,
  { selfTestMs = 15_000, frameMs = 3000 }: EyeModelOptions = {},
): EyeModel {
  interface Attempt {
    path: 'worker' | 'main page';
    runner?: Runner;
    loaded: boolean;
    /** Whether a frame has been offered yet, which starts the self-test's clock. */
    offered: boolean;
    busy: boolean;
    results: number;
    timer?: number;
  }
  const startedAt = performance.now();
  const downloads = new AbortController();
  let bytes: Bytes;
  let attempt: Attempt | null = null;
  let restarts = 0;
  /** Once a worker has worked here, another is worth a try whatever the last one said. */
  let workerWorked = false;
  let stopped = false;
  let lastT = -Infinity;

  const report = (status: ModelStatus) => {
    if (!stopped) onStatus(status);
  };

  function start(path: Attempt['path']) {
    const mine: Attempt = { path, loaded: false, offered: false, busy: false, results: 0 };
    attempt = mine;
    const run = path === 'worker' ? runInWorker : runOnPage;
    try {
      mine.runner = run(bytes, (error, hopeless) => broke(mine, error, hopeless));
    } catch (error) {
      return broke(mine, error);
    }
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

  function broke(mine: Attempt, error: unknown, hopeless = false) {
    if (attempt !== mine) return;
    console.error(`Orbit eye model (${mine.path}):`, error);
    end();
    if (mine.path === 'main page') return report({ kind: 'failed', reason: 'error' });
    report({ kind: 'restarting' });
    if (stopped) return;
    start((workerWorked || !hopeless) && restarts++ < RESTARTS ? 'worker' : 'main page');
  }

  /**
   * Starts the clock on what the attempt now owes: the whole self-test, then each single frame.
   * A hidden tab stops the clock, and it starts afresh when the tab returns.
   */
  function startClock(mine: Attempt) {
    clearTimeout(mine.timer);
    const testing = mine.results < SELF_TEST_RESULTS;
    if (document.hidden || !(testing ? mine.offered : mine.busy)) return;
    const [what, ms] = testing ? ['the self-test', selfTestMs] : ['a frame', frameMs];
    mine.timer = window.setTimeout(() => broke(mine, new Error(`${what} took over ${ms} ms`), testing), ms);
  }
  const onVisibility = () => {
    if (attempt) startClock(attempt);
  };
  document.addEventListener('visibilitychange', onVisibility);

  async function load() {
    report({ kind: 'loading', share: 0 });
    const missing = missingFeature();
    if (missing) {
      console.error(`Orbit eye model (check): ${missing}`);
      return report({ kind: 'failed', reason: missing });
    }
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
    if (!stopped) start('worker');
  }
  void load();

  return {
    async read(frame, t) {
      const mine = attempt;
      if (mine && !mine.offered) {
        mine.offered = true;
        startClock(mine);
      }
      if (!mine?.runner || !mine.loaded || mine.busy || !(t > lastT)) {
        frame.close();
        return null;
      }
      lastT = t;
      mine.busy = true;
      if (mine.results >= SELF_TEST_RESULTS) startClock(mine);
      try {
        const faces = await mine.runner.detect(frame, t);
        if (attempt !== mine) return null;
        mine.results += 1;
        if (mine.results >= SELF_TEST_RESULTS) clearTimeout(mine.timer);
        if (mine.results === SELF_TEST_RESULTS) {
          workerWorked ||= mine.path === 'worker';
          report({ kind: 'ready', path: mine.path });
        }
        return faces;
      } catch (error) {
        broke(mine, error);
        return null;
      } finally {
        mine.busy = false;
        // The worker closes a frame that it was handed. This closes one that never got there, and any read on the page.
        frame.close();
      }
    },
    moveToMainPage() {
      if (attempt?.path !== 'worker') return;
      end();
      report({ kind: 'restarting' });
      if (!stopped) start('main page');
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
