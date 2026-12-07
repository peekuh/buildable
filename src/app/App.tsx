import { useCallback, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { EditorState, PlotEditor } from '../editor';
import { MapView } from './MapView';
import { PlotPanel } from './PlotPanel';
import { SearchBox } from './SearchBox';
import './styles.css';

const EMPTY_STATE: EditorState = {
  mode: 'idle',
  plot: null,
  metrics: null,
  issues: [],
  blockedReason: null,
  canUndo: false,
  canRedo: false,
};

export function App() {
  const [editor, setEditor] = useState<PlotEditor | null>(null);
  const [editorState, setEditorState] = useState<EditorState>(EMPTY_STATE);
  const mapRef = useRef<MapLibreMap | null>(null);

  const handleMapReady = useCallback((map: MapLibreMap | null) => {
    mapRef.current = map;
  }, []);

  const handleEditorReady = useCallback((next: PlotEditor | null) => {
    setEditor(next);
    setEditorState(next ? next.getState() : EMPTY_STATE);
  }, []);

  const handleEditorState = useCallback((next: EditorState) => {
    setEditorState(next);
  }, []);

  const handlePlacePick = useCallback((lngLat: [number, number]) => {
    mapRef.current?.flyTo({ center: lngLat, zoom: 17, duration: 1400, essential: true });
  }, []);

  return (
    <div className="app">
      <aside className="panel">
        <header className="brand">
          <h1>Buildable</h1>
          <p>Draw a land plot on a real Bangkok map.</p>
        </header>

        <SearchBox onPick={handlePlacePick} />
        <PlotPanel editor={editor} state={editorState} />

        <footer className="panel-footer">
          <span>Basemap © OpenFreeMap · data © OpenStreetMap contributors</span>
        </footer>
      </aside>

      <MapView
        onMapReady={handleMapReady}
        onEditorReady={handleEditorReady}
        onEditorState={handleEditorState}
      />
    </div>
  );
}
