import { EndType, FillRule, JoinType, differenceD, inflatePathsD, unionD, type PathD } from 'clipper2-ts';
import { type Vec, segDist } from '../editor/geometry';
import { ringArea } from '../editor/setback';
import type { BuildingTypeId } from './data';

/**
 * Building forms: shapes people actually build, made of upright volumes with their own outlines and
 * placed on the plot, rather than the plot's outline pulled inwards. The rules don't shape them;
 * they decide where a volume may stand and how tall it may get.
 *
 * `max` is the exception: the plot's outline pulled inwards and filled as far as the rules go.
 */
export type FormId = 'stepped' | 'bar' | 'tower' | 'twin' | 'ell' | 'court' | 'block' | 'max';

export const FORM_NAMES: Record<FormId, string> = {
  stepped: 'Stepped',
  bar: 'Bar',
  tower: 'Tower',
  twin: 'Twin',
  ell: 'L-shape',
  court: 'Court',
  block: 'Block',
  max: 'Plot outline',
};

/** Forms worth trying per type, the most typical first: that one is shown until the user picks. */
const TALL: Record<BuildingTypeId, FormId[]> = {
  condo: ['stepped', 'tower', 'twin', 'ell', 'bar'],
  apartment: ['bar', 'stepped', 'ell', 'tower'],
  office: ['tower', 'twin', 'stepped', 'block'],
  hotel: ['ell', 'bar', 'tower', 'court'],
  retail: ['block', 'ell', 'court'],
};
const LOW: Record<BuildingTypeId, FormId[]> = {
  condo: ['court', 'stepped', 'ell', 'bar'],
  apartment: ['bar', 'court', 'ell'],
  office: ['block', 'ell', 'bar'],
  hotel: ['court', 'ell', 'bar'],
  retail: ['block', 'ell'],
};
export const formsFor = (type: BuildingTypeId, tall: boolean): FormId[] => (tall ? TALL : LOW)[type];

/** The facade grid per type, and wing depths and tower floors counted in its bays. */
export const BAYS: Record<BuildingTypeId, { m: number; depths: number[]; towers: [number, number][] }> = {
  condo: { m: 3.6, depths: [5, 4, 3], towers: [[9, 8], [8, 7], [7, 6], [6, 5]] },
  apartment: { m: 3.6, depths: [5, 4, 3], towers: [[8, 8], [8, 7], [7, 6], [6, 5]] },
  hotel: { m: 3.6, depths: [5, 4, 3], towers: [[9, 8], [8, 7], [7, 6], [6, 5]] },
  office: { m: 4.5, depths: [6, 5, 4], towers: [[10, 10], [9, 9], [8, 8], [7, 7], [6, 6]] },
  retail: { m: 7.2, depths: [5, 4, 3], towers: [] },
};

/** One upright volume. The tallest have `lower` 0; the rest stop that many steps below them. */
export interface Mass {
  ring: Vec[];
  areaM2: number;
  lower: number;
  /** The height the road rule allows for all of it, m. */
  ceilingM: number;
}

/** What the volumes stand on: the ground floor and any parking floors. */
export interface Base {
  rings: Vec[][];
  areaM2: number;
  ceilingM: number;
  /** How far it reaches past the volumes, in bays. */
  growth: number;
}

export interface Scheme {
  masses: Mass[];
  /** Steps between the tallest and the lowest volume, and the share of the height they come down. */
  steps: number;
  fall: number;
  /** Taller than this and it stops looking like its form, m above the ground. */
  proportionM: number;
  /** Below 1 for placements that follow the site less well. */
  fit: number;
  bases(): Base[];
}

export interface Site {
  /** Where a building may stand before the height rule. */
  region: Vec[][];
  /** Direction of each edge worth lining up with, radians, the main road first. */
  angles: number[];
  ceiling(ring: Vec[]): number;
  maxFootprintM2: number;
  type: BuildingTypeId;
  tall: boolean;
}

const CELLS_PER_BAY = 6;
const PRECISION = 2;
const MIN_COURT_BAYS = 3;
const MALL_TOP_M = 45; // shoppers don't go higher
const TWIN_GAP_BAYS = [5, 9];
const toPath = (r: Vec[]): PathD => r.map(([x, y]) => ({ x, y }));
const toRing = (p: PathD): Vec[] => p.map((q): Vec => [q.x, q.y]);
const areaOf = (rings: Vec[][]) => rings.reduce((s, r) => s + ringArea(r), 0);

export const union = (rings: Vec[][]): Vec[][] =>
  rings.length < 2 ? rings : unionD(rings.map(toPath), FillRule.NonZero, PRECISION).map(toRing).filter((r) => ringArea(r) > 1);

/** Area of `inner` lying outside `outer`, m². */
export const outsideM2 = (inner: Vec[][], outer: Vec[][]): number =>
  Math.abs(areaOf(differenceD(inner.map(toPath), outer.map(toPath), FillRule.NonZero, PRECISION).map(toRing)));

/** Distance from a building outline to a line outside it. */
export function ringToLine(ring: Vec[], line: Vec[]): number {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) {
    for (let k = 0; k < line.length - 1; k++) d = Math.min(d, segDist(ring[i], ring[(i + 1) % ring.length], line[k], line[k + 1]));
  }
  return d;
}

/** A rectangle on the grid: start and size along (u) and across (v). */
type Rect = [u: number, v: number, w: number, h: number];

/**
 * The buildable ground as a fine grid turned to one direction. A cell counts only when all of it is
 * inside, so any rectangle of free cells is too, whatever the outline does.
 */
class Field {
  readonly nu: number;
  readonly nv: number;
  private readonly sum: Int32Array;
  private readonly u0: number;
  private readonly v0: number;
  private readonly cos: number;
  private readonly sin: number;

  constructor(region: Vec[][], angle: number, readonly cell: number) {
    this.cos = Math.cos(angle);
    this.sin = Math.sin(angle);
    const inner = inflatePathsD(region.map(toPath), -cell * Math.SQRT1_2 - 0.02, JoinType.Miter, EndType.Polygon, 2, PRECISION);
    const rings = inner.map((p) => p.map((q): Vec => [q.x * this.cos + q.y * this.sin, q.y * this.cos - q.x * this.sin]));
    const us = rings.flat().map((p) => p[0]);
    const vs = rings.flat().map((p) => p[1]);
    this.u0 = us.length ? Math.min(...us) - cell : 0;
    this.v0 = vs.length ? Math.min(...vs) - cell : 0;
    this.nu = us.length ? Math.ceil((Math.max(...us) - this.u0) / cell) + 1 : 0;
    this.nv = vs.length ? Math.ceil((Math.max(...vs) - this.v0) / cell) + 1 : 0;
    this.sum = new Int32Array((this.nu + 1) * (this.nv + 1));
    const row = new Uint8Array(this.nu);
    for (let j = 0; j < this.nv; j++) {
      row.fill(0);
      const y = this.v0 + (j + 0.5) * cell;
      const hits: number[] = [];
      for (const r of rings) {
        for (let i = 0, k = r.length - 1; i < r.length; k = i++) {
          if (r[i][1] > y !== r[k][1] > y) hits.push(r[i][0] + ((r[k][0] - r[i][0]) * (y - r[i][1])) / (r[k][1] - r[i][1]));
        }
      }
      hits.sort((a, b) => a - b);
      for (let h = 0; h + 1 < hits.length; h += 2) {
        const from = Math.max(0, Math.ceil((hits[h] - this.u0) / cell - 0.5));
        const to = Math.min(this.nu - 1, Math.floor((hits[h + 1] - this.u0) / cell - 0.5));
        for (let i = from; i <= to; i++) row[i] = 1;
      }
      for (let i = 0, run = 0; i < this.nu; i++) {
        run += row[i];
        this.sum[(j + 1) * (this.nu + 1) + i + 1] = this.sum[j * (this.nu + 1) + i + 1] + run;
      }
    }
  }

  free([u, v, w, h]: Rect): boolean {
    if (u < 0 || v < 0 || w <= 0 || h <= 0 || u + w > this.nu || v + h > this.nv) return false;
    const n = this.nu + 1;
    return this.sum[(v + h) * n + u + w] - this.sum[v * n + u + w] - this.sum[(v + h) * n + u] + this.sum[v * n + u] === w * h;
  }

  /** Stretches where a strip of depth `h` at `v` is free, as start and length. */
  runs(v: number, h: number): [number, number][] {
    const out: [number, number][] = [];
    for (let u = 0, from = -1; u <= this.nu; u++) {
      const open = u < this.nu && this.free([u, v, 1, h]);
      if (open && from < 0) from = u;
      if (!open && from >= 0) {
        out.push([from, u - from]);
        from = -1;
      }
    }
    return out;
  }

  /** The rectangle in local metres, counter-clockwise. */
  ring([u, v, w, h]: Rect): Vec[] {
    return ([[u, v], [u + w, v], [u + w, v + h], [u, v + h]] as Vec[]).map(([a, b]) => {
      const x = this.u0 + a * this.cell;
      const y = this.v0 + b * this.cell;
      return [x * this.cos - y * this.sin, x * this.sin + y * this.cos];
    });
  }
}

/** The building ground gridded in every direction worth trying: made once per plot and use. */
export class Fields {
  readonly list: { field: Field; aligned: boolean }[];
  constructor(readonly site: Site) {
    const cell = BAYS[site.type].m / CELLS_PER_BAY;
    this.list = site.angles.flatMap((a, i) => [a, a + Math.PI / 2].map((angle) => ({ field: new Field(site.region, angle, cell), aligned: i === 0 })));
  }

  /** Every placement of a form, unsorted. */
  schemes(form: FormId): Scheme[] {
    return this.list.flatMap(({ field, aligned }) => this.place(form, field, aligned ? 1 : 0.96));
  }

  private place(form: FormId, field: Field, fit: number): Scheme[] {
    const { m, depths, towers } = BAYS[this.site.type];
    const C = CELLS_PER_BAY;
    const out: Scheme[] = [];
    const add = (rects: [Rect, number][], o: { steps?: number; fall?: number; proportionM: number; fit?: number; spread?: boolean }) => {
      const cellM2 = field.cell ** 2;
      const m2 = rects.reduce((s, [r]) => s + r[2] * r[3] * cellM2, 0);
      if (m2 > this.site.maxFootprintM2) return;
      const masses = rects.map(([r, lower]): Mass => {
        const ring = field.ring(r);
        return { ring, areaM2: r[2] * r[3] * cellM2, lower, ceilingM: this.site.ceiling(ring) };
      });
      out.push({ masses, steps: o.steps ?? 0, fall: o.fall ?? 0, proportionM: this.site.type === 'retail' ? Math.min(MALL_TOP_M, o.proportionM) : o.proportionM, fit: fit * (o.fit ?? 1), bases: () => this.bases(field, rects.map(([r]) => r), !!o.spread) });
    };
    /** Straight wings of a depth in bays, as long as fits, at both ends of any slack. */
    const wings = (depth: number, minBays: number, visit: (r: Rect) => void) => {
      const h = depth * C;
      for (let v = 0; v + h <= field.nv; v += 3) {
        for (const [from, length] of field.runs(v, h)) {
          const bays = Math.floor(length / C);
          if (bays < minBays) continue;
          visit([from, v, bays * C, h]);
          if (length - bays * C > 1) visit([from + length - bays * C, v, bays * C, h]);
        }
      }
    };

    if (form === 'bar') {
      for (const d of depths) wings(d, d + 2, (r) => add([[r, 0]], { proportionM: 1.4 * (r[2] / C) * m }));
    } else if (form === 'stepped') {
      const most = this.site.tall ? 8 : 3;
      for (const d of depths) {
        wings(d, 7, ([u, v, w, h]) => {
          const bays = w / C;
          // Each tread is a whole number of bays, so windows line up through every step.
          for (const tread of [1, 2, 3, 4]) {
            const count = Math.floor(bays / tread);
            const flat = Math.max(1, Math.round(count * 0.3));
            const steps = count - flat;
            if (steps < 3 || steps > most) continue;
            const top = (flat * tread + (bays - count * tread)) * C;
            for (const flip of [false, true]) {
              const rects: [Rect, number][] = [[[flip ? u + w - top : u, v, top, h], 0]];
              for (let k = 1; k <= steps; k++) {
                const at = top + (k - 1) * tread * C;
                rects.push([[flip ? u + w - at - tread * C : u + at, v, tread * C, h], k]);
              }
              const [high, low] = [rects[0][0], rects[steps][0]].map((r) => this.site.ceiling(field.ring(r)));
              // It comes down towards the road, the way the height rule does.
              add(rects, { steps, fall: 0.62, proportionM: 1.15 * bays * m, fit: high < low ? 0.9 : 1 });
            }
            break;
          }
        });
      }
    } else if (form === 'tower') {
      for (const [a, b] of towers) {
        for (let v = 0; v + b * C <= field.nv; v += 3) {
          for (let u = 0; u + a * C <= field.nu; u += 3) {
            const r: Rect = [u, v, a * C, b * C];
            if (field.free(r)) add([[r, 0]], { proportionM: 7 * Math.min(a, b) * m, spread: true });
          }
        }
      }
    } else if (form === 'twin') {
      for (const [a, b] of towers) {
        wings(b, 2 * a + TWIN_GAP_BAYS[0], ([u, v, w, h]) => {
          const gap = Math.min(TWIN_GAP_BAYS[1], w / C - 2 * a);
          for (const start of new Set([u, u + w - (2 * a + gap) * C])) {
            for (const second of [0, 1]) {
              const at = (k: number): Rect => [start + k * (a + gap) * C, v, a * C, h];
              add([[at(0), second], [at(1), 1 - second]], { steps: 1, fall: 0.2, proportionM: 7 * Math.min(a, b) * m });
            }
          }
        });
      }
    } else if (form === 'ell' || form === 'court') {
      for (const d of depths) {
        const gap = form === 'court' ? MIN_COURT_BAYS : 0;
        wings(d, 2 * d + gap, (main) => {
          const [u, v, w, h] = main;
          const longest = w / C;
          for (const up of [true, false]) {
            const arm = (end: 0 | 1, bays: number): Rect => [end ? u + w - h : u, up ? v + h : v - bays * C, h, bays * C];
            const reach = (ends: (0 | 1)[]) => {
              for (let bays = longest; bays >= 3; bays--) if (ends.every((e) => field.free(arm(e, bays)))) return bays;
              return 0;
            };
            for (const ends of form === 'court' ? ([[0, 1]] as (0 | 1)[][]) : ([[0], [1]] as (0 | 1)[][])) {
              const bays = reach(ends);
              if (!bays) continue;
              const tall = this.site.tall;
              add([[main, 0], ...ends.map((e): [Rect, number] => [arm(e, bays), tall ? 1 : 0])], {
                steps: tall ? 1 : 0,
                fall: tall ? 0.4 : 0,
                proportionM: (form === 'court' ? 1 : 1.3) * longest * m,
              });
            }
          }
        });
      }
    } else if (form === 'block') {
      const cap = this.site.maxFootprintM2 / m ** 2;
      for (let d = 4; d * C <= field.nv; d++) {
        wings(d, d, ([u, v, w, h]) => {
          const bays = Math.min(w / C, Math.floor(cap / d));
          if (bays >= d) add([[[u, v, bays * C, h], 0]], { proportionM: Math.min(42, 0.9 * d * m) });
        });
      }
    }
    return out;
  }

  /** Podiums the volumes could stand on, the least first: their own footprint, then wider ones. */
  private bases(field: Field, rects: Rect[], spread: boolean): Base[] {
    const C = CELLS_PER_BAY;
    const out: Base[] = [];
    const add = (rings: Vec[][], growth: number) => {
      const areaM2 = areaOf(rings);
      if (areaM2 <= this.site.maxFootprintM2) out.push({ rings, areaM2, growth, ceilingM: Math.min(...rings.map((r) => this.site.ceiling(r))) });
    };
    const lo = [Math.min(...rects.map((r) => r[0])), Math.min(...rects.map((r) => r[1]))];
    const hi = [Math.max(...rects.map((r) => r[0] + r[2])), Math.max(...rects.map((r) => r[1] + r[3]))];
    const filled = rects.reduce((s, r) => s + r[2] * r[3], 0) === (hi[0] - lo[0]) * (hi[1] - lo[1]);
    const joined = union(rects.map((r) => field.ring(r)));
    if (joined.length === 1) add(joined, 0);
    for (const across of [0, 1, 2, 3, 4, 6]) {
      for (const [below, above] of across ? [[across, 0], [0, across], [across, across]] : [[0, 0]]) {
        for (const along of spread ? [0, 2, 4, 6] : [0]) {
          for (const [left, right] of along ? [[along, 0], [0, along], [along, along]] : [[0, 0]]) {
            const growth = below + above + left + right;
            if (!growth && filled) continue;
            const r: Rect = [lo[0] - left * C, lo[1] - below * C, hi[0] - lo[0] + (left + right) * C, hi[1] - lo[1] + (below + above) * C];
            if (field.free(r)) add([field.ring(r)], growth || 1);
          }
        }
      }
    }
    return out;
  }
}

/** Floors of one volume when the tallest has `n`, standing on a base `zBase` high. */
export function floorsOf(s: Scheme, mass: Mass, n: number, zBase: number, floorM: number): number {
  const step = s.steps ? Math.max(1, Math.round((n * s.fall) / s.steps)) : 0;
  return Math.max(0, Math.min(n - mass.lower * step, Math.floor((mass.ceilingM - zBase) / floorM + 1e-9)));
}
