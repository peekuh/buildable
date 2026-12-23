import type { LngLat, Plot } from '../editor';
import type { RuleChoices } from '../rules/useRules';
import type { Solid } from '../studio/model';

export interface Camera {
  center: LngLat;
  zoom: number;
  pitch: number;
  bearing: number;
}

/** The map as it was left. The Studio reads the plot from it, and hands buildings over through it. */
export interface SavedMap {
  plot: Plot | null;
  choices: Partial<RuleChoices>;
  camera: Camera | null;
  /** A design to open in the Studio, around the middle of the plot. */
  open?: { solids: Solid[]; parking: number };
}

const KEY = 'buildable-map';
const NOTHING: SavedMap = { plot: null, choices: {}, camera: null };

export function loadMap(): SavedMap {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return saved && typeof saved === 'object' ? { ...NOTHING, ...saved } : NOTHING;
  } catch {
    return NOTHING;
  }
}

export function saveMap(next: SavedMap) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage is full or blocked: the page still works, it just isn't remembered.
  }
}

/** A real building near the plot, for the Studio to know what stands there. */
export interface Nearby {
  ring: LngLat[];
  baseM: number;
  topM: number;
}

const NEARBY_KEY = 'buildable-nearby';

export function loadNearby(): Nearby[] {
  try {
    const saved = JSON.parse(localStorage.getItem(NEARBY_KEY) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function saveNearby(nearby: Nearby[]) {
  try {
    localStorage.setItem(NEARBY_KEY, JSON.stringify(nearby));
  } catch {
    // As above.
  }
}

const STUDIO_KEY = 'buildable-studio';

export function loadSolids(): Solid[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STUDIO_KEY) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function saveSolids(solids: Solid[]) {
  try {
    localStorage.setItem(STUDIO_KEY, JSON.stringify(solids));
  } catch {
    // As above.
  }
}
