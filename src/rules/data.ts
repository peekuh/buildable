/**
 * Bangkok rules as data, each value tied to the clause it comes from. Sources (primary text):
 * - Bangkok Comprehensive Plan, Ministerial Regulation B.E. 2556 (still in force; its replacement
 *   is postponed to 2027).
 * - Ministerial Regulation 33 (B.E. 2535): high-rise and extra-large buildings.
 * - Ministerial Regulation 55 (B.E. 2543): open space, setbacks, height.
 * - Ministerial Regulation 7 (B.E. 2517) as amended by No. 64 (B.E. 2555): parking.
 * Links go to the Royal Gazette originals; copies are in docs/sources.
 */

export const SOURCES = {
  plan: { name: 'Bangkok Comprehensive Plan 2556 (Royal Gazette)', url: 'https://ratchakitcha.soc.go.th/documents/1969710.pdf' },
  mr33: { name: 'Ministerial Regulation 33 (2535) (Royal Gazette)', url: 'https://ratchakitcha.soc.go.th/documents/1624992.pdf' },
  mr55: { name: 'Ministerial Regulation 55 (2543) (Royal Gazette)', url: 'https://ratchakitcha.soc.go.th/documents/19247.pdf' },
  mr7: { name: 'Ministerial Regulation 7 (2517) (Royal Gazette)', url: 'https://ratchakitcha.soc.go.th/documents/1304859.pdf' },
  mr64: { name: 'Ministerial Regulation 64 (2555), amending MR7 (Royal Gazette)', url: 'https://ratchakitcha.soc.go.th/documents/1952330.pdf' },
  eia: { name: 'MNRE notification on projects requiring an EIA, 2561 (Royal Gazette)', url: 'https://ratchakitcha.soc.go.th/documents/17067321.pdf' },
} as const;

export type SourceId = keyof typeof SOURCES;

export interface Cite {
  source: SourceId;
  clause: string;
}

/** A road-or-station condition the plan puts on a use above a size. */
export interface UseCondition {
  /** The condition applies above this much floor area of the use (m²), or this many hotel rooms. */
  above: number;
  measure: 'area' | 'rooms';
  /** Met when the plot fronts a public road at least this wide (m) … */
  minRoadM: number;
  /** … or lies within 500 m of a mass-transit station. */
  orStation: boolean;
}

/**
 * The tool covers one zone: the Asok block is พ.5 on the Bangkok Comprehensive Plan 2556 land-use
 * sheet (red, label พ.๕-๓); ย.10 begins about 300 m east, towards Khlong Toei.
 */
export type ZoneId = 'P5';
export type BuildingTypeId = 'condo' | 'apartment' | 'office' | 'hotel' | 'retail';

export interface Zone {
  id: ZoneId;
  code: string;
  name: string;
  far: number;
  /** Open (uncovered) ground as a share of total floor area. */
  osr: number;
  cite: Cite;
  /** Conditions by building type; types not listed have none in this zone. */
  conditions: Partial<Record<BuildingTypeId, UseCondition[]>>;
}

export const ZONES: Record<ZoneId, Zone> = {
  P5: {
    id: 'P5',
    code: 'พ.5',
    name: 'Commercial, central business district',
    far: 10,
    osr: 0.03,
    cite: { source: 'plan', clause: 'ข้อ 22' },
    conditions: {
      hotel: [{ above: 80, measure: 'rooms', minRoadM: 12, orStation: true }],
      office: [{ above: 10_000, measure: 'area', minRoadM: 12, orStation: true }],
      retail: [{ above: 10_000, measure: 'area', minRoadM: 16, orStation: true }],
    },
  },
};

export type ParkingRule =
  /** Residential: 1 per unit when units are at least 60 m² (MR7 ข้อ 2(3), 3(1)(ค)). */
  | { kind: 'perUnit'; minUnitM2: number }
  /** 1 per `m2` of the use's area once it reaches `fromM2` (office ข้อ 3(1)(ฉ), store (จ)). */
  | { kind: 'perArea'; m2: number; fromM2: number }
  /** Hotel: 1 per 10 m² of hall (ข้อ 3(1)(ข)); the hall is taken as a share of usable area. */
  | { kind: 'hotelHall'; m2PerSpace: number; hallShare: number };

export interface BuildingType {
  id: BuildingTypeId;
  name: string;
  legalName: string;
  /** MR55 ข้อ 33 and MR33 ข้อ 6 split uses into residential (30%) and the rest (10%). */
  residential: boolean;
  floorM: number;
  groundFloorM: number;
  /** Net sellable or lettable share of a floor's area. */
  efficiency: number;
  /** Average unit / room size, m² net; null where units don't apply. */
  unitM2: number | null;
  unitWord: string | null;
  parking: ParkingRule;
  parkingCite: Cite;
  /** Largest tower floor plate the high-rise design aims for, m². */
  towerPlateM2: number;
  /** EIA applies to residential and hotel projects of 80 units / rooms or 4,000 m². */
  eia: boolean;
  note?: string;
}

export const BUILDING_TYPES: Record<BuildingTypeId, BuildingType> = {
  condo: {
    id: 'condo',
    name: 'Condominium',
    legalName: 'อาคารอยู่อาศัยรวม / อาคารชุด',
    residential: true,
    floorM: 3.0,
    groundFloorM: 4.5,
    efficiency: 0.75,
    unitM2: 35,
    unitWord: 'units',
    parking: { kind: 'perUnit', minUnitM2: 60 },
    parkingCite: { source: 'mr7', clause: 'ข้อ 2(3), 3(1)(ค), 3(1)(ซ)' },
    towerPlateM2: 1000,
    eia: true,
  },
  apartment: {
    id: 'apartment',
    name: 'Rental apartment',
    legalName: 'อาคารอยู่อาศัยรวม',
    residential: true,
    floorM: 3.0,
    groundFloorM: 4.5,
    efficiency: 0.75,
    unitM2: 30,
    unitWord: 'units',
    parking: { kind: 'perUnit', minUnitM2: 60 },
    parkingCite: { source: 'mr7', clause: 'ข้อ 2(3), 3(1)(ค), 3(1)(ซ)' },
    towerPlateM2: 900,
    eia: true,
    note: 'Same rules as a condominium; only the unit mix differs.',
  },
  office: {
    id: 'office',
    name: 'Office',
    legalName: 'สำนักงาน',
    residential: false,
    floorM: 4.0,
    groundFloorM: 5.0,
    efficiency: 0.8,
    unitM2: null,
    unitWord: null,
    parking: { kind: 'perArea', m2: 60, fromM2: 300 },
    parkingCite: { source: 'mr7', clause: 'ข้อ 2(6), 3(1)(ฉ), 3(1)(ซ)' },
    towerPlateM2: 2000,
    eia: false,
  },
  hotel: {
    id: 'hotel',
    name: 'Hotel',
    legalName: 'โรงแรม',
    residential: false,
    floorM: 3.2,
    groundFloorM: 5.0,
    efficiency: 0.7,
    unitM2: 32,
    unitWord: 'rooms',
    parking: { kind: 'hotelHall', m2PerSpace: 10, hallShare: 0.05 },
    // MR64 ข้อ 1 and 4 replaced MR7 ข้อ 2(2) and 3(1)(ข), the hotel parking rules.
    parkingCite: { source: 'mr64', clause: 'ข้อ 1, 4 (MR7 ข้อ 2(2), 3(1)(ข)); MR7 ข้อ 3(1)(ซ)' },
    towerPlateM2: 1000,
    eia: true,
    note: 'Open space at the 10% non-residential rate: a hotel is a public building, not a dwelling (assumption).',
  },
  retail: {
    id: 'retail',
    name: 'Retail / mall',
    legalName: 'การประกอบพาณิชยกรรม / ห้างสรรพสินค้า',
    residential: false,
    floorM: 5.0,
    groundFloorM: 5.5,
    efficiency: 1,
    unitM2: null,
    unitWord: null,
    parking: { kind: 'perArea', m2: 20, fromM2: 300 },
    parkingCite: { source: 'mr7', clause: 'ข้อ 2(5), 3(1)(จ), 3(1)(ซ)' },
    towerPlateM2: Infinity,
    eia: false,
  },
};

export const TYPE_ORDER: BuildingTypeId[] = ['condo', 'apartment', 'office', 'hotel', 'retail'];

/** Legal thresholds. */
export const HIGH_RISE_M = 23; // MR33 ข้อ 1
export const EXTRA_LARGE_M2 = 10_000; // MR33 ข้อ 1
export const MR33_FAR_CAP = 10; // MR33 ข้อ 5
export const MR33_SETBACK_M = 6; // MR33 ข้อ 3, 4
export const FRONTAGE_MIN_M = 12; // MR33 ข้อ 2
export const LARGE_BUILDING_ROAD_M = 10; // MR33 ข้อ 2, up to 30,000 m²
export const HUGE_BUILDING_ROAD_M = 18; // MR33 ข้อ 2, above 30,000 m²
export const HUGE_BUILDING_M2 = 30_000;
export const PARKING_LARGE_M2 = 120; // MR7 ข้อ 3(1)(ซ)
export const EIA_UNITS = 80;
export const EIA_AREA_M2 = 4_000;

/** Planning assumptions (not law), shown as such. */
export const PARKING_SPACE_M2 = 30; // one space with its share of aisles and ramps
export const PARKING_FLOOR_M = 3.0;
export const ASSUMED_ROAD_M = 6; // a front edge with no road found and no width entered
export const MIN_PLATE_M2 = 60; // smaller floors are not worth building
