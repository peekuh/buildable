import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type CustomLayerInterface, type GeoJSONSource, type Map as MapLibreMap, MercatorCoordinate } from 'maplibre-gl';
import type { LngLat } from '../editor';
import { type Vec, frameAt, toLngLat } from '../editor/geometry';
import type { BuildingTypeId } from '../rules/data';
import type { Block, BlockUse, Cut, CutId, DesignId } from '../rules/engine';
import type { FormId } from '../rules/forms';
import type { Point3, Ray } from '../editor/ray';
import { flat, paint, prism } from './geometry';
import { CELL_COLORS } from './palette';
import { SUN, groundShadow, roofShadows } from './shadow';
import { buildSolid } from '../studio/mesh';
import { FLOOR_M, type Solid } from '../studio/model';
import type { Pose } from '../studio/own';

const LAYER_ID = 'massing-3d';
const MIN_ZOOM = 13; // below this the massing is a speck, and globe view needs another projection

export type Look = 'shape' | 'rooms';

export interface MassingScene {
  origin: LngLat;
  /** Which building this is: changing any of these swaps it with an animation. */
  design: DesignId;
  form: FormId;
  type: BuildingTypeId;
  /** As plain volumes, or as its rooms coloured by use. */
  look: Look;
  blocks: Block[];
  /** Set for a building from the Studio: it is drawn from its own parts, where it stands now. */
  own: (Pose & { key: string; solids: Solid[] }) | null;
  envelope: Block[];
  /** One rule shown: its line on the ground and what it trims off the design, as a wireframe. */
  cut: Cut | null;
  cutId: CutId | null;
}

/** Parts of the building to light up: upright walls by their corners, and roofs. */
export interface Highlight {
  walls: [Point3, Point3, Point3, Point3][];
  roofs: { ring: Vec[]; z: number }[];
}

export interface MassingLayer {
  update(scene: MassingScene | null): void;
  highlight(parts: Highlight | null): void;
  /** What is under a point on the map's canvas, as a line through the scene in local metres. */
  ray(x: number, y: number): Ray | null;
  /** Where a local point shows on the map's canvas; null when it is behind the camera. */
  project(p: Point3): { x: number; y: number } | null;
  /** The spot on the building under a point on the canvas, in local metres. */
  hit(x: number, y: number): Point3 | null;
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
/** Plain volumes, told apart by what they hold. */
const USE_COLORS: Record<BlockUse, string> = { ground: '#e3d9c6', parking: '#c9ccd0', use: '#f6f5f2' };
const GHOST_COLOR = '#dcd8d0';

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
  let toScreen: THREE.Matrix4 | null = null; // local metres to clip space, as last drawn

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
      toScreen = camera.projectionMatrix = new THREE.Matrix4().fromArray(options.defaultProjectionData.mainMatrix).multiply(model);
      const canvas = map.getCanvas();
      const ratio = map.getPixelRatio();
      for (const [line, px] of [[materials.edges, EDGE_PX], [materials.floors, FLOOR_PX], [materials.outline, FLOOR_PX]] as const) {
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
    solid: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    outline: new LineMaterial({ color: '#8b9096', transparent: true, opacity: 0.6 }),
    rooms: new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    edges: new LineMaterial({ color: EDGE_COLOR }),
    floors: new LineMaterial({ color: EDGE_COLOR, transparent: true, opacity: 0.6 }),
    roofShadow: new THREE.MeshBasicMaterial({ color: '#1b2430', transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide }),
    lit: new THREE.MeshBasicMaterial({ color: '#19b27b', transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    envelope: new THREE.MeshBasicMaterial({ color: ENVELOPE_COLOR, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide }),
    envelopeLines: new THREE.LineBasicMaterial({ color: ENVELOPE_COLOR, transparent: true, opacity: 0.35, depthWrite: false }),
    cutLines: new THREE.LineBasicMaterial({ color: CUT_COLORS.road, transparent: true, opacity: 0.95 }),
  };

  /** The design's rooms, outlines and roof shadows, in local metres. */
  const buildRooms = (blocks: Block[]): THREE.Group => {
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

  /** The design as plain volumes with a line at every floor. */
  const buildShape = (blocks: Block[]): THREE.Group => {
    const out = new THREE.Group();
    const volumes = blocks.map((b) => paint(prism(b.rings.map((r) => [r]), b.z0, b.z1), USE_COLORS[b.use]));
    out.add(new THREE.Mesh(mergeGeometries(volumes), materials.solid));
    for (const g of volumes) g.dispose();
    const edges: number[] = [];
    const floors: number[] = [];
    blocks.forEach((b, i) => {
      const step = (b.z1 - b.z0) / b.floors;
      for (let k = 1; k < b.floors; k++) ringLines(floors, b.rings, b.z0 + k * step);
      ringLines(b.z0 === 0 ? edges : floors, b.rings, b.z0);
      // A level where nothing steps in is one more floor line, not an edge.
      ringLines(blocks[i + 1]?.areaM2 === b.areaM2 ? floors : edges, b.rings, b.z1);
      for (const r of b.rings) {
        r.forEach((p, k) => {
          if (isCorner(r[(k + r.length - 1) % r.length], p, r[(k + 1) % r.length])) edges.push(p[0], p[1], b.z0, p[0], p[1], b.z1);
        });
      }
    });
    if (floors.length) out.add(new LineSegments2(new LineSegmentsGeometry().setPositions(floors), materials.outline));
    out.add(new LineSegments2(new LineSegmentsGeometry().setPositions(edges), materials.edges));
    const shade = roofShadows(blocks).map((s) => flat(s.polygons, s.z + 0.05));
    if (shade.length) out.add(new THREE.Mesh(mergeGeometries(shade), materials.roofShadow));
    return out;
  };

  /** A Studio building as it looks there, around its own anchor. */
  const buildOwn = (solids: Solid[]): THREE.Group => {
    const out = new THREE.Group();
    const bodies: THREE.BufferGeometry[] = [];
    const [edges, floors]: number[][] = [[], []];
    const at = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const add = (to: number[], from: number[]) => {
      for (let i = 0; i < from.length; i += 3) {
        p.set(from[i], from[i + 1], from[i + 2]).applyMatrix4(at);
        to.push(p.x, p.y, p.z);
      }
    };
    for (const s of solids) {
      at.makeRotationZ((s.turn * Math.PI) / 180).setPosition(s.x, s.y, s.z);
      const mesh = buildSolid(s);
      bodies.push(paint(mesh.body.applyMatrix4(at), USE_COLORS.use));
      // Edges of single floors are as fine as floor lines, or a tower of them turns black.
      add(s.height < 2 * FLOOR_M ? floors : edges, mesh.edges);
      add(floors, mesh.floors);
    }
    out.add(new THREE.Mesh(mergeGeometries(bodies), materials.solid));
    for (const g of bodies) g.dispose();
    for (const [positions, material] of [[floors, materials.floors], [edges, materials.edges]] as const) {
      if (positions.length) out.add(new LineSegments2(new LineSegmentsGeometry().setPositions(positions), material));
    }
    return out;
  };

  /** Plain volumes: what stays of a building while it leaves. */
  const silhouette = (blocks: Block[]): THREE.Group => {
    const volumes = blocks.map((b) => paint(prism(b.rings.map((r) => [r]), b.z0, b.z1), GHOST_COLOR));
    const out = new THREE.Group();
    out.add(new THREE.Mesh(mergeGeometries(volumes), ghost));
    for (const g of volumes) g.dispose();
    out.renderOrder = 3;
    return out;
  };

  const drop = (g: THREE.Group | null) => {
    if (!g) return;
    scene.remove(g);
    g.traverse((child) => {
      (child as THREE.Mesh).geometry?.dispose();
      if (child instanceof THREE.InstancedMesh) child.dispose();
    });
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

  let lit: THREE.Mesh | null = null;
  let shown: { blocks: Block[]; name: string; look: Look; heightM: number; own: string | null } | null = null;
  let shadowed: Block[] | null = null;
  const caster = new THREE.Raycaster();
  /** Rebuilds the building only when the design itself changed, not for a hovered rule. */
  const setBuilding = (next: MassingScene | null) => {
    // Its own building is drawn once and then only moved; its rooms come posed with the figures.
    const own = next?.own && next.look === 'shape' && next.blocks.length ? next.own : null;
    if ((next?.blocks ?? null) !== shadowed) {
      shadowed = next?.blocks ?? null;
      setShadow(next && next.blocks.length ? next.origin : null, shadowed ?? []);
    }
    if (own && shown?.own === own.key) {
      building?.position.set(own.x, own.y, 0);
      building?.rotation.set(0, 0, (own.turn * Math.PI) / 180);
      shown.blocks = next!.blocks;
      return;
    }
    if (next?.blocks === shown?.blocks && next?.look === shown?.look) return;
    const before = shown;
    const heightM = next?.blocks.at(-1)?.z1 ?? 0;
    shown = next && next.blocks.length ? { blocks: next.blocks, name: `${next.design} ${next.form} ${next.type}`, look: next.look, heightM, own: own?.key ?? null } : null;
    const swap = !!shown && before?.name !== shown.name && !reducedMotion.matches;
    const old = building;
    building = own ? buildOwn(own.solids) : shown && next ? (next.look === 'rooms' && shown.blocks.every((b) => !b.floors || b.cells.length) ? buildRooms(shown.blocks) : buildShape(shown.blocks)) : null;
    if (building) scene.add(building);
    if (own) {
      building?.position.set(own.x, own.y, 0);
      building?.rotation.set(0, 0, (own.turn * Math.PI) / 180);
    }
    // An edit during a swap lets the swap finish with the new shape.
    if (!swap) {
      drop(old);
      if (!shown) endSwap();
      return;
    }
    endSwap();
    drop(old);
    if (before) {
      leaving = silhouette(before.blocks);
      scene.add(leaving);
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
    highlight(parts) {
      if (lit) {
        scene.remove(lit);
        lit.geometry.dispose();
        lit = null;
      }
      if (parts && (parts.walls.length || parts.roofs.length)) {
        const walls = parts.walls.flatMap(([a, b, c, d]) => [...a, ...b, ...c, ...a, ...c, ...d]);
        const shapes = parts.roofs.map((r) => flat([[r.ring]], r.z).toNonIndexed().deleteAttribute('normal').deleteAttribute('uv'));
        if (walls.length) shapes.push(lineGeometry(walls));
        lit = new THREE.Mesh(mergeGeometries(shapes), materials.lit);
        for (const g of shapes) g.dispose();
        lit.renderOrder = 4;
        scene.add(lit);
      }
      map.triggerRepaint();
    },
    ray(x, y) {
      if (!toScreen || !visible) return null;
      const { clientWidth: w, clientHeight: h } = map.getCanvas();
      const back = toScreen.clone().invert();
      const at = (z: number) => new THREE.Vector3((2 * x) / w - 1, 1 - (2 * y) / h, z).applyMatrix4(back).toArray() as Point3;
      return { from: at(-1), to: at(1) };
    },
    hit(x, y) {
      const ray = building && this.ray(x, y);
      if (!ray) return null;
      const from = new THREE.Vector3(...ray.from);
      caster.set(from, new THREE.Vector3(...ray.to).sub(from).normalize());
      building!.updateMatrixWorld();
      const meshes = building!.children.filter((c) => c instanceof THREE.Mesh && !(c instanceof LineSegments2));
      return (caster.intersectObjects(meshes, false)[0]?.point.toArray() as Point3 | undefined) ?? null;
    },
    project(p) {
      if (!toScreen) return null;
      const v = new THREE.Vector4(p[0], p[1], p[2], 1).applyMatrix4(toScreen);
      if (v.w <= 0) return null;
      const { clientWidth: w, clientHeight: h } = map.getCanvas();
      return { x: ((v.x / v.w + 1) / 2) * w, y: ((1 - v.y / v.w) / 2) * h };
    },
    destroy() {
      if (lit) lit.geometry.dispose();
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
