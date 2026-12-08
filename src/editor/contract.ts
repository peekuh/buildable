import type { Map as MapLibreMap } from 'maplibre-gl';

/** [longitude, latitude] in WGS84 degrees. */
export type LngLat = [number, number];

/**
 * A plot outline.
 *
 * Edge `i` runs from `vertices[i]` to `vertices[i + 1]`; when `closed`, the last edge runs back to
 * `vertices[0]`, so a closed plot has `curves.length === vertices.length` and an open one
 * `vertices.length - 1`.
 *
 * `curves[i]` is null for a straight edge, otherwise the two control points of edge `i` as a cubic
 * Bézier.
 *
 * `edgeKinds[i]` says which kind of setback edge `i` takes and `setbacks` the distance per kind;
 * `edgeSetbacks[i]`, when not null, is a distance set on that edge alone, overriding its kind's.
 * `edgeKindsGuessed` stays true until the user picks a kind themselves, so automatic guesses
 * (e.g. from the roads around the plot) may still replace them.
 * `edgeRoadWidths[i]` is a road width the user entered for the road along edge `i`, in metres.
 */
export interface Plot {
  vertices: LngLat[];
  curves: ([LngLat, LngLat] | null)[];
  closed: boolean;
  edgeKinds: EdgeKind[];
  edgeKindsGuessed: boolean;
  edgeSetbacks: (number | null)[];
  edgeRoadWidths: (number | null)[];
  setbacks: Setbacks;
}

/** Front edges face the road; side and rear edges border neighbours; default is anything else. */
export type EdgeKind = 'default' | 'front' | 'side' | 'rear';

export const EDGE_KINDS: readonly EdgeKind[] = ['default', 'front', 'side', 'rear'];

/** Minimum distance in metres between a building and each kind of plot edge. */
export type Setbacks = Record<EdgeKind, number>;

type PlotDefaults = 'edgeKinds' | 'edgeKindsGuessed' | 'edgeSetbacks' | 'edgeRoadWidths' | 'setbacks';

/** A plot as given to `setPlot`: per-edge settings and setbacks get defaults when left out. */
export type PlotInput = Omit<Plot, PlotDefaults> & Partial<Pick<Plot, PlotDefaults>>;

/** The setback that applies to edge `i`, in metres. */
export const edgeSetback = (plot: Plot, i: number): number => plot.edgeSetbacks[i] ?? plot.setbacks[plot.edgeKinds[i]];

export interface PlotMetrics {
  /** Enclosed area in m²; 0 while the plot is open. */
  areaM2: number;
  /** Total outline length in m (arc length for curved edges). */
  perimeterM: number;
  /** Length of each edge in m, same order as `Plot.curves`. */
  edgeLengthsM: number[];
  /** Area left for building once setbacks are taken off, in m²; null while open or invalid. */
  buildableM2: number | null;
}

export interface PlotIssue {
  kind: 'self-intersection' | 'degenerate';
  message: string;
}

export type EditorMode = 'idle' | 'drawing' | 'editing';

/** How a new plot is drawn: corner by corner, or as a rectangle dragged out on screen. */
export type DrawTool = 'polygon' | 'rectangle';

export interface EditorState {
  mode: EditorMode;
  plot: Plot | null;
  metrics: PlotMetrics | null;
  /** Problems with the current closed plot; empty when it is valid. */
  issues: PlotIssue[];
  /** While drawing: why a click at the cursor would be rejected, else null. */
  blockedReason: string | null;
  canUndo: boolean;
  canRedo: boolean;
  tool: DrawTool;
}

/**
 * The plot editor drives everything inside the map for drawing and editing the plot.
 *
 * It owns: its own MapLibre sources/layers (ids prefixed `plot-`), pointer handling on the map
 * canvas, the edge popup (kind and setback of a clicked edge) and right-click menu, and the
 * keyboard shortcuts Enter / Escape / Backspace / Delete / Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y / P (polygon tool) / R (rectangle tool) / hold Space to pan (ignored while
 * focus is in a text field). It never moves the camera.
 *
 * The shell owns: creating the map, layout, panels, camera buttons, basemap switching and search.
 *
 * With no plot, a plain click on the map (not a drag, which pans) starts drawing at that point.
 */
export interface PlotEditor {
  /**
   * Choose how the next plot is drawn. Polygon: clicks place corners (a drag pans). Rectangle: a
   * press-and-drag on the empty map draws a rectangle aligned to the screen.
   */
  setTool(tool: DrawTool): void;
  /** Start drawing a new plot. Replaces the current plot (undoable). */
  startDrawing(): void;
  /** Abandon the in-progress drawing; the previous plot (if any) comes back. */
  cancelDrawing(): void;
  /** Remove the plot (undoable). */
  clear(): void;
  undo(): void;
  redo(): void;
  /** Replace the plot, e.g. with a sample plot. Undoable. */
  setPlot(plot: PlotInput): void;
  /** Change the setback distance (metres) of edge kinds. Undoable. */
  setSetbacks(setbacks: Partial<Setbacks>): void;
  /** Set the kind of edge `index`; it then takes that kind's distance. Undoable. */
  setEdgeKind(index: number, kind: EdgeKind): void;
  /** Give edge `index` its own setback, or null to go back to its kind's. Undoable. */
  setEdgeSetback(index: number, metres: number | null): void;
  /** Make a curved edge straight. Undoable. */
  straightenEdge(index: number): void;
  /**
   * Offer edge kinds worked out automatically (one per edge). Applied only while the plot's kinds
   * are still a guess (`edgeKindsGuessed`); not an undo step of its own.
   */
  suggestEdgeKinds(kinds: EdgeKind[]): void;
  /** Set the width of the road along edge `index`, or null to clear it. Undoable. */
  setEdgeRoadWidth(index: number, metres: number | null): void;
  getState(): EditorState;
  /** Called on every state change; returns an unsubscribe function. */
  subscribe(listener: (state: EditorState) => void): () => void;
  destroy(): void;
}

/**
 * Call once, after the map's first `load` event.
 *
 * The editor's layers live in the map style, so the shell must not call `map.setStyle()` after
 * this (it would wipe them). Switch basemaps by toggling layer visibility instead, e.g. a raster
 * satellite layer inserted below the editor's layers.
 */
export type CreatePlotEditor = (map: MapLibreMap) => PlotEditor;
