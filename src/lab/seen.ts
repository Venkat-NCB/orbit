import { STARTING } from '../engine/engine.ts';
import type { Reading } from '../engine/types.ts';
import type { Recording } from './csv.ts';

/** A reading speaks for the time since the one before it, but for this long at most. The rest of a longer gap is time unseen. */
const SPEAKS_FOR_MS = 250;

export interface Seen {
  /** The share of the time with moving dots in which the eyes could be read, or null if no dot moved. */
  share: number | null;
  /** The prompts in which the face, or open eyes, were gone for a second or more. A task without prompts counts as 0. */
  lostPrompts: number[];
}

/** The stretches in which the dots moved, one for each prompt. */
function liveStretches(events: Recording['events'], hasPrompts: boolean) {
  const stretches: { prompt: number; from: number; to: number }[] = [];
  let open: { prompt: number; from: number } | null = null;
  let count = 0;
  for (const event of events) {
    const ends = 'targets' in event || ('mark' in event && event.mark === 'interrupted');
    if (!ends) continue;
    if (open && event.t > open.from) stretches.push({ ...open, to: event.t });
    open = null;
    if ('targets' in event && event.targets.length > 0) {
      count += 1;
      open = { prompt: hasPrompts ? count : 0, from: event.targets[0].startTime };
    }
  }
  return stretches;
}

/** How well the eyes were seen in a task, from its readings and events alone, so that a replay finds the same. */
export function eyesSeen(readings: Reading[], events: Recording['events'], hasPrompts: boolean): Seen {
  const stretches = liveStretches(events, hasPrompts);
  const lost = new Set<number>();
  let total = 0;
  for (const { from, to } of stretches) total += to - from;

  let seen = 0;
  let at = 0;
  let before = -Infinity;
  let goneSince: number | null = null;
  for (const r of readings) {
    while (at < stretches.length && stretches[at].to <= before) at += 1;
    const readable = r.usable && !r.blink;
    if (readable) goneSince = null;
    else goneSince ??= r.t;
    if (readable) {
      const from = Math.max(before, r.t - SPEAKS_FOR_MS);
      for (let i = at; i < stretches.length && stretches[i].from < r.t; i++) {
        seen += Math.max(0, Math.min(r.t, stretches[i].to) - Math.max(from, stretches[i].from));
      }
    }
    if (goneSince !== null && r.t - goneSince >= STARTING.faceLostMs) {
      const during = stretches.find(({ from, to }) => r.t >= from && r.t <= to);
      if (during) lost.add(during.prompt);
    }
    before = r.t;
  }
  return { share: total > 0 ? seen / total : null, lostPrompts: [...lost] };
}
