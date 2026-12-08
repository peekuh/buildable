import { useCallback, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { EditorState, PlotEditor } from '../editor';
import { MapView } from './MapView';
import { PlotPanel } from './PlotPanel';
import { SearchBox } from './SearchBox';
import { SitePanel } from './SitePanel';
import { RoadTags } from '../site/RoadTags';
import { ResultsPanel } from './ResultsPanel';
import { useSite } from '../site/useSite';
import { DEFAULT_CHOICES, type RuleChoices, useRules } from '../rules/useRules';
import './styles.css';

const EMPTY_STATE: EditorState = {
  mode: 'idle',
  plot: null,
  metrics: null,
  issues: [],
  blockedReason: null,
  canUndo: false,
  canRedo: false,
  tool: 'polygon',
};

export function App() {
  const [editor, setEditor] = useState<PlotEditor | null>(null);
  const [editorState, setEditorState] = useState<EditorState>(EMPTY_STATE);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);

  const handleMapReady = useCallback((next: MapLibreMap | null) => {
    mapRef.current = next;
    setMap(next);
  }, []);

  const { site, kept, toggleKeep, setFocus, showWarning } = useSite(map, editor, editorState);
  const [choices, setChoices] = useState<RuleChoices>(DEFAULT_CHOICES);
  const changeChoices = useCallback((next: Partial<RuleChoices>) => setChoices((prev) => ({ ...prev, ...next })), []);
  const { evaluation, computeMs, error, hasPlot, nearStation, stationFound } = useRules(map, editor, editorState, site, choices);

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
        </header>

        <SearchBox onPick={handlePlacePick} />
        <PlotPanel editor={editor} state={editorState} />
        <SitePanel
          state={editorState}
          site={site}
          kept={kept}
          onToggleKeep={toggleKeep}
          onFocusWarning={setFocus}
          onShowWarning={showWarning}
        />
        <footer className="panel-footer">
          <span>Basemap © OpenFreeMap · data © OpenStreetMap contributors</span>
        </footer>
      </aside>

      <MapView
        onMapReady={handleMapReady}
        onEditorReady={handleEditorReady}
        onEditorState={handleEditorState}
      />
      <RoadTags map={map} editor={editor} state={editorState} site={site} />

      <ResultsPanel
        evaluation={evaluation}
        choices={choices}
        onChange={changeChoices}
        stationFound={stationFound}
        nearStation={nearStation}
        computeMs={computeMs}
        error={error}
        hasPlot={hasPlot}
        site={site}
      />
    </div>
  );
}
