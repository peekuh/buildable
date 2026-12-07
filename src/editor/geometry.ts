import type { LngLat, Plot, PlotIssue, PlotMetrics } from './contract';

/** A point in a local east/north plane, in metres. */
export type Vec = [number, number];

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1]];
const scale = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k];
const lerp = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec, b: Vec) => a[0] * b[1] - a[1] * b[0];
const len = (a: Vec) => Math.hypot(a[0], a[1]);
export const dist = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// ---------------------------------------------------------------------------------------------
// Local metric frame. Equirectangular around an origin with WGS84 meridian/normal radii: at plot
// scale (< ~2 km) the distortion is far below survey precision.

const WGS84_A = 6378137;
const WGS84_E2 = 6.69437999014e-3;
const DEG = Math.PI / 180;

export interface Frame {
  origin: LngLat;
  kx: number;
  ky: number;
}

export function frameAt(origin: LngLat): Frame {
  const s = Math.sin(origin[1] * DEG);
  const w = 1 - WGS84_E2 * s * s;
  const n = WGS84_A / Math.sqrt(w);
  const m = (WGS84_A * (1 - WGS84_E2)) / (w * Math.sqrt(w));
  return { origin, kx: n * Math.cos(origin[1] * DEG) * DEG, ky: m * DEG };
}

export const toLocal = (f: Frame, p: LngLat): Vec => [(p[0] - f.origin[0]) * f.kx, (p[1] - f.origin[1]) * f.ky];
export const toLngLat = (f: Frame, v: Vec): LngLat => [f.origin[0] + v[0] / f.kx, f.origin[1] + v[1] / f.ky];

// ---------------------------------------------------------------------------------------------
// Edges. An edge runs p0→p1; with controls [c1, c2] it is the cubic Bézier p0–c1–c2–p1.

export type Controls = [Vec, Vec];

/** Samples per curved edge for drawing, hit-testing, length and self-intersection checks. */
const CURVE_STEPS = 32;

export function edgePoint(p0: Vec, p1: Vec, c: Controls | null, t: number): Vec {
  if (!c) return lerp(p0, p1, t);
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return [
    w0 * p0[0] + w1 * c[0][0] + w2 * c[1][0] + w3 * p1[0],
    w0 * p0[1] + w1 * c[0][1] + w2 * c[1][1] + w3 * p1[1],
  ];
}

function edgeTangent(p0: Vec, p1: Vec, c: Controls, t: number): Vec {
  const u = 1 - t;
  const a = scale(sub(c[0], p0), 3 * u * u);
  const b = scale(sub(c[1], c[0]), 6 * u * t);
  const d = scale(sub(p1, c[1]), 3 * t * t);
  return [a[0] + b[0] + d[0], a[1] + b[1] + d[1]];
}

/** Points along the edge from p0 up to, but excluding, p1. */
export function densifyEdge(p0: Vec, p1: Vec, c: Controls | null): Vec[] {
  if (!c) return [p0];
  const out: Vec[] = [];
  for (let i = 0; i < CURVE_STEPS; i++) out.push(edgePoint(p0, p1, c, i / CURVE_STEPS));
  return out;
}

export function edgeLength(p0: Vec, p1: Vec, c: Controls | null): number {
  if (!c) return dist(p0, p1);
  // Fine polyline; converges far below a centimetre for plot-sized curves.
  let total = 0;
  let prev = p0;
  for (let i = 1; i <= 128; i++) {
    const p = edgePoint(p0, p1, c, i / 128);
    total += dist(prev, p);
    prev = p;
  }
  return total;
}

/** ½∮ x dy − y dx along the edge (its contribution to the enclosed signed area). */
function edgeAreaTerm(p0: Vec, p1: Vec, c: Controls | null): number {
  if (!c) return cross(p0, p1) / 2;
  // The integrand is a degree-5 polynomial in t, so 3-point Gauss–Legendre is exact.
  const nodes = [0.5 - Math.sqrt(15) / 10, 0.5, 0.5 + Math.sqrt(15) / 10];
  const weights = [5 / 18, 8 / 18, 5 / 18];
  let s = 0;
  for (let k = 0; k < 3; k++) s += weights[k] * cross(edgePoint(p0, p1, c, nodes[k]), edgeTangent(p0, p1, c, nodes[k]));
  return s / 2;
}

/** Parameter of the point on the edge nearest to q. */
export function nearestParam(p0: Vec, p1: Vec, c: Controls | null, q: Vec): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i <= 64; i++) {
    const d = dist(edgePoint(p0, p1, c, i / 64), q);
    if (d < bestD) {
      bestD = d;
      best = i / 64;
    }
  }
  // Refine around the coarse minimum.
  let lo = Math.max(0, best - 1 / 64);
  let hi = Math.min(1, best + 1 / 64);
  for (let k = 0; k < 20; k++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (dist(edgePoint(p0, p1, c, m1), q) < dist(edgePoint(p0, p1, c, m2), q)) hi = m2;
    else lo = m1;
  }
  return (lo + hi) / 2;
}

/**
 * Bend the edge by dragging it: the mouse moved by `delta` metres from where the edge was grabbed
 * (parameter t). As in TestFit, the curve follows the mouse at reduced speed rather than sticking
 * to it: the control nearer the grab point moves by the full `delta`, the other in proportion to
 * its influence at t. Returns null when the result stays within `straightTol` metres of the chord,
 * so dragging back near straight snaps the edge straight.
 */
export function pullEdge(p0: Vec, p1: Vec, c: Controls | null, t: number, delta: Vec, straightTol: number): Controls | null {
  const base: Controls = c ?? [lerp(p0, p1, 1 / 3), lerp(p0, p1, 2 / 3)];
  const u = 1 - t;
  const b1 = 3 * u * u * t;
  const b2 = 3 * u * t * t;
  const top = Math.max(b1, b2, 1e-9);
  const next: Controls = [add(base[0], scale(delta, b1 / top)), add(base[1], scale(delta, b2 / top))];
  const chord = sub(p1, p0);
  const l = len(chord);
  if (l < 1e-9) return null;
  // A cubic strays at most ¾ of its furthest control's distance from the chord.
  const off = Math.max(...next.map((ctl) => Math.abs(cross(chord, sub(ctl, p0)) / l)));
  return off * 0.75 <= straightTol ? null : next;
}

/**
 * Carry a point along when its edge's ends move, keeping it in the same place relative to the
 * chord (a similarity transform from the old chord to the new one).
 */
export function carryPoint(a: Vec, b: Vec, a2: Vec, b2: Vec, c: Vec): Vec {
  const d = sub(b, a);
  const d2 = sub(b2, a2);
  const l2 = dot(d, d);
  if (l2 < 1e-18) return add(c, sub(a2, a));
  // Express c in the old chord's (along, across) basis, rebuild it in the new chord's.
  const rel = sub(c, a);
  const along = dot(rel, d) / l2;
  const across = cross(d, rel) / l2;
  return [a2[0] + along * d2[0] - across * d2[1], a2[1] + along * d2[1] + across * d2[0]];
}

// ---------------------------------------------------------------------------------------------
// Segment tests.

export function pointSegDist(p: Vec, a: Vec, b: Vec): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  return dist(p, add(a, scale(ab, t)));
}

/** Distance between segments ab and cd; 0 when they cross. */
export function segDist(a: Vec, b: Vec, c: Vec, d: Vec): number {
  const d1 = cross(sub(b, a), sub(c, a));
  const d2 = cross(sub(b, a), sub(d, a));
  const d3 = cross(sub(d, c), sub(a, c));
  const d4 = cross(sub(d, c), sub(b, c));
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(pointSegDist(a, c, d), pointSegDist(b, c, d), pointSegDist(c, a, b), pointSegDist(d, a, b));
}

/** True when the turn at `at` from `from` towards `to` doubles back along the incoming edge. */
function foldsBack(from: Vec, at: Vec, to: Vec): boolean {
  const u = sub(to, at);
  const v = sub(from, at);
  const lu = len(u);
  const lv = len(v);
  if (lu === 0 || lv === 0) return false;
  return dot(u, v) > 0 && Math.abs(cross(u, v)) / (lu * lv) < Math.sin(1 * DEG);
}

// ---------------------------------------------------------------------------------------------
// Drawing rules. While drawing, every edge is straight.

export interface Rejection {
  reason: string;
  /** Index of the edge that causes it, for highlighting. */
  edge?: number;
}

/**
 * Can `p` become the next corner after `pts`? `nearTol` is the closest a new corner may sit to an
 * existing one, `touchTol` how close the new edge may pass to an existing edge (both metres).
 */
export function rejectNext(pts: Vec[], p: Vec, nearTol: number, touchTol: number): Rejection | null {
  const n = pts.length;
  if (n === 0) return null;
  const last = pts[n - 1];
  if (dist(p, last) < nearTol) return { reason: 'Too close to the previous corner' };
  for (let i = 0; i < n - 1; i++) if (dist(p, pts[i]) < nearTol) return { reason: 'There is already a corner here' };
  if (n >= 2 && foldsBack(pts[n - 2], last, p)) return { reason: 'Doubles back over the previous edge', edge: n - 2 };
  for (let k = 0; k < n - 2; k++) {
    if (segDist(last, p, pts[k], pts[k + 1]) <= touchTol) return { reason: 'Crosses or touches an existing edge', edge: k };
  }
  return null;
}

/** Can the open outline `pts` be closed back to its first corner? */
export function rejectClose(pts: Vec[], touchTol: number): Rejection | null {
  const n = pts.length;
  if (n < 3) return { reason: 'A plot needs at least 3 corners' };
  const first = pts[0];
  const last = pts[n - 1];
  if (foldsBack(pts[n - 2], last, first)) return { reason: 'Closing would double back over the last edge', edge: n - 2 };
  if (foldsBack(pts[1], first, last)) return { reason: 'Closing would double back over the first edge', edge: 0 };
  for (let k = 1; k < n - 2; k++) {
    if (segDist(last, first, pts[k], pts[k + 1]) <= touchTol) return { reason: 'Closing would cross an existing edge', edge: k };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Plot measures and checks.

/** Local coordinates of the plot's corners and curve controls, plus the frame they're in. */
export function localPlot(plot: Plot, frame = frameAt(plot.vertices[0])) {
  return {
    frame,
    pts: plot.vertices.map((v) => toLocal(frame, v)),
    controls: plot.curves.map((c): Controls | null => (c ? [toLocal(frame, c[0]), toLocal(frame, c[1])] : null)),
  };
}

export function measure(plot: Plot): PlotMetrics {
  if (plot.vertices.length === 0) return { areaM2: 0, perimeterM: 0, edgeLengthsM: [], buildableM2: null };
  const { pts, controls } = localPlot(plot);
  const n = pts.length;
  const edges = plot.closed ? n : n - 1;
  const edgeLengthsM: number[] = [];
  let signed = 0;
  for (let i = 0; i < edges; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const c = controls[i] ?? null;
    edgeLengthsM.push(edgeLength(a, b, c));
    signed += edgeAreaTerm(a, b, c);
  }
  return {
    areaM2: plot.closed ? Math.abs(signed) : 0,
    perimeterM: edgeLengthsM.reduce((s, l) => s + l, 0),
    edgeLengthsM,
    buildableM2: null,
  };
}

/** The outline as a dense ring (closed) or line (open), in local metres. */
export function outline(pts: Vec[], controls: (Controls | null)[], closed: boolean): Vec[] {
  const n = pts.length;
  const edges = closed ? n : n - 1;
  const out: Vec[] = [];
  for (let i = 0; i < edges; i++) out.push(...densifyEdge(pts[i], pts[(i + 1) % n], controls[i] ?? null));
  if (!closed && n > 0) out.push(pts[n - 1]);
  return out;
}

export function plotIssues(plot: Plot): PlotIssue[] {
  if (!plot.closed) return [];
  const { pts, controls } = localPlot(plot);
  const issues: PlotIssue[] = [];
  const metrics = measure(plot);
  if (pts.length < 3 || metrics.areaM2 < 1 || metrics.edgeLengthsM.some((l) => l < 0.05)) {
    issues.push({ kind: 'degenerate', message: 'The plot has no usable area or an edge of zero length.' });
  }
  // Densify and test every pair of non-neighbouring segments.
  const ring = outline(pts, controls, true);
  const m = ring.length;
  let crossing = false;
  for (let i = 0; i < m && !crossing; i++) {
    if (foldsBack(ring[(i + m - 1) % m], ring[i], ring[(i + 1) % m])) crossing = true;
    for (let j = i + 2; j < m && !crossing; j++) {
      if (i === 0 && j === m - 1) continue;
      if (segDist(ring[i], ring[(i + 1) % m], ring[j], ring[(j + 1) % m]) <= 1e-6) crossing = true;
    }
  }
  if (crossing) issues.push({ kind: 'self-intersection', message: 'The outline crosses or touches itself.' });
  return issues;
}

// ---------------------------------------------------------------------------------------------
// Edits on closed plots, all in local metres.

function lineIntersect(p: Vec, d: Vec, q: Vec, e: Vec): Vec | null {
  const den = cross(d, e);
  if (Math.abs(den) < 1e-12) return null;
  return add(p, scale(d, cross(sub(q, p), e) / den));
}

/**
 * Move edge `i` of a closed outline parallel to itself by `offset` metres along its left normal.
 * Each end slides along its neighbour's chord so the neighbours keep their direction; when a
 * neighbour is nearly parallel to the moved edge, that end moves straight along the normal instead.
 */
export function moveEdge(pts: Vec[], i: number, offset: number): Vec[] {
  const n = pts.length;
  const a = pts[i];
  const b = pts[(i + 1) % n];
  const d = sub(b, a);
  const l = len(d);
  if (l < 1e-9) return pts;
  const shift = scale([-d[1] / l, d[0] / l], offset);
  const a2 = add(a, shift);
  const minSin = Math.sin(10 * DEG);
  const slide = (corner: Vec, neighbour: Vec, moved: Vec): Vec => {
    const e = sub(corner, neighbour);
    const le = len(e);
    if (le < 1e-9 || Math.abs(cross(d, e)) / (l * le) < minSin) return moved;
    return lineIntersect(a2, d, neighbour, e) ?? moved;
  };
  const out = pts.slice();
  out[i] = slide(a, pts[(i + n - 1) % n], a2);
  out[(i + 1) % n] = slide(b, pts[(i + 2) % n], add(b, shift));
  return out;
}

/** Split edge `i` at the point nearest `q`, keeping its shape; null if too close to an end. */
export function splitEdge(pts: Vec[], controls: (Controls | null)[], i: number, q: Vec, minGap: number) {
  const n = pts.length;
  const a = pts[i];
  const b = pts[(i + 1) % n];
  const c = controls[i] ?? null;
  const t = nearestParam(a, b, c, q);
  const point = edgePoint(a, b, c, t);
  if (dist(point, a) < minGap || dist(point, b) < minGap) return null;
  const outPts = pts.slice();
  outPts.splice(i + 1, 0, point);
  const outControls = controls.slice();
  if (c) {
    // De Casteljau: both halves of a cubic Bézier are cubics with these controls.
    const p01 = lerp(a, c[0], t);
    const p12 = lerp(c[0], c[1], t);
    const p23 = lerp(c[1], b, t);
    const p012 = lerp(p01, p12, t);
    const p123 = lerp(p12, p23, t);
    outControls.splice(i, 1, [p01, p012], [p123, p23]);
  } else outControls.splice(i, 1, null, null);
  return { pts: outPts, controls: outControls };
}
