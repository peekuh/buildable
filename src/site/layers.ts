import type { Feature, FeatureCollection } from 'geojson';
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { LngLat } from '../editor';
import type { SiteAnalysis } from './analyze';
import { createQuietMap } from './quiet';

const BASEMAP_3D = 'building-3d'; // the basemap's own 3D buildings (OpenFreeMap "liberty")
const WARN_SOURCE = 'site-warnings';
const CLEAR_SOURCE = 'site-clear-parts'; // parts of a hidden complex that stand clear of the plot
const CLEAR_LAYER = 'site-clear-parts';
const SHADOW_SOURCE = 'site-shadows';
const SHADOW_LAYER = 'site-shadows';
const QUIET_3D = '#eef0f3';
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
  /**
   * While a design stands on the plot: quiet the basemap to pale grey, take the 3D buildings on
   * the plot out of its way, and let its neighbours cast shadows.
   */
  setDesignShown(on: boolean): void;
  setShadows(polygons: LngLat[][][]): void;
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

  const quiet = createQuietMap(map);
  if (map.getLayer(BASEMAP_3D)) {
    map.addSource(CLEAR_SOURCE, { type: 'geojson', data: empty() });
    map.addLayer(
      {
        id: CLEAR_LAYER,
        type: 'fill-extrusion',
        source: CLEAR_SOURCE,
        layout: { visibility: 'none' },
        paint: { 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-color': QUIET_3D },
      },
      BASEMAP_3D,
    );
  }
  map.addSource(SHADOW_SOURCE, { type: 'geojson', data: empty() });
  map.addLayer(
    { id: SHADOW_LAYER, type: 'fill', source: SHADOW_SOURCE, paint: { 'fill-color': '#1b2430', 'fill-opacity': 0.14, 'fill-antialias': false } },
    map.getLayer('building') ? 'building' : undefined,
  );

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
  let touching: number[] = [];
  // Restyling the 3D buildings rebuilds their tiles, so only do it when the result differs.
  let tinted = 'false|';
  let hidden = '';

  const showMarks = () => {
    const on = alerts || pointedAt;
    for (const id of WARN_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (!map.getLayer(BASEMAP_3D) || original3dColor === undefined) return;
    const ids = on ? crossingIds : [];
    const plain = designShown ? QUIET_3D : original3dColor;
    const key = `${designShown}|${ids.join()}`;
    if (key === tinted) return;
    tinted = key;
    map.setPaintProperty(BASEMAP_3D, 'fill-extrusion-color', ids.length ? ['case', ['in', ['id'], ['literal', ids]], WARN_3D, plain] : plain);
  };

  const hideReplaced = () => {
    if (!map.getLayer(BASEMAP_3D)) return;
    const ids = designShown ? touching : [];
    if (ids.join() === hidden) return;
    hidden = ids.join();
    const hide: ExpressionSpecification = ['!', ['in', ['id'], ['literal', ids]]];
    // The liberty style's building filters are expressions, so they combine with ours under "all".
    const combined = originalFilter ? (['all', originalFilter as ExpressionSpecification, hide] as FilterSpecification) : hide;
    map.setFilter(BASEMAP_3D, ids.length ? combined : originalFilter);
  };

  /** The put-back parts show exactly when the basemap's own 3D buildings do. */
  const matchClear = () => {
    if (!map.getLayer(CLEAR_LAYER)) return;
    const on = designShown && map.getLayoutProperty(BASEMAP_3D, 'visibility') !== 'none';
    if ((map.getLayoutProperty(CLEAR_LAYER, 'visibility') !== 'none') !== on) map.setLayoutProperty(CLEAR_LAYER, 'visibility', on ? 'visible' : 'none');
    if (map.getLayer(SHADOW_LAYER)) map.setLayoutProperty(SHADOW_LAYER, 'visibility', on ? 'visible' : 'none');
  };
  map.on('styledata', matchClear);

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
      touching = site?.touching ?? [];
      const clear = empty();
      for (const c of site?.clear ?? []) clear.features.push(feature({ base: c.baseM, height: c.heightM }, { type: 'Polygon', coordinates: [[...c.ring, c.ring[0]]] }));
      (map.getSource(CLEAR_SOURCE) as GeoJSONSource | undefined)?.setData(clear);
      showMarks();
      hideReplaced();
    },
    setAlerts(on: boolean) {
      alerts = on;
      showMarks();
    },
    setDesignShown(on: boolean) {
      designShown = on;
      quiet.set(on);
      showMarks();
      hideReplaced();
      matchClear();
    },
    setShadows(polygons) {
      const shadows = empty();
      if (polygons.length) shadows.features.push(feature({}, { type: 'MultiPolygon', coordinates: polygons }));
      (map.getSource(SHADOW_SOURCE) as GeoJSONSource | undefined)?.setData(shadows);
    },
    destroy() {
      map.off('styledata', matchClear);
      quiet.set(false);
      for (const id of [CLEAR_LAYER, SHADOW_LAYER]) if (map.getLayer(id)) map.removeLayer(id);
      for (const id of [CLEAR_SOURCE, SHADOW_SOURCE]) if (map.getSource(id)) map.removeSource(id);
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
