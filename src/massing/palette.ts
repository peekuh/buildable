import type { CellKind } from '../rules/layout';

/** One colour per kind of space, shared by the 3D model and its key in the results card. */
export const CELL_COLORS: Record<CellKind, string> = {
  small: '#57c4d9',
  medium: '#1c86d1',
  large: '#3a4bd0',
  workspace: '#4f8fe0',
  shop: '#1fa58c',
  lobby: '#f4b63f',
  parking: '#c2a878',
  corridor: '#d8b9cb',
  core: '#9ad93a',
};

/** Names for the key, in the order it lists them. */
export const CELL_LABELS: [CellKind, string][] = [
  ['small', 'Small'],
  ['medium', 'Typical'],
  ['large', 'Large'],
  ['workspace', 'Office'],
  ['shop', 'Shops'],
  ['lobby', 'Lobby'],
  ['parking', 'Parking'],
  ['corridor', 'Corridor'],
  ['core', 'Lifts, stairs'],
];
