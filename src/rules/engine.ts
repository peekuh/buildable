import type { EdgeKind } from '../editor';
import { type Controls, type Vec, pointSegDist } from '../editor/geometry';
import { ringArea } from '../editor/setback';
import {
  ASSUMED_ROAD_M,
  BUILDING_TYPES,
  type BuildingType,
  type BuildingTypeId,
  type Cite,
  EIA_AREA_M2,
  EIA_UNITS,
  EXTRA_LARGE_M2,
  FRONTAGE_MIN_M,
  HIGH_RISE_M,
  HUGE_BUILDING_M2,
  HUGE_BUILDING_ROAD_M,
  LARGE_BUILDING_ROAD_M,
  MIN_PLATE_M2,
  MR33_FAR_CAP,
  MR33_SETBACK_M,
  PARKING_FLOOR_M,
  PARKING_LARGE_M2,
  PARKING_SPACE_M2,
  type UseCondition,
  ZONES,
  type Zone,
  type ZoneId,
} from './data';
import { type Slice, Slicer, ringsDifference } from './slice';

export interface EdgeInput {
  kind: EdgeKind;
  /** Width of the public road along this edge, m; null when the edge is not on a road. */
  roadM: number | null;
  /** How the width is known. */
  roadSource: 'entered' | 'estimated' | 'assumed' | null;
  roadName: string | null;
  /** The user's own setback for this edge, m; applies where larger than the legal one. */
  userSetbackM: number;
  lengthM: number;
}

export interface RulesInput {
  pts: Vec[];
  controls: (Controls | null)[];
  edges: EdgeInput[];
  zone: ZoneId;
  type: BuildingTypeId;
  nearStation: boolean;
  /** Most floors (ground and parking included) the user wants per design; absent means no cap. */
  maxFloors: Partial<Record<DesignId, number>>;
  /** Target tower floor plate for design A, m²; null uses the building type's typical size. */
  towerPlateM2: number | null;
}

export type BlockUse = 'ground' | 'parking' | 'use';

/** A run of identical floors: one prism from z0 to z1. */
export interface Block {
  z0: number;
  z1: number;
  rings: Vec[][];
  areaM2: number;
  floors: number;
  use: BlockUse;
  /** Extra distance added to every edge's setback for these floors (open-ground trim, tower step-in). */
  inset: number;
}

export type CheckStatus = 'pass' | 'fail' | 'info';

/** Which rule a check tests, so a failing check can be shown on its rule. */
export type RuleKey = 'zone' | 'use' | 'far' | 'osr' | 'open' | 'height' | 'road' | 'neighbour' | 'highRise' | 'midRise' | 'parking' | 'user';

/**
 * How the tool can make a failing check pass: build fewer floors, or (for road-width conditions)
 * take the road along an edge to be as wide as the rule needs.
 */
export type CheckFix = { maxFloors: number; detail: string } | { edge: number; widthM: number; detail: string };

export interface Check {
  label: string;
  rule?: RuleKey;
  /** For a failing check that a lower building fixes: the floor count that does it. */
  fix?: CheckFix;
  status: CheckStatus;
  detail: string;
  cite: Cite[];
  /** The part of the allowed space this check's rule removes, when it shapes it. */
  cut?: CutId;
}

export type DesignId = 'A' | 'B';

export interface Design {
  id: DesignId;
  name: string;
  summary: string;
  blocks: Block[];
  envelope: Block[];
  /** What each shaping rule removes from this design's allowed space. */
  cuts: Partial<Record<CutId, Cut>>;
  heightM: number;
  floorsAbove: number;
  /** Floors the rules allow before any cap the user set. */
  legalFloors: number;
  /** Design A's target tower floor plate, m² (null when it has none: retail fills the podium). */
  towerPlateM2: number | null;
  /** The user's cap, when it is lower than the legal floor count. */
  floorCap: number | null;
  parkingFloors: number;
  totalM2: number;
  usableM2: number;
  footprintM2: number;
  openM2: number;
  far: number;
  units: number | null;
  parkingRequired: number;
  parkingProvided: number;
  checks: Check[];
  pass: boolean;
}

export interface RuleLine {
  label: string;
  rule: RuleKey;
  value: string;
  cite: Cite[];
  cut?: CutId;
}

/** Rules that cut the allowed space: road and neighbour setbacks, the height plane, the 23 m cap, the user's own setbacks. */
export type CutId = 'road' | 'neighbour' | 'plane' | 'cap' | 'user';

export interface CutBlock {
  z0: number;
  z1: number;
  /** Outer ring, then holes. */
  polygons: Vec[][][];
  floors: number;
}

/** What one rule does to a design, given all the others. */
export interface Cut {
  /** The parts of the design's floors the rule trims off. */
  blocks: CutBlock[];
  /** Floor area trimmed, m². */
  removedM2: number;
  /** For setbacks: the line on the ground the building may not pass, as segments. */
  line: [Vec, Vec][];
}

export interface Evaluation {
  zone: Zone;
  type: BuildingType;
  plotAreaM2: number;
  rules: RuleLine[];
  designs: Design[];
  assumptions: string[];
}

interface Road {
  edge: number;
  widthM: number;
  source: EdgeInput['roadSource'];
  name: string | null;
  lengthM: number;
}

const fmt = (n: number, digits = 0) => n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const m2 = (n: number) => `${fmt(n)} m²`;
const m = (n: number, digits = 1) => `${fmt(n, digits)} m`;
const TRIAL_INSETS = [0, 1, 2, 3, 4, 6, 8, 10, 13, 16]; // extra setback tried to free open ground, m
const MAX_PARKING_FLOORS = 12;
const MAX_FLOORS = 120;
const ENVELOPE_STEP_M = 3;
const ENVELOPE_MAX_M = 400;

/**
 * MR55 ข้อ 41, second paragraph (buildings over two storeys or 8 m, and all non-residential
 * ones): how far a building must stand back from the road along this edge.
 */
function roadSetback(widthM: number): number {
  // Under 10 m the distance is from the road's centre line, half the width beyond the plot edge.
  if (widthM < 10) return Math.max(0, 6 - widthM / 2);
  if (widthM <= 20) return widthM / 10;
  return 2;
}

/** Which height regime a design is built to, which sets its setbacks. */
type Regime = 'highRise' | 'midRise' | 'lowRise';

function legalSetbacks(edges: EdgeInput[], roads: Road[], regime: Regime): number[] {
  return edges.map((_, i) => {
    const road = roads.find((r) => r.edge === i);
    if (road) {
      const s = roadSetback(road.widthM);
      return regime === 'highRise' ? Math.max(s, MR33_SETBACK_M) : s;
    }
    if (regime === 'highRise') return MR33_SETBACK_M;
    return regime === 'midRise' ? 3 : 2; // MR55 ข้อ 50: walls with openings, over 9 m / up to 9 m
  });
}

interface Stack {
  blocks: Block[];
  heightM: number;
  floorsAbove: number;
  parkingFloors: number;
  totalM2: number;
  usableM2: number;
  footprintM2: number;
  maxFloorM2: number;
  parkingProvided: number;
  parkingRequired: number;
  units: number | null;
  inset: number;
}

class Designer {
  readonly slicer: Slicer;
  readonly roads: Road[];
  readonly main: Road | null;
  readonly zone: Zone;
  readonly type: BuildingType;

  constructor(readonly input: RulesInput) {
    this.slicer = new Slicer(input.pts, input.controls);
    this.zone = ZONES[input.zone];
    this.type = BUILDING_TYPES[input.type];
    this.roads = input.edges.flatMap((e, i) =>
      e.roadM != null ? [{ edge: i, widthM: e.roadM, source: e.roadSource, name: e.roadName, lengthM: e.lengthM }] : [],
    );
    // MR55 ข้อ 44 measures to the nearest road; ข้อ 46 lets a corner building use the wider one.
    this.main = this.roads.reduce<Road | null>((best, r) => (!best || r.widthM > best.widthM || (r.widthM === best.widthM && r.lengthM > best.lengthM) ? r : best), null);
  }

  get plotM2() {
    return this.slicer.areaM2;
  }

  widestRoadM() {
    return this.roads.reduce((w, r) => Math.max(w, r.widthM), 0);
  }

  /** Edge distances for a slice whose top is at `zTop`. */
  distances(base: number[], zTop: number, extra: number, plane = true): number[] {
    return base.map((d, i) => {
      let out = d + extra;
      if (plane && this.main && this.main.edge === i) out = Math.max(out, zTop / 2 - this.main.widthM); // MR55 ข้อ 44
      return out;
    });
  }

  /** Setback per edge: the legal one or the user's, whichever is larger. */
  baseDistances(regime: Regime): number[] {
    const legal = legalSetbacks(this.input.edges, this.roads, regime);
    return legal.map((d, i) => Math.max(d, this.input.edges[i].userSetbackM));
  }

  /** Floor area the zone lets this use reach before a road or station condition applies. */
  useCap(): number {
    const conditions = this.zone.conditions[this.type.id] ?? [];
    const road = this.widestRoadM();
    let cap = Infinity;
    for (const c of conditions) {
      if (conditionMet(c, road, this.input.nearStation)) continue;
      const area = c.measure === 'rooms' ? (c.above * (this.type.unitM2 ?? 1)) / this.type.efficiency : c.above;
      cap = Math.min(cap, area);
    }
    return cap;
  }

  /** `usableM2` excludes parking floors; `totalM2` includes them. */
  parkingRequired(usableM2: number, units: number | null, heightM: number, totalM2: number, maxFloorM2: number): number {
    const p = this.type.parking;
    let base = 0;
    if (p.kind === 'perUnit') base = (this.type.unitM2 ?? 0) >= p.minUnitM2 ? (units ?? 0) : 0;
    else if (p.kind === 'perArea') base = usableM2 >= p.fromM2 ? Math.ceil(usableM2 / p.m2) : 0;
    else base = Math.ceil((usableM2 * p.hallShare) / p.m2PerSpace);
    // MR7 ข้อ 1(12): a large building is 15 m tall and over 1,000 m², or over 2,000 m² in all.
    const large = (heightM >= 15 && totalM2 > 1000) || totalM2 > 2000 || maxFloorM2 > 2000;
    return large ? Math.max(base, Math.ceil(usableM2 / PARKING_LARGE_M2)) : base;
  }

  /**
   * Stacks one design: ground floor, parking floors, then floors of the use, until a limit is
   * reached. Tower floors (high-rise) step in from the podium to keep their plate near the type's
   * size.
   */
  stack(id: DesignId, regime: Regime, inset: number, floorCap: number): Stack | null {
    const t = this.type;
    const base = this.baseDistances(regime);
    const plot = this.plotM2;
    const highRise = id === 'A';
    const slice = (zTop: number, extra: number): Slice => this.slicer.slice(this.distances(base, zTop, inset + extra));
    const ground = slice(t.groundFloorM, 0);
    if (ground.areaM2 < MIN_PLATE_M2) return null;
    const footprint = ground.areaM2;
    const open = plot - footprint;
    const openShare = t.residential ? 0.3 : 0.1;
    // MR33 ข้อ 6: a share of the plot itself stays open.
    if (highRise && open < openShare * plot - 1e-6) return null;

    const farCap = (highRise ? Math.min(this.zone.far, MR33_FAR_CAP) : this.zone.far) * plot;
    const osrCap = open / this.zone.osr;
    let totalCap = Math.min(farCap, osrCap);
    let useCap = Infinity;
    let heightCap = Infinity;
    if (!highRise) {
      totalCap = Math.min(totalCap, EXTRA_LARGE_M2 - 1);
      useCap = this.useCap();
      heightCap = HIGH_RISE_M - 0.01;
    }

    // Tower plate: smallest extra inset that brings the plate down to the type's size.
    let towerExtra = 0;
    const plateTarget = this.input.towerPlateM2 ?? t.towerPlateM2;
    if (highRise && Number.isFinite(plateTarget)) {
      while (towerExtra < 60 && this.slicer.slice(this.distances(base, 0, inset + towerExtra)).areaM2 > plateTarget) towerExtra += 1;
    }

    // One stack with a given number of parking floors; 'full' when they don't fit, 'invalid' when
    // the result breaks MR55's open-ground rule.
    const build = (parkingFloors: number): Stack | 'full' | 'invalid' => {
      const blocks: Block[] = [];
      const push = (z0: number, z1: number, s: Slice, use: BlockUse, extra: number) => {
        const last = blocks[blocks.length - 1];
        if (last && last.use === use && last.rings === s.rings) {
          last.z1 = z1;
          last.floors += 1;
        } else blocks.push({ z0, z1, rings: s.rings, areaM2: s.areaM2, floors: 1, use, inset: inset + extra });
      };
      let z = t.groundFloorM;
      let total = ground.areaM2;
      let usable = ground.areaM2;
      let maxFloor = ground.areaM2;
      push(0, z, ground, 'ground', 0);
      let capacity = 0;
      for (let k = 0; k < parkingFloors; k++) {
        const s = slice(z + PARKING_FLOOR_M, 0);
        if (s.areaM2 < MIN_PLATE_M2 || z + PARKING_FLOOR_M > heightCap || total + s.areaM2 > totalCap || 2 + k > floorCap) return 'full';
        push(z, z + PARKING_FLOOR_M, s, 'parking', 0);
        z += PARKING_FLOOR_M;
        total += s.areaM2;
        maxFloor = Math.max(maxFloor, s.areaM2);
        capacity += Math.floor(s.areaM2 / PARKING_SPACE_M2);
      }
      let unitArea = 0;
      let floors = 1 + parkingFloors;
      while (floors < Math.min(MAX_FLOORS, floorCap)) {
        const zTop = z + t.floorM;
        const s = slice(zTop, highRise ? towerExtra : 0);
        if (s.areaM2 < MIN_PLATE_M2 || zTop > heightCap || total + s.areaM2 > totalCap || usable + s.areaM2 > useCap) break;
        push(z, zTop, s, 'use', highRise ? towerExtra : 0);
        z = zTop;
        total += s.areaM2;
        usable += s.areaM2;
        unitArea += s.areaM2;
        maxFloor = Math.max(maxFloor, s.areaM2);
        floors += 1;
      }
      // MR55 ข้อ 33: open ground of at least a share of the largest floor.
      if (!highRise && open < openShare * maxFloor - 1e-6) return 'invalid';
      const units = t.unitM2 ? Math.floor((unitArea * t.efficiency) / t.unitM2) : null;
      return {
        blocks,
        heightM: z,
        floorsAbove: floors,
        parkingFloors,
        totalM2: total,
        usableM2: usable,
        footprintM2: footprint,
        maxFloorM2: maxFloor,
        parkingProvided: capacity,
        parkingRequired: this.parkingRequired(usable, units, z, total, maxFloor),
        units,
        inset,
      };
    };

    const first = build(0);
    if (typeof first === 'string') return null;
    if (first.parkingProvided >= first.parkingRequired) return first;
    // Each parking floor adds spaces and, under the FAR cap, takes floor area from the use, so the
    // shortfall only shrinks as floors are added: binary-search the fewest that cover it.
    let lo = 1;
    let hi = MAX_PARKING_FLOORS;
    let best: Stack = first;
    let covered: Stack | null = null;
    while (lo <= hi) {
      const p = (lo + hi) >> 1;
      const s = build(p);
      if (s === 'invalid') return null;
      if (s === 'full') {
        hi = p - 1;
        continue;
      }
      if (s.parkingProvided >= s.parkingRequired) {
        covered = s;
        hi = p - 1;
      } else {
        if (s.parkingFloors > best.parkingFloors) best = s;
        lo = p + 1;
      }
    }
    return covered ?? best;
  }

  design(id: DesignId): Design {
    const legal = this.best(id, Infinity);
    const cap = this.input.maxFloors[id];
    const capped = cap == null || !legal.stack || cap >= legal.stack.floorsAbove ? null : Math.max(1, Math.round(cap));
    const built = capped == null ? legal : this.best(id, capped);
    const design = this.describe(id, built.regime, built.stack, legal.stack, capped);
    this.verifyFixes(id, design, legal.stack);
    return design;
  }

  /**
   * A floor cap estimated from the design as built can fall short: with fewer floors the design is
   * rebuilt (fewer parking floors, more of the use). Rebuild it at the suggested cap, lowering the
   * cap until the check passes; drop the fix when no cap does.
   */
  private verifyFixes(id: DesignId, design: Design, legal: Stack | null) {
    for (const check of design.checks) {
      const fix = check.fix;
      if (check.status !== 'fail' || !fix || !('maxFloors' in fix)) continue;
      check.fix = undefined;
      for (let n = fix.maxFloors; n >= 1; n--) {
        const trial = this.best(id, n);
        const after = this.describe(id, trial.regime, trial.stack, legal, n);
        if (!after.checks.some((c) => c.status === 'fail' && c.label === check.label)) {
          check.fix = { maxFloors: n, detail: fix.detail.replace(/^Build \d+ floors/, `Build ${n} floors`) };
          break;
        }
      }
    }
  }

  /** The best stack for a design under a floor cap, and the setback regime it was built to. */
  private best(id: DesignId, floorCap: number): { stack: Stack | null; regime: Regime } {
    if (id === 'A') return { stack: this.search(id, 'highRise', floorCap), regime: 'highRise' };
    const mid = this.search(id, 'midRise', floorCap);
    if (mid && mid.heightM <= 9) {
      // Low enough for MR55's smaller setbacks: try again with them.
      const low = this.search(id, 'lowRise', floorCap);
      if (low && low.heightM <= 9 && low.usableM2 >= mid.usableM2) return { stack: low, regime: 'lowRise' };
    }
    return { stack: mid, regime: 'midRise' };
  }

  private search(id: DesignId, regime: Regime, floorCap: number): Stack | null {
    let best: Stack | null = null;
    // With a tower floor size chosen, the closest tower comes first, then the most floor area;
    // otherwise the trims of the podium would quietly undo a wide tower.
    const target = id === 'A' ? this.input.towerPlateM2 : null;
    const towerPlate = (s: Stack) => s.blocks.reduce((mx, b) => (b.use === 'use' ? Math.max(mx, b.areaM2) : mx), 0);
    const score = (s: Stack) =>
      (s.parkingProvided >= s.parkingRequired ? 1e12 : 0) + (target != null ? -Math.abs(towerPlate(s) - target) * 1e4 : 0) + s.usableM2;
    for (const inset of TRIAL_INSETS) {
      const s = this.stack(id, regime, inset, floorCap);
      if (s && (!best || score(s) > score(best) + 0.5)) best = s;
    }
    return best;
  }

  envelope(regime: Regime): Block[] {
    const base = this.baseDistances(regime);
    const top = regime === 'highRise' ? ENVELOPE_MAX_M : HIGH_RISE_M;
    const out: Block[] = [];
    for (let z = 0; z < top; z += ENVELOPE_STEP_M) {
      const z1 = Math.min(top, z + ENVELOPE_STEP_M);
      const s = this.slicer.slice(this.distances(base, z1, 0));
      if (s.areaM2 < 1) break;
      const last = out[out.length - 1];
      if (last && last.rings === s.rings) {
        last.z1 = z1;
        last.floors += 1;
      } else out.push({ z0: z, z1, rings: s.rings, areaM2: s.areaM2, floors: 1, use: 'use', inset: 0 });
    }
    return out;
  }

  /**
   * For each rule that shapes the allowed space, what it does to this design:
   * - `blocks`: the parts of the design's floors it trims off (the floor as it would be without
   *   that rule, minus the floor as built), for drawing as a wireframe;
   * - `line`: for setbacks, the line on the ground the building may not pass;
   * - the 23 m cap is the ceiling outline at 23 m.
   */
  cuts(regime: Regime, blocks: Block[], envelope: Block[]): Partial<Record<CutId, Cut>> {
    const legal = legalSetbacks(this.input.edges, this.roads, regime);
    const user = this.input.edges.map((e) => e.userSetbackM);
    const isRoad = (i: number) => this.roads.some((r) => r.edge === i);
    const full = this.baseDistances(regime);
    const plotRings = this.slicer.slice(user.map(() => 0)).rings;
    // Setbacks without one rule (the others still apply), and that rule alone (for its line).
    const setbackRules: Partial<Record<CutId, { without: number[]; alone: number[] }>> = {};
    if (this.roads.length) {
      setbackRules.road = {
        without: legal.map((d, i) => Math.max(isRoad(i) ? 0 : d, user[i])),
        alone: legal.map((d, i) => (isRoad(i) ? d : 0)),
      };
    }
    if (this.roads.length < this.input.edges.length) {
      setbackRules.neighbour = {
        without: legal.map((d, i) => Math.max(isRoad(i) ? d : 0, user[i])),
        alone: legal.map((d, i) => (isRoad(i) ? 0 : d)),
      };
    }
    if (user.some((d) => d > 0)) setbackRules.user = { without: legal, alone: user };

    const trims = (without: number[], plane: boolean) => {
      const out: CutBlock[] = [];
      let removedM2 = 0;
      for (const b of blocks) {
        const step = (b.z1 - b.z0) / b.floors;
        let prev: { a: Vec[][]; k: Vec[][] } | null = null;
        for (let f = 0; f < b.floors; f++) {
          const z0 = b.z0 + f * step;
          const z1 = z0 + step;
          const kept = this.slicer.slice(this.distances(full, z1, b.inset)).rings;
          const wider = this.slicer.slice(this.distances(without, z1, b.inset, plane)).rings;
          const last = out[out.length - 1];
          if (prev && prev.a === wider && prev.k === kept && last && last.z1 === z0) {
            last.z1 = z1;
            last.floors += 1;
            removedM2 += polygonsArea(last.polygons);
          } else if (wider !== kept) {
            const polygons = ringsDifference(wider, kept);
            const area = polygonsArea(polygons);
            if (area > 0.5) {
              out.push({ z0, z1, polygons, floors: 1 });
              removedM2 += area;
            }
          }
          prev = { a: wider, k: kept };
        }
      }
      return { blocks: out, removedM2 };
    };

    const out: Partial<Record<CutId, Cut>> = {};
    for (const [id, rule] of Object.entries(setbackRules) as [CutId, { without: number[]; alone: number[] }][]) {
      const line = innerEdges(this.slicer.slice(rule.alone).rings, plotRings);
      out[id] = { ...trims(rule.without, true), line };
    }
    if (this.main) out.plane = { ...trims(full, false), line: [] };
    if (regime !== 'highRise' && envelope.length) {
      const top = envelope[envelope.length - 1];
      out.cap = { blocks: [{ z0: HIGH_RISE_M, z1: HIGH_RISE_M, polygons: top.rings.map((r) => [r]), floors: 1 }], removedM2: 0, line: [] };
    }
    return out;
  }

  private describe(id: DesignId, regime: Regime, s: Stack | null, legal: Stack | null, floorCap: number | null): Design {
    const t = this.type;
    const plot = this.plotM2;
    const highRise = id === 'A';
    const checks: Check[] = [];
    const roadName = (r: Road) => r.name ?? `edge ${r.edge + 1}`;
    const openShare = t.residential ? 0.3 : 0.1;

    if (!this.roads.length) {
      checks.push({
        label: 'Road access', rule: 'height',
        status: 'fail',
        detail: 'No edge is marked as facing a public road. Mark the road edge as a front.',
        cite: [{ source: 'mr55', clause: 'ข้อ 41, 44' }],
      });
    }
    if (!s) {
      checks.push({
        label: 'Fits on the plot', rule: 'neighbour',
        status: 'fail',
        detail: highRise
          ? 'Nothing fits once the plot keeps 6 m clear on every side and its open space.'
          : 'Nothing fits inside the setbacks and open-space limits.',
        cite: highRise ? [{ source: 'mr33', clause: 'ข้อ 4, 6' }] : [{ source: 'mr55', clause: 'ข้อ 33, 50' }],
      });
    }
    const total = s?.totalM2 ?? 0;
    const usable = s?.usableM2 ?? 0;
    const footprint = s?.footprintM2 ?? 0;
    const open = plot - footprint;
    const height = s?.heightM ?? 0;
    const units = s?.units ?? null;
    const isHighRise = height >= HIGH_RISE_M;
    const isExtraLarge = total >= EXTRA_LARGE_M2;

    if (s) {
      // Use permitted in the zone.
      const conditions = this.zone.conditions[t.id] ?? [];
      if (!conditions.length) {
        checks.push({ label: 'Use permitted in the zone', rule: 'use', status: 'pass', detail: `${t.name} has no size or road conditions in ${this.zone.code}.`, cite: [this.zone.cite] });
      } else {
        const road = this.widestRoadM();
        for (const c of conditions) {
          const amount = c.measure === 'rooms' ? (units ?? 0) : usable;
          const what = c.measure === 'rooms' ? `${fmt(amount)} rooms` : m2(amount);
          const limit = c.measure === 'rooms' ? `${c.above} rooms` : m2(c.above);
          if (amount <= c.above) {
            checks.push({ label: 'Use permitted in the zone', rule: 'use', status: 'pass', detail: `${what}: under ${limit}, so no road or station condition.`, cite: [this.zone.cite] });
          } else {
            const ok = conditionMet(c, road, this.input.nearStation);
            // Fewer floors keep the use under the threshold.
            const under = floorsWhile(s, (f) => (c.measure === 'rooms' ? Math.floor((f.unitAreaM2 * t.efficiency) / (t.unitM2 ?? 1)) : f.usableM2) <= c.above);
            // The plainest fix is the road: widen the widest one to what the zone asks for.
            const widestRoad = this.roads.reduce<Road | null>((b, r) => (!b || r.widthM > b.widthM ? r : b), null);
            const fix: CheckFix | undefined = ok
              ? undefined
              : widestRoad
                ? { edge: widestRoad.edge, widthM: c.minRoadM, detail: `Set ${roadName(widestRoad)} to ${c.minRoadM} m wide` }
                : under > 1
                  ? { maxFloors: under, detail: `Build ${under} floors, under ${limit}` }
                  : undefined;
            checks.push({
              label: 'Use permitted in the zone', rule: 'use',
              status: ok ? 'pass' : 'fail',
              fix,
              detail: `${what} is over ${limit}: needs a road at least ${c.minRoadM} m wide or a mass-transit station within 500 m. ${
                ok ? (road >= c.minRoadM ? `Road is ${m(road)} wide.` : 'Station within 500 m.') : `Widest road is ${m(road)}, no station within 500 m.`
              }`,
              cite: [this.zone.cite],
            });
          }
        }
      }

      const farCap = highRise ? Math.min(this.zone.far, MR33_FAR_CAP) : this.zone.far;
      checks.push({
        label: 'Floor area ratio', rule: 'far',
        status: total <= farCap * plot + 1 ? 'pass' : 'fail',
        detail: `${fmt(total / plot, 2)} of ${fmt(farCap)} : 1 (${m2(total)} of ${m2(farCap * plot)}; parking counted).`,
        cite: highRise ? [this.zone.cite, { source: 'mr33', clause: 'ข้อ 5' }] : [this.zone.cite],
      });
      checks.push({
        label: 'Open space ratio', rule: 'osr',
        status: open >= this.zone.osr * total - 1 ? 'pass' : 'fail',
        detail: `${m2(open)} open, ${fmt((open / total) * 100, 1)}% of floor area (needs ${fmt(this.zone.osr * 100)}%). Half of it planted, permeable ground: at least ${m2(open / 2)}.`,
        cite: [this.zone.cite],
      });
      if (highRise) {
        checks.push({
          label: 'Open ground (high-rise)', rule: 'open',
          status: open >= openShare * plot - 1 ? 'pass' : 'fail',
          detail: `${m2(open)}, ${fmt((open / plot) * 100)}% of the plot (needs ${fmt(openShare * 100)}%).`,
          cite: [{ source: 'mr33', clause: 'ข้อ 6' }],
        });
      } else {
        checks.push({
          label: 'Open ground', rule: 'open',
          status: open >= openShare * (s.maxFloorM2) - 1 ? 'pass' : 'fail',
          detail: `${m2(open)}; needs ${fmt(openShare * 100)}% of the largest floor (${m2(openShare * s.maxFloorM2)}).`,
          cite: [{ source: 'mr55', clause: 'ข้อ 33' }],
        });
      }
      if (this.main) {
        const far = this.main;
        checks.push({
          label: 'Height plane from the road', rule: 'height',
          status: 'pass',
          detail: `${m(height)} tall. Each point stays within 2 × its distance to the far side of ${roadName(far)} (${m(far.widthM, 0)} wide); upper floors step back from that edge where needed.`,
          cite: [{ source: 'mr55', clause: 'ข้อ 44, 46' }],
          cut: 'plane',
        });
      }
      const legal = legalSetbacks(this.input.edges, this.roads, regime);
      const roadLines = this.roads.map((r) => `${m(legal[r.edge])} from ${roadName(r)}`).join(', ');
      checks.push({
        label: 'Setbacks', rule: 'neighbour',
        status: 'pass',
        detail: highRise
          ? `6 m from every boundary and the road, which also leaves the 6 m fire-truck access around the building.${roadLines ? ` Road: ${roadLines}.` : ''}`
          : `${regime === 'lowRise' ? '2 m' : '3 m'} from neighbours (walls with windows).${roadLines ? ` Road: ${roadLines}.` : ''}`,
        cite: highRise
          ? [{ source: 'mr33', clause: 'ข้อ 3, 4' }, { source: 'mr55', clause: 'ข้อ 41' }]
          : [{ source: 'mr55', clause: 'ข้อ 41, 50' }],
      });
      if (highRise) {
        const needRoad = total > HUGE_BUILDING_M2 ? HUGE_BUILDING_ROAD_M : LARGE_BUILDING_ROAD_M;
        const ok = this.roads.find((r) => r.widthM >= needRoad && r.lengthM >= FRONTAGE_MIN_M);
        const widest = this.roads.reduce<Road | null>((b, r) => (!b || r.widthM > b.widthM ? r : b), null);
        // Below 23 m and 10,000 m² the high-rise rules stop applying.
        const midRise = floorsWhile(s, (f) => f.heightM < HIGH_RISE_M && f.totalM2 < EXTRA_LARGE_M2);
        // Widen the widest road the plot has enough frontage on; failing that, build under 23 m.
        const long = this.roads.filter((r) => r.lengthM >= FRONTAGE_MIN_M).reduce<Road | null>((b, r) => (!b || r.widthM > b.widthM ? r : b), null);
        const frontageFix: CheckFix | undefined = !(isHighRise || isExtraLarge) || ok
          ? undefined
          : long
            ? { edge: long.edge, widthM: needRoad, detail: `Set ${roadName(long)} to ${needRoad} m wide` }
            : midRise > 1
              ? { maxFloors: midRise, detail: `Build ${midRise} floors, under 23 m and 10,000 m²` }
              : undefined;
        checks.push({
          label: 'Road frontage (high-rise)', rule: 'highRise',
          status: !isHighRise && !isExtraLarge ? 'info' : ok ? 'pass' : 'fail',
          fix: frontageFix,
          detail: ok
            ? `${m(ok.lengthM)} along ${roadName(ok)}, ${m(ok.widthM, 0)} wide (needs ${FRONTAGE_MIN_M} m on a road at least ${needRoad} m wide).`
            : `Needs ${FRONTAGE_MIN_M} m of frontage on a public road at least ${needRoad} m wide. ${widest ? `Widest road: ${roadName(widest)}, ${m(widest.widthM, 0)}.` : 'No road.'}${
                !isHighRise && !isExtraLarge ? ' Applies only once the building is 23 m tall or 10,000 m².' : ''
              }`,
          cite: [{ source: 'mr33', clause: 'ข้อ 2' }],
        });
      } else {
        checks.push({
          label: 'Below the high-rise thresholds', rule: 'midRise',
          status: height < HIGH_RISE_M && total < EXTRA_LARGE_M2 ? 'pass' : 'fail',
          detail: `${m(height)} (under 23 m) and ${m2(total)} (under 10,000 m²), so the high-rise rules don't apply.`,
          cite: [{ source: 'mr33', clause: 'ข้อ 1' }],
          cut: 'cap',
        });
      }
      checks.push({
        label: 'Parking', rule: 'parking',
        status: s.parkingProvided >= s.parkingRequired ? 'pass' : 'fail',
        detail: `${fmt(s.parkingRequired)} spaces required, ${fmt(s.parkingProvided)} provided on ${s.parkingFloors} floor${s.parkingFloors === 1 ? '' : 's'} (≈${PARKING_SPACE_M2} m² per space).`,
        cite: [t.parkingCite],
      });
      if (t.eia && units != null) {
        const needs = units >= EIA_UNITS || usable >= EIA_AREA_M2;
        checks.push({
          label: 'Environmental impact assessment',
          status: 'info',
          detail: needs
            ? `Required: ${fmt(units)} ${t.unitWord} / ${m2(usable)} reaches 80 or 4,000 m².`
            : `Not required: ${fmt(units)} ${t.unitWord}, ${m2(usable)}.`,
          cite: [{ source: 'eia', clause: 'condominium / hotel thresholds' }],
        });
      }
    }

    if (s && legal && floorCap != null) {
      checks.push({
        label: 'Height set by you',
        status: 'info',
        detail: `Capped at ${floorCap} floors (${m(s.heightM)}). The rules allow ${legal.floorsAbove} floors and ${m2(legal.totalM2)}; this leaves ${m2(Math.max(0, legal.totalM2 - s.totalM2))} unbuilt.`,
        cite: [],
      });
    }
    if (s && highRise && this.input.towerPlateM2 != null) {
      const typical = Number.isFinite(t.towerPlateM2) ? `${m2(t.towerPlateM2)} is typical for ${t.name.toLowerCase()}` : `${t.name} usually fills the podium`;
      checks.push({
        label: 'Tower floor size set by you',
        status: 'info',
        detail: `Aiming for ${m2(this.input.towerPlateM2)} per tower floor (${typical}). Bigger floors use the same floor area in fewer storeys; the floor area ratio still caps the total.`,
        cite: [],
      });
    }
    const pass = checks.every((c) => c.status !== 'fail');
    const envelope = this.envelope(regime);
    const summary = !s
      ? 'Does not fit'
      : `${s.floorsAbove} floors · ${m(height, 0)} · ${m2(total)} total${units != null ? ` · ${fmt(units)} ${t.unitWord}` : ''}`;
    return {
      id,
      name: highRise ? 'High-rise on a parking podium' : 'Mid-rise under 23 m',
      summary,
      blocks: s?.blocks ?? [],
      envelope,
      cuts: this.cuts(regime, s?.blocks ?? [], envelope),
      heightM: height,
      floorsAbove: s?.floorsAbove ?? 0,
      legalFloors: legal?.floorsAbove ?? 0,
      towerPlateM2: highRise ? (this.input.towerPlateM2 ?? (Number.isFinite(t.towerPlateM2) ? t.towerPlateM2 : null)) : null,
      floorCap,
      parkingFloors: s?.parkingFloors ?? 0,
      totalM2: total,
      usableM2: usable,
      footprintM2: footprint,
      openM2: s ? open : plot,
      far: total / plot,
      units,
      parkingRequired: s?.parkingRequired ?? 0,
      parkingProvided: s?.parkingProvided ?? 0,
      checks,
      pass,
    };
  }

  rules(): RuleLine[] {
    const t = this.type;
    const z = this.zone;
    const lines: RuleLine[] = [
      { label: 'Zone', rule: 'zone', value: `${z.code} · ${z.name}`, cite: [z.cite] },
      { label: 'Floor area ratio', rule: 'far', value: `up to ${z.far} : 1 → ${m2(z.far * this.plotM2)}`, cite: [z.cite] },
      { label: 'Open space ratio', rule: 'osr', value: `open ground ≥ ${fmt(z.osr * 100)}% of total floor area, half of it planted`, cite: [z.cite] },
      {
        label: 'Open ground', rule: 'open',
        value: `≥ ${t.residential ? 30 : 10}% of the largest floor; ≥ ${t.residential ? 30 : 10}% of the plot once high-rise`,
        cite: [{ source: 'mr55', clause: 'ข้อ 33' }, { source: 'mr33', clause: 'ข้อ 6' }],
      },
    ];
    if (this.main) {
      const r = this.main;
      lines.push({
        label: 'Height', rule: 'height',
        value: `≤ 2 × distance to the far side of ${r.name ?? `edge ${r.edge + 1}`} (${m(r.widthM, 0)}${r.source === 'entered' ? '' : `, ${r.source}`}): ${m(2 * r.widthM, 0)} at the road edge, rising 2 m per metre back`,
        cite: [{ source: 'mr55', clause: 'ข้อ 44' }],
        cut: 'plane',
      });
    } else {
      lines.push({ label: 'Height', rule: 'height', value: 'set by the road: mark the edge that faces a public road', cite: [{ source: 'mr55', clause: 'ข้อ 44' }] });
    }
    if (this.roads.length) {
      const per = this.roads.map(
        (r) => `${m(roadSetback(r.widthM))} from ${r.name ?? `edge ${r.edge + 1}`} (${m(r.widthM, 0)} road${r.source === 'entered' ? '' : `, ${r.source}`})`,
      );
      lines.push({
        label: this.roads.length > 1 ? 'Road setbacks' : 'Road setback', rule: 'road',
        value: `${per.join('; ')}; 6 m once high-rise`,
        cite: [{ source: 'mr55', clause: 'ข้อ 41' }, { source: 'mr33', clause: 'ข้อ 4' }],
        cut: 'road',
      });
    }
    lines.push(
      {
        label: 'Neighbour setbacks', rule: 'neighbour',
        value: '2 m up to 9 m tall, 3 m up to 23 m, 6 m for high-rise (walls with windows)',
        cite: [{ source: 'mr55', clause: 'ข้อ 50' }, { source: 'mr33', clause: 'ข้อ 4' }],
        cut: 'neighbour',
      },
      { label: 'High-rise', rule: 'highRise', value: '≥ 23 m or ≥ 10,000 m²: 12 m of frontage on a road ≥ 10 m wide, 6 m fire access all round, FAR ≤ 10', cite: [{ source: 'mr33', clause: 'ข้อ 1–5' }] },
      { label: 'Mid-rise cap (design B)', rule: 'midRise', value: 'kept under 23 m and 10,000 m² so the high-rise rules don’t apply', cite: [{ source: 'mr33', clause: 'ข้อ 1' }], cut: 'cap' },
      { label: 'Parking', rule: 'parking', value: parkingRate(t), cite: [t.parkingCite] },
    );
    if (this.input.edges.some((e) => e.userSetbackM > 0)) {
      lines.push({ label: 'Your own setbacks', rule: 'user', value: 'from the plot editor, applied wherever larger than the legal ones', cite: [], cut: 'user' });
    }
    for (const c of z.conditions[t.id] ?? []) {
      lines.push({
        label: 'Zone condition', rule: 'use',
        value: `${t.name} over ${c.measure === 'rooms' ? `${c.above} rooms` : m2(c.above)}: road ≥ ${c.minRoadM} m or a station within 500 m`,
        cite: [z.cite],
      });
    }
    return lines;
  }

  assumptions(): string[] {
    const t = this.type;
    const out = [
      `Floor heights: ground ${m(t.groundFloorM)}, typical ${m(t.floorM)}, parking ${m(PARKING_FLOOR_M)}.`,
      `${fmt(PARKING_SPACE_M2)} m² of parking floor per space, aisles and ramps included.`,
      'Parking floors count toward the floor area ratio.',
      'Every wall has windows, so the larger setbacks apply.',
    ];
    if (t.unitM2) out.push(`Average ${t.unitWord === 'rooms' ? 'room' : 'unit'}: ${t.unitM2} m² net at ${fmt(t.efficiency * 100)}% efficiency.`);
    if (t.parking.kind === 'hotelHall') out.push(`Hall area taken as ${fmt(t.parking.hallShare * 100)}% of usable area.`);
    if (this.roads.some((r) => r.source === 'assumed')) out.push(`Front edges with no road found and no width entered are taken as a ${ASSUMED_ROAD_M} m soi.`);
    if (t.note) out.push(t.note);
    return out;
  }
}

function parkingRate(t: BuildingType): string {
  const p = t.parking;
  const large = `large buildings: at least 1 per ${PARKING_LARGE_M2} m²`;
  if (p.kind === 'perUnit') return `1 per unit of ${p.minUnitM2} m² or more; ${large}`;
  if (p.kind === 'perArea') return `1 per ${p.m2} m² from ${p.fromM2} m²; ${large}`;
  return `1 per ${p.m2PerSpace} m² of hall; ${large}`;
}

function polygonsArea(polygons: Vec[][][]): number {
  return polygons.reduce((s, [outer, ...holes]) => s + Math.abs(ringArea(outer)) - holes.reduce((h, r) => h + Math.abs(ringArea(r)), 0), 0);
}

function conditionMet(c: UseCondition, roadM: number, nearStation: boolean): boolean {
  return roadM >= c.minRoadM || (c.orStation && nearStation);
}

export function evaluate(input: RulesInput): Evaluation {
  const d = new Designer(input);
  return {
    zone: d.zone,
    type: d.type,
    plotAreaM2: d.plotM2,
    rules: d.rules(),
    designs: [d.design('A'), d.design('B')],
    assumptions: d.assumptions(),
  };
}

/** The parts of `rings` that don't lie on the plot boundary: where a setback line runs inside. */
function innerEdges(rings: Vec[][], plotRings: Vec[][]): [Vec, Vec][] {
  const onBoundary = (p: Vec) =>
    plotRings.some((r) => r.some((a, i) => pointSegDist(p, a, r[(i + 1) % r.length]) < 0.05));
  const out: [Vec, Vec][] = [];
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i];
      const b = r[(i + 1) % r.length];
      if (!onBoundary([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) out.push([a, b]);
    }
  }
  return out;
}

interface FloorTotals {
  heightM: number;
  totalM2: number;
  usableM2: number;
  unitAreaM2: number;
}

/** How many floors, from the ground up, keep `ok` true for the running totals (0 if the first breaks it). */
function floorsWhile(s: Stack, ok: (f: FloorTotals) => boolean): number {
  const f: FloorTotals = { heightM: 0, totalM2: 0, usableM2: 0, unitAreaM2: 0 };
  let n = 0;
  for (const b of s.blocks) {
    const step = (b.z1 - b.z0) / b.floors;
    for (let k = 0; k < b.floors; k++) {
      f.heightM = b.z0 + (k + 1) * step;
      f.totalM2 += b.areaM2;
      if (b.use !== 'parking') f.usableM2 += b.areaM2;
      if (b.use === 'use') f.unitAreaM2 += b.areaM2;
      if (!ok(f)) return n;
      n += 1;
    }
  }
  return n;
}
