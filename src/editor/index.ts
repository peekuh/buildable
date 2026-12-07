import type { CreatePlotEditor, EditorState, PlotEditor } from './contract';

export type * from './contract';

/** Placeholder until the real editor lands: same interface, no map interaction. */
export const createPlotEditor: CreatePlotEditor = () => {
  const listeners = new Set<(state: EditorState) => void>();
  let state: EditorState = {
    mode: 'idle',
    plot: null,
    metrics: null,
    issues: [],
    blockedReason: null,
    canUndo: false,
    canRedo: false,
  };
  const set = (next: Partial<EditorState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  };
  const editor: PlotEditor = {
    startDrawing: () => set({ mode: 'drawing' }),
    cancelDrawing: () => set({ mode: 'idle' }),
    clear: () => set({ mode: 'idle', plot: null, metrics: null }),
    undo: () => {},
    redo: () => {},
    setPlot: (plot) => set({ mode: 'editing', plot }),
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy: () => listeners.clear(),
  };
  return editor;
};
