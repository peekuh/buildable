import {
  ClipType,
  EndType,
  FillRule,
  JoinType,
  PolyTreeD,
  booleanOpDWithPolyTree,
  differenceD,
  inflatePathsD,
  intersectD,
  unionD,
  type PathD,
  type PolyPathD,
} from 'clipper2-ts';
import { type Controls, type Vec, densifyEdge, outline, pointSegDist } from '../editor/geometry';
import { ringArea } from '../editor/setback';

const PRECISION = 2; // centimetres
const ARC_TOLERANCE = 0.05;
const MIN_WING_M = 9; // narrower than this is a spike, not a wing
const CORNER_RADIUS_M = 2.5;
const MIN_WING_M2 = 40; // a sliver a court leaves behind is not a wing
const COURT_REACH_M = 400; // past any plot, so the court opens to the outside
const GRID_POINTS = 1500; // sample points for quick area estimates, good to about 1%

export interface Slice {
  /** Outer rings (no holes: every strip removed touches the boundary). */
  rings: Vec[][];
  areaM2: number;
}

/** A light court open to one side: the shape cut out of the floors around it. */
export interface Court {
  ring: Vec[];
}

/** Points spread over the plot with their distance to every edge. */
interface Grid {
  points: Vec[];
  /** `edges` distances per point, one point after another. */
  dist: Float32Array;
  edges: number;
  cellM2: number;
}

const toPath = (ring: Vec[]): PathD => ring.map(([x, y]) => ({ x, y }));
const toRing = (path: PathD): Vec[] => path.map((p): Vec => [p.x, p.y]);

/**
 * The plot moved inwards by a distance per edge, with results cached by the distances: a design
 * asks for the same slice many times while it stacks floors and tries alternatives.
 */
export class Slicer {
  private readonly plot: PathD;
  private readonly lines: PathD[];
  private readonly cache = new Map<string, Slice>();
  private readonly shaped = new Map<Court | null, Map<Slice, Slice>>();
  private grid: Grid | null = null;
  readonly areaM2: number;

  constructor(pts: Vec[], controls: (Controls | null)[]) {
    const ring = outline(pts, controls, true);
    this.plot = ring.map(([x, y]) => ({ x, y }));
    this.areaM2 = Math.abs(ringArea(ring));
    this.lines = pts.map((a, i) => {
      const b = pts[(i + 1) % pts.length];
      return [...densifyEdge(a, b, controls[i] ?? null), b].map(([x, y]) => ({ x, y }));
    });
  }

  slice(distances: number[]): Slice {
    const key = distances.map((d) => Math.max(0, d).toFixed(2)).join(',');
    const hit = this.cache.get(key);
    if (hit) return hit;
    const groups = new Map<number, PathD[]>();
    distances.forEach((d, i) => {
      const r = Math.round(Math.max(0, d) * 100) / 100;
      if (r > 0) groups.set(r, [...(groups.get(r) ?? []), this.lines[i]]);
    });
    let rings: Vec[][];
    if (!groups.size) rings = [this.plot.map((p): Vec => [p.x, p.y])];
    else {
      const strips: PathD[] = [];
      for (const [d, lines] of groups) strips.push(...inflatePathsD(lines, d, JoinType.Round, EndType.Round, 2, PRECISION, ARC_TOLERANCE));
      const removed = unionD(strips, FillRule.NonZero, PRECISION);
      rings = differenceD([this.plot], removed, FillRule.NonZero, PRECISION)
        .map((path) => path.map((p): Vec => [p.x, p.y]))
        .filter((r) => r.length >= 3);
    }
    const out: Slice = { rings, areaM2: rings.reduce((s, r) => s + Math.abs(ringArea(r)), 0) };
    this.cache.set(key, out);
    return out;
  }

  /**
   * A slice as a floor of rooms: any light court cut out, spikes too narrow to use dropped, and the
   * corners rounded. It only ever takes area away, so the floor stays inside the rules.
   */
  shape(s: Slice, court: Court | null): Slice {
    let done = this.shaped.get(court);
    if (!done) this.shaped.set(court, (done = new Map()));
    const hit = done.get(s);
    if (hit) return hit;
    const whole = s.rings.map(toPath);
    const cut = court ? differenceD(whole, [toPath(court.ring)], FillRule.NonZero, PRECISION) : whole;
    const core = inflatePathsD(cut, -MIN_WING_M / 2, JoinType.Miter, EndType.Polygon, 2, PRECISION);
    const square = inflatePathsD(core, MIN_WING_M / 2 - CORNER_RADIUS_M, JoinType.Miter, EndType.Polygon, 2, PRECISION);
    const round = inflatePathsD(square, CORNER_RADIUS_M, JoinType.Round, EndType.Polygon, 2, PRECISION, ARC_TOLERANCE);
    const rings = intersectD(round, cut, FillRule.NonZero, PRECISION)
      .map(toRing)
      .filter((r) => ringArea(r) > MIN_WING_M2);
    const out: Slice = { rings, areaM2: rings.reduce((sum, r) => sum + ringArea(r), 0) };
    done.set(s, out);
    return out;
  }

  /**
   * A floor's area to about 1%, some twenty times quicker than cutting the slice: enough to
   * choose between building forms. `widthM` is the widest circle that fits inside it. `mask` leaves
   * out the points a court takes.
   */
  estimate(distances: number[], mask: Uint8Array | null): { m2: number; widthM: number } {
    const { dist, edges, cellM2 } = this.samples();
    let count = 0;
    let deepest = 0;
    next: for (let i = 0, k = 0; k < dist.length; i++, k += edges) {
      if (mask && mask[i]) continue;
      let nearest = Infinity;
      for (let e = 0; e < edges; e++) {
        const clear = dist[k + e] - distances[e];
        if (clear < 0) continue next;
        if (clear < nearest) nearest = clear;
      }
      count += 1;
      if (nearest > deepest) deepest = nearest;
    }
    return { m2: count * cellM2, widthM: 2 * deepest };
  }

  courtMask(court: Court): Uint8Array {
    return Uint8Array.from(this.samples().points, (p) => (pointInRing(p, court.ring) ? 1 : 0));
  }

  private samples(): Grid {
    if (this.grid) return this.grid;
    const ring = toRing(this.plot);
    const step = Math.sqrt(this.areaM2 / GRID_POINTS);
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    const points: Vec[] = [];
    for (let x = Math.min(...xs) + step / 2; x < Math.max(...xs); x += step) {
      for (let y = Math.min(...ys) + step / 2; y < Math.max(...ys); y += step) if (pointInRing([x, y], ring)) points.push([x, y]);
    }
    const lines = this.lines.map(toRing);
    const dist = new Float32Array(points.length * lines.length);
    points.forEach((p, i) =>
      lines.forEach((line, e) => {
        let d = Infinity;
        for (let k = 0; k < line.length - 1; k++) d = Math.min(d, pointSegDist(p, line[k], line[k + 1]));
        dist[i * lines.length + e] = d;
      }),
    );
    this.grid = { points, dist, edges: lines.length, cellM2: this.areaM2 / Math.max(1, points.length) };
    return this.grid;
  }
}

/**
 * The court for a floor too deep for every home to have a window: what is left beyond one wing's
 * depth from the outside wall, opened to the side away from the road (`inward`), which leaves
 * wings around three sides. Null when the floor is not deep enough for a court worth having.
 */
export function courtFor(plate: Slice, inward: Vec, wingM: number, minWidthM: number, minAreaM2: number): Court | null {
  const deep = inflatePathsD(plate.rings.map(toPath), -wingM, JoinType.Miter, EndType.Polygon, 2, PRECISION);
  const wide = inflatePathsD(deep, -minWidthM / 2, JoinType.Miter, EndType.Polygon, 2, PRECISION);
  const [middle] = inflatePathsD(wide, minWidthM / 2, JoinType.Miter, EndType.Polygon, 2, PRECISION)
    .map(toRing)
    .sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)));
  if (!middle || Math.abs(ringArea(middle)) < minAreaM2) return null;
  const swept = sweep(middle, [inward[0] * COURT_REACH_M, inward[1] * COURT_REACH_M]);
  const ring = swept.map(toRing).sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)))[0];
  return ring ? { ring } : null;
}

/** Everything a shape passes over as it moves by `by`. */
export function sweep(ring: Vec[], by: Vec): PathD[] {
  const ccw = ringArea(ring) > 0 ? ring : [...ring].reverse();
  const moved = ccw.map(([x, y]): Vec => [x + by[0], y + by[1]]);
  const parts = [toPath(ccw), toPath(moved)];
  ccw.forEach((a, i) => {
    const j = (i + 1) % ccw.length;
    const side: Vec[] = [a, ccw[j], moved[j], moved[i]];
    if (Math.abs(ringArea(side)) > 1e-6) parts.push(toPath(ringArea(side) > 0 ? side : side.reverse()));
  });
  return unionD(parts, FillRule.NonZero, PRECISION);
}

export function pointInRing(p: Vec, ring: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The part of `outer` that `inner` doesn't cover, as polygons (outer ring, then holes): a setback
 * band around the plot is a ring with a hole, which outer rings alone can't describe.
 */
export function ringsDifference(outer: Vec[][], inner: Vec[][]): Vec[][][] {
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(ClipType.Difference, outer.map(toPath), inner.map(toPath), tree, FillRule.NonZero, PRECISION);
  const out: Vec[][][] = [];
  const collect = (node: PolyPathD) => {
    const polygon = [toRing(node.poly ?? [])];
    for (let i = 0; i < node.count; i++) {
      const hole = node.child(i);
      polygon.push(toRing(hole.poly ?? []));
      for (let j = 0; j < hole.count; j++) collect(hole.child(j));
    }
    if (polygon[0].length >= 3 && Math.abs(ringArea(polygon[0])) > 0.05) out.push(polygon);
  };
  for (let i = 0; i < tree.count; i++) collect(tree.child(i));
  return out;
}
