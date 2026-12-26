import { useLive } from './useSession.ts';
import { plainDate } from './words.ts';

/** Presses and changes of state are read out. The filling ring is not, because it would never stop talking. */
const spoken = (status: string) => (/ on\.$|^(Camera|The camera|Paused|Task|Restarting)/.test(status) ? status : '');

export function BottomBar() {
  const status = useLive((live) => live.status);
  return (
    <footer className="bar bottom-bar">
      <p className="status">{status}</p>
      <p className="unseen" role="status">
        {spoken(status)}
      </p>
      <p className="about">
        Build {__BUILD__}, {plainDate(__BUILD_DATE__)}
        <a href="#credits">Credits</a>
        <a href="#privacy">Privacy</a>
      </p>
    </footer>
  );
}
