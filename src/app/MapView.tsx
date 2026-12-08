import { useEffect, useRef, useState } from 'react';
import {
  LngLatBounds,
  Map as MapLibreMap,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
} from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { createPlotEditor, type EditorState, type PlotEditor } from '../editor';

// MapLibre 6 resolves its worker beside its own module, which breaks once Vite bundles or
// prebundles that module. Point it at the worker file Vite emits (hashed, self-contained).
setWorkerUrl(maplibreWorkerUrl);

interface MapDebug {
  map: MapLibreMap;
  readonly editor: PlotEditor | null;
  readonly state: EditorState | null;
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
const STYLE_TIMEOUT_MS = 20_000;
// A white sheet over the basemap (below the editor's layers): fading the map means making it opaquer.
const VEIL_SOURCE_ID = 'basemap-veil';
const VEIL_LAYER_ID = 'basemap-veil';

/** Default: the street map flat, without 3D buildings. Street: with them. Satellite: imagery. */
type Basemap = 'default' | 'street' | 'satellite';
const BUILDINGS_3D_LAYER_ID = 'building-3d';
const BUILDINGS_2D_LAYER_ID = 'building';
type MapStatus = 'loading' | 'ready' | 'error';

interface MapViewProps {
  onMapReady(map: MapLibreMap | null): void;
  onEditorReady(editor: PlotEditor | null): void;
  onEditorState(state: EditorState): void;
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

export function MapView({ onMapReady, onEditorReady, onEditorState }: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const editorRef = useRef<PlotEditor | null>(null);
  const editorStateRef = useRef<EditorState | null>(null);
  const basemapRef = useRef<Basemap>('default');
  const mapOpacityRef = useRef(100);
  const callbacksRef = useRef({ onMapReady, onEditorReady, onEditorState });
  const [basemap, setBasemap] = useState<Basemap>('default');
  const [mapOpacity, setMapOpacity] = useState(100);
  const [status, setStatus] = useState<MapStatus>('loading');

  useEffect(() => {
    callbacksRef.current = { onMapReady, onEditorReady, onEditorState };
  }, [onMapReady, onEditorReady, onEditorState]);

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
      canvasContextAttributes: { antialias: true },
    });
    mapRef.current = map;
    map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(new ScaleControl({ unit: 'metric', maxWidth: 120 }), 'bottom-left');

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
      if (isDebug) delete window.__buildable;
      map.remove();
    };
  }, []);

  const changeBasemap = (next: Basemap) => {
    setBasemap(next);
    basemapRef.current = next;
    if (mapRef.current) applyBasemap(mapRef.current, next);
  };

  const plotBounds = (): LngLatBounds | null => {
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
  };

  const showTopView = () => {
    const map = mapRef.current;
    if (!map) return;
    const bounds = plotBounds();
    if (bounds) {
      map.fitBounds(bounds, { padding: 80, pitch: 0, bearing: 0, duration: 900 });
    } else {
      map.easeTo({ pitch: 0, bearing: 0, duration: 900 });
    }
  };

  const changeMapOpacity = (percent: number) => {
    setMapOpacity(percent);
    mapOpacityRef.current = percent;
    if (mapRef.current) applyMapOpacity(mapRef.current, percent);
  };

  /** Frame the plot without changing the tilt or rotation the user chose. */
  const zoomToPlot = () => {
    const map = mapRef.current;
    const bounds = plotBounds();
    if (!map || !bounds) return;
    map.fitBounds(bounds, { padding: 80, bearing: map.getBearing(), pitch: map.getPitch(), duration: 700 });
  };

  const showGlobeView = () => {
    const map = mapRef.current;
    if (!map) return;
    const bounds = plotBounds();
    map.easeTo({
      center: bounds ? bounds.getCenter() : map.getCenter(),
      pitch: 60,
      bearing: map.getBearing(),
      duration: 900,
    });
  };

  return (
    <main className="map-shell">
      <div ref={containerRef} className="map-canvas" />

      <div className="map-controls">
        <div className="segmented" role="group" aria-label="Basemap">
          <button
            type="button"
            aria-pressed={basemap === 'default'}
            onClick={() => changeBasemap('default')}
          >
            Default
          </button>
          <button
            type="button"
            aria-pressed={basemap === 'street'}
            onClick={() => changeBasemap('street')}
          >
            Street 3D
          </button>
          <button
            type="button"
            aria-pressed={basemap === 'satellite'}
            onClick={() => changeBasemap('satellite')}
          >
            Satellite
          </button>
        </div>

        <div className="map-actions" role="group" aria-label="Camera">
          <button type="button" onClick={zoomToPlot}>
            Fit plot
          </button>
          <button type="button" onClick={showTopView}>
            Top view
          </button>
          <button type="button" onClick={showGlobeView}>
            Globe view
          </button>
        </div>

        <label className="map-opacity">
          <span>Map</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={mapOpacity}
            onChange={(e) => changeMapOpacity(Number(e.target.value))}
            aria-label="Basemap opacity"
          />
          <span className="map-opacity-value">{mapOpacity}%</span>
        </label>
      </div>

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
