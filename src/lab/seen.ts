import { MIN_READINGS, STARTING } from '../engine/engine.ts';
import type { Reading } from '../engine/types.ts';
import type { Recording } from './csv.ts';

/** A reading speaks for the time since the one before it, but for this long at most. The rest of a longer gap is time unseen. */
const SPEAKS_FOR_MS = 250;

export interface Seen {
  /** The share of the time with moving dots in which the eyes could be read, or null if no dot moved. */
  share: number | null;
  /** The prompts in which the face, or open eyes, were gone for a second or more. A task without prompts counts as 0. */
  lostPrompts: number[];
  /**
   * Whether the engine had enough readings in its window for at least half of the time in which it could have. Its ring
   * drains as fast as it fills, so with less than that even a perfect follower could press next to nothing.
   */
  readEnough: boolean;
}

/** The stretches in which the dots moved, one for each prompt. */
function liveStretches(events: Recording['events'], hasPrompts: boolean) {
  const stretches: { prompt: number; from: number; to: number; lapMs: number }[] = [];
  let open: { prompt: number; from: number; lapMs: number } | null = null;
  let count = 0;
  for (const event of events) {
    const ends = 'targets' in event || ('mark' in event && event.mark === 'interrupted');
    if (!ends) continue;
    if (open && event.t > open.from) stretches.push({ ...open, to: event.t });
    open = null;
    if ('targets' in event && event.targets.length > 0) {
      count += 1;
      const [{ startTime, lapMs }] = event.targets;
      open = { prompt: hasPrompts ? count : 0, from: startTime, lapMs };
    }
  }
  return stretches;
}

/** The time in which the engine's window could be full, and the part of it in which it held enough readings. */
function windowsFilled(readable: number[], stretches: ReturnType<typeof liveStretches>, windowShareOfLap: number) {
  let could = 0;
  let did = 0;
  for (const { from, to, lapMs } of stretches) {
    const windowMs = windowShareOfLap * lapMs;
    const fullFrom = from + windowMs;
    could += Math.max(0, to - fullFrom);
    const times = readable.filter((t) => t >= from && t <= to);
    let first = 0;
    for (const [i, t] of times.entries()) {
      while (t - times[first] > windowMs) first += 1;
      if (i === 0 || i - first + 1 < MIN_READINGS) continue;
      did += Math.max(0, t - Math.max(fullFrom, times[i - 1], t - SPEAKS_FOR_MS));
    }
  }
  return { could, did };
}

/** How well the eyes were seen in a task, from its readings and events alone, so that a replay finds the same. */
export function eyesSeen(
  readings: Reading[],
  events: Recording['events'],
  hasPrompts: boolean,
  windowShareOfLap: number,
): Seen {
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
  const readable = readings.filter((r) => r.usable && !r.blink).map((r) => r.t);
  const { could, did } = windowsFilled(readable, stretches, windowShareOfLap);
  return { share: total > 0 ? seen / total : null, lostPrompts: [...lost], readEnough: did >= could / 2 };
}
