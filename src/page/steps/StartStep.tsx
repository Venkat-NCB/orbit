import { CameraHelp } from '../CameraHelp.tsx';
import { useSession, useSessionState } from '../useSession.ts';

export function StartStep() {
  const session = useSession();
  const { camera, problem } = useSessionState();
  const again = problem !== null && problem !== 'unsupported';
  return (
    <div className="start">
      <h1>Orbit: engine test page</h1>
      <p className="lead">A prototype under test. It may not work for you yet.</p>
      <p>
        Every button here has a dot circling it. Follow a dot with your eyes, its ring fills, and the button presses. This
        page measures how often that happens when you mean it, and how often when you do not.
      </p>
      <p>
        Orbit uses your camera to see your eyes move. The video stays on this device. Nothing is uploaded, recorded or
        stored. You can stop the camera at any time.
      </p>
      <p className="less-movement">
        Your device asks for less movement. Following a moving dot is how Orbit works, so dots move here only while you
        measure or run a task.
      </p>
      {session.synthetic ? (
        <button type="button" className="main" onClick={() => void session.turnOn()}>
          Start with the synthetic signal
        </button>
      ) : (
        <button type="button" className="main" disabled={camera === 'asking'} onClick={() => void session.turnOn()}>
          {again ? 'Try again' : 'Start with my camera'}
        </button>
      )}
      {!session.synthetic && <CameraHelp />}
    </div>
  );
}
