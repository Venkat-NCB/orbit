import { useMemo } from 'react';
import type { Target } from '../../engine/types.ts';
import { Dot } from '../Dot.tsx';
import { frame, passageBox } from '../geometry.ts';
import { PASSAGE } from '../passage.ts';
import { ScorePanel } from '../ScorePanel.tsx';
import type { TaskShown } from '../session.ts';
import { useLive, useSession, useSessionState } from '../useSession.ts';

const FAR_OFF_MS = 1e8;

/** The same dots, standing still where they are now: only the drawing stops, and the engine is not listening then. */
function stopped(targets: Target[], now: number): Target[] {
  return targets.map((target) => {
    const turned = (Math.max(0, now - target.startTime) / target.lapMs) * 360;
    return { ...target, startAngle: target.startAngle + target.direction * turned, startTime: now + FAR_OFF_MS };
  });
}

function Dots({ task }: { task: TaskShown }) {
  const session = useSession();
  const { evidence, pressed, closeCall, faceLost } = useLive((live) => live);
  const { targets, ring } = task;
  const shown = useMemo(() => (faceLost ? stopped(targets, performance.now()) : targets), [targets, faceLost]);
  return shown.map((target) => (
    <Dot
      key={target.id}
      target={target}
      label={target.id}
      evidence={evidence[target.id] ?? 0}
      pressed={pressed === target.id}
      closeCall={closeCall.includes(target.id)}
      ring={ring}
      onPress={session.pressedByHand}
    />
  ));
}

export function RunningStep() {
  const { task, window: win } = useSessionState();
  const { panel, stage } = frame(win);
  const passage = task!.plan.kind === 'read' && passageBox(task!.radius, stage);
  return (
    <>
      <Dots task={task!} />
      {passage && (
        // Reachable with Tab, so that it can be scrolled from the keyboard.
        <div className="passage" style={passage} tabIndex={0} role="region" aria-label="Passage to read">
          {PASSAGE.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>
      )}
      {panel > 0 && <ScorePanel task={task!} width={panel} />}
    </>
  );
}
