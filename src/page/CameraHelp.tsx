import type { ReactNode } from 'react';
import type { CameraProblem } from '../sources/camera.ts';
import { CopyLink } from './CopyLink.tsx';
import { useSessionState } from './useSession.ts';

const HELP: Record<CameraProblem, { title: string; body: ReactNode; copy?: boolean }> = {
  unsupported: {
    title: 'Open in your browser',
    body: 'This window has no camera feature. If you are inside an app, its menu, often marked with three dots, has “Open in browser”.',
    copy: true,
  },
  refused: {
    title: 'The camera is not allowed yet',
    body: 'Choose the camera or lock sign beside the page’s address, allow the camera, then try again.',
  },
  none: {
    title: 'No camera was found',
    body: 'Connect a camera, or switch it on, then try again.',
  },
  busy: {
    title: 'Another program is using the camera',
    body: 'Close the other program and try again.',
  },
  ended: {
    title: 'The camera stopped',
    body: 'Turn it on again to use your eyes.',
  },
};

/** What to do when the camera cannot start, or has not started yet. */
export function CameraHelp() {
  const { camera, problem, slowAnswer } = useSessionState();
  if (camera === 'asking') {
    return (
      <div className="notice" role="status">
        <p className="notice-title">Waiting for your answer to the camera question</p>
        {slowAnswer && (
          <>
            <p>If no question appeared, open this page in your browser.</p>
            <CopyLink />
          </>
        )}
      </div>
    );
  }
  const shown = problem ?? (camera === 'lost' ? 'ended' : null);
  if (!shown || camera === 'on') return null;
  const { title, body, copy } = HELP[shown];
  return (
    <div className="notice" role="alert">
      <p className="notice-title">{title}</p>
      <p>{body}</p>
      {copy && <CopyLink />}
    </div>
  );
}
