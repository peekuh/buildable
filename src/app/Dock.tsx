import { useEffect, useRef, useState } from 'react';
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
}

/** A floating dock at the bottom of the map, as in Figma: drawing tools, place search, building type. */
export function Dock({ editor, state, type, onType, onPlace }: DockProps) {
  return (
    <div className="dock" role="toolbar" aria-label="Tools">
      <div className="dock-group" role="radiogroup" aria-label="Plot shape">
        <ToolButton tool="polygon" label="Polygon" active={state.tool === 'polygon'} onClick={() => editor?.setTool('polygon')}>
          <path d="M4 15 3 6l7-3 7 5-3 8z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        </ToolButton>
        <ToolButton tool="rectangle" label="Rectangle" active={state.tool === 'rectangle'} onClick={() => editor?.setTool('rectangle')}>
          <rect x="3.5" y="5" width="13" height="10" rx="1" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </ToolButton>
      </div>
      <span className="dock-divider" />
      <SearchBox onPick={onPlace} />
      <span className="dock-divider" />
      <TypePicker type={type} onType={onType} />
    </div>
  );
}

function ToolButton({ tool, label, active, onClick, children }: { tool: DrawTool; label: string; active: boolean; onClick(): void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-label={label}
      title={tool === 'polygon' ? 'Polygon: click to place corners' : 'Rectangle: drag on the map'}
      className={active ? 'dock-tool is-active' : 'dock-tool'}
      onClick={onClick}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}

function TypePicker({ type, onType }: { type: BuildingTypeId | null; onType(type: BuildingTypeId): void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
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
