export type CameraProblem = 'unsupported' | 'refused' | 'none' | 'busy' | 'ended';

export interface Camera {
  video: HTMLVideoElement;
  stop(): void;
}

const CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 480 } },
};

const PROBLEMS: Record<string, CameraProblem> = {
  NotAllowedError: 'refused',
  SecurityError: 'refused',
  NotFoundError: 'none',
  OverconstrainedError: 'none',
  NotReadableError: 'busy',
  AbortError: 'busy',
};

/** A capture time further than this from the callback's own time is not on the page clock. */
const CAPTURE_TOLERANCE_MS = 1000;

/** Ends the latest opening, pending or open: only one is ever live. */
let cancelLatest: (() => void) | undefined;

/** One element for the whole session: it is never removed from the page. */
let shared: HTMLVideoElement | undefined;

function sessionVideo(): HTMLVideoElement {
  shared ??= Object.assign(document.createElement('video'), {
    muted: true,
    playsInline: true,
    autoplay: true,
    className: 'orbit-camera',
  });
  if (!shared.isConnected) document.body.append(shared);
  return shared;
}

function endTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

/**
 * Hears of each new camera picture, taken at `t`. `arrived` counts it together with those that came since the last call
 * and were never shown to the page, because the page was busy.
 */
export type OnFrame = (video: HTMLVideoElement, t: number, arrived: number) => void;

/** Calls `onFrame` for each new camera picture until the returned function is called. */
function watchFrames(video: HTMLVideoElement, onFrame: OnFrame): () => void {
  let stopped = false;
  let handle = 0;
  let last = -Infinity;
  let counted: number | undefined;
  const deliver = (t: number, presented?: number) => {
    if (t <= last) return;
    last = t;
    const missed = presented !== undefined && counted !== undefined ? presented - counted - 1 : 0;
    counted = presented;
    onFrame(video, t, 1 + Math.max(0, missed));
  };

  if ('requestVideoFrameCallback' in video) {
    const next: VideoFrameRequestCallback = (now, { captureTime, presentedFrames }) => {
      if (stopped) return;
      handle = video.requestVideoFrameCallback(next);
      // NaN and a missing time both fail this comparison.
      deliver(Math.abs(captureTime! - now) <= CAPTURE_TOLERANCE_MS ? captureTime! : now, presentedFrames);
    };
    handle = video.requestVideoFrameCallback(next);
    return () => {
      stopped = true;
      video.cancelVideoFrameCallback(handle);
    };
  }

  const element = video as HTMLVideoElement;
  let shown = 0;
  const next = (now: number) => {
    if (stopped) return;
    handle = requestAnimationFrame(next);
    if (element.readyState < element.HAVE_CURRENT_DATA || element.currentTime === shown) return;
    shown = element.currentTime;
    deliver(now);
  };
  handle = requestAnimationFrame(next);
  return () => {
    stopped = true;
    cancelAnimationFrame(handle);
  };
}

/**
 * A video that shows no picture for this long, while the page draws freely, has its camera put on it again. Both tries
 * fit into the two seconds after which the page takes the camera for lost.
 */
const STUCK_MS = 500;
/** The most that one drawing counts for, so that a page that is held up is not taken for a video that is stuck. */
const DRAWING_MS = 100;
/** A video that shows this many pictures, with no longer wait than this between them, is going again. */
const GOING = 10;
const PACE_MS = STUCK_MS / 2;
const TRIES = 2;

/**
 * Puts the camera on the video again if the video has stopped showing it, which WebKit's does now and then just after
 * it starts: the track is live and the video says that it plays, but no new picture comes. Only a few tries, because
 * a camera that has really stopped may give its last picture again each time.
 */
function keepShowing(video: HTMLVideoElement, stream: MediaStream): { showed(): void; stop(): void } {
  let silent = 0;
  let tries = 0;
  let pictures = 0;
  let last = performance.now();
  const next = (now: number) => {
    handle = requestAnimationFrame(next);
    // Without data or with a muted track there is no picture to miss yet, and the wait begins when that ends.
    const nothingToShow = video.readyState < video.HAVE_CURRENT_DATA || stream.getVideoTracks().some((track) => track.muted);
    silent = nothingToShow ? 0 : silent + Math.min(Math.max(0, now - last), DRAWING_MS);
    last = now;
    if (silent < STUCK_MS || tries === TRIES) return;
    silent = 0;
    pictures = 0;
    tries += 1;
    video.srcObject = null;
    video.srcObject = stream;
  };
  let handle = requestAnimationFrame(next);
  return {
    showed() {
      pictures = silent < PACE_MS ? pictures + 1 : 1;
      silent = 0;
      if (pictures >= GOING) tries = 0;
    },
    stop: () => cancelAnimationFrame(handle),
  };
}

/** Keeps the screen awake until the returned function is called, where the browser allows it. */
function keepAwake(): () => void {
  let stopped = false;
  let lock: WakeLockSentinel | undefined;
  const ask = async () => {
    try {
      const next = await navigator.wakeLock.request('screen');
      if (stopped) return await next.release();
      // Swapped with no await between, so every lock is either held here or being released.
      const previous = lock;
      lock = next;
      await previous?.release();
    } catch {
      // No wake lock here, or not now: the screen may dim.
    }
  };
  // The browser drops the lock when the tab is hidden.
  const onVisibility = () => {
    if (document.visibilityState === 'visible') void ask();
  };
  document.addEventListener('visibilitychange', onVisibility);
  void ask();
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', onVisibility);
    lock?.release().catch(() => {});
  };
}

/**
 * Opens the front camera, first ending any earlier opening. Resolves null after calling
 * `onProblem`, or without calling it when `signal` is aborted or a later call takes over
 * before the camera opens. Aborting later is the same as `stop()`.
 */
export async function openCamera(
  onFrame: OnFrame,
  onProblem: (p: CameraProblem) => void,
  signal?: AbortSignal,
): Promise<Camera | null> {
  cancelLatest?.();
  if (signal?.aborted) return null;
  if (!navigator.mediaDevices?.getUserMedia) {
    onProblem('unsupported');
    return null;
  }

  const opening = new AbortController();
  const cancel = () => opening.abort();
  signal?.addEventListener('abort', cancel);
  cancelLatest = cancel;
  const forget = () => signal?.removeEventListener('abort', cancel);

  const asked = navigator.mediaDevices.getUserMedia(CONSTRAINTS);
  let giveUp = () => {};
  const cancelled = new Promise<null>((resolve) => {
    giveUp = () => resolve(null);
    opening.signal.addEventListener('abort', giveUp);
  });
  let stream: MediaStream | null;
  try {
    stream = await Promise.race([asked, cancelled]);
  } catch (error) {
    forget();
    if (!opening.signal.aborted) onProblem(PROBLEMS[(error as Error).name] ?? 'busy');
    return null;
  } finally {
    opening.signal.removeEventListener('abort', giveUp);
  }
  if (!stream || opening.signal.aborted) {
    forget();
    // The answer may still be on its way; a camera that opens now is closed at once.
    asked.then(endTracks, () => {});
    return null;
  }

  const video = sessionVideo();
  video.srcObject = stream;
  const showing = keepShowing(video, stream);
  const stopFrames = watchFrames(video, (...frame) => {
    showing.showed();
    onFrame(...frame);
  });
  const letSleep = keepAwake();

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopFrames();
    showing.stop();
    letSleep();
    endTracks(stream);
    video.srcObject = null;
    opening.signal.removeEventListener('abort', stop);
    forget();
  };
  const onEnded = () => {
    if (stopped) return;
    stop();
    onProblem('ended');
  };
  for (const track of stream.getTracks()) track.addEventListener('ended', onEnded);
  opening.signal.addEventListener('abort', stop);

  return { video, stop };
}
