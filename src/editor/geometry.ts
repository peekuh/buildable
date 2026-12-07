import type { LngLat, Plot, PlotIssue, PlotMetrics } from './contract';

/** A point in a local east/north plane, in metres. */
export type Vec = [number, number];

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1]];
const scale = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k];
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
// Edges. An edge is a chord p0→p1 plus a bulge (tan of a quarter of the signed sweep; positive is
// counter-clockwise, i.e. bulging to the right of travel).

/** Largest |bulge| the editor produces: a half circle. */
export const MAX_BULGE = 1;

interface Arc {
  center: Vec;
  r: number;
  a0: number;
  sweep: number;
}

function arcOf(p0: Vec, p1: Vec, bulge: number): Arc | null {
  const c = dist(p0, p1);
  if (bulge === 0 || c < 1e-9) return null;
  const sweep = 4 * Math.atan(bulge);
  const half = Math.abs(sweep) / 2;
  const r = c / (2 * Math.sin(half));
  const u = scale(sub(p1, p0), 1 / c);
  const left: Vec = [-u[1], u[0]];
  const center = add(scale(add(p0, p1), 0.5), scale(left, Math.sign(bulge) * r * Math.cos(half)));
  return { center, r, a0: Math.atan2(p0[1] - center[1], p0[0] - center[0]), sweep };
}

const arcPoint = (a: Arc, t: number): Vec => {
  const ang = a.a0 + a.sweep * t;
  return [a.center[0] + a.r * Math.cos(ang), a.center[1] + a.r * Math.sin(ang)];
};

/** Point at parameter t ∈ [0, 1] along the edge (by angle for arcs). */
export function edgePoint(p0: Vec, p1: Vec, bulge: number, t: number): Vec {
  const arc = arcOf(p0, p1, bulge);
  return arc ? arcPoint(arc, t) : add(p0, scale(sub(p1, p0), t));
}

export function edgeLength(p0: Vec, p1: Vec, bulge: number): number {
  const arc = arcOf(p0, p1, bulge);
  return arc ? arc.r * Math.abs(arc.sweep) : dist(p0, p1);
}

/** Points along the edge from p0 up to, but excluding, p1. */
export function densifyEdge(p0: Vec, p1: Vec, bulge: number, maxStepDeg = 3): Vec[] {
  const arc = arcOf(p0, p1, bulge);
  if (!arc) return [p0];
  const n = Math.max(2, Math.ceil(Math.abs(arc.sweep) / (maxStepDeg * DEG)));
  const out: Vec[] = [];
  for (let i = 0; i < n; i++) out.push(arcPoint(arc, i / n));
  return out;
}

/**
 * Bulge of the arc from p0 to p1 that passes through q, clamped to a half circle. Returns 0 when q
 * is within `straightTol` metres of the chord line, so a small wiggle snaps the edge straight.
 */
export function bulgeThrough(p0: Vec, p1: Vec, q: Vec, straightTol: number): number {
  const chord = sub(p1, p0);
  const c = len(chord);
  if (c < 1e-9) return 0;
  const side = cross(chord, sub(q, p0)) / c;
  if (Math.abs(side) <= straightTol) return 0;
  const a = sub(p0, q);
  const b = sub(p1, q);
  const inscribed = Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (len(a) * len(b)))));
  const sweep = 2 * (Math.PI - inscribed);
  // q left of the chord means the arc bulges left: clockwise, negative bulge.
  const bulge = -Math.sign(side) * Math.tan(sweep / 4);
  return Math.max(-MAX_BULGE, Math.min(MAX_BULGE, bulge));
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
// Closed-plot measures and checks.

export function edgeCount(plot: Plot) {
  return plot.closed ? plot.vertices.length : Math.max(0, plot.vertices.length - 1);
}

/** Local coordinates of the plot's corners plus the frame they're in. */
export function localPlot(plot: Plot, frame = frameAt(plot.vertices[0])) {
  return { frame, pts: plot.vertices.map((v) => toLocal(frame, v)) };
}

export function measure(plot: Plot): PlotMetrics {
  if (plot.vertices.length === 0) return { areaM2: 0, perimeterM: 0, edgeLengthsM: [] };
  const { pts } = localPlot(plot);
  const n = pts.length;
  const edges = edgeCount(plot);
  const edgeLengthsM: number[] = [];
  let signed = 0;
  for (let i = 0; i < edges; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const bulge = plot.bulges[i] ?? 0;
    edgeLengthsM.push(edgeLength(a, b, bulge));
    signed += cross(a, b) / 2;
    const arc = arcOf(a, b, bulge);
    if (arc) signed += ((arc.r * arc.r) / 2) * (arc.sweep - Math.sin(arc.sweep));
  }
  return {
    areaM2: plot.closed ? Math.abs(signed) : 0,
    perimeterM: edgeLengthsM.reduce((s, l) => s + l, 0),
    edgeLengthsM,
  };
}

/** The outline as a dense ring (closed plots) or line (open), in local metres. */
export function outline(pts: Vec[], bulges: number[], closed: boolean): Vec[] {
  const n = pts.length;
  const edges = closed ? n : n - 1;
  const out: Vec[] = [];
  for (let i = 0; i < edges; i++) out.push(...densifyEdge(pts[i], pts[(i + 1) % n], bulges[i] ?? 0));
  if (!closed && n > 0) out.push(pts[n - 1]);
  return out;
}

export function plotIssues(plot: Plot): PlotIssue[] {
  if (!plot.closed) return [];
  const { pts } = localPlot(plot);
  const n = pts.length;
  const issues: PlotIssue[] = [];
  const metrics = measure(plot);
  if (n < 3 || metrics.areaM2 < 1 || metrics.edgeLengthsM.some((l) => l < 0.05)) {
    issues.push({ kind: 'degenerate', message: 'The plot has no usable area or an edge of zero length.' });
  }
  // Densify and test every pair of non-neighbouring segments.
  const ring: Vec[] = [];
  for (let i = 0; i < n; i++) ring.push(...densifyEdge(pts[i], pts[(i + 1) % n], plot.bulges[i] ?? 0));
  const m = ring.length;
  const eps = 1e-6;
  let crossing = false;
  for (let i = 0; i < m && !crossing; i++) {
    if (foldsBack(ring[(i + m - 1) % m], ring[i], ring[(i + 1) % m])) crossing = true;
    for (let j = i + 2; j < m && !crossing; j++) {
      if (i === 0 && j === m - 1) continue;
      if (segDist(ring[i], ring[(i + 1) % m], ring[j], ring[(j + 1) % m]) <= eps) crossing = true;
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
 * Each end slides along its neighbour's line so the neighbours keep their direction; when a
 * neighbour is nearly parallel to the moved edge, that end moves straight along the normal instead.
 */
export function moveEdge(pts: Vec[], i: number, offset: number): Vec[] {
  const n = pts.length;
  const a = pts[i];
  const b = pts[(i + 1) % n];
  const d = sub(b, a);
  const l = len(d);
  if (l < 1e-9) return pts;
  const normal: Vec = [-d[1] / l, d[0] / l];
  const shift = scale(normal, offset);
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

/** Split edge `i` at the point nearest `q`; returns new corners and bulges, or null if too close to an end. */
export function splitEdge(pts: Vec[], bulges: number[], i: number, q: Vec, minGap: number) {
  const n = pts.length;
  const a = pts[i];
  const b = pts[(i + 1) % n];
  const bulge = bulges[i] ?? 0;
  const arc = arcOf(a, b, bulge);
  let point: Vec;
  let b1 = 0;
  let b2 = 0;
  if (arc) {
    // Angle of q around the centre, measured along the sweep direction from the start.
    const ang = Math.atan2(q[1] - arc.center[1], q[0] - arc.center[0]);
    let rel = (ang - arc.a0) * Math.sign(arc.sweep);
    rel = ((rel % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const t = Math.min(1, rel / Math.abs(arc.sweep));
    point = arcPoint(arc, t);
    b1 = Math.tan((arc.sweep * t) / 4);
    b2 = Math.tan((arc.sweep * (1 - t)) / 4);
  } else {
    const ab = sub(b, a);
    const t = Math.max(0, Math.min(1, dot(sub(q, a), ab) / dot(ab, ab)));
    point = add(a, scale(ab, t));
  }
  if (dist(point, a) < minGap || dist(point, b) < minGap) return null;
  const outPts = pts.slice();
  outPts.splice(i + 1, 0, point);
  const outBulges = bulges.slice();
  outBulges.splice(i, 1, b1, b2);
  return { pts: outPts, bulges: outBulges };
}
