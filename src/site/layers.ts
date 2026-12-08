import type { Feature, FeatureCollection } from 'geojson';
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { SiteAnalysis } from './analyze';

// The basemap's own building layers (OpenFreeMap "liberty"), which demolished buildings leave.
const BASEMAP_BUILDING_LAYERS = ['building', 'building-3d'];
const BASEMAP_3D = 'building-3d';
const SOURCE = 'site-buildings';
const WARN_SOURCE = 'site-warnings';
const LAYERS = [
  'site-demolished',
  'site-kept',
  'warn-fill',
  'warn-halo',
  'warn-glow',
  'warn-core',
  'warn-crown',
];
// Below the plot editor's layers, so the plot and its handles stay on top.
const BELOW = 'plot-fill';

const WARN = '#ef4423';
const WARN_HOT = '#ff7a1a';
const WARN_DEEP = '#b42318';
const PULSE_MS = 1600;
const CROWN_GAP_M = 0.6; // the glowing crown floats this far above the roof, clear of z-fighting
const CROWN_DEPTH_M = 1.5;
const CROWN_MIN_PITCH = 20; // from straight above a crown would just cover the footprint's own glow

/** A warning the map can point at; `key` matches the panel's list items. */
export type WarningKey = 'crossing' | `road:${number}`;

export interface SiteLayers {
  update(site: SiteAnalysis | null, kept: ReadonlySet<number>, focus: WarningKey | null): void;
  destroy(): void;
}

/**
 * Draws what the site analysis found, removes demolished buildings from the basemap, and makes
 * each boundary conflict glow where it is: a pulsing halo along the cut building's outline or the
 * road's centre line, the building itself tinted in 3D with a glowing crown above its roof.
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
      paint: { 'fill-color': WARN, 'fill-opacity': 0.2 },
    },
    before,
  );
  // A soft glow is three strokes of the same line: wide and very blurred, medium, and a sharp core.
  map.addLayer(
    {
      id: 'warn-halo',
      type: 'line',
      source: WARN_SOURCE,
      filter: lines,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': WARN_HOT, 'line-width': ['case', focused, 44, 30], 'line-blur': ['case', focused, 26, 18], 'line-opacity': 0.3 },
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
      paint: { 'line-color': WARN, 'line-width': ['case', focused, 18, 12], 'line-blur': 6, 'line-opacity': 0.5 },
    },
    before,
  );
  map.addLayer(
    {
      id: 'warn-core',
      type: 'line',
      source: WARN_SOURCE,
      filter: lines,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': WARN_DEEP, 'line-width': ['case', focused, 4, 2.5] },
    },
  );
  // In 3D the outline sits under the building; a crown floating over the roof marks it from afar.
  map.addLayer({
    id: 'warn-crown',
    type: 'fill-extrusion',
    source: WARN_SOURCE,
    filter: ['==', ['get', 'part'], 'crown'],
    paint: {
      'fill-extrusion-color': WARN_HOT,
      'fill-extrusion-base': ['get', 'base'],
      'fill-extrusion-height': ['get', 'top'],
      'fill-extrusion-opacity': 0.7,
    },
  });
  // The core line stays above the plot fill so a road under the plot reads clearly.
  if (map.getLayer('plot-edges')) map.moveLayer('warn-core', 'plot-edges');

  // ------------------------------------------------------------------ pulse
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0;
  let pulsing = false;
  const setPulse = (s: number) => {
    // s runs 0..1; the glow breathes rather than blinks.
    map.setPaintProperty('warn-halo', 'line-opacity', 0.18 + 0.32 * s);
    map.setPaintProperty('warn-glow', 'line-opacity', 0.35 + 0.4 * s);
    map.setPaintProperty('warn-fill', 'fill-opacity', 0.12 + 0.16 * s);
    map.setPaintProperty('warn-crown', 'fill-extrusion-opacity', 0.35 + 0.45 * s);
  };
  const tick = (t: number) => {
    frame = 0;
    if (!pulsing) return;
    setPulse(0.5 + 0.5 * Math.sin((t / PULSE_MS) * 2 * Math.PI));
    frame = requestAnimationFrame(tick);
  };
  const startPulse = (on: boolean) => {
    pulsing = on && !reduceMotion.matches && !document.hidden;
    if (pulsing && !frame) frame = requestAnimationFrame(tick);
    if (!pulsing) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      setPulse(0.7);
    }
  };
  let hasWarnings = false;
  const onVisibility = () => startPulse(hasWarnings);
  document.addEventListener('visibilitychange', onVisibility);
  reduceMotion.addEventListener('change', onVisibility);

  // The crown marks a building standing in 3D; with a flat basemap or a top-down view it would float
  // over nothing or hide the outline's glow.
  const placeCrown = () => {
    const buildings3d = map.getLayer(BASEMAP_3D) && map.getLayoutProperty(BASEMAP_3D, 'visibility') !== 'none';
    const show = buildings3d && map.getPitch() >= CROWN_MIN_PITCH;
    if ((map.getLayoutProperty('warn-crown', 'visibility') !== 'none') !== show) {
      map.setLayoutProperty('warn-crown', 'visibility', show ? 'visible' : 'none');
    }
  };
  placeCrown();
  map.on('pitch', placeCrown);
  map.on('styledata', placeCrown);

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
      const crossingIds = new Set<number>();
      const crossingFocus = focus === 'crossing';
      for (const b of site?.crossing ?? []) {
        // Basemap buildings are styled by id; a complex shares one id across parts, so only tint
        // buildings the boundary cuts as a whole. Parts keep their glow and crown.
        if (b.whole) crossingIds.add(b.id);
        for (const ring of b.rings) {
          const closed = [...ring, ring[0]];
          warn.features.push(
            feature({ part: 'footprint', focus: crossingFocus }, { type: 'Polygon', coordinates: [closed] }),
            feature({ part: 'outline', focus: crossingFocus }, { type: 'LineString', coordinates: closed }),
          );
          if (b.heightM > 0) {
            warn.features.push(
              feature(
                { part: 'crown', base: b.heightM + CROWN_GAP_M, top: b.heightM + CROWN_GAP_M + CROWN_DEPTH_M },
                { type: 'Polygon', coordinates: [closed] },
              ),
            );
          }
        }
      }
      site?.roadsInside.forEach((road, i) => {
        for (const line of road.lines) {
          warn.features.push(feature({ part: 'road', focus: focus === `road:${i}` }, { type: 'LineString', coordinates: line }));
        }
      });
      (map.getSource(WARN_SOURCE) as GeoJSONSource | undefined)?.setData(warn);

      // Tint the cut buildings themselves in the 3D basemap (whole mapped building, by id).
      if (map.getLayer(BASEMAP_3D) && original3dColor !== undefined) {
        const ids = [...crossingIds];
        map.setPaintProperty(
          BASEMAP_3D,
          'fill-extrusion-color',
          ids.length ? ['case', ['in', ['id'], ['literal', ids]], '#f3a08f', original3dColor] : original3dColor,
        );
      }

      for (const [id, filter] of original) {
        if (!map.getLayer(id)) continue;
        const hide: ExpressionSpecification = ['!', ['in', ['id'], ['literal', demolished]]];
        // The liberty style's building filters are expressions, so they combine with ours under "all".
        const combined = filter ? (['all', filter as ExpressionSpecification, hide] as FilterSpecification) : hide;
        map.setFilter(id, demolished.length ? combined : (filter ?? null));
      }

      hasWarnings = warn.features.length > 0;
      startPulse(hasWarnings);
    },
    destroy() {
      startPulse(false);
      document.removeEventListener('visibilitychange', onVisibility);
      reduceMotion.removeEventListener('change', onVisibility);
      map.off('pitch', placeCrown);
      map.off('styledata', placeCrown);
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
