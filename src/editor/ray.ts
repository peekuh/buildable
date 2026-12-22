import type { Vec } from './geometry';

export type Point3 = [number, number, number];

/** The line of sight through a point on the screen. */
export interface Ray {
  from: Point3;
  to: Point3;
}

/** How far along a line through `at` a line of sight passes closest to it, in metres. */
export function alongLine(ray: Ray, at: Point3, dir: Point3): number {
  const r = [0, 1, 2].map((i) => ray.to[i] - ray.from[i]);
  const w = [0, 1, 2].map((i) => at[i] - ray.from[i]);
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [rr, rd, dd, rw, dw] = [dot(r, r), dot(r, dir), dot(dir, dir), dot(r, w), dot(dir, w)];
  const flat = rr * dd - rd * rd;
  return flat < 1e-9 * rr ? 0 : (rd * rw - rr * dw) / flat;
}

/** Where a line of sight meets the level plane at height `z`; null when it looks away from it. */
export function onLevel(ray: Ray, z: number): Vec | null {
  const down = ray.to[2] - ray.from[2];
  if (Math.abs(down) < 1e-9) return null;
  const k = (z - ray.from[2]) / down;
  return k > 0 ? [ray.from[0] + (ray.to[0] - ray.from[0]) * k, ray.from[1] + (ray.to[1] - ray.from[1]) * k] : null;
}
