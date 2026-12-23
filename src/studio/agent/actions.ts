import type { Vec } from '../../editor/geometry';
import type { Point3 } from '../../editor/ray';
import {
  FLOOR_M, SHAPES, type ShapeId, type Solid, acrossOf, boxAround, canPull, drawable, drop, floorAreaOf, floorsOf, fromOutline, nextGroup, nextId, plain, renumber, setAcross, setSize,
  shapeBase, shift, sizeOf, tidyTurn, turnTogether,
} from '../model';
import { type Scene, above, ids, n1, notes, partDetail, partLine, result, spot, topOf } from './scene';

export interface Outcome {
  solids: Solid[];
  /** Parts made or changed: "last" for the next action. */
  touched: number[];
  /** New parts in the order they were made, to show one by one. */
  made: number[];
  /** For the user. */
  say: string;
  /** For the model. */
  text: string;
}

/** Something in the request itself is wrong; the message tells the model what. */
class Refusal extends Error {}

type Args = Record<string, unknown>;
const MOST_COPIES = 150;
const MOST_PARTS = 2500;
const FAR_M = 3000;
const BIGGEST_M = 1000;
const SMALLEST_M = 0.2;

function number(a: Args, key: string, lo = -FAR_M, hi = FAR_M): number | undefined {
  const v = a[key];
  if (v === undefined || v === null) return undefined;
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Refusal(`${key} has to be a number.`);
  if (n < lo || n > hi) throw new Refusal(`${key} has to be between ${lo} and ${hi}.`);
  return n;
}
function numbers(v: unknown, key: string, count: number): number[] {
  if (!Array.isArray(v) || v.length !== count || v.some((n) => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > FAR_M)) throw new Refusal(`${key} has to be ${count} numbers.`);
  return v as number[];
}
const size = (a: Args, key: string) => number(a, key, SMALLEST_M, BIGGEST_M);
const heightIn = (a: Args): number | undefined => {
  const floors = number(a, 'floors', 1, 300);
  return size(a, 'height') ?? (floors === undefined ? undefined : Math.round(floors) * FLOOR_M);
};

/** The parts a selector like "4, 7-9, g2" means. */
export function choose(selector: unknown, { solids, picked }: Scene, last: readonly number[]): Solid[] {
  if (typeof selector !== 'string' && typeof selector !== 'number') throw new Refusal('Say which parts, like "12", "12-20", "g3" or "last".');
  const wanted = new Set<number>();
  for (const word of String(selector).toLowerCase().split(/[\s,]+/).filter(Boolean)) {
    const span = /^(\d+)(?:[-–](\d+))?$/.exec(word);
    const group = /^g(\d+)$/.exec(word);
    const found = solids.filter((s) => {
      if (word === 'all') return true;
      if (word === 'last') return last.includes(s.id);
      if (word === 'selected') return picked.has(s.id);
      if (group) return s.group === Number(group[1]);
      return !!span && s.id >= Number(span[1]) && s.id <= Number(span[2] ?? span[1]);
    });
    if (!found.length) throw new Refusal(`There is no part "${word}".`);
    for (const s of found) wanted.add(s.id);
  }
  if (!wanted.size) throw new Refusal('No parts were named.');
  return solids.filter((s) => wanted.has(s.id));
}

const middleOf = (parts: Solid[]): Vec => {
  if (parts.length === 1) return [parts[0].x, parts[0].y];
  const { min, max } = boxAround(parts);
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
};
const lowest = (parts: Solid[]) => Math.min(...parts.map((s) => s.z));
const highest = (parts: Solid[]) => Math.max(...parts.map(topOf));
const swap = (all: Solid[], next: Solid[]): Solid[] => {
  const by = new Map(next.map((s) => [s.id, s]));
  return all.map((s) => by.get(s.id) ?? s);
};
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const summary = (parts: Solid[]): string => {
  if (parts.length <= 3) return parts.map(partLine).join('\n');
  const { min, max } = boxAround(parts);
  return `Together they span ${n1(max[0] - min[0])} × ${n1(max[1] - min[1])}, z ${n1(min[2])} to ${n1(max[2])}.\nfirst ${partLine(parts[0])}\nlast ${partLine(parts.at(-1)!)}`;
};

const NAMES: Record<ShapeId, string> = { square: 'rectangle', circle: 'circle', hexagon: 'hexagon', triangle: 'triangle', ell: 'L-shape', court: 'U-shape', cross: 'cross' };

type Act = (a: Args, scene: Scene, last: readonly number[]) => Omit<Outcome, 'text'> & { text: string; checked?: boolean };

const place: Act = (a, scene, last) => {
  const { solids } = scene;
  const on = a.on === undefined ? null : choose(a.on, scene, last);
  const z = on ? highest(on) : (number(a, 'z') ?? 0);
  const height = heightIn(a) ?? FLOOR_M;
  const id = nextId(solids);
  const turn = tidyTurn(number(a, 'turn') ?? 0);
  const corner = number(a, 'corner', 0, BIGGEST_M) ?? 0;
  let s: Solid;
  if (a.shape === 'outline') {
    if (!Array.isArray(a.points)) throw new Refusal('An outline needs points.');
    const pts = a.points.map((p) => numbers(p, 'each point', 2) as Vec);
    if (!drawable(pts)) throw new Refusal('That outline is too small or crosses itself.');
    s = { ...fromOutline(id, pts, z, height), turn, corner };
  } else {
    const shape = a.shape as ShapeId;
    if (shape !== 'circle' && !Object.hasOwn(SHAPES, String(shape))) throw new Refusal(`There is no shape "${String(a.shape)}".`);
    const w = size(a, 'width') ?? size(a, 'depth');
    if (w === undefined) throw new Refusal('Give it a width.');
    const [mx, my] = on ? middleOf(on) : [0, 0];
    s = { id, base: shapeBase(shape, w, size(a, 'depth') ?? w), x: number(a, 'x') ?? mx, y: number(a, 'y') ?? my, z, height, ...plain, turn, corner };
  }
  const { w, d } = sizeOf(s.base);
  const name = a.shape === 'outline' ? 'outline' : NAMES[a.shape as ShapeId];
  return {
    solids: [...solids, s],
    touched: [id],
    made: [id],
    say: `Placed a ${name}, ${n1(w)}${s.base.kind === 'circle' ? ' m across' : ` × ${n1(d)} m`}, ${count(floorsOf(s), 'floor')}`,
    text: `Placed part ${partLine(s)}.`,
  };
};

const copy: Act = (a, scene, last) => {
  const { solids } = scene;
  const from = choose(a.parts, scene, last);
  const times = Math.round(number(a, 'times', 1, MOST_COPIES) ?? 1);
  if (solids.length + times * from.length > MOST_PARTS) throw new Refusal(`That would make more than ${MOST_PARTS} parts. Use fewer, thicker ones.`);
  const by = a.by === undefined ? null : (numbers(a.by, 'by', 3) as Point3);
  const turn = number(a, 'turn') ?? 0;
  const around = a.around === undefined ? null : (numbers(a.around, 'around', 2) as Vec);
  const scale = number(a, 'scale', 0.1, 10) ?? 1;
  const grow = number(a, 'grow', -BIGGEST_M, BIGGEST_M) ?? 0;
  const onTop = a.on_top === true;
  if (!by && !onTop && !around) throw new Refusal('Say where the copies go: on_top, by, or around with turn.');
  if (around && !turn) throw new Refusal('Copies around a spot need a turn.');

  const made: Solid[] = [];
  let newest = from;
  for (let i = 0; i < times; i++) {
    const up = onTop ? highest(newest) - lowest(newest) : 0;
    const about = around ?? middleOf(newest);
    let next = newest;
    if (scale !== 1) {
      // The whole of it shrinks towards its middle, spacing included.
      next = next.map((s) => {
        const { w, d } = sizeOf(s.base);
        return { ...setSize(s, w * scale, d * scale), corner: s.corner * scale, x: about[0] + (s.x - about[0]) * (around ? 1 : scale), y: about[1] + (s.y - about[1]) * (around ? 1 : scale) };
      });
    }
    if (turn) next = turnTogether(next, about, turn);
    if (grow) {
      next = next.map((s) => ({ ...s, height: s.height + grow }));
      if (next.some((s) => s.height < SMALLEST_M)) throw new Refusal(`After ${count(i, 'copy').replace('copys', 'copies')} the height runs out. Use fewer copies or a smaller step.`);
    }
    next = shift(next, [by?.[0] ?? 0, by?.[1] ?? 0, (by?.[2] ?? 0) + up]);
    newest = renumber(next, [...solids, ...made]);
    made.push(...newest);
  }

  // A row is one thing, unless what was copied is a whole building of its own.
  const g = from[0].group;
  const building = g !== undefined && from.every((s) => s.group === g) && solids.filter((s) => s.group === g).length === from.length && from.length > 1;
  let all = [...solids, ...made];
  if (!building || onTop) {
    const shared = g !== undefined && from.every((s) => s.group === g) ? g : nextGroup(all);
    const row = new Set([...from, ...made].map((s) => s.id));
    all = all.map((s) => (row.has(s.id) ? { ...s, group: shared } : s));
  }
  const newIds = made.map((s) => s.id);
  const placed = all.filter((s) => newIds.includes(s.id));
  const how = [onTop && 'stacked', turn && `turned ${n1(turn)}° more each time`, scale !== 1 && `${n1(scale * 100)}% of the size each time`, grow && `${grow > 0 ? 'taller' : 'shorter'} by ${n1(Math.abs(grow))} m each time`, around && `around ${spot(...around)}`].filter(Boolean).join(', ');
  return {
    solids: all,
    touched: newIds,
    made: newIds,
    say: `Copied ${from.length === 1 ? 'it' : count(from.length, 'part')} ${times === 1 ? 'once' : `${times} times`}${how ? `, ${how}` : ''}`,
    text: `Made ${count(made.length, 'part')}: ${ids(newIds)}, now in ${[...new Set(placed.map((s) => (s.group === undefined ? 'no group' : `g${s.group}`)))].slice(0, 12).join(', ')}. ${summary(placed)}`,
  };
};

const resize: Act = (a, scene, last) => {
  const chosen = choose(a.parts, scene, last);
  const [w, d, h] = [size(a, 'width'), size(a, 'depth'), heightIn(a)];
  const scale = number(a, 'scale', 0.05, 20);
  const corner = number(a, 'corner', 0, BIGGEST_M);
  if ([w, d, h, scale, corner].every((v) => v === undefined)) throw new Refusal('Nothing to change was given.');
  let all = scene.solids;
  let carried = 0;
  for (const { id } of [...chosen].sort((p, q) => p.z - q.z)) {
    const s = all.find((o) => o.id === id)!;
    const now = sizeOf(s.base);
    let next = w === undefined && d === undefined && scale === undefined ? s : setSize(s, (w ?? (s.base.kind === 'circle' && d !== undefined ? d : now.w)) * (scale ?? 1), (d ?? now.d) * (scale ?? 1));
    if (corner !== undefined) next = { ...next, corner };
    if (h !== undefined && h !== s.height) {
      const up = above(s, all);
      const more = h - s.height;
      carried = Math.max(carried, [...up].filter((o) => !chosen.some((c) => c.id === o)).length);
      next = { ...next, height: h };
      all = all.map((o) => (up.has(o.id) ? { ...o, z: o.z + more } : o));
    }
    all = swap(all, [next]);
  }
  const touched = chosen.map((s) => s.id);
  const done = all.filter((s) => touched.includes(s.id));
  const what = [w !== undefined && `${n1(w)} m wide`, d !== undefined && `${n1(d)} m deep`, h !== undefined && `${n1(h)} m high`, scale !== undefined && `${n1(scale * 100)}% of the size`, corner !== undefined && (corner ? `corners rounded ${n1(corner)} m` : 'sharp corners')].filter(Boolean).join(', ');
  return { solids: all, touched, made: [], say: `Changed ${count(done.length, 'part')}: ${what}`, text: `Changed ${ids(touched)}.${carried ? ` What stood on them moved along (${count(carried, 'part')}).` : ''} ${summary(done)}` };
};

const pull: Act = (a, scene, last) => {
  const chosen = choose(a.parts, scene, last);
  const side = number(a, 'side', 0, 500);
  const [by, to] = [number(a, 'by', -BIGGEST_M, BIGGEST_M), size(a, 'to')];
  if (side === undefined || (by === undefined) === (to === undefined)) throw new Refusal('Give a side and either by or to.');
  const next = chosen.map((s) => {
    if (s.base.kind === 'poly' && !s.base.pts[side]) throw new Refusal(`Part ${s.id} has sides 0 to ${s.base.pts.length - 1}.`);
    const at = s.base.kind === 'circle' ? 0 : side;
    if (!canPull(s, at)) throw new Refusal(`Side ${side} of part ${s.id} cannot be pulled.`);
    return setAcross(s, at, to ?? acrossOf(s, at) + by! * (s.base.kind === 'circle' ? 2 : 1));
  });
  const touched = next.map((s) => s.id);
  return { solids: swap(scene.solids, next), touched, made: [], say: `Pulled a side of ${count(next.length, 'part')} ${by === undefined ? `to ${n1(to!)} m` : `${by < 0 ? 'in' : 'out'} by ${n1(Math.abs(by))} m`}`, text: `Pulled. ${next.length <= 3 ? next.map(partDetail).join('\n') : summary(next)}` };
};

const move: Act = (a, scene, last) => {
  const chosen = choose(a.parts, scene, last);
  const touched = chosen.map((s) => s.id);
  const turn = number(a, 'turn') ?? 0;
  const by = a.by === undefined ? [0, 0, 0] : numbers(a.by, 'by', 3);
  const on = a.on === undefined ? null : choose(a.on, scene, last);
  if (on?.some((s) => touched.includes(s.id))) throw new Refusal('Parts cannot stand on themselves.');
  const [mx, my] = middleOf(chosen);
  const under = on ? middleOf(on) : null;
  const [x, y, z] = [number(a, 'x') ?? under?.[0], number(a, 'y') ?? under?.[1], on ? highest(on) : number(a, 'z')];
  const step: Point3 = [(x === undefined ? 0 : x - mx) + by[0], (y === undefined ? 0 : y - my) + by[1], (z === undefined ? 0 : z - lowest(chosen)) + by[2]];
  if (!turn && !a.drop && step.every((v) => Math.abs(v) < 1e-6)) throw new Refusal('That moves nothing. Give a new place, a turn or drop.');
  let all = swap(scene.solids, shift(turn ? turnTogether(chosen, [mx, my], turn) : chosen, step));
  if (a.drop === true) all = drop(all, new Set(touched));
  const done = all.filter((s) => touched.includes(s.id));
  const went = Math.hypot(step[0], step[1]);
  const what = [went > 0.05 && `moved ${n1(went)} m`, turn && `turned ${n1(turn)}°`, on ? 'set on a roof' : Math.abs(step[2]) > 0.05 && `${step[2] > 0 ? 'lifted' : 'lowered'} ${n1(Math.abs(step[2]))} m`, a.drop === true && 'dropped'].filter(Boolean).join(', ');
  return { solids: all, touched, made: [], say: `${count(done.length, 'part')} ${what}`, text: `Moved ${ids(touched)}. ${summary(done)}` };
};

const group: Act = (a, scene, last) => {
  const touched = choose(a.parts, scene, last).map((s) => s.id);
  const g = a.apart === true ? undefined : nextGroup(scene.solids);
  if (g !== undefined && touched.length < 2) throw new Refusal('A group needs two parts or more.');
  return {
    solids: scene.solids.map((s) => (touched.includes(s.id) ? { ...s, group: g } : s)),
    touched,
    made: [],
    say: g === undefined ? `Took ${count(touched.length, 'part')} apart` : `Grouped ${count(touched.length, 'part')}`,
    text: g === undefined ? `Parts ${ids(touched)} are on their own now.` : `Parts ${ids(touched)} are group g${g}.`,
    checked: true,
  };
};

const remove: Act = (a, scene, last) => {
  const gone = new Set(choose(a.parts, scene, last).map((s) => s.id));
  return { solids: scene.solids.filter((s) => !gone.has(s.id)), touched: [], made: [], say: `Removed ${count(gone.size, 'part')}`, text: `Removed ${ids(gone)}. ${count(scene.solids.length - gone.size, 'part')} left.` };
};

const MOST_SEEN = 40;
const look: Act = (a, scene, last) => {
  const chosen = choose(a.parts, scene, last);
  const area = chosen.reduce((sum, s) => sum + floorAreaOf(s), 0);
  const more = chosen.length > MOST_SEEN ? `\n...and ${ids(chosen.slice(MOST_SEEN).map((s) => s.id))}.` : '';
  return { solids: scene.solids, touched: chosen.map((s) => s.id), made: [], say: `Looked at ${count(chosen.length, 'part')}`, text: `${chosen.slice(0, MOST_SEEN).map(partDetail).join('\n')}${more}\nFloor area ${Math.round(area)} m².`, checked: true };
};

const ACTS: Record<string, Act> = { place, copy, resize, pull, move, group, remove, look };

/** Runs one action on the scene. A mistake changes nothing and comes back as words, for the model to correct. */
export function act(name: string, args: string, scene: Scene, last: readonly number[]): Outcome & { ok: boolean } {
  const nothing = (text: string) => ({ ok: false, solids: scene.solids, touched: [...last], made: [], say: text, text: `Not done: ${text}` });
  const run = Object.hasOwn(ACTS, name) ? ACTS[name] : null;
  if (!run) return nothing(`There is no action "${name}".`);
  let a: unknown;
  try {
    a = JSON.parse(args || '{}');
  } catch {
    return nothing('The arguments were not valid JSON.');
  }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return nothing('The arguments have to be an object.');
  try {
    const { checked, ...out } = run(a as Args, scene, last);
    if (checked) return { ok: true, ...out };
    const touched = new Set(out.touched);
    const now = result(scene.solids, out.solids, touched).map((line) => `\nNOW ${line}`).join('');
    const wrong = notes(scene.solids, out.solids, touched, scene);
    return { ok: true, ...out, text: `${out.text}${now}${wrong.length ? `\nNOTES: ${wrong.join(' ')}` : ''}` };
  } catch (e) {
    if (e instanceof Refusal) return nothing(e.message);
    throw e;
  }
}
