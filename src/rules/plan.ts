import { ClipType, EndType, FillRule, JoinType, PolyTreeD, booleanOpDWithPolyTree, inflatePathsD, intersectD, type PathD, type PolyPathD } from 'clipper2-ts';
import type { Vec } from '../editor/geometry';
import type { Ray } from '../editor/ray';
import { ringArea } from '../editor/setback';
import { type BuildingType, PARKING_FLOOR_M } from './data';
import type { Block, BlockUse } from './engine';

/**
 * A building as blocks the user can reshape: each has its own outline and a run of levels. Blocks
 * may touch or overlap; where they do they are one building. Every operation here is pure and
 * returns a new plan, so a drag is always worked out from the plan it started on.
 */
export interface PlanBlock {
  id: number;
  /** Counter-clockwise, local metres. */
  ring: Vec[];
  /** Its lowest level; 0 is the ground floor. */
  from: number;
  floors: number;
}

export interface Plan {
  blocks: PlanBlock[];
  /** Levels 1 to this hold parking, whichever block they belong to. */
  parking: number;
}

/** A side of a block (the edge from `ring[edge]`) or its roof. */
export type Face = { block: number; edge: number } | { block: number; edge: 'roof' };

export const MIN_SIDE_M = 3;
const ON_LINE_M = 0.05;
const TOUCH_M = 0.1;
const SAME_WAY = 0.9995;
const CURVE_M = 1.5; // shorter sides are pieces of a curve or a rounded corner
const SQUARE_ENOUGH = 0.2; // sine of the least angle between a side and the ones it slides along
const STACK_INSET_M = 3;
const STACK_FLOORS = 4;
const COPY_GAP_M = 6;
const PRECISION = 2;

const toPath = (r: Vec[]): PathD => r.map(([x, y]) => ({ x, y }));
const toRing = (p: PathD): Vec[] => p.map((q): Vec => [q.x, q.y]);
const top = (b: PlanBlock) => b.from + b.floors;
const find = (plan: Plan, id: number) => plan.blocks.find((b) => b.id === id);
const nextId = (plan: Plan) => Math.max(-1, ...plan.blocks.map((b) => b.id)) + 1;

/** Height of the bottom of a level above the ground, m. */
export function levelZ(level: number, parking: number, t: BuildingType): number {
  if (level <= 0) return 0;
  const cars = Math.min(level - 1, parking);
  return t.groundFloorM + cars * PARKING_FLOOR_M + (level - 1 - cars) * t.floorM;
}

export const levelUse = (level: number, parking: number): BlockUse => (level === 0 ? 'ground' : level <= parking ? 'parking' : 'use');

/** Outlines joined where they meet, as outer rings only: a ring around a hole comes back in two halves. */
export function join(rings: Vec[][]): Vec[][] {
  if (rings.length < 2) return rings;
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(ClipType.Union, rings.map(toPath), [], tree, FillRule.NonZero, PRECISION);
  const out: Vec[][] = [];
  const visit = (node: PolyPathD) => {
    const outer = node.poly ?? [];
    const holes = Array.from({ length: node.count }, (_, i) => node.child(i));
    if (!holes.length) out.push(toRing(outer));
    else {
      // Cut through the middle of the first hole; each half is joined again without it.
      const hole = holes[0].poly ?? [];
      const x = hole.reduce((s, p) => s + p.x, 0) / (hole.length || 1);
      const far = 1e5;
      for (const [a, b] of [[-far, x], [x, far]]) {
        const half: PathD = [{ x: a, y: -far }, { x: b, y: -far }, { x: b, y: far }, { x: a, y: far }];
        const pieces = intersectD([outer, ...holes.map((h) => h.poly ?? [])], [half], FillRule.EvenOdd, PRECISION).map(toRing);
        out.push(...(pieces.some((r) => ringArea(r) < 0) ? join(pieces.filter((r) => ringArea(r) > 0)) : pieces));
      }
      for (const h of holes) for (let i = 0; i < h.count; i++) visit(h.child(i));
    }
  };
  for (let i = 0; i < tree.count; i++) visit(tree.child(i));
  return out.filter((r) => ringArea(r) > 0.5);
}

/** The building as runs of identical floors, for drawing it and measuring it. */
export function planBlocks(plan: Plan, t: BuildingType): Block[] {
  const cuts = new Set<number>([1, plan.parking + 1]);
  for (const b of plan.blocks) cuts.add(b.from).add(top(b));
  const height = Math.max(0, ...plan.blocks.map(top));
  const levels = [...cuts].filter((l) => l >= 0 && l <= height).sort((a, b) => a - b);
  const out: Block[] = [];
  for (let i = 0; i + 1 < levels.length; i++) {
    const [from, to] = [levels[i], levels[i + 1]];
    const rings = join(plan.blocks.filter((b) => b.from <= from && top(b) >= to).map((b) => b.ring));
    if (!rings.length) continue;
    out.push({
      z0: levelZ(from, plan.parking, t),
      z1: levelZ(to, plan.parking, t),
      rings,
      areaM2: rings.reduce((s, r) => s + ringArea(r), 0),
      floors: to - from,
      use: levelUse(from, plan.parking),
      inset: 0,
      court: null,
      cells: [],
    });
  }
  return out;
}

export interface Side {
  a: Vec;
  b: Vec;
  /** Unit direction out of the block. */
  out: Vec;
  lengthM: number;
}

export function sideOf(ring: Vec[], i: number): Side {
  const a = ring[i];
  const b = ring[(i + 1) % ring.length];
  const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
  return { a, b, lengthM, out: [(b[1] - a[1]) / lengthM, -(b[0] - a[0]) / lengthM] };
}

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1];

/**
 * The sides that move together when one is pulled: those in line with it on touching blocks at the
 * same levels, as they look like one wall; and the far side of any block that shares the wall, so
 * no gap opens between the two. With `alone`, in-line walls of other blocks stay put.
 */
export function movingSides(plan: Plan, face: { block: number; edge: number }, alone: boolean): { block: number; edge: number; with: 1 | -1 }[] {
  const start = find(plan, face.block);
  if (!start) return [];
  const wall = sideOf(start.ring, face.edge);
  const along: Vec = [-wall.out[1], wall.out[0]];
  const offset = dot(wall.a, wall.out);
  const flat = plan.blocks.flatMap((b) =>
    b.ring.flatMap((_, edge) => {
      const s = sideOf(b.ring, edge);
      const way = dot(s.out, wall.out);
      if (Math.abs(way) < SAME_WAY || Math.abs(dot(s.a, wall.out) - offset) > ON_LINE_M) return [];
      const [p, q] = [dot(s.a, along), dot(s.b, along)];
      return [{ block: b, edge, with: (way > 0 ? 1 : -1) as 1 | -1, from: Math.min(p, q), to: Math.max(p, q) }];
    }),
  );
  type Flat = (typeof flat)[number];
  const sameLevels = (a: Flat, b: Flat) => a.block.from < top(b.block) && b.block.from < top(a.block);
  const moving = flat.filter((f) => f.block === start && f.edge === face.edge);
  if (!alone) {
    for (let i = 0; i < moving.length; i++) {
      const m = moving[i];
      for (const f of flat) if (f.with === 1 && !moving.includes(f) && sameLevels(m, f) && f.from <= m.to + TOUCH_M && m.from <= f.to + TOUCH_M) moving.push(f);
    }
  }
  const shared = flat.filter((f) => f.with === -1 && moving.some((m) => sameLevels(m, f) && Math.min(f.to, m.to) - Math.max(f.from, m.from) > TOUCH_M));
  return [...moving, ...shared].map((f) => ({ block: f.block.id, edge: f.edge, with: f.with }));
}

/** How far one side can move before it or a side next to it gets too short: [inwards, outwards]. */
export function room(ring: Vec[], i: number): [number, number] {
  const n = ring.length;
  const { out, lengthM } = sideOf(ring, i);
  if (lengthM < CURVE_M) return [0, 0];
  let lo = -Infinity;
  let hi = Infinity;
  let widens = 0; // how much longer the side itself gets per metre outwards
  for (const [edge, end] of [[(i + n - 1) % n, 1], [(i + 1) % n, -1]] as const) {
    const s = sideOf(ring, edge);
    const slope = (dot([s.b[0] - s.a[0], s.b[1] - s.a[1]], out) / s.lengthM) * end;
    // Nearly in line with it, or part of a curve: no corner to slide along.
    if (Math.abs(slope) < SQUARE_ENOUGH || s.lengthM < CURVE_M) return [0, 0];
    const lean = dot([s.b[0] - s.a[0], s.b[1] - s.a[1]], [-out[1], out[0]]) / s.lengthM;
    widens -= lean / slope;
    const spare = Math.max(0, s.lengthM - MIN_SIDE_M) * Math.abs(slope);
    if (slope > 0) lo = Math.max(lo, -spare);
    else hi = Math.min(hi, spare);
  }
  const spare = Math.max(0, lengthM - MIN_SIDE_M);
  if (widens > 1e-6) lo = Math.max(lo, -spare / widens);
  else if (widens < -1e-6) hi = Math.min(hi, spare / -widens);
  return [lo, hi];
}

/** Whether a side can be pulled at all. */
export function canPull(ring: Vec[], i: number): boolean {
  const [lo, hi] = room(ring, i);
  return lo < 0 || hi > 0;
}

/** One side moved straight out by `d`; the sides next to it stretch along their own lines. */
export function moveSide(ring: Vec[], i: number, d: number): Vec[] {
  const n = ring.length;
  const { a, b, out } = sideOf(ring, i);
  const slide = (p: Vec, edge: number): Vec => {
    const s = sideOf(ring, edge);
    const dir: Vec = [(s.b[0] - s.a[0]) / s.lengthM, (s.b[1] - s.a[1]) / s.lengthM];
    const k = d / dot(dir, out);
    return [p[0] + dir[0] * k, p[1] + dir[1] * k];
  };
  const next = [...ring];
  next[i] = slide(a, (i + n - 1) % n);
  next[(i + 1) % n] = slide(b, (i + 1) % n);
  return next;
}

/** Pulls a side out (or in, when negative) by up to `d` metres. */
export function pullSide(plan: Plan, face: { block: number; edge: number }, d: number, alone: boolean): { plan: Plan; moved: number } {
  const sides = movingSides(plan, face, alone);
  let moved = d;
  for (const s of sides) {
    const [lo, hi] = room(find(plan, s.block)!.ring, s.edge);
    moved = s.with === 1 ? Math.max(lo, Math.min(hi, moved)) : Math.max(-hi, Math.min(-lo, moved));
  }
  if (!moved) return { plan, moved: 0 };
  const blocks = plan.blocks.map((b) => sides.filter((s) => s.block === b.id).reduce((out, s) => ({ ...out, ring: moveSide(out.ring, s.edge, moved * s.with) }), b));
  return { plan: { ...plan, blocks }, moved };
}

/** The size of a block across a side, which is what pulling that side changes. */
export function depthOf(ring: Vec[], i: number): number {
  const { a, out } = sideOf(ring, i);
  return dot(a, out) - Math.min(...ring.map((p) => dot(p, out)));
}

/** Whether two outlines share more than an edge. */
export const overlap = (a: Vec[], b: Vec[]) => intersectD([toPath(a)], [toPath(b)], FillRule.NonZero, PRECISION).reduce((s, p) => s + Math.abs(ringArea(toRing(p))), 0) > 1;

/** Everything standing on a block, directly or on something that does. */
function standingOn(plan: Plan, id: number): Set<number> {
  const out = new Set<number>();
  const visit = (b: PlanBlock) => {
    for (const c of plan.blocks) {
      if (c.id === id || out.has(c.id) || c.from !== top(b) || !overlap(b.ring, c.ring)) continue;
      out.add(c.id);
      visit(c);
    }
  };
  const base = find(plan, id);
  if (base) visit(base);
  return out;
}

/** Sets how many floors a block has; what stands on it goes up or down with its roof. */
export function setFloors(plan: Plan, id: number, floors: number): Plan {
  const block = find(plan, id);
  if (!block) return plan;
  const change = Math.max(1, Math.round(floors)) - block.floors;
  if (!change) return plan;
  const carried = standingOn(plan, id);
  return { ...plan, blocks: plan.blocks.map((b) => (b.id === id ? { ...b, floors: b.floors + change } : carried.has(b.id) ? { ...b, from: b.from + change } : b)) };
}

/** Brings a block nothing holds up down onto what is below it, or the ground, with everything on it. */
function land(plan: Plan, id: number): Plan {
  const block = find(plan, id);
  if (!block || !block.from) return plan;
  const carried = standingOn(plan, id);
  const below = plan.blocks.filter((b) => b.id !== id && !carried.has(b.id) && b.from < block.from && overlap(b.ring, block.ring));
  // Held up by a roof under it, or by a taller block it runs into.
  if (below.some((b) => top(b) >= block.from)) return plan;
  const drop = block.from - Math.max(0, ...below.map(top));
  return { ...plan, blocks: plan.blocks.map((b) => (b.id === id || carried.has(b.id) ? { ...b, from: b.from - drop } : b)) };
}

/** Moves a block sideways, with everything standing on it; past the edge of a roof it comes down. */
export function moveBlock(plan: Plan, id: number, by: Vec): Plan {
  if (!by[0] && !by[1]) return plan;
  const carried = standingOn(plan, id);
  return land({ ...plan, blocks: plan.blocks.map((b) => (b.id === id || carried.has(b.id) ? { ...b, ring: b.ring.map(([x, y]): Vec => [x + by[0], y + by[1]]) } : b)) }, id);
}

/** Takes a block away; what stood on it comes down onto whatever is left below. */
export function removeBlock(plan: Plan, id: number): Plan {
  if (plan.blocks.length < 2 || !find(plan, id)) return plan;
  const carried = standingOn(plan, id);
  const left = plan.blocks.filter((b) => b.id !== id);
  const landed: PlanBlock[] = left.filter((b) => !carried.has(b.id));
  for (const b of left.filter((c) => carried.has(c.id)).sort((x, y) => x.from - y.from)) {
    landed.push({ ...b, from: Math.max(0, ...landed.filter((c) => top(c) <= b.from && overlap(c.ring, b.ring)).map(top)) });
  }
  return { ...plan, blocks: landed };
}

/** Adds a smaller block on a block's roof. Returns the plan and the new block's id. */
export function stackBlock(plan: Plan, id: number): { plan: Plan; id: number } {
  const block = find(plan, id);
  if (!block) return { plan, id };
  const [smaller] = inflatePathsD([toPath(block.ring)], -STACK_INSET_M, JoinType.Miter, EndType.Polygon, 2, PRECISION).map(toRing);
  const roomy = smaller && smaller.every((_, i) => sideOf(smaller, i).lengthM >= 2 * MIN_SIDE_M);
  const added: PlanBlock = { id: nextId(plan), ring: roomy ? smaller : block.ring, from: top(block), floors: STACK_FLOORS };
  return { plan: { ...plan, blocks: [...plan.blocks, added] }, id: added.id };
}

/** Copies a block next to itself, along its longest side. */
export function copyBlock(plan: Plan, id: number): { plan: Plan; id: number } {
  const block = find(plan, id);
  if (!block) return { plan, id };
  const sides = block.ring.map((_, i) => sideOf(block.ring, i));
  const { out } = sides.reduce((best, s) => (s.lengthM > best.lengthM ? s : best));
  const across = block.ring.map((p) => dot(p, out));
  const by = Math.max(...across) - Math.min(...across) + COPY_GAP_M;
  const added: PlanBlock = { ...block, id: nextId(plan), ring: block.ring.map(([x, y]): Vec => [x + out[0] * by, y + out[1] * by]) };
  return { plan: land({ ...plan, blocks: [...plan.blocks, added] }, added.id), id: added.id };
}

/** A plan in another local frame, where its old origin is at `by`. */
export const shiftPlan = (plan: Plan, by: Vec): Plan => ({
  ...plan,
  blocks: plan.blocks.map((b) => ({ ...b, ring: b.ring.map(([x, y]): Vec => [x + by[0], y + by[1]]) })),
});

/** The nearest face a ray meets, and where. */
export function pickFace(plan: Plan, t: BuildingType, ray: Ray): { face: Face; at: [number, number, number] } | null {
  const d = [ray.to[0] - ray.from[0], ray.to[1] - ray.from[1], ray.to[2] - ray.from[2]];
  const point = (k: number): [number, number, number] => [ray.from[0] + d[0] * k, ray.from[1] + d[1] * k, ray.from[2] + d[2] * k];
  let best: { face: Face; k: number } | null = null;
  const offer = (face: Face, k: number) => {
    if (k > 0 && (!best || k < best.k - 1e-9)) best = { face, k };
  };
  for (const b of plan.blocks) {
    const z0 = levelZ(b.from, plan.parking, t);
    const z1 = levelZ(top(b), plan.parking, t);
    if (d[2] < 0) {
      const k = (z1 - ray.from[2]) / d[2];
      const [x, y] = point(k);
      let inside = false;
      for (let i = 0, j = b.ring.length - 1; i < b.ring.length; j = i++) {
        const [p, q] = [b.ring[i], b.ring[j]];
        if (p[1] > y !== q[1] > y && x < ((q[0] - p[0]) * (y - p[1])) / (q[1] - p[1]) + p[0]) inside = !inside;
      }
      if (inside) offer({ block: b.id, edge: 'roof' }, k);
    }
    b.ring.forEach((_, i) => {
      const s = sideOf(b.ring, i);
      const facing = d[0] * s.out[0] + d[1] * s.out[1];
      if (facing >= 0) return; // seen from behind
      const k = ((s.a[0] - ray.from[0]) * s.out[0] + (s.a[1] - ray.from[1]) * s.out[1]) / facing;
      const [x, y, z] = point(k);
      const u = ((x - s.a[0]) * (s.b[0] - s.a[0]) + (y - s.a[1]) * (s.b[1] - s.a[1])) / s.lengthM;
      if (z >= z0 && z <= z1 && u >= 0 && u <= s.lengthM) offer({ block: b.id, edge: i }, k);
    });
  }
  const hit = best as { face: Face; k: number } | null;
  return hit && { face: hit.face, at: point(hit.k) };
}
