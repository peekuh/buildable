import { type MouseEvent as ReactMouseEvent, type ReactNode, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { Kbd } from '@/components/ui/kbd';
import type { LngLat, Plot } from '../editor';
import { type Vec, frameAt, localPlot, toLngLat, toLocal } from '../editor/geometry';
import { type Point3, onLevel } from '../editor/ray';
import type { MassingLayer } from '../massing/layer';
import { boxAround, tidyTurn } from '../studio/model';
import { type Own, alongRoad, middleOf, pose } from '../studio/own';
import { overPlotHandle } from './BlockEditor';

interface Props {
  map: MapLibreMap;
  layer: MassingLayer;
  /** Where the scene's local metres start. */
  origin: LngLat;
  own: Own;
  plot: Plot;
  onChange(own: Own): void;
}

const STEP_M = 0.5;
const FINE_M = 0.1;
const TURN_STEP = 5;
const SAME_WAY_DEG = 3;
const RING_ROOM_M = 4;
const DEG = 180 / Math.PI;

/** Placing a Studio building on the plot: drag it to move it, drag the ring round its foot to turn it. */
export function OwnEditor({ map, layer, origin, own, plot, onChange }: Props) {
  const [over, setOver] = useState(false);
  const [held, setHeld] = useState<'move' | 'turn' | null>(null);
  const [angle, setAngle] = useState(0);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const cancel = useRef<(() => void) | null>(null);

  const frame = useMemo(() => frameAt(origin), [origin]);
  // The middle of the building around its anchor, and how far it reaches from there.
  const { middle, reach } = useMemo(() => {
    const { min, max } = boxAround(own.solids);
    return { middle: middleOf(own.solids), reach: Math.hypot(max[0] - min[0], max[1] - min[1]) / 2 };
  }, [own.solids]);
  const [x, y] = own.at ? toLocal(frame, own.at) : [0, 0];
  const centre = pose({ x, y, turn: own.turn }, middle);

  const live = useRef({ own, onChange, centre, middle, frame, plot });
  live.current = { own, onChange, centre, middle, frame, plot };

  /** Puts the middle of the building on a spot, with a turn. */
  const stand = useCallback((c: Vec, turn: number) => {
    const { own, middle, frame, onChange } = live.current;
    const [dx, dy] = pose({ x: 0, y: 0, turn }, middle);
    onChange({ ...own, turn: tidyTurn(turn), at: toLngLat(frame, [c[0] - dx, c[1] - dy]) });
  }, []);

  const track = useCallback((kind: 'move' | 'turn', onMove: (x: number, y: number, fine: boolean) => void) => {
    const before = live.current.own;
    const box = map.getCanvas().getBoundingClientRect();
    setHeld(kind);
    const move = (e: MouseEvent) => onMove(e.clientX - box.left, e.clientY - box.top, e.shiftKey);
    const stop = () => {
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', stop, true);
      cancel.current = null;
      setHeld(null);
    };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', stop, true);
    cancel.current = () => {
      stop();
      live.current.onChange(before);
    };
  }, [map]);

  // The building takes the left button before the map and the plot editor see it.
  useEffect(() => {
    const canvas = map.getCanvas();
    const area = map.getCanvasContainer();
    let ours = false;
    let was = false;
    const hit = (e: MouseEvent): Point3 | null => {
      if (e.target !== canvas) return null;
      const box = canvas.getBoundingClientRect();
      const [x, y] = [e.clientX - box.left, e.clientY - box.top];
      return overPlotHandle(map, x, y) ? null : layer.hit(x, y);
    };
    const onHover = (e: MouseEvent) => {
      if (cancel.current || e.buttons) return;
      const now = !!hit(e);
      if (now) {
        e.stopPropagation();
        canvas.style.cursor = 'move';
      } else if (was) canvas.style.cursor = '';
      if (now !== was) setOver(now);
      was = now;
    };
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey) return;
      const at = hit(e);
      ours = !!at;
      if (!at) return;
      e.stopPropagation();
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
      const { centre: from, own } = live.current;
      const box = canvas.getBoundingClientRect();
      // It slides at the height it was taken hold of, so it stays under the pointer.
      const ground = (x: number, y: number) => {
        const ray = layer.ray(x, y);
        return ray && onLevel(ray, at[2]);
      };
      const zero = ground(e.clientX - box.left, e.clientY - box.top);
      track('move', (x, y, fine) => {
        const now = ground(x, y);
        if (!now || !zero) return;
        const step = fine ? FINE_M : STEP_M;
        const by = (i: 0 | 1) => Math.round((now[i] - zero[i]) / step) * step;
        stand([from[0] + by(0), from[1] + by(1)], own.turn);
      });
    };
    const swallow = (e: MouseEvent) => {
      if (!ours) return;
      e.stopPropagation();
      if (e.type === 'click') setTimeout(() => (ours = false), 350); // a double click follows its clicks
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !cancel.current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel.current();
    };
    area.addEventListener('mousemove', onHover, true);
    area.addEventListener('mousedown', onDown, true);
    area.addEventListener('click', swallow, true);
    area.addEventListener('dblclick', swallow, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      area.removeEventListener('mousemove', onHover, true);
      area.removeEventListener('mousedown', onDown, true);
      area.removeEventListener('click', swallow, true);
      area.removeEventListener('dblclick', swallow, true);
      window.removeEventListener('keydown', onKey, true);
      canvas.style.cursor = '';
      cancel.current?.();
    };
  }, [map, layer, track, stand]);

  useEffect(() => {
    map.on('render', redraw);
    return () => void map.off('render', redraw);
  }, [map]);

  const startTurn = (e: ReactMouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const { centre: c, own: from, plot, frame } = live.current;
    const box = map.getCanvas().getBoundingClientRect();
    const angleAt = (x: number, y: number) => {
      const ray = layer.ray(x, y);
      const p = ray && onLevel(ray, 0);
      return p ? Math.atan2(p[1] - c[1], p[0] - c[0]) : null;
    };
    const { pts } = localPlot(plot, frame);
    const roads = pts.map((p, i) => alongRoad(p, pts[(i + 1) % pts.length]));
    let last = angleAt(e.clientX - box.left, e.clientY - box.top) ?? 0;
    let total = 0;
    setAngle(last);
    track('turn', (x, y, fine) => {
      const a = angleAt(x, y);
      if (a === null) return;
      total += Math.atan2(Math.sin(a - last), Math.cos(a - last));
      last = a;
      setAngle(a);
      const raw = from.turn + total * DEG;
      // Near enough to a side of the plot, it lines up with it.
      const side = roads.map((r) => r + Math.round((raw - r) / 90) * 90).find((r) => Math.abs(r - raw) < SAME_WAY_DEG);
      stand(c, fine ? Math.round(raw) : (side ?? Math.round(raw / TURN_STEP) * TURN_STEP));
    });
  };

  const r = reach + RING_ROOM_M;
  const on = (a: number): Point3 => [centre[0] + r * Math.cos(a), centre[1] + r * Math.sin(a), 0];
  const ring = Array.from({ length: 65 }, (_, i) => layer.project(on((i / 64) * 2 * Math.PI)));
  // The knob keeps to the near side of the ring, a little to the right.
  const facing = ((map.getBearing() + 180) * Math.PI) / 180;
  const knob = layer.project(on(held === 'turn' ? angle : Math.PI / 2 - facing + 0.5));
  const hint: ReactNode = held ? (
    <>
      {held === 'turn' && <span className="font-medium text-foreground tabular-nums">{Math.round(own.turn)}° · </span>}
      <Kbd>Shift</Kbd> for finer steps · <Kbd>Esc</Kbd> to cancel
    </>
  ) : over ? (
    'Drag to move it'
  ) : null;

  return (
    <div className="pointer-events-none absolute inset-0 z-[5] overflow-hidden" data-block-active={held ? '' : undefined}>
      {knob && ring.every((p) => p) && (
        <svg className="absolute inset-0 size-full">
          <path d={`M${ring.map((p) => `${p!.x} ${p!.y}`).join('L')}`} fill="none" stroke="#0b7f56" strokeWidth={1.5} strokeDasharray="4 4" opacity={0.7} />
          <g className="pointer-events-auto cursor-grab" transform={`translate(${knob.x} ${knob.y})`} onMouseDown={startTurn}>
            <title>Turn</title>
            <circle r={18} fill="transparent" />
            <circle r={11.5} fill="#fff" stroke="#0b7f56" strokeWidth={2} />
            <path d="M4.6 -2.6A5.3 5.3 0 1 0 5.2 1.4M5.4 -6V-2.2H1.6" fill="none" stroke="#0b7f56" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </svg>
      )}
      {hint && (
        <p role="status" className="absolute bottom-20 left-1/2 -translate-x-1/2 rounded-lg bg-card/95 px-3 py-1.5 text-xs whitespace-nowrap text-muted-foreground shadow-lg shadow-black/25 ring-1 ring-foreground/10">
          {hint}
        </p>
      )}
    </div>
  );
}
