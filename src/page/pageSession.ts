import { openCamera } from '../sources/camera.ts';
import { startEyeModel } from '../sources/eyeModel.ts';
import { createSession, type Session } from './session.ts';
import { browserName } from './words.ts';

export const windowSize = () => ({ width: window.innerWidth, height: window.innerHeight });

/** The session with the browser's own clock, camera and eye model. */
export function createPageSession(): Session {
  const query = new URLSearchParams(location.search);
  const opened = new Date().toISOString().slice(0, 19).replace('T', ' ');
  return createSession({
    input: query.get('input') === 'synthetic' ? 'synthetic' : 'camera',
    fast: query.get('fast') === '1',
    window: windowSize(),
    build: __BUILD__,
    browser: browserName(navigator.userAgent),
    now: () => performance.now(),
    every(ms, call) {
      const timer = setInterval(call, ms);
      return () => clearInterval(timer);
    },
    hidden: () => document.hidden,
    openCamera,
    startEyeModel,
    takeFrame: (video) => createImageBitmap(video),
    seed: () => Math.floor(Math.random() * 2 ** 32),
    runId: (count) => `${opened} run ${count}`,
  });
}

/** Lets the browser's own events reach the session. Returns a function that undoes it. */
export function connect(session: Session): () => void {
  const close = session.open();
  const onVisibility = () => (document.hidden ? session.tabHidden() : session.tabShown());
  const onResize = () => session.resized(windowSize());
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') session.pause();
  };
  const onLeave = (event: BeforeUnloadEvent) => {
    if (session.state.get().unexported) event.preventDefault();
  };
  document.addEventListener('visibilitychange', onVisibility);
  addEventListener('resize', onResize);
  addEventListener('keydown', onKey);
  addEventListener('beforeunload', onLeave);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    removeEventListener('resize', onResize);
    removeEventListener('keydown', onKey);
    removeEventListener('beforeunload', onLeave);
    close();
  };
}
