import { useEffect, useReducer } from 'react';
import { createPortal } from 'react-dom';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { EditorState, LngLat } from '../editor';
import type { SiteAnalysis } from './analyze';

/**
 * A chip on each existing building that stands on the plot: demolished by default, click to keep
 * it (it then stays in place and in 3D), click again to demolish.
 */
export function BuildingTags({ map, state, site, kept, onToggleKeep }: { map: MapLibreMap | null; state: EditorState; site: SiteAnalysis | null; kept: ReadonlySet<number>; onToggleKeep(id: number): void }) {
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    if (!map) return;
    map.on('move', redraw);
    return () => {
      map.off('move', redraw);
    };
  }, [map]);
  const plotShown = state.mode === 'editing' && !!state.plot?.closed;
  if (!map || !site || !plotShown || !site.onPlot.length) return null;
  return createPortal(
    <>
      {site.onPlot.map((b) => {
        const p = map.project(centroid(b.rings[0]));
        const isKept = kept.has(b.id);
        return (
          <button
            key={b.id}
            type="button"
            className={isKept ? 'building-tag is-kept' : 'building-tag'}
            style={{ transform: `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)` }}
            title={`${Math.round(b.areaM2)} m², about ${Math.round(b.heightM)} m tall`}
            onClick={() => onToggleKeep(b.id)}
          >
            {isKept ? 'Kept · demolish' : 'Demolished · keep'}
          </button>
        );
      })}
    </>,
    map.getContainer(),
  );
}

function centroid(ring: LngLat[]): LngLat {
  const n = ring.length;
  return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n];
}
