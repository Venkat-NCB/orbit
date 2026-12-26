import type { Path } from './types.ts';

export function layout(count: number): { startAngle: number; direction: 1 | -1 }[] {
  if (count < 1) throw new RangeError('a layout needs at least one dot');
  const starts = Math.ceil(count / 2);
  return Array.from({ length: count }, (_, i) => ({
    startAngle: (Math.floor(i / 2) * 360) / starts,
    direction: i % 2 === 0 ? 1 : -1,
  }));
}

/** Where the dot is on a circle of radius 1 around the origin, with y growing downward. */
export function unitPosition(path: Path, t: number): { x: number; y: number } {
  const turned = (Math.max(0, t - path.startTime) / path.lapMs) * 360;
  const angle = ((path.startAngle + path.direction * turned) * Math.PI) / 180;
  return { x: Math.sin(angle), y: -Math.cos(angle) };
}
