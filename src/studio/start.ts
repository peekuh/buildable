import { loadMap, loadNearby, loadSolids, saveMap, saveSolids } from '../app/saved';
import type { LngLat } from '../editor/contract';
import { type Vec, densifyEdge, frameAt, localPlot, toLngLat, toLocal } from '../editor/geometry';
import { type Solid, bounds, boxAround, fromOutline, nextGroup, nextId, placed, renumber, shift, turnTogether } from './model';
import { type Own, alongRoad, buildingsOf, centreOf, middleOf, near, ownFrom, pose } from './own';

/** The plot from the map as it lies on the Studio's grid. */
export interface PlotHere {
  /** The spot on the grid that stands at `at` on the map, and how the grid is turned there. */
  anchor: Vec;
  at: LngLat;
  turn: number;
  outline: Vec[];
  /** The sides along a road. */
  roads: Vec[][];
  /** Real buildings beside it. */
  around: { ring: Vec[]; base: number; top: number }[];
}

interface Start {
  solids: Solid[];
  picked: number[];
  plot: PlotHere | null;
  /** Came from the map to work on one building: the picked one. */
  opened: boolean;
  /** Parking floors that building has on the map. */
  parking: number;
}

const SITE_KEY = 'buildable-site';
const APART_M = 40;
const AROUND_M = 150; // farther off, they were saved for another plot

/** Whether the Studio still has the building on the map, though maybe changed since. */
const stillHere = (own: Own, solids: Solid[]) =>
  own.solids.some((o) => solids.some((s) => s.id === o.id && Math.abs(s.x - o.x - own.anchor[0]) < 0.01 && Math.abs(s.y - o.y - own.anchor[1]) < 0.01 && Math.abs(s.height - o.height) < 0.01));

function begin(): Start {
  const map = loadMap();
  const opened = new URLSearchParams(location.search).has('open');
  let solids = loadSolids();
  if (opened) history.replaceState(null, '', location.pathname);
  if (!map.plot?.closed) return { solids, picked: [], plot: null, opened: false, parking: 0 };

  const { pts, controls } = localPlot(map.plot);
  const frame = frameAt(map.plot.vertices[0]);
  const own = map.choices.own?.at ? map.choices.own : null;
  const mine = own && map.choices.design === 'C' ? own : null;
  const size = bounds(pts);

  // Where the plot lies: under the building it carries, where it lay last time, or on a free spot.
  const free = (): Vec => {
    if (!solids.length) return [0, 0];
    const { min, max } = boxAround(solids);
    const clear = min[0] > size.w / 2 || max[0] < -size.w / 2 || min[1] > size.d / 2 || max[1] < -size.d / 2;
    return clear ? [0, 0] : [Math.ceil(max[0] + APART_M + size.w / 2), 0];
  };
  const middle = toLngLat(frame, centreOf(pts));
  // Its road runs along the grid, so what is drawn straight here stands straight on the plot.
  const road = Math.max(0, map.plot.edgeKinds.indexOf('front'));
  const straight = alongRoad(pts[road], pts[(road + 1) % pts.length]);
  let where: Pick<PlotHere, 'anchor' | 'at' | 'turn'>;
  let picked: number[] = [];
  const parking = (opened && map.open ? map.open.parking : mine?.parking) ?? 0;
  if (opened && map.open) {
    where = { anchor: free(), at: middle, turn: straight };
    // Turned into the outlines themselves, so their width and depth read along the grid.
    const made = shift(turnTogether(renumber(map.open.solids, solids), [0, 0], -straight), [...where.anchor, 0]).map((s) =>
      s.base.kind === 'poly' ? { ...fromOutline(s.id, s.base.pts.map((p) => placed(s, p)), s.z, s.height), group: s.group } : s,
    );
    solids = [...solids, ...made];
    picked = made.map((s) => s.id);
  } else if (own && stillHere(own, solids)) {
    where = own as Own & { at: LngLat };
    if (opened) picked = solids.filter((s) => own.solids.some((o) => o.id === s.id)).map((s) => s.id);
  } else if (opened && mine) {
    where = { anchor: free(), at: mine.at!, turn: mine.turn };
    const group = mine.solids.length > 1 ? nextGroup(solids) : undefined;
    const first = nextId(solids);
    const made = shift(mine.solids, [...where.anchor, 0]).map((s, i) => ({ ...s, id: first + i, group: s.group === undefined ? group : group! + s.group }));
    solids = [...solids, ...made];
    picked = made.map((s) => s.id);
  } else {
    let last: Pick<PlotHere, 'anchor' | 'at' | 'turn'> | null = null;
    try {
      last = JSON.parse(localStorage.getItem(SITE_KEY) ?? 'null');
    } catch {
      // Not ours to read: start afresh.
    }
    where = last?.at && near(pts, toLocal(frame, last.at)) ? last : { anchor: free(), at: middle, turn: straight };
  }
  const { anchor, at, turn } = where;
  localStorage.setItem(SITE_KEY, JSON.stringify({ anchor, at, turn }));
  if (opened) {
    saveSolids(solids);
    saveMap({ ...map, open: undefined });
  }

  const [ox, oy] = toLocal(frame, at);
  const here = ([x, y]: Vec): Vec => pose({ x: anchor[0], y: anchor[1], turn: -turn }, [x - ox, y - oy]);
  const nearby = loadNearby()
    .map((b) => ({ ring: b.ring.map((p) => here(toLocal(frame, p))), base: b.baseM, top: b.topM }))
    .filter((b) => near(pts.map(here), centreOf(b.ring), AROUND_M));
  // Each side without its far corner, which is the next one's first.
  const sides = pts.map((p, i) => densifyEdge(p, pts[(i + 1) % pts.length], controls[i]).map(here));
  return {
    solids,
    picked,
    plot: { anchor, at, turn, outline: sides.flat(), roads: sides.map((s, i) => [...s, sides[(i + 1) % sides.length][0]]).filter((_, i) => map.plot!.edgeKinds[i] === 'front'), around: nearby },
    opened,
    parking,
  };
}

let begun: Start | null = null;
/** What the Studio opens with. Worked out once: it takes over what the map left for it. */
export const start = (): Start => (begun ??= begin());

/** Telling buildings apart takes a while in a big scene, and picking doesn't change them. */
let known: { solids: Solid[]; buildings: Solid[][] } | null = null;
const buildingsIn = (solids: Solid[]) => (known?.solids === solids ? known : (known = { solids, buildings: buildingsOf(solids) })).buildings;

/** The whole building any of these parts belong to; with none, what stands on the plot, or the only building there is. */
export function buildingFor(solids: Solid[], picked: ReadonlySet<number>, plot: PlotHere | null): Solid[] | null {
  const all = buildingsIn(solids);
  if (picked.size) {
    const chosen = all.filter((b) => b.some((s) => picked.has(s.id))).flat();
    return chosen.length ? chosen : solids.filter((s) => picked.has(s.id));
  }
  const onPlot = plot ? all.filter((b) => near(plot.outline, middleOf(b), 0)).flat() : [];
  return onPlot.length ? onPlot : all.length === 1 ? all[0] : null;
}

/** Hands a building to the map and goes there. Standing on the plot here, it stands on the same spot there. */
export function putOnMap(building: Solid[], plot: PlotHere | null) {
  const map = loadMap();
  const before = map.choices.own;
  // A changed version of the building already there stays where it is, on the plot or not.
  const same = !!before && building.some((s) => before.solids.some((o) => o.id === s.id));
  const here = plot && (same || near(plot.outline, middleOf(building), 0));
  const own = ownFrom(building, here ? plot : undefined, same ? before.parking : building.some((s) => start().picked.includes(s.id)) ? start().parking : 0);
  saveMap({ ...map, choices: { ...map.choices, own, design: 'C', type: map.choices.type ?? 'condo' } });
  location.assign('/');
}
