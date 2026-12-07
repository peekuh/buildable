import type { Map as MapLibreMap } from 'maplibre-gl';

/** [longitude, latitude] in WGS84 degrees. */
export type LngLat = [number, number];

/**
 * A plot outline.
 *
 * Edge `i` runs from `vertices[i]` to `vertices[i + 1]`; when `closed`, the last edge runs back to
 * `vertices[0]`, so a closed plot has `bulges.length === vertices.length` and an open one
 * `vertices.length - 1`.
 *
 * `bulges[i]` is the curvature of edge `i`: `tan(θ / 4)` where θ is the arc's included angle,
 * positive when the arc runs counter-clockwise (it then bulges to the right of the edge's
 * direction of travel) and `0` for a straight edge. This is the DXF/cavalier-contours convention,
 * so arcs stay exact instead of being stored as many points.
 */
export interface Plot {
  vertices: LngLat[];
  bulges: number[];
  closed: boolean;
}

export interface PlotMetrics {
  /** Enclosed area in m²; 0 while the plot is open. */
  areaM2: number;
  /** Total outline length in m (arc length for curved edges). */
  perimeterM: number;
  /** Length of each edge in m, same order as `Plot.bulges`. */
  edgeLengthsM: number[];
}

export interface PlotIssue {
  kind: 'self-intersection' | 'degenerate';
  message: string;
}

export type EditorMode = 'idle' | 'drawing' | 'editing';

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
}

/**
 * The plot editor drives everything inside the map for drawing and editing the plot.
 *
 * It owns: its own MapLibre sources/layers (ids prefixed `plot-`), pointer handling on the map
 * canvas, and the keyboard shortcuts Enter / Escape / Backspace / Delete / Ctrl+Z / Ctrl+Shift+Z
 * (ignored while focus is in a text field). It never moves the camera.
 *
 * The shell owns: creating the map, layout, panels, camera buttons, basemap switching and search.
 */
export interface PlotEditor {
  /** Start drawing a new plot. Replaces the current plot (undoable). */
  startDrawing(): void;
  /** Abandon the in-progress drawing; the previous plot (if any) comes back. */
  cancelDrawing(): void;
  /** Remove the plot (undoable). */
  clear(): void;
  undo(): void;
  redo(): void;
  /** Replace the plot, e.g. with a sample plot. Undoable. */
  setPlot(plot: Plot): void;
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
