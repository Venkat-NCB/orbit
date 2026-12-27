export interface Target {
  id: string;
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  direction: 1 | -1;
  lapMs: number;
  startTime: number;
}

export type Path = Pick<Target, 'startAngle' | 'direction' | 'lapMs' | 'startTime'>;

export interface Reading {
  t: number;
  x: number;
  y: number;
  usable: boolean;
  blink: boolean;
  openness: number;
  head: { yaw: number; pitch: number; x: number; y: number };
  faceSize: number;
  faces: number;
  /** The library's own eye-look scores, recorded only. */
  look?: { x: number; y: number };
}

export type Smoothing = { kind: 'none' } | { kind: 'average'; ms: number } | { kind: 'oneEuro' };

export interface Measurement {
  restNoise: { x: number; y: number; rawX: number; rawY: number };
  openLevel: number;
  delayMs: number;
  travel: { x: number; y: number };
  faceSize: number;
  ratio: number;
}

export interface EngineConfig {
  windowShareOfLap: number;
  scoreNeeded: number;
  lead: number;
  fillMs: number;
  drainMs: number;
  holdMs: number;
  gate: 'travel' | 'resting' | 'off';
  releaseLevel: number;
  releaseMs: number;
  blinkHoldMs: number;
  blinkMarginMs: number;
  faceLostMs: number;
  smoothing: Smoothing;
}

export type State =
  | 'listening'
  | 'following'
  | 'close-call'
  | 'weak-signal'
  | 'head-moving'
  | 'lost-match'
  | 'blink'
  | 'face-lost'
  | 'paused';

export interface EngineOutput {
  t: number;
  state: State;
  /** The best-scoring dot, clear or not. */
  leader: string | null;
  lead: number;
  locked: string | null;
  evidence: Record<string, number>;
  scores: Record<string, number | null>;
  press: string | null;
  /** The peak the ring reached, only while the state is lost-match. */
  lostAt: number | null;
  readingsPerSecond: number;
}
