import type { Vec } from '../editor/geometry';
import { FLOOR_M, type Solid, plain, repeat, shapeBase } from './model';
import { skyline } from './skyline';

const F = FLOOR_M;
type Part = Omit<Solid, 'id' | 'group'>;
const box = (w: number, d: number, floors: number, at: Partial<Solid> = {}): Part => ({ base: shapeBase('square', w, d), x: 0, y: 0, z: 0, height: floors * F, ...plain, ...at });

/** One part and its copies, each changed from the last in the same way: what Repeat does. */
const row = (first: Part, copies: number, step: { by?: [number, number, number]; turn?: number; size?: number }): Part[] => {
  const k = step.size ?? 1;
  const out = [{ ...first, id: 0 }];
  for (let i = 0; i < copies; i++) out.push(...repeat([out[i]], { by: step.by ?? [0, 0, first.height], turn: step.turn ?? 0, size: [k, k, 1] }));
  return out;
};

export type StarterId = 'spiral' | 'stepped' | 'taper' | 'stacked' | 'court' | 'twin' | 'skyline';

/** Finished buildings to open, take apart and learn from. Each is made only with what the toolbar offers. */
export const STARTERS: Record<StarterId, { name: string; parts: () => (Part & { group?: number })[] }> = {
  spiral: { name: 'Spiral tower', parts: () => row(box(28, 28, 1, { corner: 5 }), 35, { turn: 5 }) },
  taper: { name: 'Tapered tower', parts: () => row({ ...box(1, 1, 1), base: { kind: 'circle', r: 20 } }, 34, { size: 0.975 }) },
  stepped: { name: 'Stepped bar', parts: () => Array.from({ length: 9 }, (_, i) => box(6, 18, 22 - 2 * i, { x: (i - 4) * 6 })) },
  stacked: { name: 'Turned blocks', parts: () => [box(36, 26, 5), box(32, 24, 6, { z: 5 * F, turn: 12, x: 2 }), box(28, 22, 7, { z: 11 * F, turn: -8, x: -2 }), box(24, 20, 6, { z: 18 * F, turn: 16 })] },
  court: { name: 'Courtyard', parts: () => [{ ...box(1, 1, 7), base: shapeBase('court', 60, 48) }] },
  twin: { name: 'Twin towers', parts: () => [box(78, 40, 4, { corner: 4 }), ...row(box(24, 24, 1, { x: -23, z: 4 * F, corner: 5 }), 29, { turn: 3 }), ...row(box(24, 24, 1, { x: 23, z: 4 * F, corner: 5 }), 23, { turn: -3 })] },
  skyline: { name: 'Skyline', parts: skyline },
};

/** A starter's parts standing around `at`: one group, or the groups it comes with. */
export const place = (id: StarterId, at: Vec, firstId: number, firstGroup: number): Solid[] => {
  const parts = STARTERS[id].parts();
  const own = parts.some((s) => s.group !== undefined);
  return parts.map((s, i) => {
    const group = own ? s.group : parts.length > 1 ? 0 : undefined;
    return { ...s, id: firstId + i, x: s.x + at[0], y: s.y + at[1], group: group === undefined ? undefined : firstGroup + group };
  });
};
