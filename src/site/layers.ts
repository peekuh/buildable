import type { Feature, FeatureCollection } from 'geojson';
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { SiteAnalysis } from './analyze';

const BASEMAP_3D = 'building-3d'; // the basemap's own 3D buildings (OpenFreeMap "liberty")
const WARN_SOURCE = 'site-warnings';
const WARN_LAYERS = ['warn-fill', 'warn-glow', 'warn-core'];
// Below the plot editor's layers, so the plot and its handles stay on top.
const BELOW = 'plot-fill';

const WARN = '#ef4423';
const WARN_DEEP = '#b42318';
const WARN_3D = '#f2b8ab'; // cut buildings in the 3D basemap: a tint, not a highlight

/** A warning the map can point at: every boundary conflict, the cut buildings, or one road. */
export type WarningKey = 'boundary' | 'crossing' | `road:${number}`;

export interface SiteLayers {
  update(site: SiteAnalysis | null, focus: WarningKey | null): void;
  /** Show or hide the conflict marks; a focused warning shows either way. */
  setAlerts(on: boolean): void;
  /** Take the 3D buildings on the plot off the map while a design stands there instead. */
  setDesignShown(on: boolean): void;
  destroy(): void;
}

/**
 * Marks each boundary conflict where it is: a thin line with a soft edge along the cut building's
 * outline or the road's centre line, and the building tinted in 3D. The marks are off until the
 * user turns them on or points at a warning in the panel.
 */
export function createSiteLayers(map: MapLibreMap): SiteLayers {
  const originalFilter = map.getLayer(BASEMAP_3D) ? (map.getFilter(BASEMAP_3D) ?? null) : null;
  // Liberty paints buildings one plain colour (a string); an expression also fits inside our "case".
  const original3dColor = map.getLayer(BASEMAP_3D)
    ? (map.getPaintProperty(BASEMAP_3D, 'fill-extrusion-color') as string | ExpressionSpecification | undefined)
    : undefined;

  map.addSource(WARN_SOURCE, { type: 'geojson', data: empty() });
  const before = map.getLayer(BELOW) ? BELOW : undefined;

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
  let pointedAt = false;
  let designShown = false;
  let crossingIds: number[] = [];
  let onPlotIds: number[] = [];
  // Restyling the 3D buildings rebuilds their tiles, so only do it when the result differs.
  let tinted = '';
  let hidden = '';

  const showMarks = () => {
    const on = alerts || pointedAt;
    for (const id of WARN_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (!map.getLayer(BASEMAP_3D) || original3dColor === undefined) return;
    const ids = on ? crossingIds : [];
    if (ids.join() === tinted) return;
    tinted = ids.join();
    map.setPaintProperty(BASEMAP_3D, 'fill-extrusion-color', ids.length ? ['case', ['in', ['id'], ['literal', ids]], WARN_3D, original3dColor] : original3dColor);
  };

  const hideReplaced = () => {
    if (!map.getLayer(BASEMAP_3D)) return;
    const ids = designShown ? onPlotIds : [];
    if (ids.join() === hidden) return;
    hidden = ids.join();
    const hide: ExpressionSpecification = ['!', ['in', ['id'], ['literal', ids]]];
    // The liberty style's building filters are expressions, so they combine with ours under "all".
    const combined = originalFilter ? (['all', originalFilter as ExpressionSpecification, hide] as FilterSpecification) : hide;
    map.setFilter(BASEMAP_3D, ids.length ? combined : originalFilter);
  };

  return {
    update(site: SiteAnalysis | null, focus: WarningKey | null) {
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

      pointedAt = focus !== null;
      crossingIds = [...ids];
      onPlotIds = site?.onPlot ?? [];
      showMarks();
      hideReplaced();
    },
    setAlerts(on: boolean) {
      alerts = on;
      showMarks();
    },
    setDesignShown(on: boolean) {
      designShown = on;
      hideReplaced();
    },
    destroy() {
      for (const id of WARN_LAYERS) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(WARN_SOURCE)) map.removeSource(WARN_SOURCE);
      if (!map.getLayer(BASEMAP_3D)) return;
      map.setFilter(BASEMAP_3D, originalFilter);
      if (original3dColor !== undefined) map.setPaintProperty(BASEMAP_3D, 'fill-extrusion-color', original3dColor);
    },
  };
}

function feature(properties: Record<string, unknown>, geometry: Feature['geometry']): Feature {
  return { type: 'Feature', properties, geometry };
}

function empty(): FeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}
