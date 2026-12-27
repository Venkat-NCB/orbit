import { useState } from 'react';
import { Choice } from '../Choice.tsx';
import { Heading } from '../Heading.tsx';
import { ExportRaw } from '../ExportRaw.tsx';
import { fileStart, saveFile } from '../saveFile.ts';
import { useSession, useSessionState } from '../useSession.ts';
import { faceLostText, failedCount, markText, outcomeText, percent, runTitle } from '../words.ts';

const COMFORT = [1, 2, 3, 4, 5];

export function ResultsStep() {
  const session = useSession();
  const { runs, unexported, failedMeasurements } = useSessionState();
  const [chosen, setChosen] = useState(runs.length - 1);
  const run = runs[chosen];
  const { comfort, note, light } = run.info;
  return (
    <>
      <Heading>{outcomeText(run)}</Heading>
      <p>
        Run {chosen + 1}: {runTitle(run)}, {run.info.lapMs / 1000} seconds a lap, {light} light. {markText(run)}
      </p>
      <dl className="numbers facts-row">
        <dt>Eye readings a second</dt>
        <dd>{run.info.readingsPerSecond.toFixed(0)}</dd>
        <dt>Eyes seen while the dots moved</dt>
        <dd>{run.info.eyesSeen === null ? 'The dots never moved' : `${percent(run.info.eyesSeen)}% of the time`}</dd>
        <dt>Face lost</dt>
        <dd>{faceLostText(run)}</dd>
      </dl>
      <div className="choices">
        <Choice
          title="Comfort in this run"
          value={comfort}
          options={COMFORT.map((n) => ({ value: n, name: String(n) }))}
          onChoose={(value) => session.rate(chosen, value)}
        />
        <p className="about-task">1 is not comfortable at all, 5 is very comfortable.</p>
        <label className="choice">
          <span className="choice-title">Note on light and glasses</span>
          <textarea rows={2} value={note} onChange={(event) => session.note(chosen, event.target.value)} />
        </label>
      </div>
      <div className="actions">
        <button type="button" className="main" onClick={() => session.goTo('tasks')}>
          Next task
        </button>
        <button type="button" onClick={() => saveFile(`${fileStart(session.synthetic)}-results.csv`, 'text/csv', session.exportCsv())}>
          Export CSV
        </button>
        <ExportRaw />
      </div>
      <p className="quiet">
        Nothing is saved unless you export it. {unexported ? 'These runs are not in a CSV yet.' : 'The last CSV holds every run.'}
        {failedMeasurements.length > 0 && ` The raw eye numbers also hold ${failedCount(failedMeasurements.length)}.`}
      </p>
      {runs.length > 1 && (
        <table className="runs">
          <caption>All runs since this page was opened</caption>
          <thead>
            <tr>
              <th scope="col">Run</th>
              <th scope="col">Task</th>
              <th scope="col">Outcome</th>
              <th scope="col">Comfort</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r, i) => (
              <tr key={r.info.runId} data-chosen={i === chosen}>
                <td>
                  <button type="button" aria-pressed={i === chosen} aria-label={`Show run ${i + 1}`} onClick={() => setChosen(i)}>
                    {i + 1}
                  </button>
                </td>
                <td>{runTitle(r)}</td>
                <td>{outcomeText(r)}</td>
                <td>{r.info.comfort ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
