import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { EditorState, Plot, PlotEditor } from '../editor';
import { MapView, type MapControls } from './MapView';
import { createPortal } from 'react-dom';
import { Dock } from './Dock';
import { RulesPanel } from './RulesPanel';
import { trimmedPlot } from '../site/fixBoundary';
import { RoadTags } from '../site/RoadTags';
import { ResultsPanel } from './ResultsPanel';
import { ViewCard } from './ViewCard';
import { BlockEditor } from './BlockEditor';
import { OwnEditor } from './OwnEditor';
import { type SavedMap, loadMap, saveMap, saveNearby } from './saved';
import { frameAt, localPlot, toLngLat, toLocal } from '../editor/geometry';
import type { Solid } from '../studio/model';
import { type Own, alongRoad, centreOf, middleOf, near, ownFrom, pose } from '../studio/own';
import { planSolids } from '../studio/fromPlan';
import { InfoButton } from './InfoButton';
import { nearbyBuildings } from '../site/analyze';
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

/** Whatever is open over the map and closes on Escape itself. A tooltip is not one of these. */
const OPEN_OVERLAY = [
  '[data-slot="popover-content"][data-state="open"]',
  '[data-slot="dropdown-menu-content"][data-state="open"]',
  '.plot-edge-popup',
  '.plot-context-menu',
  '[data-road-tag]',
  '[data-block-active]',
].join();

const SAVE_AFTER_MS = 300;
const SAME_PLACE_M = 80; // a building this close to a plot was put there, not left behind by another one

/** Stands a building on a plot: where it was when that is on this plot, else in the middle, along the road. */
function settle(own: Own, plot: Plot): Own {
  const { frame, pts } = localPlot(plot, frameAt(plot.vertices[0]));
  const middle = middleOf(own.solids);
  if (own.at) {
    const [x, y] = toLocal(frame, own.at);
    if (near(pts, pose({ x, y, turn: own.turn }, middle), SAME_PLACE_M)) return own;
  }
  const road = Math.max(0, plot.edgeKinds.indexOf('front'));
  const turn = alongRoad(pts[road], pts[(road + 1) % pts.length]);
  const c = centreOf(pts);
  const [dx, dy] = pose({ x: 0, y: 0, turn }, middle);
  return { ...own, turn, at: toLngLat(frame, [c[0] - dx, c[1] - dy]) };
}

export function App() {
  const [editor, setEditor] = useState<PlotEditor | null>(null);
  const [editorState, setEditorState] = useState<EditorState>(EMPTY_STATE);
  const [controls, setControls] = useState<MapControls | null>(null);
  const [ignoreBoundary, setIgnoreBoundary] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);

  const handleMapReady = useCallback((next: MapLibreMap | null) => {
    mapRef.current = next;
    setMap(next);
  }, []);

  const [choices, setChoices] = useState<RuleChoices>(() => ({ ...DEFAULT_CHOICES, ...loadMap().choices }));
  const { site, setFocus, showWarning, alerts, setAlerts } = useSite(map, editor, editorState, choices.type !== null && editorState.mode === 'editing', ignoreBoundary);
  const changeChoices = useCallback((next: Partial<RuleChoices>) => setChoices((prev) => ({ ...prev, ...next })), []);
  const { building, layer, origin, evaluation, error, hasPlot, nearStation, stationFound } = useRules(map, editor, editorState, site, choices, changeChoices);

  // With `?debug`, automated checks can make the same choices the panels do.
  useEffect(() => {
    if (window.__buildable) window.__buildable.choose = changeChoices;
  }, [map, changeChoices]);

  const handleEditorReady = useCallback((next: PlotEditor | null) => {
    const { plot } = loadMap();
    if (next && plot) next.setPlot(plot);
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

  // The page remembers its plot and buildings, so the Studio can be a page of its own.
  const save = useCallback((more?: Partial<SavedMap>) => {
    const { map, choices, plot } = saveRef.current;
    if (leaving.current || !map || !editorRef.current) return; // nothing to remember before the last visit is back
    const { cut: _, previewCut: __, ...kept } = choices;
    const c = map.getCenter();
    saveMap({ plot: plot?.closed ? plot : null, choices: kept, camera: { center: [c.lng, c.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() }, ...more });
  }, []);
  /** Goes to the Studio with everything saved; saving again on the way out would lose what is handed over. */
  const leaving = useRef(false);
  const leave = useCallback((to: string, more?: Partial<SavedMap>) => {
    save(more);
    const { map, plot, site } = saveRef.current;
    if (map && plot?.closed) saveNearby(nearbyBuildings(map, plot, site));
    leaving.current = true;
    location.assign(to);
  }, [save]);
  useEffect(() => {
    const back = () => (leaving.current = false); // the Back button can bring this very page back
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const saveRef = useRef({ map, choices, plot: plotNow, site });
  saveRef.current = { map, choices, plot: plotNow, site };
  useEffect(() => {
    if (!map || !editor) return;
    const timer = setTimeout(() => save(), SAVE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [map, editor, choices, plotNow, save]);
  useEffect(() => {
    if (!map) return;
    const onSave = () => save();
    map.on('moveend', onSave);
    window.addEventListener('pagehide', onSave);
    return () => {
      map.off('moveend', onSave);
      window.removeEventListener('pagehide', onSave);
    };
  }, [map, save]);

  // A Studio building waits for a plot, and moves to a new one drawn somewhere else.
  const closedPlot = plotNow?.closed && editorState.mode === 'editing' && !editorState.issues.length ? plotNow : null;
  useEffect(() => {
    if (!choices.own || !closedPlot) return;
    const settled = settle(choices.own, closedPlot);
    if (settled !== choices.own) changeChoices({ own: settled });
    // Only a new plot or building settles it: dragging it off the plot is allowed.
  }, [!!closedPlot, choices.own?.key]);

  const putOwn = useCallback((solids: Solid[]) => {
    const { choices, plot } = saveRef.current;
    const own = ownFrom(solids);
    changeChoices({ own: plot?.closed ? settle(own, plot) : own, design: 'C', type: choices.type ?? 'condo' });
  }, [changeChoices]);
  const removeOwn = useCallback(() => changeChoices({ own: null, design: 'A', cut: null, previewCut: null }), [changeChoices]);
  const openStudio = useCallback(() => leave('/studio/'), [leave]);
  /** Opens the design on the map in the Studio, on the same plot. */
  const editInStudio = useCallback(() => {
    const { choices, plot } = saveRef.current;
    if (choices.design === 'C') return leave('/studio/?open');
    if (!building || !plot) return;
    const { frame, pts } = localPlot(plot);
    const by = toLocal(frame, building.origin);
    const c = centreOf(pts);
    leave('/studio/?open', { open: { solids: planSolids(building.plan, building.type, [by[0] - c[0], by[1] - c[1]]), parking: building.plan.parking } });
  }, [building, leave]);

  const removeBuilding = useCallback(() => changeChoices({ type: null, cut: null, previewCut: null }), [changeChoices]);

  // Escape steps back one thing at a time: whatever is open, then the building, then the plot
  // (Ctrl+Z brings the plot back). It listens in the capture phase to see what is open before
  // that closes itself on the same press.
  const hasBuilding = choices.type !== null;
  const plotClosed = editorState.mode === 'editing';
  // Only the first design moves the camera: after that the view is the user's.
  const controlsRef = useRef(controls);
  controlsRef.current = controls;
  const designOnMap = hasBuilding && plotClosed;
  useEffect(() => {
    if (!designOnMap) return;
    controlsRef.current?.showDesign();
    return () => controlsRef.current?.hideDesign();
  }, [designOnMap]);
  useEffect(() => {
    if (!editor || !plotClosed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '')) return;
      if (document.querySelector(OPEN_OVERLAY)) return;
      if (hasBuilding) removeBuilding();
      else editor.clear();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editor, plotClosed, hasBuilding, removeBuilding]);

  // Escape closes the help first, before the editor or the building sees it.
  useEffect(() => {
    if (!helpOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setHelpOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [helpOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '')) return;
      e.preventDefault();
      setHelpOpen((open) => !open);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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

      {map && building && createPortal(<BlockEditor map={map} building={building} subject={`${choices.design} ${choices.type}`} plot={editorState.plot} />, map.getContainer())}

      {map && layer && origin && closedPlot && choices.design === 'C' && choices.own?.at && createPortal(<OwnEditor map={map} layer={layer} origin={origin} own={choices.own} plot={closedPlot} onChange={(own) => changeChoices({ own })} />, map.getContainer())}

      <div className="absolute inset-x-2 top-2 z-10 flex max-h-[calc(100dvh-7rem)] flex-col gap-2 overflow-y-auto overscroll-contain [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin] sm:contents">
        <div className="flex w-full flex-col gap-2 sm:absolute sm:top-3 sm:left-3 sm:w-[272px]">
          <ViewCard
            controls={controls}
            alerts={alerts}
            onAlerts={setAlerts}
            hasPlot={!!editorState.plot && editorState.plot.vertices.length > 0}
            state={editorState}
          />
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

        <div className="w-full sm:absolute sm:top-3 sm:right-3 sm:w-80">
          <ResultsPanel evaluation={evaluation} choices={choices} onChange={changeChoices} onRemove={choices.design === 'C' ? removeOwn : removeBuilding} onStudio={editInStudio} error={error} hasPlot={hasPlot} />
        </div>
      </div>

      <div className="absolute right-3 bottom-20 z-10 sm:bottom-10">
        <InfoButton open={helpOpen} onOpenChange={setHelpOpen} />
      </div>

      {map &&
        createPortal(
          <Dock
            editor={editor}
            state={editorState}
            type={choices.type}
            onType={(type) => changeChoices({ type, towerPlateM2: null, forms: {}, plans: {}, maxFloors: {} })}
            onRemoveBuilding={removeBuilding}
            onPlace={handlePlacePick}
            station={choices.station}
            onStation={(station) => changeChoices({ station })}
            stationFound={stationFound}
            nearStation={nearStation}
            onOwn={putOwn}
            onStudio={openStudio}
          />,
          map.getContainer(),
        )}

    </div>
  );
}
