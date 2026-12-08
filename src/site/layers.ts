import type { Feature, FeatureCollection } from 'geojson';
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { SiteAnalysis } from './analyze';

// The basemap's own building layers (OpenFreeMap "liberty"), which demolished buildings leave.
const BASEMAP_BUILDING_LAYERS = ['building', 'building-3d'];
const BASEMAP_3D = 'building-3d';
const SOURCE = 'site-buildings';
const WARN_SOURCE = 'site-warnings';
const WARN_LAYERS = ['warn-fill', 'warn-glow', 'warn-core'];
const LAYERS = ['site-demolished', 'site-kept', ...WARN_LAYERS];
// Below the plot editor's layers, so the plot and its handles stay on top.
const BELOW = 'plot-fill';

const WARN = '#ef4423';
const WARN_DEEP = '#b42318';
const WARN_3D = '#f2b8ab'; // cut buildings in the 3D basemap: a tint, not a highlight

/** A warning the map can point at: every boundary conflict, the cut buildings, or one road. */
export type WarningKey = 'boundary' | 'crossing' | `road:${number}`;

export interface SiteLayers {
  update(site: SiteAnalysis | null, kept: ReadonlySet<number>, focus: WarningKey | null): void;
  /** Show or hide the in-map alerts (demolished and kept outlines stay). */
  setAlerts(on: boolean): void;
  destroy(): void;
}

/**
 * Draws what the site analysis found, removes demolished buildings from the basemap, and marks
 * each boundary conflict where it is: a thin line with a soft edge along the cut building's
 * outline or the road's centre line, and the building tinted in 3D. Hovering a warning in the
 * panel strengthens its marks.
 */
export function createSiteLayers(map: MapLibreMap): SiteLayers {
  const original = new Map<string, FilterSpecification | undefined>();
  for (const id of BASEMAP_BUILDING_LAYERS) if (map.getLayer(id)) original.set(id, map.getFilter(id) ?? undefined);
  // Liberty paints buildings one plain colour (a string); an expression also fits inside our "case".
  const original3dColor = map.getLayer(BASEMAP_3D)
    ? (map.getPaintProperty(BASEMAP_3D, 'fill-extrusion-color') as string | ExpressionSpecification | undefined)
    : undefined;

  map.addSource(SOURCE, { type: 'geojson', data: empty() });
  map.addSource(WARN_SOURCE, { type: 'geojson', data: empty() });
  const before = map.getLayer(BELOW) ? BELOW : undefined;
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

  // ------------------------------------------------------------------ warnings
  const focused: ExpressionSpecification = ['boolean', ['get', 'focus'], false];
  const lines: FilterSpecification = ['==', ['geometry-type'], 'LineString'];
  map.addLayer(
    {
      id: 'warn-fill',
      type: 'fill',
      source: WARN_SOURCE,
      filter: ['==', ['get', 'part'], 'footprint'],
      paint: { 'fill-color': WARN, 'fill-opacity': ['case', focused, 0.2, 0.08] },
    },
    before,
  );
  map.addLayer(
    {
      id: 'warn-glow',
      type: 'line',
      source: WARN_SOURCE,
      filter: lines,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': WARN, 'line-width': ['case', focused, 12, 6], 'line-blur': 4, 'line-opacity': ['case', focused, 0.45, 0.22] },
    },
    before,
  );
  map.addLayer({
    id: 'warn-core',
    type: 'line',
    source: WARN_SOURCE,
    filter: lines,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': WARN_DEEP, 'line-width': ['case', focused, 3, 1.5], 'line-opacity': 0.9 },
  });
  // The core line stays above the plot fill so a road under the plot reads clearly.
  if (map.getLayer('plot-edges')) map.moveLayer('warn-core', 'plot-edges');

  let alerts = true;
  let crossingIds: number[] = [];
  const tint3d = () => {
    if (!map.getLayer(BASEMAP_3D) || original3dColor === undefined) return;
    const ids = alerts ? crossingIds : [];
    map.setPaintProperty(BASEMAP_3D, 'fill-extrusion-color', ids.length ? ['case', ['in', ['id'], ['literal', ids]], WARN_3D, original3dColor] : original3dColor);
  };

  return {
    update(site: SiteAnalysis | null, kept: ReadonlySet<number>, focus: WarningKey | null) {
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
      (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(data);

      const warn = empty();
      const ids = new Set<number>();
      const crossingFocus = focus === 'boundary' || focus === 'crossing';
      for (const b of site?.crossing ?? []) {
        // Basemap buildings are styled by id; a complex shares one id across parts, so only tint
        // buildings the boundary cuts as a whole. Parts keep their outline.
        if (b.whole) ids.add(b.id);
        for (const ring of b.rings) {
          const closed = [...ring, ring[0]];
          warn.features.push(
            feature({ part: 'footprint', focus: crossingFocus }, { type: 'Polygon', coordinates: [closed] }),
            feature({ part: 'outline', focus: crossingFocus }, { type: 'LineString', coordinates: closed }),
          );
        }
      }
      site?.roadsInside.forEach((road, i) => {
        for (const line of road.lines) {
          warn.features.push(feature({ part: 'road', focus: focus === 'boundary' || focus === `road:${i}` }, { type: 'LineString', coordinates: line }));
        }
      });
      (map.getSource(WARN_SOURCE) as GeoJSONSource | undefined)?.setData(warn);

      // Tint the cut buildings themselves in the 3D basemap (whole mapped building, by id).
      crossingIds = [...ids];
      tint3d();

      for (const [id, filter] of original) {
        if (!map.getLayer(id)) continue;
        const hide: ExpressionSpecification = ['!', ['in', ['id'], ['literal', demolished]]];
        // The liberty style's building filters are expressions, so they combine with ours under "all".
        const combined = filter ? (['all', filter as ExpressionSpecification, hide] as FilterSpecification) : hide;
        map.setFilter(id, demolished.length ? combined : (filter ?? null));
      }
    },
    setAlerts(on: boolean) {
      alerts = on;
      for (const id of WARN_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
      tint3d();
    },
    destroy() {
      for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
      for (const id of [SOURCE, WARN_SOURCE]) if (map.getSource(id)) map.removeSource(id);
      for (const [id, filter] of original) if (map.getLayer(id)) map.setFilter(id, filter ?? null);
      if (map.getLayer(BASEMAP_3D) && original3dColor !== undefined) map.setPaintProperty(BASEMAP_3D, 'fill-extrusion-color', original3dColor);
    },
  };
}

function feature(properties: Record<string, unknown>, geometry: Feature['geometry']): Feature {
  return { type: 'Feature', properties, geometry };
}

function empty(): FeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}
