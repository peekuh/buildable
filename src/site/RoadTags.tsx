import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FeatureCollection } from 'geojson';
import type { GeoJSONSource, MapMouseEvent, Map as MapLibreMap } from 'maplibre-gl';
import type { EditorState, LngLat, PlotEditor } from '../editor';
import { type SiteAnalysis, roadClassName } from './analyze';

const SOURCE = 'road-highlight';
const LAYER = 'road-highlight';
const BELOW = 'plot-fill';
const COLOR = '#5b5bd6';
// Metres to pixels at Bangkok's latitude: 156,543 m per px at zoom 0 × cos(13.75°).
const M_PER_PX_Z0 = 152_000;

interface Road {
  edge: number;
  name: string | null;
  roadClass: string | null;
  widthM: number | null;
  estimated: boolean;
  anchor: LngLat;
  line: LngLat[];
}

/**
 * The roads along the plot, on the map: each one highlighted at its width. Clicking a highlighted
 * road opens a tag on it naming it and holding its width, editable in place (empty goes back to
 * the estimate); a click anywhere else closes it.
 */
export function RoadTags({ map, editor, state, site }: { map: MapLibreMap | null; editor: PlotEditor | null; state: EditorState; site: SiteAnalysis | null }) {
  const plot = state.mode === 'editing' && state.plot?.closed ? state.plot : null;
  const roads = useMemo((): Road[] => {
    if (!plot || !site || site.frontage.length !== plot.vertices.length) return [];
    const n = plot.vertices.length;
    return plot.edgeKinds.flatMap((kind, i): Road[] => {
      const f = site.frontage[i];
      if (kind !== 'front' && !f) return [];
      const a = plot.vertices[i];
      const b = plot.vertices[(i + 1) % n];
      const entered = plot.edgeRoadWidths[i];
      return [
        {
          edge: i,
          name: f?.name ?? null,
          roadClass: f?.roadClass ?? null,
          widthM: entered ?? f?.estimatedWidthM ?? null,
          estimated: entered == null,
          anchor: f?.anchor ?? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
          line: f?.line ?? [],
        },
      ];
    });
  }, [plot, site]);

  // Highlight layer, below the plot so the plot and its handles stay on top.
  useEffect(() => {
    if (!map || !editor) return;
    map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer(
      {
        id: LAYER,
        type: 'line',
        source: SOURCE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': COLOR,
          'line-opacity': 0.28,
          // The road's real width on the ground at every zoom.
          'line-width': ['interpolate', ['exponential', 2], ['zoom'], 10, ['*', ['get', 'w'], 1024 / M_PER_PX_Z0], 22, ['*', ['get', 'w'], 4_194_304 / M_PER_PX_Z0]],
        },
      },
      map.getLayer(BELOW) ? BELOW : undefined,
    );
    return () => {
      if (map.getLayer(LAYER)) map.removeLayer(LAYER);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map, editor]);

  useEffect(() => {
    const source = map?.getSource(SOURCE) as GeoJSONSource | undefined;
    const data: FeatureCollection = {
      type: 'FeatureCollection',
      features: roads
        .filter((r) => r.line.length > 1 && r.widthM)
        .map((r) => ({ type: 'Feature', properties: { w: r.widthM, edge: r.edge }, geometry: { type: 'LineString', coordinates: r.line } })),
    };
    source?.setData(data);
  }, [map, roads]);

  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    if (!map) return;
    const onClick = (e: MapMouseEvent) => {
      const hit = map.getLayer(LAYER) ? map.queryRenderedFeatures(e.point, { layers: [LAYER] })[0] : undefined;
      setOpen(hit ? Number(hit.properties.edge) : null);
    };
    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
    };
  }, [map]);

  // Re-place the tags whenever the camera moves.
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!map) return;
    map.on('move', redraw);
    return () => {
      map.off('move', redraw);
    };
  }, [map]);

  if (!map || !editor || !roads.length) return null;
  return createPortal(
    <>
      {roads.filter((r) => r.edge === open).map((r) => {
        const p = map.project(r.anchor);
        return (
          <RoadTag
            key={r.edge}
            road={r}
            x={p.x}
            y={p.y}
            onWidth={(m) => editor.setEdgeRoadWidth(r.edge, m)}
            onClose={() => setOpen(null)}
          />
        );
      })}
    </>,
    map.getContainer(),
  );
}

function RoadTag({ road: r, x, y, onWidth, onClose }: { road: Road; x: number; y: number; onWidth(m: number | null): void; onClose(): void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);
  const commit = () => {
    setEditing(false);
    const raw = text.trim();
    if (raw === '') return onWidth(null);
    const m = Number(raw);
    if (Number.isFinite(m) && m > 0) onWidth(m);
  };
  const label = r.name ?? (r.roadClass ? roadClassName(r.roadClass) : 'Road');
  return (
    <div className="road-tag" style={{ transform: `translate(${x}px, ${y}px) translate(-50%, -50%)` }}>
      <span className="road-tag-name">{label}</span>
      {editing ? (
        <input
          ref={inputRef}
          type="number"
          min={1}
          step={0.5}
          value={text}
          placeholder={r.estimated && r.widthM ? String(r.widthM) : ''}
          aria-label={`Width of ${label} in metres`}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') {
              setEditing(false);
              onClose();
            }
            e.stopPropagation();
          }}
        />
      ) : (
        <button
          type="button"
          title="Road width: click to change"
          onClick={() => {
            setText(r.estimated ? '' : String(r.widthM ?? ''));
            setEditing(true);
          }}
        >
          {r.widthM != null ? `${r.widthM} m` : 'set width'}
          {r.estimated && r.widthM != null && <span className="road-tag-est"> est.</span>}
        </button>
      )}
    </div>
  );
}
