import { describe, expect, test } from 'vitest';
import { planTask, summarise, type TaskKind, type TrialRow } from '../../src/lab/trials.ts';
import { PASSAGE } from '../../src/page/passage.ts';
import type { Run } from '../../src/page/session.ts';
import { browserName, downloadText, failedText, markText, outcomeText, plainDate } from '../../src/page/words.ts';

test('the download is given in megabytes only when the browser gives a size', () => {
  expect(downloadText({ transferred: 6_715_209, stored: 15_234_319 })).toBe('Downloaded 6.7 MB (15.2 MB unpacked)');
  for (const transferred of [0, 900]) {
    const text = downloadText({ transferred, stored: 15_234_319 });
    expect(text).toMatch(/^Nothing new.*15\.2 MB unpacked/);
    expect(text).not.toMatch(/\b0(\.0)? MB/);
  }
  expect(downloadText({ transferred: 0, stored: 0 })).toBe('This browser does not say how much it downloaded');
  expect(downloadText({ transferred: NaN, stored: 5 })).toBe('This browser does not say how much it downloaded');
});

test('the build date is written out', () => {
  expect(plainDate('2026-12-06')).toBe('6 Dec 2026');
});

test('a browser is named without its device', () => {
  const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';
  expect(browserName(chrome)).toBe('Chrome 149');
  expect(browserName(`${chrome} Edg/149.0.0.0`)).toBe('Edge 149');
  expect(browserName('Mozilla/5.0 (X11; Linux) Gecko/20100101 Firefox/150.0')).toBe('Firefox 150');
  expect(browserName('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15')).toBe('Safari 26');
  expect(browserName('something else')).toBe('another browser');
});

test('the passage is long enough for two minutes and never speaks of Orbit', () => {
  const text = PASSAGE.join(' ');
  expect(text.split(/\s+/).length).toBeGreaterThanOrEqual(450);
  expect(text).not.toMatch(/orbit|\u2014/i);
});

describe('why a measurement failed', () => {
  const rates = { picturesPerSecond: 30, answersPerSecond: 30, readingsPerSecond: 30, path: 'worker' as const };

  test('too few readings are put down to their cause', () => {
    expect(failedText('too-few-readings', { ...rates, picturesPerSecond: 12 })).toBe(
      'There were too few readings of your eyes. More light on your face may help. Then measure again.',
    );
    const busy = failedText('too-few-readings', { ...rates, answersPerSecond: 12 });
    expect(busy).toMatch(/This computer is busy\. .*Then measure again\.$/);
    expect(busy).not.toMatch(/light/);
    expect(failedText('too-few-readings', { ...rates, readingsPerSecond: 0 })).toMatch(/keeping your whole face in view/);
  });

  test('too few readings with no cause to be seen are put down to none', () => {
    expect(failedText('too-few-readings', rates)).toBe(
      'There were too few readings of your eyes, and the numbers show no reason. Keep your whole face in view, then measure again.',
    );
  });

  test('a mirrored picture is the camera’s doing, not the visitor’s', () => {
    expect(failedText('mirrored-picture', rates)).toBe(
      'Your camera seems to send a mirrored picture. Turn mirroring off in the camera’s settings, then measure again.',
    );
  });
});

test('a picture that may be mirrored names both causes', () => {
  expect(failedText('perhaps-mirrored', { picturesPerSecond: 30, answersPerSecond: 30, readingsPerSecond: 30, path: 'worker' as const })).toBe(
    'Your eyes were not clearly in step with the dot, or your camera sends a mirrored picture. Turn mirroring off if the camera’s settings have it, follow the dot itself, then measure again.',
  );
});

describe('what a run is said to have shown', () => {
  const row = (outcome: TrialRow['outcome']): TrialRow => ({ prompt: 1, named: null, pressed: null, outcome, timeMs: null });
  const run = (kind: TaskKind, outcomes: TrialRow['outcome'][], over: { source?: string; light?: string; eyesSeen?: number; readEnough?: boolean; picturesPerSecond?: number; answersPerSecond?: number } = {}) => {
    const plan = planTask(kind, 4, 1);
    const rows = outcomes.map(row);
    const interrupted = outcomes.includes('interrupted') ? 'hidden' : null;
    const info = { source: 'eyes', light: 'good', eyesSeen: 1, faceLostPrompts: [], picturesPerSecond: 30, answersPerSecond: 30, readingsPerSecond: 30, path: 'worker' as const, ...over };
    return { plan, rows, summary: summarise(rows, plan, { share: info.eyesSeen, readEnough: over.readEnough ?? true }), interrupted, info } as unknown as Run;
  };
  const nine = [...Array<'correct'>(9).fill('correct'), 'missed'] as const;

  test('a finished press run', () => {
    const r = run('press', [...nine]);
    expect(outcomeText(r)).toBe('9 of 10 correct, 0 wrong, 1 missed');
    expect(markText(r)).toBe('Meets the mark: at least 9 of 10 correct.');
  });

  test('a reading run', () => {
    expect(outcomeText(run('read', ['accidental']))).toBe('1 accidental press in 2 minutes');
    expect(markText(run('read', ['accidental', 'accidental']))).toBe('Does not meet the mark: no more than 1 accidental press.');
    expect(markText(run('look', []))).toBe('This task has no pass mark.');
  });

  test('an interrupted run gives its reason and no score', () => {
    const r = run('press', ['correct', 'interrupted']);
    expect(outcomeText(r)).toBe('Interrupted: the tab was hidden. 1 of 10 prompts were finished before that.');
    expect(markText(r)).toBe('An interrupted run is not held to the mark.');
  });

  test('a run without enough sight of the eyes gives the share and what may help, and no verdict', () => {
    for (const kind of ['press', 'read', 'look'] as const) {
      const text = markText(run(kind, kind === 'press' ? [...nine] : [], { eyesSeen: 0.799 }));
      expect(text).toBe(
        'Your eyes were seen for 79% of the task, which is not long enough to judge this run: it takes 80%. More light, and keeping your whole face in view, may help.',
      );
    }
  });

  test('the advice in that case goes by the cause', () => {
    const advice = (over: object) => markText(run('press', [...nine], { eyesSeen: 0.5, ...over }));
    expect(advice({ answersPerSecond: 12 })).toMatch(/it takes 80%\. This computer is busy\. Closing other programs/);
    expect(advice({ answersPerSecond: 12 })).not.toMatch(/light/);
    expect(advice({ picturesPerSecond: 12, answersPerSecond: 12 })).toMatch(/it takes 80%\. More light on your face may help\.$/);
  });

  test('a run read too seldom for any press says why, and gives no verdict', () => {
    for (const kind of ['press', 'read', 'look'] as const) {
      const text = markText(run(kind, [], { readEnough: false, answersPerSecond: 6 }));
      expect(text).toBe(
        'For most of this task your eyes were read too seldom for presses to be reliable, so this run cannot be judged. This computer is busy. Closing other programs and plugging the laptop in may help.',
      );
    }
    expect(markText(run('press', [], { readEnough: false, picturesPerSecond: 6, answersPerSecond: 6 }))).toMatch(
      /cannot be judged\. More light on your face may help\.$/,
    );
  });

  test('poor light and synthetic runs are not held to the mark', () => {
    expect(markText(run('press', [...nine], { light: 'poor' }))).not.toMatch(/eets/);
    expect(markText(run('press', [...nine], { source: 'synthetic' }))).toMatch(/^Synthetic signal/);
  });
});
