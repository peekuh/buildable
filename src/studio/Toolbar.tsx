import type { ReactNode } from 'react';
import { ArrowDownFromLine, Building2, Map as MapIcon, MapPin, Circle, CircleHelp, FilePlus2, Hexagon, Maximize, MousePointer2, PenTool, Redo2, Square, Triangle, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { Tool } from './Studio';
import { STARTERS, type StarterId } from './starters';

const BAR = 'rounded-2xl bg-card shadow-xl shadow-slate-900/10 ring-1 ring-foreground/5';
const outline = (d: string) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

const TOOLS: { id: Tool; label: string; key?: string; icon: ReactNode }[] = [
  { id: 'square', label: 'Square', key: 'S', icon: <Square /> },
  { id: 'circle', label: 'Circle', key: 'C', icon: <Circle /> },
  { id: 'hexagon', label: 'Hexagon', icon: <Hexagon /> },
  { id: 'triangle', label: 'Triangle', icon: <Triangle /> },
  { id: 'ell', label: 'L-shape', icon: outline('M4 3h7v10h9v8H4z') },
  { id: 'court', label: 'U-shape', icon: outline('M3 4h6v10h6V4h6v16H3z') },
  { id: 'cross', label: 'Cross', icon: outline('M9 3h6v6h6v6h-6v6H9v-6H3V9h6z') },
  { id: 'draw', label: 'Draw your own outline', key: 'L', icon: <PenTool /> },
];

const GLYPHS: Record<StarterId, string> = {
  spiral: 'M7 21 5 16l3-4-2-4 3-5h7l1 5 2 4-3 4 1 5zM5 16l11 0M8 12l11 0M6 8l11 0',
  stepped: 'M3 21V4h4v4h4v4h4v4h4v5z',
  taper: 'M4 21 9 3h6l5 18zM6 15h12M7.5 9h9',
  stacked: 'M4 21v-5h15v5zM6 16v-5h14v5zM5 11V6h12v5z',
  court: 'M3 4h6v10h6V4h6v16H3z',
  skyline: 'M2 21h20M4 21V11h4v10M8 21V3h4v18M12 21V8l5 3v10M17 21v-6h3v6',
  twin: 'M5 17V4h5v13M14 17V7h5v10M2 21v-4h20v4z',
};

function Pick({ label, keys, on, onClick, children }: { label: string; keys?: string; on?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <Button variant="ghost" size="icon-lg" aria-label={label} aria-pressed={on} title={keys ? `${label} (${keys})` : label} onClick={onClick} className={cn('rounded-xl', on && 'bg-emerald-100 text-emerald-900 hover:bg-emerald-100 hover:text-emerald-900')}>
      {children}
    </Button>
  );
}

interface TopBarProps {
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
  onClear: (() => void) | null;
  onMap(): void;
  /** Sends the picked building to the map; null when it isn't clear which one that is. */
  onSend: (() => void) | null;
  hasPlot: boolean;
  empty: boolean;
}

export function TopBar({ canUndo, canRedo, onUndo, onRedo, onClear, onMap, onSend, hasPlot, empty }: TopBarProps) {
  return (
    <div className={cn(BAR, 'absolute top-4 left-4 z-10 flex items-center gap-0.5 p-1')}>
      <Button variant="ghost" size="icon" aria-label="Back to the map" title="Back to the map" onClick={onMap}>
        <MapIcon />
      </Button>
      <Rule />
      <Button variant="ghost" size="icon" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={onUndo}>
        <Undo2 />
      </Button>
      <Button variant="ghost" size="icon" aria-label="Redo" title="Redo (Ctrl+Y)" disabled={!canRedo} onClick={onRedo}>
        <Redo2 />
      </Button>
      <Button variant="ghost" size="icon" aria-label="Start over" title="Start over (you can undo it)" disabled={!onClear} onClick={() => onClear?.()}>
        <FilePlus2 />
      </Button>
      {!empty && (
        <Button
          size="default"
          className="ml-1 rounded-xl bg-emerald-700 text-xs text-white hover:bg-emerald-800"
          disabled={!onSend}
          title={!onSend ? 'Pick the building to put on the map first' : hasPlot ? 'Put this building on your plot' : 'Take this building to the map, then draw a plot for it'}
          onClick={() => onSend?.()}
        >
          <MapPin />
          Put on map
        </Button>
      )}
    </div>
  );
}

interface ToolbarProps {
  tool: Tool;
  onTool(t: Tool): void;
  onStarter(id: StarterId): void;
  onFit(): void;
  onAbove(): void;
  /** Nothing made yet: say how to begin. */
  empty: boolean;
  /** This site has an assistant to build with. */
  canAsk: boolean;
  hint: ReactNode;
}

/** The one toolbar: pick, base shapes, ready-made buildings and the camera; with what to do next above it. */
export function Toolbar({ tool, onTool, onStarter, onFit, onAbove, empty, canAsk, hint }: ToolbarProps) {
  return (
    <>
      <div className="pointer-events-none absolute inset-x-0 bottom-5 z-10 flex flex-col items-center gap-3">
        {empty && tool === 'pick' ? (
          <div className="pointer-events-auto flex flex-col items-center gap-3 pb-2 text-center">
            <p className="text-sm text-slate-600">Choose a shape below and drag on the grid, or open a building to play with</p>
            <div className="flex flex-wrap justify-center gap-2 px-4">
              {(Object.keys(STARTERS) as StarterId[]).map((id) => (
                <button key={id} type="button" onClick={() => onStarter(id)} className={cn(BAR, 'flex w-24 flex-col items-center gap-2 px-2 py-3 text-xs outline-none transition-transform hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring')}>
                  <span className="text-emerald-800 [&_svg]:size-7 [&_svg]:stroke-[1.4]">{outline(GLYPHS[id])}</span>
                  {STARTERS[id].name}
                </button>
              ))}
            </div>
          </div>
        ) : (
          hint && (
            <p role="status" className="flex items-center gap-1 rounded-full bg-card/90 px-3.5 py-1.5 text-xs whitespace-nowrap text-slate-600 shadow-md shadow-slate-900/5 max-sm:hidden">
              {hint}
            </p>
          )
        )}
        <div role="toolbar" aria-label="Tools" className={cn(BAR, 'pointer-events-auto flex max-w-[calc(100vw-1rem)] items-center gap-0.5 overflow-x-auto p-1.5')}>
          <Pick label="Pick and change" keys="V" on={tool === 'pick'} onClick={() => onTool('pick')}>
            <MousePointer2 />
          </Pick>
          <Rule />
          {TOOLS.map((t) => (
            <Pick key={t.id} label={t.label} keys={t.key} on={tool === t.id} onClick={() => onTool(t.id)}>
              {t.icon}
            </Pick>
          ))}
          <Rule />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-lg" aria-label="Ready-made buildings" title="Ready-made buildings" className="rounded-xl">
                <Building2 />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" sideOffset={14} className="w-44">
              <DropdownMenuLabel>Ready-made buildings</DropdownMenuLabel>
              {(Object.keys(STARTERS) as StarterId[]).map((id) => (
                <DropdownMenuItem key={id} onSelect={() => onStarter(id)}>
                  {outline(GLYPHS[id])}
                  {STARTERS[id].name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Rule />
          <Pick label="See everything" keys="F" onClick={onFit}>
            <Maximize />
          </Pick>
          <Pick label="Look from above" keys="T" onClick={onAbove}>
            <ArrowDownFromLine />
          </Pick>
        </div>
      </div>
      <div className="absolute right-4 bottom-5 z-10 max-sm:top-4 max-sm:bottom-auto">
        <Help canAsk={canAsk} />
      </div>
    </>
  );
}

const Rule = () => <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />;

const ASK: [string, ReactNode] = ['Build with words', <Kbd>/</Kbd>];
const CONTROLS: [string, ReactNode][] = [
  ['Orbit', 'Drag an empty spot, or right-drag'],
  ['Pan', <><Kbd>Shift</Kbd> drag, or middle-drag</>],
  ['Zoom', 'Scroll or pinch'],
  ['Push/Pull', 'Drag a side or the roof'],
  ['Set a size', <>Type it, then <Kbd>Enter</Kbd></>],
  ['Pick several', <><Kbd>Shift</Kbd> click, or <Kbd>Ctrl</Kbd> <Kbd>A</Kbd></>],
  ['Take a copy along', <><Kbd>Ctrl</Kbd> drag an arrow or ring</>],
  ['Repeat the last copy', <><Kbd>Ctrl</Kbd> <Kbd>D</Kbd></>],
  ['Nudge', <><Kbd>← ↑ ↓ →</Kbd> <Kbd>PgUp</Kbd> <Kbd>PgDn</Kbd></>],
  ['Group, ungroup', <><Kbd>Ctrl</Kbd> <Kbd>G</Kbd> <Kbd>Shift</Kbd></>],
  ['Pick one part of a group', 'Click it again'],
  ['Next part up, down', <><Kbd>Tab</Kbd> <Kbd>Shift</Kbd> <Kbd>Tab</Kbd></>],
  ['Drop down', <Kbd>D</Kbd>],
  ['Finer steps', <>Hold <Kbd>Shift</Kbd></>],
  ['Undo, redo', <><Kbd>Ctrl</Kbd> <Kbd>Z</Kbd> <Kbd>Ctrl</Kbd> <Kbd>Y</Kbd></>],
];

function Help({ canAsk }: { canAsk: boolean }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-lg" aria-label="Help" title="Help" className={cn(BAR, 'size-11 hover:bg-card aria-expanded:bg-card')}>
          <CircleHelp />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={10} className="w-80 gap-0 rounded-2xl p-4 text-xs">
        <h2 className="pb-1 text-sm font-semibold">Controls</h2>
        <dl className="divide-y divide-border/60">
          {(canAsk ? [...CONTROLS, ASK] : CONTROLS).map(([what, how]) => (
            <div key={what} className="flex items-center justify-between gap-3 py-1.5">
              <dt>{what}</dt>
              <dd className="flex items-center gap-1 text-right text-muted-foreground">{how}</dd>
            </div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
