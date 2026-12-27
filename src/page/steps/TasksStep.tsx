import type { TaskKind } from '../../lab/trials.ts';
import { Choice } from '../Choice.tsx';
import { fits, SIZES, type DotCount, type Size } from '../geometry.ts';
import { Heading } from '../Heading.tsx';
import { LowRate } from '../LowRate.tsx';
import { useSession, useSessionState } from '../useSession.ts';
import { TASKS } from '../words.ts';

const KINDS: TaskKind[] = ['press', 'read', 'look', 'head'];
const COUNTS: DotCount[] = [2, 4, 6];
const LAPS = [2500, 3000, 4500, 6000];
const SIZE_NAMES: Record<Size, string> = { small: 'Small', medium: 'Medium', large: 'Large' };

export function TasksStep() {
  const session = useSession();
  const { settings, window: win } = useSessionState();
  const { kind, dots, lapMs, size, ring, light, halfLap } = settings;
  const fitsAtAll = (k: TaskKind, d: DotCount) => SIZES.some((s) => fits(k, d, s, win));
  const possible = KINDS.some((k) => COUNTS.some((d) => fitsAtAll(k, d)));
  const mustMeasure = session.needsMeasure();
  const { about, length } = TASKS[kind];

  if (!possible) {
    return (
      <>
        <Heading>Choose a task</Heading>
        <p className="notice">This window is too small for two dots. Make it larger to go on.</p>
      </>
    );
  }
  return (
    <>
      <Heading>Choose a task</Heading>
      <div className="choices">
        <Choice
          title="Task"
          value={kind}
          options={KINDS.map((k) => ({
            value: k,
            name: TASKS[k].name,
            closed: !fitsAtAll(k, k === 'read' ? 4 : 2) && 'Reading needs a larger window',
          }))}
          onChoose={(value) => session.choose({ kind: value })}
        />
        <p className="about-task">
          {about} Length: {length}.
        </p>
        <div className="choices-side">
          <Choice
            title="Dots"
            value={dots}
            options={COUNTS.map((d) => ({
              value: d,
              name: String(d),
              closed: kind === 'read' && d !== 4 ? 'Reading uses 4 dots' : !fitsAtAll(kind, d) && 'More dots need a larger window',
            }))}
            onChoose={(value) => session.choose({ dots: value })}
          />
          <Choice
            title="Seconds a lap"
            value={lapMs}
            options={LAPS.map((lap) => ({ value: lap, name: String(lap / 1000) }))}
            onChoose={(value) => session.choose({ lapMs: value })}
          />
          <Choice
            title="Orbit size"
            value={size}
            options={[...SIZES].reverse().map((s) => ({
              value: s,
              name: SIZE_NAMES[s],
              closed: !fits(kind, dots, s, win) && 'Larger orbits need a larger window',
            }))}
            onChoose={(value) => session.choose({ size: value })}
          />
          <Choice
            title="Ring"
            value={ring}
            options={[
              { value: 'orbit', name: 'On the orbit' },
              { value: 'label', name: 'Around the label' },
            ]}
            onChoose={(value) => session.choose({ ring: value })}
          />
          <Choice
            title="Window of readings"
            value={halfLap}
            options={[
              { value: false, name: 'A third of a lap', closed: dots === 6 && '6 dots need half a lap' },
              { value: true, name: 'Half a lap' },
            ]}
            onChoose={(value) => session.choose({ halfLap: value })}
          />
          <Choice
            title="Light in the room"
            value={light}
            options={[
              { value: 'good', name: 'Good' },
              { value: 'poor', name: 'Poor' },
            ]}
            onChoose={(value) => session.choose({ light: value })}
          />
        </div>
      </div>
      <p className="quiet">The ring shows evidence building up, not a probability. Esc stops a task.</p>
      <LowRate />
      <div className="actions">
        {mustMeasure ? (
          <>
            <button type="button" className="main" onClick={() => session.goTo('measure')}>
              Measure for these settings
            </button>
            <p>A new lap time or orbit size needs a new measurement.</p>
          </>
        ) : (
          <button type="button" className="main" disabled={!session.canStart()} onClick={session.startTask}>
            Start the task
          </button>
        )}
      </div>
    </>
  );
}
