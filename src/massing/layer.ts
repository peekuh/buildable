import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type CustomLayerInterface, type Map as MapLibreMap, MercatorCoordinate } from 'maplibre-gl';
import type { LngLat } from '../editor';
import type { Vec } from '../editor/geometry';
import type { Block, BlockUse, CutBlock } from '../rules/engine';

const LAYER_ID = 'massing-3d';
const MIN_ZOOM = 13; // below this the massing is a speck, and globe view needs another projection

export interface MassingScene {
  origin: LngLat;
  blocks: Block[];
  envelope: Block[];
  /** The part of the space one rule removes, highlighted. */
  cut: CutBlock[];
  useColor: string;
}

export interface MassingLayer {
  update(scene: MassingScene | null): void;
  destroy(): void;
}

const COLORS: Record<Exclude<BlockUse, 'use'>, string> = {
  ground: '#cfe3ea',
  parking: '#9aa3ad',
};
const ENVELOPE_COLOR = '#2f7fd8';
const CUT_COLOR = '#f06a1d';

/**
 * Draws a design's massing and the space the rules allow, in the map's own 3D scene (a three.js
 * custom layer sharing MapLibre's depth buffer, so real buildings hide it and it hides them).
 * The envelope is translucent and doesn't write depth, so the massing inside it stays visible.
 */
export function createMassingLayer(map: MapLibreMap): MassingLayer {
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const group = new THREE.Group();
  scene.add(group);
  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-0.6, -0.9, 1.4);
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xffffff, 0.5);
  fill.position.set(0.7, 0.5, 0.6);
  scene.add(fill);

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
      renderer.resetState();
      renderer.render(scene, camera);
    },
    onRemove() {
      renderer?.dispose();
      renderer = null;
    },
  };
  map.addLayer(layer);

  // Materials are shared and outlive updates; only the geometry is rebuilt.
  const clear = () => {
    for (const child of [...group.children]) {
      group.remove(child);
      (child as THREE.Mesh).geometry?.dispose();
    }
  };

  // Shared materials: one draw call per material once the geometry is merged.
  // DoubleSide: the mercator transform mirrors y, which flips the triangles' winding.
  const solid = (color: string) => new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const materials = {
    ground: solid(COLORS.ground),
    parking: solid(COLORS.parking),
    use: solid('#ffffff'),
    floorLines: new THREE.LineBasicMaterial({ color: '#1f2937', transparent: true, opacity: 0.35 }),
    envelope: new THREE.MeshBasicMaterial({ color: ENVELOPE_COLOR, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }),
    envelopeLines: new THREE.LineBasicMaterial({ color: ENVELOPE_COLOR, transparent: true, opacity: 0.4, depthWrite: false }),
    cut: new THREE.MeshBasicMaterial({ color: CUT_COLOR, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide }),
    cutLines: new THREE.LineBasicMaterial({ color: CUT_COLOR, transparent: true, opacity: 0.9, depthWrite: false }),
  };

  return {
    update(next) {
      clear();
      visible = !!next && (next.blocks.length > 0 || next.envelope.length > 0 || next.cut.length > 0);
      if (next) {
        const mc = MercatorCoordinate.fromLngLat(next.origin, 0);
        const s = mc.meterInMercatorCoordinateUnits();
        // Local metres (x east, y north, z up) to mercator (y grows southwards).
        model = new THREE.Matrix4().makeTranslation(mc.x, mc.y, mc.z).scale(new THREE.Vector3(s, -s, s));
        materials.use.color.set(next.useColor);
        for (const use of ['ground', 'parking', 'use'] as const) {
          const blocks = next.blocks.filter((b) => b.use === use);
          if (blocks.length) group.add(new THREE.Mesh(mergeGeometries(blocks.map((b) => prism(b.rings, b.z0, b.z1))), materials[use]));
        }
        const floorLines: number[] = [];
        for (const b of next.blocks) {
          const step = (b.z1 - b.z0) / b.floors;
          for (let k = 0; k <= b.floors; k++) ringLines(floorLines, b.rings, b.z0 + k * step);
        }
        if (floorLines.length) group.add(new THREE.LineSegments(lineGeometry(floorLines), materials.floorLines));
        if (next.envelope.length) {
          const walls: number[] = [];
          const outlines: number[] = [];
          for (const b of next.envelope) {
            envelopeWalls(walls, b);
            ringLines(outlines, b.rings, b.z1);
          }
          const top = next.envelope[next.envelope.length - 1];
          const cap = prism(top.rings, top.z1, top.z1 + 0.01);
          const mesh = new THREE.Mesh(mergeGeometries([lineGeometry(walls), cap.deleteAttribute('normal').deleteAttribute('uv')]), materials.envelope);
          mesh.renderOrder = 1;
          group.add(mesh);
          const lines = new THREE.LineSegments(lineGeometry(outlines), materials.envelopeLines);
          lines.renderOrder = 2;
          group.add(lines);
        }
        if (next.cut.length) {
          const mesh = new THREE.Mesh(mergeGeometries(next.cut.map((b) => polygonPrism(b.polygons, b.z0, b.z1))), materials.cut);
          mesh.renderOrder = 3;
          group.add(mesh);
          const outlines: number[] = [];
          for (const b of next.cut) {
            const rings = b.polygons.flat();
            ringLines(outlines, rings, b.z0);
            ringLines(outlines, rings, b.z1);
          }
          const lines = new THREE.LineSegments(lineGeometry(outlines), materials.cutLines);
          lines.renderOrder = 4;
          group.add(lines);
        }
      }
      map.triggerRepaint();
    },
    destroy() {
      clear();
      for (const m of Object.values(materials)) m.dispose();
      if (map.getLayer(LAYER_ID)) map.removeLayer(LAYER_ID);
    },
  };
}

function prism(rings: Vec[][], z0: number, z1: number): THREE.BufferGeometry {
  const shapes = rings.map((ring) => new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x, y))));
  const g = new THREE.ExtrudeGeometry(shapes, { depth: z1 - z0, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, z0);
  return g;
}

/** Like `prism`, for polygons with holes (outer ring first). */
function polygonPrism(polygons: Vec[][][], z0: number, z1: number): THREE.BufferGeometry {
  const shapes = polygons.map(([outer, ...holes]) => {
    const shape = new THREE.Shape(outer.map(([x, y]) => new THREE.Vector2(x, y)));
    shape.holes = holes.map((h) => new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
    return shape;
  });
  const g = new THREE.ExtrudeGeometry(shapes, { depth: z1 - z0, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, z0);
  return g;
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
