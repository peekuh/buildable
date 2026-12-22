import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type CustomLayerInterface, type GeoJSONSource, type Map as MapLibreMap, MercatorCoordinate } from 'maplibre-gl';
import type { LngLat } from '../editor';
import { type Vec, frameAt, toLngLat } from '../editor/geometry';
import type { Block, Cut, CutId, DesignId } from '../rules/engine';
import { CELL_COLORS } from './palette';
import { SUN, groundShadow, roofShadows } from './shadow';

const LAYER_ID = 'massing-3d';
const MIN_ZOOM = 13; // below this the massing is a speck, and globe view needs another projection

export interface MassingScene {
  origin: LngLat;
  /** Which design this is: changing it swaps the buildings with an animation. */
  design: DesignId;
  blocks: Block[];
  envelope: Block[];
  /** One rule shown: its line on the ground and what it trims off the design, as a wireframe. */
  cut: Cut | null;
  cutId: CutId | null;
}

export interface MassingLayer {
  update(scene: MassingScene | null): void;
  destroy(): void;
}

const ENVELOPE_COLOR = '#2f7fd8';
/** Road setbacks red, neighbour setbacks green; the rest orange like the editor's own setbacks. */
export const CUT_COLORS: Record<CutId, string> = {
  road: '#dc2626',
  neighbour: '#16a34a',
  plane: '#f06a1d',
  cap: '#f06a1d',
  user: '#f06a1d',
};
const RULE_LINE_SOURCE = 'rule-line';
const RULE_LINE_LAYER = 'rule-line';
const SHADOW_SOURCE = 'massing-shadow';
const SHADOW_LAYER = 'massing-shadow';
const SHADOW_BELOW = ['building', 'building-3d']; // on the ground, under every building

const EDGE_COLOR = '#0c0f14';
const EDGE_PX = 1.7;
const FLOOR_PX = 0.9;
const ENVELOPE_LINE_EVERY = 5; // outlines of the allowed space, one per this many slices
const SWAP_MS = 420;
const OLD_OPACITY = 0.4;

/**
 * Draws a design's massing and the space the rules allow, in the map's own 3D scene (a three.js
 * custom layer sharing MapLibre's depth buffer, so real buildings hide it and it hides them).
 * The envelope is translucent and doesn't write depth, so the massing inside it stays visible.
 */
export function createMassingLayer(map: MapLibreMap): MassingLayer {
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const group = new THREE.Group(); // the allowed space and rule lines, redrawn on every update
  let building: THREE.Group | null = null;
  let leaving: THREE.Group | null = null;
  scene.add(group);
  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(...SUN);
  scene.add(sun);

  let renderer: THREE.WebGLRenderer | null = null;
  let model = new THREE.Matrix4();
  let visible = false;

  const layer: CustomLayerInterface = {
    id: LAYER_ID,
    type: 'custom',
    renderingMode: '3d',
    onAdd(_map, gl) {
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
    },
    render(_gl, options) {
      if (!renderer || !visible || map.getZoom() < MIN_ZOOM) return;
      camera.projectionMatrix = new THREE.Matrix4().fromArray(options.defaultProjectionData.mainMatrix).multiply(model);
      const canvas = map.getCanvas();
      const ratio = map.getPixelRatio();
      for (const [line, px] of [[materials.edges, EDGE_PX], [materials.floors, FLOOR_PX]] as const) {
        line.resolution.set(canvas.width, canvas.height);
        line.linewidth = px * ratio;
      }
      animate();
      renderer.resetState();
      renderer.render(scene, camera);
    },
    onRemove() {
      renderer?.dispose();
      renderer = null;
    },
  };
  map.addLayer(layer);
  // A setback's line on the ground, drawn by MapLibre so it has a real width; under the massing.
  map.addSource(RULE_LINE_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer(
    {
      id: RULE_LINE_LAYER,
      type: 'line',
      source: RULE_LINE_SOURCE,
      paint: { 'line-color': CUT_COLORS.road, 'line-width': 3, 'line-dasharray': [2, 1.2] },
      layout: { 'line-cap': 'butt' },
    },
    LAYER_ID,
  );
  map.addSource(SHADOW_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer(
    { id: SHADOW_LAYER, type: 'fill', source: SHADOW_SOURCE, paint: { 'fill-color': '#1b2430', 'fill-opacity': 0.26, 'fill-antialias': false } },
    SHADOW_BELOW.find((id) => map.getLayer(id)),
  );
  const setShadow = (origin: LngLat | null, blocks: Block[]) => {
    const frame = origin ? frameAt(origin) : null;
    const coordinates = frame ? groundShadow(blocks).map((p) => p.map((r) => [...r, r[0]].map((v) => toLngLat(frame, v)))) : [];
    (map.getSource(SHADOW_SOURCE) as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: coordinates.length ? [{ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates } }] : [],
    });
  };
  const setRuleLine = (origin: LngLat | null, segments: [Vec, Vec][]) => {
    const frame = origin ? frameAt(origin) : null;
    const source = map.getSource(RULE_LINE_SOURCE) as GeoJSONSource | undefined;
    source?.setData({
      type: 'FeatureCollection',
      features:
        frame && segments.length
          ? [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: segments.map(([a, b]) => [toLngLat(frame, a), toLngLat(frame, b)]) } }]
          : [],
    });
  };

  // Materials are shared and outlive updates; only the geometry is rebuilt.
  const clear = () => {
    for (const child of [...group.children]) {
      group.remove(child);
      (child as THREE.Mesh).geometry?.dispose();
    }
  };

  // Shared materials: one draw call per material once the geometry is merged.
  // DoubleSide: the mercator transform mirrors y, which flips the triangles' winding.
  const materials = {
    rooms: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    edges: new LineMaterial({ color: EDGE_COLOR }),
    floors: new LineMaterial({ color: EDGE_COLOR, transparent: true, opacity: 0.6 }),
    roofShadow: new THREE.MeshBasicMaterial({ color: '#1b2430', transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide }),
    envelope: new THREE.MeshBasicMaterial({ color: ENVELOPE_COLOR, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide }),
    envelopeLines: new THREE.LineBasicMaterial({ color: ENVELOPE_COLOR, transparent: true, opacity: 0.35, depthWrite: false }),
    cutLines: new THREE.LineBasicMaterial({ color: CUT_COLORS.road, transparent: true, opacity: 0.95 }),
  };

  /** The design's rooms, outlines and roof shadows, in local metres. */
  const build = (blocks: Block[]): THREE.Group => {
    const out = new THREE.Group();
    const rooms = blocks.flatMap((b) => b.cells.map((c) => paint(prism([c.rings], b.z0, b.z1), CELL_COLORS[c.kind])));
    if (rooms.length) out.add(new THREE.Mesh(mergeGeometries(rooms), materials.rooms));
    for (const g of rooms) g.dispose();
    const edges: number[] = [];
    const floors: number[] = [];
    for (const b of blocks) {
      ringLines(edges, b.rings, b.z0);
      ringLines(edges, b.rings, b.z1);
      const step = (b.z1 - b.z0) / b.floors;
      for (let k = 1; k < b.floors; k++) ringLines(floors, b.rings, b.z0 + k * step);
      for (const c of b.cells) {
        ringLines(floors, c.rings, b.z1);
        const [outer] = c.rings;
        // Party walls meet the facade at the ends of the room's outside wall: its sharp corners.
        outer.forEach((p, i) => {
          if (isCorner(outer[(i + outer.length - 1) % outer.length], p, outer[(i + 1) % outer.length])) floors.push(p[0], p[1], b.z0, p[0], p[1], b.z1);
        });
      }
    }
    for (const [positions, material] of [[floors, materials.floors], [edges, materials.edges]] as const) {
      if (positions.length) out.add(new LineSegments2(new LineSegmentsGeometry().setPositions(positions), material));
    }
    const shade = roofShadows(blocks).map((s) => flat(s.polygons, s.z + 0.05));
    if (shade.length) out.add(new THREE.Mesh(mergeGeometries(shade), materials.roofShadow));
    return out;
  };

  const drop = (g: THREE.Group | null) => {
    if (!g) return;
    scene.remove(g);
    for (const child of g.children) (child as THREE.Mesh).geometry.dispose();
  };

  // Swapping designs: the new building rises to its height while the old one fades where it stood.
  let swapStart = 0;
  let riseFrom = 0;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const ghost = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, depthWrite: false });
  const endSwap = () => {
    swapStart = 0;
    drop(leaving);
    leaving = null;
    building?.scale.set(1, 1, 1);
  };
  const animate = () => {
    if (!swapStart) return;
    const t = Math.min(1, (performance.now() - swapStart) / SWAP_MS);
    if (t === 1) return endSwap();
    const eased = 1 - (1 - t) ** 3;
    building?.scale.set(1, 1, riseFrom + (1 - riseFrom) * eased);
    ghost.opacity = OLD_OPACITY * (1 - eased);
    map.triggerRepaint();
  };

  let shown: { blocks: Block[]; design: DesignId; heightM: number } | null = null;
  /** Rebuilds the building only when the design itself changed, not for a hovered rule. */
  const setBuilding = (next: MassingScene | null) => {
    if (next?.blocks === shown?.blocks) return;
    const before = shown;
    const heightM = next?.blocks.at(-1)?.z1 ?? 0;
    shown = next && next.blocks.length ? { blocks: next.blocks, design: next.design, heightM } : null;
    setShadow(shown && next ? next.origin : null, next?.blocks ?? []);
    const swap = !!shown && before?.design !== shown.design && !reducedMotion.matches;
    const old = building;
    building = shown ? build(shown.blocks) : null;
    if (building) scene.add(building);
    // An edit during a swap lets the swap finish with the new shape.
    if (!swap) {
      drop(old);
      if (!shown) endSwap();
      return;
    }
    endSwap();
    if (old) {
      for (const child of [...old.children]) {
        if ((child as THREE.Mesh).material === materials.rooms) (child as THREE.Mesh).material = ghost;
        else {
          old.remove(child);
          (child as THREE.Mesh).geometry.dispose();
        }
      }
      old.renderOrder = 3;
      leaving = old;
    }
    riseFrom = before ? Math.min(1, before.heightM / heightM) * 0.6 : 0.05;
    swapStart = performance.now();
  };

  return {
    update(next) {
      clear();
      setBuilding(next);
      visible = !!next && (next.blocks.length > 0 || next.envelope.length > 0 || !!next.cut?.blocks.length);
      if (next?.cutId) {
        materials.cutLines.color.set(CUT_COLORS[next.cutId]);
        map.setPaintProperty(RULE_LINE_LAYER, 'line-color', CUT_COLORS[next.cutId]);
      }
      setRuleLine(next?.origin ?? null, next?.cut?.line ?? []);
      if (next) {
        const mc = MercatorCoordinate.fromLngLat(next.origin, 0);
        const s = mc.meterInMercatorCoordinateUnits();
        // Local metres (x east, y north, z up) to mercator (y grows southwards).
        model = new THREE.Matrix4().makeTranslation(mc.x, mc.y, mc.z).scale(new THREE.Vector3(s, -s, s));
        if (next.envelope.length) {
          const walls: number[] = [];
          const outlines: number[] = [];
          const top = next.envelope[next.envelope.length - 1];
          next.envelope.forEach((b, i) => {
            envelopeWalls(walls, b);
            if (b === top || i % ENVELOPE_LINE_EVERY === 0) ringLines(outlines, b.rings, b.z1);
          });
          const cap = prism(top.rings.map((r) => [r]), top.z1, top.z1 + 0.01);
          const mesh = new THREE.Mesh(mergeGeometries([lineGeometry(walls), cap.deleteAttribute('normal').deleteAttribute('uv')]), materials.envelope);
          mesh.renderOrder = 1;
          group.add(mesh);
          const lines = new THREE.LineSegments(lineGeometry(outlines), materials.envelopeLines);
          lines.renderOrder = 2;
          group.add(lines);
        }
        if (next.cut?.blocks.length) {
          // Wireframe of what the rule trims off: each floor's outline, and the vertical edges.
          const lines: number[] = [];
          for (const b of next.cut.blocks) {
            const rings = b.polygons.flat();
            const step = b.floors ? (b.z1 - b.z0) / b.floors : 0;
            for (let k = 0; k <= b.floors; k++) ringLines(lines, rings, b.z0 + k * step);
            if (b.z1 > b.z0) for (const r of rings) for (const [x, y] of r) lines.push(x, y, b.z0, x, y, b.z1);
          }
          group.add(new THREE.LineSegments(lineGeometry(lines), materials.cutLines));
        }
      }
      map.triggerRepaint();
    },
    destroy() {
      clear();
      endSwap();
      drop(building);
      ghost.dispose();
      for (const m of Object.values(materials)) m.dispose();
      if (map.getLayer(SHADOW_LAYER)) map.removeLayer(SHADOW_LAYER);
      if (map.getSource(SHADOW_SOURCE)) map.removeSource(SHADOW_SOURCE);
      if (map.getLayer(LAYER_ID)) map.removeLayer(LAYER_ID);
      if (map.getLayer(RULE_LINE_LAYER)) map.removeLayer(RULE_LINE_LAYER);
      if (map.getSource(RULE_LINE_SOURCE)) map.removeSource(RULE_LINE_SOURCE);
    },
  };
}

const shapeOf = ([outer, ...holes]: Vec[][]) => {
  const points = (r: Vec[]) => r.map(([x, y]) => new THREE.Vector2(x, y));
  const shape = new THREE.Shape(points(outer));
  shape.holes = holes.map((h) => new THREE.Path(points(h)));
  return shape;
};

/** Upright shapes from z0 to z1; each polygon is an outer ring, then its holes. */
function prism(polygons: Vec[][][], z0: number, z1: number): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(polygons.map(shapeOf), { depth: z1 - z0, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, z0);
  return g;
}

function flat(polygons: Vec[][][], z: number): THREE.BufferGeometry {
  return new THREE.ShapeGeometry(polygons.map(shapeOf)).translate(0, 0, z);
}

function paint(g: THREE.BufferGeometry, color: string): THREE.BufferGeometry {
  const { r, g: green, b } = new THREE.Color(color);
  const count = g.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colors.set([r, green, b], i * 3);
  return g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/** Whether an outline turns sharply at `p`, rather than following a curve. */
function isCorner(a: Vec, p: Vec, b: Vec): boolean {
  const [ux, uy, vx, vy] = [p[0] - a[0], p[1] - a[1], b[0] - p[0], b[1] - p[1]];
  return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) > Math.PI / 5;
}

function lineGeometry(positions: number[]): THREE.BufferGeometry {
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
}

/** Appends each ring's outline at height z, as line-segment pairs. */
function ringLines(out: number[], rings: Vec[][], z: number) {
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      out.push(a[0], a[1], z, b[0], b[1], z);
    }
  }
}

/**
 * Appends a block's side walls as triangles: no horizontal faces, so the stacked slices of the
 * envelope read as one translucent volume rather than a pile of plates.
 */
function envelopeWalls(out: number[], b: Block) {
  for (const ring of b.rings) {
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i];
      const [bx, by] = ring[(i + 1) % ring.length];
      out.push(ax, ay, b.z0, bx, by, b.z0, bx, by, b.z1, ax, ay, b.z0, bx, by, b.z1, ax, ay, b.z1);
    }
  }
}
