import { type PointerEvent as ReactPointerEvent, useEffect, useReducer } from 'react';
import type { Vec } from '../editor/geometry';
import type { Point3 } from '../editor/ray';
import type { StudioView } from './view';

export type Grip = 'x' | 'y' | 'z' | 'plane' | 'turn';

const LABELS: Record<Grip, string> = { x: 'Move along the red line', y: 'Move along the green line', z: 'Lift or lower', plane: 'Move anywhere, or onto another roof', turn: 'Turn' };
const COLORS = { x: '#dc4a4a', y: '#1f9d63', z: '#2f6fdb' };
const ARROW_PX = 74;
const START_PX = 20;

interface Props {
  view: StudioView;
  /** The middle of the roof, where the arrows start. */
  at: Point3;
  /** The ring round the foot, which turns them. */
  turn: { at: Point3; r: number };
  /** The one being dragged: the others step aside. */
  held: Grip | null;
  /** Where its knob is while held, radians. */
  heldAngle: number | null;
  onGrip(grip: Grip, e: ReactPointerEvent): void;
}

/** Handles on the picked solids: arrows to move and lift, and a ring round the foot to turn. */
export function Gizmo({ view, at, turn, held, heldAngle, onGrip }: Props) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => view.watch(redraw), [view]);

  const o = view.project(at);
  if (!o) return null;
  const m = view.metresPerPixel(at);
  const tip = (dir: Point3, px: number) => view.project([at[0] + dir[0] * m * px, at[1] + dir[1] * m * px, at[2] + dir[2] * m * px]);
  const arrow = (grip: 'x' | 'y' | 'z', dir: Point3) => {
    const [a, b] = [tip(dir, START_PX), tip(dir, ARROW_PX)];
    if (!a || !b || (held && held !== grip)) return null;
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    if (long < 14) return null; // pointing at the camera: there is nothing to take hold of
    const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    return (
      <g key={grip} className="group/grip pointer-events-auto cursor-grab" onPointerDown={(e) => onGrip(grip, e)}>
        <title>{LABELS[grip]}</title>
        <path d={`M${a.x} ${a.y}L${b.x} ${b.y}`} stroke="transparent" strokeWidth={20} strokeLinecap="round" />
        <path d={`M${a.x} ${a.y}L${b.x} ${b.y}`} stroke="#fff" strokeWidth={6} strokeLinecap="round" />
        <path d={`M${a.x} ${a.y}L${b.x} ${b.y}`} stroke={COLORS[grip]} strokeWidth={3} strokeLinecap="round" />
        <g transform={`translate(${b.x} ${b.y}) rotate(${angle})`}>
          <path d="M11 0L-5 -7.5V7.5z" fill={COLORS[grip]} stroke="#fff" strokeWidth={1.5} strokeLinejoin="round" className="transition-transform group-hover/grip:scale-125" />
        </g>
      </g>
    );
  };
  const ring = ({ at: c, r }: { at: Point3; r: number }) => {
    if (held && held !== 'turn') return null;
    const cam = view.cameraAt;
    // The knob keeps to the near side, a little to the right, unless it is being dragged.
    const angle = held === 'turn' && heldAngle !== null ? heldAngle : Math.atan2(cam[1] - c[1], cam[0] - c[0]) + 0.5;
    const on = (a: number): Vec => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
    const pts = Array.from({ length: 65 }, (_, i) => view.project([...on((i / 64) * 2 * Math.PI), c[2]] as Point3));
    const knob = view.project([...on(angle), c[2]] as Point3);
    if (!knob || pts.some((p) => !p)) return null;
    return (
      <g>
        <path d={`M${pts.map((p) => `${p!.x} ${p!.y}`).join('L')}`} fill="none" stroke="#0b7f56" strokeWidth={1.5} strokeDasharray="4 4" opacity={0.55} />
        <g className="pointer-events-auto cursor-grab" transform={`translate(${knob.x} ${knob.y})`} onPointerDown={(e) => onGrip('turn', e)}>
          <title>{LABELS.turn}</title>
          <circle r={18} fill="transparent" />
          <g className="transition-transform hover:scale-110">
            <circle r={11.5} fill="#fff" stroke="#0b7f56" strokeWidth={2} />
            <path d="M4.6 -2.6A5.3 5.3 0 1 0 5.2 1.4M5.4 -6V-2.2H1.6" fill="none" stroke="#0b7f56" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </g>
      </g>
    );
  };
  return (
    <svg className="pointer-events-none absolute inset-0 size-full overflow-hidden select-none" role="group" aria-label="Handles">
      {ring(turn)}
      {arrow('x', [1, 0, 0])}
      {arrow('y', [0, 1, 0])}
      {arrow('z', [0, 0, 1])}
      {(!held || held === 'plane') && (
        <g className="pointer-events-auto cursor-move" transform={`translate(${o.x} ${o.y})`} onPointerDown={(e) => onGrip('plane', e)}>
          <title>{LABELS.plane}</title>
          <circle r={16} fill="transparent" />
          <circle r={8.5} fill="#fff" stroke="#23272d" strokeWidth={2} />
          <circle r={3} fill="#23272d" />
        </g>
      )}
    </svg>
  );
}
