import type { EdgeKind } from '../editor';
import { type Controls, type Vec, densifyEdge, edgePoint, pointSegDist } from '../editor/geometry';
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
import { type Base, FORM_NAMES, type FormId, Fields, type Scheme, floorsOf, formsFor, outsideM2, ringToLine, union } from './forms';
import { type Cell, coreFor, planFloor } from './layout';
import { type Plan, type PlanBlock, planBlocks } from './plan';
import type { Solid } from '../studio/model';
import { type Pose, type Section, pose, sectionsOf } from '../studio/own';
import { type Court, type Slice, Slicer, courtFor, ringsDifference } from './slice';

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
  /** The building form picked per design; absent means the type's most typical one that fits. */
  forms: Partial<Record<DesignId, FormId>>;
  /** Buildings the user has reshaped by hand, in the same local metres; they replace the form. */
  plans: Partial<Record<DesignId, Plan>>;
  /** A building made in the Studio, and where it stands: design C. */
  own: OwnInput | null;
}

export interface OwnInput extends Pose {
  key: string;
  solids: Solid[];
  parking: number;
}

export type BlockUse = 'ground' | 'parking' | 'use';

/** A run of identical floors: one prism from z0 to z1. */
export interface Block {
  z0: number;
  z1: number;
  rings: Vec[][];
  areaM2: number;
  /** 0 for a piece of a Studio building too thin to hold a floor. */
  floors: number;
  use: BlockUse;
  /** Extra distance added to every edge's setback for these floors (open-ground trim, tower step-in). */
  inset: number;
  /** The light court cut out of these floors, when they are too deep without one. */
  court: Court | null;
  /** The plan of each of these floors: rooms, corridor and core. Filled in for finished designs. */
  cells: Cell[];
}

/** Identical floors of the use, before they are placed in a stack. */
interface Run {
  floors: number;
  slice: Slice;
  /** Extra setback of these floors, on top of the design's own. */
  extra: number;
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

/** A and B are worked out from the rules; C is the user's own, from the Studio. */
export type DesignId = 'A' | 'B' | 'C';

/** A form this design can take, and how its floor area compares with the form that holds the most. */
export interface FormOption {
  id: FormId;
  name: string;
  floors: number;
  usableM2: number;
  /** Usable floor area as a share of the roomiest form's. */
  share: number;
}

export interface Design {
  id: DesignId;
  form: FormId;
  options: FormOption[];
  /** The building as blocks to reshape. */
  plan: Plan;
  /** Whether `plan` is the user's own work. */
  edited: boolean;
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
// Upper floors come in at most this many straight-sided parts: the tower, then set-backs on top.
const MAX_TIERS = 5;
const MIN_TIER_FLOORS = 2;
const MIN_TIER_SHARE = 0.35; // a set-back smaller than this share of the tower is not worth building
const TIER_COST = 0.01; // floor area given up for one set-back fewer
const SLENDER_M = 14; // thinner towers lose out: a corridor with rooms on one side only
const TOWER_HEIGHTS_TRIED = 12;
const MAX_TOWER_STEP_IN_M = 60;
// Homes and rooms on both sides of a corridor: about how deep a wing gets.
const WING_M = 18;
const COURT_MIN_WIDTH_M = 10;
const COURT_MIN_M2 = 120;
const COURT_MIN_KEPT = 0.95; // a court may cost this little of the floor area the rules allow
// Floors without homes: how they are drawn, not a rule. Everything but the lifts and stairs is in use.
const OPEN_FLOOR_SHARE = 0.88;
const BAY_M = { parking: 8, workspace: 9, shop: 12 };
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
  /** The placed volumes it was built from; absent for the `max` form. */
  placed?: Placed;
  /** Reshaped by the user. */
  plan?: Plan;
  /** The user's work, reshaped or their own: nothing about it is legal by construction. */
  free?: boolean;
}

/** Volumes and the base they stand on, at one spot on the plot. */
interface Placed {
  scheme: Scheme;
  base: Base;
}

/** The limits that don't depend on where the building stands. */
interface Caps {
  totalM2(footprintM2: number): number;
  usableM2: number;
  heightM: number;
  footprintM2: number;
}

const ALIGN_EDGES = 3; // edges whose direction a building may line up with
const SAME_ANGLE = (4 * Math.PI) / 180;
const SHORTLIST = 10; // placements worth finding the best podium for
const PODIUM_FLOORS = 3; // more parking floors than this start to count against a placement
const TYPICAL_SHARE = 0.35; // the typical form is shown first only if it holds this much of the roomiest one's floor area
const MIN_SHARE = 0.25; // forms that waste more of the plot than this aren't offered

class Designer {
  private readonly fields = new Map<DesignId, Fields>();
  private readonly spots = new Map<string, Placed | null>();
  readonly slicer: Slicer;
  readonly roads: Road[];
  readonly main: Road | null;
  readonly zone: Zone;
  readonly type: BuildingType;

  constructor(public input: RulesInput) {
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

  private caps(id: DesignId): Caps {
    const plot = this.plotM2;
    const highRise = id === 'A';
    const openShare = this.type.residential ? 0.3 : 0.1;
    const far = (highRise ? Math.min(this.zone.far, MR33_FAR_CAP) : this.zone.far) * plot;
    return {
      totalM2: (footprint) => Math.min(far, (plot - footprint) / this.zone.osr, highRise ? Infinity : EXTRA_LARGE_M2 - 1),
      usableM2: highRise ? Infinity : this.useCap(),
      heightM: highRise ? Infinity : HIGH_RISE_M - 0.01,
      // MR33 ข้อ 6: a share of the plot stays open; MR55 ข้อ 33: a share of the largest floor.
      footprintM2: highRise ? (1 - openShare) * plot - 1 : plot / (1 + openShare) - 1,
    };
  }

  /** The buildable ground gridded for placing forms, once per design. */
  private fieldsFor(id: DesignId): Fields {
    let f = this.fields.get(id);
    if (f) return f;
    const { pts, controls, edges } = this.input;
    const main = this.main;
    const chord = (i: number): Vec => [pts[(i + 1) % pts.length][0] - pts[i][0], pts[(i + 1) % pts.length][1] - pts[i][1]];
    const angles: number[] = [];
    const order = edges.map((_, i) => i).sort((a, b) => Number(b === main?.edge) - Number(a === main?.edge) || edges[b].lengthM - edges[a].lengthM);
    for (const i of order) {
      const [x, y] = chord(i);
      const a = Math.atan2(y, x);
      // A building's sides are square to each other, so directions repeat every 90°.
      const same = angles.some((b) => Math.abs((((a - b) % (Math.PI / 2)) + Math.PI * 0.75) % (Math.PI / 2) - Math.PI / 4) < SAME_ANGLE);
      if (!same) angles.push(a);
      if (angles.length === ALIGN_EDGES) break;
    }
    const e = main?.edge ?? 0;
    const road: Vec[] = [...densifyEdge(pts[e], pts[(e + 1) % pts.length], controls[e] ?? null), pts[(e + 1) % pts.length]];
    f = new Fields({
      region: this.slicer.slice(this.baseDistances(id === 'A' ? 'highRise' : 'midRise')).rings,
      angles,
      ceiling: (ring) => (main ? 2 * (ringToLine(ring, road) + main.widthM) : Infinity), // MR55 ข้อ 44
      maxFootprintM2: this.caps(id).footprintM2,
      type: this.type.id,
      tall: id === 'A',
    });
    this.fields.set(id, f);
    return f;
  }

  /** How tall the volumes can go on a base with this many parking floors; null when the base itself doesn't fit. */
  private rise(caps: Caps, s: Scheme, base: Base, parking: number, floorCap: number) {
    const t = this.type;
    const z = t.groundFloorM + parking * PARKING_FLOOR_M;
    const podium = base.areaM2 * (1 + parking);
    const total = caps.totalM2(base.areaM2) - 1;
    if (z > Math.min(base.ceilingM, caps.heightM) + 1e-9 || podium > total || base.areaM2 > caps.usableM2 || 1 + parking > floorCap) return null;
    const room = Math.min(total - podium, caps.usableM2 - base.areaM2);
    let n = Math.min(MAX_FLOORS, floorCap) - 1 - parking;
    n = Math.min(n, Math.floor((Math.min(caps.heightM, s.proportionM) - z) / t.floorM + 1e-9));
    for (const m of s.masses) if (!m.lower) n = Math.min(n, Math.floor((m.ceilingM - z) / t.floorM + 1e-9));
    n = Math.max(0, n);
    const above = (k: number) => s.masses.reduce((sum, m) => sum + m.areaM2 * floorsOf(s, m, k, z, t.floorM), 0);
    let m2 = above(n);
    while (n > 0 && m2 > room) m2 = above(--n);
    const usable = base.areaM2 + m2;
    const height = z + n * t.floorM;
    const units = t.unitM2 ? Math.floor((m2 * t.efficiency) / t.unitM2) : null;
    return {
      n,
      z,
      usable,
      provided: parking * Math.floor(base.areaM2 / PARKING_SPACE_M2),
      required: this.parkingRequired(usable, units, height, podium + m2, base.areaM2),
    };
  }

  /** The fewest parking floors that hold the cars, or as many as fit. */
  private park(caps: Caps, s: Scheme, base: Base, floorCap: number) {
    let best: { parking: number; r: NonNullable<ReturnType<Designer['rise']>> } | null = null;
    for (let parking = 0; parking <= MAX_PARKING_FLOORS; parking++) {
      const r = this.rise(caps, s, base, parking, floorCap);
      if (!r) break;
      best = { parking, r };
      if (r.provided >= r.required) break;
    }
    return best;
  }

  /** The best spot on the plot for a form, checked against the exact outlines the rules allow. */
  private place(id: DesignId, form: FormId): Placed | null {
    const key = `${id} ${form}`;
    let spot = this.spots.get(key);
    if (spot === undefined) this.spots.set(key, (spot = this.findPlace(id, form)));
    return spot;
  }

  private findPlace(id: DesignId, form: FormId): Placed | null {
    const caps = this.caps(id);
    const quick = this.fieldsFor(id)
      .schemes(form)
      .map((scheme) => {
        const areaM2 = scheme.masses.reduce((s, m) => s + m.areaM2, 0);
        const base: Base = { rings: [], areaM2, growth: 0, ceilingM: Math.min(...scheme.masses.map((m) => m.ceilingM)) };
        const dry = this.rise(caps, scheme, base, 0, Infinity);
        const parking = dry ? Math.min(PODIUM_FLOORS, Math.ceil(dry.required / Math.max(1, Math.floor(areaM2 / PARKING_SPACE_M2)))) : 0;
        const r = dry && (this.rise(caps, scheme, base, parking, Infinity) ?? dry);
        return { scheme, score: r && r.n >= 1 ? r.usable * scheme.fit : 0 };
      })
      .filter((q) => q.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, SHORTLIST);
    const full = quick.flatMap(({ scheme }) =>
      scheme.bases().flatMap((base) => {
        const parked = this.park(caps, scheme, base, Infinity);
        if (!parked || parked.r.n < 1) return [];
        const { parking, r } = parked;
        const neat = 1 - 0.006 * base.growth - 0.03 * Math.max(0, parking - PODIUM_FLOORS);
        return [{ placed: { scheme, base }, score: (r.provided >= r.required ? 1e9 : 0) + r.usable * scheme.fit * neat }];
      }),
    );
    full.sort((a, b) => b.score - a.score);
    return full.slice(0, SHORTLIST).find(({ placed }) => this.legal(id, placed))?.placed ?? null;
  }

  /** Whether every floor stays inside what the setbacks and the height rule leave at its level. */
  private legal(id: DesignId, placed: Placed): boolean {
    const distances = this.baseDistances(id === 'A' ? 'highRise' : 'midRise');
    const s = this.build(id, placed, Infinity);
    return !!s && s.blocks.every((b) => outsideM2(b.rings, this.slicer.slice(this.distances(distances, b.z1, 0)).rings) < 0.5);
  }

  /** The placed volumes as floors, up to a floor cap. */
  private build(id: DesignId, placed: Placed, floorCap: number): Stack | null {
    const t = this.type;
    const { scheme, base } = placed;
    const parked = this.park(this.caps(id), scheme, base, floorCap);
    if (!parked) return null;
    const { parking, r } = parked;
    const blocks: Block[] = [];
    const push = (z0: number, z1: number, rings: Vec[][], floors: number, use: BlockUse) =>
      blocks.push({ z0, z1, rings, areaM2: polygonsArea(rings.map((ring) => [ring])), floors, use, inset: 0, court: null, cells: [] });
    push(0, t.groundFloorM, base.rings, 1, 'ground');
    if (parking) push(t.groundFloorM, r.z, base.rings, parking, 'parking');
    const heights = scheme.masses.map((m) => floorsOf(scheme, m, r.n, r.z, t.floorM));
    let from = 0;
    for (const to of [...new Set(heights)].filter((h) => h > 0).sort((a, b) => a - b)) {
      push(r.z + from * t.floorM, r.z + to * t.floorM, union(scheme.masses.filter((_, i) => heights[i] >= to).map((m) => m.ring)), to - from, 'use');
      from = to;
    }
    const sum = (f: (b: Block) => number) => blocks.reduce((s, b) => s + f(b) * b.floors, 0);
    const units = t.unitM2 ? sum((b) => (b.use === 'use' ? this.unitsPerFloor(b.areaM2) : 0)) : null;
    const usableM2 = sum((b) => (b.use === 'parking' ? 0 : b.areaM2));
    const totalM2 = sum((b) => b.areaM2);
    const heightM = blocks[blocks.length - 1].z1;
    const maxFloorM2 = Math.max(...blocks.map((b) => b.areaM2));
    return {
      blocks,
      heightM,
      floorsAbove: 1 + parking + from,
      parkingFloors: parking,
      totalM2,
      usableM2,
      footprintM2: base.areaM2,
      maxFloorM2,
      parkingProvided: r.provided,
      parkingRequired: this.parkingRequired(usableM2, units, heightM, totalM2, maxFloorM2),
      units,
      inset: 0,
      placed,
    };
  }

  /** A design as blocks the user can take hold of. */
  private planOf(s: Stack | null): Plan {
    if (!s) return { blocks: [], parking: 0 };
    if (s.plan) return s.plan;
    const parking = s.parkingFloors;
    const blocks: PlanBlock[] = [];
    const add = (ring: Vec[], from: number, floors: number) => floors > 0 && blocks.push({ id: blocks.length, ring, from, floors });
    if (s.placed) {
      const { scheme, base } = s.placed;
      const t = this.type;
      const z = t.groundFloorM + parking * PARKING_FLOOR_M;
      const n = s.floorsAbove - 1 - parking;
      const heights = scheme.masses.map((m) => floorsOf(scheme, m, n, z, t.floorM));
      // A building with no podium of its own goes down to the ground in one piece.
      const own = base.areaM2 < scheme.masses.reduce((sum, m) => sum + m.areaM2, 0) + 1;
      if (!own) for (const r of base.rings) add(r, 0, 1 + parking);
      scheme.masses.forEach((m, i) => (own ? add(m.ring, 0, 1 + parking + heights[i]) : add(m.ring, 1 + parking, heights[i])));
      return { blocks, parking };
    }
    let level = 0;
    for (const b of s.blocks) {
      const last = blocks.filter((k) => k.from + k.floors === level);
      // The same outline carrying on upwards is the same block.
      if (last.length === b.rings.length && last.every((k, i) => k.ring === b.rings[i])) for (const k of last) k.floors += b.floors;
      else for (const r of b.rings) add(r, level, b.floors);
      level += b.floors;
    }
    return { blocks, parking };
  }

  /** The figures of a building the user reshaped. */
  private measure(plan: Plan): Stack | null {
    const blocks = planBlocks(plan, this.type);
    return blocks.length ? { ...this.figures(blocks, blocks[0].areaM2), plan } : null;
  }

  /** What floors placed by the user add up to. */
  private figures(blocks: Block[], footprintM2: number): Stack {
    const t = this.type;
    const sum = (f: (b: Block) => number) => blocks.reduce((s, b) => s + f(b) * b.floors, 0);
    const units = t.unitM2 ? sum((b) => (b.use === 'use' ? this.unitsPerFloor(b.areaM2) : 0)) : null;
    const usableM2 = sum((b) => (b.use === 'parking' ? 0 : b.areaM2));
    const totalM2 = sum((b) => b.areaM2);
    const heightM = blocks[blocks.length - 1].z1;
    const maxFloorM2 = Math.max(...blocks.map((b) => b.areaM2));
    return {
      blocks,
      heightM,
      floorsAbove: blocks.reduce((n, b) => n + b.floors, 0),
      parkingFloors: blocks.reduce((n, b) => n + (b.use === 'parking' ? b.floors : 0), 0),
      totalM2,
      usableM2,
      footprintM2,
      maxFloorM2,
      parkingProvided: sum((b) => (b.use === 'parking' ? Math.floor(b.areaM2 / PARKING_SPACE_M2) : 0)),
      parkingRequired: this.parkingRequired(usableM2, units, heightM, totalM2, maxFloorM2),
      units,
      inset: 0,
      free: true,
    };
  }

  /** How far a reshaped building passes the setbacks and the height rule, as the worst floor's area outside them, m². */
  private strays(s: Stack, regime: Regime): { setbackM2: number; heightM2: number } {
    if (!s.free) return { setbackM2: 0, heightM2: 0 };
    const base = this.baseDistances(regime);
    const clear = this.slicer.slice(this.distances(base, 0, 0, false)).rings;
    const worst = (f: (b: Block) => number) => Math.max(0, ...s.blocks.map(f));
    const setbackM2 = worst((b) => outsideM2(b.rings, clear));
    return { setbackM2, heightM2: worst((b) => outsideM2(b.rings, this.slicer.slice(this.distances(base, b.z1, 0)).rings) - outsideM2(b.rings, clear)) };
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

    const plateTarget = highRise ? (this.input.towerPlateM2 ?? t.towerPlateM2) : Infinity;

    // One stack with a given number of parking floors; 'full' when they don't fit, 'invalid' when
    // the result breaks MR55's open-ground rule.
    const build = (parkingFloors: number, court: Court | null): Stack | 'full' | 'invalid' => {
      const blocks: Block[] = [];
      const push = (z0: number, z1: number, s: Slice, use: BlockUse) => {
        const last = blocks[blocks.length - 1];
        if (last && last.use === use && last.rings === s.rings) {
          last.z1 = z1;
          last.floors += 1;
        } else blocks.push({ z0, z1, rings: s.rings, areaM2: s.areaM2, floors: 1, use, inset, court: null, cells: [] });
      };
      let z = t.groundFloorM;
      let total = ground.areaM2;
      let usable = ground.areaM2;
      let maxFloor = ground.areaM2;
      push(0, z, ground, 'ground');
      let capacity = 0;
      for (let k = 0; k < parkingFloors; k++) {
        const s = slice(z + PARKING_FLOOR_M, 0);
        if (s.areaM2 < MIN_PLATE_M2 || z + PARKING_FLOOR_M > heightCap || total + s.areaM2 > totalCap || 2 + k > floorCap) return 'full';
        push(z, z + PARKING_FLOOR_M, s, 'parking');
        z += PARKING_FLOOR_M;
        total += s.areaM2;
        maxFloor = Math.max(maxFloor, s.areaM2);
        capacity += Math.floor(s.areaM2 / PARKING_SPACE_M2);
      }
      let units = 0;
      let floors = 1 + parkingFloors;
      const runs = this.upperFloors({
        base,
        z,
        inset,
        court,
        plateTarget,
        maxFloors: Math.min(MAX_FLOORS, floorCap) - floors,
        maxM2: Math.min(totalCap - total, useCap - usable),
        maxZ: heightCap,
      });
      for (const { floors: n, slice: s, extra } of runs) {
        const z1 = z + n * t.floorM;
        blocks.push({ z0: z, z1, rings: s.rings, areaM2: s.areaM2, floors: n, use: 'use', inset: inset + extra, court, cells: [] });
        z = z1;
        total += n * s.areaM2;
        usable += n * s.areaM2;
        units += n * this.unitsPerFloor(s.areaM2);
        maxFloor = Math.max(maxFloor, s.areaM2);
        floors += n;
      }
      // MR55 ข้อ 33: open ground of at least a share of the largest floor.
      if (!highRise && open < openShare * maxFloor - 1e-6) return 'invalid';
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
        parkingRequired: this.parkingRequired(usable, t.unitM2 ? units : null, z, total, maxFloor),
        units: t.unitM2 ? units : null,
        inset,
      };
    };

    const parked = (court: Court | null): Stack | null => {
      const first = build(0, court);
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
        const s = build(p, court);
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
    };

    const solid = parked(null);
    const court = solid && this.courtFor(solid);
    const withCourt = court ? parked(court) : null;
    return withCourt && solid && withCourt.usableM2 >= COURT_MIN_KEPT * solid.usableM2 && withCourt.parkingProvided >= Math.min(withCourt.parkingRequired, solid.parkingProvided) ? withCourt : solid;
  }

  /** Whole homes or rooms on one floor: the reported count and the drawn layout both come from this. */
  unitsPerFloor(floorM2: number): number {
    return this.type.unitM2 ? Math.floor((floorM2 * this.type.efficiency) / this.type.unitM2) : 0;
  }

  /** A court for homes and rooms, which all need a window; offices and shops can be deep. */
  private courtFor(s: Stack): Court | null {
    const first = s.blocks.find((b) => b.use === 'use');
    if (!this.type.unitM2 || !first) return null;
    return courtFor({ rings: first.rings, areaM2: first.areaM2 }, this.inward(), WING_M, COURT_MIN_WIDTH_M, COURT_MIN_M2);
  }

  /** The direction from the main road into the plot. */
  private inward(): Vec {
    const { pts } = this.input;
    const i = this.main?.edge ?? 0;
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const side = ringArea(pts) > 0 ? 1 : -1;
    return [(-side * (b[1] - a[1])) / l, (side * (b[0] - a[0])) / l];
  }

  /**
   * The floors above the ground and parking, as a straight tower with set-backs on top.
   *
   * The road-height rule leaves less room the higher a floor is. Following it floor by floor makes
   * a wedge nobody would build, so the tower stands as far back as its own top floor must, and
   * goes straight up from there. Every height is tried for it; whatever still fits above steps
   * back once or twice more. Areas are estimated for the search and cut exactly for the winner.
   */
  private upperFloors(o: { base: number[]; z: number; inset: number; court: Court | null; plateTarget: number; maxFloors: number; maxM2: number; maxZ: number }): Run[] {
    const h = this.type.floorM;
    const mask = o.court && this.slicer.courtMask(o.court);
    const at = (n: number, extra: number) => this.distances(o.base, o.z + n * h, o.inset + extra);
    const floor = (n: number, extra: number) => this.slicer.estimate(at(n, extra), mask);
    const area = (n: number, extra: number) => floor(n, extra).m2;
    let most = Math.min(o.maxFloors, Math.floor((o.maxZ - o.z) / h + 1e-9));
    // Floors only shrink with height, so the last one worth building can be bisected.
    if (most > 0 && area(most, 0) < MIN_PLATE_M2) {
      let lo = 0;
      let hi = most;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (area(mid, 0) >= MIN_PLATE_M2) lo = mid;
        else hi = mid;
      }
      most = lo;
    }
    if (most < 1) return [];

    interface Form {
      extra: number;
      floors: number[];
      plateM2: number;
      m2: number;
      score: number;
    }
    const form = (n: number): Form | null => {
      // The smallest step-in that brings the tower's floor down to the size aimed for.
      let extra = 0;
      if (Number.isFinite(o.plateTarget) && area(n, 0) > o.plateTarget) {
        let lo = 0;
        let hi = MAX_TOWER_STEP_IN_M * 2;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (area(n, mid / 2) > o.plateTarget) lo = mid;
          else hi = mid;
        }
        extra = hi / 2;
      }
      const { m2: plateM2, widthM } = floor(n, extra);
      if (plateM2 < MIN_PLATE_M2) return null;
      const floors = [Math.min(n, Math.floor(o.maxM2 / plateM2))];
      if (floors[0] < 1) return null;
      let m2 = floors[0] * plateM2;
      let top = floors[0];
      while (floors[0] === n && floors.length < MAX_TIERS) {
        let best = { n: 0, m2: 0 };
        const room = most - top;
        const step = Math.max(1, Math.floor(room / TOWER_HEIGHTS_TRIED));
        for (let k = MIN_TIER_FLOORS; k <= room; k += step) {
          const a = area(top + k, extra);
          if (a < Math.max(MIN_PLATE_M2, MIN_TIER_SHARE * plateM2)) break;
          const fits = Math.min(k, Math.floor((o.maxM2 - m2) / a));
          if (fits >= MIN_TIER_FLOORS && fits * a > best.m2) best = { n: fits, m2: fits * a };
        }
        if (!best.n) break;
        floors.push(best.n);
        m2 += best.m2;
        top += best.n;
      }
      return { extra, floors, plateM2, m2, score: m2 * (1 - TIER_COST * (floors.length - 1)) * Math.min(1, widthM / SLENDER_M) };
    };

    const forms = new Map<number, Form | null>();
    const tryHeight = (n: number) => {
      if (n >= 1 && n <= most && !forms.has(n)) forms.set(n, form(n));
    };
    const pick = (): [number, Form] | null => {
      let found = [...forms].filter((f): f is [number, Form] => !!f[1]);
      // A tower size the user asked for comes before the most floor area.
      if (this.input.towerPlateM2 != null) {
        const widest = Math.max(...found.map(([, f]) => f.plateM2));
        found = found.filter(([, f]) => f.plateM2 >= 0.95 * widest);
      }
      return found.reduce<[number, Form] | null>((b, f) => (!b || f[1].score > b[1].score ? f : b), null);
    };
    const step = Math.max(1, Math.ceil(most / TOWER_HEIGHTS_TRIED));
    for (let n = most; n >= 1; n -= step) tryHeight(n);
    const near = pick();
    if (!near) return [];
    for (let d = Math.ceil(step / 2); d >= 1 && step > 1; d = d > 1 ? Math.ceil(d / 2) : 0) {
      const at0 = pick()![0];
      tryHeight(at0 - d);
      tryHeight(at0 + d);
    }
    const [n, best] = pick()!;

    // The winner, cut exactly. Estimates can be a floor out, so floors are dropped to fit.
    const runs: Run[] = [];
    let left = o.maxM2;
    let top = 0;
    for (const [i, floors] of best.floors.entries()) {
      const most = i === 0 ? n : floors; // the exact floor can be smaller than estimated, so more may fit
      const upTo = top + most;
      const slice = this.slicer.shape(this.slicer.slice(at(upTo, best.extra)), o.court);
      const fits = slice.areaM2 < MIN_PLATE_M2 ? 0 : Math.min(most, Math.floor((left + 1e-6) / slice.areaM2));
      if (fits < 1) break;
      runs.push({ floors: fits, slice, extra: best.extra });
      left -= fits * slice.areaM2;
      top += fits;
      if (fits < most) break;
    }
    return runs;
  }

  design(id: DesignId): Design {
    const most = this.best(id, Infinity);
    const spots = new Map<FormId, Placed>();
    const found: FormOption[] = [];
    const parks = (s: Stack) => s.parkingProvided >= s.parkingRequired;
    const option = (form: FormId, s: Stack) =>
      found.push({ id: form, name: FORM_NAMES[form], floors: s.floorsAbove, usableM2: s.usableM2, share: 1 });
    for (const form of formsFor(this.type.id, id === 'A')) {
      const spot = this.place(id, form);
      const s = spot && this.build(id, spot, Infinity);
      if (!spot || !s || (!parks(s) && (!most.stack || parks(most.stack)))) continue;
      spots.set(form, spot);
      option(form, s);
    }
    if (most.stack) option('max', most.stack);
    const roomiest = Math.max(...found.map((o) => o.usableM2));
    for (const o of found) o.share = o.usableM2 / roomiest;
    const options = found.filter((o) => o.share >= MIN_SHARE || o.id === 'max');
    const placed = options.filter((o) => o.id !== 'max');
    const typical = placed.find((o) => o.share >= TYPICAL_SHARE) ?? placed[0];
    const wanted = this.input.forms[id];
    const form = options.find((o) => o.id === wanted)?.id ?? typical?.id ?? 'max';
    const spot = spots.get(form);
    const regime: Regime = id === 'A' ? 'highRise' : 'midRise';
    const plan = this.input.plans[id];
    const make = (floorCap: number) => (plan ? { stack: this.measure(plan), regime } : spot ? { stack: this.build(id, spot, floorCap), regime } : this.best(id, floorCap));

    const legal = make(Infinity);
    const cap = plan ? null : this.input.maxFloors[id];
    const capped = cap == null || !legal.stack || cap >= legal.stack.floorsAbove ? null : Math.max(1, Math.round(cap));
    const built = capped == null ? legal : make(capped);
    const design = this.describe(id, built.regime, built.stack, legal.stack, capped);
    design.form = form;
    design.options = options;
    design.plan = this.planOf(built.stack);
    design.edited = !!plan;
    if (plan) for (const c of design.checks) c.fix = c.fix && 'maxFloors' in c.fix ? undefined : c.fix; // floors are the user's to change
    else this.verifyFixes(id, design, legal.stack, make);
    this.plan(design.blocks);
    return design;
  }

  private cut: { key: string; sections: Section[]; coversM2: number; cells: Map<Section, Cell[]> } | null = null;

  /** The user's own building, held to the rules its height puts it under. */
  own(o: OwnInput): Design | null {
    const key = `${o.key} ${o.parking}`;
    // Cutting it into floors and rooms is the slow part, and moving it changes neither.
    if (this.cut?.key !== key) this.cut = { key, ...sectionsOf(o.solids, o.parking), cells: new Map() };
    const { sections, coversM2, cells } = this.cut;
    if (!sections.length) return null;
    const place = (rings: Vec[][]) => rings.map((r) => r.map((p) => pose(o, p)));
    const blocks = sections.map((s): Block => ({ ...s, rings: place(s.rings), inset: 0, court: null, cells: [] }));
    const stack = this.figures(blocks, coversM2);
    const regime: Regime = stack.heightM >= HIGH_RISE_M || stack.totalM2 >= EXTRA_LARGE_M2 ? 'highRise' : stack.heightM > 9 ? 'midRise' : 'lowRise';
    const design = this.describe('C', regime, stack, stack, null);
    design.edited = true;
    for (const c of design.checks) if (c.fix && 'maxFloors' in c.fix) c.fix = undefined;
    const floors = sections.filter((s) => s.floors > 0);
    const flat = floors.map((s): Block => ({ ...s, inset: 0, court: null, cells: cells.get(s) ?? [] }));
    // The lobby faces the road, so the ground floor depends on where the building stands.
    const missing = flat.filter((b) => !b.cells.length || b.use === 'ground');
    this.plan(missing, flat.at(-1), o);
    floors.forEach((s, i) => cells.set(s, flat[i].cells));
    blocks.forEach((b, i) => (b.cells = (cells.get(sections[i]) ?? []).map((c) => ({ ...c, rings: place(c.rings) }))));
    return design;
  }

  /** Draws the floor plans: as many homes or rooms per floor as the design counts. */
  private plan(blocks: Block[], top = blocks.at(-1), at?: Pose) {
    const t = this.type;
    if (!top) return;
    const share = (b: Block) => (b.use === 'use' && t.efficiency < 1 ? t.efficiency : OPEN_FLOOR_SHARE);
    const core = coreFor(top.rings, share(top));
    const { pts, controls } = this.input;
    const e = this.main?.edge ?? 0;
    const road = edgePoint(pts[e], pts[(e + 1) % pts.length], controls[e] ?? null, 0.5);
    const door = at ? pose({ x: 0, y: 0, turn: -at.turn }, [road[0] - at.x, road[1] - at.y]) : road;
    for (const b of blocks) {
      const homes = b.use === 'use' && t.unitM2 != null;
      const kind = b.use === 'parking' ? 'parking' : b.use === 'use' && t.id === 'office' ? 'workspace' : 'shop';
      b.cells = planFloor(
        {
          rings: b.rings,
          efficiency: share(b),
          units: homes ? this.unitsPerFloor(b.areaM2) : null,
          unitM2: homes ? t.unitM2 : null,
          kind,
          bayM: BAY_M[kind],
          lobbyAt: b.use === 'ground' ? door : null,
        },
        core,
      );
    }
  }

  /**
   * A floor cap estimated from the design as built can fall short: with fewer floors the design is
   * rebuilt (fewer parking floors, more of the use). Rebuild it at the suggested cap, lowering the
   * cap until the check passes; drop the fix when no cap does.
   */
  private verifyFixes(id: DesignId, design: Design, legal: Stack | null, make: (floorCap: number) => { stack: Stack | null; regime: Regime }) {
    for (const check of design.checks) {
      const fix = check.fix;
      if (check.status !== 'fail' || !fix || !('maxFloors' in fix)) continue;
      check.fix = undefined;
      for (let n = fix.maxFloors; n >= 1; n--) {
        const trial = make(n);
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
    let worse = 0;
    for (const inset of TRIAL_INSETS) {
      const s = this.stack(id, regime, inset, floorCap);
      if (!s) continue;
      if (!best || score(s) > score(best) + 0.5) {
        best = s;
        worse = 0;
      } else if (id === 'A' && ++worse === 2) break; // freeing yet more ground only shrinks a tower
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
      } else out.push({ z0: z, z1, rings: s.rings, areaM2: s.areaM2, floors: 1, use: 'use', inset: 0, court: null, cells: [] });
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
  cuts(id: DesignId, regime: Regime, stack: Stack | null, envelope: Block[]): Partial<Record<CutId, Cut>> {
    const blocks = stack?.blocks ?? [];
    const placed = stack?.placed;
    const free = !!stack && (!!placed || !!stack.free);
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
      if (free) return { blocks: out, removedM2 }; // placed volumes keep clear of a setback, they aren't cut by it
      for (const b of blocks) {
        // A block's floors all take the outline its top floor needs.
        const kept = this.slicer.slice(this.distances(full, b.z1, b.inset));
        const wider = this.slicer.slice(this.distances(without, b.z1, b.inset, plane));
        if (wider.rings === kept.rings) continue;
        const as = (s: Slice) => (b.use === 'use' ? this.slicer.shape(s, b.court) : s).rings;
        const polygons = ringsDifference(as(wider), as(kept));
        const area = polygonsArea(polygons);
        if (area <= 0.5) continue;
        out.push({ z0: b.z0, z1: b.z1, polygons, floors: b.floors });
        removedM2 += area * b.floors;
      }
      return { blocks: out, removedM2 };
    };

    const out: Partial<Record<CutId, Cut>> = {};
    for (const [id, rule] of Object.entries(setbackRules) as [CutId, { without: number[]; alone: number[] }][]) {
      const line = innerEdges(this.slicer.slice(rule.alone).rings, plotRings);
      out[id] = { ...trims(rule.without, true), line };
    }
    if (this.main) out.plane = { ...(placed && stack ? this.loweredBy(id, placed, stack) : trims(full, false)), line: [] };
    if (regime !== 'highRise' && envelope.length) {
      const top = envelope[envelope.length - 1];
      out.cap = { blocks: [{ z0: HIGH_RISE_M, z1: HIGH_RISE_M, polygons: top.rings.map((r) => [r]), floors: 1 }], removedM2: 0, line: [] };
    }
    return out;
  }

  /** What the height rule takes off placed volumes: the floors they would have without it. */
  private loweredBy(id: DesignId, { scheme, base }: Placed, s: Stack): { blocks: CutBlock[]; removedM2: number } {
    const h = this.type.floorM;
    const free: Scheme = { ...scheme, masses: scheme.masses.map((m) => ({ ...m, ceilingM: Infinity })) };
    const r = this.rise(this.caps(id), free, base, s.parkingFloors, Infinity);
    if (!r) return { blocks: [], removedM2: 0 };
    const n = Math.round((s.heightM - r.z) / h);
    const blocks: CutBlock[] = [];
    let removedM2 = 0;
    scheme.masses.forEach((m, i) => {
      const kept = floorsOf(scheme, m, n, r.z, h);
      const wanted = floorsOf(free, free.masses[i], r.n, r.z, h);
      if (wanted <= kept) return;
      blocks.push({ z0: r.z + kept * h, z1: r.z + wanted * h, polygons: [[m.ring]], floors: wanted - kept });
      removedM2 += (wanted - kept) * m.areaM2;
    });
    return { blocks, removedM2 };
  }

  private describe(id: DesignId, regime: Regime, s: Stack | null, legal: Stack | null, floorCap: number | null): Design {
    const t = this.type;
    const plot = this.plotM2;
    const highRise = regime === 'highRise';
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
    const stray = s ? this.strays(s, regime) : { setbackM2: 0, heightM2: 0 };
    const TINY_M2 = 0.5;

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
            const under = this.floorsWhile(s, (f) => (c.measure === 'rooms' ? f.units : f.usableM2) <= c.above);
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
          status: stray.heightM2 < TINY_M2 ? 'pass' : 'fail',
          detail: `${m(height)} tall.${stray.heightM2 < TINY_M2 ? '' : ` ${m2(stray.heightM2)} of its worst floor is over the limit.`} Each point stays within 2 × its distance to the far side of ${roadName(far)} (${m(far.widthM, 0)} wide); upper floors step back from that edge where needed.`,
          cite: [{ source: 'mr55', clause: 'ข้อ 44, 46' }],
          cut: 'plane',
        });
      }
      const legal = legalSetbacks(this.input.edges, this.roads, regime);
      const roadLines = this.roads.map((r) => `${m(legal[r.edge])} from ${roadName(r)}`).join(', ');
      checks.push({
        label: 'Setbacks', rule: 'neighbour',
        status: stray.setbackM2 < TINY_M2 ? 'pass' : 'fail',
        detail: (stray.setbackM2 < TINY_M2 ? '' : `Up to ${m2(stray.setbackM2)} of a floor stands in the setbacks. `) + (highRise
          ? `6 m from every boundary and the road, which also leaves the 6 m fire-truck access around the building.${roadLines ? ` Road: ${roadLines}.` : ''}`
          : `${regime === 'lowRise' ? '2 m' : '3 m'} from neighbours (walls with windows).${roadLines ? ` Road: ${roadLines}.` : ''}`),
        cite: highRise
          ? [{ source: 'mr33', clause: 'ข้อ 3, 4' }, { source: 'mr55', clause: 'ข้อ 41' }]
          : [{ source: 'mr55', clause: 'ข้อ 41, 50' }],
      });
      if (highRise) {
        const needRoad = total > HUGE_BUILDING_M2 ? HUGE_BUILDING_ROAD_M : LARGE_BUILDING_ROAD_M;
        const ok = this.roads.find((r) => r.widthM >= needRoad && r.lengthM >= FRONTAGE_MIN_M);
        const widest = this.roads.reduce<Road | null>((b, r) => (!b || r.widthM > b.widthM ? r : b), null);
        // Below 23 m and 10,000 m² the high-rise rules stop applying.
        const midRise = this.floorsWhile(s, (f) => f.heightM < HIGH_RISE_M && f.totalM2 < EXTRA_LARGE_M2);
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
        detail: `Capped at ${floorCap} floors (${m(s.heightM)}). ${s.placed ? 'This form can reach' : 'The rules allow'} ${legal.floorsAbove} floors and ${m2(legal.totalM2)}; this leaves ${m2(Math.max(0, legal.totalM2 - s.totalM2))} unbuilt.`,
        cite: [],
      });
    }
    if (s && id === 'A' && !s.placed && this.input.towerPlateM2 != null) {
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
      form: 'max',
      options: [],
      plan: { blocks: [], parking: 0 },
      edited: false,
      name: id === 'C' ? 'Yours' : highRise ? 'High-rise' : 'Mid-rise',
      summary,
      blocks: s?.blocks ?? [],
      envelope,
      cuts: this.cuts(id, regime, s, envelope),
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

  /** How many floors, from the ground up, keep `ok` true for the running totals (0 if the first breaks it). */
  private floorsWhile(s: Stack, ok: (f: FloorTotals) => boolean): number {
    const f: FloorTotals = { heightM: 0, totalM2: 0, usableM2: 0, units: 0 };
    let n = 0;
    for (const b of s.blocks) {
      const step = (b.z1 - b.z0) / b.floors;
      for (let k = 0; k < b.floors; k++) {
        f.heightM = b.z0 + (k + 1) * step;
        f.totalM2 += b.areaM2;
        if (b.use !== 'parking') f.usableM2 += b.areaM2;
        if (b.use === 'use') f.units += this.unitsPerFloor(b.areaM2);
        if (!ok(f)) return n;
        n += 1;
      }
    }
    return n;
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
      'Building forms are starting points: the outlines, floors and areas are what the rules are checked on.',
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

/**
 * The last plot worked on. Finding spots for forms is the slow part and depends only on the plot
 * and its rules, so picking a form or reshaping a block reuses them.
 */
let last: { key: string; designer: Designer; made: { key: string; designs: Design[] } | null } | null = null;

export function evaluate(input: RulesInput): Evaluation {
  const { maxFloors, forms, plans, towerPlateM2, own, ...site } = input;
  const key = JSON.stringify(site);
  if (last?.key !== key) last = { key, designer: new Designer(input), made: null };
  last.designer.input = input;
  const d = last.designer;
  const made = JSON.stringify([maxFloors, forms, plans, towerPlateM2]);
  if (last.made?.key !== made) last.made = { key: made, designs: [d.design('A'), d.design('B')] };
  const mine = own && d.own(own);
  return {
    zone: d.zone,
    type: d.type,
    plotAreaM2: d.plotM2,
    rules: d.rules(),
    designs: mine ? [...last.made.designs, mine] : last.made.designs,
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
  units: number;
}
