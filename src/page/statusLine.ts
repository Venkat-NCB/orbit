import type { EngineOutput } from '../engine/types.ts';
import { adviceFor, slowCause, type Known } from './rates.ts';

export type InterruptReason = 'hidden' | 'camera-lost' | 'camera-off' | 'paused' | 'resized' | 'eye-reader' | 'left' | 'stood-still';

const UNCLEAR = 'I can’t see your eyes clearly.';
const TOO_SELDOM = 'I can’t read your eyes often enough.';
const FACE_LOST = 'I can’t see your face. Paused.';

/** In whole tens, rounded down, so that it never says full before the press. */
const wholeTens = (level: number) => Math.floor(level * 10 + 1e-6) * 10;

/** The line for one engine output, or null when the line should not change. */
export function engineLine(out: EngineOutput, seen: { lastFollowed: string | null; faces: number; rates: Known }): string | null {
  switch (out.state) {
    case 'following':
      return `Following ${out.leader}. Ring ${wholeTens(out.evidence[out.leader!])}% full.`;
    case 'close-call': {
      const [first, second] = closest(out);
      return `${first} or ${second}? Too close to call.`;
    }
    case 'weak-signal':
      return `${slowCause(seen.rates)?.includes('computer') ? TOO_SELDOM : UNCLEAR} ${adviceFor(seen.rates)}`;
    case 'head-moving':
      return 'Your head is moving. Try keeping it still.';
    case 'lost-match':
      return `${seen.lastFollowed} reached ${wholeTens(out.lostAt ?? 0)}%, then I lost the match.`;
    case 'face-lost':
      return FACE_LOST;
    case 'blink':
    case 'paused':
      return null;
    case 'listening':
      return seen.faces > 1
        ? 'I can see two faces. I am following the nearer one.'
        : 'Ready. Follow a dot to press its button.';
  }
}

/** The two best-scoring dots, the better one first. */
export function closest(out: EngineOutput): string[] {
  return Object.entries(out.scores)
    .sort(([, a], [, b]) => (b ?? -Infinity) - (a ?? -Infinity))
    .slice(0, 2)
    .map(([id]) => id);
}

/** The spec adds "Undo takes it back.", which would be untrue here: this page has no Undo. */
export const pressedLine = (label: string) => `${label} on.`;

export const PAUSED = 'Paused. The camera is on but I am not reading it.';
export const GETTING_READY = 'Getting the eye reader ready.';

export interface FrameState {
  camera: 'off' | 'asking' | 'on' | 'lost';
  paused: boolean;
  model: 'loading' | 'ready' | 'restarting' | 'failed' | null;
}

export function frameLine({ camera, paused, model }: FrameState): string {
  if (camera === 'lost') return 'The camera stopped. Turn it on again to use your eyes.';
  if (camera === 'off') return 'Camera off.';
  if (paused) return PAUSED;
  if (model === 'loading') return GETTING_READY;
  if (model === 'restarting') return 'Restarting the eye reader.';
  return '';
}

export const INTERRUPTED: Record<InterruptReason, string> = {
  hidden: 'the tab was hidden',
  'camera-lost': 'the camera stopped',
  'camera-off': 'the camera was turned off',
  paused: 'you paused',
  resized: 'the window changed size',
  'eye-reader': 'the eye reader had to restart',
  left: 'you opened another page',
  'stood-still': 'this page stood still for a while',
};

export const interruptedLine = (reason: InterruptReason) => `Task interrupted: ${INTERRUPTED[reason]}.`;

/**
 * What is read out: presses and changes of state. The filling ring is not, because it would never stop talking.
 * A lost face comes before all else, because then nothing the visitor does with their eyes can work.
 */
export function spokenLine(status: string, byHand: boolean): string {
  if (status === FACE_LOST) return status;
  if (byHand) return 'Pressed by hand, so not counted.';
  return / on\.$|^(Camera|The camera|Paused|Task|Restarting)/.test(status) ? status : '';
}

const HOLD_MS = 1000;
const sameMessage = (a: string, b: string) => a.replace(/\d+/g, '') === b.replace(/\d+/g, '');

/** Keeps each message on screen for at least a second. A changed number is not a new message. */
export function createStatusHold() {
  let shown = '';
  let since = -Infinity;
  let waiting: string | null = null;

  function reset(text: string, t: number): string {
    shown = text;
    since = t;
    waiting = null;
    return shown;
  }

  return {
    reset,
    /** Offers a message, or null for no change. Returns the one to show now. */
    say(text: string | null, t: number): string {
      if (text !== null && sameMessage(text, shown)) {
        shown = text;
        waiting = null;
      } else if (text !== null) {
        waiting = text;
      }
      if (waiting !== null && (shown === '' || t - since >= HOLD_MS)) reset(waiting, t);
      return shown;
    },
  };
}
