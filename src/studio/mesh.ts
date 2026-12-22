import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FLOOR_M, ROOF, type Solid, UNDERSIDE, outlineOf } from './model';

export interface SolidMesh {
  body: THREE.BufferGeometry;
  /** The side each triangle belongs to. */
  parts: Int16Array;
  /** Line segments: the solid's edges, and one line per floor. */
  edges: number[];
  floors: number[];
}

const CREASE = 0.5; // walls that meet flatter than this, in radians, are shaded as one curve

/** A solid's surface and lines around its own middle; where it stands and how it is turned come from its place in the scene. */
export function buildSolid(s: Solid): SolidMesh {
  const { ring, side, sharp } = outlineOf(s);
  const n = ring.length;
  const [low, high] = [0, s.height].map((z) => ring.map(([x, y]) => [x, y, z]));
  const positions: number[] = [];
  const parts: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    positions.push(...low[i], ...low[j], ...high[j], ...low[i], ...high[j], ...high[i]);
    parts.push(side[i], side[i]);
  }
  const cap = THREE.ShapeUtils.triangulateShape(ring.map(([x, y]) => new THREE.Vector2(x, y)), []);
  for (const [a, b, c] of cap) {
    positions.push(...high[a], ...high[b], ...high[c]);
    parts.push(ROOF);
  }
  for (const [a, b, c] of cap) {
    positions.push(...low[a], ...low[c], ...low[b]);
    parts.push(UNDERSIDE);
  }
  const loop = (out: number[], row: number[][]) => row.forEach((p, i) => out.push(...p, ...row[(i + 1) % n]));
  const edges: number[] = [];
  loop(edges, low);
  loop(edges, high);
  for (const i of sharp) edges.push(...low[i], ...high[i]);
  const floors: number[] = [];
  for (let z = FLOOR_M; z < s.height - 0.2; z += FLOOR_M) loop(floors, ring.map(([x, y]) => [x, y, z]));
  const flat = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return { body: toCreasedNormals(flat, CREASE), parts: Int16Array.from(parts), edges, floors };
}

/** The triangles of one side alone, to light it up. */
export function partOf(mesh: SolidMesh, side: number): THREE.BufferGeometry {
  const from = mesh.body.getAttribute('position').array;
  const out: number[] = [];
  mesh.parts.forEach((p, i) => {
    if (p === side) for (let k = 0; k < 9; k++) out.push(from[i * 9 + k]);
  });
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
}
