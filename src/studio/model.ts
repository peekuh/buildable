import type { Vec } from '../editor/geometry';
import { ringArea } from '../editor/setback';
import type { Point3 } from '../editor/ray';
import { moveSide, overlap, room, sideOf } from '../rules/plan';

/** What a solid is drawn from: a circle, or straight sides (counter-clockwise), around its own middle. */
export type Base = { kind: 'circle'; r: number } | { kind: 'poly'; pts: Vec[] };

/**
 * One part of a building: a base outline pulled straight up. Everything else, a spiral or a taper
 * included, is several of these: a floor copied, changed a little, and repeated.
 */
export interface Solid {
  id: number;
  base: Base;
  /** Where the middle of its underside is, m. */
  x: number;
  y: number;
  z: number;
  /** Turn of the whole solid, degrees. */
  turn: number;
  height: number;
  /** Radius the corners are rounded to, m. */
  corner: number;
  /** Solids with the same number are picked together; none when on its own. */
  group?: number;
}

export const FLOOR_M = 3.2;
export const MIN_SIZE_M = 2;
const CORNER_STEPS = 7;
const CIRCLE_STEPS = 96;
const RAD = Math.PI / 180;

/** Which part of a solid something belongs to: a side's number, or one of these. */
export const CORNER = -1;
export const ROOF = -2;
export const UNDERSIDE = -3;

export const plain = { corner: 0, turn: 0 };

/** Base outlines to start from, each filling a 1 × 1 square around its middle. */
export type ShapeId = 'square' | 'circle' | 'hexagon' | 'triangle' | 'ell' | 'court' | 'cross';
const regular = (n: number, from: number): Vec[] => fill(Array.from({ length: n }, (_, i): Vec => [Math.cos((from + (360 * i) / n) * RAD), Math.sin((from + (360 * i) / n) * RAD)]));
const fill = (pts: Vec[]): Vec[] => {
  const { w, d, cx, cy } = bounds(pts);
  return pts.map(([x, y]) => [(x - cx) / w, (y - cy) / d]);
};
const third = 1 / 3;
export const SHAPES: Record<Exclude<ShapeId, 'circle'>, Vec[]> = {
  square: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]],
  hexagon: regular(6, 0),
  triangle: regular(3, 90),
  ell: [[-0.5, -0.5], [0.5, -0.5], [0.5, -0.5 + third], [-0.5 + third, -0.5 + third], [-0.5 + third, 0.5], [-0.5, 0.5]],
  court: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [0.5 - third, 0.5], [0.5 - third, -0.5 + third], [-0.5 + third, -0.5 + third], [-0.5 + third, 0.5], [-0.5, 0.5]],
  cross: [[-0.17, -0.5], [0.17, -0.5], [0.17, -0.17], [0.5, -0.17], [0.5, 0.17], [0.17, 0.17], [0.17, 0.5], [-0.17, 0.5], [-0.17, 0.17], [-0.5, 0.17], [-0.5, -0.17], [-0.17, -0.17]],
};

export function bounds(pts: Vec[]): { w: number; d: number; cx: number; cy: number } {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { w: x1 - x0, d: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

export const sizeOf = (b: Base): { w: number; d: number } => (b.kind === 'circle' ? { w: 2 * b.r, d: 2 * b.r } : bounds(b.pts));

/** A shape stretched over a rectangle `w` × `d`. */
export const shapeBase = (shape: ShapeId, w: number, d: number): Base =>
  shape === 'circle' ? { kind: 'circle', r: Math.min(w, d) / 2 } : { kind: 'poly', pts: SHAPES[shape].map(([x, y]) => [x * w, y * d]) };

const rotate = ([x, y]: Vec, deg: number): Vec => {
  const [c, s] = [Math.cos(deg * RAD), Math.sin(deg * RAD)];
  return [x * c - y * s, x * s + y * c];
};

/** A point of the base where the solid stands. */
export function placed(s: Solid, p: Vec): Vec {
  const [x, y] = rotate(p, s.turn);
  return [x + s.x, y + s.y];
}

export interface Outline {
  ring: Vec[];
  /** The side each piece (from `ring[i]` to the next point) belongs to. */
  side: number[];
  /** Points where the wall turns sharply: they get an upright edge. */
  sharp: number[];
}

/** The base outline with its corners rounded. */
export function outlineOf(s: Solid): Outline {
  if (s.base.kind === 'circle') {
    const r = s.base.r;
    const ring = Array.from({ length: CIRCLE_STEPS }, (_, i): Vec => [r * Math.cos((2 * Math.PI * i) / CIRCLE_STEPS), r * Math.sin((2 * Math.PI * i) / CIRCLE_STEPS)]);
    return { ring, side: ring.map(() => 0), sharp: [] };
  }
  const { pts } = s.base;
  const n = pts.length;
  const sides = pts.map((_, i) => sideOf(pts, i));
  // Where each corner's arc starts and ends; a sharp corner is a single point.
  const corners = pts.map((p, i) => {
    const [before, after] = [sides[(i + n - 1) % n], sides[i]];
    const u: Vec = [(before.b[0] - before.a[0]) / before.lengthM, (before.b[1] - before.a[1]) / before.lengthM];
    const v: Vec = [(after.b[0] - after.a[0]) / after.lengthM, (after.b[1] - after.a[1]) / after.lengthM];
    const turn = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
    const half = Math.tan(Math.abs(turn) / 2);
    const reach = Math.min(s.corner * half, 0.49 * Math.min(before.lengthM, after.lengthM));
    if (reach < 0.05 || Math.abs(turn) < 0.05) return { arc: [p], sharp: Math.abs(turn) > 0.4 };
    const r = reach / half;
    const way = Math.sign(turn);
    const from: Vec = [p[0] - u[0] * reach, p[1] - u[1] * reach];
    const c: Vec = [from[0] - u[1] * r * way, from[1] + u[0] * r * way];
    const arc = Array.from({ length: CORNER_STEPS + 1 }, (_, k): Vec => {
      const [x, y] = rotate([from[0] - c[0], from[1] - c[1]], ((turn * k) / CORNER_STEPS) / RAD);
      return [c[0] + x, c[1] + y];
    });
    return { arc, sharp: false };
  });
  const ring: Vec[] = [];
  const side: number[] = [];
  const sharp: number[] = [];
  corners.forEach((c, i) => {
    if (c.sharp) sharp.push(ring.length);
    c.arc.forEach((p, k) => {
      ring.push(p);
      side.push(k < c.arc.length - 1 ? CORNER : i);
    });
  });
  return { ring, side, sharp };
}

export const floorsOf = (s: Solid): number => Math.max(1, Math.round(s.height / FLOOR_M));

/** Floor area over all floors, m². */
export const floorAreaOf = (s: Solid): number => floorsOf(s) * (s.base.kind === 'circle' ? Math.PI * s.base.r ** 2 : Math.abs(ringArea(s.base.pts)));

/** Whether a side can be pulled in or out. */
export const canPull = (s: Solid, side: number): boolean => {
  if (side < 0) return side === ROOF;
  if (s.base.kind === 'circle') return true;
  const [lo, hi] = room(s.base.pts, side);
  return lo < 0 || hi > 0;
};

/** Direction out of a side, where the solid stands; a round one's depends on the spot. */
export function outOf(s: Solid, side: number, at: Point3): Vec {
  if (s.base.kind === 'circle') {
    const [x, y] = [at[0] - s.x, at[1] - s.y];
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  }
  return rotate(sideOf(s.base.pts, side).out, s.turn);
}

/** The base kept around its own middle, so it goes on turning about it. */
function centred(s: Solid, pts: Vec[]): Solid {
  const { cx, cy } = bounds(pts);
  const [x, y] = rotate([cx, cy], s.turn);
  return { ...s, base: { kind: 'poly', pts: pts.map((p): Vec => [p[0] - cx, p[1] - cy]) }, x: s.x + x, y: s.y + y };
}

/** How big the solid is across a side: what pulling it changes. */
export function acrossOf(s: Solid, side: number): number {
  if (s.base.kind === 'circle') return 2 * s.base.r;
  const { a, out } = sideOf(s.base.pts, side);
  const along = (p: Vec) => p[0] * out[0] + p[1] * out[1];
  return along(a) - Math.min(...s.base.pts.map(along));
}

/** Pulls a side until the solid is `size` across it. */
export function setAcross(s: Solid, side: number, size: number): Solid {
  if (s.base.kind === 'circle') return { ...s, base: { kind: 'circle', r: Math.max(MIN_SIZE_M, size) / 2 } };
  const [lo, hi] = room(s.base.pts, side);
  const d = Math.max(lo, Math.min(hi, Math.max(MIN_SIZE_M, size) - acrossOf(s, side)));
  return d ? centred(s, moveSide(s.base.pts, side, d)) : s;
}

/** Stretches the whole base to a width and depth. */
export function setSize(s: Solid, w: number, d: number): Solid {
  if (s.base.kind === 'circle') return { ...s, base: { kind: 'circle', r: Math.max(MIN_SIZE_M, w) / 2 } };
  const now = bounds(s.base.pts);
  const [kx, ky] = [Math.max(MIN_SIZE_M, w) / now.w, Math.max(MIN_SIZE_M, d) / now.d];
  return { ...s, base: { kind: 'poly', pts: s.base.pts.map(([x, y]): Vec => [x * kx, y * ky]) } };
}

/** The box around a solid, along the grid. */
export function boxOf(s: Solid): { min: Point3; max: Point3 } {
  const at = outlineOf(s).ring.map((p) => placed(s, p));
  const { w, d, cx, cy } = bounds(at);
  return { min: [cx - w / 2, cy - d / 2, s.z], max: [cx + w / 2, cy + d / 2, s.z + s.height] };
}

export function boxAround(solids: Solid[]): { min: Point3; max: Point3 } {
  const boxes = solids.map(boxOf);
  const pick = (f: (...n: number[]) => number, key: 'min' | 'max') => [0, 1, 2].map((i) => f(...boxes.map((b) => b[key][i]))) as Point3;
  return { min: pick(Math.min, 'min'), max: pick(Math.max, 'max') };
}

export const nextId = (solids: Solid[]): number => Math.max(0, ...solids.map((s) => s.id)) + 1;

/** Solids turned together about a shared middle. */
export function turnTogether(solids: Solid[], about: Vec, deg: number): Solid[] {
  return solids.map((s) => {
    const [x, y] = rotate([s.x - about[0], s.y - about[1]], deg);
    return { ...s, x: about[0] + x, y: about[1] + y, turn: tidyTurn(s.turn + deg) };
  });
}
export const tidyTurn = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;

export const shift = (solids: Solid[], by: Point3): Solid[] => solids.map((s) => ({ ...s, x: s.x + by[0], y: s.y + by[1], z: s.z + by[2] }));

/** What was done to a copy after it was made: repeating it carries on the same way. */
export interface Step {
  by: Point3;
  turn: number;
  /** Width, depth and height next to the original's. */
  size: Point3;
}

/** The middle of several solids and where the lowest stands: what a step is measured by. */
const centre = (solids: Solid[]): Point3 => [solids.reduce((n, s) => n + s.x, 0) / solids.length, solids.reduce((n, s) => n + s.y, 0) / solids.length, Math.min(...solids.map((s) => s.z))];

/** How copies differ from what they were copied from, one for one. */
export function stepBetween(from: Solid[], now: Solid[]): Step {
  const [p, q] = [centre(from), centre(now)];
  const [a, b] = [sizeOf(from[0].base), sizeOf(now[0].base)];
  return { by: [q[0] - p[0], q[1] - p[1], q[2] - p[2]], turn: now[0].turn - from[0].turn, size: [b.w / a.w, b.d / a.d, now[0].height / from[0].height] };
}

/** The next copies in the row: moved, turned and resized once more by the same step. */
export function repeat(solids: Solid[], { by, turn, size }: Step): Solid[] {
  const c = centre(solids);
  const alike = Math.abs(size[0] - 1) < 1e-6 && Math.abs(size[1] - 1) < 1e-6;
  return solids.map((s) => {
    const { w, d } = sizeOf(s.base);
    const sized = alike ? s : { ...setSize(s, w * size[0], d * size[1]), corner: s.corner * Math.min(size[0], size[1]) };
    const [x, y] = rotate([s.x - c[0], s.y - c[1]], turn);
    return { ...sized, height: s.height * size[2], x: c[0] + x + by[0], y: c[1] + y + by[1], z: s.z + by[2], turn: tidyTurn(s.turn + turn) };
  });
}

/** Copies with numbers of their own; groups among them become new groups. */
export function renumber(copies: Solid[], among: Solid[]): Solid[] {
  let id = nextId(among);
  let group = nextGroup(among);
  const groups = new Map<number, number>();
  return copies.map((s) => {
    if (s.group !== undefined && !groups.has(s.group)) groups.set(s.group, group++);
    return { ...s, id: id++, group: s.group === undefined ? undefined : groups.get(s.group) };
  });
}
export const nextGroup = (solids: Solid[]): number => Math.max(0, ...solids.map((s) => s.group ?? 0)) + 1;

/** Whether a drawn outline has room inside and doesn't cross itself. */
export function drawable(pts: Vec[]): boolean {
  if (pts.length < 3 || Math.abs(ringArea(pts)) < 4) return false;
  const side = (a: Vec, b: Vec, c: Vec) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  for (let i = 0; i < pts.length; i++) {
    for (let k = i + 2; k < pts.length; k++) {
      if (i === 0 && k === pts.length - 1) continue;
      const [a, b, c, d] = [pts[i], pts[i + 1], pts[k], pts[(k + 1) % pts.length]];
      if (side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b)) return false;
    }
  }
  return true;
}

/** A solid from an outline drawn on the grid. */
export function fromOutline(id: number, pts: Vec[], z: number, height: number): Solid {
  const ring = ringArea(pts) > 0 ? pts : [...pts].reverse();
  return centred({ id, base: { kind: 'poly', pts: ring }, x: 0, y: 0, z, height, ...plain }, ring);
}

/** The solids brought straight down onto the highest roof below them, or the ground. */
export function drop(solids: Solid[], moving: ReadonlySet<number>): Solid[] {
  const falling = solids.filter((s) => moving.has(s.id));
  const outline = (s: Solid) => outlineOf(s).ring.map((p) => placed(s, p));
  let fall = Infinity;
  for (const s of falling) {
    const under = outline(s);
    const roofs = solids.filter((o) => !moving.has(o.id) && o.z + o.height <= s.z + 0.01 && overlap(under, outline(o))).map((o) => o.z + o.height);
    fall = Math.min(fall, s.z - Math.max(0, ...roofs));
  }
  return fall ? solids.map((s) => (moving.has(s.id) ? { ...s, z: s.z - fall } : s)) : solids;
}
