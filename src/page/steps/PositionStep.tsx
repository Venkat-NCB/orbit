import type { ModelStatus } from '../../sources/eyeModel.ts';
import { CameraPicture } from '../CameraPicture.tsx';
import { Heading } from '../Heading.tsx';
import { useSession, useSessionState } from '../useSession.ts';
import { downloadText } from '../words.ts';
import { LowRate } from '../LowRate.tsx';

const FAILED = {
  download: 'Download failed. Try again.',
  'no-webgl2': 'This browser lacks WebGL 2, which the eye reader needs. Try another browser.',
  'no-simd': 'This browser lacks WebAssembly SIMD, which the eye reader needs. Try another browser.',
  error: 'The eye reader could not run in this browser. Try again, or try another browser.',
};

function readerText(model: ModelStatus | null): string {
  switch (model?.kind) {
    case undefined:
      return 'Not started';
    case 'loading':
      return model.share < 1 ? `Downloading, ${Math.floor(model.share * 100)}%` : 'Starting';
    case 'restarting':
      return 'Restarting';
    case 'ready':
      return model.path === 'worker' ? 'Ready' : 'Ready, running on the page itself';
    case 'failed':
      return model.reason === 'download' && !navigator.onLine
        ? 'Offline before the eye model arrived. Try again when you are connected.'
        : FAILED[model.reason];
  }
}

const facesText = (faces: number | null) =>
  faces === null ? 'Not known yet' : ['No face in view', 'One face in view', 'Two faces, the nearer one is read'][faces];

export function PositionStep() {
  const session = useSession();
  const { video, model, faces, picturesPerSecond, readingsPerSecond, downloaded, paused } = useSessionState();
  return (
    <>
      <Heading>Sit where the camera sees you</Heading>
      <p>Keep your head still and let your eyes do the following.</p>
      <div className="position">
        {video ? (
          <CameraPicture video={video} />
        ) : (
          <div className="camera-frame camera-none">
            <p>{session.synthetic ? 'No camera is used. The readings are made up.' : 'No picture while the camera is off.'}</p>
          </div>
        )}
        <div>
          <dl className="facts">
            {!session.synthetic && (
              <>
                <dt>Eye reader</dt>
                <dd>{readerText(model)}</dd>
              </>
            )}
            <dt>Faces</dt>
            <dd>{facesText(faces)}</dd>
            {!session.synthetic && (
              <>
                <dt>Camera pictures a second</dt>
                <dd>{paused ? 'Paused' : (picturesPerSecond ?? 'Not known yet')}</dd>
              </>
            )}
            <dt>Eye readings a second</dt>
            <dd>
              {paused ? 'Paused' : (readingsPerSecond ?? 'Not known yet')}
              {!paused && <LowRate />}
            </dd>
            {downloaded && (
              <>
                <dt>Eye reader files</dt>
                <dd>{downloadText(downloaded)}</dd>
              </>
            )}
          </dl>
          <div className="actions">
            {model?.kind === 'failed' && (
              <button type="button" onClick={session.restartModel}>
                Try again
              </button>
            )}
            <button type="button" className="main" disabled={!session.isReady()} onClick={() => session.goTo('measure')}>
              Go on to measuring
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
