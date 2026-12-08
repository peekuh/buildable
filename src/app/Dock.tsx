import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DrawTool, EditorState, PlotEditor } from '../editor';
import { BUILDING_TYPES, type BuildingTypeId, TYPE_ORDER } from '../rules/data';
import { TYPE_COLORS } from '../rules/useRules';
import { SearchBox } from './SearchBox';

interface DockProps {
  editor: PlotEditor | null;
  state: EditorState;
  type: BuildingTypeId | null;
  onType(type: BuildingTypeId): void;
  onPlace(lngLat: [number, number]): void;
  alerts: boolean;
  onAlerts(on: boolean): void;
}

const TOOLS: { id: DrawTool; label: string; key: string; icon: ReactNode }[] = [
  { id: 'polygon', label: 'Polygon', key: 'P', icon: <path d="M4 15 3 6l7-3 7 5-3 8z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /> },
  { id: 'rectangle', label: 'Rectangle', key: 'R', icon: <rect x="3.5" y="5" width="13" height="10" rx="1" fill="none" stroke="currentColor" strokeWidth="1.6" /> },
];

/** A floating dock at the bottom of the map, as in Figma: drawing tool, place search, building type. */
export function Dock({ editor, state, type, onType, onPlace, alerts, onAlerts }: DockProps) {
  return (
    <div className="dock" role="toolbar" aria-label="Tools">
      <ToolSwitcher tool={state.tool} onTool={(t) => editor?.setTool(t)} />
      <span className="dock-divider" />
      <SearchBox onPick={onPlace} />
      <span className="dock-divider" />
      <TypePicker type={type} onType={onType} />
      <span className="dock-divider" />
      <AlertsToggle on={alerts} onChange={onAlerts} />
    </div>
  );
}

/** Turns the in-map conflict marks on and off (A); the rules panel still lists them. */
function AlertsToggle({ on, onChange }: { on: boolean; onChange(on: boolean): void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'a' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      onChange(!on);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on, onChange]);
  const label = on ? 'Hide map alerts (A)' : 'Show map alerts (A)';
  return (
    <button type="button" className={on ? 'dock-tool is-active' : 'dock-tool'} aria-pressed={on} aria-label={label} title={label} onClick={() => onChange(!on)}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M10 3.5 17.5 16h-15z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M10 8.5v3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="10" cy="14" r="0.9" fill="currentColor" />
        {!on && <path d="M3.5 3.5 16.5 16.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />}
      </svg>
    </button>
  );
}

/** Closes a popup on any press outside `ref`. */
function useDismiss(open: boolean, ref: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, ref, close]);
}

/** One button for the current tool, with a caret that opens the other tools above it (Figma's tool groups). */
function ToolSwitcher({ tool, onTool }: { tool: DrawTool; onTool(t: DrawTool): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useDismiss(open, ref, () => setOpen(false));
  const current = TOOLS.find((t) => t.id === tool) ?? TOOLS[0];
  return (
    <div className="tool-switcher" ref={ref}>
      <button type="button" className="dock-tool is-active" aria-label={`${current.label} tool`} title={`${current.label} (${current.key})`} onClick={() => onTool(current.id)}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          {current.icon}
        </svg>
      </button>
      <button type="button" className={open ? 'dock-caret is-open' : 'dock-caret'} aria-label="Choose drawing tool" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5 6 7.5l3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <ul className="dock-popup tool-menu" role="menu">
          {TOOLS.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={t.id === tool}
                className={t.id === tool ? 'tool-item is-active' : 'tool-item'}
                onClick={() => {
                  onTool(t.id);
                  setOpen(false);
                }}
              >
                <span className="tool-check" aria-hidden="true">
                  {t.id === tool ? '✓' : ''}
                </span>
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  {t.icon}
                </svg>
                <span className="tool-label">{t.label}</span>
                <kbd>{t.key}</kbd>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TypePicker({ type, onType }: { type: BuildingTypeId | null; onType(type: BuildingTypeId): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useDismiss(open, ref, () => setOpen(false));
  return (
    <div className="dock-type" ref={ref}>
      <button type="button" className={type ? 'dock-type-button' : 'dock-type-button is-empty'} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {type && <span className="type-swatch" style={{ background: TYPE_COLORS[type] }} />}
        {type ? BUILDING_TYPES[type].name : 'Building type'}
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 7.5 6 4.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <ul className="dock-popup type-popup" role="listbox" aria-label="Building type">
          {TYPE_ORDER.map((id) => (
            <li key={id}>
              <button
                type="button"
                role="option"
                aria-selected={type === id}
                className={type === id ? 'is-active' : undefined}
                onClick={() => {
                  onType(id);
                  setOpen(false);
                }}
              >
                <span className="type-swatch" style={{ background: TYPE_COLORS[id] }} />
                {BUILDING_TYPES[id].name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
