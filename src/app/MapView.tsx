import type { RuleChoices } from '../rules/useRules';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LngLatBounds,
  Map as MapLibreMap,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
} from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { clearestView } from '../site/analyze';
import { createPlotEditor, type EditorState, type PlotEditor } from '../editor';

// MapLibre 6 resolves its worker beside its own module, which breaks once Vite bundles or
// prebundles that module. Point it at the worker file Vite emits (hashed, self-contained).
setWorkerUrl(maplibreWorkerUrl);

interface MapDebug {
  map: MapLibreMap;
  readonly editor: PlotEditor | null;
  readonly state: EditorState | null;
  /** Set by the app: makes the choices the panels make. */
  choose?(next: Partial<RuleChoices>): void;
}

declare global {
  interface Window {
    /** Populated when the page is opened with `?debug`, for automated checks. */
    __buildable?: MapDebug;
  }
}

const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const SATELLITE_SOURCE_ID = 'esri-satellite';
const SATELLITE_LAYER_ID = 'esri-satellite';
const ESRI_ATTRIBUTION =
  'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community';
const INITIAL_CENTER: [number, number] = [100.5603, 13.7375];
const FLAT_PITCH = 20;
const STYLE_TIMEOUT_MS = 20_000;
// A white sheet over the basemap (below the editor's layers): fading the map means making it opaquer.
const VEIL_SOURCE_ID = 'basemap-veil';
const VEIL_LAYER_ID = 'basemap-veil';

/** Default: the street map flat, without 3D buildings. Street: with them. Satellite: imagery. */
export type Basemap = 'default' | 'street' | 'satellite';
const BUILDINGS_3D_LAYER_ID = 'building-3d';
const BUILDINGS_2D_LAYER_ID = 'building';
type MapStatus = 'loading' | 'ready' | 'error';

/** The camera and basemap actions the floating View card drives, reported once the editor exists. */
export interface MapControls {
  basemap: Basemap;
  setBasemap(basemap: Basemap): void;
  opacity: number;
  setOpacity(percent: number): void;
  /** Frame the plot without changing the tilt or rotation the user chose. */
  fitPlot(): void;
  topView(): void;
  tiltedView(): void;
  /** Show a new design: from above it is only a roof, so tilt a flat view and bring in the 3D city. */
  showDesign(): void;
  /** Undo what showDesign changed, unless the user has since chosen another basemap. */
  hideDesign(): void;
}

interface MapViewProps {
  onMapReady(map: MapLibreMap | null): void;
  onEditorReady(editor: PlotEditor | null): void;
  onEditorState(state: EditorState): void;
  onControls(controls: MapControls | null): void;
}

function applyBasemap(map: MapLibreMap, basemap: Basemap) {
  if (map.getLayer(SATELLITE_LAYER_ID)) {
    map.setLayoutProperty(SATELLITE_LAYER_ID, 'visibility', basemap === 'satellite' ? 'visible' : 'none');
  }
  if (map.getLayer(BUILDINGS_3D_LAYER_ID)) {
    map.setLayoutProperty(BUILDINGS_3D_LAYER_ID, 'visibility', basemap === 'street' ? 'visible' : 'none');
  }
  // The style's flat footprints stop at zoom 14, where the 3D layer takes over; with no 3D layer
  // (Default view) they must stay on at every zoom, or buildings vanish once zoomed in.
  if (map.getLayer(BUILDINGS_2D_LAYER_ID)) map.setLayerZoomRange(BUILDINGS_2D_LAYER_ID, 13, basemap === 'default' ? 24 : 14);
}

function applyMapOpacity(map: MapLibreMap, percent: number) {
  if (!map.getLayer(VEIL_LAYER_ID)) return;
  map.setPaintProperty(VEIL_LAYER_ID, 'fill-opacity', 1 - percent / 100);
}

export function MapView({ onMapReady, onEditorReady, onEditorState, onControls }: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const editorRef = useRef<PlotEditor | null>(null);
  const editorStateRef = useRef<EditorState | null>(null);
  const basemapRef = useRef<Basemap>('default');
  const mapOpacityRef = useRef(100);
  const callbacksRef = useRef({ onMapReady, onEditorReady, onEditorState, onControls });
  const [basemap, setBasemap] = useState<Basemap>('default');
  const [mapOpacity, setMapOpacity] = useState(100);
  const [status, setStatus] = useState<MapStatus>('loading');

  useEffect(() => {
    callbacksRef.current = { onMapReady, onEditorReady, onEditorState, onControls };
  }, [onMapReady, onEditorReady, onEditorState, onControls]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const map = new MapLibreMap({
      container,
      style: STYLE_URL,
      center: INITIAL_CENTER,
      zoom: 16,
      pitch: 0,
      bearing: 0,
      maxPitch: 70,
      attributionControl: false,
      canvasContextAttributes: { antialias: true },
    });
    mapRef.current = map;
    // Both bottom-right, clear of the cards at the top and the dock along the bottom.
    map.addControl(new ScaleControl({ unit: 'metric', maxWidth: 120 }), 'bottom-right');
    map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right');

    const isDebug = new URLSearchParams(window.location.search).has('debug');
    if (isDebug) {
      window.__buildable = {
        map,
        get editor() {
          return editorRef.current;
        },
        get state() {
          return editorStateRef.current;
        },
      };
    }

    callbacksRef.current.onMapReady(map);

    let disposed = false;
    let styleLoaded = false;
    let unsubscribe: (() => void) | null = null;

    const styleTimer = window.setTimeout(() => {
      if (!styleLoaded && !disposed) setStatus('error');
    }, STYLE_TIMEOUT_MS);

    const handleLoad = () => {
      styleLoaded = true;
      window.clearTimeout(styleTimer);

      if (!map.getSource(SATELLITE_SOURCE_ID)) {
        map.addSource(SATELLITE_SOURCE_ID, {
          type: 'raster',
          tiles: [
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
          ],
          tileSize: 256,
          maxzoom: 19,
          attribution: ESRI_ATTRIBUTION,
        });
      }
      if (!map.getLayer(SATELLITE_LAYER_ID)) {
        const firstSymbolLayer = map.getStyle().layers?.find((layer) => layer.type === 'symbol');
        map.addLayer(
          {
            id: SATELLITE_LAYER_ID,
            type: 'raster',
            source: SATELLITE_SOURCE_ID,
            layout: { visibility: 'none' },
          },
          firstSymbolLayer?.id,
        );
      }
      applyBasemap(map, basemapRef.current);
      if (!map.getSource(VEIL_SOURCE_ID)) {
        map.addSource(VEIL_SOURCE_ID, {
          type: 'geojson',
          data: {
            type: 'Polygon',
            coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]],
          },
        });
        // Added last, so it covers every basemap layer; the editor adds its layers above it.
        map.addLayer({ id: VEIL_LAYER_ID, type: 'fill', source: VEIL_SOURCE_ID, paint: { 'fill-color': '#ffffff', 'fill-opacity': 0 } });
      }
      applyMapOpacity(map, mapOpacityRef.current);

      const editor = createPlotEditor(map);
      editorRef.current = editor;
      const initialState = editor.getState();
      editorStateRef.current = initialState;
      unsubscribe = editor.subscribe((next) => {
        editorStateRef.current = next;
        callbacksRef.current.onEditorState(next);
      });
      callbacksRef.current.onEditorState(initialState);
      callbacksRef.current.onEditorReady(editor);

      setStatus('ready');
    };

    map.once('load', handleLoad);

    return () => {
      disposed = true;
      window.clearTimeout(styleTimer);
      map.off('load', handleLoad);
      unsubscribe?.();
      editorRef.current?.destroy();
      editorRef.current = null;
      editorStateRef.current = null;
      mapRef.current = null;
      callbacksRef.current.onEditorReady(null);
      callbacksRef.current.onMapReady(null);
      callbacksRef.current.onControls(null);
      if (isDebug) delete window.__buildable;
      map.remove();
    };
  }, []);

  // Ctrl/⌘ with + or − zooms the map, not the page. Ctrl+0 stays the browser's, so a page that is
  // already zoomed can still be reset. A held key repeats faster than an animation could follow.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const step = e.key === '+' || e.key === '=' ? 0.5 : e.key === '-' || e.key === '_' ? -0.5 : 0;
      if (!step) return;
      e.preventDefault();
      const map = mapRef.current;
      map?.zoomTo(map.getZoom() + step, { duration: 0 });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const changeBasemap = useCallback((next: Basemap) => {
    setBasemap(next);
    basemapRef.current = next;
    if (mapRef.current) applyBasemap(mapRef.current, next);
  }, []);

  const changeMapOpacity = useCallback((percent: number) => {
    setMapOpacity(percent);
    mapOpacityRef.current = percent;
    if (mapRef.current) applyMapOpacity(mapRef.current, percent);
  }, []);

  const plotBounds = useCallback((): LngLatBounds | null => {
    const plot = editorStateRef.current?.plot;
    if (!plot || plot.vertices.length === 0) return null;
    const bounds = new LngLatBounds();
    for (const vertex of plot.vertices) bounds.extend(vertex);
    for (const curve of plot.curves) {
      if (!curve) continue;
      bounds.extend(curve[0]);
      bounds.extend(curve[1]);
    }
    return bounds;
  }, []);

  const showTopView = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const bounds = plotBounds();
    if (bounds) {
      map.fitBounds(bounds, { padding: 80, pitch: 0, bearing: 0, duration: 900 });
    } else {
      map.easeTo({ pitch: 0, bearing: 0, duration: 900 });
    }
  }, [plotBounds]);

  /** Frame the plot without changing the tilt or rotation the user chose. */
  const zoomToPlot = useCallback(() => {
    const map = mapRef.current;
    const bounds = plotBounds();
    if (!map || !bounds) return;
    map.fitBounds(bounds, { padding: 80, bearing: map.getBearing(), pitch: map.getPitch(), duration: 700 });
  }, [plotBounds]);

  const showTiltedView = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const bounds = plotBounds();
    map.easeTo({
      center: bounds ? bounds.getCenter() : map.getCenter(),
      pitch: 60,
      bearing: map.getBearing(),
      duration: 900,
    });
  }, [plotBounds]);

  const switchedTo3dRef = useRef(false);
  const showDesign = useCallback(() => {
    const map = mapRef.current;
    const plot = editorStateRef.current?.plot;
    const bounds = plotBounds();
    if (!map || !plot || !bounds) return;
    if (basemapRef.current === 'default') {
      changeBasemap('street');
      switchedTo3dRef.current = true;
    }
    if (map.getPitch() >= FLAT_PITCH) return;
    const view = clearestView(map, plot, map.getBearing() || -28);
    const fit = map.cameraForBounds(bounds, { padding: 80 });
    // Further out than the plot needs, so there is room for the height of the building.
    map.easeTo({ center: bounds.getCenter(), zoom: Math.min(fit?.zoom ?? map.getZoom(), 18.6) - 1.4, bearing: view.bearing, pitch: view.pitch, offset: [0, 120], duration: 1100 });
  }, [plotBounds, changeBasemap]);
  const hideDesign = useCallback(() => {
    if (switchedTo3dRef.current && basemapRef.current === 'street') changeBasemap('default');
    switchedTo3dRef.current = false;
  }, [changeBasemap]);

  const controls = useMemo<MapControls>(
    () => ({
      basemap,
      setBasemap: changeBasemap,
      opacity: mapOpacity,
      setOpacity: changeMapOpacity,
      fitPlot: zoomToPlot,
      topView: showTopView,
      tiltedView: showTiltedView,
      showDesign,
      hideDesign,
    }),
    [basemap, mapOpacity, changeBasemap, changeMapOpacity, zoomToPlot, showTopView, showTiltedView, showDesign, hideDesign],
  );

  useEffect(() => {
    callbacksRef.current.onControls(controls);
  }, [controls]);

  return (
    <main className="map-shell h-full w-full">
      <div ref={containerRef} className="map-canvas" />

      {status !== 'ready' && (
        <div className={`map-status ${status === 'error' ? 'map-status-error' : ''}`} role="status">
          {status === 'loading'
            ? 'Loading the Bangkok map…'
            : 'The map style could not load. Check your connection and reload.'}
        </div>
      )}
    </main>
  );
}
