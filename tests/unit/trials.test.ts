import { describe, expect, test } from 'vitest';
import { createTaskRun, LABELS, planTask, SEEN_ENOUGH, summarise } from '../../src/lab/trials.ts';
import type { TaskPlan, TrialRow } from '../../src/lab/trials.ts';

const SEEN = { share: 1, readEnough: true };

type Run = ReturnType<typeof createTaskRun>;
const other = (name: string) => LABELS.find((label) => label !== name)!;

/** Answers every prompt one second into its live phase; `null` lets it time out. */
function play(plan: TaskPlan, answers: ('right' | 'wrong' | null)[]): Run {
  const run = createTaskRun(plan, 0);
  let now = 0;
  answers.forEach((answer, i) => {
    now += 2000;
    run.tick(now);
    if (answer === null) {
      now += 10001;
      run.tick(now);
    } else {
      now += 1000;
      run.press(answer === 'right' ? plan.prompts[i] : other(plan.prompts[i]), now);
    }
  });
  return run;
}

const answers = (right: number) =>
  Array.from({ length: 10 }, (_, i) => (i < right ? ('right' as const) : ('wrong' as const)));

test('labels are in dot order', () => {
  expect(LABELS).toEqual(['Music', 'Lights', 'Notes', 'Door', 'Lamp', 'Rest']);
});

describe('planTask', () => {
  test('names ten prompts, never twice in a row, every dot at least once', () => {
    for (const dots of [2, 4, 6] as const) {
      for (let seed = 0; seed < 100; seed++) {
        const { prompts } = planTask('press', dots, seed);
        expect(prompts).toHaveLength(10);
        expect(new Set(prompts)).toEqual(new Set(LABELS.slice(0, dots)));
        prompts.slice(1).forEach((name, i) => expect(name).not.toBe(prompts[i]));
      }
    }
  });

  test('the seed alone decides the names', () => {
    expect(planTask('press', 4, 7)).toEqual(planTask('press', 4, 7));
    const sequences = new Set(Array.from({ length: 100 }, (_, s) => planTask('press', 4, s).prompts.join()));
    expect(sequences.size).toBeGreaterThan(90);
  });

  test('idle tasks have a fixed length, and reading names nothing', () => {
    expect(planTask('read', 4, 1)).toMatchObject({ prompts: [], lengthMs: 120000 });
    expect(planTask('look', 4, 1).lengthMs).toBe(60000);
    expect(planTask('head', 4, 1).lengthMs).toBe(120000);
  });

  test.each(['look', 'head'] as const)('%s names one of the shown dots, chosen by the seed', (kind) => {
    for (const dots of [2, 4, 6] as const) {
      const chosen = new Set<string>();
      for (let seed = 0; seed < 100; seed++) {
        const { prompts } = planTask(kind, dots, seed);
        expect(prompts).toHaveLength(1);
        expect(planTask(kind, dots, seed).prompts).toEqual(prompts);
        chosen.add(prompts[0]);
      }
      expect(chosen).toEqual(new Set(LABELS.slice(0, dots)));
    }
  });
});

describe('press task', () => {
  const plan = planTask('press', 4, 1);
  const [first, second] = plan.prompts;

  test('scores right, wrong and no press', () => {
    expect(play(plan, ['right', 'wrong', null]).rows()).toEqual([
      { prompt: 1, named: first, pressed: first, outcome: 'correct', timeMs: 1000 },
      { prompt: 2, named: second, pressed: other(second), outcome: 'wrong', timeMs: 1000 },
      { prompt: 3, named: plan.prompts[2], pressed: null, outcome: 'missed', timeMs: null },
    ]);
  });

  test('reports phase, name, number and change', () => {
    const run = createTaskRun(plan, 500);
    expect(run.tick(500)).toEqual({ phase: 'still', named: first, prompt: 1, changed: true });
    expect(run.tick(2499)).toEqual({ phase: 'still', named: first, prompt: 1, changed: false });
    expect(run.tick(2500)).toEqual({ phase: 'live', named: first, prompt: 1, changed: true });
    expect(run.tick(2533).changed).toBe(false);
    expect(run.press(first, 3000)).toEqual({ phase: 'still', named: second, prompt: 2, changed: true });
  });

  test('ignores a press in the still phase, including a second press on an answered prompt', () => {
    const run = createTaskRun(plan, 0);
    run.press(first, 1999);
    expect(run.rows()).toEqual([]);
    run.press(first, 2500);
    run.press(other(first), 2600);
    expect(run.rows()).toHaveLength(1);
    expect(run.rows()[0].outcome).toBe('correct');
  });

  test.each([9999, 10000])('counts a press %i ms into the live phase', (after) => {
    const run = createTaskRun(plan, 0);
    run.tick(2000);
    run.press(first, 2000 + after);
    expect(run.rows()).toMatchObject([{ outcome: 'correct', timeMs: after }]);
  });

  test.each([10001, 12500, 40000])('a press %i ms in, with no tick between, is missed and answers nothing', (after) => {
    const run = createTaskRun(plan, 0);
    run.tick(2000);
    const view = run.press(second, 2000 + after);
    expect(view).toMatchObject({ phase: 'still', prompt: 2 });
    expect(run.rows()).toMatchObject([{ prompt: 1, outcome: 'missed', pressed: null }]);
  });

  test('is done after the tenth prompt, and then changes nothing', () => {
    const run = play(plan, answers(10));
    expect(run.tick(1e6)).toMatchObject({ phase: 'done', named: null, prompt: 10, changed: false });
    run.press(first, 1e6);
    expect(run.interrupt(1e6).changed).toBe(false);
    expect(run.rows()).toHaveLength(10);
    expect(summarise(run.rows(), plan, SEEN).interrupted).toBe(false);
  });

  test('passes with 9 correct and not with 8', () => {
    expect(summarise(play(plan, answers(9)).rows(), plan, SEEN)).toEqual(
      { correct: 9, wrong: 1, missed: 0, accidental: 0, interrupted: false, seenEnough: true, readEnough: true, passes: true });
    expect(summarise(play(plan, answers(8)).rows(), plan, SEEN).passes).toBe(false);
  });

  test.each([2, 6] as const)('has no pass mark with %i dots', (dots) => {
    const plan = planTask('press', dots, 1);
    expect(summarise(play(plan, answers(10)).rows(), plan, SEEN).passes).toBeNull();
  });

  test('has no pass mark before the tenth prompt', () => {
    expect(summarise(play(plan, answers(10).slice(0, 9)).rows(), plan, SEEN).passes).toBeNull();
  });

  test('interrupted keeps finished rows and adds one interrupted row, even if the deadline has gone by', () => {
    const run = play(plan, ['right']);
    run.tick(5000);
    expect(run.interrupt(60000)).toMatchObject({ phase: 'done', changed: true });
    run.interrupt(60001);
    run.tick(90000);
    expect(run.rows()).toEqual([
      { prompt: 1, named: first, pressed: first, outcome: 'correct', timeMs: 1000 },
      { prompt: 2, named: second, pressed: null, outcome: 'interrupted', timeMs: null },
    ]);
    expect(summarise(run.rows(), plan, SEEN)).toEqual(
      { correct: 1, wrong: 0, missed: 0, accidental: 0, interrupted: true, seenEnough: true, readEnough: true, passes: null });
  });
});

describe('idle tasks', () => {
  function read(presses: number): Run {
    const run = createTaskRun(planTask('read', 4, 1), 0);
    run.tick(2000);
    for (let i = 1; i <= presses; i++) run.press('Door', 2000 + i * 100);
    run.tick(122001);
    return run;
  }

  test('one still phase, then live for the whole length', () => {
    const plan = planTask('look', 4, 1);
    const [label] = plan.prompts;
    const run = createTaskRun(plan, 0);
    expect(run.tick(0)).toEqual({ phase: 'still', named: label, prompt: 0, changed: true });
    expect(run.tick(2000)).toEqual({ phase: 'live', named: label, prompt: 0, changed: true });
    expect(run.tick(62000).phase).toBe('live');
    expect(run.tick(62001)).toEqual({ phase: 'done', named: null, prompt: 0, changed: true });
    expect(run.rows()).toEqual([]);
  });

  test.each(['look', 'head'] as const)('a press on the label %s names is still accidental', (kind) => {
    const plan = planTask(kind, 4, 1);
    const [label] = plan.prompts;
    const run = createTaskRun(plan, 0);
    run.press(label, 3000);
    expect(run.rows()).toEqual([{ prompt: 0, named: label, pressed: label, outcome: 'accidental', timeMs: 1000 }]);
  });

  test('every live press is accidental, timed from the start of the live phase', () => {
    const plan = planTask('head', 4, 1);
    const [label] = plan.prompts;
    const run = createTaskRun(plan, 0);
    run.press('Music', 1000);
    run.press('Door', 3000);
    run.press('Door', 3500);
    run.press('Music', 122001);
    expect(run.rows()).toEqual([
      { prompt: 0, named: label, pressed: 'Door', outcome: 'accidental', timeMs: 1000 },
      { prompt: 0, named: label, pressed: 'Door', outcome: 'accidental', timeMs: 1500 },
    ]);
    expect(run.tick(122001).phase).toBe('done');
  });

  test('reading passes with 1 accidental press and not with 2', () => {
    expect(summarise(read(0).rows(), planTask('read', 4, 1), SEEN).passes).toBe(true);
    expect(summarise(read(1).rows(), planTask('read', 4, 1), SEEN).passes).toBe(true);
    expect(summarise(read(2).rows(), planTask('read', 4, 1), SEEN)).toMatchObject({ accidental: 2, passes: false });
  });

  test.each(['look', 'head'] as const)('%s has no pass mark', (kind) => {
    expect(summarise([], planTask(kind, 4, 1), SEEN).passes).toBeNull();
  });

  test('an interrupted read has no pass mark', () => {
    const run = createTaskRun(planTask('read', 4, 1), 0);
    run.interrupt(30000);
    const rows: TrialRow[] = run.rows();
    expect(rows).toEqual([{ prompt: 0, named: null, pressed: null, outcome: 'interrupted', timeMs: null }]);
    expect(summarise(rows, planTask('read', 4, 1), SEEN)).toMatchObject({ interrupted: true, passes: null });
  });
});

test('a shortened still period moves the prompts and nothing else', () => {
  const run = createTaskRun(planTask('press', 4, 1), 0, 300);
  expect(run.tick(299).phase).toBe('still');
  expect(run.tick(300).phase).toBe('live');
  expect(run.tick(10300).prompt).toBe(1);
  expect(run.tick(10301).prompt).toBe(2);
});

describe('a run in which the eyes were not seen for long enough', () => {
  test.each(['press', 'read', 'look', 'head'] as const)('neither meets nor misses the mark in the %s task', (kind) => {
    const plan = planTask(kind, 4, 1);
    const rows = kind === 'press' ? play(plan, answers(10)).rows() : [];
    for (const share of [0, SEEN_ENOUGH - 0.001, null]) {
      expect(summarise(rows, plan, { ...SEEN, share })).toMatchObject({ seenEnough: false, passes: null });
    }
    expect(summarise(rows, plan, { ...SEEN, share: SEEN_ENOUGH })).toMatchObject({
      seenEnough: true,
      passes: kind === 'press' || kind === 'read' ? true : null,
    });
  });
});

test.each(['press', 'read'] as const)('a %s run read too seldom for any press neither meets nor misses the mark', (kind) => {
  const plan = planTask(kind, 4, 1);
  for (const rows of [[], kind === 'press' ? play(plan, answers(8)).rows() : []]) {
    expect(summarise(rows, plan, { ...SEEN, readEnough: false })).toMatchObject({ seenEnough: true, readEnough: false, passes: null });
  }
});
