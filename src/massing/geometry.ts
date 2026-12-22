import * as THREE from 'three';
import type { Vec } from '../editor/geometry';

const shapeOf = ([outer, ...holes]: Vec[][]) => {
  const points = (r: Vec[]) => r.map(([x, y]) => new THREE.Vector2(x, y));
  const shape = new THREE.Shape(points(outer));
  shape.holes = holes.map((h) => new THREE.Path(points(h)));
  return shape;
};

/** Upright shapes from z0 to z1; each polygon is an outer ring, then its holes. */
export function prism(polygons: Vec[][][], z0: number, z1: number): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(polygons.map(shapeOf), { depth: z1 - z0, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, z0);
  return g;
}

/** Level shapes at height z. */
export function flat(polygons: Vec[][][], z: number): THREE.BufferGeometry {
  return new THREE.ShapeGeometry(polygons.map(shapeOf)).translate(0, 0, z);
}

/** Gives every vertex one colour, so shapes of many colours merge into one draw. */
export function paint(g: THREE.BufferGeometry, color: string): THREE.BufferGeometry {
  const { r, g: green, b } = new THREE.Color(color);
  const count = g.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colors.set([r, green, b], i * 3);
  return g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}
