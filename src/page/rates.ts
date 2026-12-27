import type { Rates } from '../lab/csv.ts';

/** Fewer than this a second is worth a warning, of camera pictures as of eye readings. */
export const ENOUGH_A_SECOND = 20;
const ROLLING_MS = 2000;
const TOO_SOON_MS = 1000;

export type Known = Pick<Rates, 'path'> & { [Name in Exclude<keyof Rates, 'path'>]: number | null };
type Cause = 'light' | 'light or computer' | 'computer' | 'unseen';

const WHAT: Record<Cause, string> = {
  light: `Fewer than ${ENOUGH_A_SECOND} camera pictures a second.`,
  'light or computer': `Fewer than ${ENOUGH_A_SECOND} camera pictures a second.`,
  computer: `Fewer than ${ENOUGH_A_SECOND} eye readings a second.`,
  unseen: `Your eyes were found in fewer than ${ENOUGH_A_SECOND} pictures a second.`,
};
const ADVICE: Record<Cause, string> = {
  light: 'More light on your face may help.',
  'light or computer': 'More light on your face, or closing other programs, may help.',
  computer: 'This computer is busy. Closing other programs and plugging the laptop in may help.',
  unseen: 'More light, and keeping your whole face in view, may help.',
};

/** As shown, so that no warning stands beside a 20. */
const low = (rate: number | null) => rate !== null && Math.round(rate) < ENOUGH_A_SECOND;

/**
 * Why the eyes are read too seldom, if they are. A camera slows down in poor light, and does so before anything else can.
 * But a model that runs on the page itself also holds up the pictures, and Safari doesn't count those that it left out.
 */
export function slowCause({ picturesPerSecond, answersPerSecond, readingsPerSecond, path }: Known): Cause | null {
  if (low(picturesPerSecond)) return path === 'main page' ? 'light or computer' : 'light';
  if (low(answersPerSecond)) return 'computer';
  return low(readingsPerSecond) ? 'unseen' : null;
}

export function slowText(rates: Known): string | null {
  const cause = slowCause(rates);
  return cause && `${WHAT[cause]} ${ADVICE[cause]}`;
}

/** What may help when the eyes were not seen well enough, whatever the rates show. */
export const adviceFor = (rates: Known): string => ADVICE[slowCause(rates) ?? 'unseen'];

/** How often something happens, over the last two seconds. */
export function createRollingRate() {
  let since: number | null = null;
  let before = 0;
  let times: number[] = [];
  const forgetOld = (now: number) => (times = times.filter((t) => now - t <= ROLLING_MS));
  return {
    reset() {
      since = null;
      times = [];
    },
    /**
     * `count` may be 0, which only starts the clock. The first call counts for one at most. Several at once are spread
     * over the time since the call before, so that those from before the last two seconds are left out.
     */
    add(now: number, count = 1) {
      const some = since === null ? Math.min(count, 1) : count;
      for (let i = 1; i <= some; i++) times.push(before + ((now - before) * i) / some);
      forgetOld(now);
      since ??= now;
      before = now;
    },
    rate(now: number): number | null {
      forgetOld(now);
      if (since === null || now - since < TOO_SOON_MS) return null;
      return times.length / (Math.min(ROLLING_MS, now - since) / 1000);
    },
  };
}

/** How often pictures came between the first and the last one. */
export function createMeter() {
  let first: number | null = null;
  let last = 0;
  let count = 0;
  return {
    add(t: number, arrived: number) {
      if (first === null) first = t;
      else count += arrived;
      last = t;
    },
    rate: (): number | null => (first === null || last === first ? null : (count * 1000) / (last - first)),
  };
}
