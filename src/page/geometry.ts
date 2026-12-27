import type { TaskKind } from '../lab/trials.ts';
import { ORBIT_EDGE } from './Dot.tsx';

export type Size = 'small' | 'medium' | 'large';
export type DotCount = 2 | 4 | 6;
export interface Box {
  width: number;
  height: number;
}

export const RADIUS: Record<Size, number> = { small: 60, medium: 90, large: 120 };
export const SIZES: Size[] = ['large', 'medium', 'small'];

const NARROW = 760;
const PANEL_FROM = 1040;
const PANEL = 216;
/** Space between two columns or rows of dots, at most: more would only make the eyes travel further between them. */
const COLUMN_GAP = { two: 560, three: 90 };
const ROW_GAP = 110;
const PASSAGE_GAP = 320;
const PASSAGE_MARGIN = 28;
const SIDE = 16;

/** How a window is shared out: bars above and below, a column for the scores, and the stage for the dots. */
export function frame(win: Box) {
  const narrow = win.width < NARROW;
  const top = narrow ? 128 : 56;
  const bottom = narrow ? 92 : 48;
  const panel = win.width >= PANEL_FROM ? PANEL : 0;
  return { top, bottom, panel, stage: { width: win.width - panel, height: win.height - top - bottom } };
}

/** The centres of the orbits, in label order, or null if they do not fit without touching. */
export function placeDots(dots: number, radius: number, stage: Box): { cx: number; cy: number }[] | null {
  const cell = 2 * (radius + ORBIT_EDGE);
  const width = stage.width - 2 * SIDE;
  const shapes = dots === 1 ? [1] : dots === 6 ? [3, 2] : [2, 1];
  const columns = shapes.find((c) => c * cell <= width && Math.ceil(dots / c) * cell <= stage.height);
  if (!columns) return null;
  const rows = Math.ceil(dots / columns);
  const spread = (count: number, room: number, most: number) =>
    count > 1 ? Math.min(most, (room - count * cell) / (count - 1)) + cell : 0;
  const acrossBy = spread(columns, width, columns === 3 ? COLUMN_GAP.three : COLUMN_GAP.two);
  const downBy = spread(rows, stage.height, ROW_GAP);
  return Array.from({ length: dots }, (_, i) => ({
    cx: stage.width / 2 + ((i % columns) - (columns - 1) / 2) * acrossBy,
    cy: stage.height / 2 + (Math.floor(i / columns) - (rows - 1) / 2) * downBy,
  }));
}

/** The room between the two columns of a four-dot layout, or null if a passage could not be read in it. */
export function passageBox(radius: number, stage: Box): (Box & { left: number; top: number }) | null {
  const places = placeDots(4, radius, stage);
  if (!places || places[0].cy !== places[1].cy) return null;
  const left = places[0].cx + radius + ORBIT_EDGE;
  const gap = places[1].cx - radius - ORBIT_EDGE - left;
  if (gap < PASSAGE_GAP) return null;
  return { left: left + PASSAGE_MARGIN, top: 0, width: gap - 2 * PASSAGE_MARGIN, height: stage.height };
}

export function fits(kind: TaskKind, dots: DotCount, size: Size, win: Box): boolean {
  const { stage } = frame(win);
  return kind === 'read' ? passageBox(RADIUS[size], stage) !== null : placeDots(dots, RADIUS[size], stage) !== null;
}
