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

// shadcn/ui dark popover look, set from TS because these nodes are built outside React. The
// positioning stays hand-done so the fields can take focus (a MapLibre Marker cancels mousedown).
const POPUP_CARD =
  'absolute top-0 left-0 z-[4] flex items-center gap-1.5 rounded-lg border border-border bg-popover/95 p-1 ' +
  'text-popover-foreground whitespace-nowrap shadow-lg shadow-black/30 backdrop-blur-md';
const FIELD =
  'h-7 rounded-md border border-input bg-input/40 px-1.5 text-xs text-foreground outline-none ' +
  'scheme-dark transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 ' +
  '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none';
const MENU_CARD =
  'absolute z-[5] min-w-[160px] rounded-lg border border-border bg-popover/95 p-1 ' +
  'text-popover-foreground shadow-lg shadow-black/30 backdrop-blur-md';
const MENU_ITEM =
  'block w-full rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors ' +
  'enabled:cursor-pointer enabled:hover:bg-muted disabled:cursor-default disabled:text-muted-foreground disabled:opacity-60';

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
  el.className = 'plot-edge-popup ' + POPUP_CARD;
  isolate(el);

  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Edge kind');
  select.className = FIELD + ' cursor-pointer';
  for (const kind of EDGE_KINDS) select.add(new Option(kind, kind));
  select.addEventListener('change', () => on.kind(select.value as EdgeKind));

  const input = document.createElement('input');
  input.type = 'number';
  input.min = '0';
  input.step = '0.5';
  input.setAttribute('aria-label', 'Setback in metres');
  input.className = FIELD + ' w-16 text-right tabular-nums';
  input.addEventListener('input', () => {
    const metres = Number(input.value);
    if (input.value.trim() !== '' && Number.isFinite(metres) && metres >= 0) on.setback(metres);
  });

  const unit = document.createElement('span');
  unit.textContent = 'm';
  unit.className = 'text-[10px] font-medium text-muted-foreground';

  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = 'M';
  reset.title = 'Set on this edge only. Click to use the kind’s setback again.';
  reset.className =
    'flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-amber-500/70 ' +
    'text-[10px] leading-none font-semibold text-amber-400 transition-colors hover:bg-amber-500/15';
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
      el.className = 'plot-context-menu ' + MENU_CARD;
      el.setAttribute('role', 'menu');
      el.style.left = `${point.x}px`;
      el.style.top = `${point.y}px`;
      isolate(el);
      for (const item of items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('role', 'menuitem');
        b.textContent = item.label;
        b.disabled = !!item.disabled;
        b.className = MENU_ITEM;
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
