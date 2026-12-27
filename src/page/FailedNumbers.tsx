import { MIN_AGREEMENT, MIN_RATIO } from '../engine/measure.ts';
import type { FailedMeasurement } from '../lab/csv.ts';
import { twoPlaces } from './words.ts';

/** What a failed measurement found, so that the next one can be compared with it. */
export function FailedNumbers({ attempt }: { attempt: FailedMeasurement }) {
  const { failed, ratio, agreement, info } = attempt;
  return (
    <>
      <dl className="numbers facts-row">
        {ratio !== null && (
          <>
            <dt>Travel-to-noise ratio</dt>
            <dd>{twoPlaces(ratio)}</dd>
          </>
        )}
        {agreement !== null && (
          <>
            <dt>Best agreement with the dot</dt>
            <dd>{twoPlaces(agreement)}</dd>
          </>
        )}
        {info.picturesPerSecond !== null && (
          <>
            <dt>Camera pictures a second</dt>
            <dd>{info.picturesPerSecond.toFixed(0)}</dd>
          </>
        )}
        <dt>Eye readings a second</dt>
        <dd>{info.readingsPerSecond.toFixed(0)}</dd>
      </dl>
      <p className="explain">
        {ratio === null
          ? 'There was too little to work out how far your eyes travelled, or how well they agreed with the dot.'
          : `The ratio says how far your eyes travelled with the dot against how much a single reading wavers. It must be at least ${MIN_RATIO}. Agreement is 1 when the eyes match the dot exactly and near 0 when they do not. It must be at least ${MIN_AGREEMENT}.`}
        {failed === 'mirrored-picture' && ' Both numbers are what this page finds when it turns the picture back.'}
      </p>
    </>
  );
}
