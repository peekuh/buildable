import { Fragment } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Separator } from '@/components/ui/separator';
import { SOURCES, ZONES } from '../rules/data';

export type MouseButton = 'left' | 'right' | 'wheel';
export type TrackpadGesture = 'scroll' | 'pinch';

/** One way to do something: a mouse button, a key chord, a trackpad gesture, or a word like Drag. */
export interface HelpHint {
  /** Keys pressed together, in order. */
  keys?: string[];
  mouse?: MouseButton;
  gesture?: TrackpadGesture;
  /** What the mouse or gesture does there, such as Drag or Click. */
  text?: string;
}

export interface HelpItem {
  label: string;
  /** Alternatives, shown with "or" between them. */
  hints: HelpHint[];
}

export interface HelpGroup {
  id: string;
  title: string;
  items: HelpItem[];
}

/** The controls the editors and the map really answer to. */
export const HELP_GROUPS: HelpGroup[] = [
  {
    id: 'mouse',
    title: 'Mouse',
    items: [
      { label: 'Pan the map', hints: [{ mouse: 'left', text: 'Drag' }] },
      { label: 'Turn and tilt', hints: [{ mouse: 'right', text: 'Drag' }, { keys: ['Ctrl'], mouse: 'left', text: 'Drag' }] },
      { label: 'Zoom', hints: [{ mouse: 'wheel', text: 'Scroll' }] },
      { label: 'Draw the plot', hints: [{ mouse: 'left', text: 'Click' }] },
      { label: 'Move corners, edges and the plot', hints: [{ mouse: 'left', text: 'Drag' }] },
      { label: 'Edge kind and setback', hints: [{ mouse: 'left', text: 'Click edge' }] },
      { label: 'Add a corner', hints: [{ mouse: 'left', text: 'Double-click edge' }] },
      { label: 'Corner and edge menu', hints: [{ mouse: 'right', text: 'Click' }] },
    ],
  },
  {
    id: 'building',
    title: 'Building',
    items: [
      { label: 'Resize', hints: [{ mouse: 'left', text: 'Drag a wall' }] },
      { label: 'Add or remove floors', hints: [{ mouse: 'left', text: 'Drag the roof' }] },
      { label: 'Finer steps', hints: [{ keys: ['Shift'], text: 'Hold while dragging' }] },
      { label: 'Exact size', hints: [{ keys: ['0–9', 'Enter'] }] },
      { label: 'Change one block only', hints: [{ mouse: 'left', text: 'Click it' }] },
      { label: 'Delete picked block', hints: [{ keys: ['Delete'] }] },
      { label: 'Move a Studio building', hints: [{ mouse: 'left', text: 'Drag it' }] },
      { label: 'Turn a Studio building', hints: [{ mouse: 'left', text: 'Drag its ring' }] },
    ],
  },
  {
    id: 'trackpad',
    title: 'Trackpad',
    items: [
      { label: 'Pan the map', hints: [{ mouse: 'left', text: 'Drag' }] },
      { label: 'Turn and tilt', hints: [{ mouse: 'right', text: 'Drag' }, { keys: ['Ctrl'], mouse: 'left', text: 'Drag' }] },
      { label: 'Zoom', hints: [{ gesture: 'scroll', text: 'Two-finger scroll' }, { gesture: 'pinch', text: 'Pinch' }] },
      { label: 'Pan without editing', hints: [{ keys: ['Space'], mouse: 'left', text: 'Hold and drag' }] },
    ],
  },
  {
    id: 'keyboard',
    title: 'Keyboard',
    items: [
      { label: 'Polygon or rectangle tool', hints: [{ keys: ['P'] }, { keys: ['R'] }] },
      { label: 'Finish drawing', hints: [{ keys: ['Enter'] }] },
      { label: 'Close, cancel or step back', hints: [{ keys: ['Esc'] }] },
      { label: 'Undo last corner while drawing', hints: [{ keys: ['Backspace'] }] },
      { label: 'Remove corner under pointer', hints: [{ keys: ['Delete'] }] },
      { label: 'Undo', hints: [{ keys: ['Ctrl/⌘', 'Z'] }] },
      { label: 'Redo', hints: [{ keys: ['Ctrl/⌘', 'Shift', 'Z'] }, { keys: ['Ctrl/⌘', 'Y'] }] },
      { label: 'Pan without editing', hints: [{ keys: ['Space'], text: 'Hold while dragging' }] },
      { label: 'Pan the map', hints: [{ keys: ['← ↑ ↓ →'] }] },
      { label: 'Turn the map', hints: [{ keys: ['Shift', '←/→'] }] },
      { label: 'Tilt the map', hints: [{ keys: ['Shift', '↑/↓'] }] },
      { label: 'Zoom the map', hints: [{ keys: ['+ / −'] }, { keys: ['Ctrl/⌘ + / −'] }] },
      { label: 'Boundary conflicts', hints: [{ keys: ['A'] }] },
      { label: 'This help', hints: [{ keys: ['?'] }] },
    ],
  },
];

interface HelpPanelProps {
  onClose(): void;
}

/** The help box: how the map and editor answer to mouse, trackpad and keys, plus where the data comes from. */
export function HelpPanel({ onClose }: HelpPanelProps) {
  const zone = ZONES.P5;
  const source = SOURCES[zone.cite.source];

  return (
    <div className="flex w-full flex-col">
      <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-1">
        <h2 className="text-xs font-medium">Help</h2>
        <Button variant="ghost" size="icon-xs" aria-label="Close help" className="-mr-1 text-muted-foreground hover:text-foreground" onClick={onClose}>
          <X />
        </Button>
      </div>

      <div className="flex max-h-[min(68dvh,36rem)] flex-col gap-3 overflow-y-auto overscroll-contain px-3 pt-1 pb-3 [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin]">
        {HELP_GROUPS.map((group) => (
          <section key={group.id} aria-labelledby={`help-${group.id}`} className="flex flex-col gap-1">
            <h3 id={`help-${group.id}`} className="text-[11px] font-medium text-muted-foreground">
              {group.title}
            </h3>
            <ul className="flex flex-col divide-y divide-border/50 rounded-lg bg-muted/40 px-2">
              {group.items.map((item) => (
                <li key={item.label} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 py-1.5 text-[11px]">
                  <span className="min-w-0">{item.label}</span>
                  <span className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
                    {item.hints.map((hint, index) => (
                      <Fragment key={index}>
                        {index > 0 && <span className="text-[10px] text-muted-foreground">or</span>}
                        <HintChip hint={hint} />
                      </Fragment>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}

        <Separator />

        <section className="flex flex-col gap-1.5 text-[10px] text-muted-foreground" aria-labelledby="help-zone">
          <h3 id="help-zone" className="text-[11px] font-medium text-foreground/80">
            Zone {zone.code} · {zone.name}
          </h3>
          <div className="flex items-baseline justify-between gap-3">
            <span>Floor area ratio</span>
            <span className="tabular-nums">{zone.far} : 1</span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span>Open space</span>
            <span className="tabular-nums">{zone.osr * 100}% of floor area</span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="truncate">{source.name}</span>
            <a href={source.url} target="_blank" rel="noreferrer" className="shrink-0 underline-offset-2 hover:underline">
              {zone.cite.clause}
            </a>
          </div>
          <p className="leading-relaxed">
            Basemap © OpenFreeMap · data © OpenStreetMap contributors. Satellite imagery © Esri, Maxar, Earthstar Geographics, the GIS User Community.
          </p>
        </section>
      </div>
    </div>
  );
}

function HintChip({ hint }: { hint: HelpHint }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {hint.keys?.map((key, index) => (
        <Fragment key={index}>
          {index > 0 && <span className="text-[10px] text-muted-foreground">+</span>}
          <Kbd className="h-5 min-w-0 px-1 text-[10px]">{key}</Kbd>
        </Fragment>
      ))}
      {hint.mouse && <MouseGlyph button={hint.mouse} />}
      {hint.gesture && <TrackpadGlyph gesture={hint.gesture} />}
      {hint.text && <span className="text-[10px] text-muted-foreground">{hint.text}</span>}
    </span>
  );
}

/** A small mouse with the button or wheel the gesture uses filled in. */
function MouseGlyph({ button }: { button: MouseButton }) {
  return (
    <svg viewBox="0 0 18 26" aria-hidden="true" className="h-6 w-auto shrink-0 text-muted-foreground">
      <rect x="3" y="2" width="12" height="22" rx="6" className="fill-muted/60 stroke-current" strokeWidth="1.4" />
      {button === 'left' && <path d="M9 2.7A5.3 5.3 0 0 0 3.7 8v2H9z" className="fill-foreground" />}
      {button === 'right' && <path d="M9 2.7A5.3 5.3 0 0 1 14.3 8v2H9z" className="fill-foreground" />}
      {button === 'wheel' && <rect x="7.6" y="5" width="2.8" height="5" rx="1.3" className="fill-foreground" />}
      <path d="M3.7 10h10.6M9 2.7V10" className="fill-none stroke-current" strokeWidth="1.1" />
    </svg>
  );
}

/** A small trackpad with arrows for a two-finger scroll or a pinch. */
function TrackpadGlyph({ gesture }: { gesture: TrackpadGesture }) {
  return (
    <svg viewBox="0 0 24 18" aria-hidden="true" className="h-5 w-auto shrink-0 text-muted-foreground">
      <rect x="1.5" y="1.5" width="21" height="15" rx="3" className="fill-muted/60 stroke-current" strokeWidth="1.4" />
      {gesture === 'scroll' ? (
        <path d="M9 6.5l2-2 2 2M9 11.5l2 2 2-2" className="fill-none stroke-foreground" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      ) : (
        <path d="M7 9h10M9.5 6.5 7 9l2.5 2.5M14.5 6.5 17 9l-2.5 2.5" className="fill-none stroke-foreground" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}
