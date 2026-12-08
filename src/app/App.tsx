import { useCallback, useMemo, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { EditorState, PlotEditor } from '../editor';
import { MapView, type MapControls } from './MapView';
import { AreaCard } from './AreaCard';
import { createPortal } from 'react-dom';
import { Dock } from './Dock';
import { RulesPanel } from './RulesPanel';
import { BuildingTags } from '../site/BuildingTags';
import { trimmedPlot } from '../site/fixBoundary';
import { RoadTags } from '../site/RoadTags';
import { ResultsPanel } from './ResultsPanel';
import { ViewCard } from './ViewCard';
import { InfoButton } from './InfoButton';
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
  const [controls, setControls] = useState<MapControls | null>(null);
  const [ignoreBoundary, setIgnoreBoundary] = useState(false);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);

  const handleMapReady = useCallback((next: MapLibreMap | null) => {
    mapRef.current = next;
    setMap(next);
  }, []);

  const { site, kept, toggleKeep, setFocus, showWarning, alerts, setAlerts } = useSite(map, editor, editorState, ignoreBoundary);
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

  // The boundary fix needs both the plot and what the site analysis found around it.
  const plotNow = editorState.plot;
  const boundaryFix = useMemo(() => (plotNow?.closed && site ? trimmedPlot(plotNow, site) : null), [plotNow, site]);
  const fixBoundary = boundaryFix && editor ? () => editor.setPlot(boundaryFix) : null;

  const handlePlacePick = useCallback((lngLat: [number, number]) => {
    mapRef.current?.flyTo({ center: lngLat, zoom: 17, duration: 1400, essential: true });
  }, []);

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-background">
      <MapView
        onMapReady={handleMapReady}
        onEditorReady={handleEditorReady}
        onEditorState={handleEditorState}
        onControls={setControls}
      />
      <RoadTags map={map} editor={editor} state={editorState} site={site} />
      <BuildingTags map={map} state={editorState} site={site} kept={kept} onToggleKeep={toggleKeep} />

      <div className="absolute top-3 left-3 z-10 flex w-[272px] flex-col gap-2">
        <ViewCard
          controls={controls}
          alerts={alerts}
          onAlerts={setAlerts}
          hasPlot={!!editorState.plot && editorState.plot.vertices.length > 0}
        />
        <AreaCard state={editorState} />
        <RulesPanel
          evaluation={evaluation}
          site={site}
          plotDrawn={!!editorState.plot?.closed && editorState.mode === 'editing'}
          choices={choices}
          onChange={changeChoices}
          onFocusWarning={setFocus}
          onShowWarning={showWarning}
          onFixBoundary={fixBoundary}
          onSetRoadWidth={(edge, w) => editor?.setEdgeRoadWidth(edge, w)}
          ignoreBoundary={ignoreBoundary}
          onIgnoreBoundary={setIgnoreBoundary}
        />
      </div>

      <div className="absolute top-3 right-3 z-10 w-80">
        <ResultsPanel evaluation={evaluation} choices={choices} onChange={changeChoices} computeMs={computeMs} error={error} hasPlot={hasPlot} />
      </div>

      <div className="absolute bottom-3 left-3 z-10">
        <InfoButton />
      </div>

      {map &&
        createPortal(
          <Dock
            editor={editor}
            state={editorState}
            type={choices.type}
            onType={(type) => changeChoices({ type, towerPlateM2: null })}
            onPlace={handlePlacePick}
            station={choices.station}
            onStation={(station) => changeChoices({ station })}
            stationFound={stationFound}
            nearStation={nearStation}
          />,
          map.getContainer(),
        )}

    </div>
  );
}
