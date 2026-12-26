import { useSessionState } from './useSession.ts';

const MEASURING = {
  still: 'Look at the still mark.',
  settle: 'Now find the dot.',
  follow: 'Follow the dot with your eyes. Keep your head still.',
};

/** What the visitor should do now, read out when it changes. */
export function TaskLine() {
  const { task, measuring } = useSessionState();
  if (measuring) return <p className="task-line" role="status">{MEASURING[measuring.phase]}</p>;
  if (!task) return null;
  const { plan, view, byHand } = task;
  return (
    <div className="task-line">
      <p role="status">
        {plan.kind === 'press' && (
          <>
            Now press: <strong>{view.named}</strong>
          </>
        )}
        {plan.kind === 'read' && 'Read the passage, and scroll it as you need. Let the dots be.'}
        {plan.kind === 'look' && (
          <>
            Look at the label <strong>{view.named}</strong>. Do not follow its dot.
          </>
        )}
        {plan.kind === 'head' && (
          <>
            Look at the label <strong>{view.named}</strong>. Shift in your seat and nod slowly.
          </>
        )}
      </p>
      {plan.kind === 'press' && !byHand && (
        <p className="quiet">
          Prompt {view.prompt} of {plan.prompts.length}
        </p>
      )}
      {byHand && <p className="quiet">Pressed by hand, so not counted</p>}
    </div>
  );
}
