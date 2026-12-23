import { type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';
import type { Vec } from '../editor/geometry';
import { type Point3, alongLine, onLevel } from '../editor/ray';
import { Gizmo, type Grip } from './Gizmo';
import { Inspector } from './Inspector';
import { Toolbar, TopBar } from './Toolbar';
import { FLOOR_M, ROOF, type ShapeId, type Solid, UNDERSIDE, acrossOf, boxAround, boxOf, canPull, drawable, drop, floorsOf, fromOutline, nextGroup, nextId, outOf, plain, renumber, repeat, setAcross, shapeBase, shift, sizeOf, stepBetween, tidyTurn, turnTogether } from './model';
import { saveSolids } from '../app/saved';
import { Assistant, type AssistantHandle } from './agent/Assistant';
import type { Outcome } from './agent/actions';
import { hasServer } from './agent/loop';
import { buildingFor, putOnMap, start } from './start';
import { type StarterId, place } from './starters';
import { type Hit, StudioView } from './view';

export type Tool = 'pick' | ShapeId | 'draw';

/** A size shown next to what is being changed; typing a new one sets it. */
interface Chip {
  at: Point3;
  text: string;
  unit: string;
  apply(typed: string): void;
}

/** A shape being drawn: its base first, then its height. */
interface Draft {
  stage: 'base' | 'height';
  z: number;
  from: Vec;
  to: Vec;
  /** Corners so far, when drawing an outline of one's own. */
  pts: Vec[];
  solid: Solid | null;
}

const CLICK_PX = 4;
const STEP_M = 1;
const SIZE_STEP_M = 0.5;
const FINE_M = 0.1;
const SNAP_M = 1.2;
const TURN_STEP = 5;
const CLOSE_PX = 14;
const DRAFT_ID = 0;
const PART_MS = 90; // between parts the assistant places
const ROW_MS = 2200; // and at most this for a whole row
const NONE: ReadonlySet<number> = new Set();
const DEG = 180 / Math.PI;

const to = (v: number, step: number) => Math.round(v / step) * step;
const metres = (v: number) => String(Math.round(v * 10) / 10);
const numbers = (text: string) => (text.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

export function Studio() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<StudioView | null>(null);
  const [solids, setSolids] = useState<Solid[]>(() => start().solids);
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set(start().picked));
  const { plot } = start();
  const [tool, setTool] = useState<Tool>('pick');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [hover, setHover] = useState<Hit | null>(null);
  const [aim, setAim] = useState<Point3 | null>(null); // where the next shape would start
  const [chip, setChip] = useState<Chip | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [held, setHeld] = useState<{ grip: Grip | 'pull'; angle: number | null } | null>(null);
  const [guides, setGuides] = useState<[Point3, Point3][]>([]);
  const [history, setHistory] = useState<{ past: Solid[][]; future: Solid[][] }>({ past: [], future: [] });
  const cancelRef = useRef<(() => void) | null>(null);
  /** The newest copies, what they were copied from, and the row they belong to: Repeat carries it on. */
  const [copied, setCopied] = useState<{ ids: number[]; from: Solid[]; row: number[] } | null>(null);

  /** The scene as it was when the assistant started; while set, only it changes things. */
  const [before, setBefore] = useState<Solid[] | null>(null);
  const [assistant, setAssistant] = useState(false);
  const [canAsk, setCanAsk] = useState(false);
  useEffect(() => void hasServer().then(setCanAsk), []);
  const assistantRef = useRef<AssistantHandle>(null);
  const busy = before !== null;

  const live = useRef({ solids, picked, tool, draft, chip, history, copied, busy, before });
  live.current = { solids, picked, tool, draft, chip, history, copied, busy, before };

  useEffect(() => {
    const v = new StudioView(hostRef.current!);
    setView(v);
    const { solids, picked, plot, opened } = start();
    if (plot) v.showPlot(plot.outline, plot.roads);
    v.fit(opened && picked.length ? solids.filter((s) => picked.includes(s.id)) : live.current.solids, 'corner', false);
    return () => v.dispose();
  }, []);

  const shownSolids = useMemo(() => (draft?.solid ? [...solids, draft.solid] : solids), [solids, draft]);
  useEffect(() => view?.show(shownSolids, draft?.solid ? new Set([DRAFT_ID]) : picked), [view, shownSolids, picked, draft]);
  useEffect(() => {
    if (hover && hover.side !== UNDERSIDE && !held) view?.light(hover.id, hover.side);
    else view?.light(null);
  }, [view, hover, held, shownSolids]);

  // Saved a moment after the last change, not on every step of a drag.
  useEffect(() => {
    const save = () => saveSolids(solids);
    const t = setTimeout(save, 400);
    window.addEventListener('pagehide', save);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pagehide', save);
    };
  }, [solids]);

  const commit = useCallback((next: Solid[], before: Solid[]) => {
    setSolids(next);
    if (next !== before) setHistory((h) => ({ past: [...h.past, before], future: [] }));
  }, []);
  const settle = useCallback(() => {
    setChip(null);
    setTyped(null);
    setGuides([]);
  }, []);
  const pick = useCallback((ids: Iterable<number>) => {
    setPicked(new Set(ids));
    settle();
  }, [settle]);

  const travel = useCallback((back: boolean) => {
    const { history: h, solids } = live.current;
    const next = back ? h.past.at(-1) : h.future.at(-1);
    if (!next) return;
    setHistory(back ? { past: h.past.slice(0, -1), future: [...h.future, solids] } : { past: [...h.past, solids], future: h.future.slice(0, -1) });
    setSolids(next);
    setPicked((p) => new Set([...p].filter((id) => next.some((s) => s.id === id))));
    settle();
  }, [settle]);

  /** Follows the pointer from a press until it is let go. */
  const drag = useCallback((e: { clientX: number; clientY: number }, onMove: (x: number, y: number, fine: boolean) => void, onEnd: (moved: boolean) => void) => {
    if (!view) return;
    view.steerable = false;
    const before = live.current.solids;
    const box = view.canvas.getBoundingClientRect();
    const start = [e.clientX, e.clientY];
    let moved = false;
    const move = (m: PointerEvent) => {
      if (!moved && Math.hypot(m.clientX - start[0], m.clientY - start[1]) < CLICK_PX) return;
      moved = true;
      onMove(m.clientX - box.left, m.clientY - box.top, m.shiftKey);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', undo, true);
      view.steerable = true;
      cancelRef.current = null;
      setHeld(null);
      setGuides([]);
    };
    const up = () => {
      stop();
      onEnd(moved);
    };
    const undo = () => {
      stop();
      setSolids(before);
      settle();
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', undo, true);
    cancelRef.current = undo;
  }, [view, settle]);

  const replace = (all: Solid[], ...next: Solid[]) => all.map((s) => next.find((n) => n.id === s.id) ?? s);

  // ----- Pulling a side or the roof -----

  const pullChip = useCallback((s: Solid, hit: Hit): Chip => {
    const roof = hit.side === ROOF;
    return {
      at: hit.at,
      text: metres(roof ? s.height : acrossOf(s, hit.side)),
      unit: roof ? `m · ${floorsOf(s)} floor${floorsOf(s) === 1 ? '' : 's'}` : 'm',
      apply: (typed) => {
        const [v] = numbers(typed);
        const before = live.current.solids;
        const now = before.find((o) => o.id === s.id);
        if (!now || !(v > 0)) return;
        const next = roof ? { ...now, height: Math.max(0.5, v) } : setAcross(now, hit.side, v);
        commit(replace(before, next), before);
        setChip(pullChip(next, { ...hit, at: follow(now, next, hit) }));
      },
    };
  }, [commit]);

  const startPull = useCallback((e: PointerEvent, hit: Hit) => {
    if (!view) return;
    const before = live.current.solids;
    const s = before.find((o) => o.id === hit.id)!;
    const can = canPull(s, hit.side);
    const roof = hit.side === ROOF;
    const out: Point3 = roof ? [0, 0, 1] : can ? [...outOf(s, hit.side, hit.at), 0] : [0, 0, 0];
    const box = view.canvas.getBoundingClientRect();
    const zero = can ? alongLine(view.ray(e.clientX - box.left, e.clientY - box.top), hit.at, out) : 0;
    const was = roof ? s.height : can ? acrossOf(s, hit.side) : 0;
    // Pulling a wall of a picked group does the same to every part that has that wall.
    const { picked } = live.current;
    const along = !roof && s.group !== undefined && picked.has(s.id) && picked.size > 1 ? before.filter((o) => picked.has(o.id) && o.group === s.group && sidesOf(o) === sidesOf(s)) : [s];
    let next = before;
    settle();
    drag(
      e,
      (x, y, fine) => {
        if (!can) return;
        setHeld({ grip: 'pull', angle: null });
        const d = alongLine(view.ray(x, y), hit.at, out) - zero;
        const size = roof ? was + d : was + d * (s.base.kind === 'circle' ? 2 : 1);
        const n = roof ? { ...s, height: Math.max(fine ? FINE_M : FLOOR_M, to(size, fine ? FINE_M : FLOOR_M)) } : setAcross(s, hit.side, to(size, fine ? FINE_M : SIZE_STEP_M));
        const more = roof ? 0 : acrossOf(n, hit.side) - was;
        next = replace(before, ...along.map((o) => (o === s ? n : setAcross(o, hit.side, acrossOf(o, hit.side) + more))));
        setSolids(next);
        setChip(pullChip(n, { ...hit, at: follow(s, n, hit) }));
      },
      (moved) => {
        if (moved && can) return commit(next, before);
        // The first click picks the whole group, and from then on a click picks the part under it.
        const now = live.current.picked;
        const members = before.filter((o) => s.group !== undefined && o.group === s.group).map((o) => o.id);
        const inside = members.some((id) => now.has(id));
        const whole = inside || !members.length ? [s.id] : members;
        // Shift adds or takes away; on a group picked whole, that is all of it.
        if (!e.shiftKey) pick(whole);
        else if (members.length && members.every((id) => now.has(id)) && now.size > members.length) pick([...now].filter((id) => !members.includes(id)));
        else pick(now.has(hit.id) ? [...now].filter((id) => !whole.includes(id)) : [...now, ...whole]);
      },
    );
  }, [view, drag, commit, pick, settle, pullChip]);

  // ----- Handles on what is picked -----

  const chosen = useMemo(() => solids.filter((s) => picked.has(s.id)), [solids, picked]);
  const around = useMemo(() => (chosen.length ? boxAround(chosen) : null), [chosen]);
  const middle = useMemo<Point3 | null>(() => {
    if (!around) return null;
    const [one] = chosen;
    return chosen.length === 1 ? [one.x, one.y, one.z + one.height] : [(around.min[0] + around.max[0]) / 2, (around.min[1] + around.max[1]) / 2, around.max[2]];
  }, [around, chosen]);

  const onGrip = useCallback((grip: Grip, e: ReactPointerEvent) => {
    if (!view || !middle || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    (document.activeElement as HTMLElement | null)?.blur();
    settle();
    setHover(null);
    const all = live.current.solids;
    const box = view.canvas.getBoundingClientRect();
    const [x0, y0] = [e.clientX - box.left, e.clientY - box.top];
    // Ctrl or Alt leaves the original where it is and takes a copy along.
    const copying = (e.ctrlKey || e.altKey || e.metaKey);
    const from = all.filter((s) => live.current.picked.has(s.id));
    const moving = copying ? renumber(from, all) : from;
    const ids = new Set(moving.map((s) => s.id));
    const rest = copying ? all : all.filter((s) => !ids.has(s.id));
    const compose = (now: Solid[]) => (copying ? [...rest, ...now] : replace(all, ...now));
    if (copying) setPicked(ids);
    let next = all;
    const show = (now: Solid[], c: Omit<Chip, 'apply'>, apply: (v: number) => Solid[]) => {
      next = compose(now);
      setSolids(next);
      setChip({
        ...c,
        apply: (typed) => {
          const [v] = numbers(typed);
          if (v === undefined) return;
          const before = live.current.solids;
          commit(compose(apply(v)), before);
          settle();
        },
      });
    };
    const end = (moved: boolean) => {
      if (!moved) return copying ? setPicked(new Set(from.map((s) => s.id))) : undefined;
      if (copying) setCopied({ ids: [...ids], from, row: [...from.map((s) => s.id), ...ids] });
      commit(next, all);
    };

    if (grip === 'turn') {
      const level = Math.min(...moving.map((s) => s.z));
      const angleAt = (x: number, y: number) => {
        const p = onLevel(view.ray(x, y), level);
        return p && Math.atan2(p[1] - middle[1], p[0] - middle[0]);
      };
      let last = angleAt(x0, y0) ?? 0;
      let total = 0;
      return drag(
        e,
        (x, y, fine) => {
          const a = angleAt(x, y);
          if (a === null) return;
          total += Math.atan2(Math.sin(a - last), Math.cos(a - last)); // so it can go round more than once
          last = a;
          setHeld({ grip, angle: a });
          const step = fine ? 1 : TURN_STEP;
          const c = { at: [...middle.slice(0, 2), level] as Point3, unit: '°' };
          const one = moving.length === 1;
          const deg = one ? to(moving[0].turn + total * DEG, step) - moving[0].turn : to(total * DEG, step);
          show(turnTogether(moving, [middle[0], middle[1]], deg), { ...c, text: String(Math.round(one ? tidyTurn(moving[0].turn + deg) : deg)) }, (v) => turnTogether(moving, [middle[0], middle[1]], one ? v - moving[0].turn : v));
        },
        end,
      );
    }

    const start = boxAround(moving);
    const others = rest.map(boxOf);
    if (grip === 'plane') {
      const zero = onLevel(view.ray(x0, y0), middle[2]);
      const off: Vec = zero ? [zero[0] - middle[0], zero[1] - middle[1]] : [0, 0];
      return drag(
        e,
        (x, y, fine) => {
          setHeld({ grip, angle: null });
          const step = fine ? FINE_M : STEP_M;
          // Over another roof it lands there; anywhere else it keeps the height it had.
          const under = view.pick(x, y, ids);
          const onRoof = under?.side === ROOF;
          const p = onRoof ? ([under.at[0], under.at[1]] as Vec) : onLevel(view.ray(x, y), middle[2]);
          if (!p) return;
          const by: Point3 = [to(p[0] - (onRoof ? 0 : off[0]) - middle[0], step), to(p[1] - (onRoof ? 0 : off[1]) - middle[1], step), onRoof ? under.at[2] - start.min[2] : 0];
          const lines = fine ? [] : align(start, by, others, [0, 1]);
          setGuides(lines);
          show(shift(moving, by), { at: [middle[0] + by[0], middle[1] + by[1], middle[2] + by[2]], text: metres(Math.hypot(by[0], by[1])), unit: 'm away' }, (v) => {
            const l = Math.hypot(by[0], by[1]) || 1;
            return shift(moving, [(by[0] / l) * v, (by[1] / l) * v, by[2]]);
          });
        },
        end,
      );
    }
    const axis = { x: 0, y: 1, z: 2 }[grip];
    const dir = [0, 1, 2].map((i) => (i === axis ? 1 : 0)) as Point3;
    const zero = alongLine(view.ray(x0, y0), middle, dir);
    drag(
      e,
      (x, y, fine) => {
        setHeld({ grip, angle: null });
        const by: Point3 = [0, 0, 0];
        by[axis] = to(alongLine(view.ray(x, y), middle, dir) - zero, fine ? FINE_M : axis === 2 ? SIZE_STEP_M : STEP_M);
        setGuides(fine ? [] : align(start, by, others, [axis]));
        const at: Point3 = [middle[0] + by[0], middle[1] + by[1], middle[2] + by[2]];
        if (axis === 2) show(shift(moving, by), { at, text: metres(start.min[2] + by[2]), unit: 'm off the ground' }, (v) => shift(moving, [0, 0, v - start.min[2]]));
        else show(shift(moving, by), { at, text: metres(by[axis]), unit: 'm' }, (v) => shift(moving, dir.map((k) => k * v) as Point3));
      },
      end,
    );
  }, [view, middle, drag, commit, settle]);

  // ----- Drawing a new shape -----

  const ground = useCallback((x: number, y: number, fine: boolean): Point3 | null => {
    if (!view) return null;
    const hit = view.pick(x, y);
    const step = fine ? FINE_M : STEP_M;
    // On a roof the shape stands on that roof.
    if (hit?.side === ROOF) return [to(hit.at[0], step), to(hit.at[1], step), hit.at[2]];
    const p = onLevel(view.ray(x, y), 0);
    return p && Math.hypot(p[0], p[1]) < 3000 ? [to(p[0], step), to(p[1], step), 0] : null;
  }, [view]);

  const baseSolid = useCallback((d: Draft, shape: ShapeId, height: number): Solid | null => {
    const [w, h] = [Math.abs(d.to[0] - d.from[0]), Math.abs(d.to[1] - d.from[1])];
    const at = { z: d.z, height, id: DRAFT_ID, ...plain };
    if (shape === 'circle') {
      const r = Math.hypot(w, h);
      return r < 1 ? null : { ...at, base: { kind: 'circle', r }, x: d.from[0], y: d.from[1] };
    }
    return w < 1 || h < 1 ? null : { ...at, base: shapeBase(shape, w, h), x: (d.from[0] + d.to[0]) / 2, y: (d.from[1] + d.to[1]) / 2 };
  }, []);

  const finish = useCallback((s: Solid) => {
    const before = live.current.solids;
    const made = { ...s, id: nextId(before) };
    commit([...before, made], before);
    setDraft(null);
    setAim(null);
    setTool('pick');
    pick([made.id]);
  }, [commit, pick]);

  /** From a finished base to pulling it up; `y` is where the pointer is on the screen. */
  const riseFrom = useRef<number | null>(null);
  const toHeight = useCallback((d: Draft, solid: Solid) => {
    riseFrom.current = null;
    const s = { ...solid, height: FLOOR_M };
    setDraft({ ...d, stage: 'height', solid: s });
    setTyped(null);
    setChip(heightChip(s));
  }, []);
  const heightChip = (s: Solid): Chip => ({
    at: [s.x, s.y, s.z + s.height],
    text: metres(s.height),
    unit: `m · ${floorsOf(s)} floor${floorsOf(s) === 1 ? '' : 's'}`,
    apply: (typed) => {
      const [v] = numbers(typed);
      if (v > 0) finish({ ...s, height: v });
    },
  });
  const baseChip = useCallback((d: Draft, solid: Solid | null, shape: ShapeId): Chip | null => {
    if (!solid) return null;
    const { w, d: deep } = sizeOf(solid.base);
    return {
      at: [solid.x, solid.y, d.z],
      text: shape === 'circle' ? metres(w) : `${metres(w)} × ${metres(deep)}`,
      unit: shape === 'circle' ? 'm across' : 'm',
      apply: (typed) => {
        const [a, b = a] = numbers(typed).map(Math.abs);
        if (!(a >= 1) || !(b >= 1)) return;
        const size: Vec = shape === 'circle' ? [a / 2, 0] : [Math.sign(d.to[0] - d.from[0] || 1) * a, Math.sign(d.to[1] - d.from[1] || 1) * b];
        const sized = { ...d, to: [d.from[0] + size[0], d.from[1] + size[1]] as Vec };
        const s = baseSolid(sized, shape, FLOOR_M);
        if (s) toHeight(sized, s);
      },
    };
  }, [baseSolid, toHeight]);

  const closeOutline = useCallback((d: Draft) => {
    if (drawable(d.pts)) toHeight(d, { ...fromOutline(DRAFT_ID, d.pts, d.z, FLOOR_M) });
  }, [toHeight]);

  const moveDraft = useCallback((x: number, y: number, fine: boolean) => {
    const { draft: d, tool } = live.current;
    if (!view || !d) return;
    if (d.stage === 'height' && d.solid) {
      const s = d.solid;
      const up = alongLine(view.ray(x, y), [s.x, s.y, s.z], [0, 0, 1]);
      riseFrom.current ??= up - FLOOR_M;
      const h = Math.max(fine ? FINE_M : FLOOR_M, to(up - riseFrom.current, fine ? FINE_M : FLOOR_M));
      const next = { ...s, height: h };
      setDraft({ ...d, solid: next });
      return setChip(heightChip(next));
    }
    const p = onLevel(view.ray(x, y), d.z);
    if (!p) return;
    const step = fine ? FINE_M : STEP_M;
    const next = { ...d, to: [to(p[0], step), to(p[1], step)] as Vec };
    if (tool === 'draw') {
      setDraft(next);
      const last = d.pts[d.pts.length - 1];
      const l = Math.hypot(next.to[0] - last[0], next.to[1] - last[1]);
      return setChip(
        l < 0.5
          ? null
          : {
              at: [(last[0] + next.to[0]) / 2, (last[1] + next.to[1]) / 2, d.z],
              text: metres(l),
              unit: 'm',
              apply: (typed) => {
                const [v] = numbers(typed);
                if (!(v > 0)) return;
                const at: Vec = [last[0] + ((next.to[0] - last[0]) / l) * v, last[1] + ((next.to[1] - last[1]) / l) * v];
                setDraft({ ...next, pts: [...d.pts, at], to: at });
                setChip(null);
              },
            },
      );
    }
    if (tool === 'pick') return;
    const solid = baseSolid(next, tool, 0.05);
    setDraft({ ...next, solid });
    setChip(baseChip(next, solid, tool));
  }, [view, baseSolid, baseChip]);

  // ----- Pointer and keys -----

  useEffect(() => {
    if (!view) return;
    const host = hostRef.current!;
    const where = (e: PointerEvent): Vec => {
      const box = view.canvas.getBoundingClientRect();
      return [e.clientX - box.left, e.clientY - box.top];
    };
    const onDown = (e: PointerEvent) => {
      if (e.target !== view.canvas || e.button !== 0) return;
      (document.activeElement as HTMLElement | null)?.blur();
      const [x, y] = where(e);
      const { tool, draft: d } = live.current;
      if (live.current.busy) return;
      if (tool === 'pick') {
        const hit = view.pick(x, y);
        if (hit) {
          e.stopPropagation();
          setHover(null);
          return startPull(e, hit);
        }
        // An empty spot: a drag turns the camera, a click lets go of what is picked.
        const up = (u: PointerEvent) => {
          window.removeEventListener('pointerup', up, true);
          if (!e.shiftKey && Math.hypot(u.clientX - e.clientX, u.clientY - e.clientY) < CLICK_PX) pick([]);
        };
        return window.addEventListener('pointerup', up, true);
      }
      e.stopPropagation();
      if (d?.stage === 'height' && d.solid) return finish(d.solid);
      if (tool === 'draw') {
        if (!d) {
          const p = ground(x, y, e.shiftKey);
          if (p) setDraft({ stage: 'base', z: p[2], from: [p[0], p[1]], to: [p[0], p[1]], pts: [[p[0], p[1]]], solid: null });
          return;
        }
        const first = view.project([...d.pts[0], d.z]);
        if (d.pts.length > 2 && first && Math.hypot(first.x - x, first.y - y) < CLOSE_PX) return closeOutline(d);
        const last = d.pts[d.pts.length - 1];
        if (Math.hypot(d.to[0] - last[0], d.to[1] - last[1]) >= 0.5) setDraft({ ...d, pts: [...d.pts, d.to] });
        return;
      }
      if (d?.solid) return toHeight(d, d.solid); // the second click of two
      const p = ground(x, y, e.shiftKey);
      if (!p) return;
      setAim(null);
      setDraft({ stage: 'base', z: p[2], from: [p[0], p[1]], to: [p[0], p[1]], pts: [], solid: null });
      // Dragging out the base works as well as clicking its two ends.
      const up = (u: PointerEvent) => {
        window.removeEventListener('pointerup', up, true);
        const now = live.current.draft;
        if (now?.stage === 'base' && now.solid && Math.hypot(u.clientX - e.clientX, u.clientY - e.clientY) > 12) toHeight(now, now.solid);
      };
      window.addEventListener('pointerup', up, true);
    };
    const onMove = (e: PointerEvent) => {
      if (e.target !== view.canvas) return void (cancelRef.current || setHover(null));
      const [x, y] = where(e);
      const { tool, draft: d } = live.current;
      if (d) return moveDraft(x, y, e.shiftKey);
      if (cancelRef.current || e.buttons || live.current.busy) return;
      if (tool !== 'pick') return setAim(ground(x, y, e.shiftKey));
      const hit = view.pick(x, y);
      setHover(hit);
    };
    const onDouble = () => {
      const d = live.current.draft;
      if (live.current.tool === 'draw' && d?.stage === 'base' && d.pts.length > 2) closeOutline(d);
    };
    host.addEventListener('pointerdown', onDown, true);
    host.addEventListener('pointermove', onMove);
    host.addEventListener('dblclick', onDouble);
    const quiet = (e: Event) => e.preventDefault();
    host.addEventListener('contextmenu', quiet);
    return () => {
      host.removeEventListener('pointerdown', onDown, true);
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('dblclick', onDouble);
      host.removeEventListener('contextmenu', quiet);
    };
  }, [view, startPull, moveDraft, ground, finish, toHeight, closeOutline, pick]);

  const choose = useCallback((t: Tool) => {
    cancelRef.current?.();
    setDraft(null);
    setAim(null);
    setHover(null);
    setTool(t);
    settle();
    if (t !== 'pick') setPicked(NONE);
  }, [settle]);

  const change = useCallback((next: Solid[], ids: Iterable<number>) => {
    commit(next, live.current.solids);
    pick(ids);
  }, [commit, pick]);
  const chosenNow = () => live.current.solids.filter((s) => live.current.picked.has(s.id));
  const copyBy = useCallback((by: Point3) => {
    const all = live.current.solids;
    const from = chosenNow();
    if (!from.length) return;
    const made = shift(renumber(from, all), by);
    const ids = made.map((s) => s.id);
    change([...all, ...made], ids);
    setCopied({ ids, from, row: [...from.map((s) => s.id), ...ids] });
  }, [change]);
  /** Goes on with the row the newest copy started, however that copy was changed. */
  const goOn = useCallback((times: number) => {
    const { solids: all, copied: last } = live.current;
    const now = last && last.ids.map((id) => all.find((s) => s.id === id)).filter((s) => s !== undefined);
    if (!last || !now || now.length !== last.ids.length || !now.length) return;
    const step = stepBetween(last.from, now);
    const made: Solid[] = [];
    let from = now;
    let newest = now;
    for (let i = 0; i < times; i++) {
      from = newest;
      newest = renumber(repeat(newest, step), [...all, ...made]);
      made.push(...newest);
    }
    const row = [...last.row, ...made.map((s) => s.id)];
    const ids = newest.map((s) => s.id);
    if (times === 1) change([...all, ...made], ids);
    else {
      // A whole row made at once is one thing from here on.
      const group = nextGroup([...all, ...made]);
      change([...all, ...made].map((s) => (row.includes(s.id) ? { ...s, group } : s)), row);
    }
    setCopied({ ids, from, row });
  }, [change]);
  const isNewest = !!copied && copied.ids.length === picked.size && copied.ids.every((id) => picked.has(id));
  const copyBeside = useCallback(() => {
    const { copied: last, picked: now } = live.current;
    if (last && last.ids.length === now.size && last.ids.every((id) => now.has(id))) return goOn(1);
    const from = chosenNow();
    if (!from.length) return;
    const { min, max } = boxAround(from);
    copyBy([Math.ceil(max[0] - min[0]) + 4, 0, 0]);
  }, [copyBy, goOn]);
  const copyOnTop = useCallback(() => {
    const from = chosenNow();
    if (!from.length) return;
    const { min, max } = boxAround(from);
    copyBy([0, 0, max[2] - min[2]]);
  }, [copyBy]);
  const group = useCallback((on: boolean) => {
    const { solids: all, picked: now } = live.current;
    if (on ? now.size < 2 : !now.size) return;
    const g = on ? nextGroup(all) : undefined;
    change(all.map((s) => (now.has(s.id) ? { ...s, group: g } : s)), now);
  }, [change]);
  // Parts that touch but have no group: a click picks only one of them, so offer to join them up.
  const loose = useMemo(() => {
    if (held || !chosen.length || chosen.some((s) => s.group !== undefined)) return [];
    const building = buildingFor(solids, picked, null) ?? [];
    return building.length > chosen.length ? building.map((s) => s.id) : [];
  }, [held, chosen, solids, picked]);
  const groupAll = () => {
    const ids = new Set(loose);
    const g = nextGroup(solids);
    change(solids.map((s) => (ids.has(s.id) ? { ...s, group: g } : s)), ids);
  };
  const remove = useCallback(() => change(live.current.solids.filter((s) => !live.current.picked.has(s.id)), []), [change]);
  const dropDown = useCallback(() => {
    const { solids, picked } = live.current;
    commit(drop(solids, picked), solids);
    settle();
  }, [commit, settle]);

  /** The next part of the building up or down from the one picked. */
  const step = useCallback((by: 1 | -1) => {
    const { solids: all, picked: now } = live.current;
    const some = all.find((s) => now.has(s.id));
    if (!some) return;
    const family = all.filter((s) => (some.group === undefined ? s.group === undefined : s.group === some.group)).sort((a, b) => a.z - b.z || a.id - b.id);
    const i = now.size > 1 ? (by > 0 ? -1 : family.length) : family.indexOf(some);
    pick([family[(i + by + family.length) % family.length].id]);
  }, [pick]);
  /** Back out from one part to its group, then to nothing. */
  const letGo = useCallback(() => {
    const { solids: all, picked: now } = live.current;
    const some = all.find((s) => now.has(s.id));
    const members = some?.group === undefined ? [] : all.filter((s) => s.group === some.group).map((s) => s.id);
    pick(members.length > now.size && [...now].every((id) => members.includes(id)) ? members : []);
  }, [pick]);

  // With nothing picked it has to be clear which building is meant.
  const canSend = useMemo(() => !!held || picked.size > 0 || !!buildingFor(solids, picked, plot), [solids, picked, plot, held]);
  const send = () => {
    const building = buildingFor(solids, picked, plot);
    if (!building) return;
    saveSolids(solids);
    putOnMap(building, plot);
  };

  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inField = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement | null)?.tagName ?? '');
      const { tool, draft: d, picked, chip } = live.current;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape') {
        if (document.querySelector('[data-slot="popover-content"], [data-slot="dropdown-menu-content"]')) return;
        if (live.current.busy) return assistantRef.current?.stop();
        if (cancelRef.current) cancelRef.current();
        else if (d || tool !== 'pick') choose('pick');
        else if (chip) settle();
        else letGo();
        (document.activeElement as HTMLElement | null)?.blur();
        return;
      }
      if (inField) return;
      const mod = e.ctrlKey || e.metaKey;
      const act = (f: () => void) => {
        e.preventDefault();
        f();
      };
      if (live.current.busy && !(!mod && /^[f0t/]$/.test(k))) return;
      if (mod) {
        if (k === 'z') act(() => (d ? choose('pick') : travel(!e.shiftKey)));
        else if (k === 'y') act(() => travel(false));
        else if (k === 'd') act(copyBeside);
        else if (k === 'g') act(() => group(!e.shiftKey));
        else if (k === 'a') act(() => pick(live.current.solids.map((s) => s.id)));
        return;
      }
      if (e.altKey) return;
      const arrow = { ArrowLeft: [-1, 0, 0], ArrowRight: [1, 0, 0], ArrowUp: [0, 1, 0], ArrowDown: [0, -1, 0], PageUp: [0, 0, 1], PageDown: [0, 0, -1] }[e.key];
      if (chip && /^[0-9.]$/.test(e.key)) {
        return act(() => {
          setTyped(e.key);
          inputRef.current?.focus();
        });
      }
      if (arrow && picked.size) {
        return act(() => {
          const before = live.current.solids;
          const by = arrow.map((v) => v * (e.shiftKey ? FINE_M : STEP_M)) as Point3;
          commit(replace(before, ...shift(before.filter((s) => picked.has(s.id)), by)), before);
          settle();
        });
      }
      if (e.key === 'Enter' && d) return act(() => (d.stage === 'height' && d.solid ? finish(d.solid) : tool === 'draw' ? closeOutline(d) : d.solid && toHeight(d, d.solid)));
      if ((e.key === 'Delete' || e.key === 'Backspace') && d && tool === 'draw' && d.stage === 'base') return act(() => (d.pts.length > 1 ? setDraft({ ...d, pts: d.pts.slice(0, -1) }) : choose('draw')));
      if ((e.key === 'Delete' || e.key === 'Backspace') && picked.size) return act(remove);
      if (e.key === 'Tab' && picked.size && document.activeElement === document.body) return act(() => step(e.shiftKey ? -1 : 1));
      if (k === '/') act(() => setAssistant(true));
      else if (k === 'v') act(() => choose('pick'));
      else if (k === 's' || k === 'b') act(() => choose('square'));
      else if (k === 'c') act(() => choose('circle'));
      else if (k === 'l') act(() => choose('draw'));
      else if (k === 'd' && picked.size) act(dropDown);
      else if (k === 'f' || k === '0') act(() => view?.fit(live.current.solids));
      else if (k === 't') act(() => view?.fit(live.current.solids, 'above'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, choose, settle, pick, travel, copyBeside, commit, finish, closeOutline, toHeight, remove, dropDown, group, step, letGo]);

  // ----- What is drawn over the space -----

  const canvasCursor = tool !== 'pick' ? 'crosshair' : held ? 'grabbing' : hover ? (hoverPulls(solids, hover) ? (hover.side === ROOF ? 'ns-resize' : 'grab') : 'pointer') : '';
  useEffect(() => {
    if (view) view.canvas.style.cursor = canvasCursor;
  }, [view, canvasCursor]);

  const apply = () => {
    const text = typed;
    setTyped(null);
    inputRef.current?.blur();
    if (text !== null && chip) chip.apply(text);
  };
  const open = (id: StarterId) => {
    const all = live.current.solids;
    const at: Vec = all.length ? [Math.ceil(boxAround(all).max[0]) + 60, 0] : [0, 0];
    const made = place(id, at, nextId(all), nextGroup(all));
    choose('pick');
    change([...all, ...made], id === 'skyline' ? [] : made.map((s) => s.id));
    view?.fit(made);
  };

  // ----- The assistant -----

  const onStart = () => {
    const { solids: all, picked: now } = live.current;
    choose('pick');
    setPicked(now);
    setBefore(all);
    setCopied(null);
    return { solids: all, picked: now, plot, around: plot?.around ?? [] };
  };
  /** Shows what an action did; new parts come one after the other, the way they were made. */
  const onShow = async ({ solids: next, touched, made }: Outcome, signal: AbortSignal) => {
    const ids = new Set(touched);
    const theirs = next.filter((s) => ids.has(s.id));
    if (view && theirs.length && !view.sees(theirs)) view.fit(buildingFor(next, ids, null) ?? theirs, 'same');
    const order = new Map(made.map((id, i) => [id, i]));
    const each = Math.min(PART_MS, ROW_MS / Math.max(1, made.length));
    const still = document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const from = performance.now(); !still && !signal.aborted; ) {
      const count = 1 + Math.floor((performance.now() - from) / each);
      if (count >= made.length) break;
      setSolids(next.filter((s) => (order.get(s.id) ?? -1) < count));
      await new Promise((done) => setTimeout(done, Math.max(16, each)));
    }
    setSolids(next);
    setPicked(ids);
    live.current.solids = next;
    if (!still) await new Promise((done) => setTimeout(done, PART_MS));
  };
  const onEnd = (worked: number[]) => {
    const { solids: now, before: was } = live.current;
    // One step for all of it, so one Undo takes it back.
    if (was && was !== now) setHistory((h) => ({ past: [...h.past, was], future: [] }));
    setBefore(null);
    pick(worked);
  };

  const slideFrom = useRef<Solid[] | null>(null);
  const onInspect = (next: Solid, done: boolean) => {
    slideFrom.current ??= live.current.solids;
    const all = replace(live.current.solids, next);
    if (done) {
      commit(all, slideFrom.current);
      slideFrom.current = null;
    } else setSolids(all);
    settle();
  };

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-[#eef1f5] text-foreground select-none">
      <div ref={hostRef} className="absolute inset-0" />
      {view && (
        <>
          <Lines view={view} guides={guides} outline={draft && tool === 'draw' && draft.stage === 'base' ? { pts: draft.pts, to: draft.to, z: draft.z } : null} aim={aim} />
          {middle && around && !draft && !busy && held?.grip !== 'pull' && (
            <Gizmo
              view={view}
              at={middle}
              turn={{ at: [middle[0], middle[1], around.min[2]], r: Math.hypot(around.max[0] - around.min[0], around.max[1] - around.min[1]) / 2 + 3 }}
              held={held?.grip ?? null}
              heldAngle={held?.angle ?? null}
              onGrip={onGrip}
            />
          )}
          {plot && !draft && (
            <Pinned view={view} at={[...plotLabelAt(plot.outline), 0]}>
              <button type="button" title="Go to your plot" onClick={() => view.fitOutline(plot.outline)} className="pointer-events-auto rounded-md bg-[#2f6fdb] px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-white outline-none focus-visible:ring-2 focus-visible:ring-ring">
                Your plot
              </button>
            </Pinned>
          )}
          {chip && (
            <Pinned view={view} at={chip.at}>
              <label className={cn('flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs whitespace-nowrap text-white shadow-lg shadow-slate-900/25', !draft && !held && 'pointer-events-auto')}>
                <input
                  ref={inputRef}
                  aria-label="Size"
                  value={typed ?? chip.text}
                  style={{ width: `${Math.max(2, (typed ?? chip.text).length) + 0.5}ch` }}
                  onFocus={(e) => typed === null && e.currentTarget.select()}
                  onChange={(e) => setTyped(e.currentTarget.value)}
                  onBlur={() => setTyped(null)}
                  onKeyDown={(e) => e.key === 'Enter' && apply()}
                  className="bg-transparent text-right font-medium tabular-nums outline-none"
                />
                <span className="text-white/60">{chip.unit}</span>
              </label>
            </Pinned>
          )}
        </>
      )}

      <div inert={busy} className={cn('transition-opacity', busy && 'opacity-50')}>
      <TopBar canUndo={history.past.length > 0} canRedo={history.future.length > 0} onUndo={() => travel(true)} onRedo={() => travel(false)} onClear={solids.length ? () => change([], []) : null} onSend={canSend && !draft ? send : null} hasPlot={!!plot} onMap={() => location.assign('/')} empty={!solids.length} />
      {chosen.length > 0 && !draft && !busy && (
        <div className="absolute top-4 right-4 z-10">
          <Inspector picked={chosen} onChange={onInspect} onRepeat={isNewest ? goOn : null} onGroup={group} looseIn={loose.length} onGroupAll={groupAll} onCopy={copyBeside} onStack={copyOnTop} onDrop={dropDown} onDelete={remove} />
        </div>
      )}
      <Toolbar canAsk={canAsk} tool={tool} onTool={choose} onStarter={open} onFit={() => view?.fit(solids)} onAbove={() => view?.fit(solids, 'above')} empty={!solids.length && !draft && !busy} hint={busy ? <>The assistant is building · <Kbd>Esc</Kbd> to stop</> : hintFor(tool, draft, held?.grip ?? null, hover, chosen.length, !!chip, hover ? hoverPulls(solids, hover) : false, chosen.some((s) => s.group !== undefined))} />
      </div>
      {canAsk && <Assistant ref={assistantRef} open={assistant} onOpen={setAssistant} busy={busy} picked={picked.size} hasPlot={!!plot} onStart={onStart} onShow={onShow} onEnd={onEnd} />}
    </div>
  );
}

/** The corner of the plot nearest the usual view, where its label stays clear of the building. */
const plotLabelAt = (outline: Vec[]): Vec => outline.reduce((a, b) => (b[1] - 0.6 * b[0] < a[1] - 0.6 * a[0] ? b : a));

const hoverPulls = (solids: Solid[], hit: Hit) => {
  const s = solids.find((o) => o.id === hit.id);
  return !!s && canPull(s, hit.side);
};

const sidesOf = (s: Solid) => (s.base.kind === 'circle' ? 0 : s.base.pts.length);

/** Where a point on a face ends up after the face was pulled. */
function follow(from: Solid, now: Solid, hit: Hit): Point3 {
  if (hit.side === ROOF) return [hit.at[0], hit.at[1], now.z + now.height];
  const out = outOf(from, hit.side, hit.at);
  const d = (acrossOf(now, hit.side) - acrossOf(from, hit.side)) * (from.base.kind === 'circle' ? 0.5 : 1);
  return [hit.at[0] + out[0] * d, hit.at[1] + out[1] * d, hit.at[2]];
}

/**
 * Lines a move up with other solids: when a side or middle comes close to one of theirs, `by` is
 * nudged to match and the line they share is returned for drawing.
 */
function align(box: { min: Point3; max: Point3 }, by: Point3, others: { min: Point3; max: Point3 }[], axes: number[]): [Point3, Point3][] {
  const out: [Point3, Point3][] = [];
  for (const i of axes) {
    const marks = (b: { min: Point3; max: Point3 }) => (i === 2 ? [b.min[2], b.max[2]] : [b.min[i], (b.min[i] + b.max[i]) / 2, b.max[i]]);
    const mine = marks(box).map((v) => v + by[i]);
    let best: { d: number; at: number; other: { min: Point3; max: Point3 } } | null = null;
    const offer = (theirs: number[], other: { min: Point3; max: Point3 }) => {
      for (const t of theirs) for (const m of i === 2 ? mine.slice(0, 1) : mine) if (Math.abs(t - m) < (best?.d ?? SNAP_M)) best = { d: Math.abs(t - m), at: t, other };
    };
    for (const o of others) offer(marks(o), o);
    if (i === 2) offer([0], { min: [0, 0, 0], max: [0, 0, 0] });
    const found = best as { d: number; at: number; other: { min: Point3; max: Point3 } } | null;
    if (!found) continue;
    const m = mine.reduce((a, b) => (Math.abs(b - found.at) < Math.abs(a - found.at) ? b : a));
    by[i] += found.at - m;
    if (i === 2) continue;
    const j = 1 - i;
    const z = Math.min(box.min[2] + by[2], found.other.min[2]);
    const ends = [box.min[j] + by[j], box.max[j] + by[j], found.other.min[j], found.other.max[j]];
    const p = (v: number): Point3 => (i === 0 ? [found.at, v, z] : [v, found.at, z]);
    out.push([p(Math.min(...ends) - 4), p(Math.max(...ends) + 4)]);
  }
  return out;
}

/** Keeps its content next to a point in the space, above it. */
function Pinned({ view, at, children }: { view: StudioView; at: Point3; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const p = view.project(at);
    if (ref.current && p) ref.current.style.transform = `translate(-50%, -100%) translate(${p.x}px, ${p.y - 18}px)`;
  }, [view, at]);
  useLayoutEffect(() => {
    place();
    return view.watch(place);
  }, [view, place]);
  return (
    <div ref={ref} className="pointer-events-none absolute top-0 left-0 z-10">
      {children}
    </div>
  );
}

/** The outline being drawn, the lines a move snaps to, and where the next shape would start. */
function Lines({ view, guides, outline, aim }: { view: StudioView; guides: [Point3, Point3][]; outline: { pts: Vec[]; to: Vec; z: number } | null; aim: Point3 | null }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => view.watch(redraw), [view]);
  const p = (at: Point3) => view.project(at);
  const path = outline && [...outline.pts, outline.to].map((v) => p([...v, outline.z])).filter((v) => v !== null);
  const start = aim && p(aim);
  return (
    <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
      {guides.map(([a, b], i) => {
        const [u, v] = [p(a), p(b)];
        return u && v ? <path key={i} d={`M${u.x} ${u.y}L${v.x} ${v.y}`} stroke="#d946a6" strokeWidth={1.5} strokeDasharray="5 4" /> : null;
      })}
      {path && path.length > 0 && (
        <>
          <path d={`M${path.map((v) => `${v.x} ${v.y}`).join('L')}${path.length > 3 ? 'Z' : ''}`} fill="#19b27b" fillOpacity={0.15} stroke="#0b7f56" strokeWidth={2} strokeLinejoin="round" />
          {path.slice(0, -1).map((v, i) => (
            <circle key={i} cx={v.x} cy={v.y} r={i === 0 ? 6 : 4} fill="#fff" stroke="#0b7f56" strokeWidth={2} />
          ))}
        </>
      )}
      {start && <circle cx={start.x} cy={start.y} r={4.5} fill="#0b7f56" stroke="#fff" strokeWidth={1.5} />}
    </svg>
  );
}

function hintFor(tool: Tool, draft: Draft | null, held: Grip | 'pull' | null, hover: Hit | null, picked: number, chip: boolean, pulls: boolean, inGroup: boolean): ReactNode {
  if (draft?.stage === 'height') return <>Move up to give it height, click to finish · or type a height and press <Kbd>Enter</Kbd></>;
  if (draft && tool === 'draw') return draft.pts.length > 2 ? <>Click the first point or press <Kbd>Enter</Kbd> to close the outline</> : 'Click to add corners';
  if (draft) return <>Drag out the size · or type it, like 20 × 30, and press <Kbd>Enter</Kbd></>;
  if (tool === 'draw') return 'Click on the grid, or on a roof, to place the first corner';
  if (tool !== 'pick') return 'Drag on the grid, or on a roof, to draw the base';
  if (held === 'plane') return 'Move over another roof to stand on it';
  if (held) return <><Kbd>Shift</Kbd> for finer steps · <Kbd>Esc</Kbd> to cancel</>;
  if (chip) return <>Type a number and press <Kbd>Enter</Kbd> to set it exactly</>;
  if (hover && pulls) return hover.side === ROOF ? 'Drag to change the height · Click to pick' : 'Drag to resize · Click to pick';
  if (hover) return 'Click to pick';
  if (picked && inGroup) return <>Click a part to pick it alone · <Kbd>Tab</Kbd> for the next one up · <Kbd>Esc</Kbd> to go back</>;
  if (picked) return <>Drag a handle · hold <Kbd>Ctrl</Kbd> to take a copy along · <Kbd>Ctrl</Kbd><Kbd>D</Kbd> repeats the last copy</>;
  return null;
}
