import type { Vec } from '../editor/geometry';
import { type Base, type ShapeId, type Solid, plain, shapeBase, turnTogether } from './model';

type Part = Omit<Solid, 'id' | 'group'>;
const RAD = Math.PI / 180;
const times = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));

const part = (base: Base, height: number, at: Partial<Part> = {}): Part => ({ base, x: 0, y: 0, z: 0, height, ...plain, ...at });
const shape = (id: ShapeId, w: number, d: number, height: number, at?: Partial<Part>) => part(shapeBase(id, w, d), height, at);
const disc = (r: number, height: number, at?: Partial<Part>) => part({ kind: 'circle', r }, height, at);
const box = (w: number, d: number, height: number, at?: Partial<Part>) => shape('square', w, d, height, at);
/** A spot `r` out from the middle, facing outward. */
const out = (deg: number, r: number, ry = r) => ({ x: r * Math.cos(deg * RAD), y: ry * Math.sin(deg * RAD), turn: deg });

/** Three wings round a core, each step of the spiral a little shorter and reaching further out. */
const spire = (): Part[] => [
  ...times(15, (i) => {
    const [step, wing] = [Math.floor(i / 3), i % 3];
    const long = 21 + 9 * step;
    const wide = 23 - 2.2 * step;
    return box(long, wide, 262 - 14 * i, { ...out(90 + 120 * wing, long / 2 - 2), corner: wide / 2 });
  }),
  shape('hexagon', 26, 23, 288),
  disc(8.5, 316),
  disc(5, 346),
  disc(2.4, 384),
  disc(1, 420),
];

/** A rounded triangle, each floor turned and drawn in a little from the one below. */
const twist = (): Part[] => times(62, (i) => shape('triangle', 62 * 0.9915 ** i, 54 * 0.9915 ** i, 4, { z: 4 * i, turn: 2 * i, corner: 13 * 0.9915 ** i }));

/** Round floors that swell and then close to a point. */
const cone = (): Part[] => times(42, (i) => disc(Math.max(2, 23 * Math.sin((0.27 + (0.71 * i) / 41) * Math.PI) ** 0.62), 4, { z: 4 * i }));

/** Homes stacked like loose blocks: shifted more the higher they are. */
const stack = (): Part[] =>
  times(26, (i) => {
    const swing = (k: number) => Math.sin(i * k) * (2 + i * 0.24);
    return box(30 - (i % 3) * 3, 28 - ((i + 1) % 4) * 2, i % 4 === 3 ? 4 : 8, { x: swing(2.4), y: swing(1.7), z: times(i, (k) => (k % 4 === 3 ? 4 : 8)).reduce((a, b) => a + b, 0) });
  });

/** Three pairs of legs that lean together, under one long deck. */
const deck = (): Part[] => {
  const h = 150;
  const legs = times(3, (t) => times(20, (i) => [1, -1].map((side) => {
    const k = 1 - i / 19;
    const spread = side > 0 ? 7 + 25 * k ** 2.2 : 7 + 5 * k;
    return box(32, 13, h / 20, { x: (t - 1) * 62, y: -side * spread, z: (i * h) / 20 });
  })).flat()).flat();
  const hull = (l: number, w: number): Base => ({ kind: 'poly', pts: [[-l / 2, -w * 0.25], [-l * 0.36, -w / 2], [l * 0.28, -w / 2], [l / 2, 0], [l * 0.28, w / 2], [-l * 0.36, w / 2], [-l / 2, w * 0.25]] });
  return [
    ...legs,
    part(hull(196, 34), 3, { z: h, corner: 30, x: 6 }),
    part(hull(208, 40), 4, { z: h + 3, corner: 30, x: 6 }),
    box(110, 9, 0.8, { z: h + 7, y: -9, x: -8, corner: 4 }),
    ...times(5, (i) => disc(4.5 - (i % 2), 5 + (i % 3) * 2, { z: h + 7, x: -62 + i * 27, y: 7 })),
  ];
};

/** A bowl of fins whose rim rises and falls, over rings of seats. */
const stadium = (): Part[] => [
  box(74, 46, 0.4, { corner: 14 }),
  ...times(3, (ring) => times(40, (i) => box(7, 10 + ring * 1.4, 4 + ring * 5, { ...out(i * 9, 47 + ring * 7, 34 + ring * 7), turn: Math.atan2(Math.sin(i * 9 * RAD) * 47, Math.cos(i * 9 * RAD) * 34) / RAD }))).flat(),
  ...times(80, (i) => {
    const a = i * 4.5;
    return box(19, 1.5, 24 + 8 * Math.cos(2 * a * RAD), { ...out(a, 74, 61), turn: Math.atan2(Math.sin(a * RAD) * 74, Math.cos(a * RAD) * 61) / RAD });
  }),
];

/** Thin slices along a curve, their heights running in waves. */
const wave = (): Part[] => times(46, (i) => box(17, 4.6, 16 + 15 * (1 - Math.cos(i * 0.41)) * (0.6 + i / 60), { ...arc(205 + i * 2.05) }));
const arc = (deg: number) => {
  const [at, middle] = [out(deg, 128), out(251, 128)];
  return { ...at, x: at.x - middle.x, y: at.y - middle.y };
};

/** One bar per step, turned about a mast: its two ends draw a double spiral. */
const helix = (): Part[] => [
  disc(4.5, 142),
  ...times(58, (i) => box(38 - 0.18 * i, 6, 1.3, { z: 3 + i * 2.25, turn: i * 9, corner: 2.6 })),
  disc(15, 1.4, { z: 134 }),
  disc(18, 5, { z: 135.4 }),
  disc(12, 3, { z: 140.4 }),
  disc(1, 178),
];

/** Fingers that curve up and outward from one middle, no two next to each other as tall. */
const lotus = (): Part[] => [
  disc(46, 0.5),
  disc(15, 5),
  ...times(10, (p) => times(11, (i) => {
    const tall = 1.05 + 0.55 * Math.abs(Math.sin(p * 1.3 + 0.6));
    const k = i / 10;
    return box(15 - 5 * k, 13 + 2 * Math.sin(k * Math.PI) - 6 * k, 2.6 * tall, { ...out(p * 36, 9 + 27 * k ** 1.7), z: 4 + i * 2.6 * tall, corner: 3 });
  })).flat(),
];

/** Two legs that bend until they meet. */
const arch = (): Part[] =>
  times(30, (i) => [1, -1].map((side) => {
    const t = i / 29;
    const wide = 20 - 6 * t;
    return box(wide, 24 - 5 * t, 3.6, { x: side * (wide / 2 + 33 * Math.sqrt(1 - t ** 2.2) - 1), z: 3.6 * i });
  })).flat();

/** Low terraces with a courtyard. */
const terraces = (): Part[] => times(5, (i) => shape('court', 54 - i * 6, 42 - i * 5, 6.4, { z: 6.4 * i, corner: 4, y: i * -0.8 }));

/** Where each stands, seen from the usual corner: to the right of the middle, further back, and turned. */
const SITE: [parts: () => Part[], right: number, back: number, turn: number][] = [
  [spire, 0, 140, 0],
  [twist, 122, 112, 10],
  [cone, 196, 70, 0],
  [stack, -88, 150, 20],
  [deck, -165, 48, 24],
  [arch, 0, 30, 32],
  [helix, 78, 4, 0],
  [lotus, -28, -74, 12],
  [stadium, 92, -128, 32],
  [wave, -174, -92, 51],
  [terraces, 236, 0, 32],
  [terraces, 70, 218, 212],
];
const [RIGHT, BACK]: [Vec, Vec] = [[0.85, 0.527], [-0.527, 0.85]];
const PLATE_M = 1.2;

/** A whole district from the toolbar's shapes alone; each building is a group. */
export function skyline(): Omit<Solid, 'id'>[] {
  const plate: Omit<Solid, 'id'>[] = [box(560, 470, PLATE_M, { corner: 40, turn: 31.8, x: -14, y: 26 })];
  return plate.concat(
    SITE.flatMap(([parts, right, back, turn], n) => turnTogether(parts().map((p) => ({ ...p, id: 0 })), [0, 0], turn).map(({ id: _, ...s }) => ({ ...s, x: s.x + right * RIGHT[0] + back * BACK[0], y: s.y + right * RIGHT[1] + back * BACK[1], z: s.z + PLATE_M, group: n + 1 }))),
  );
}
