import { EndType, FillRule, JoinType, inflatePathsD, intersectD, type PathD } from 'clipper2-ts';
import type { Vec } from '../editor/geometry';
import { ringArea } from '../editor/setback';
import { pointInRing, ringsDifference } from './slice';

/** What a part of a floor is for. Homes and rooms are sorted by size. */
export type CellKind = 'small' | 'medium' | 'large' | 'workspace' | 'shop' | 'lobby' | 'parking' | 'corridor' | 'core';

/** One part of a floor plan, the same on every floor of its block. */
export interface Cell {
  kind: CellKind;
  /** Outer ring, then holes. */
  rings: Vec[][];
  areaM2: number;
}

export interface FloorPlan {
  rings: Vec[][];
  /** Share of the floor along the outside wall; the rest is corridors, lifts and stairs. */
  efficiency: number;
  /** Homes or rooms on the floor, each getting its own cell; null for open floors, cut into bays. */
  units: number | null;
  /** Average home or room, m²: cells well under or over it count as small or large. */
  unitM2: number | null;
  kind: 'workspace' | 'shop' | 'parking';
  /** Target bay width along the wall for open floors, m. */
  bayM: number;
  /** The bay nearest this point is the entrance lobby. */
  lobbyAt: Vec | null;
}

const PRECISION = 2;
const SAMPLE_M = 0.75;
const CORRIDOR_M = 1.6;
const CORE_SHARE = 0.08;
const CORE_MIN_SIDE_M = 8;
const CORNER_TURN = (40 * Math.PI) / 180;
const CORNER_WEIGHT = 1.5; // homes on a corner have two outside walls and are drawn larger
const WEIGHTS = [1, 1.05, 0.72, 1.05, 1]; // the rest vary a little, as a real mix does
const SMALL = 0.88;
const LARGE = 1.25;

const toPath = (r: Vec[]): PathD => r.map(([x, y]) => ({ x, y }));
const toRing = (p: PathD): Vec[] => p.map((q): Vec => [q.x, q.y]);
const area = (rings: Vec[][]) => rings.reduce((s, r) => s + Math.abs(ringArea(r)), 0);
const inset = (ring: Vec[], d: number): Vec[][] =>
  inflatePathsD([toPath(ring)], -d, JoinType.Miter, EndType.Polygon, 2, PRECISION).map(toRing).filter((r) => Math.abs(ringArea(r)) > 1);

/** The middle of a floor, inside the band of rooms, sized so the band is `share` of the ring. */
function middleOf(ring: Vec[], share: number): Vec[][] {
  const target = (1 - share) * Math.abs(ringArea(ring));
  let lo = 0;
  let hi = 60;
  for (let k = 0; k < 14; k++) {
    const mid = (lo + hi) / 2;
    if (area(inset(ring, mid)) > target) lo = mid;
    else hi = mid;
  }
  return inset(ring, lo);
}

/**
 * Lifts and stairs, in the middle of the given floor: take the smallest floor of the tower, so the
 * same core passes through every floor below it. A long corridor gets a second stair far from the first.
 */
export function coreFor(rings: Vec[][], efficiency: number): Vec[][] {
  const largest = [...rings].sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)))[0];
  if (!largest) return [];
  const middle = middleOf(largest, efficiency);
  if (!middle.length) return [];
  const inner = middle.flatMap((r) => inset(r, CORRIDOR_M));
  const room = area(inner) >= CORE_MIN_SIDE_M ** 2 / 2 ? inner : middle;
  const side = Math.max(CORE_MIN_SIDE_M, Math.sqrt(CORE_SHARE * Math.abs(ringArea(largest))));
  const spots = room.flat();
  const mean = spots.reduce<Vec>((s, p) => [s[0] + p[0] / spots.length, s[1] + p[1] / spots.length], [0, 0]);
  const from = (p: Vec) => (q: Vec) => Math.hypot(q[0] - p[0], q[1] - p[1]);
  const centre = room.some((r) => pointInRing(mean, r)) ? mean : spots.reduce((b, p) => (from(mean)(p) < from(mean)(b) ? p : b));
  const square = (c: Vec, s: number): PathD => toPath([[c[0] - s / 2, c[1] - s / 2], [c[0] + s / 2, c[1] - s / 2], [c[0] + s / 2, c[1] + s / 2], [c[0] - s / 2, c[1] + s / 2]]);
  const squares = [square(centre, side)];
  const far = spots.reduce((b, p) => (from(centre)(p) > from(centre)(b) ? p : b));
  if (from(centre)(far) > side * 2) squares.push(square(far, CORE_MIN_SIDE_M));
  return intersectD(room.map(toPath), squares, FillRule.NonZero, PRECISION).map(toRing).filter((r) => Math.abs(ringArea(r)) > 4);
}

/** Cuts a floor into rooms along the outside wall, with the corridor and core in the middle. */
export function planFloor(plan: FloorPlan, core: Vec[][]): Cell[] {
  const cells: Cell[] = [];
  const counts = shareOut(plan.units ?? 0, plan.rings.map((r) => Math.abs(ringArea(r))));
  plan.rings.forEach((ring, i) => {
    const outer = ringArea(ring) > 0 ? ring : [...ring].reverse();
    const middle = middleOf(outer, plan.efficiency).map((r) => (ringArea(r) > 0 ? r : r.reverse()));
    const rooms = plan.units != null ? counts[i] : Math.max(3, Math.round(perimeter(outer) / plan.bayM));
    for (const r of cutBand(outer, middle, rooms, plan.units != null)) {
      const m2 = Math.abs(ringArea(r));
      cells.push({ kind: plan.unitM2 == null ? plan.kind : m2 < SMALL * plan.unitM2 ? 'small' : m2 > LARGE * plan.unitM2 ? 'large' : 'medium', rings: [r], areaM2: m2 });
    }
    const add = (kind: CellKind, polygons: Vec[][][]) => {
      for (const p of polygons) {
        const m2 = Math.abs(ringArea(p[0])) - area(p.slice(1));
        if (m2 > 0.5) cells.push({ kind, rings: p, areaM2: m2 });
      }
    };
    if (!middle.length) return;
    const shaft = core.length ? intersectD(middle.map(toPath), core.map(toPath), FillRule.NonZero, PRECISION).map(toRing) : [];
    add('core', shaft.map((r) => [r]));
    add('corridor', shaft.length ? ringsDifference(middle, shaft) : middle.map((r) => [r]));
  });
  // On a spiky floor the cuts can miss a scrap between two middles: it is circulation.
  for (const gap of ringsDifference(plan.rings, cells.map((c) => c.rings[0]))) {
    const m2 = Math.abs(ringArea(gap[0])) - area(gap.slice(1));
    if (m2 > 1) cells.push({ kind: 'corridor', rings: gap, areaM2: m2 });
  }
  if (plan.lobbyAt) {
    const [x, y] = plan.lobbyAt;
    const reach = (c: Cell) => Math.min(...c.rings[0].map((p) => Math.hypot(p[0] - x, p[1] - y)));
    const bays = cells.filter((c) => c.kind === plan.kind);
    if (bays.length) bays.reduce((b, c) => (reach(c) < reach(b) ? c : b)).kind = 'lobby';
  }
  return cells;
}

/** Splits a whole number in proportion to `weights`, keeping the total exact. */
function shareOut(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0) || 1;
  const exact = weights.map((w) => (total * w) / sum);
  const out = exact.map(Math.floor);
  const order = exact.map((e, i) => [e - out[i], i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0, left = total - out.reduce((s, n) => s + n, 0); k < left; k++) out[order[k][1]] += 1;
  return out;
}

function pathLength(path: Vec[]): number {
  let l = 0;
  for (let i = 1; i < path.length; i++) l += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  return l;
}

/** The point a share `f` of the way along a path. */
function pointAlong(path: Vec[], f: number): Vec {
  let left = pathLength(path) * f;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (left <= l && l > 0) return [a[0] + ((b[0] - a[0]) * left) / l, a[1] + ((b[1] - a[1]) * left) / l];
    left -= l;
  }
  return path[path.length - 1];
}

const perimeter = (ring: Vec[]) => pathLength([...ring, ring[0]]);

/** A place on the middle's outline: which ring, and how far along it (in vertices). */
interface Foot {
  ring: number;
  at: number;
  p: Vec;
}

/**
 * Cuts the band between `outer` and `middle` into `n` rooms by area. Each cut runs from the
 * outside wall to the nearest point of the middle; such lines never cross, whatever the shape, so
 * the rooms tile the band on curved and irregular floors too.
 */
function cutBand(outer: Vec[], middle: Vec[][], n: number, varied: boolean): Vec[][] {
  if (n < 1) return [];
  if (!middle.length) return n === 1 ? [outer] : fan(outer, n);
  const { wall, corners } = walk(outer);
  const feet = wall.map((p) => footOn(middle, p));
  const count = wall.length;
  // Area of the band up to each sample of the wall.
  const upTo = [0];
  const strip = (i: number): Vec[] => [wall[i], wall[(i + 1) % count], ...between(middle, feet[(i + 1) % count], feet[i])];
  for (let i = 0; i < count; i++) upTo.push(upTo[i] + Math.max(0, ringArea(strip(i))));
  const total = upTo[count];

  const cutsFor = (weights: number[]): number[] => {
    const sum = weights.reduce((s, w) => s + w, 0);
    let acc = 0;
    let i = 0;
    return weights.map((w) => {
      const at = (acc / sum) * total;
      acc += w;
      while (i < count - 1 && upTo[i + 1] <= at) i++;
      const span = upTo[i + 1] - upTo[i];
      return i + (span > 1e-9 ? (at - upTo[i]) / span : 0);
    });
  };
  const weights = Array.from({ length: n }, (_, i) => (varied ? WEIGHTS[i % WEIGHTS.length] : 1));
  let cuts = cutsFor(weights);
  if (varied && n > 4) {
    const cornered = cuts.map((c, i) => corners.some((k) => k >= c && k < (cuts[i + 1] ?? count)));
    cuts = cutsFor(weights.map((w, i) => (cornered[i] ? CORNER_WEIGHT : w)));
  }

  const wallAt = (t: number): Vec => {
    const i = Math.floor(t) % count;
    const f = t - Math.floor(t);
    const a = wall[i];
    const b = wall[(i + 1) % count];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  };
  // The nearest point of the middle can leap along it between two samples of the wall, as at the
  // end of a wing. A cut in between then lands part of the way along the leap.
  const footAt = (t: number): Foot => {
    const i = Math.floor(t) % count;
    const f = t - Math.floor(t);
    const [a, b] = [feet[i], feet[(i + 1) % count]];
    const p = pointAlong(between(middle, b, a), 1 - f);
    // Between two separate middles the cut ends on the straight line joining them.
    return a.ring === b.ring ? footOn(middle, p) : { ring: -1, at: 0, p };
  };
  return cuts
    .map((from, k) => {
      const to = cuts[k + 1] ?? count + cuts[0];
      const outside: Vec[] = [wallAt(from)];
      const path: Foot[] = [footAt(from)];
      for (let i = Math.floor(from) + 1; i < to; i++) {
        outside.push(wall[i % count]);
        path.push(feet[i % count]);
      }
      outside.push(wallAt(to));
      path.push(footAt(to));
      const inside: Vec[] = [];
      for (let i = path.length - 1; i > 0; i--) inside.push(...between(middle, path[i], path[i - 1]));
      return tidy([...outside, ...inside]);
    })
    .filter((r) => r.length >= 3);
}

/** The outline as closely spaced points from the middle of its longest side, and which are corners. */
function walk(ring: Vec[]): { wall: Vec[]; corners: number[] } {
  const n = ring.length;
  const length = (i: number) => Math.hypot(ring[(i + 1) % n][0] - ring[i][0], ring[(i + 1) % n][1] - ring[i][1]);
  let first = 0;
  for (let i = 1; i < n; i++) if (length(i) > length(first)) first = i;
  const a = ring[first];
  const b = ring[(first + 1) % n];
  const start: Vec = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const path = [start, ...Array.from({ length: n }, (_, k) => ring[(first + 1 + k) % n]), start];
  const wall: Vec[] = [];
  const corners: number[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const [p, q] = [path[i], path[i + 1]];
    if (i > 0) {
      const o = path[i - 1];
      const turn = Math.atan2((p[0] - o[0]) * (q[1] - p[1]) - (p[1] - o[1]) * (q[0] - p[0]), (p[0] - o[0]) * (q[0] - p[0]) + (p[1] - o[1]) * (q[1] - p[1]));
      if (turn > CORNER_TURN) corners.push(wall.length);
    }
    const steps = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / SAMPLE_M));
    for (let s = 0; s < steps; s++) wall.push([p[0] + ((q[0] - p[0]) * s) / steps, p[1] + ((q[1] - p[1]) * s) / steps]);
  }
  return { wall, corners };
}

function footOn(rings: Vec[][], p: Vec): Foot {
  let best: Foot = { ring: 0, at: 0, p: rings[0][0] };
  let bestD = Infinity;
  rings.forEach((ring, r) => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      const q: Vec = [a[0] + dx * t, a[1] + dy * t];
      const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
      if (d < bestD - 1e-12) {
        bestD = d;
        best = { ring: r, at: i + t, p: q };
      }
    }
  });
  return best;
}

/** The middle's outline from one foot back to an earlier one, by the shorter way round. */
function between(rings: Vec[][], from: Foot, to: Foot): Vec[] {
  if (from.ring !== to.ring || from.ring < 0) return [from.p, to.p]; // -1: a point between two middles
  const ring = rings[from.ring];
  const n = ring.length;
  const back = (((from.at - to.at) % n) + n) % n;
  const backward: Vec[] = [from.p];
  for (let k = Math.ceil(from.at) - 1; k > from.at - back; k--) backward.push(ring[((k % n) + n) % n]);
  backward.push(to.p);
  if (back < 1) return backward;
  const forward: Vec[] = [from.p];
  for (let k = Math.floor(from.at) + 1; k < from.at + (n - back); k++) forward.push(ring[k % n]);
  forward.push(to.p);
  return pathLength(backward) <= pathLength(forward) ? backward : forward;
}

/** Rooms on a floor too small for a middle: slices around its centre. */
function fan(ring: Vec[], n: number): Vec[][] {
  const c = ring.reduce<Vec>((s, p) => [s[0] + p[0] / ring.length, s[1] + p[1] / ring.length], [0, 0]);
  const { wall } = walk(ring);
  const size = wall.length / n;
  return Array.from({ length: n }, (_, k) => {
    const out: Vec[] = [c];
    for (let i = Math.round(k * size); i <= Math.round((k + 1) * size); i++) out.push(wall[i % wall.length]);
    return tidy(out);
  });
}

/** Drops repeated points and points in the middle of a straight line. */
function tidy(ring: Vec[]): Vec[] {
  const apart = ring.filter((p, i) => Math.hypot(p[0] - ring[(i + 1) % ring.length][0], p[1] - ring[(i + 1) % ring.length][1]) > 0.01);
  // Measured from the last point kept, so a gentle curve doesn't lose all its points one by one.
  const out: Vec[] = [];
  apart.forEach((p, i) => {
    const a = out.at(-1) ?? apart[apart.length - 1];
    const b = apart[(i + 1) % apart.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    if (Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / l > 0.01) out.push(p);
  });
  return out;
}
