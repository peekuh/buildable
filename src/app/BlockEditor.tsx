import { type MouseEvent as ReactMouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { Copy, Layers2, Move, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import type { Plot } from '../editor';
import type { Vec } from '../editor/geometry';
import type { Highlight, Point3 } from '../massing/layer';
import { type Face, type Plan, type PlanBlock, type Ray, canPull, copyBlock, depthOf, levelZ, moveBlock, movingSides, pickFace, pullSide, removeBlock, setFloors, sideOf, stackBlock } from '../rules/plan';
import type { Building } from '../rules/useRules';
import { formatNumber } from './format';

interface Props {
  map: MapLibreMap;
  building: Building;
  /** Which design this is: another one starts with nothing picked and no history. */
  subject: string;
  plot: Plot | null;
}

/** A face with the point on it that was pointed at, where its arrow starts. */
interface Grip {
  face: Face;
  at: Point3;
  /** Only this block's own wall, not the ones in line with it. */
  alone: boolean;
}

const CLICK_PX = 4;
const STEP_M = 0.5;
const FINE_STEP_M = 0.1;
const ARROW_PX = 58;
/** Menus and boxes over the map close on Escape before the block is let go. */
const OPEN_MENU = '[data-slot="popover-content"][data-state="open"], [data-slot="dropdown-menu-content"][data-state="open"]';
const PLOT_HANDLES = ['plot-vertex', 'plot-move-handle', 'plot-setback-dot'];

const blockOf = (plan: Plan, id: number) => plan.blocks.find((b) => b.id === id) ?? null;

/** How far along a line through `at` the pointer's ray passes closest to it, in metres. */
function alongLine(ray: Ray, at: Point3, dir: Point3): number {
  const r = [0, 1, 2].map((i) => ray.to[i] - ray.from[i]);
  const w = [0, 1, 2].map((i) => at[i] - ray.from[i]);
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [rr, rd, dd, rw, dw] = [dot(r, r), dot(r, dir), dot(dir, dir), dot(r, w), dot(dir, w)];
  const flat = rr * dd - rd * rd;
  return flat < 1e-9 * rr ? 0 : (rd * rw - rr * dw) / flat;
}

function directionOf(plan: Plan, face: Face): Point3 {
  if (face.edge === 'roof') return [0, 0, 1];
  const block = blockOf(plan, face.block);
  const out = block ? sideOf(block.ring, face.edge).out : [1, 0];
  return [out[0], out[1], 0];
}

/** Reshaping the building on the map: pull a wall or the roof, or pick a block and change it. */
export function BlockEditor({ map, building, subject, plot }: Props) {
  const [hover, setHover] = useState<Grip | null>(null);
  const [grip, setGrip] = useState<Grip | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const history = useRef<{ past: Plan[]; future: Plan[] }>({ past: [], future: [] });

  const { plan, type, layer } = building;
  const live = useRef({ building, plan, picked, grip, dragging });
  live.current = { building, plan, picked, grip, dragging };
  const cancelDrag = useRef<(() => void) | null>(null);

  const letGo = useCallback(() => {
    setGrip(null);
    setPicked(null);
    setTyped(null);
  }, []);
  useEffect(() => {
    letGo();
    setHover(null);
    history.current = { past: [], future: [] };
  }, [subject, letGo]);
  // After the plot changes, undo belongs to the plot again.
  useEffect(() => {
    history.current = { past: [], future: [] };
  }, [plot]);

  const commit = useCallback((next: Plan, before: Plan) => {
    if (next === before) return live.current.building.preview(null);
    history.current = { past: [...history.current.past, before], future: [] };
    live.current.building.keep(next);
  }, []);

  /** The plan with a face pulled by `d` metres, and where the arrow is afterwards. */
  const pull = useCallback((from: Plan, g: Grip, d: number, fine: boolean): { plan: Plan; at: Point3 } => {
    const { type } = live.current.building;
    const block = blockOf(from, g.face.block);
    if (!block) return { plan: from, at: g.at };
    if (g.face.edge === 'roof') {
      const plan = setFloors(from, block.id, block.floors + Math.round(d / type.floorM));
      const after = blockOf(plan, block.id)!;
      return { plan, at: [g.at[0], g.at[1], levelZ(after.from + after.floors, plan.parking, type)] };
    }
    const step = fine ? FINE_STEP_M : STEP_M;
    const depth = depthOf(block.ring, g.face.edge);
    const target = Math.round((depth + d) / step) * step - depth; // whole sizes, whatever it started from
    const { plan, moved } = pullSide(from, { block: block.id, edge: g.face.edge }, Math.abs(d) < step / 2 ? 0 : target, g.alone);
    const out = directionOf(from, g.face);
    return { plan, at: [g.at[0] + out[0] * moved, g.at[1] + out[1] * moved, g.at[2]] };
  }, []);

  /** Follows the pointer until it is released; `Escape` puts everything back. */
  const track = useCallback((start: { x: number; y: number }, onMove: (x: number, y: number, fine: boolean) => Plan, onDone: (moved: boolean) => void) => {
    const before = live.current.plan;
    let last = before;
    let moved = false;
    const box = map.getCanvas().getBoundingClientRect();
    const move = (e: MouseEvent) => {
      const [x, y] = [e.clientX - box.left, e.clientY - box.top];
      if (!moved && Math.hypot(x - start.x, y - start.y) < CLICK_PX) return;
      if (!moved) setDragging(true);
      moved = true;
      const next = onMove(x, y, e.shiftKey);
      if (next !== last) live.current.building.preview((last = next));
    };
    const stop = () => {
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      cancelDrag.current = null;
      setDragging(false);
    };
    const up = () => {
      stop();
      if (moved) commit(last, before);
      onDone(moved);
    };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
    cancelDrag.current = () => {
      stop();
      live.current.building.preview(null);
      letGo();
    };
  }, [map, commit, letGo]);

  // The building takes the left button and hovering before the map and the plot editor see them.
  useEffect(() => {
    const canvas = map.getCanvas();
    const area = map.getCanvasContainer();
    let ours = false; // the press under way began on the building
    const hit = (e: MouseEvent): Grip | null => {
      if (e.target !== canvas) return null;
      const box = canvas.getBoundingClientRect();
      const [x, y] = [e.clientX - box.left, e.clientY - box.top];
      const { building, plan, picked } = live.current;
      const ray = building.layer.ray(x, y);
      const found = ray && pickFace(plan, building.type, ray);
      if (!found) return null;
      const handles = PLOT_HANDLES.filter((id) => map.getLayer(id));
      if (map.queryRenderedFeatures([[x - 5, y - 5], [x + 5, y + 5]], { layers: handles }).length) return null;
      return { ...found, alone: picked === found.face.block };
    };
    const pullable = (g: Grip) => {
      const block = blockOf(live.current.plan, g.face.block);
      return !!block && (g.face.edge === 'roof' || canPull(block.ring, g.face.edge));
    };
    let over = false;
    const onMove = (e: MouseEvent) => {
      if (live.current.dragging || e.buttons) return;
      const found = hit(e);
      setHover(found && pullable(found) ? found : null);
      if (found) {
        e.stopPropagation();
        canvas.style.cursor = pullable(found) ? (found.face.edge === 'roof' ? 'ns-resize' : 'grab') : 'pointer';
      } else if (over) canvas.style.cursor = '';
      over = !!found;
    };
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey) return;
      const found = hit(e);
      ours = !!found;
      if (!found) {
        if (e.target === canvas) letGo();
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
      setHover(null);
      setTyped(null);
      const before = live.current.plan;
      const { layer } = live.current.building;
      const box = canvas.getBoundingClientRect();
      const start = { x: e.clientX - box.left, y: e.clientY - box.top };
      const dir = directionOf(before, found.face);
      const ray = layer.ray(start.x, start.y);
      const zero = ray ? alongLine(ray, found.at, dir) : 0;
      const can = pullable(found);
      track(
        start,
        (x, y, fine) => {
          const now = layer.ray(x, y);
          if (!can || !now) return before;
          const next = pull(before, found, alongLine(now, found.at, dir) - zero, fine);
          setGrip({ ...found, at: next.at });
          return next.plan;
        },
        (moved) => {
          if (moved) return;
          // A click picks the block; from then on its walls move on their own.
          setPicked(found.face.block);
          setGrip(can ? { ...found, alone: true } : null);
        },
      );
    };
    const swallow = (e: MouseEvent) => {
      if (!ours) return;
      e.stopPropagation();
      if (e.type === 'click') setTimeout(() => (ours = false), 350); // a double click follows its clicks
    };
    const onLeave = () => setHover(null);
    area.addEventListener('mousemove', onMove, true);
    area.addEventListener('mousedown', onDown, true);
    area.addEventListener('click', swallow, true);
    area.addEventListener('dblclick', swallow, true);
    canvas.addEventListener('mouseleave', onLeave);
    return () => {
      area.removeEventListener('mousemove', onMove, true);
      area.removeEventListener('mousedown', onDown, true);
      area.removeEventListener('click', swallow, true);
      area.removeEventListener('dblclick', swallow, true);
      canvas.removeEventListener('mouseleave', onLeave);
      canvas.style.cursor = '';
      cancelDrag.current?.();
    };
  }, [map, letGo, pull, track]);

  const change = useCallback((next: Plan, pick?: number) => {
    commit(next, live.current.plan);
    setTyped(null);
    setGrip(null);
    if (pick === undefined || !blockOf(next, pick)) return setPicked(null);
    setPicked(pick);
    const b = blockOf(next, pick)!;
    const mid = b.ring.reduce<Vec>((s, p) => [s[0] + p[0] / b.ring.length, s[1] + p[1] / b.ring.length], [0, 0]);
    setGrip({ face: { block: pick, edge: 'roof' }, at: [mid[0], mid[1], levelZ(b.from + b.floors, next.parking, live.current.building.type)], alone: true });
  }, [commit]);

  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inField = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement | null)?.tagName ?? '');
      const own = e.target === inputRef.current;
      if (inField && !own) return;
      const { plan, picked, grip } = live.current;
      const take = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape') {
        if (cancelDrag.current) {
          take();
          cancelDrag.current();
        } else if ((grip || picked !== null) && !document.querySelector(OPEN_MENU)) {
          take();
          letGo();
        }
      } else if (mod && !own && (k === 'z' || k === 'y')) {
        const back = k === 'z' && !e.shiftKey;
        const { past, future } = history.current;
        const next = back ? past.at(-1) : future.at(-1);
        if (!next) return;
        take();
        history.current = back ? { past: past.slice(0, -1), future: [...future, plan] } : { past: [...past, plan], future: future.slice(0, -1) };
        letGo();
        live.current.building.keep(next);
      } else if (!mod && !own && (e.key === 'Delete' || e.key === 'Backspace') && picked !== null) {
        take();
        change(removeBlock(plan, picked));
      } else if (!mod && !own && grip && /^[0-9.]$/.test(e.key)) {
        take();
        setTyped(e.key);
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [change, letGo]);

  // What lights up: the walls or roof that will move, or all of a picked block.
  const shown = grip ?? hover;
  useEffect(() => {
    const parts: Highlight = { walls: [], roofs: [] };
    const heights = (b: PlanBlock) => [levelZ(b.from, plan.parking, type), levelZ(b.from + b.floors, plan.parking, type)];
    const wall = (b: PlanBlock, i: number) => {
      const s = sideOf(b.ring, i);
      const [z0, z1] = heights(b);
      parts.walls.push([[...s.a, z0], [...s.b, z0], [...s.b, z1], [...s.a, z1]]);
    };
    const target = hover ?? grip;
    const whole = picked !== null ? blockOf(plan, picked) : null;
    if (whole && !hover) {
      whole.ring.forEach((_, i) => wall(whole, i));
      parts.roofs.push({ ring: whole.ring, z: heights(whole)[1] });
    } else if (target) {
      const b = blockOf(plan, target.face.block);
      if (b && target.face.edge === 'roof') parts.roofs.push({ ring: b.ring, z: heights(b)[1] });
      else if (b && target.face.edge !== 'roof') {
        for (const s of movingSides(plan, { block: b.id, edge: target.face.edge }, target.alone)) {
          const o = s.with === 1 ? blockOf(plan, s.block) : null;
          if (o) wall(o, s.edge);
        }
      }
    }
    layer.highlight(parts);
    return () => layer.highlight(null);
  }, [plan, type, layer, hover, grip, picked]);

  // The arrow and the size field follow the camera without going through React.
  const arrowRef = useRef<SVGGElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    if (!shown) return;
    const dir = directionOf(plan, shown.face);
    const at = layer.project(shown.at);
    const metre = layer.project([shown.at[0] + dir[0], shown.at[1] + dir[1], shown.at[2] + dir[2]]);
    if (!at || !metre) return;
    const [dx, dy] = [metre.x - at.x, metre.y - at.y];
    const px = Math.hypot(dx, dy) || 1;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    arrowRef.current?.setAttribute('transform', `translate(${at.x} ${at.y}) rotate(${angle})`);
    const reach = ARROW_PX + 34;
    if (cardRef.current) cardRef.current.style.transform = `translate(-50%, -50%) translate(${at.x + (dx / px) * reach}px, ${at.y + (dy / px) * reach}px)`;
  }, [shown, plan, layer]);
  useLayoutEffect(() => {
    place();
    map.on('render', place);
    return () => void map.off('render', place);
  }, [map, place]);

  const block = grip && blockOf(plan, grip.face.block);
  const roof = grip?.face.edge === 'roof';
  const size = !block || !grip ? 0 : grip.face.edge === 'roof' ? block.floors : depthOf(block.ring, grip.face.edge);
  const apply = () => {
    const value = Number(typed);
    setTyped(null);
    inputRef.current?.blur();
    if (!grip || !block || typed === null || !Number.isFinite(value) || value <= 0) return;
    if (grip.face.edge === 'roof') {
      const next = setFloors(plan, block.id, value);
      const after = blockOf(next, block.id)!;
      setGrip({ ...grip, at: [grip.at[0], grip.at[1], levelZ(after.from + after.floors, next.parking, type)] });
      return commit(next, plan);
    }
    const { plan: next, moved } = pullSide(plan, { block: block.id, edge: grip.face.edge }, value - size, grip.alone);
    const out = directionOf(plan, grip.face);
    setGrip({ ...grip, at: [grip.at[0] + out[0] * moved, grip.at[1] + out[1] * moved, grip.at[2]] });
    commit(next, plan);
  };

  const startMove = (e: ReactMouseEvent) => {
    if (picked === null || !grip || e.button !== 0) return;
    e.preventDefault();
    const before = plan;
    const floor = grip.at[2];
    const box = map.getCanvas().getBoundingClientRect();
    const ground = (x: number, y: number): Vec | null => {
      const r = layer.ray(x, y);
      if (!r || r.to[2] === r.from[2]) return null;
      const k = (floor - r.from[2]) / (r.to[2] - r.from[2]);
      return k > 0 ? [r.from[0] + (r.to[0] - r.from[0]) * k, r.from[1] + (r.to[1] - r.from[1]) * k] : null;
    };
    const start = { x: e.clientX - box.left, y: e.clientY - box.top };
    const zero = ground(start.x, start.y);
    track(
      start,
      (x, y, fine) => {
        const now = ground(x, y);
        if (!now || !zero) return before;
        const step = fine ? FINE_STEP_M : STEP_M;
        const by: Vec = [Math.round((now[0] - zero[0]) / step) * step, Math.round((now[1] - zero[1]) / step) * step];
        const next = moveBlock(before, picked, by);
        const fell = levelZ(blockOf(next, picked)!.from, next.parking, type) - levelZ(blockOf(before, picked)!.from, before.parking, type);
        setGrip({ ...grip, at: [grip.at[0] + by[0], grip.at[1] + by[1], floor + fell] });
        return next;
      },
      () => {},
    );
  };

  const hint: ReactNode = dragging ? (
    <>
      Release to keep it · <Kbd>Shift</Kbd> for finer steps · <Kbd>Esc</Kbd> to cancel
    </>
  ) : grip ? (
    <>
      Type a size and press <Kbd>Enter</Kbd> · <Kbd>Esc</Kbd> to let go
    </>
  ) : hover ? (
    hover.face.edge === 'roof' ? 'Drag the roof to add or remove floors · Click to pick this block' : 'Drag the wall to resize · Click to pick only this block'
  ) : null;

  return (
    <div className="pointer-events-none absolute inset-0 z-[5] overflow-hidden" data-block-active={grip || picked !== null || dragging ? '' : undefined}>
      {shown && (
        <svg className="absolute inset-0 size-full" aria-hidden="true">
          <g ref={arrowRef}>
            <circle r={4.5} fill="#0b7f56" stroke="#fff" strokeWidth={1.5} />
            <path d={`M6 0H${ARROW_PX - 12}`} stroke="#fff" strokeWidth={5} strokeLinecap="round" />
            <path d={`M6 0H${ARROW_PX - 12}`} stroke="#0b7f56" strokeWidth={2.5} />
            <path d={`M${ARROW_PX} 0L${ARROW_PX - 15} -7V7z`} fill="#0b7f56" stroke="#fff" strokeWidth={1.5} strokeLinejoin="round" />
          </g>
        </svg>
      )}
      {grip && block && (
        <div ref={cardRef} className="pointer-events-auto absolute top-0 left-0 flex items-center gap-0.5 rounded-lg bg-card p-1 text-xs shadow-lg shadow-black/30 ring-1 ring-foreground/15">
          <label className="flex items-center gap-1 px-1.5 tabular-nums">
            <input
              ref={inputRef}
              inputMode="decimal"
              aria-label={roof ? 'Floors in this block' : 'Size across this wall, metres'}
              value={typed ?? (roof ? String(size) : formatNumber(size, 1))}
              onFocus={(e) => e.currentTarget.value !== typed && e.currentTarget.select()}
              onChange={(e) => setTyped(e.currentTarget.value.replace(/[^0-9.]/g, ''))}
              onBlur={() => setTyped(null)}
              onKeyDown={(e) => e.key === 'Enter' && apply()}
              className="w-10 rounded-sm bg-transparent text-right font-medium outline-none focus:bg-background/60"
            />
            <span className="text-muted-foreground">{roof ? (size === 1 ? 'floor' : 'floors') : 'm'}</span>
          </label>
          {picked !== null && !dragging && (
            <>
              <Tool label="Move: drag this" className="cursor-move" onMouseDown={startMove} icon={<Move />} />
              <Tool
                label="Add a block on top"
                icon={<Layers2 />}
                onClick={() => {
                  const next = stackBlock(plan, picked);
                  change(next.plan, next.id);
                }}
              />
              <Tool
                label="Copy next to it"
                icon={<Copy />}
                onClick={() => {
                  const next = copyBlock(plan, picked);
                  change(next.plan, next.id);
                }}
              />
              <Tool label="Delete block" icon={<Trash2 />} disabled={plan.blocks.length < 2} onClick={() => change(removeBlock(plan, picked))} />
            </>
          )}
        </div>
      )}
      {hint && (
        <p role="status" className="absolute bottom-20 left-1/2 -translate-x-1/2 rounded-lg bg-card/95 px-3 py-1.5 text-xs whitespace-nowrap text-muted-foreground shadow-lg shadow-black/25 ring-1 ring-foreground/10">
          {hint}
        </p>
      )}
    </div>
  );
}

function Tool({ label, icon, className, ...props }: { label: string; icon: ReactNode; className?: string; disabled?: boolean; onClick?: () => void; onMouseDown?: (e: ReactMouseEvent) => void }) {
  return (
    <Button variant="ghost" size="icon-xs" aria-label={label} title={label} className={className} {...props}>
      {icon}
    </Button>
  );
}
