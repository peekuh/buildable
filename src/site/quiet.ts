import type { LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';

/** Icons, shields and arrows that compete with a design. Street and district names stay. */
const HIDDEN = /^(poi_|highway-shield|road_shield|road_one_way|road_area_pattern|landcover_wetland|.*_hatching$)/;
const LABELS = '#7b818c';

const COLORS: [RegExp, string][] = [
  [/^background$/, '#eceef1'],
  [/^(water|waterway)/, '#d3dde6'],
  [/^(park|landcover_(wood|grass)|landuse_(pitch|track|cemetery))/, '#e1e7de'],
  [/_casing$/, '#d3d6dc'],
  [/_rail$/, '#c6cad1'],
  [/^(road|bridge|tunnel)_/, '#fbfbfc'],
  [/^(landuse|landcover|aeroway)/, '#e7e9ed'],
  [/^building$/, '#d9dce2'],
];

const COLOR_PROPERTY: Partial<Record<LayerSpecification['type'], string>> = { background: 'background-color', fill: 'fill-color', line: 'line-color' };

/**
 * Turns the street map into a pale model base while a design is showing, so the building is the
 * only colour on it, and back again. `layers` are the basemap's own; anything added later (the
 * plot, the design) is left alone.
 */
export function createQuietMap(map: MapLibreMap): { set(on: boolean): void } {
  let restore: (() => void)[] = [];
  return {
    set(on) {
      if (on === restore.length > 0) return;
      if (!on) {
        for (const undo of restore) undo();
        restore = [];
        return;
      }
      for (const layer of map.getStyle().layers) {
        if (!('source' in layer ? layer.source === 'openmaptiles' : layer.type === 'background')) continue;
        const { id } = layer;
        if (HIDDEN.test(id)) {
          const was = map.getLayoutProperty(id, 'visibility') ?? 'visible';
          map.setLayoutProperty(id, 'visibility', 'none');
          restore.push(() => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', was));
          continue;
        }
        const property = layer.type === 'symbol' ? 'text-color' : COLOR_PROPERTY[layer.type];
        const color = layer.type === 'symbol' ? LABELS : COLORS.find(([match]) => match.test(id))?.[1];
        if (!property || !color) continue;
        const was = map.getPaintProperty(id, property as 'fill-color');
        map.setPaintProperty(id, property as 'fill-color', color);
        restore.push(() => map.getLayer(id) && map.setPaintProperty(id, property as 'fill-color', was));
      }
    },
  };
}
