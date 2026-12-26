import { useMemo } from 'react';
import type { Target } from '../../engine/types.ts';
import { Dot } from '../Dot.tsx';
import { ExportRaw } from '../ExportRaw.tsx';
import { FailedNumbers } from '../FailedNumbers.tsx';
import { frame, placeDots, RADIUS, type Box } from '../geometry.ts';
import { Heading } from '../Heading.tsx';
import { slowText } from '../rates.ts';
import { useSession, useSessionState } from '../useSession.ts';
import { failedCount, failedText, STOPPED } from '../words.ts';

const nothing = () => {};

function Measuring({ target, radius, win }: { target: Target | null; radius: number; win: Box }) {
  const centre = useMemo(() => placeDots(1, radius, frame(win).stage)![0], [radius, win]);
  if (!target) return <div className="still-mark" style={{ left: centre.cx, top: centre.cy }} aria-hidden="true" />;
  return (
    <div className="lone-dot">
      <Dot target={target} label="" evidence={0} pressed={false} ring="orbit" onPress={nothing} />
    </div>
  );
}

export function MeasureStep() {
  const session = useSession();
  const { measuring, measured, measureFailed, failedMeasurements, settings, window: win } = useSessionState();
  if (measuring) return <Measuring target={measuring.target} radius={RADIUS[settings.size]} win={win} />;

  const ready = session.isReady();
  const kept = failedMeasurements.length > 0 && (
    <p className="quiet">
      The raw eye numbers hold {failedCount(failedMeasurements.length)}, kept only until you close this page.
    </p>
  );
  if (measured && !session.needsMeasure()) {
    const { result, rates } = measured;
    const slow = slowText(rates);
    return (
      <>
        <Heading>What was measured</Heading>
        <dl className="numbers">
          <dt>Travel-to-noise ratio</dt>
          <dd>{result.ratio.toFixed(1)}</dd>
          <dt>Eye delay</dt>
          <dd>{result.delayMs} ms</dd>
          <dt>Eye readings a second</dt>
          <dd>{rates.readingsPerSecond.toFixed(0)}</dd>
        </dl>
        <p className="explain">
          The ratio says how far your eyes travelled with the dot against how much a single reading wavers. In synthetic
          tests with simple noise, following was dependable from roughly 5 to 10 upwards. You can go on with any ratio.
        </p>
        {slow && <p className="warning">{slow}</p>}
        <div className="actions">
          <button type="button" className="main" onClick={() => session.goTo('tasks')}>
            Go on to the tasks
          </button>
          <button type="button" disabled={!ready} onClick={session.startMeasure}>
            Measure again
          </button>
          {kept && <ExportRaw />}
        </div>
        {kept}
      </>
    );
  }

  const attempt = measureFailed && measureFailed !== 'stopped' ? failedMeasurements.at(-1) : undefined;
  return (
    <>
      <Heading>Measure your eyes with one dot</Heading>
      {measureFailed ? (
        <>
          <div className="notice" role="alert">
            <p>{attempt ? failedText(attempt.failed, attempt.info) : STOPPED}</p>
          </div>
          {attempt && <FailedNumbers attempt={attempt} />}
        </>
      ) : (
        measured && <p className="notice">The lap time or orbit size has changed, so your eyes need a new measurement.</p>
      )}
      <ol className="plan">
        <li>Look straight at the still mark, and stay on it for about 4 seconds.</li>
        <li>A dot appears. Find it before it starts to move.</li>
        <li>Follow the dot with your eyes for 6 seconds. Keep your head still.</li>
      </ol>
      <p className="quiet">
        One lap takes {settings.lapMs / 1000} seconds and the orbit is {settings.size}.
        {!kept && ' The numbers are kept only until you close this page.'}
      </p>
      <div className="actions">
        <button type="button" className="main" disabled={!ready} onClick={session.startMeasure}>
          {measureFailed ? 'Measure again' : 'Start measuring'}
        </button>
        {kept && <ExportRaw />}
      </div>
      {kept}
    </>
  );
}

