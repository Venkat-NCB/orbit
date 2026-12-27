import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Target } from '../engine/types.ts';

const DOT = 10;
/** Room outside the orbit for the dot. */
export const ORBIT_EDGE = DOT + 2;
const LABEL_RING = 0.7;
const TICK_MS = 600;

export interface DotProps {
  target: Target;
  label: string;
  evidence: number;
  pressed: boolean;
  /** This dot is one of two that are too alike to choose between. */
  closeCall?: boolean;
  ring: 'orbit' | 'label';
  onPress(): void;
}

/** A path from the top of a circle round the origin; negative degrees go counter-clockwise. */
function arc(radius: number, degrees: number): string {
  const point = (at: number) => {
    const angle = (at * Math.PI) / 180;
    return `${radius * Math.sin(angle)} ${-radius * Math.cos(angle)}`;
  };
  // Two halves, because one SVG arc cannot close a circle.
  const half = `A ${radius} ${radius} 0 0 ${degrees > 0 ? 1 : 0}`;
  return `M ${point(0)} ${half} ${point(degrees / 2)} ${half} ${point(degrees)}`;
}

/** True for a while after each time `pressed` becomes true, however long it stays so. */
function useTick(pressed: boolean): boolean {
  const [press, setPress] = useState<object | null>(null);
  useLayoutEffect(() => {
    if (pressed) setPress({});
  }, [pressed]);
  useEffect(() => {
    if (!press) return;
    const timer = setTimeout(() => setPress(null), TICK_MS);
    return () => clearTimeout(timer);
  }, [press]);
  return press !== null;
}

/** One orbit around (cx, cy) of a positioned parent, in CSS pixels. */
export function Dot({ target, label, evidence, pressed, closeCall, ring, onPress }: DotProps) {
  const { cx, cy, radius, startAngle, direction, lapMs, startTime } = target;
  const turn = useRef<SVGSVGElement>(null);
  const closed = useTick(pressed);

  useLayoutEffect(() => {
    const animation = turn.current!.animate(
      { transform: [`rotate(${startAngle}deg)`, `rotate(${startAngle + direction * 360}deg)`] },
      // Filling backwards holds the start angle until the start time.
      { duration: lapMs, iterations: Infinity, fill: 'backwards' },
    );
    animation.startTime = startTime;
    return () => animation.cancel();
  }, [startAngle, direction, lapMs, startTime]);

  const size = 2 * (radius + ORBIT_EDGE);
  const box = { width: size, height: size, viewBox: `${-size / 2} ${-size / 2} ${size} ${size}`, 'aria-hidden': true };
  const share = closed ? 1 : evidence;
  // On the orbit the arc is drawn in the dot's own turning picture, so it trails the dot without redrawing.
  const onOrbit = ring === 'orbit';
  const evidenceArc = share > 0 && (
    <path className="orbit-ring" d={onOrbit ? arc(radius, -direction * share * 360) : arc(LABEL_RING * radius, share * 360)} />
  );

  return (
    <div className="orbit" style={{ left: cx - size / 2, top: cy - size / 2, width: size, height: size }}>
      <svg {...box}>
        <circle className="orbit-path" r={radius} />
      </svg>
      <svg {...box} ref={turn} className="orbit-turn">
        {onOrbit && evidenceArc}
        <circle className="orbit-dot" cy={-radius} r={DOT} />
      </svg>
      <div className="orbit-centre">
        {closeCall && (
          <span className="orbit-close" aria-hidden="true">
            ?
          </span>
        )}
        <button type="button" className="orbit-label" style={{ maxWidth: radius }} onClick={onPress}>
          {label}
        </button>
        {closed && (
          <svg className="orbit-mark" width="20" height="16" viewBox="0 0 20 16" aria-hidden="true">
            <path className="orbit-tick" d="M 2 8 l 6 6 l 10 -12" />
          </svg>
        )}
      </div>
      {/* Over the label, so that a tall one cannot hide it. */}
      {!onOrbit && evidenceArc && <svg {...box}>{evidenceArc}</svg>}
    </div>
  );
}
