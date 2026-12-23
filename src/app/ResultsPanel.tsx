import { useEffect, useId, useState } from 'react';
import { ChevronRight, Minus, PencilRuler, Plus, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { CELL_COLORS, CELL_LABELS } from '../massing/palette';
import { PARKING_SPACE_M2 } from '../rules/data';
import type { Design, DesignId, Evaluation } from '../rules/engine';
import type { RuleChoices } from '../rules/useRules';
import { FormPicker } from './FormPicker';
import { formatNumber } from './format';

interface Props {
  evaluation: Evaluation | null;
  choices: RuleChoices;
  onChange: (next: Partial<RuleChoices>) => void;
  /** Take the building away and go back to just the plot. */
  onRemove: () => void;
  /** Open the picked design in the Studio. */
  onStudio: () => void;
  error: string | null;
  /** A closed plot and a building type: the rules are being worked out. */
  hasPlot: boolean;
}

const MIN_PLATE_SLIDER_M2 = 300;

const CARD = 'bg-card shadow-lg shadow-black/30 ring-foreground/15';

/**
 * The two designs side by side as small switches (pick one), and below them one card for the
 * picked design: its form, look and height, with the figures and floor schedule folded away.
 */
export function ResultsPanel({ evaluation, choices, onChange, onRemove, onStudio, error, hasPlot }: Props) {
  if (!evaluation) {
    return (
      <Card size="sm" className={cn('w-full p-2.5', CARD)}>
        <p className={cn('px-0.5 text-[11px]', error ? 'text-destructive' : 'text-muted-foreground')}>
          {error ? `Couldn't work out the designs: ${error}` : hasPlot ? 'Working out the designs…' : choices.type ? 'Draw a plot to see the designs.' : 'Pick a building type in the dock.'}
        </p>
      </Card>
    );
  }
  const picked = evaluation.designs.find((d) => d.id === choices.design) ?? evaluation.designs[0];

  return (
    <div className="flex w-full flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        {evaluation.designs.map((d) => (
          <DesignTile key={d.id} design={d} selected={d.id === picked.id} onSelect={() => onChange({ design: d.id })} />
        ))}
      </div>
      {picked && (
        <Card size="sm" className={cn('w-full gap-0 p-0', CARD)}>
          <div className="flex max-h-[min(60dvh,calc(100dvh-17rem))] flex-col gap-2.5 overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin] p-2.5 max-sm:max-h-none max-sm:overflow-visible">
            <PickedDesign
              design={picked}
              unitWord={evaluation.type.unitWord}
              typeName={evaluation.type.name}
              plotAreaM2={evaluation.plotAreaM2}
              choices={choices}
              onChange={onChange}
              onRemove={onRemove}
              onStudio={onStudio}
            />
          </div>
        </Card>
      )}
    </div>
  );
}

function withCap(caps: RuleChoices['maxFloors'], id: DesignId, cap: number | null): RuleChoices['maxFloors'] {
  const next = { ...caps };
  if (cap == null) delete next[id];
  else next[id] = cap;
  return next;
}

/** One design at a glance: name, verdict, height and floors. */
function DesignTile({ design: d, selected, onSelect }: { design: Design; selected: boolean; onSelect(): void }) {
  const fails = d.checks.filter((c) => c.status === 'fail').length;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-xl p-2 text-left ring-1 transition-[transform,background-color,box-shadow] duration-150 ease-out outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]',
        CARD,
        d.id === 'C' && 'col-span-2',
        selected ? 'bg-secondary/95 ring-foreground/40' : 'hover:bg-card',
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
        <span className="grid size-4 shrink-0 place-items-center rounded-sm bg-background/60 text-[10px] text-muted-foreground">{d.id}</span>
        <span className="truncate">{d.name}</span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        <Badge variant={d.pass ? 'secondary' : 'destructive'} className="h-4 shrink-0 px-1.5 text-[10px]">
          {d.pass ? 'Pass' : `${fails} fail${fails === 1 ? '' : 's'}`}
        </Badge>
        {d.blocks.length > 0 ? (
          <span className="truncate tabular-nums">
            {formatNumber(d.heightM, 1)} m · {d.floorsAbove} floors
          </span>
        ) : (
          <span className="truncate">Doesn't fit</span>
        )}
      </span>
    </button>
  );
}

interface PickedDesignProps {
  design: Design;
  unitWord: string | null;
  typeName: string;
  plotAreaM2: number;
  choices: RuleChoices;
  onChange: (next: Partial<RuleChoices>) => void;
  onRemove: () => void;
  onStudio: () => void;
}

/** The picked design's form, look and height, with its figures folded under one Details line. */
function PickedDesign({ design: d, unitWord, typeName, plotAreaM2, choices, onChange, onRemove, onStudio }: PickedDesignProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const stats = [
    { label: 'Floor area', value: `${formatNumber(d.totalM2)} m²` },
    { label: 'Top floor', value: `${formatNumber(d.blocks[d.blocks.length - 1]?.areaM2 ?? 0)} m²` },
    ...(d.units != null ? [{ label: unitWord ? unitWord[0].toUpperCase() + unitWord.slice(1) : 'Units', value: formatNumber(d.units) }] : []),
    { label: 'Parking', value: `${formatNumber(d.parkingProvided)} / ${formatNumber(d.parkingRequired)}` },
    { label: 'FAR', value: formatNumber(d.far, 2) },
  ];
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="mr-auto text-xs font-medium">
          {d.id} · {d.name}
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label="Remove building" className="-mr-1 text-muted-foreground hover:text-foreground active:scale-[0.97]" onClick={onRemove}>
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end">
            Remove building
            <Kbd>Esc</Kbd>
          </TooltipContent>
        </Tooltip>
      </div>
      {d.blocks.length > 0 && (
        <Button variant="secondary" size="sm" className="w-full text-xs" onClick={onStudio}>
          <PencilRuler />
          Edit in Studio
        </Button>
      )}
      {d.id === 'C' && choices.own && <ParkingFloors floors={choices.own.parking} most={Math.max(0, d.floorsAbove - 1)} onChange={(parking) => onChange({ own: { ...choices.own!, parking } })} />}
      <FormPicker design={d} onPick={(form) => {
        const { [d.id]: _, ...plans } = choices.plans;
        onChange({ forms: { ...choices.forms, [d.id]: form }, plans, maxFloors: withCap(choices.maxFloors, d.id, null) });
      }} />
      {d.blocks.length > 0 && (
        <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={choices.look} onValueChange={(look) => look && onChange({ look: look as RuleChoices['look'] })} aria-label="Show the design as" className="w-full">
          <ToggleGroupItem value="shape" className="flex-1 text-[11px]">
            Shape
          </ToggleGroupItem>
          <ToggleGroupItem value="rooms" className="flex-1 text-[11px]">
            Rooms
          </ToggleGroupItem>
        </ToggleGroup>
      )}
      {d.blocks.length > 0 && choices.look === 'rooms' && <ColorKey design={d} />}
      {d.legalFloors > 1 && !d.edited && <FloorSlider design={d} onFloorCap={(cap) => onChange({ maxFloors: withCap(choices.maxFloors, d.id, cap) })} />}
      {d.id === 'A' && d.form === 'max' && !d.edited && d.blocks.length > 0 && (
        <PlateSlider design={d} chosen={choices.towerPlateM2} onChange={(v) => onChange({ towerPlateM2: v })} />
      )}

      <div className="border-t border-border/60 pt-2">
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={detailsOpen}
          aria-controls={detailsId}
          className="h-auto w-full justify-between px-0 py-0.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
          onClick={() => setDetailsOpen((open) => !open)}
        >
          Details
          <ChevronRight className={cn('size-3.5 transition-transform', detailsOpen && 'rotate-90')} aria-hidden="true" />
        </Button>
        <div id={detailsId}>
          {detailsOpen && (
            <div className="flex flex-col gap-2.5 pt-2">
              {d.blocks.length > 0 && (
                <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[11px]">
                  {stats.map((s) => (
                    <span key={s.label} className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-muted-foreground">{s.label}</span>
                      <span className="tabular-nums">{s.value}</span>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="allowed-space" className="gap-1.5 text-[11px] font-normal text-muted-foreground">
                  Allowed space
                </Label>
                <Switch id="allowed-space" size="sm" checked={choices.showEnvelope} onCheckedChange={(on) => onChange({ showEnvelope: on })} />
              </div>
              {d.blocks.length > 0 && <FloorSchedule design={d} typeName={typeName} plotAreaM2={plotAreaM2} />}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** How many floors above the ground floor of the user's own building hold cars. */
function ParkingFloors({ floors, most, onChange }: { floors: number; most: number; onChange: (n: number) => void }) {
  return (
    <div className="flex items-center justify-between text-[11px]">
      <span className="text-muted-foreground">Parking floors</span>
      <span className="flex items-center gap-1">
        <Button variant="ghost" size="icon-xs" aria-label="One parking floor less" disabled={floors < 1} onClick={() => onChange(floors - 1)}>
          <Minus />
        </Button>
        <span className="w-4 text-center tabular-nums">{floors}</span>
        <Button variant="ghost" size="icon-xs" aria-label="One parking floor more" disabled={floors >= most} onClick={() => onChange(floors + 1)}>
          <Plus />
        </Button>
      </span>
    </div>
  );
}

/** What the model's colours mean, with how many homes or rooms there are of each size. */
function ColorKey({ design: d }: { design: Design }) {
  const counts = new Map<string, number>();
  for (const b of d.blocks) for (const c of b.cells) counts.set(c.kind, (counts.get(c.kind) ?? 0) + b.floors);
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {CELL_LABELS.filter(([kind]) => counts.has(kind)).map(([kind, label]) => (
        <span key={kind} className="flex items-center gap-1.5">
          <span className="size-2 rounded-[2px]" style={{ background: CELL_COLORS[kind] }} />
          {label}
          {(kind === 'small' || kind === 'medium' || kind === 'large') && <span className="text-foreground tabular-nums">{formatNumber(counts.get(kind) ?? 0)}</span>}
        </span>
      ))}
    </div>
  );
}

/** Every floor with its area, summed: the totals in the card add up from here. */
function FloorSchedule({ design: d, typeName, plotAreaM2 }: { design: Design; typeName: string; plotAreaM2: number }) {
  let floor = 1;
  const rows = d.blocks.filter((b) => b.floors > 0).map((b, i) => {
    const from = floor;
    floor += b.floors;
    const use = b.use === 'ground' ? 'Ground floor' : b.use === 'parking' ? 'Parking' : typeName;
    const spaces = b.use === 'parking' ? Math.floor(b.areaM2 / PARKING_SPACE_M2) * b.floors : null;
    return { key: i, floors: b.floors === 1 ? `${from}` : `${from}–${from + b.floors - 1}`, use, per: b.areaM2, count: b.floors, sub: b.areaM2 * b.floors, spaces };
  });
  const sum = rows.reduce((s, r) => s + r.sub, 0);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">Floor schedule</span>
        <span className="text-muted-foreground tabular-nums">
          {d.floorsAbove} floors, {formatNumber(sum)} m²
        </span>
      </div>
      <Table className="text-[11px]">
        <TableHeader>
          <TableRow>
            <TableHead className="h-6 px-1">Floor</TableHead>
            <TableHead className="h-6 px-1">Use</TableHead>
            <TableHead className="h-6 px-1">Each</TableHead>
            <TableHead className="h-6 px-1">Total</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.key}>
              <TableCell className="px-1 py-0.5 tabular-nums">{r.floors}</TableCell>
              <TableCell className="px-1 py-0.5">
                {r.use}
                {r.spaces != null && <span className="text-muted-foreground"> · {formatNumber(r.spaces)}</span>}
              </TableCell>
              <TableCell className="px-1 py-0.5 tabular-nums">
                {r.count > 1 ? `${r.count} × ` : ''}
                {formatNumber(r.per)}
              </TableCell>
              <TableCell className="px-1 py-0.5 tabular-nums">{formatNumber(r.sub)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell colSpan={3} className="px-1 py-0.5">
              Total floor area
            </TableCell>
            <TableCell className="px-1 py-0.5 tabular-nums">{formatNumber(sum)}</TableCell>
          </TableRow>
          <TableRow>
            <TableCell colSpan={3} className="px-1 py-0.5">
              ÷ plot {formatNumber(plotAreaM2)} m² = floor area ratio
            </TableCell>
            <TableCell className="px-1 py-0.5 tabular-nums">{formatNumber(sum / plotAreaM2, 2)}</TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  );
}

/**
 * Caps a design's height in floors. Holds its own value while dragged, since the design it
 * reports back arrives a moment later from the worker.
 */
function FloorSlider({ design: d, onFloorCap }: { design: Design; onFloorCap: (cap: number | null) => void }) {
  const shown = d.floorCap ?? d.legalFloors;
  const [value, setValue] = useState(shown);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) setValue(shown);
  }, [shown, dragging]);
  const current = Math.min(value, d.legalFloors);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-muted-foreground">Floors</span>
        <span className="tabular-nums">
          {current} / {d.legalFloors}
        </span>
      </div>
      <Slider
        min={1}
        max={d.legalFloors}
        step={1}
        value={[current]}
        aria-label="Floors"
        onPointerDown={() => setDragging(true)}
        onPointerUp={() => setDragging(false)}
        onBlur={() => setDragging(false)}
        onValueChange={([next]) => {
          setValue(next);
          onFloorCap(next >= d.legalFloors ? null : next);
        }}
      />
      {d.floorCap != null && (
        <Button variant="link" size="xs" className="h-auto self-start px-0 text-[11px]" onClick={() => onFloorCap(null)}>
          Reset
        </Button>
      )}
    </div>
  );
}

/**
 * Sets design A's tower floor size. Wider floors hold the same total floor area in fewer storeys;
 * the largest setting fills the podium.
 */
function PlateSlider({ design: d, chosen, onChange }: { design: Design; chosen: number | null; onChange: (m2: number | null) => void }) {
  const max = Math.max(MIN_PLATE_SLIDER_M2, Math.floor(d.footprintM2 / 10) * 10);
  const shown = Math.min(max, chosen ?? d.towerPlateM2 ?? max);
  const [value, setValue] = useState(shown);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) setValue(shown);
  }, [shown, dragging]);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-muted-foreground">Tower base</span>
        <span className="tabular-nums">{formatNumber(value)} m²</span>
      </div>
      <Slider
        min={MIN_PLATE_SLIDER_M2}
        max={max}
        step={10}
        value={[value]}
        aria-label="Tower base"
        onPointerDown={() => setDragging(true)}
        onPointerUp={() => setDragging(false)}
        onBlur={() => setDragging(false)}
        onValueChange={([next]) => {
          setValue(next);
          onChange(next);
        }}
      />
      {chosen != null && (
        <Button variant="link" size="xs" className="h-auto self-start px-0 text-[11px]" onClick={() => onChange(null)}>
          Reset to the typical size
        </Button>
      )}
    </div>
  );
}
