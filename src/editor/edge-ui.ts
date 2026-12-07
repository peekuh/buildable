import type { Map as MapLibreMap } from 'maplibre-gl';
import { EDGE_KINDS, type EdgeKind } from './contract';

/** Which side of the anchor point the box sits on. */
export type PopupSide = 'left' | 'right' | 'above' | 'below';

/** Keep pointer and wheel input on our own elements away from the map's pan/zoom handlers. */
function isolate(el: HTMLElement) {
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel', 'pointerdown', 'touchstart', 'keydown', 'keyup']) {
    el.addEventListener(type, (e) => e.stopPropagation());
  }
}

const PANEL_STYLE =
  'display:flex;align-items:center;gap:6px;padding:6px 8px;background:#fff;border:1px solid #cbd5e1;' +
  'border-radius:8px;box-shadow:0 4px 14px rgba(15,23,42,.18);font:12px system-ui,sans-serif;color:#0f172a;';
const FIELD_STYLE = 'font:inherit;padding:3px 5px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;';

export interface EdgePopupView {
  kind: EdgeKind;
  metres: number;
  /** True when the edge has its own distance rather than its kind's. */
  manual: boolean;
}

/** The box that opens on a clicked edge: its kind and its own setback distance. */
export function createEdgePopup(
  map: MapLibreMap,
  on: { kind(kind: EdgeKind): void; setback(metres: number | null): void; close(): void },
) {
  const el = document.createElement('div');
  el.className = 'plot-edge-popup';
  el.style.cssText = PANEL_STYLE + 'position:absolute;left:0;top:0;z-index:4;';
  isolate(el);

  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Edge kind');
  select.style.cssText = FIELD_STYLE;
  for (const kind of EDGE_KINDS) select.add(new Option(kind, kind));
  select.addEventListener('change', () => on.kind(select.value as EdgeKind));

  const input = document.createElement('input');
  input.type = 'number';
  input.min = '0';
  input.step = '0.5';
  input.setAttribute('aria-label', 'Setback in metres');
  input.style.cssText = FIELD_STYLE + 'width:64px;text-align:right;';
  input.addEventListener('input', () => {
    const metres = Number(input.value);
    if (input.value.trim() !== '' && Number.isFinite(metres) && metres >= 0) on.setback(metres);
  });

  const unit = document.createElement('span');
  unit.textContent = 'm';
  unit.style.color = '#64748b';

  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = 'M';
  reset.title = 'Set on this edge only. Click to use the kind’s setback again.';
  reset.style.cssText =
    'font:600 11px system-ui,sans-serif;width:20px;height:20px;padding:0;border:1.5px solid #ea580c;' +
    'border-radius:4px;background:#fff;color:#ea580c;cursor:pointer;';
  reset.addEventListener('click', () => on.setback(null));

  el.append(select, input, unit, reset);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      on.close();
    } else if (e.key === 'Enter') (e.target as HTMLElement).blur();
  });

  // Positioned by hand rather than as a MapLibre Marker: markers cancel mousedown, which stops the
  // number field from taking focus and the select from opening.
  let shown = false;

  return {
    /** Show beside screen point `at` (map container pixels), on the given side of it. */
    show(at: [number, number], side: PopupSide, view: EdgePopupView) {
      select.value = view.kind;
      if (document.activeElement !== input) input.value = String(view.metres);
      reset.style.visibility = view.manual ? 'visible' : 'hidden';
      if (!shown) {
        map.getContainer().append(el);
        shown = true;
      }
      el.style.transform = `translate(${at[0]}px, ${at[1]}px) ${SIDE_SHIFT[side]}`;
    },
    hide() {
      if (!shown) return;
      el.remove();
      shown = false;
    },
    destroy() {
      el.remove();
    },
  };
}

const SIDE_SHIFT: Record<PopupSide, string> = {
  right: 'translate(0, -50%)',
  left: 'translate(-100%, -50%)',
  below: 'translate(-50%, 0)',
  above: 'translate(-50%, -100%)',
};

export interface MenuItem {
  label: string;
  disabled?: boolean;
  run(): void;
}

/** A right-click menu at a point on the map; closes on any outside press, Escape or camera move. */
export function createContextMenu(map: MapLibreMap) {
  let el: HTMLDivElement | null = null;
  const close = () => {
    el?.remove();
    el = null;
    window.removeEventListener('mousedown', close);
    window.removeEventListener('keydown', onKey, true);
    map.off('movestart', close);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  return {
    open(point: { x: number; y: number }, items: MenuItem[]) {
      close();
      el = document.createElement('div');
      el.className = 'plot-context-menu';
      el.setAttribute('role', 'menu');
      el.style.cssText =
        `position:absolute;left:${point.x}px;top:${point.y}px;z-index:5;min-width:150px;padding:4px;background:#fff;` +
        'border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 6px 18px rgba(15,23,42,.2);font:13px system-ui,sans-serif;';
      isolate(el);
      for (const item of items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('role', 'menuitem');
        b.textContent = item.label;
        b.disabled = !!item.disabled;
        b.style.cssText =
          'display:block;width:100%;padding:6px 10px;border:0;border-radius:5px;background:none;text-align:left;font:inherit;' +
          (item.disabled ? 'color:#94a3b8;cursor:default;' : 'color:#0f172a;cursor:pointer;');
        b.addEventListener('mouseenter', () => !item.disabled && (b.style.background = '#f1f5f9'));
        b.addEventListener('mouseleave', () => (b.style.background = 'none'));
        b.addEventListener('click', () => {
          close();
          item.run();
        });
        el.append(b);
      }
      map.getContainer().append(el);
      // Defer so the press that opened the menu does not close it.
      setTimeout(() => {
        window.addEventListener('mousedown', close);
        window.addEventListener('keydown', onKey, true);
        map.on('movestart', close);
      });
    },
    close,
  };
}
