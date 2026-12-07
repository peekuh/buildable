// Dev-only harness (served at /editor-lab.html, not part of the build): the editor alone on a map,
// exposed on window for scripted browser checks.
import { Map as MapLibreMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { createPlotEditor } from './index';

const map = new MapLibreMap({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [100.5603, 13.7375],
  zoom: 17,
});
const out = document.getElementById('state')!;
map.once('load', () => {
  const editor = createPlotEditor(map);
  editor.subscribe((s) => {
    out.textContent = JSON.stringify({ mode: s.mode, blocked: s.blockedReason, issues: s.issues.map((i) => i.kind), corners: s.plot?.vertices.length, area: s.metrics?.areaM2.toFixed(1), bulges: s.plot?.bulges.map((b) => +b.toFixed(3)), undo: s.canUndo, redo: s.canRedo });
  });
  Object.assign(window, { map, editor, ready: true });
});
