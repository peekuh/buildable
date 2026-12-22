import { FillRule, intersectD, unionD, type PathD } from 'clipper2-ts';
import type { Vec } from '../editor/geometry';
import { ringArea } from '../editor/setback';
import type { Block } from '../rules/engine';
import { ringsDifference, sweep } from '../rules/slice';

/** Where the sun stands, as a direction to it: one fixed light for the whole scene, not a sun study. */
export const SUN: [number, number, number] = [-0.5, -0.75, 1.4];
/** How far a shadow moves along the ground per metre of height. */
const CAST: Vec = [-SUN[0] / SUN[2], -SUN[1] / SUN[2]];
const PRECISION = 2;

export interface Caster {
  rings: Vec[][];
  z0: number;
  z1: number;
}

/** The shadow of upright shapes on the level `z`, as outer rings and holes in one flat list. */
function shadowAt(casters: Caster[], z: number): PathD[] {
  const parts: PathD[] = [];
  for (const c of casters) {
    if (c.z1 <= z) continue;
    const from = Math.max(0, c.z0 - z);
    const rise = c.z1 - Math.max(z, c.z0);
    for (const ring of c.rings) {
      const base = ring.map(([x, y]): Vec => [x + CAST[0] * from, y + CAST[1] * from]);
      parts.push(...sweep(base, [CAST[0] * rise, CAST[1] * rise]));
    }
  }
  return unionD(parts, FillRule.NonZero, PRECISION);
}

const toRings = (paths: PathD[]): Vec[][] => paths.map((p) => p.map((q): Vec => [q.x, q.y]));

/** The shadow on the ground, as polygons (outer ring, then holes). */
export function groundShadow(casters: Caster[]): Vec[][][] {
  // A union's holes come back as separate clockwise rings; subtracting them sorts them out.
  const rings = toRings(shadowAt(casters, 0));
  return ringsDifference(
    rings.filter((r) => ringArea(r) > 0),
    rings.filter((r) => ringArea(r) < 0),
  );
}

/** The shadows a design's upper parts throw on its own roofs and terraces. */
export function roofShadows(blocks: Block[]): { z: number; polygons: Vec[][][] }[] {
  return blocks.slice(0, -1).flatMap((b, i) => {
    const above = blocks[i + 1];
    const open = ringsDifference(b.rings, above.rings).flat();
    if (!open.length) return [];
    const toPaths = (rings: Vec[][]): PathD[] => rings.map((r) => r.map(([x, y]) => ({ x, y })));
    const lit = intersectD(shadowAt(blocks.slice(i + 1), b.z1), toPaths(open), FillRule.NonZero, PRECISION);
    const rings = toRings(lit);
    const polygons = ringsDifference(
      rings.filter((r) => ringArea(r) > 0),
      rings.filter((r) => ringArea(r) < 0),
    );
    return polygons.length ? [{ z: b.z1, polygons }] : [];
  });
}
