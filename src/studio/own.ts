import type { LngLat } from '../editor/contract';
import type { Vec } from '../editor/geometry';
import { ringArea } from '../editor/setback';
import type { BlockUse } from '../rules/engine';
import { join, overlap } from '../rules/plan';
import { FLOOR_M, type Solid, bounds, boxAround, boxOf, outlineOf, placed, shift } from './model';

/** A building made in the Studio, standing on the map. */
export interface Own {
  /** Changes when the building does; moving or turning it keeps the key. */
  key: string;
  /** Its parts around `anchor`, the lowest at 0. They keep the numbers they have in the Studio. */
  solids: Solid[];
  /** The Studio spot that stands at `at`. */
  anchor: Vec;
  /** Null until there is a plot to stand on. */
  at: LngLat | null;
  /** Degrees, about `anchor`. */
  turn: number;
  /** Floors above the ground floor that hold parking. */
  parking: number;
}

/** Where a building stands in the plot's local metres. */
export interface Pose {
  x: number;
  y: number;
  turn: number;
}

/** A run of floors with the same outline. A piece too thin to hold a floor has none. */
export interface Section {
  z0: number;
  z1: number;
  rings: Vec[][];
  areaM2: number;
  floors: number;
  use: BlockUse;
}

const SAME_LEVEL_M = 0.06;
const TOUCH_M = 0.1;

export const pose = (p: Pose, [x, y]: Vec): Vec => {
  const a = (p.turn * Math.PI) / 180;
  return [p.x + x * Math.cos(a) - y * Math.sin(a), p.y + x * Math.sin(a) + y * Math.cos(a)];
};

const outline = (s: Solid): Vec[] => outlineOf(s).ring.map((p) => placed(s, p));
const areaOf = (rings: Vec[][]) => rings.reduce((sum, r) => sum + Math.abs(ringArea(r)), 0);

/** The building cut wherever its outline or use changes, bottom to top, and the ground it covers. */
export function sectionsOf(solids: Solid[], parking: number): { sections: Section[]; coversM2: number } {
  const parts = solids.map((s) => ({ ring: outline(s), z0: s.z, z1: s.z + s.height }));
  const top = Math.max(0, ...parts.map((p) => p.z1));
  const parkingTop = FLOOR_M * (1 + parking);
  const levels: number[] = [];
  for (const z of [0, FLOOR_M, parkingTop, ...parts.flatMap((p) => [p.z0, p.z1])].sort((a, b) => a - b)) {
    if (z >= 0 && z <= top && z - (levels.at(-1) ?? -1) > SAME_LEVEL_M) levels.push(z);
  }
  const sections: Section[] = [];
  let before: string | null = null;
  for (let i = 0; i + 1 < levels.length; i++) {
    const [z0, z1] = [levels[i], levels[i + 1]];
    const here = parts.flatMap((p, k) => (p.z0 <= z0 + SAME_LEVEL_M && p.z1 >= z1 - SAME_LEVEL_M ? [k] : []));
    if (!here.length) {
      before = null;
      continue;
    }
    // A floor belongs to the piece its middle is in.
    const count = (z: number) => Math.ceil(z / FLOOR_M - 0.5 - 1e-6);
    const floors = Math.max(0, count(z1) - count(z0));
    const use: BlockUse = z0 < FLOOR_M - SAME_LEVEL_M ? 'ground' : z0 < parkingTop - SAME_LEVEL_M ? 'parking' : 'use';
    const same: string = `${use} ${here.join()}`;
    const last = sections.at(-1);
    if (last && same === before) {
      last.z1 = z1;
      last.floors += floors;
      continue;
    }
    const rings = join(here.map((k) => parts[k].ring));
    before = same;
    if (rings.length) sections.push({ z0, z1, rings, areaM2: areaOf(rings), floors, use });
  }
  return { sections, coversM2: areaOf(join(parts.map((p) => p.ring))) };
}

/** A thin plate on the ground, such as a plaza: buildings on it are still separate ones. */
const isGround = (s: Solid) => s.group === undefined && s.z < 0.5 && s.height < FLOOR_M / 2;

/** The separate buildings in a scene: parts in a group, or touching, belong together. */
export function buildingsOf(solids: Solid[]): Solid[][] {
  const parts = solids.filter((s) => !isGround(s));
  if (!parts.length) return solids.length ? [solids] : [];
  const boxes = parts.map(boxOf);
  const rings = parts.map(outline);
  const root = parts.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
  const firstOf = new Map<number, number>();
  parts.forEach((s, i) => {
    if (s.group === undefined) return;
    const first = firstOf.get(s.group);
    if (first === undefined) firstOf.set(s.group, i);
    else root[find(i)] = find(first);
  });
  for (let i = 0; i < parts.length; i++) {
    for (let k = i + 1; k < parts.length; k++) {
      if (find(i) === find(k)) continue;
      const [a, b] = [boxes[i], boxes[k]];
      if ([0, 1, 2].some((axis) => a.min[axis] > b.max[axis] + TOUCH_M || b.min[axis] > a.max[axis] + TOUCH_M)) continue;
      if (overlap(rings[i], rings[k])) root[find(k)] = find(i);
    }
  }
  const out = new Map<number, Solid[]>();
  parts.forEach((s, i) => {
    const r = find(i);
    const list = out.get(r);
    if (list) list.push(s);
    else out.set(r, [s]);
  });
  return [...out.values()];
}

export const middleOf = (solids: Solid[]): Vec => {
  const { min, max } = boxAround(solids);
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
};

/** Takes parts out of the Studio to stand on the map, brought down to the ground. */
export function ownFrom(solids: Solid[], where?: Pick<Own, 'anchor' | 'at' | 'turn'>, parking = 0): Own {
  const { anchor, at, turn } = where ?? { anchor: middleOf(solids), at: null, turn: 0 };
  const lowest = Math.min(...solids.map((s) => s.z));
  return { key: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`, solids: shift(solids, [-anchor[0], -anchor[1], -lowest]), anchor, at, turn, parking };
}

/** The turn that lines a building up with a road, by no more than an eighth of a turn. */
export function alongRoad(a: Vec, b: Vec): number {
  const deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  return deg - Math.round(deg / 90) * 90;
}

/** The middle of an outline's box, and whether a spot is inside that box or close to it. */
export const centreOf = (pts: Vec[]): Vec => {
  const { cx, cy } = bounds(pts);
  return [cx, cy];
};
export function near(pts: Vec[], [x, y]: Vec, slackM = 15): boolean {
  const { w, d, cx, cy } = bounds(pts);
  return Math.abs(x - cx) <= w / 2 + slackM && Math.abs(y - cy) <= d / 2 + slackM;
}
