import { spokenLine } from './statusLine.ts';
import { useLive, useSessionState } from './useSession.ts';
import { plainDate } from './words.ts';

export function BottomBar() {
  const status = useLive((live) => live.status);
  const byHand = useSessionState().task?.byHand ?? false;
  return (
    <footer className="bar bottom-bar">
      <p className="status">{status}</p>
      <p className="unseen" role="status">
        {spokenLine(status, byHand)}
      </p>
      <p className="about">
        Build {__BUILD__}, {plainDate(__BUILD_DATE__)}
        <a href="#credits">Credits</a>
        <a href="#privacy">Privacy</a>
      </p>
    </footer>
  );
}
