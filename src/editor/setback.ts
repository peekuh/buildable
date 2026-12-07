import {
  ClipType,
  EndType,
  FillRule,
  JoinType,
  PolyTreeD,
  booleanOpDWithPolyTree,
  differenceD,
  inflatePathsD,
  unionD,
  type PathD,
  type PolyPathD,
} from 'clipper2-ts';
import type { EdgeKind, Setbacks } from './contract';
import { type Controls, type Vec, densifyEdge, edgePoint, outline } from './geometry';

const PRECISION = 3; // millimetres
const ARC_TOLERANCE = 0.02; // metres a rounded corner may stray from a true arc

const toPath = (pts: Vec[]): PathD => pts.map(([x, y]) => ({ x, y }));

/** Signed area of a ring; positive when counter-clockwise (east = x, north = y). */
export function ringArea(ring: Vec[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return s / 2;
}

export interface SetbackShape {
  /**
   * Where a building may stand: the points of the plot at least `distances[i]` metres from edge
   * i, for every edge. Outer rings only (it can split into pieces, and has no holes because every
   * strip removed touches the boundary); empty when nothing is left.
   */
  buildable: Vec[][];
  /** The rest of the plot, as polygons (outer ring, then holes) safe to fill. */
  band: Vec[][][];
}

/**
 * Splits the plot by its setbacks. Corners where the plot turns inward come out rounded, since
 * distance from a corner point is a circle.
 */
export function setbackShape(pts: Vec[], controls: (Controls | null)[], distances: number[]): SetbackShape {
  const n = pts.length;
  const plot = toPath(outline(pts, controls, true));
  const byDistance = new Map<number, PathD[]>();
  for (let i = 0; i < n; i++) {
    const d = distances[i];
    if (!(d > 0)) continue;
    const b = pts[(i + 1) % n];
    const line = toPath([...densifyEdge(pts[i], b, controls[i] ?? null), b]);
    byDistance.set(d, [...(byDistance.get(d) ?? []), line]);
  }
  if (!byDistance.size) return { buildable: [plot.map((p) => [p.x, p.y])], band: [] };
  const strips: PathD[] = [];
  for (const [d, lines] of byDistance) {
    strips.push(...inflatePathsD(lines, d, JoinType.Round, EndType.Round, 2, PRECISION, ARC_TOLERANCE));
  }
  const removed = unionD(strips, FillRule.NonZero, PRECISION);
  const buildable = differenceD([plot], removed, FillRule.NonZero, PRECISION)
    .map(toVecs)
    .filter((ring) => ring.length >= 3);
  // The band is usually a ring with the buildable area as its hole; a polygon tree keeps each
  // hole with its outer ring, which a flat list of paths does not.
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(ClipType.Intersection, [plot], removed, tree, FillRule.NonZero, PRECISION);
  const band: Vec[][][] = [];
  const collect = (outer: PolyPathD) => {
    const polygon = [toVecs(outer.poly ?? [])];
    for (let i = 0; i < outer.count; i++) {
      const hole = outer.child(i);
      polygon.push(toVecs(hole.poly ?? []));
      for (let j = 0; j < hole.count; j++) collect(hole.child(j));
    }
    band.push(polygon);
  };
  for (let i = 0; i < tree.count; i++) collect(tree.child(i));
  return { buildable, band };
}

const toVecs = (path: PathD): Vec[] => path.map((p): Vec => [p.x, p.y]);

/**
 * First guess at which edges face the road: the longest edge is the front; of the edges facing
 * away from it by more than 120°, the one farthest from it is the rear; the rest are sides.
 */
export function defaultEdgeKinds(pts: Vec[], controls: (Controls | null)[]): EdgeKind[] {
  const n = pts.length;
  const edges = pts.map((a, i) => {
    const b = pts[(i + 1) % n];
    const mid = edgePoint(a, b, controls[i] ?? null, 0.5);
    // Length through the midpoint: close enough to rank curved edges.
    return { a, dx: b[0] - a[0], dy: b[1] - a[1], mid, len: Math.hypot(mid[0] - a[0], mid[1] - a[1]) + Math.hypot(b[0] - mid[0], b[1] - mid[1]) };
  });
  const kinds: EdgeKind[] = edges.map(() => 'side');
  if (n < 3) return kinds;
  let front = 0;
  edges.forEach((e, i) => {
    if (e.len > edges[front].len) front = i;
  });
  kinds[front] = 'front';
  const f = edges[front];
  const fl = Math.hypot(f.dx, f.dy);
  if (fl < 1e-9) return kinds;
  let rear = -1;
  let farthest = -Infinity;
  edges.forEach((e, i) => {
    const l = Math.hypot(e.dx, e.dy);
    if (i === front || l < 1e-9 || (e.dx * f.dx + e.dy * f.dy) / (l * fl) >= -0.5) return;
    const away = Math.abs((e.mid[0] - f.a[0]) * f.dy - (e.mid[1] - f.a[1]) * f.dx) / fl;
    if (away > farthest) {
      farthest = away;
      rear = i;
    }
  });
  if (rear >= 0) kinds[rear] = 'rear';
  return kinds;
}

export const DEFAULT_SETBACKS: Setbacks = { default: 3, front: 3, side: 3, rear: 3 };
