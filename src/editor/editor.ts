import type { FeatureCollection } from 'geojson';
import type { GeoJSONSource, Map as MapLibreMap, MapMouseEvent, PointLike } from 'maplibre-gl';
import { type CreatePlotEditor, type DrawTool, type EdgeKind, type EditorState, type LngLat, type Plot, type PlotEditor, type PlotInput, edgeSetback } from './contract';
import {
  type Controls,
  type Frame,
  type Rejection,
  type Vec,
  carryPoint,
  pullEdge,
  densifyEdge,
  dist,
  pointSegDist,
  edgePoint,
  frameAt,
  localPlot,
  measure,
  moveEdge,
  nearestParam,
  outline,
  plotIssues,
  rejectClose,
  rejectNext,
  splitEdge,
  toLngLat,
  toLocal,
} from './geometry';
import { DEFAULT_SETBACKS, defaultEdgeKinds, ringArea, setbackShape } from './setback';
import { createContextMenu, createEdgePopup } from './edge-ui';

// Screen-space tolerances, in CSS pixels.
const CLOSE_PX = 12; // click this near the first corner to close
const NEAR_PX = 6; // a new corner may not sit closer than this to an existing one
const TOUCH_PX = 1; // a new edge may not pass closer than this to an existing edge
const MIN_RECT_PX = 8; // a smaller drag with the rectangle tool is a click, not a plot
const VERTEX_HIT_PX = 9;
const HANDLE_HIT_PX = 9;
const EDGE_HIT_PX = 7;
const STRAIGHTEN_PX = 4; // curving an edge less than this snaps it straight
const KIND_LABEL_PX = 16; // edge kind labels sit this far outside their edge
const KIND_HIT_PX = 14;
const PATH_STEP_PX = 3; // shape drags are checked for overlaps at least this often along the mouse path
const DOT_MIN_PX = 14; // a setback dot stays this far inside its edge so the edge's handles never hide it

const BLUE = '#2563eb';
const RED = '#dc2626';
const GREEN = '#16a34a';
const ORANGE = '#ea580c';

type Hit =
  | { kind: 'vertex'; index: number }
  | { kind: 'move-edge'; index: number }
  | { kind: 'setback'; index: number }
  | { kind: 'edge-kind'; index: number }
  | { kind: 'edge'; index: number }
  | { kind: 'body' };

type Drag =
  | { kind: 'vertex'; index: number; before: Plot }
  | { kind: 'curve'; index: number; before: Plot; t: number; start: LngLat }
  | { kind: 'move-edge'; index: number; before: Plot; frame: Frame; pts: Vec[]; start: Vec; normal: Vec }
  | { kind: 'setback'; index: number; before: Plot; frame: Frame; start: Vec; inward: Vec }
  | { kind: 'body'; before: Plot; frame: Frame; start: Vec };

/** Per edge: its midpoint and the unit normal pointing into the plot, in local metres. */
interface EdgeSide {
  mid: Vec;
  inward: Vec;
}

/** The buildable area of the current plot, cached with the plot it was computed for. */
interface Buildable {
  plot: Plot;
  frame: Frame;
  buildable: Vec[][];
  band: Vec[][][];
  areaM2: number;
}

interface Drawing {
  pts: LngLat[];
  /** Plot that was showing before drawing started; restored on cancel. */
  previous: Plot | null;
}

const emptyFc = (): FeatureCollection => ({ type: 'FeatureCollection', features: [] });
const clonePlot = (p: Plot): Plot => ({
  vertices: p.vertices.map((v) => [v[0], v[1]]),
  curves: p.curves.map((c) => (c ? [[c[0][0], c[0][1]], [c[1][0], c[1][1]]] : null)),
  closed: p.closed,
  edgeKinds: p.edgeKinds.slice(),
  edgeKindsGuessed: p.edgeKindsGuessed,
  edgeSetbacks: p.edgeSetbacks.slice(),
  edgeRoadWidths: p.edgeRoadWidths.slice(),
  setbacks: { ...p.setbacks },
});

function edgeSides(pts: Vec[], controls: (Controls | null)[]): EdgeSide[] {
  const n = pts.length;
  const ccw = ringArea(outline(pts, controls, true)) > 0;
  return pts.map((a, i) => {
    const b = pts[(i + 1) % n];
    const c = controls[i] ?? null;
    const mid = edgePoint(a, b, c, 0.5);
    const p = edgePoint(a, b, c, 0.501);
    const q = edgePoint(a, b, c, 0.499);
    const l = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1;
    const left: Vec = [-(p[1] - q[1]) / l, (p[0] - q[0]) / l];
    return { mid, inward: ccw ? left : [-left[0], -left[1]] };
  });
}

export const createPlotEditor: CreatePlotEditor = (map: MapLibreMap): PlotEditor => {
  let plot: Plot | null = null;
  let drawing: Drawing | null = null;
  let cursor: LngLat | null = null;
  let rejection: Rejection | null = null;
  let closing = false;
  let tool: DrawTool = 'polygon';
  /** While a rectangle is being dragged out: where the press started, on screen. */
  let rectStart: Vec | null = null;
  /** Space held: every press pans the map, whatever the tool (as in Figma). */
  let spaceDown = false;
  let hover: Hit | null = null;
  let drag: Drag | null = null;
  /** During a shape drag of a valid plot: the last mouse position that kept it valid. */
  let dragGood: LngLat | null = null;
  /** The edge whose popup is open, with the corner count it belongs to (any other plot closes it). */
  let selected: { index: number; corners: number } | null = null;
  const past: (Plot | null)[] = [];
  const future: (Plot | null)[] = [];
  const listeners = new Set<(s: EditorState) => void>();
  let buildable: Buildable | null = null;
  let state: EditorState = computeState();

  // ------------------------------------------------------------------ map sources and layers
  const SRC_SHAPE = 'plot-shape';
  const SRC_SETBACK = 'plot-setback';
  const SRC_DRAFT = 'plot-draft';
  const SRC_HANDLES = 'plot-handles';
  map.addSource(SRC_SHAPE, { type: 'geojson', data: emptyFc() });
  map.addSource(SRC_SETBACK, { type: 'geojson', data: emptyFc() });
  map.addSource(SRC_DRAFT, { type: 'geojson', data: emptyFc() });
  map.addSource(SRC_HANDLES, { type: 'geojson', data: emptyFc() });
  const square = new Uint8Array(14 * 14 * 4);
  for (let y = 0; y < 14; y++) {
    for (let x = 0; x < 14; x++) {
      const border = x < 2 || y < 2 || x > 11 || y > 11;
      square.set(border ? [37, 99, 235, 255] : [255, 255, 255, 255], (y * 14 + x) * 4);
    }
  }
  if (!map.hasImage('plot-square')) map.addImage('plot-square', { width: 14, height: 14, data: square });
  const layers = [
    'plot-fill',
    'plot-setback-band',
    'plot-setback-line',
    'plot-edges',
    'plot-draft-line',
    'plot-draft-closing',
    'plot-vertex',
    'plot-move-handle',
    'plot-setback-dot',
    'plot-setback-label',
    'plot-edge-kind',
  ];
  map.addLayer({
    id: 'plot-fill',
    type: 'fill',
    source: SRC_SHAPE,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': ['case', ['get', 'invalid'], RED, BLUE], 'fill-opacity': 0.18 },
  });
  map.addLayer({
    id: 'plot-setback-band',
    type: 'fill',
    source: SRC_SETBACK,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': ORANGE, 'fill-opacity': 0.16 },
  });
  map.addLayer({
    id: 'plot-setback-line',
    type: 'line',
    source: SRC_SETBACK,
    filter: ['==', ['geometry-type'], 'LineString'],
    layout: { 'line-join': 'round' },
    paint: { 'line-color': ORANGE, 'line-width': 2, 'line-dasharray': [3, 2] },
  });
  map.addLayer({
    id: 'plot-edges',
    type: 'line',
    source: SRC_SHAPE,
    filter: ['==', ['geometry-type'], 'LineString'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['match', ['get', 'state'], 'bad', RED, 'hover', '#1d4ed8', BLUE],
      'line-width': ['match', ['get', 'state'], 'hover', 4, 'bad', 4, 2.5],
    },
  });
  for (const dashed of [false, true]) {
    map.addLayer({
      id: dashed ? 'plot-draft-closing' : 'plot-draft-line',
      type: 'line',
      source: SRC_DRAFT,
      filter: ['==', ['get', 'dashed'], dashed],
      layout: { 'line-cap': dashed ? 'butt' : 'round' },
      paint: {
        'line-color': ['case', ['get', 'blocked'], RED, BLUE],
        'line-width': 2,
        ...(dashed ? { 'line-dasharray': [2, 2] } : {}),
      },
    });
  }
  map.addLayer({
    id: 'plot-vertex',
    type: 'circle',
    source: SRC_HANDLES,
    filter: ['==', ['get', 'kind'], 'vertex'],
    paint: {
      'circle-radius': ['case', ['get', 'active'], 7, 5],
      'circle-color': '#ffffff',
      'circle-stroke-color': ['case', ['get', 'closable'], GREEN, BLUE],
      'circle-stroke-width': ['case', ['get', 'active'], 3, 2],
    },
  });
  map.addLayer({
    id: 'plot-move-handle',
    type: 'symbol',
    source: SRC_HANDLES,
    filter: ['==', ['get', 'kind'], 'move'],
    layout: {
      'icon-image': 'plot-square',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-rotate': ['get', 'angle'],
      'icon-rotation-alignment': 'viewport',
      'icon-pitch-alignment': 'viewport',
      'icon-size': ['case', ['get', 'active'], 1.25, 0.9],
    },
  });
  map.addLayer({
    id: 'plot-setback-dot',
    type: 'circle',
    source: SRC_HANDLES,
    filter: ['==', ['get', 'kind'], 'setback'],
    paint: {
      'circle-radius': ['case', ['get', 'active'], 6, 4.5],
      'circle-color': ORANGE,
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1.5,
    },
  });
  const labelText = {
    'text-font': ['Noto Sans Regular'],
    'text-size': 12,
    'text-allow-overlap': true,
    'text-ignore-placement': true,
    'text-rotation-alignment': 'viewport' as const,
    'text-pitch-alignment': 'viewport' as const,
  };
  const halo = { 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 };
  map.addLayer({
    id: 'plot-setback-label',
    type: 'symbol',
    source: SRC_HANDLES,
    filter: ['==', ['get', 'kind'], 'setback'],
    layout: { ...labelText, 'text-field': ['get', 'label'], 'text-anchor': ['get', 'anchor'], 'text-radial-offset': 0.75 },
    paint: { 'text-color': ORANGE, ...halo },
  });
  map.addLayer({
    id: 'plot-edge-kind',
    type: 'symbol',
    source: SRC_HANDLES,
    filter: ['==', ['get', 'kind'], 'edge-kind'],
    layout: { ...labelText, 'text-field': ['get', 'label'] },
    paint: { 'text-color': ['case', ['get', 'active'], '#1d4ed8', '#334155'], ...halo },
  });

  const popup = createEdgePopup(map, {
    kind: (kind: EdgeKind) => selected && editor.setEdgeKind(selected.index, kind),
    setback: (metres) => selected && editor.setEdgeSetback(selected.index, metres),
    close: () => select(null),
  });
  const menu = createContextMenu(map);

  // ------------------------------------------------------------------ helpers
  const px = (ll: LngLat) => {
    const p = map.project(ll);
    return [p.x, p.y] as Vec;
  };
  /** Metres covered by one CSS pixel at a screen point (depends on zoom and tilt). */
  const metresPerPx = (frame: Frame, at: Vec) => {
    const a = map.unproject(at as PointLike);
    const b = map.unproject([at[0] + 1, at[1]]);
    return dist(toLocal(frame, [a.lng, a.lat]), toLocal(frame, [b.lng, b.lat]));
  };

  function computeState(): EditorState {
    const shown: Plot | null = drawing
      ? {
          vertices: drawing.pts,
          curves: drawing.pts.slice(1).map(() => null),
          closed: false,
          edgeKinds: drawing.pts.slice(1).map(() => 'side'),
          edgeKindsGuessed: true,
          edgeSetbacks: drawing.pts.slice(1).map(() => null),
          edgeRoadWidths: drawing.pts.slice(1).map(() => null),
          setbacks: drawing.previous?.setbacks ?? DEFAULT_SETBACKS,
        }
      : plot;
    const issues = plot && !drawing ? plotIssues(plot) : [];
    if (!plot || drawing || issues.length) buildable = null;
    else if (buildable?.plot !== plot) {
      const { frame, pts, controls } = localPlot(plot);
      const shape = setbackShape(pts, controls, plot.edgeKinds.map((_, i) => edgeSetback(plot!, i)));
      buildable = { plot, frame, ...shape, areaM2: Math.abs(shape.buildable.reduce((s, r) => s + ringArea(r), 0)) };
    }
    const metrics = shown && shown.vertices.length ? measure(shown) : null;
    return {
      mode: drawing ? 'drawing' : plot ? 'editing' : 'idle',
      plot: shown,
      metrics: metrics && { ...metrics, buildableM2: buildable?.areaM2 ?? null },
      issues,
      blockedReason: drawing ? (rejection?.reason ?? null) : null,
      canUndo: drawing ? drawing.pts.length > 0 : past.length > 0,
      canRedo: !drawing && future.length > 0,
      tool,
    };
  }

  /** Screen positions of each edge's setback dot and kind label, and its outward direction on screen. */
  function sideHandles(p: Plot) {
    const { frame, pts, controls } = localPlot(p);
    return edgeSides(pts, controls).map(({ mid, inward }, i) => {
      const d = edgeSetback(p, i);
      const midLl = toLngLat(frame, mid);
      const sMid = px(midLl);
      const sIn = px(toLngLat(frame, [mid[0] + inward[0], mid[1] + inward[1]]));
      const pxPerM = dist(sMid, sIn) || 1;
      const dir: Vec = [(sIn[0] - sMid[0]) / pxPerM, (sIn[1] - sMid[1]) / pxPerM];
      // The dot marks the setback line, except when that is too close to the edge to grab apart from it.
      const along = Math.max(d * pxPerM, DOT_MIN_PX);
      const dot: Vec = [sMid[0] + dir[0] * along, sMid[1] + dir[1] * along];
      const label: Vec = [sMid[0] - dir[0] * KIND_LABEL_PX, sMid[1] - dir[1] * KIND_LABEL_PX];
      const dotLl = map.unproject(dot as PointLike);
      const labelLl = map.unproject(label as PointLike);
      return {
        dot,
        dotLl: [dotLl.lng, dotLl.lat] as LngLat,
        label,
        labelLl: [labelLl.lng, labelLl.lat] as LngLat,
        outward: [-dir[0], -dir[1]] as Vec,
      };
    });
  }

  function emit() {
    state = computeState();
    for (const l of listeners) l(state);
  }

  function commit(next: Plot | null, before: Plot | null) {
    past.push(before);
    future.length = 0;
    plot = next;
  }

  // ------------------------------------------------------------------ rendering
  function render() {
    const shape = emptyFc();
    const setback = emptyFc();
    const draft = emptyFc();
    const handles = emptyFc();
    const invalid = state.issues.length > 0;

    if (drawing) {
      const pts = drawing.pts;
      if (pts.length) {
        if (pts.length > 1) {
          for (let i = 0; i < pts.length - 1; i++) {
            shape.features.push({
              type: 'Feature',
              properties: { state: rejection?.edge === i ? 'bad' : 'normal' },
              geometry: { type: 'LineString', coordinates: [pts[i], pts[i + 1]] },
            });
          }
        }
        if (cursor) {
          const end = closing ? pts[0] : cursor;
          draft.features.push({
            type: 'Feature',
            properties: { blocked: !!rejection, dashed: false },
            geometry: { type: 'LineString', coordinates: [pts[pts.length - 1], end] },
          });
          if (pts.length >= 2 && !closing) {
            draft.features.push({
              type: 'Feature',
              properties: { blocked: false, dashed: true },
              geometry: { type: 'LineString', coordinates: [cursor, pts[0]] },
            });
          }
          if (pts.length >= 2 && !rejection) {
            const ring = [...pts, closing ? pts[0] : cursor, pts[0]];
            shape.features.push({ type: 'Feature', properties: { invalid: false }, geometry: { type: 'Polygon', coordinates: [ring] } });
          }
        }
        pts.forEach((v, i) =>
          handles.features.push({
            type: 'Feature',
            properties: { kind: 'vertex', active: i === 0 && closing, closable: i === 0 && closing && !rejection },
            geometry: { type: 'Point', coordinates: v },
          }),
        );
      }
    } else if (plot) {
      const { frame, pts, controls } = localPlot(plot);
      const ring = outline(pts, controls, true).map((v) => toLngLat(frame, v));
      shape.features.push({
        type: 'Feature',
        properties: { invalid },
        geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] },
      });
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        const control = controls[i] ?? null;
        const coords = [...densifyEdge(a, b, control), b].map((v) => toLngLat(frame, v));
        const active = ((hover?.kind === 'edge' || hover?.kind === 'move-edge') && hover.index === i) || selected?.index === i;
        shape.features.push({
          type: 'Feature',
          properties: { state: invalid ? 'bad' : active ? 'hover' : 'normal' },
          geometry: { type: 'LineString', coordinates: coords },
        });
      }
      if (buildable) {
        const ll = (r: Vec[]) => {
          const out = r.map((v) => toLngLat(buildable!.frame, v));
          return [...out, out[0]];
        };
        for (const polygon of buildable.band) {
          setback.features.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: polygon.map(ll) } });
        }
        for (const r of buildable.buildable) {
          setback.features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ll(r) } });
        }
      }
    }
    if (!selected) popup.hide();
    (map.getSource(SRC_SHAPE) as GeoJSONSource).setData(shape);
    (map.getSource(SRC_SETBACK) as GeoJSONSource).setData(setback);
    (map.getSource(SRC_DRAFT) as GeoJSONSource).setData(draft);
    if (plot && !drawing) renderHandles(plot);
    else (map.getSource(SRC_HANDLES) as GeoJSONSource).setData(handles);
  }

  /**
   * The finished plot's corners, handles and labels, and its popup. Their places come from screen
   * projections, so this alone runs again when the camera zooms or turns.
   */
  function renderHandles(p: Plot) {
    const handles = emptyFc();
    const { frame, pts, controls } = localPlot(p);
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      // TestFit only offers moving an edge sideways while it is straight.
      if (controls[i]) continue;
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const [ax, ay] = px(p.vertices[i]);
      const [bx, by] = px(p.vertices[(i + 1) % n]);
      handles.features.push({
        type: 'Feature',
        properties: {
          kind: 'move',
          active: hover?.kind === 'move-edge' && hover.index === i,
          angle: (Math.atan2(by - ay, bx - ax) * 180) / Math.PI,
        },
        geometry: { type: 'Point', coordinates: toLngLat(frame, edgePoint(a, b, null, 0.5)) },
      });
    }
    const sides = sideHandles(p);
    if (buildable) {
      sides.forEach((h, i) => {
        handles.features.push({
          type: 'Feature',
          properties: {
            kind: 'setback',
            active: hover?.kind === 'setback' && hover.index === i,
            label: formatMetres(edgeSetback(p, i)),
            // Text goes further into the plot, clear of the edge, its label and its handles.
            anchor: textAnchorToward([-h.outward[0], -h.outward[1]]),
          },
          geometry: { type: 'Point', coordinates: h.dotLl },
        });
        if (selected?.index === i) return; // the edge's popup stands in for its label
        handles.features.push({
          type: 'Feature',
          properties: { kind: 'edge-kind', active: hover?.kind === 'edge-kind' && hover.index === i, label: p.edgeKinds[i] },
          geometry: { type: 'Point', coordinates: h.labelLl },
        });
      });
    }
    p.vertices.forEach((v, i) =>
      handles.features.push({
        type: 'Feature',
        properties: { kind: 'vertex', active: hover?.kind === 'vertex' && hover.index === i, closable: false },
        geometry: { type: 'Point', coordinates: v },
      }),
    );
    if (selected) placePopup(p, sides);
    (map.getSource(SRC_HANDLES) as GeoJSONSource).setData(handles);
  }

  /** Put the selected edge's popup just outside the edge, on whichever side faces away from the plot. */
  function placePopup(p: Plot, sides = sideHandles(p)) {
    if (!selected) return;
    const i = selected.index;
    const [ox, oy] = sides[i].outward;
    const side = Math.abs(ox) >= Math.abs(oy) ? (ox > 0 ? 'right' : 'left') : oy > 0 ? 'below' : 'above';
    popup.show(sides[i].label, side, { kind: p.edgeKinds[i], metres: edgeSetback(p, i), manual: p.edgeSetbacks[i] !== null });
  }

  function update() {
    if (selected && (!plot || drawing || plot.vertices.length !== selected.corners)) selected = null;
    emit();
    render();
    map.doubleClickZoom[drawing || plot ? 'disable' : 'enable']();
  }

  function select(index: number | null) {
    selected = index === null || !plot ? null : { index, corners: plot.vertices.length };
    render();
  }

  // ------------------------------------------------------------------ hit testing (screen space)
  function hitTest(point: Vec): Hit | null {
    if (!plot) return null;
    const { frame, pts, controls } = localPlot(plot);
    const n = pts.length;
    const screen = plot.vertices.map(px);
    let best: Hit | null = null;
    let bestD = Infinity;
    screen.forEach((s, i) => {
      const d = dist(s, point);
      if (d <= VERTEX_HIT_PX && d < bestD) {
        best = { kind: 'vertex', index: i };
        bestD = d;
      }
    });
    if (best) return best;
    // Handles off the outline compete by distance: a setback dot can sit right on top of its edge's
    // move square when the setback is small on screen.
    for (let i = 0; i < n; i++) {
      if (controls[i]) continue;
      const d = dist(px(toLngLat(frame, edgePoint(pts[i], pts[(i + 1) % n], null, 0.5))), point);
      if (d <= HANDLE_HIT_PX && d < bestD) {
        best = { kind: 'move-edge', index: i };
        bestD = d;
      }
    }
    if (buildable) {
      sideHandles(plot).forEach((h, i) => {
        const d = dist(h.dot, point);
        if (d <= HANDLE_HIT_PX && d < bestD) {
          best = { kind: 'setback', index: i };
          bestD = d;
        }
        const k = dist(h.label, point);
        if (k <= KIND_HIT_PX && k < bestD) {
          best = { kind: 'edge-kind', index: i };
          bestD = k;
        }
      });
    }
    if (best) return best;
    for (let i = 0; i < n; i++) {
      const line = [...densifyEdge(pts[i], pts[(i + 1) % n], controls[i] ?? null), pts[(i + 1) % n]].map((v) => px(toLngLat(frame, v)));
      for (let k = 0; k < line.length - 1; k++) {
        const d = pointSegDist(point, line[k], line[k + 1]);
        if (d <= EDGE_HIT_PX && d < bestD) {
          best = { kind: 'edge', index: i };
          bestD = d;
        }
      }
    }
    if (best) return best;
    const ring = outline(pts, controls, true).map((v) => px(toLngLat(frame, v)));
    return pointInRing(point, ring) ? { kind: 'body' } : null;
  }

  // ------------------------------------------------------------------ drawing
  function evaluateDrawing(point: Vec, lngLat: LngLat) {
    if (!drawing) return;
    const pts = drawing.pts;
    cursor = lngLat;
    closing = pts.length >= 3 && dist(px(pts[0]), point) <= CLOSE_PX;
    if (!pts.length) {
      rejection = null;
      return;
    }
    const frame = frameAt(pts[0]);
    const local = pts.map((v) => toLocal(frame, v));
    const mpp = metresPerPx(frame, point);
    rejection = closing ? rejectClose(local, TOUCH_PX * mpp) : rejectNext(local, toLocal(frame, lngLat), NEAR_PX * mpp, TOUCH_PX * mpp);
  }

  function finishDrawing() {
    if (!drawing) return;
    const pts = drawing.pts;
    const frame = frameAt(pts[0] ?? [0, 0]);
    const mpp = cursor ? metresPerPx(frame, px(cursor)) : 0;
    const why = rejectClose(pts.map((v) => toLocal(frame, v)), TOUCH_PX * mpp);
    if (why) {
      rejection = why;
      update();
      return;
    }
    const previous = drawing.previous;
    drawing = null;
    commit(
      {
        vertices: pts,
        curves: pts.map(() => null),
        closed: true,
        edgeKinds: defaultEdgeKinds(pts.map((v) => toLocal(frame, v)), []),
        edgeKindsGuessed: true,
        edgeSetbacks: pts.map(() => null),
        edgeRoadWidths: pts.map(() => null),
        setbacks: { ...(previous?.setbacks ?? DEFAULT_SETBACKS) },
      },
      previous,
    );
    cursor = null;
    rejection = null;
    closing = false;
    update();
  }

  // ------------------------------------------------------------------ editing
  /** `before` with its corners moved to `vertices`; each curve keeps its shape relative to its edge. */
  function reshape(before: Plot, vertices: LngLat[]): Plot {
    const frame = frameAt(before.vertices[0]);
    const old = before.vertices.map((v) => toLocal(frame, v));
    const moved = vertices.map((v) => toLocal(frame, v));
    const n = old.length;
    const curves = before.curves.map((c, i): [LngLat, LngLat] | null => {
      if (!c) return null;
      const j = (i + 1) % n;
      const carry = (p: LngLat) => toLngLat(frame, carryPoint(old[i], old[j], moved[i], moved[j], toLocal(frame, p)));
      return [carry(c[0]), carry(c[1])];
    });
    return { ...before, vertices, curves };
  }

  /** The plot the current drag gives when the mouse is at `lngLat` (screen `point`). */
  function planDrag(d: Drag, point: Vec, lngLat: LngLat): Plot {
    if (d.kind === 'curve') {
      const next = clonePlot(d.before);
      const { frame, pts, controls } = localPlot(next);
      const n = pts.length;
      const tol = STRAIGHTEN_PX * metresPerPx(frame, point);
      const q = toLocal(frame, lngLat);
      const s = toLocal(frame, d.start);
      const c = pullEdge(pts[d.index], pts[(d.index + 1) % n], controls[d.index] ?? null, d.t, [q[0] - s[0], q[1] - s[1]], tol);
      next.curves[d.index] = c && [toLngLat(frame, c[0]), toLngLat(frame, c[1])];
      return next;
    }
    if (d.kind === 'vertex') {
      const vertices = d.before.vertices.slice();
      vertices[d.index] = lngLat;
      return reshape(d.before, vertices);
    }
    if (d.kind === 'setback') {
      // Dragging an edge's dot sets that edge's own setback; other edges of its kind stay put.
      const q = toLocal(d.frame, lngLat);
      const moved = (q[0] - d.start[0]) * d.inward[0] + (q[1] - d.start[1]) * d.inward[1];
      const next = clonePlot(d.before);
      next.edgeSetbacks[d.index] = Math.max(0, Math.round((edgeSetback(d.before, d.index) + moved) * 10) / 10);
      return next;
    }
    if (d.kind === 'move-edge') {
      const q = toLocal(d.frame, lngLat);
      const offset = (q[0] - d.start[0]) * d.normal[0] + (q[1] - d.start[1]) * d.normal[1];
      return reshape(d.before, moveEdge(d.pts, d.index, offset).map((v) => toLngLat(d.frame, v)));
    }
    const q = toLocal(d.frame, lngLat);
    const delta: Vec = [q[0] - d.start[0], q[1] - d.start[1]];
    return reshape(
      d.before,
      d.before.vertices.map((v) => {
        const l = toLocal(d.frame, v);
        return toLngLat(d.frame, [l[0] + delta[0], l[1] + delta[1]]);
      }),
    );
  }

  function applyDrag(point: Vec, lngLat: LngLat) {
    const d = drag;
    if (!d || !plot) return;
    if (!dragGood) {
      plot = planDrag(d, point, lngLat);
      update();
      return;
    }
    // As in TestFit, a shape edit that would make the outline cross or touch itself stops at the
    // last position before that. Walk the mouse path from the last good position in small steps so
    // a fast move cannot jump over an overlap, then pin down the boundary by bisection.
    const from = dragGood;
    const at = (s: number): LngLat => [from[0] + (lngLat[0] - from[0]) * s, from[1] + (lngLat[1] - from[1]) * s];
    const steps = Math.max(1, Math.ceil(dist(px(from), point) / PATH_STEP_PX));
    let good = 0;
    let bad = -1;
    for (let k = 1; k <= steps; k++) {
      if (isValid(planDrag(d, point, at(k / steps)))) good = k / steps;
      else {
        bad = k / steps;
        break;
      }
    }
    if (bad > 0) {
      for (let k = 0; k < 12; k++) {
        const mid = (good + bad) / 2;
        if (isValid(planDrag(d, point, at(mid)))) good = mid;
        else bad = mid;
      }
    }
    if (good === 0) return;
    dragGood = at(good);
    plot = planDrag(d, point, dragGood);
    update();
  }

  function deleteVertex(index: number) {
    if (!plot || !canDeleteVertex(plot, index)) return;
    const before = clonePlot(plot);
    const next = clonePlot(plot);
    const n = next.vertices.length;
    next.vertices.splice(index, 1);
    // The edges before and after the corner merge into one straight edge.
    const prev = (index + n - 1) % n;
    next.curves[prev] = null;
    next.curves.splice(index, 1);
    next.edgeKinds.splice(index, 1);
    next.edgeSetbacks.splice(index, 1);
    next.edgeRoadWidths.splice(index, 1);
    commit(next, before);
    hover = null;
    update();
  }

  /** Deleting a corner merges its two edges into one straight edge; refused if that would overlap. */
  function canDeleteVertex(p: Plot, index: number): boolean {
    if (p.vertices.length <= 3) return false;
    const vertices = p.vertices.filter((_, i) => i !== index);
    const n = p.vertices.length;
    const prev = (index + n - 1) % n;
    const curves = p.curves.map((c, i) => (i === prev ? null : c)).filter((_, i) => i !== index);
    return !isValid(p) || isValid({ ...p, vertices, curves });
  }

  function canStraighten(p: Plot, index: number): boolean {
    if (!p.curves[index]) return false;
    return !isValid(p) || isValid({ ...p, curves: p.curves.map((c, i) => (i === index ? null : c)) });
  }

  // ------------------------------------------------------------------ events
  const lngLatOf = (e: MapMouseEvent): LngLat => [e.lngLat.lng, e.lngLat.lat];
  const pointOf = (e: MapMouseEvent): Vec => [e.point.x, e.point.y];
  const canvas = map.getCanvas();

  function setCursor() {
    // A crosshair whenever nothing more specific applies: a click drops a corner, a drag pans.
    let c = 'crosshair';
    if (spaceDown) c = 'grab';
    else if (drag) c = drag.kind === 'body' ? 'grabbing' : 'move';
    else if (drawing) c = rejection ? 'not-allowed' : closing ? 'pointer' : 'crosshair';
    else if (hover) c = hover.kind === 'body' ? 'grab' : hover.kind === 'edge' || hover.kind === 'edge-kind' ? 'pointer' : 'move';
    canvas.style.cursor = c;
  }

  const onMove = (e: MapMouseEvent) => {
    if (drawing && rectStart) {
      const [x0, y0] = rectStart;
      const [x1, y1] = pointOf(e);
      drawing.pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]): LngLat => {
        const ll = map.unproject([x, y]);
        return [ll.lng, ll.lat];
      });
      // Preview as a closed outline.
      cursor = drawing.pts[0];
      closing = true;
      update();
    } else if (drawing) {
      evaluateDrawing(pointOf(e), lngLatOf(e));
      update();
    } else if (drag) {
      applyDrag(pointOf(e), lngLatOf(e));
    } else {
      const next = hitTest(pointOf(e));
      if (JSON.stringify(next) !== JSON.stringify(hover)) {
        hover = next;
        render();
      }
    }
    setCursor();
  };

  const onDown = (e: MapMouseEvent) => {
    if (spaceDown || drawing || e.originalEvent.button !== 0) return;
    if (!plot && tool === 'rectangle') {
      // Rectangle tool on the empty map: this press-and-drag draws the plot instead of panning.
      e.preventDefault();
      rectStart = pointOf(e);
      drawing = { pts: [], previous: null };
      window.addEventListener('mouseup', onRectUp, { once: true });
      update();
      return;
    }
    // Any press closes the edge popup; a click on an edge (or its label) opens it again.
    if (selected) select(null);
    if (!plot) return;
    const hit = hitTest(pointOf(e));
    if (!hit) return;
    e.preventDefault(); // keep the map from panning while a handle is dragged
    if (hit.kind === 'edge-kind') {
      select(hit.index);
      return;
    }
    const before = clonePlot(plot);
    if (hit.kind === 'vertex') drag = { kind: 'vertex', index: hit.index, before };
    else if (hit.kind === 'setback') {
      const { frame, pts, controls } = localPlot(before);
      const { inward } = edgeSides(pts, controls)[hit.index];
      drag = { kind: 'setback', index: hit.index, before, frame, start: toLocal(frame, lngLatOf(e)), inward };
    }
    else if (hit.kind === 'edge') {
      const { frame, pts, controls } = localPlot(before);
      const i = hit.index;
      const start = lngLatOf(e);
      const t = nearestParam(pts[i], pts[(i + 1) % pts.length], controls[i] ?? null, toLocal(frame, start));
      drag = { kind: 'curve', index: i, before, t, start };
    }
    else {
      const { frame, pts } = localPlot(before);
      const start = toLocal(frame, lngLatOf(e));
      if (hit.kind === 'body') drag = { kind: 'body', before, frame, start };
      else {
        const n = pts.length;
        const a = pts[hit.index];
        const b = pts[(hit.index + 1) % n];
        const l = dist(a, b);
        drag = { kind: 'move-edge', index: hit.index, before, frame, pts, start, normal: [-(b[1] - a[1]) / l, (b[0] - a[0]) / l] };
      }
    }
    // Shape drags of a valid plot keep it valid; remember the last mouse position that did.
    dragGood = (drag?.kind === 'vertex' || drag?.kind === 'curve' || drag?.kind === 'move-edge') && isValid(drag.before) ? lngLatOf(e) : null;
    window.addEventListener('mouseup', onUp, { once: true });
    setCursor();
  };

  const onRectUp = (e: MouseEvent) => {
    if (!rectStart || !drawing) return;
    const rect = canvas.getBoundingClientRect();
    const dx = Math.abs(e.clientX - rect.left - rectStart[0]);
    const dy = Math.abs(e.clientY - rect.top - rectStart[1]);
    rectStart = null;
    if (dx < MIN_RECT_PX || dy < MIN_RECT_PX || drawing.pts.length !== 4) {
      editor.cancelDrawing();
      return;
    }
    finishDrawing();
    setCursor();
  };

  const onUp = () => {
    if (!drag) return;
    const done = drag;
    drag = null;
    if (plot && JSON.stringify(plot) !== JSON.stringify(done.before)) {
      past.push(done.before);
      future.length = 0;
    } else if (done.kind === 'curve') {
      selected = { index: done.index, corners: done.before.vertices.length };
    }
    update();
    setCursor();
  };

  const onClick = (e: MapMouseEvent) => {
    // With no plot, a click (not a drag, which pans) starts one at that point.
    if (spaceDown || tool === 'rectangle') return;
    if (!drawing && !plot && e.originalEvent.button === 0) editor.startDrawing();
    if (!drawing) return;
    evaluateDrawing(pointOf(e), lngLatOf(e));
    if (closing) finishDrawing();
    else if (!rejection) {
      drawing.pts = [...drawing.pts, lngLatOf(e)];
      evaluateDrawing(pointOf(e), lngLatOf(e));
      update();
    } else update();
    setCursor();
  };

  const onDblClick = (e: MapMouseEvent) => {
    if (drawing || !plot) return;
    const hit = hitTest(pointOf(e));
    if (hit?.kind !== 'edge') return;
    const { frame, pts, controls } = localPlot(plot);
    const split = splitEdge(pts, controls, hit.index, toLocal(frame, lngLatOf(e)), NEAR_PX * metresPerPx(frame, pointOf(e)));
    if (!split) return;
    const before = clonePlot(plot);
    const curves = split.controls.map((c): [LngLat, LngLat] | null => c && [toLngLat(frame, c[0]), toLngLat(frame, c[1])]);
    const edgeKinds = plot.edgeKinds.slice();
    edgeKinds.splice(hit.index + 1, 0, edgeKinds[hit.index]);
    const edgeSetbacks = plot.edgeSetbacks.slice();
    edgeSetbacks.splice(hit.index + 1, 0, edgeSetbacks[hit.index]);
    const edgeRoadWidths = plot.edgeRoadWidths.slice();
    edgeRoadWidths.splice(hit.index + 1, 0, edgeRoadWidths[hit.index]);
    commit({ ...before, vertices: split.pts.map((v) => toLngLat(frame, v)), curves, edgeKinds, edgeSetbacks, edgeRoadWidths }, before);
    update();
  };

  const onContext = (e: MapMouseEvent) => {
    if (drawing || !plot) return;
    const hit = hitTest(pointOf(e));
    if (!hit) return;
    e.preventDefault();
    const p = plot;
    if (hit.kind === 'vertex') {
      menu.open(e.point, [{ label: 'Delete corner', disabled: !canDeleteVertex(p, hit.index), run: () => deleteVertex(hit.index) }]);
    } else if (hit.kind === 'edge' || hit.kind === 'move-edge' || hit.kind === 'edge-kind' || hit.kind === 'setback') {
      menu.open(e.point, [
        { label: 'Straighten edge', disabled: !canStraighten(p, hit.index), run: () => editor.straightenEdge(hit.index) },
        { label: 'Edge setback…', run: () => select(hit.index) },
      ]);
    }
  };

  const onLeave = () => {
    if (drawing) {
      cursor = null;
      rejection = null;
      closing = false;
      update();
    }
  };

  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!spaceDown) {
        spaceDown = true;
        setCursor();
      }
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) editor.redo();
      else editor.undo();
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      editor.redo();
    } else if (!mod && !e.altKey && (e.key === 'p' || e.key === 'P' || e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      editor.setTool(e.key.toLowerCase() === 'p' ? 'polygon' : 'rectangle');
    } else if (drawing && e.key === 'Enter') {
      e.preventDefault();
      finishDrawing();
    } else if (drawing && e.key === 'Escape') {
      e.preventDefault();
      editor.cancelDrawing();
    } else if (selected && e.key === 'Escape') {
      e.preventDefault();
      select(null);
    } else if (drawing && e.key === 'Backspace') {
      e.preventDefault();
      editor.undo();
    } else if (!drawing && (e.key === 'Delete' || e.key === 'Backspace') && hover?.kind === 'vertex') {
      e.preventDefault();
      deleteVertex(hover.index);
    }
  };

  // Zooming and turning move the handles, once per frame however many of the two happen together.
  // Panning keeps every map-anchored layer in place by itself; only the popup is ours to move.
  let camera = '';
  const onCamera = () => {
    if (!plot || drawing) return;
    const next = `${map.getZoom()},${map.getBearing()},${map.getPitch()}`;
    if (next !== camera) renderHandles(plot);
    else if (selected) placePopup(plot);
    camera = next;
  };

  map.on('mousemove', onMove);
  map.on('mousedown', onDown);
  map.on('click', onClick);
  map.on('dblclick', onDblClick);
  map.on('contextmenu', onContext);
  map.on('move', onCamera);
  canvas.addEventListener('mouseleave', onLeave);
  setCursor();
  window.addEventListener('keydown', onKey);
  const releaseSpace = (e: KeyboardEvent | FocusEvent) => {
    if (e instanceof KeyboardEvent && e.code !== 'Space') return;
    spaceDown = false;
    setCursor();
  };
  window.addEventListener('keyup', releaseSpace);
  window.addEventListener('blur', releaseSpace);

  // ------------------------------------------------------------------ public API
  const editor: PlotEditor = {
    setTool(next) {
      if (next === tool) return;
      if (drawing) editor.cancelDrawing();
      tool = next;
      update();
      setCursor();
    },
    startDrawing() {
      if (drawing) return;
      drawing = { pts: [], previous: plot };
      plot = null;
      hover = null;
      rejection = null;
      update();
      setCursor();
    },
    cancelDrawing() {
      rectStart = null;
      if (!drawing) return;
      plot = drawing.previous;
      drawing = null;
      cursor = null;
      rejection = null;
      closing = false;
      update();
      setCursor();
    },
    clear() {
      if (drawing) editor.cancelDrawing();
      if (!plot) return;
      commit(null, plot);
      hover = null;
      update();
    },
    undo() {
      if (drawing) {
        drawing.pts = drawing.pts.slice(0, -1);
        if (cursor) evaluateDrawing(px(cursor), cursor);
        update();
        return;
      }
      if (!past.length) return;
      future.push(plot);
      plot = past.pop() ?? null;
      hover = null;
      update();
    },
    redo() {
      if (drawing || !future.length) return;
      past.push(plot);
      plot = future.pop() ?? null;
      hover = null;
      update();
    },
    setPlot(next: PlotInput) {
      if (drawing) editor.cancelDrawing();
      const edges = next.closed ? next.vertices.length : Math.max(0, next.vertices.length - 1);
      const frame = frameAt(next.vertices[0] ?? [0, 0]);
      const empty = { edgeKinds: [], edgeKindsGuessed: true, edgeSetbacks: [], edgeRoadWidths: [], setbacks: DEFAULT_SETBACKS };
      const local = localPlot({ ...next, ...empty }, frame);
      const given = next.edgeKinds?.length === edges;
      const edgeKinds = given ? next.edgeKinds! : defaultEdgeKinds(local.pts, local.controls).slice(0, edges);
      const perEdge = <T,>(values: T[] | undefined): (T | null)[] => (values?.length === edges ? values : edgeKinds.map(() => null));
      commit(
        clonePlot({
          ...next,
          edgeKinds,
          edgeKindsGuessed: next.edgeKindsGuessed ?? !given,
          edgeSetbacks: perEdge(next.edgeSetbacks),
          edgeRoadWidths: perEdge(next.edgeRoadWidths),
          setbacks: { ...DEFAULT_SETBACKS, ...next.setbacks },
        }),
        plot,
      );
      update();
    },
    setSetbacks(setbacks) {
      if (drawing || !plot) return;
      const next = clonePlot(plot);
      for (const [kind, d] of Object.entries(setbacks) as [EdgeKind, number | undefined][]) {
        if (d !== undefined && Number.isFinite(d)) next.setbacks[kind] = Math.max(0, d);
      }
      if (JSON.stringify(next.setbacks) === JSON.stringify(plot.setbacks)) return;
      commit(next, plot);
      update();
    },
    setEdgeKind(index, kind) {
      if (drawing || !plot || !(index in plot.edgeKinds)) return;
      if (plot.edgeKinds[index] === kind && plot.edgeSetbacks[index] === null && !plot.edgeKindsGuessed) return;
      const next = clonePlot(plot);
      next.edgeKinds[index] = kind;
      next.edgeKindsGuessed = false;
      next.edgeSetbacks[index] = null;
      commit(next, plot);
      update();
    },
    setEdgeSetback(index, metres) {
      if (drawing || !plot || !(index in plot.edgeSetbacks)) return;
      const value = metres === null ? null : Math.max(0, metres);
      if (value !== null && !Number.isFinite(value)) return;
      if (plot.edgeSetbacks[index] === value) return;
      const next = clonePlot(plot);
      next.edgeSetbacks[index] = value;
      commit(next, plot);
      update();
    },
    straightenEdge(index) {
      if (drawing || !plot || !canStraighten(plot, index)) return;
      const next = clonePlot(plot);
      next.curves[index] = null;
      commit(next, plot);
      update();
    },
    suggestEdgeKinds(kinds) {
      if (drawing || drag || !plot || !plot.edgeKindsGuessed || kinds.length !== plot.edgeKinds.length) return;
      if (kinds.every((k, i) => k === plot!.edgeKinds[i])) return;
      plot = { ...clonePlot(plot), edgeKinds: kinds.slice() };
      update();
    },
    setEdgeRoadWidth(index, metres) {
      if (drawing || !plot || !(index in plot.edgeRoadWidths)) return;
      const value = metres === null ? null : Math.max(0, metres);
      if (value !== null && !Number.isFinite(value)) return;
      if (plot.edgeRoadWidths[index] === value) return;
      const next = clonePlot(plot);
      next.edgeRoadWidths[index] = value;
      commit(next, plot);
      update();
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      map.off('mousemove', onMove);
      map.off('mousedown', onDown);
      map.off('click', onClick);
      map.off('dblclick', onDblClick);
      map.off('contextmenu', onContext);
      map.off('move', onCamera);
      canvas.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', releaseSpace);
      window.removeEventListener('blur', releaseSpace);
      window.removeEventListener('mouseup', onUp);
      popup.destroy();
      menu.close();
      for (const id of layers) if (map.getLayer(id)) map.removeLayer(id);
      for (const id of [SRC_SHAPE, SRC_SETBACK, SRC_DRAFT, SRC_HANDLES]) if (map.getSource(id)) map.removeSource(id);
      listeners.clear();
      canvas.style.cursor = '';
    },
  };

  update();
  return editor;
};

function pointInRing(p: Vec, ring: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const formatMetres = (m: number) => `${Number(m.toFixed(1))} m`;

const isValid = (p: Plot) => plotIssues(p).length === 0;

/** The text anchor that places a label on the `dir` side of its point (screen direction). */
function textAnchorToward([x, y]: Vec): string {
  if (Math.abs(x) >= Math.abs(y)) return x > 0 ? 'left' : 'right';
  return y > 0 ? 'top' : 'bottom';
}
