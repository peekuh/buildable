import { EndType, FillRule, JoinType, differenceD, inflatePathsD, unionD, type PathD } from 'clipper2-ts';
import { type Controls, type Vec, densifyEdge, outline } from '../editor/geometry';
import { ringArea } from '../editor/setback';

const PRECISION = 2; // centimetres
const ARC_TOLERANCE = 0.05;

export interface Slice {
  /** Outer rings (no holes: every strip removed touches the boundary). */
  rings: Vec[][];
  areaM2: number;
}

/**
 * The plot moved inwards by a distance per edge, with results cached by the distances: a design
 * asks for the same slice many times while it stacks floors and tries alternatives.
 */
export class Slicer {
  private readonly plot: PathD;
  private readonly lines: PathD[];
  private readonly cache = new Map<string, Slice>();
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
}
