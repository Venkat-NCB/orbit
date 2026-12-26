import { useRef } from 'react';
import { flushSync } from 'react-dom';
import type { SessionState, Step } from './session.ts';
import { TaskLine } from './TaskLine.tsx';
import { useSession, useSessionState } from './useSession.ts';

const INDICATOR = { off: 'Camera off', lost: 'Camera off', asking: 'Waiting for the camera', on: 'Camera on' };

const PLACES: [Exclude<Step, 'start' | 'running'>, string, (s: SessionState) => boolean][] = [
  ['position', 'Position', () => true],
  ['measure', 'Measure', () => true],
  ['tasks', 'Tasks', (s) => s.measured !== null || s.runs.length > 0],
  ['results', 'Results', (s) => s.runs.length > 0],
];

/** `plain` leaves out the way between the steps, for the pages that are only read. */
export function TopBar({ plain }: { plain: boolean }) {
  const session = useSession();
  const state = useSessionState();
  const { step, camera, paused, measuring } = state;
  const started = step !== 'start';
  const under = step === 'running' || measuring !== null;
  const turnOn = useRef<HTMLButtonElement>(null);
  const stop = () => {
    flushSync(session.stopCamera);
    // The button just pressed has gone. The way back takes the focus, ahead of any heading that has just appeared.
    (turnOn.current ?? document.querySelector<HTMLButtonElement>('.start .main'))?.focus();
  };
  const canPause = session.synthetic ? started : camera === 'on';
  return (
    <header className="bar top-bar">
      <div className="controls">
        <p className="indicator" data-on={camera === 'on'}>
          {INDICATOR[camera]}
          {paused && !session.synthetic && ', paused'}
        </p>
        {session.synthetic && <p className="synthetic">Synthetic signal: not a person</p>}
        {(camera === 'on' || camera === 'asking') && (
          <button type="button" onClick={stop}>
            Stop camera
          </button>
        )}
        {started && !session.synthetic && (camera === 'off' || camera === 'lost') && (
          <button ref={turnOn} type="button" onClick={() => void session.turnOn()}>
            Turn on the camera
          </button>
        )}
        {canPause && (
          <button type="button" onClick={paused ? session.resume : session.pause}>
            {paused ? 'Resume' : 'Pause'}
          </button>
        )}
      </div>
      {!plain && under && <TaskLine />}
      {!plain && started && !under && (
        <nav aria-label="Steps">
          {PLACES.map(([place, name, open], i) => (
            <button
              key={place}
              type="button"
              className="place"
              aria-current={step === place ? 'step' : undefined}
              disabled={!open(state)}
              onClick={() => session.goTo(place)}
            >
              <span className="place-number">{i + 1}</span> {name}
            </button>
          ))}
        </nav>
      )}
    </header>
  );
}
