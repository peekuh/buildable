import { FillRule, areaD, intersectD, rectClipLinesD, unionD, type PathD } from 'clipper2-ts';
import type { Feature } from 'geojson';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { EdgeKind, LngLat, Plot } from '../editor';
import { type Controls, type Frame, type Vec, edgePoint, localPlot, outline, pointSegDist, toLngLat, toLocal } from '../editor/geometry';
import { ringArea } from '../editor/setback';

/**
 * What is around (and under) the plot, read from the basemap's own vector tiles (OpenMapTiles
 * schema from OpenFreeMap): the same buildings and roads the map draws, with the same feature ids,
 * so buildings can be hidden from the basemap by id.
 */
export interface SiteAnalysis {
  /** Buildings at least 90% inside the plot: the user's own, demolished unless kept. */
  onPlot: SiteBuilding[];
  /**
   * Parts of a mapped building that lie on the plot while the rest of it lies outside (OSM maps
   * some complexes as one building of many parts). They stay on the map: the basemap can only
   * hide whole buildings.
   */
  partsOnPlot: SiteBuilding[];
  /** Building parts the boundary cuts through: usually a mis-drawn boundary. */
  crossing: SiteBuilding[];
  /** Per plot edge: the road running along it, if any. */
  frontage: (Frontage | null)[];
  /** Roads whose carriageway the plot reaches onto (centre line plus half the road's width). */
  roadsInside: RoadOverlap[];
  /** Edge kinds that follow from the roads (fronts on roads), or null when no edge has a road. */
  suggestedKinds: EdgeKind[] | null;
  /** The nearest mass-transit station within reach of the loaded tiles, or null when none found. */
  station: Station | null;
  /** False when the map view did not hold all the data for the plot (zoomed out or off screen). */
  complete: boolean;
}

export interface Station {
  name: string | null;
  /** From the station to the plot boundary (0 when on the plot), m. */
  distanceM: number;
}

export interface SiteBuilding {
  id: number;
  /** Footprint outer rings, WGS84. */
  rings: LngLat[][];
  areaM2: number;
  /** Share of the footprint inside the plot, 0–1. */
  insideShare: number;
  heightM: number;
  /**
   * True when this footprint is the whole mapped building. OSM complexes share one id across many
   * parts, so anything styled by id (the basemap's buildings) would reach every part.
   */
  whole: boolean;
}

export interface RoadRef {
  name: string | null;
  roadClass: string;
}

export interface RoadOverlap extends RoadRef {
  /** How far the road reaches into the plot, m. */
  overlapM: number;
  /** Road width used: the one entered on the plot edge along it, else the estimate for its class. */
  widthM: number;
  /** Centre-line pieces (WGS84) of this road beside and inside the plot, to point at on the map. */
  lines: LngLat[][];
}

export interface Frontage extends RoadRef {
  /** Distance from the edge's midpoint to the road's centre line, m. */
  distanceM: number;
  /** The point on the road's centre line opposite the edge's midpoint (WGS84). */
  anchor: LngLat;
  /** The road's centre line alongside this edge (WGS84), for highlighting it on the map. */
  line: LngLat[];
  /** Typical carriageway width for this class of road, m; a stand-in until the user enters one. */
  estimatedWidthM: number;
}

// Road classes of the OpenMapTiles `transportation` layer that a plot can front onto.
const ROAD_WIDTH_M: Record<string, number> = {
  motorway: 24,
  trunk: 20,
  primary: 16,
  secondary: 12,
  tertiary: 10,
  minor: 6,
  service: 4,
  track: 4,
};
const ROAD_CLASS_NAME: Record<string, string> = {
  motorway: 'expressway',
  trunk: 'trunk road',
  primary: 'main road',
  secondary: 'secondary road',
  tertiary: 'tertiary road',
  minor: 'soi / local road',
  service: 'service road',
  track: 'track',
};
export const roadClassName = (c: string) => ROAD_CLASS_NAME[c] ?? c;

/** The basemap's vector tile source, which everything here is read from. */
export const BASEMAP_SOURCE = 'openmaptiles';

const ON_PLOT_SHARE = 0.9;
// A boundary cuts a building when it takes in a real piece of it: at least this much area, reaching
// at least this far in. Absolute, not a share: a 3 m sliver of a large building is still a cut.
const CROSSING_MIN_M2 = 2;
const CROSSING_MIN_DEPTH_M = 0.5;
const FRONTAGE_MAX_M = 30; // edge to road centre line
const FRONTAGE_MAX_ANGLE = (35 * Math.PI) / 180;
const ALONGSIDE_MARGIN_M = 6; // how far past the edge's ends its road is highlighted
const ROAD_OVERLAP_MIN_M = 1; // road widths are estimates: tolerate the plot touching the kerb
const ROAD_GLOW_MARGIN_M = 25; // a road onto the plot is highlighted this far beyond it
const MIN_ZOOM = 14; // the tiles' own maximum zoom; below it buildings are generalised away
const PRECISION = 2;
const STATION_SUBCLASSES: Record<string, true> = { station: true, halt: true, subway: true, light_rail: true, monorail: true };

export function analyzeSite(map: MapLibreMap, plot: Plot): SiteAnalysis {
  const { frame, pts, controls } = localPlot(plot);
  const ring = outline(pts, controls, true);
  const ringPath: PathD = ring.map(([x, y]) => ({ x, y }));
  const box = bounds(ring);
  const near = (b: Box, margin: number) =>
    b.maxX >= box.minX - margin && b.minX <= box.maxX + margin && b.maxY >= box.minY - margin && b.minY <= box.maxY + margin;

  const view = map.getBounds();
  const corners = ring.map((v) => toLngLat(frame, v));
  const complete = map.getZoom() >= MIN_ZOOM && corners.every((c) => view.contains(c));

  // ---------------------------------------------------------------- buildings
  const pieces = new Map<number, { paths: PathD[]; heights: number[] }>();
  for (const f of map.querySourceFeatures(BASEMAP_SOURCE, { sourceLayer: 'building' })) {
    if (typeof f.id !== 'number') continue;
    const paths = polygonRings(f, frame);
    if (!paths.length || !near(bounds(paths.flat().map((p) => [p.x, p.y])), 1)) continue;
    const entry = pieces.get(f.id) ?? { paths: [], heights: [] };
    const h = Number(f.properties.render_height) || 0;
    for (const p of paths) {
      entry.paths.push(p);
      entry.heights.push(h);
    }
    pieces.set(f.id, entry);
  }
  const onPlot: SiteBuilding[] = [];
  const partsOnPlot: SiteBuilding[] = [];
  const crossing: SiteBuilding[] = [];
  for (const [id, { paths, heights }] of pieces) {
    // A building spanning several tiles arrives in pieces (and repeated): merge them.
    const footprint = unionD(paths, FillRule.NonZero, PRECISION);
    const area = Math.abs(footprint.reduce((s, p) => s + areaD(p), 0));
    if (area < 1) continue;
    const insideOf = (p: PathD[]) => Math.abs(intersectD(p, [ringPath], FillRule.NonZero, PRECISION).reduce((s, q) => s + areaD(q), 0));
    const inside = insideOf(footprint);
    if (inside <= 0) continue;
    const toRing = (p: PathD) => p.map((q) => toLngLat(frame, [q.x, q.y]));
    const parts = footprint.filter((p) => areaD(p) > 0);
    const whole = parts.length === 1;
    // Parts of one complex can differ in height: take the tallest piece that lies in the part.
    const heightOf = (part: PathD) => {
      const ring = part.map((q): Vec => [q.x, q.y]);
      let h = 0;
      paths.forEach((p, k) => {
        // A piece's own corners lie on the merged outline; its average point lies inside it.
        const c: Vec = [p.reduce((s, q) => s + q.x, 0) / p.length, p.reduce((s, q) => s + q.y, 0) / p.length];
        if (p.length && pointInRing(c, ring)) h = Math.max(h, heights[k]);
      });
      return h || Math.max(...heights);
    };
    if (inside / area >= ON_PLOT_SHARE) {
      onPlot.push({ id, rings: parts.map(toRing), areaM2: area, insideShare: inside / area, heightM: Math.max(...heights), whole: true });
      continue;
    }
    // Mostly outside: judge each separate part (outer ring) on its own.
    for (const part of parts) {
      const partArea = areaD(part);
      const overlap = intersectD([part], [ringPath], FillRule.NonZero, PRECISION);
      const partInside = Math.abs(overlap.reduce((s, q) => s + areaD(q), 0));
      const share = partInside / partArea;
      // How far the building reaches past the boundary: its overlap's deepest corner.
      const closedRing = [...ring, ring[0]];
      const depth = overlap.reduce((d, q) => Math.max(d, ...q.map((v) => polylineDist([v.x, v.y], closedRing))), 0);
      const building = { id, rings: [toRing(part)], areaM2: partArea, insideShare: share, heightM: heightOf(part), whole };
      if (share >= ON_PLOT_SHARE) partsOnPlot.push(building);
      else if (partInside > CROSSING_MIN_M2 && depth >= CROSSING_MIN_DEPTH_M) crossing.push(building);
    }
  }

  // ---------------------------------------------------------------- roads
  const roads: { line: Vec[]; ref: RoadRef }[] = [];
  for (const f of map.querySourceFeatures(BASEMAP_SOURCE, { sourceLayer: 'transportation' })) {
    const roadClass = String(f.properties.class);
    if (!(roadClass in ROAD_WIDTH_M)) continue;
    // Bridges (expressways, flyovers) and tunnels pass the plot without giving it access.
    if (f.properties.brunnel === 'bridge' || f.properties.brunnel === 'tunnel') continue;
    for (const line of lineStrings(f, frame)) {
      if (near(bounds(line), FRONTAGE_MAX_M)) roads.push({ line, ref: { name: null, roadClass } });
    }
  }
  const names: { line: Vec[]; name: string; roadClass: string }[] = [];
  for (const f of map.querySourceFeatures(BASEMAP_SOURCE, { sourceLayer: 'transportation_name' })) {
    const name = (f.properties['name:en'] ?? f.properties.name_en ?? f.properties.name) as string | undefined;
    if (!name) continue;
    for (const line of lineStrings(f, frame)) {
      if (near(bounds(line), FRONTAGE_MAX_M + 20)) names.push({ line, name, roadClass: String(f.properties.class) });
    }
  }
  const nameOf = (line: Vec[], roadClass: string): string | null => {
    const probe = line[Math.floor(line.length / 2)];
    let best: string | null = null;
    let bestD = 15;
    for (const n of names) {
      if (n.roadClass !== roadClass) continue;
      const d = polylineDist(probe, n.line);
      if (d < bestD) {
        bestD = d;
        best = n.name;
      }
    }
    return best;
  };

  // Frontage: for each edge, the nearest road roughly parallel to it on its outer side.
  const ccw = ringArea(ring) > 0;
  const n = pts.length;
  const frontRoads: ((typeof roads)[number] | null)[] = [];
  const frontage = pts.map((a, i): Frontage | null => {
    const b = pts[(i + 1) % n];
    const c = controls[i] ?? null;
    const mid = edgePoint(a, b, c, 0.5);
    const p = edgePoint(a, b, c, 0.51);
    const q = edgePoint(a, b, c, 0.49);
    const tl = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1;
    const tangent: Vec = [(p[0] - q[0]) / tl, (p[1] - q[1]) / tl];
    const outward: Vec = ccw ? [tangent[1], -tangent[0]] : [-tangent[1], tangent[0]];
    let best: { d: number; road: (typeof roads)[number]; foot: Vec } | null = null;
    for (const road of roads) {
      for (let k = 0; k < road.line.length - 1; k++) {
        const s0 = road.line[k];
        const s1 = road.line[k + 1];
        const d = pointSegDist(mid, s0, s1);
        if (d > FRONTAGE_MAX_M || (best && d >= best.d)) continue;
        const sx = s1[0] - s0[0];
        const sy = s1[1] - s0[1];
        const sl = Math.hypot(sx, sy);
        if (sl < 1e-6) continue;
        const angle = Math.acos(Math.min(1, Math.abs((sx * tangent[0] + sy * tangent[1]) / sl)));
        if (angle > FRONTAGE_MAX_ANGLE) continue;
        // The road must lie outside the plot, past this edge.
        const t = Math.max(0, Math.min(1, ((mid[0] - s0[0]) * sx + (mid[1] - s0[1]) * sy) / (sl * sl)));
        const foot: Vec = [s0[0] + sx * t, s0[1] + sy * t];
        if ((foot[0] - mid[0]) * outward[0] + (foot[1] - mid[1]) * outward[1] < 0) continue;
        best = { d, road, foot };
      }
    }
    frontRoads[i] = best?.road ?? null;
    if (!best) return null;
    const roadClass = best.road.ref.roadClass;
    return {
      roadClass,
      name: nameOf(best.road.line, roadClass),
      distanceM: best.d,
      estimatedWidthM: ROAD_WIDTH_M[roadClass],
      anchor: toLngLat(frame, best.foot),
      line: alongside(best.road.line, a, b).map((v) => toLngLat(frame, v)),
    };
  });

  // Roads the plot reaches onto: the carriageway is the centre line plus half the road's width
  // each side, using the width the user entered on the edge along it when there is one.
  const roadsInside: RoadOverlap[] = [];
  const seen = new Map<string, RoadOverlap>();
  for (const road of roads) {
    const entered = frontRoads.flatMap((r, i) => (r === road && plot.edgeRoadWidths[i] != null ? [plot.edgeRoadWidths[i]!] : []));
    const widthM = entered.length ? Math.max(...entered) : ROAD_WIDTH_M[road.ref.roadClass];
    const overlapM = roadOverlap(road.line, ring, widthM / 2);
    if (overlapM < ROAD_OVERLAP_MIN_M) continue;
    const ref: RoadOverlap = { roadClass: road.ref.roadClass, name: nameOf(road.line, road.ref.roadClass), overlapM, widthM, lines: [] };
    const key = `${ref.roadClass}|${ref.name}`;
    const prev = seen.get(key);
    const entry = prev ?? ref;
    if (prev) prev.overlapM = Math.max(prev.overlapM, overlapM);
    else {
      seen.set(key, ref);
      roadsInside.push(ref);
    }
    // Tiles carry long stretches of road; point at the part beside and inside the plot.
    const m = ROAD_GLOW_MARGIN_M;
    const clipped = rectClipLinesD(
      { left: box.minX - m, top: box.minY - m, right: box.maxX + m, bottom: box.maxY + m },
      road.line.map(([x, y]) => ({ x, y })),
      PRECISION,
    );
    for (const piece of clipped) entry.lines.push(piece.map((q) => toLngLat(frame, [q.x, q.y])));
  }

  // Mass-transit stations (BTS / MRT / Airport Rail Link) are railway POIs.
  let station: Station | null = null;
  const closed = [...ring, ring[0]];
  for (const f of map.querySourceFeatures(BASEMAP_SOURCE, { sourceLayer: 'poi' })) {
    if (f.properties.class !== 'railway' || !STATION_SUBCLASSES[String(f.properties.subclass)] || f.geometry.type !== 'Point') continue;
    const p = toLocal(frame, f.geometry.coordinates as LngLat);
    const d = pointInRing(p, ring) ? 0 : polylineDist(p, closed);
    if (!station || d < station.distanceM) {
      station = { name: (f.properties['name:en'] ?? f.properties.name_en ?? f.properties.name ?? null) as string | null, distanceM: d };
    }
  }

  return { onPlot, partsOnPlot, crossing, frontage, roadsInside, suggestedKinds: kindsFromFrontage(pts, controls, frontage), station, complete };
}

/** Fronts where there are roads; the edge facing most directly away from the main front is the rear. */
function kindsFromFrontage(pts: Vec[], controls: (Controls | null)[], frontage: (Frontage | null)[]): EdgeKind[] | null {
  if (!frontage.some(Boolean)) return null;
  const n = pts.length;
  const kinds: EdgeKind[] = frontage.map((f) => (f ? 'front' : 'side'));
  const chord = (i: number): Vec => [pts[(i + 1) % n][0] - pts[i][0], pts[(i + 1) % n][1] - pts[i][1]];
  // The main front: the one on the widest road, then the longest.
  let main = -1;
  frontage.forEach((f, i) => {
    if (!f) return;
    if (main < 0) return void (main = i);
    const m = frontage[main]!;
    const longer = Math.hypot(...chord(i)) > Math.hypot(...chord(main));
    if (f.estimatedWidthM > m.estimatedWidthM || (f.estimatedWidthM === m.estimatedWidthM && longer)) main = i;
  });
  const f = chord(main);
  const fl = Math.hypot(...f);
  const fa = pts[main];
  let rear = -1;
  let farthest = -Infinity;
  for (let i = 0; i < n; i++) {
    if (kinds[i] === 'front') continue;
    const e = chord(i);
    const el = Math.hypot(...e);
    if (el < 1e-6 || (e[0] * f[0] + e[1] * f[1]) / (el * fl) >= -0.5) continue;
    const mid = edgePoint(pts[i], pts[(i + 1) % n], controls[i] ?? null, 0.5);
    const away = Math.abs((mid[0] - fa[0]) * f[1] - (mid[1] - fa[1]) * f[0]) / fl;
    if (away > farthest) {
      farthest = away;
      rear = i;
    }
  }
  if (rear >= 0) kinds[rear] = 'rear';
  return kinds;
}

// ------------------------------------------------------------------------------------------------

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function bounds(points: Vec[]): Box {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of points) {
    if (x < b.minX) b.minX = x;
    if (y < b.minY) b.minY = y;
    if (x > b.maxX) b.maxX = x;
    if (y > b.maxY) b.maxY = y;
  }
  return b;
}

function polygonRings(f: Feature, frame: Frame): PathD[] {
  const g = f.geometry;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polys.flatMap((poly) => poly.map((r) => r.map((c) => toLocal(frame, c as LngLat)).map(([x, y]) => ({ x, y }))));
}

function lineStrings(f: Feature, frame: Frame): Vec[][] {
  const g = f.geometry;
  const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
  return lines.map((l) => l.map((c) => toLocal(frame, c as LngLat)));
}

function polylineDist(p: Vec, line: Vec[]): number {
  let d = Infinity;
  for (let k = 0; k < line.length - 1; k++) d = Math.min(d, pointSegDist(p, line[k], line[k + 1]));
  return d;
}

function pointInRing(p: Vec, ring: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * How far a road's carriageway (its centre line widened by `halfWidth` each side) reaches into
 * the plot, m; 0 when it stays outside.
 */
function roadOverlap(line: Vec[], ring: Vec[], halfWidth: number): number {
  const closed = [...ring, ring[0]];
  let deepest = 0;
  for (let k = 0; k < line.length - 1; k++) {
    const a = line[k];
    const b = line[k + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
    for (let s = 0; s <= steps; s++) {
      const p: Vec = [a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps];
      const d = polylineDist(p, closed);
      const depth = pointInRing(p, ring) ? halfWidth + d : halfWidth - d;
      if (depth > deepest) deepest = depth;
    }
  }
  return deepest;
}

/** The part of a road's centre line that runs alongside edge a→b (a little past each end). */
function alongside(line: Vec[], a: Vec, b: Vec): Vec[] {
  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  const len = Math.hypot(ex, ey) || 1;
  const along = (p: Vec) => ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / len;
  const out: Vec[] = [];
  for (let k = 0; k < line.length - 1; k++) {
    const p = line[k];
    const q = line[k + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1])));
    for (let s = 0; s <= steps; s++) {
      const v: Vec = [p[0] + ((q[0] - p[0]) * s) / steps, p[1] + ((q[1] - p[1]) * s) / steps];
      const t = along(v);
      if (t >= -ALONGSIDE_MARGIN_M && t <= len + ALONGSIDE_MARGIN_M) out.push(v);
    }
  }
  return out;
}
