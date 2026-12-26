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
