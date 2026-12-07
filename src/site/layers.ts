import type { FeatureCollection } from 'geojson';
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { SiteAnalysis } from './analyze';

// The basemap's own building layers (OpenFreeMap "liberty"), which demolished buildings leave.
const BASEMAP_BUILDING_LAYERS = ['building', 'building-3d'];
const SOURCE = 'site-buildings';
const LAYERS = ['site-crossing-fill', 'site-crossing-line', 'site-demolished', 'site-kept'];
// Below the plot editor's layers, so the plot and its handles stay on top.
const BELOW = 'plot-fill';

export interface SiteLayers {
  update(site: SiteAnalysis | null, kept: ReadonlySet<number>): void;
  destroy(): void;
}

/** Draws what the site analysis found and removes demolished buildings from the basemap. */
export function createSiteLayers(map: MapLibreMap): SiteLayers {
  const original = new Map<string, FilterSpecification | undefined>();
  for (const id of BASEMAP_BUILDING_LAYERS) if (map.getLayer(id)) original.set(id, map.getFilter(id) ?? undefined);

  map.addSource(SOURCE, { type: 'geojson', data: empty() });
  const before = map.getLayer(BELOW) ? BELOW : undefined;
  map.addLayer(
    {
      id: 'site-crossing-fill',
      type: 'fill',
      source: SOURCE,
      filter: ['==', ['get', 'role'], 'crossing'],
      paint: { 'fill-color': '#dc2626', 'fill-opacity': 0.22 },
    },
    before,
  );
  map.addLayer(
    {
      id: 'site-crossing-line',
      type: 'line',
      source: SOURCE,
      filter: ['==', ['get', 'role'], 'crossing'],
      paint: { 'line-color': '#dc2626', 'line-width': 2 },
    },
    before,
  );
  map.addLayer(
    {
      id: 'site-demolished',
      type: 'line',
      source: SOURCE,
      filter: ['==', ['get', 'role'], 'demolished'],
      paint: { 'line-color': '#475569', 'line-width': 1.5, 'line-dasharray': [2, 2], 'line-opacity': 0.8 },
    },
    before,
  );
  map.addLayer(
    {
      id: 'site-kept',
      type: 'line',
      source: SOURCE,
      filter: ['in', ['get', 'role'], ['literal', ['kept', 'part']]],
      paint: { 'line-color': '#b45309', 'line-width': 2.5 },
    },
    before,
  );

  return {
    update(site: SiteAnalysis | null, kept: ReadonlySet<number>) {
      const data = empty();
      const demolished: number[] = [];
      for (const b of site?.onPlot ?? []) {
        const role = kept.has(b.id) ? 'kept' : 'demolished';
        if (role === 'demolished') demolished.push(b.id);
        for (const ring of b.rings) {
          data.features.push({ type: 'Feature', properties: { role, id: b.id }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } });
        }
      }
      for (const b of site?.partsOnPlot ?? []) {
        for (const ring of b.rings) {
          data.features.push({ type: 'Feature', properties: { role: 'part', id: b.id }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } });
        }
      }
      for (const b of site?.crossing ?? []) {
        for (const ring of b.rings) {
          data.features.push({ type: 'Feature', properties: { role: 'crossing', id: b.id }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } });
        }
      }
      (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(data);
      for (const [id, filter] of original) {
        if (!map.getLayer(id)) continue;
        const hide: ExpressionSpecification = ['!', ['in', ['id'], ['literal', demolished]]];
        // The liberty style's building filters are expressions, so they combine with ours under "all".
        const combined = filter ? (['all', filter as ExpressionSpecification, hide] as FilterSpecification) : hide;
        map.setFilter(id, demolished.length ? combined : (filter ?? null));
      }
    },
    destroy() {
      for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      for (const [id, filter] of original) if (map.getLayer(id)) map.setFilter(id, filter ?? null);
    },
  };
}

function empty(): FeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}
