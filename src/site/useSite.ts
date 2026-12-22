import { useCallback, useEffect, useRef, useState } from 'react';
import { LngLatBounds, type Map as MapLibreMap, type MapSourceDataEvent } from 'maplibre-gl';
import type { EditorState, Plot, PlotEditor } from '../editor';
import { BASEMAP_SOURCE, type SiteAnalysis, analyzeSite, neighbourShadows } from './analyze';
import { type SiteLayers, type WarningKey, createSiteLayers } from './layers';

const SETTLE_MS = 250; // wait for edits to pause before reading the surroundings again
const ALERTS_KEY = 'buildable-conflict-marks'; // stored only once the user turns them on or off

/**
 * Keeps a site analysis for the current plot: re-reads the surroundings when the plot settles or
 * new map tiles arrive, draws the result, and offers road-facing edges to the editor as fronts.
 * `designShown` clears the plot's existing 3D buildings out of the design's way; `suppressAlerts`
 * hides the conflict marks while the user has chosen to ignore the conflicts they flag.
 */
export function useSite(map: MapLibreMap | null, editor: PlotEditor | null, state: EditorState, designShown: boolean, suppressAlerts: boolean) {
  const [site, setSite] = useState<SiteAnalysis | null>(null);
  const [focus, setFocus] = useState<WarningKey | null>(null);
  const [alerts, setAlertsState] = useState(() => localStorage.getItem(ALERTS_KEY) === 'on');
  const layersRef = useRef<SiteLayers | null>(null);
  const plotRef = useRef<Plot | null>(null);
  const staleRef = useRef(false);

  const plot = state.mode === 'editing' && state.plot?.closed && state.issues.length === 0 ? state.plot : null;
  plotRef.current = plot;

  const run = useCallback(() => {
    const current = plotRef.current;
    if (!map || !editor || !current) return;
    staleRef.current = false;
    const next = analyzeSite(map, current);
    // An unchanged result must keep its identity: a new one redraws the map, which goes idle and
    // asks for another analysis, forever.
    setSite((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    if (next.suggestedKinds) editor.suggestEdgeKinds(next.suggestedKinds);
  }, [map, editor]);

  // The editor's layers must exist first, so the site layers can go beneath them.
  useEffect(() => {
    if (!map || !editor) return;
    const layers = createSiteLayers(map);
    layersRef.current = layers;
    return () => {
      layers.destroy();
      layersRef.current = null;
    };
  }, [map, editor]);

  useEffect(() => {
    if (!plot) {
      setSite(null);
      return;
    }
    const timer = window.setTimeout(run, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [plot, run]);

  // Tiles load as the camera moves; the analysis only sees loaded tiles, so read again once the
  // map settles after either. Other redraws (a hover, a drag) leave the surroundings as they were.
  useEffect(() => {
    if (!map) return;
    const onMoveEnd = () => {
      staleRef.current = true;
    };
    const onData = (e: MapSourceDataEvent) => {
      if (e.sourceId === BASEMAP_SOURCE) staleRef.current = true;
    };
    const onIdle = () => {
      if (staleRef.current) run();
    };
    map.on('moveend', onMoveEnd);
    map.on('sourcedata', onData);
    map.on('idle', onIdle);
    return () => {
      map.off('moveend', onMoveEnd);
      map.off('sourcedata', onData);
      map.off('idle', onIdle);
    };
  }, [map, run]);

  useEffect(() => {
    layersRef.current?.update(site, focus);
  }, [site, focus]);

  // These also run when the map and editor arrive, since the layers are made then.
  useEffect(() => {
    layersRef.current?.setAlerts(alerts && !suppressAlerts);
  }, [map, editor, alerts, suppressAlerts]);

  useEffect(() => {
    layersRef.current?.setDesignShown(designShown);
  }, [map, editor, designShown]);

  useEffect(() => {
    const current = plotRef.current;
    layersRef.current?.setShadows(map && designShown && site && current ? neighbourShadows(map, current, site) : []);
  }, [map, editor, site, designShown]);

  const setAlerts = useCallback((on: boolean) => {
    localStorage.setItem(ALERTS_KEY, on ? 'on' : 'off');
    setAlertsState(on);
  }, []);

  /** Frame a warning's building or road, keeping the user's tilt and rotation, then the plot too. */
  const showWarning = useCallback(
    (key: WarningKey) => {
      if (!map || !site) return;
      const bounds = new LngLatBounds();
      if (key === 'crossing' || key === 'boundary') for (const b of site.crossing) for (const r of b.rings) for (const p of r) bounds.extend(p);
      const roads = key === 'boundary' ? site.roadsInside : key.startsWith('road:') ? [site.roadsInside[Number(key.slice(5))]] : [];
      for (const road of roads) for (const line of road?.lines ?? []) for (const p of line) bounds.extend(p);
      for (const v of plotRef.current?.vertices ?? []) bounds.extend(v);
      if (bounds.isEmpty()) return;
      map.fitBounds(bounds, { padding: 90, bearing: map.getBearing(), pitch: map.getPitch(), duration: 700, maxZoom: 19 });
    },
    [map, site],
  );

  return { site, setFocus, showWarning, alerts, setAlerts };
}
