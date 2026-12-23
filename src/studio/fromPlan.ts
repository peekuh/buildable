import type { Vec } from '../editor/geometry';
import type { BuildingType } from '../rules/data';
import { type Plan, levelZ } from '../rules/plan';
import { type Solid, fromOutline } from './model';

/** A design from the map as Studio parts, moved by `by`: one per block, grouped into one building. */
export const planSolids = (plan: Plan, t: BuildingType, by: Vec): Solid[] =>
  plan.blocks.map((b, i) => {
    const z = levelZ(b.from, plan.parking, t);
    const ring = b.ring.map(([x, y]): Vec => [x + by[0], y + by[1]]);
    return { ...fromOutline(i + 1, ring, z, levelZ(b.from + b.floors, plan.parking, t) - z), group: plan.blocks.length > 1 ? 1 : undefined };
  });
