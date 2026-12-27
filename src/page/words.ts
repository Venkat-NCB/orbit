import type { MeasureFailure } from '../engine/measure.ts';
import { SEEN_ENOUGH, type TaskKind } from '../lab/trials.ts';
import { adviceFor, slowCause } from './rates.ts';
import type { Rates } from '../lab/csv.ts';
import type { Run } from './session.ts';
import { INTERRUPTED } from './statusLine.ts';

export const TASKS: Record<TaskKind, { name: string; length: string; about: string }> = {
  press: {
    name: 'Press the named button',
    length: '10 prompts',
    about: 'Follow the dot of the button that is named. Each prompt waits up to 10 seconds.',
  },
  read: {
    name: 'Read while dots circle',
    length: '2 minutes',
    about: 'Read the passage and let the dots be. Every press is accidental.',
  },
  look: {
    name: 'Look without following',
    length: '1 minute',
    about: 'Look at the label that is named without following its dot. Every press is accidental.',
  },
  head: {
    name: 'Head movement',
    length: '2 minutes',
    about: 'Look at one label while you shift in your seat and nod slowly. Every press is accidental.',
  },
};

const FAILED: Record<Exclude<MeasureFailure, 'too-few-readings'>, string> = {
  'eyes-not-travelling':
    'Your eyes were not travelling with the dot. Follow the dot itself, keep your head still, then measure again.',
  'no-clear-delay':
    'Your eyes moved, but not clearly in step with the dot. Follow the dot, keep your head still, then measure again.',
  'perhaps-mirrored':
    'Your eyes were not clearly in step with the dot, or your camera sends a mirrored picture. Turn mirroring off if the camera’s settings have it, follow the dot itself, then measure again.',
  'mirrored-picture':
    'Your camera seems to send a mirrored picture. Turn mirroring off in the camera’s settings, then measure again.',
};
export const STOPPED = 'The measurement was stopped before it had finished. Measure again when you are ready.';

export function failedText(reason: MeasureFailure, rates: Rates): string {
  if (reason !== 'too-few-readings') return FAILED[reason];
  // The rates are those of the follow part. A page that stood still before it leaves no trace in them.
  if (slowCause(rates) === null) {
    return 'There were too few readings of your eyes, and the numbers show no reason. Keep your whole face in view, then measure again.';
  }
  return `There were too few readings of your eyes. ${adviceFor(rates)} Then measure again.`;
}

const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

/** Below this the browser only asked whether its own copy was still good. */
const CHECK_ONLY_BYTES = 10_000;

export function downloadText({ transferred, stored }: { transferred: number; stored: number }): string {
  if (!(stored > 0) || !Number.isFinite(transferred)) return 'This browser does not say how much it downloaded';
  if (transferred < CHECK_ONLY_BYTES) {
    return `Nothing new: this browser had kept the files, or does not give the size (${megabytes(stored)} unpacked)`;
  }
  return `Downloaded ${megabytes(transferred)} (${megabytes(stored)} unpacked)`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12-26` as `26 Dec 2026`. */
export function plainDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** A browser's name and main version, with nothing else about the device. */
export function browserName(userAgent: string): string {
  const names: [string, RegExp][] = [
    ['Edge', /Edg(?:e|A|iOS)?\/(\d+)/],
    ['Opera', /OPR\/(\d+)/],
    ['Samsung Internet', /SamsungBrowser\/(\d+)/],
    ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
    ['Chrome', /(?:Chrome|CriOS)\/(\d+)/],
    ['Safari', /Version\/(\d+).*Safari/],
  ];
  for (const [name, pattern] of names) {
    const found = pattern.exec(userAgent);
    if (found) return `${name} ${found[1]}`;
  }
  return 'another browser';
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function duration(ms: number): string {
  return ms >= 60_000 ? plural(ms / 60_000, 'minute', 'minutes') : plural(ms / 1000, 'second', 'seconds');
}

export const runTitle = ({ plan }: Pick<Run, 'plan'>) => `${TASKS[plan.kind].name}, ${plan.dots} dots`;

export function outcomeText({ plan, rows, summary, interrupted }: Pick<Run, 'plan' | 'rows' | 'summary' | 'interrupted'>): string {
  const accidental = plural(summary.accidental, 'accidental press', 'accidental presses');
  if (interrupted) {
    const before =
      plan.kind === 'press'
        ? `${rows.filter((row) => row.outcome !== 'interrupted').length} of ${plan.prompts.length} prompts were finished before that`
        : `${accidental} before that`;
    return `Interrupted: ${INTERRUPTED[interrupted]}. ${before}.`;
  }
  if (plan.kind !== 'press') return `${accidental} in ${duration(plan.lengthMs)}`;
  return `${summary.correct} of ${plan.prompts.length} correct, ${summary.wrong} wrong, ${summary.missed} missed`;
}

/** Rounded down, so that a number just short of a limit is not shown as the limit. */
export const twoPlaces = (value: number) => (Math.floor(value * 100 + 1e-9) / 100).toFixed(2).replace('-', '−');

/** Rounded down, so that a share just under the mark is not shown as the mark. */
export const percent = (share: number) => Math.floor(share * 100 + 1e-9);

export const failedCount = (count: number) => plural(count, 'failed measurement', 'failed measurements');

export function faceLostText({ plan, info }: Pick<Run, 'plan' | 'info'>): string {
  const { length } = info.faceLostPrompts;
  if (plan.kind !== 'press') return length > 0 ? 'Yes, for a second or more' : 'No';
  return length > 0 ? `In ${plural(length, 'prompt', 'prompts')} of ${plan.prompts.length}` : 'In no prompt';
}

/** The mark applies to a finished run in good light by a person. */
export function markText({ plan, summary, info }: Pick<Run, 'plan' | 'summary' | 'info'>): string {
  if (info.source === 'synthetic') return 'Synthetic signal, so this run says nothing about any person.';
  if (summary.interrupted) return 'An interrupted run is not held to the mark.';
  if (!summary.seenEnough) {
    return `Your eyes were seen for ${percent(info.eyesSeen ?? 0)}% of the task, which is not long enough to judge this run: it takes ${percent(SEEN_ENOUGH)}%. ${adviceFor(info)}`;
  }
  if (!summary.readEnough) {
    return `For most of this task your eyes were read too seldom for presses to be reliable, so this run cannot be judged. ${adviceFor(info)}`;
  }
  if (summary.passes === null) return 'This task has no pass mark.';
  if (info.light !== 'good') return 'The pass mark is for good light, so this run is reported beside it.';
  const mark = plan.kind === 'press' ? 'at least 9 of 10 correct' : 'no more than 1 accidental press';
  return `${summary.passes ? 'Meets' : 'Does not meet'} the mark: ${mark}.`;
}
