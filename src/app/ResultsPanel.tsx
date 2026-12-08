import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { PARKING_SPACE_M2 } from '../rules/data';
import type { Design, DesignId, Evaluation } from '../rules/engine';
import type { RuleChoices } from '../rules/useRules';
import { formatNumber } from './format';

interface Props {
  evaluation: Evaluation | null;
  choices: RuleChoices;
  onChange: (next: Partial<RuleChoices>) => void;
  computeMs: number;
  error: string | null;
  /** A closed plot and a building type: the rules are being worked out. */
  hasPlot: boolean;
}

const MIN_PLATE_SLIDER_M2 = 300;

/** The designs the rules allow, with their stats and the controls that resize them. */
export function ResultsPanel({ evaluation, choices, onChange, computeMs, error, hasPlot }: Props) {
  return (
    <Card size="sm" className="flex w-full flex-col gap-2 bg-card/90 p-2.5 shadow-lg shadow-black/30 ring-foreground/15 backdrop-blur-md">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">Designs</span>
        {evaluation && (
          <Label htmlFor="allowed-space" className="gap-1.5 text-[11px] font-normal text-muted-foreground">
            Allowed space
            <Switch id="allowed-space" size="sm" checked={choices.showEnvelope} onCheckedChange={(on) => onChange({ showEnvelope: on })} />
          </Label>
        )}
      </div>

      {evaluation ? (
        <ScrollArea className="max-h-[calc(100dvh-7rem)]">
          <div className="flex flex-col gap-2 pr-1.5">
            {evaluation.designs.map((d) => (
              <DesignBlock
                key={d.id}
                design={d}
                selected={choices.design === d.id}
                onSelect={() => onChange({ design: d.id })}
                onFloorCap={(cap) => onChange({ maxFloors: withCap(choices.maxFloors, d.id, cap) })}
                unitWord={evaluation.type.unitWord}
                typeName={evaluation.type.name}
                plotAreaM2={evaluation.plotAreaM2}
                choices={choices}
                onChange={onChange}
              />
            ))}
            <p className="px-0.5 text-[11px] text-muted-foreground tabular-nums">
              Plot {formatNumber(evaluation.plotAreaM2)} m² · {formatNumber(computeMs)} ms
            </p>
          </div>
        </ScrollArea>
      ) : (
        <p className={cn('px-0.5 text-[11px]', error ? 'text-destructive' : 'text-muted-foreground')}>
          {error ? `Couldn't work out the designs: ${error}` : hasPlot ? 'Working out the designs…' : choices.type ? 'Draw a plot to see the designs.' : 'Pick a building type in the dock.'}
        </p>
      )}
    </Card>
  );
}

function withCap(caps: RuleChoices['maxFloors'], id: DesignId, cap: number | null): RuleChoices['maxFloors'] {
  const next = { ...caps };
  if (cap == null) delete next[id];
  else next[id] = cap;
  return next;
}

interface DesignBlockProps {
  design: Design;
  selected: boolean;
  onSelect: () => void;
  onFloorCap: (cap: number | null) => void;
  unitWord: string | null;
  typeName: string;
  plotAreaM2: number;
  choices: RuleChoices;
  onChange: (next: Partial<RuleChoices>) => void;
}

function DesignBlock({ design: d, selected, onSelect, onFloorCap, unitWord, typeName, plotAreaM2, choices, onChange }: DesignBlockProps) {
  const fails = d.checks.filter((c) => c.status === 'fail').length;
  const stats = [
    { label: 'Height', value: `${formatNumber(d.heightM, 1)} m` },
    { label: 'Floors', value: String(d.floorsAbove) },
    { label: 'Floor area', value: `${formatNumber(d.totalM2)} m²` },
    { label: 'FAR', value: formatNumber(d.far, 2) },
    ...(d.units != null ? [{ label: unitWord ?? 'Units', value: formatNumber(d.units) }] : []),
    { label: 'Parking', value: `${formatNumber(d.parkingProvided)} / ${formatNumber(d.parkingRequired)}` },
    { label: 'Top floor', value: `${formatNumber(d.blocks[d.blocks.length - 1]?.areaM2 ?? 0)} m²` },
  ];

  return (
    <div className="flex flex-col gap-1.5">
      <Button
        variant={selected ? 'secondary' : 'outline'}
        size="sm"
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          'h-auto w-full flex-col items-stretch gap-1.5 px-2 py-1.5 text-left whitespace-normal active:scale-[0.99]',
          selected && 'ring-1 ring-ring/40',
        )}
      >
        <span className="flex items-center gap-1.5 text-xs font-medium">
          <span className="grid size-4 shrink-0 place-items-center rounded-sm bg-background/60 text-[10px]">{d.id}</span>
          <span className="truncate">{d.name}</span>
          <Badge variant={d.pass ? 'secondary' : 'destructive'} className="ml-auto">
            {d.pass ? 'Passes' : `${fails} fail${fails === 1 ? '' : 's'}`}
          </Badge>
        </span>
        {d.blocks.length > 0 && (
          <span className="grid grid-cols-2 gap-x-3 text-[11px]">
            {stats.map((s) => (
              <span key={s.label} className="flex items-baseline justify-between gap-2">
                <span className="truncate text-muted-foreground">{s.label}</span>
                <span className="tabular-nums">{s.value}</span>
              </span>
            ))}
          </span>
        )}
      </Button>

      {selected && d.legalFloors > 1 && <FloorSlider design={d} onFloorCap={onFloorCap} />}
      {selected && d.id === 'A' && d.blocks.length > 0 && (
        <PlateSlider design={d} chosen={choices.towerPlateM2} onChange={(v) => onChange({ towerPlateM2: v })} />
      )}
      {selected && d.blocks.length > 0 && <FloorSchedule design={d} typeName={typeName} plotAreaM2={plotAreaM2} />}
    </div>
  );
}

/** Every floor with its area, summed: the totals in the card add up from here. */
function FloorSchedule({ design: d, typeName, plotAreaM2 }: { design: Design; typeName: string; plotAreaM2: number }) {
  let floor = 1;
  const rows = d.blocks.map((b, i) => {
    const from = floor;
    floor += b.floors;
    const use = b.use === 'ground' ? 'Ground floor' : b.use === 'parking' ? 'Parking' : typeName;
    const spaces = b.use === 'parking' ? Math.floor(b.areaM2 / PARKING_SPACE_M2) * b.floors : null;
    return { key: i, floors: b.floors === 1 ? `${from}` : `${from}–${from + b.floors - 1}`, use, per: b.areaM2, count: b.floors, sub: b.areaM2 * b.floors, spaces };
  });
  const sum = rows.reduce((s, r) => s + r.sub, 0);

  return (
    <details className="px-0.5">
      <summary className="cursor-pointer text-[11px] text-muted-foreground select-none">
        Floor schedule · {d.floorsAbove} floors, {formatNumber(sum)} m²
      </summary>
      <Table className="mt-1 text-[11px]">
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
    </details>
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
    <div className="flex flex-col gap-1 px-2">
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
    <div className="flex flex-col gap-1 px-2">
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
