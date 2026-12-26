import { Fragment, useEffect, useState } from 'react';
import { summarise } from '../lab/trials.ts';
import type { TaskShown } from './session.ts';
import { useLive, useSession, useSessionState } from './useSession.ts';

const hundredths = (value: number | null | undefined) => (value === null || value === undefined ? '–' : value.toFixed(2).replace('-', '−'));

function Scores({ task }: { task: TaskShown }) {
  const scores = useLive((live) => live.scores);
  const { measured } = useSessionState();
  const { correct, wrong, missed, accidental } = summarise(task.rows, task.plan, null);
  const counts = task.plan.kind === 'press'
    ? [['Correct', correct], ['Wrong', wrong], ['Missed', missed]]
    : [['Accidental presses', accidental]];
  return (
    <div className="scores">
      <table>
        <thead>
          <tr>
            <th scope="col">Dot</th>
            <th scope="col">Score</th>
            <th scope="col">Ring</th>
          </tr>
        </thead>
        <tbody>
          {task.targets.map(({ id }) => (
            <tr key={id} data-leads={scores?.leader === id}>
              <th scope="row">{id}</th>
              <td>{hundredths(scores?.scores[id])}</td>
              <td>{Math.round((scores?.evidence[id] ?? 0) * 100)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl>
        <dt>Lead</dt>
        <dd>{hundredths(scores?.lead)}</dd>
        <dt>Readings a second</dt>
        <dd>{scores ? scores.readingsPerSecond.toFixed(0) : '–'}</dd>
        <dt>Delay in use</dt>
        <dd>{measured!.result.delayMs} ms</dd>
      </dl>
      <dl aria-label="This run">
        {counts.map(([name, count]) => (
          <Fragment key={name}>
            <dt>{name}</dt>
            <dd>{count}</dd>
          </Fragment>
        ))}
      </dl>
    </div>
  );
}

/** The live scores, in their own column so that showing them moves no dot. */
export function ScorePanel({ task, width }: { task: TaskShown; width: number }) {
  const session = useSession();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    session.wantScores(shown);
    return () => session.wantScores(false);
  }, [session, shown]);
  return (
    <aside className="score-panel" style={{ width }} aria-label="Live scores">
      <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {shown ? 'Hide scores' : 'Show scores'}
      </button>
      {shown && <Scores task={task} />}
    </aside>
  );
}
