import { describe, expect, it } from 'vitest';
import { toReading, type FacePoints } from '../../src/sources/eyeSignal.ts';

type Pixel = { x: number; y: number };
type Frame = { width: number; height: number };
const WIDE: Frame = { width: 640, height: 480 };
const TALL: Frame = { width: 480, height: 640 };

/** A hand-made face in pixels: eyes 60 wide, lids 18 apart, irises moved by (dx, dy) from the middle. */
function pixels(dx = 0, dy = 0, lids = 18): Record<number, Pixel> {
  const points: Record<number, Pixel> = {};
  const eye = (left: number, right: number, iris: number, top: number, bottom: number, x: number) => {
    points[left] = { x, y: 240 };
    points[right] = { x: x + 60, y: 240 };
    points[iris] = { x: x + 30 + dx, y: 240 + dy };
    points[top] = { x: x + 30, y: 240 - lids / 2 };
    points[bottom] = { x: x + 30, y: 240 + lids / 2 };
  };
  eye(33, 133, 468, 159, 145, 160);
  eye(362, 263, 473, 386, 374, 300);
  return points;
}

const moved = (points: Record<number, Pixel>, how: (p: Pixel) => Pixel) =>
  Object.fromEntries(Object.entries(points).map(([i, p]) => [i, how(p)]));

const turned = (degrees: number) => (p: Pixel) => {
  const a = (degrees * Math.PI) / 180;
  const [x, y] = [p.x - 260, p.y - 240];
  return { x: 260 + x * Math.cos(a) - y * Math.sin(a), y: 240 + x * Math.sin(a) + y * Math.cos(a) };
};

function face(points: Record<number, Pixel>, frame = WIDE, over: Partial<FacePoints> = {}): FacePoints {
  const all = Array.from({ length: 478 }, (_, i) => {
    const p = points[i] ?? { x: 0, y: 0 };
    return { x: p.x / frame.width, y: p.y / frame.height };
  });
  return { points: all, look: {}, matrix: [], ...over };
}

const read = (points: Record<number, Pixel>, frame = WIDE, openLevel: number | null = null) =>
  toReading([face(points, frame)], 1000, frame, openLevel);

const unusable = (faces: number) => ({
  t: 1000,
  x: 0,
  y: 0,
  usable: false,
  blink: false,
  openness: 0,
  head: { yaw: 0, pitch: 0, x: 0, y: 0 },
  faceSize: 0,
  faces,
});

describe('toReading', () => {
  it('measures a centred face', () => {
    const r = read(pixels());
    expect(r).toMatchObject({ t: 1000, usable: true, blink: false, faces: 1 });
    expect(r.x).toBeCloseTo(0);
    expect(r.y).toBeCloseTo(0);
    expect(r.openness).toBeCloseTo(0.3);
    expect(r.faceSize).toBeCloseTo(200 / 640);
    expect(r.head.x).toBeCloseTo(260 / 640);
    expect(r.head.y).toBeCloseTo(240 / 640);
  });

  it('raises x as the iris moves toward the left of the picture, and y as it moves down', () => {
    expect(read(pixels(-6, 0)).x).toBeCloseTo(0.1);
    expect(read(pixels(6, 0)).x).toBeCloseTo(-0.1);
    expect(read(pixels(0, 3)).y).toBeCloseTo(0.05);
    expect(read(pixels(0, -3)).y).toBeCloseTo(-0.05);
  });

  it('averages the two eyes', () => {
    const points = { ...pixels(), 468: { x: 184, y: 246 } };
    const r = read(points);
    expect(r.x).toBeCloseTo(0.05);
    expect(r.y).toBeCloseTo(0.05);
  });

  it.each([
    ['rotated 15 degrees', turned(15)],
    ['rotated -15 degrees', turned(-15)],
    ['moved', (p: Pixel) => ({ x: p.x + 90, y: p.y - 70 })],
    ['scaled by 0.7', (p: Pixel) => ({ x: p.x * 0.7, y: p.y * 0.7 })],
  ])('reads the same eyes when the face is %s', (_, how) => {
    const before = read(pixels(-6, 3));
    const after = read(moved(pixels(-6, 3), how));
    expect(Math.abs(after.x - before.x)).toBeLessThan(0.005);
    expect(Math.abs(after.y - before.y)).toBeLessThan(0.005);
    expect(Math.abs(after.openness - before.openness)).toBeLessThan(0.005);
  });

  it('agrees between a wide and a tall frame', () => {
    const points = moved(pixels(-6, 3), turned(15));
    const wide = read(points, WIDE);
    const tall = read(points, TALL);
    expect(tall.x).toBeCloseTo(wide.x);
    expect(tall.y).toBeCloseTo(wide.y);
    expect(tall.openness).toBeCloseTo(wide.openness);
    expect(tall.faceSize * TALL.width).toBeCloseTo(wide.faceSize * WIDE.width);
    expect(tall.head.x * TALL.width).toBeCloseTo(wide.head.x * WIDE.width);
    expect(tall.head.y * TALL.width).toBeCloseTo(wide.head.y * WIDE.width);
  });

  it('reads the larger of two faces and counts both', () => {
    const small = face(moved(pixels(6, 0), (p) => ({ x: p.x * 0.5, y: p.y * 0.5 })));
    const large = face(pixels(-6, 0));
    for (const faces of [[small, large], [large, small]]) {
      const r = toReading(faces, 1000, WIDE, null);
      expect(r.faces).toBe(2);
      expect(r.x).toBeCloseTo(0.1);
    }
  });

  it('calls half-closed lids a blink only against an open level', () => {
    expect(read(pixels(0, 0, 9), WIDE, 0.3).blink).toBe(true);
    expect(read(pixels(0, 0, 12), WIDE, 0.3).blink).toBe(false);
    expect(read(pixels(0, 0, 9), WIDE, null).blink).toBe(false);
  });

  it('gives an unusable, finite reading when there is no face', () => {
    expect(toReading([], 1000, WIDE, 0.3)).toStrictEqual(unusable(0));
  });

  it.each([
    ['an eye of no width', { ...pixels(), 133: { x: 160, y: 240 } }],
    ['a point that is not a number', { ...pixels(), 468: { x: NaN, y: 240 } }],
  ])('gives an unusable, finite reading for %s', (_, points) => {
    expect(toReading([face(points)], 1000, WIDE, 0.3)).toStrictEqual(unusable(1));
  });

  it('gives an unusable reading for missing points or a frame of no size', () => {
    expect(toReading([{ points: [], look: {}, matrix: [] }], 1000, WIDE, 0.3)).toStrictEqual(unusable(1));
    expect(toReading([face(pixels())], 1000, { width: 0, height: 0 }, 0.3)).toStrictEqual(unusable(1));
  });

  it('never calls an unusable reading a blink, even with the lids closed', () => {
    const shut = pixels(0, 0, 1);
    expect(read(shut, WIDE, 0.3).blink).toBe(true);
    expect(read({ ...shut, 468: { x: NaN, y: 240 } }, WIDE, 0.3)).toMatchObject({ usable: false, blink: false });
    expect(toReading([], 1000, WIDE, 0.3)).toMatchObject({ usable: false, blink: false });
  });

  const column = (yaw: number, pitch: number, scale: number) => {
    const [a, b] = [(yaw * Math.PI) / 180, (pitch * Math.PI) / 180];
    // Column-major: turn about the upright axis after tipping about the sideways one.
    return [
      Math.cos(a), 0, -Math.sin(a), 0,
      Math.sin(a) * Math.sin(b), Math.cos(b), Math.cos(a) * Math.sin(b), 0,
      Math.sin(a) * Math.cos(b), -Math.sin(b), Math.cos(a) * Math.cos(b), 0,
      5, -3, -40, 1,
    ].map((v, i) => (i < 12 ? v * scale : v));
  };
  const head = (matrix: number[]) => toReading([face(pixels(), WIDE, { matrix })], 1000, WIDE, null);

  it('takes the head turn and tip, in degrees, from the matrix', () => {
    const r = head(column(20, -10, 1.3));
    expect(r.head.yaw).toBeCloseTo(20);
    expect(r.head.pitch).toBeCloseTo(-10);
  });

  it.each([
    ['empty', []],
    ['short', [1, 0, 0]],
    ['not finite', column(20, 10, 1).map((v, i) => (i === 8 ? NaN : v))],
  ])('gives no head turn for a matrix that is %s, and keeps the reading', (_, matrix) => {
    const r = head(matrix);
    expect(r.usable).toBe(true);
    expect(r.head).toMatchObject({ yaw: 0, pitch: 0 });
  });

  const scores = {
    eyeLookOutLeft: 0.8,
    eyeLookInRight: 0.6,
    eyeLookInLeft: 0.2,
    eyeLookOutRight: 0.1,
    eyeLookDownLeft: 0.5,
    eyeLookDownRight: 0.3,
    eyeLookUpLeft: 0.1,
    eyeLookUpRight: 0.1,
  };
  const looking = (look: Record<string, number>) => toReading([face(pixels(), WIDE, { look })], 1000, WIDE, null);

  it("records the library's eye-look scores", () => {
    const { look } = looking(scores);
    expect(look?.x).toBeCloseTo(-0.55);
    expect(look?.y).toBeCloseTo(0.3);
  });

  it("raises look.x with the visitor's look to their right, as x does", () => {
    const right = { ...scores, eyeLookInLeft: 0.9, eyeLookOutRight: 0.9, eyeLookOutLeft: 0, eyeLookInRight: 0 };
    expect(looking(right).look?.x).toBeCloseTo(0.9);
  });

  it('leaves out eye-look scores that are not numbers, and keeps the reading', () => {
    const r = looking({ ...scores, eyeLookUpLeft: NaN });
    expect(r).not.toHaveProperty('look');
    expect(r.usable).toBe(true);
  });

  it('leaves the eye-look scores out when the library gives none', () => {
    expect(looking({})).not.toHaveProperty('look');
    expect(looking({}).usable).toBe(true);
  });
});
