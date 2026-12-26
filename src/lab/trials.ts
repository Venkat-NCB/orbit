export type TaskKind = 'press' | 'read' | 'look' | 'head';

export interface TaskPlan { kind: TaskKind; dots: 2 | 4 | 6; prompts: string[]; lengthMs: number }

export interface TrialRow {
  prompt: number;
  named: string | null;
  pressed: string | null;
  outcome: 'correct' | 'wrong' | 'missed' | 'accidental' | 'interrupted';
  timeMs: number | null;
}

export interface TaskView { phase: 'still' | 'live' | 'done'; named: string | null; prompt: number; changed: boolean }

/** In dot order. */
export const LABELS: readonly string[] = ['Music', 'Lights', 'Notes', 'Door', 'Lamp', 'Rest'];

export const PROMPTS = 10;
/** Dots stand still this long before each prompt. */
export const STILL_MS = 2000;
export const ANSWER_MS = 10000;
export const IDLE_MS = { read: 120000, look: 60000, head: 120000 };

export function planTask(kind: TaskKind, dots: 2 | 4 | 6, seed: number): TaskPlan {
  const labels = LABELS.slice(0, dots);
  if (kind === 'press') {
    return { kind, dots, prompts: names(labels, seed), lengthMs: PROMPTS * (STILL_MS + ANSWER_MS) };
  }
  const prompts = kind === 'read' ? [] : [labels[Math.floor(seeded(seed)() * labels.length)]];
  return { kind, dots, prompts, lengthMs: IDLE_MS[kind] };
}

function names(labels: string[], seed: number): string[] {
  const random = seeded(seed);
  for (;;) {
    const chosen: string[] = [];
    while (chosen.length < PROMPTS) {
      const free = labels.filter((label) => label !== chosen.at(-1));
      chosen.push(free[Math.floor(random() * free.length)]);
    }
    if (new Set(chosen).size === labels.length) return chosen;
  }
}

/** Mulberry32: numbers from 0 up to 1. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** `stillMs` is for shortened synthetic runs only. */
export function createTaskRun(plan: TaskPlan, startedAt: number, stillMs = STILL_MS) {
  const press = plan.kind === 'press';
  const liveMs = press ? ANSWER_MS : plan.lengthMs;
  const rows: TrialRow[] = [];
  let index = 0;
  let stillFrom = startedAt;
  let done = false;
  let shown: TaskView | undefined;

  const liveFrom = () => stillFrom + stillMs;
  const number = () => (press ? Math.min(index + 1, plan.prompts.length) : 0);
  const named = () => plan.prompts[index] ?? null;

  function record(outcome: TrialRow['outcome'], pressed: string | null, timeMs: number | null) {
    rows.push({ prompt: number(), named: named(), pressed, outcome, timeMs });
  }

  function nextPrompt(now: number) {
    index += 1;
    stillFrom = now;
    done = index === plan.prompts.length;
  }

  function expire(now: number) {
    if (done || now - liveFrom() <= liveMs) return;
    if (!press) {
      done = true;
      return;
    }
    record('missed', null, null);
    // From now, not from the deadline, so that the next still period is seen in full.
    nextPrompt(now);
  }

  function view(now: number): TaskView {
    const phase = done ? 'done' : now < liveFrom() ? 'still' : 'live';
    const name = done ? null : named();
    const changed = phase !== shown?.phase || name !== shown.named;
    shown = { phase, named: name, prompt: number(), changed };
    return shown;
  }

  return {
    tick(now: number): TaskView {
      expire(now);
      return view(now);
    },
    press(id: string, now: number): TaskView {
      expire(now);
      if (!done && now >= liveFrom()) {
        const timeMs = now - liveFrom();
        if (press) {
          record(id === named() ? 'correct' : 'wrong', id, timeMs);
          nextPrompt(now);
        } else {
          record('accidental', id, timeMs);
        }
      }
      return view(now);
    },
    // No expiry here: a lost camera stops the ticks, and that must not count as missed prompts.
    interrupt(now: number): TaskView {
      if (!done) {
        record('interrupted', null, null);
        done = true;
      }
      return view(now);
    },
    rows: (): TrialRow[] => [...rows],
  };
}

/** The least share of a task's live time in which the eyes must have been seen before the run can be judged. */
export const SEEN_ENOUGH = 0.8;

/** `seenShare` is null when no dot ever moved. */
export function summarise(rows: TrialRow[], plan: TaskPlan, seenShare: number | null) {
  const count = (outcome: TrialRow['outcome']) => rows.filter((row) => row.outcome === outcome).length;
  const correct = count('correct');
  const accidental = count('accidental');
  const interrupted = count('interrupted') > 0;
  const seenEnough = seenShare !== null && seenShare >= SEEN_ENOUGH;
  let passes: boolean | null = null;
  if (!interrupted && plan.kind === 'press' && plan.dots === 4 && rows.length === PROMPTS) passes = correct >= 9;
  if (!interrupted && plan.kind === 'read') passes = accidental <= 1;
  if (!seenEnough) passes = null;
  return { correct, wrong: count('wrong'), missed: count('missed'), accidental, interrupted, seenEnough, passes };
}
