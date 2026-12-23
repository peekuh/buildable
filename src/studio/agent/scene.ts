import type { Vec } from '../../editor/geometry';
import type { Point3 } from '../../editor/ray';
import { ringArea } from '../../editor/setback';
import { overlap, sideOf } from '../../rules/plan';
import { FLOOR_M, type Solid, acrossOf, bounds, boxAround, boxOf, floorAreaOf, floorsOf, outlineOf, placed, sizeOf } from '../model';
import { near } from '../own';
import type { PlotHere } from '../start';

/** A real building next to the plot, on the Studio's grid. */
export interface Neighbour {
  ring: Vec[];
  base: number;
  top: number;
}

/** Everything the agent can know about: what is on the grid, what is picked, and the real place around it. */
export interface Scene {
  solids: Solid[];
  picked: ReadonlySet<number>;
  plot: PlotHere | null;
  around: Neighbour[];
}

const TOUCH_M = 0.1;
const MOST_LISTED = 40;
const FEW = 8;

export const n1 = (v: number): string => String(Math.round(v * 10) / 10 || 0);
export const spot = (x: number, y: number): string => `(${n1(x)}, ${n1(y)})`;
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

const rings = new WeakMap<Solid, { ring: Vec[]; min: Point3; max: Point3 }>();
function shapeOf(s: Solid) {
  let r = rings.get(s);
  if (!r) rings.set(s, (r = { ring: outlineOf(s).ring.map((p) => placed(s, p)), ...boxOf(s) }));
  return r;
}

/** Whether two parts share ground seen from above. */
export function meets(a: Solid, b: Solid): boolean {
  const [p, q] = [shapeOf(a), shapeOf(b)];
  if ([0, 1].some((i) => p.min[i] >= q.max[i] || q.min[i] >= p.max[i])) return false;
  return overlap(p.ring, q.ring) || near(q.ring, [a.x, a.y], 0) || near(p.ring, [b.x, b.y], 0); // overlap() lets slivers go, and masts are that thin
}

export const topOf = (s: Solid): number => s.z + s.height;

const stands = (s: Solid, all: Solid[]): boolean =>
  s.z <= TOUCH_M || all.some((o) => o !== s && o.z < s.z - 0.05 && topOf(o) >= s.z - TOUCH_M && meets(s, o));

/** Parts standing on `s`, and on those, all the way up. */
export function above(s: Solid, all: Solid[]): Set<number> {
  const out = new Set<number>();
  const queue = [s];
  for (let q = queue.pop(); q; q = queue.pop()) {
    for (const o of all) {
      if (o.id === s.id || out.has(o.id) || Math.abs(o.z - topOf(q)) > TOUCH_M || !meets(o, q)) continue;
      out.add(o.id);
      queue.push(o);
    }
  }
  return out;
}

/** "3, 5–9": runs of numbers written short. */
export function ids(list: Iterable<number>): string {
  const sorted = [...new Set(list)].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const id of sorted) {
    const last = runs.at(-1);
    if (last && last[1] === id - 1) last[1] = id;
    else runs.push([id, id]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');
}

/** What looks wrong after a change, so it can be put right: said, never forbidden. */
export function notes(before: Solid[], now: Solid[], touched: ReadonlySet<number>, { plot, around }: Scene): string[] {
  const out: string[] = [];
  const mine = now.filter((s) => touched.has(s.id));
  const say = (list: Solid[], text: string) => list.length && out.push(`${list.length === 1 ? 'Part' : 'Parts'} ${ids(list.map((s) => s.id))} ${text}`);
  say(mine.filter((s) => !stands(s, now)), 'float: nothing is under them.');
  const was = new Map(before.map((s) => [s.id, s]));
  const changed = before.filter((s) => touched.has(s.id) || !now.some((o) => o.id === s.id));
  const leaning = now.filter((s) => !touched.has(s.id) && changed.some((c) => Math.abs(topOf(c) - s.z) <= TOUCH_M));
  say(leaning.filter((s) => !stands(s, now) && stands(was.get(s.id)!, before)), 'lost what they stood on and now float.');
  say(mine.filter((s) => s.z < -TOUCH_M), 'go below the ground.');
  const cut = new Set<number>();
  const into = mine.filter((s) => now.some((o) => {
    const hit = !touched.has(o.id) && o.z < topOf(s) - TOUCH_M && topOf(o) > s.z + TOUCH_M && meets(s, o);
    if (hit) cut.add(o.id);
    return hit;
  }));
  say(into, `cut into ${ids(cut)}. Fine for a core or a mast, otherwise move them apart.`);
  if (plot) {
    const over = mine.map((s) => ({ s, out: shapeOf(s).ring.filter((p) => !near(plot.outline, p, TOUCH_M)).length }));
    say(over.filter((o) => o.out).map((o) => o.s), 'reach outside the plot.');
  }
  const hits = around.filter((b) => mine.some((s) => s.z < b.top && topOf(s) > b.base && overlap(shapeOf(s).ring, b.ring)));
  if (hits.length) out.push(`This runs into ${hits.length === 1 ? 'a real neighbouring building' : `${hits.length} real neighbouring buildings`}.`);
  return out;
}

const kindOf = (s: Solid): string => {
  if (s.base.kind === 'circle') return 'circle';
  const n = s.base.pts.length;
  const { w, d } = bounds(s.base.pts);
  if (n === 4 && Math.abs(Math.abs(ringArea(s.base.pts)) - w * d) < 0.01 * w * d) return 'rectangle';
  return `${n}-sided outline`;
};
const sizeText = (s: Solid): string => (s.base.kind === 'circle' ? `${n1(2 * s.base.r)} across` : `${n1(sizeOf(s.base).w)} × ${n1(sizeOf(s.base).d)}`);

export function partLine(s: Solid): string {
  const more = [s.corner && s.base.kind === 'poly' ? `corners rounded ${n1(s.corner)}` : '', s.turn ? `turned ${n1(s.turn)}°` : ''].filter(Boolean).map((t) => `, ${t}`).join('');
  return `${s.id}: ${kindOf(s)} ${sizeText(s)}, ${n1(s.height)} high (${floorsOf(s)} fl)${more}, middle ${spot(s.x, s.y)}, z ${n1(s.z)} to ${n1(topOf(s))}`;
}

const HEADINGS = ['+x', '+x+y', '+y', '-x+y', '-x', '-x-y', '-y', '+x-y'];
const heading = ([x, y]: Vec): string => HEADINGS[((Math.round(Math.atan2(y, x) / (Math.PI / 4)) % 8) + 8) % 8];

/** A part with every side it can be pulled by. */
export function partDetail(s: Solid): string {
  if (s.base.kind === 'circle') return `${partLine(s)}. One round side: 0.`;
  const { pts } = s.base;
  const sides = pts.map((_, i) => {
    const { a, b, lengthM } = sideOf(pts, i);
    const [p, q] = [placed(s, a), placed(s, b)];
    return `${i} faces ${heading([q[1] - p[1], p[0] - q[0]])}, ${n1(lengthM)} long, ${n1(acrossOf(s, i))} across`;
  });
  return `${partLine(s)}. Sides: ${sides.join('; ')}.`;
}

const range = (values: number[]): string => {
  const [a, b] = [Math.min(...values), Math.max(...values)];
  return b - a < 0.05 ? n1(a) : `${n1(a)} to ${n1(b)}`;
};

const floorsHigh = (z0: number, z1: number): number => Math.round((z1 - z0) / FLOOR_M);

/** How the buildings a change touched stand now, so nobody has to work it out. */
export function result(before: Solid[], now: Solid[], touched: ReadonlySet<number>): string[] {
  const groups = new Set<number>();
  const left = new Set(now.map((s) => s.id));
  for (const s of before) if (s.group !== undefined && !left.has(s.id)) groups.add(s.group);
  for (const s of now) if (s.group !== undefined && touched.has(s.id)) groups.add(s.group);
  return [...groups].slice(0, FEW).flatMap((g) => {
    const parts = now.filter((s) => s.group === g);
    return parts.length ? groupLines(`g${g}`, parts).slice(0, 1) : [];
  });
}

function groupLines(name: string, parts: Solid[]): string[] {
  const { min, max } = boxAround(parts);
  const head = `${name}: ${parts.length} parts (${ids(parts.map((s) => s.id))}), middle ${spot((min[0] + max[0]) / 2, (min[1] + max[1]) / 2)}, spans ${n1(max[0] - min[0])} × ${n1(max[1] - min[1])}, z ${n1(min[2])} to ${n1(max[2])} (${floorsHigh(min[2], max[2])} fl high), floor area ${whole.format(parts.reduce((sum, s) => sum + floorAreaOf(s), 0))} m²`;
  if (parts.length <= FEW) return [head, ...parts.map((s) => `  ${partLine(s)}`)];
  const kinds = [...new Set(parts.map(kindOf))].join(', ');
  const sizes = parts.map((s) => sizeOf(s.base));
  return [
    head,
    `  ${kinds}; width ${range(sizes.map((v) => v.w))}, depth ${range(sizes.map((v) => v.d))}, height ${range(parts.map((s) => s.height))}, turn ${range(parts.map((s) => s.turn))}`,
    `  first ${partLine(parts[0])}`,
    `  last ${partLine(parts.at(-1)!)}`,
  ];
}

/** The scene in words, as short as keeps every part addressable. */
export function describe({ solids, picked, plot, around }: Scene): string {
  const out: string[] = [];
  if (plot) {
    const { w, d, cx, cy } = bounds(plot.outline);
    const corners = plot.outline.length <= 12 ? plot.outline : plot.outline.filter((_, i) => i % Math.ceil(plot.outline.length / 12) === 0);
    const mid = (r: Vec[]): Vec => [(r[0][0] + r.at(-1)![0]) / 2, (r[0][1] + r.at(-1)![1]) / 2];
    out.push(
      `PLOT: ${whole.format(Math.abs(ringArea(plot.outline)))} m², middle ${spot(cx, cy)}, spans ${n1(w)} × ${n1(d)}, outline ${corners.map(([x, y]) => spot(x, y)).join(' ')}.` +
        (plot.roads.length ? ` Road along the side${plot.roads.length > 1 ? 's' : ''} at ${plot.roads.map((r) => `${spot(...mid(r))} facing ${heading([mid(r)[0] - cx, mid(r)[1] - cy])}`).join(' and ')}.` : ''),
    );
    if (around.length) {
      out.push(`REAL BUILDINGS BESIDE THE PLOT (fixed, not editable): ${around.map((b) => {
        const { w, d, cx, cy } = bounds(b.ring);
        return `${n1(w)} × ${n1(d)} at ${spot(cx, cy)}, ${n1(b.top)} high`;
      }).join('; ')}.`);
    }
  } else out.push('PLOT: none; an open grid.');

  if (!solids.length) return [...out, 'PARTS: none yet.'].join('\n');
  const groups = new Map<number, Solid[]>();
  const alone: Solid[] = [];
  for (const s of solids) {
    if (s.group === undefined) alone.push(s);
    else groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  }
  out.push(`PARTS: ${solids.length}${groups.size ? ` in ${groups.size} group${groups.size > 1 ? 's' : ''}${alone.length ? ` and ${alone.length} on their own` : ''}` : ''}.`);
  const shown = [...groups].slice(0, MOST_LISTED);
  for (const [g, parts] of shown) out.push(...groupLines(`g${g}`, parts));
  if (groups.size > shown.length) out.push(`...and groups ${ids([...groups.keys()].slice(MOST_LISTED))}: use look.`);
  out.push(...alone.slice(0, MOST_LISTED).map(partLine));
  if (alone.length > MOST_LISTED) out.push(`...and parts ${ids(alone.slice(MOST_LISTED).map((s) => s.id))}: use look.`);
  const { min, max } = boxAround(solids);
  out.push(`TAKEN: x ${n1(min[0])} to ${n1(max[0])}, y ${n1(min[1])} to ${n1(max[1])}. Beyond that the grid is free.`);
  out.push(picked.size ? `SELECTED by the user ("this", "it"): ${ids(picked)}.` : 'SELECTED: nothing.');
  return out.join('\n');
}

