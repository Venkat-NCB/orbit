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

/** Calls `onFrame` for each new camera picture until the returned function is called. */
function watchFrames(video: HTMLVideoElement, onFrame: (video: HTMLVideoElement, t: number) => void): () => void {
  let stopped = false;
  let handle = 0;
  let last = -Infinity;
  const deliver = (t: number) => {
    if (t <= last) return;
    last = t;
    onFrame(video, t);
  };

  if ('requestVideoFrameCallback' in video) {
    const next: VideoFrameRequestCallback = (now, { captureTime }) => {
      if (stopped) return;
      handle = video.requestVideoFrameCallback(next);
      // NaN and a missing time both fail this comparison.
      deliver(Math.abs(captureTime! - now) <= CAPTURE_TOLERANCE_MS ? captureTime! : now);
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

/** Keeps the screen awake until the returned function is called, where the browser allows it. */
function keepAwake(): () => void {
  let stopped = false;
  let lock: WakeLockSentinel | undefined;
  const ask = async () => {
    try {
      const next = await navigator.wakeLock.request('screen');
      if (stopped) return await next.release();
      await lock?.release();
      lock = next;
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
 * Opens the front camera. Resolves null after calling `onProblem`, or without calling it
 * when `signal` is aborted first. Aborting later is the same as `stop()`.
 */
export async function openCamera(
  onFrame: (video: HTMLVideoElement, t: number) => void,
  onProblem: (p: CameraProblem) => void,
  signal?: AbortSignal,
): Promise<Camera | null> {
  if (signal?.aborted) return null;
  if (!navigator.mediaDevices?.getUserMedia) {
    onProblem('unsupported');
    return null;
  }

  const asked = navigator.mediaDevices.getUserMedia(CONSTRAINTS);
  const aborted = new Promise<null>((resolve) => signal?.addEventListener('abort', () => resolve(null), { once: true }));
  let stream: MediaStream | null;
  try {
    stream = await Promise.race([asked, aborted]);
  } catch (error) {
    if (!signal?.aborted) onProblem(PROBLEMS[(error as Error).name] ?? 'busy');
    return null;
  }
  if (!stream || signal?.aborted) {
    // The answer may still be on its way; a camera that opens now is closed at once.
    asked.then(endTracks, () => {});
    return null;
  }

  const video = sessionVideo();
  video.srcObject = stream;
  const stopFrames = watchFrames(video, onFrame);
  const letSleep = keepAwake();

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopFrames();
    letSleep();
    endTracks(stream);
    // A later opening may have taken the element over.
    if (video.srcObject === stream) video.srcObject = null;
    signal?.removeEventListener('abort', stop);
  };
  const onEnded = () => {
    if (stopped) return;
    stop();
    onProblem('ended');
  };
  for (const track of stream.getTracks()) track.addEventListener('ended', onEnded);
  signal?.addEventListener('abort', stop);

  return { video, stop };
}
