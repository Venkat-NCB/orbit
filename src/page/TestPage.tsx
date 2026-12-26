import { useEffect, useState, useSyncExternalStore } from 'react';
import { BottomBar } from './BottomBar.tsx';
import { CameraHelp } from './CameraHelp.tsx';
import { Credits, Privacy } from './Credits.tsx';
import { frame } from './geometry.ts';
import { connect, createPageSession } from './pageSession.ts';
import { MeasureStep } from './steps/MeasureStep.tsx';
import { PositionStep } from './steps/PositionStep.tsx';
import { ResultsStep } from './steps/ResultsStep.tsx';
import { RunningStep } from './steps/RunningStep.tsx';
import { StartStep } from './steps/StartStep.tsx';
import { TasksStep } from './steps/TasksStep.tsx';
import { TopBar } from './TopBar.tsx';
import { SessionContext, useSession, useSessionState } from './useSession.ts';

const STEPS = {
  start: StartStep,
  position: PositionStep,
  measure: MeasureStep,
  tasks: TasksStep,
  running: RunningStep,
  results: ResultsStep,
};

function onHash(listener: () => void) {
  addEventListener('hashchange', listener);
  return () => removeEventListener('hashchange', listener);
}

function useReading(): 'credits' | 'privacy' | null {
  const hash = useSyncExternalStore(onHash, () => location.hash);
  return hash === '#credits' ? 'credits' : hash === '#privacy' ? 'privacy' : null;
}

function Page() {
  const session = useSession();
  const { step, camera, measuring, window: win } = useSessionState();
  const reading = useReading();
  useEffect(() => {
    if (reading) session.leave();
  }, [session, reading]);

  const { top, bottom } = frame(win);
  const still = !reading && (step === 'running' || measuring !== null);
  const Step = STEPS[step];
  const needsHelp = !session.synthetic && step !== 'start' && camera !== 'on';
  return (
    <div
      className={still ? 'page page-still' : 'page'}
      style={{ gridTemplateRows: still ? `${top}px 1fr ${bottom}px` : `minmax(${top}px, auto) 1fr minmax(${bottom}px, auto)` }}
    >
      <TopBar plain={reading !== null} />
      {reading ? (
        <main className="step">{reading === 'credits' ? <Credits /> : <Privacy />}</main>
      ) : (
        <main className={still ? 'stage' : 'step'}>
          {needsHelp && <CameraHelp />}
          <Step />
        </main>
      )}
      <BottomBar />
    </div>
  );
}

export function TestPage() {
  const [session] = useState(createPageSession);
  useEffect(() => connect(session), [session]);
  return (
    <SessionContext value={session}>
      <Page />
    </SessionContext>
  );
}
