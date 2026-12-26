import { BLINK_OPENNESS } from '../engine/measure.ts';
import type { Reading } from '../engine/types.ts';

export interface FacePoints {
  /** x as a share of frame width, y as a share of frame height. */
  points: { x: number; y: number }[];
  look: Record<string, number>;
  /** MediaPipe's facial transformation matrix, 4 by 4, column-major. */
  matrix: number[];
}

type Point = { x: number; y: number };
type Frame = { width: number; height: number };

/** Point numbers in the Face Landmarker mesh; left and right are as seen in the unmirrored picture. */
const EYES = [
  { left: 33, right: 133, iris: 468, top: 159, bottom: 145 },
  { left: 362, right: 263, iris: 473, top: 386, bottom: 374 },
];
const OUTER_LEFT = 33;
const OUTER_RIGHT = 263;

function pixel(face: FacePoints, index: number, frame: Frame): Point {
  const p = face.points[index];
  return p ? { x: p.x * frame.width, y: p.y * frame.height } : { x: NaN, y: NaN };
}

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

function outerSpan(face: FacePoints, frame: Frame): number {
  const span = distance(pixel(face, OUTER_LEFT, frame), pixel(face, OUTER_RIGHT, frame));
  return Number.isFinite(span) ? span : 0;
}

/** Where the iris sits against the eye's own corner line, in eye widths. */
function readEye(face: FacePoints, eye: (typeof EYES)[number], frame: Frame) {
  const at = (index: number) => pixel(face, index, frame);
  const left = at(eye.left);
  const right = at(eye.right);
  const iris = at(eye.iris);
  const width = distance(left, right);
  const along = { x: (right.x - left.x) / width, y: (right.y - left.y) / width };
  const from = { x: iris.x - left.x, y: iris.y - left.y };
  return {
    x: 0.5 - (from.x * along.x + from.y * along.y) / width,
    y: (from.y * along.x - from.x * along.y) / width,
    openness: distance(at(eye.top), at(eye.bottom)) / width,
  };
}

/** Degrees; yaw is positive as the face turns to the picture's right, pitch as it tips down. */
function headAngles(matrix: number[]): { yaw: number; pitch: number } {
  if (matrix.length !== 16 || !matrix.every(Number.isFinite)) return { yaw: 0, pitch: 0 };
  const [x, y, z] = matrix.slice(8, 11);
  const degrees = 180 / Math.PI;
  return { yaw: Math.atan2(x, z) * degrees, pitch: Math.atan2(-y, Math.hypot(x, z)) * degrees };
}

/**
 * The library's eight scores as one pair, with the signs of x and y in a Reading.
 * Its left and right are the visitor's own: the left eye looks in, and the right eye out, to look right.
 */
function lookScores(look: Record<string, number>): { x: number; y: number } | undefined {
  const pair = (a: string, b: string) => (look[a] + look[b]) / 2;
  const names = ['OutLeft', 'InRight', 'InLeft', 'OutRight', 'DownLeft', 'DownRight', 'UpLeft', 'UpRight'];
  if (!names.every((name) => Number.isFinite(look[`eyeLook${name}`]))) return undefined;
  return {
    x: pair('eyeLookInLeft', 'eyeLookOutRight') - pair('eyeLookOutLeft', 'eyeLookInRight'),
    y: pair('eyeLookDownLeft', 'eyeLookDownRight') - pair('eyeLookUpLeft', 'eyeLookUpRight'),
  };
}

function unusable(t: number, faces: number): Reading {
  return {
    t,
    x: 0,
    y: 0,
    usable: false,
    blink: false,
    openness: 0,
    head: { yaw: 0, pitch: 0, x: 0, y: 0 },
    faceSize: 0,
    faces,
  };
}

export function toReading(faces: FacePoints[], t: number, frame: Frame, openLevel: number | null): Reading {
  if (faces.length === 0) return unusable(t, 0);
  const face = faces.reduce((a, b) => (outerSpan(b, frame) > outerSpan(a, frame) ? b : a));

  const [first, second] = EYES.map((eye) => readEye(face, eye, frame));
  const x = (first.x + second.x) / 2;
  const y = (first.y + second.y) / 2;
  const openness = (first.openness + second.openness) / 2;
  const outerLeft = pixel(face, OUTER_LEFT, frame);
  const outerRight = pixel(face, OUTER_RIGHT, frame);
  const head = {
    ...headAngles(face.matrix),
    x: (outerLeft.x + outerRight.x) / 2 / frame.width,
    y: (outerLeft.y + outerRight.y) / 2 / frame.width,
  };
  const faceSize = distance(outerLeft, outerRight) / frame.width;
  const look = lookScores(face.look);

  const numbers = [x, y, openness, faceSize, head.x, head.y];
  if (!numbers.every(Number.isFinite)) return unusable(t, faces.length);
  return {
    t,
    x,
    y,
    usable: true,
    blink: openLevel !== null && openness < BLINK_OPENNESS * openLevel,
    openness,
    head,
    faceSize,
    faces: faces.length,
    ...(look && { look }),
  };
}
