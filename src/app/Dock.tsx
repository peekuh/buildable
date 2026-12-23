import {
  Building2,
  Check,
  Pentagon,
  Ruler,
  Square,
  TrainFront,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { DrawTool, EditorState, PlotEditor } from '../editor';
import { BUILDING_TYPES, type BuildingTypeId, TYPE_ORDER } from '../rules/data';
import { type RuleChoices, TYPE_COLORS } from '../rules/useRules';
import type { Station } from '../site/analyze';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Solid } from '../studio/model';
import { OwnMenu } from './OwnMenu';
import { SearchBox } from './SearchBox';

interface DockProps {
  editor: PlotEditor | null;
  state: EditorState;
  type: BuildingTypeId | null;
  onType(t: BuildingTypeId): void;
  onRemoveBuilding(): void;
  onPlace(lngLat: [number, number]): void;
  station: RuleChoices['station'];
  onStation(s: RuleChoices['station']): void;
  stationFound: Station | null;
  nearStation: boolean;
  onOwn(solids: Solid[]): void;
  onStudio(): void;
}

const TOOLS: { id: DrawTool; label: string; key: string; icon: LucideIcon }[] = [
  { id: 'polygon', label: 'Polygon', key: 'P', icon: Pentagon },
  { id: 'rectangle', label: 'Rectangle', key: 'R', icon: Square },
];

const metreFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const formatMetres = (metres: number) => `${metreFormatter.format(metres)} m`;

/** The floating dock at the bottom of the map: drawing tool, place search, building type, plot actions. */
export function Dock({
  editor,
  state,
  type,
  onType,
  onRemoveBuilding,
  onPlace,
  station,
  onStation,
  stationFound,
  nearStation,
  onOwn,
  onStudio,
}: DockProps) {
  const hasPlot = state.plot !== null && state.plot.vertices.length > 0;

  return (
    <div className="fixed bottom-5 left-1/2 z-10 -translate-x-1/2" role="toolbar" aria-label="Tools">
      <div className="relative flex items-center gap-1 rounded-xl border border-border/70 bg-card p-1.5 shadow-lg shadow-black/25 ring-1 ring-foreground/5">
        <ToolMenu tool={state.tool} onTool={(tool) => editor?.setTool(tool)} />
        <Separator orientation="vertical" />
        <SearchBox onPick={onPlace} />
        <Separator orientation="vertical" />
        <TypeMenu type={type} onType={onType} onRemove={onRemoveBuilding} />
        <OwnMenu hasPlot={state.mode === 'editing'} onPick={onOwn} onStudio={onStudio} />
        <StationPopover station={station} onStation={onStation} found={stationFound} near={nearStation} />
        <EdgeLengthsPopover metrics={state.metrics} disabled={!hasPlot || !state.metrics} />
        <Separator orientation="vertical" />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Clear plot"
              disabled={!editor || !hasPlot}
              onClick={() => editor?.clear()}
            >
              <Trash2 />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Clear plot
            {/* With a building up, Escape takes that away first. */}
            {!type && <Kbd>Esc</Kbd>}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

/** The current drawing tool; the menu above it switches between polygon and rectangle. */
function ToolMenu({ tool, onTool }: { tool: DrawTool; onTool(tool: DrawTool): void }) {
  const current = TOOLS.find((t) => t.id === tool) ?? TOOLS[0];
  const CurrentIcon = current.icon;
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="secondary" size="icon" aria-label={`${current.label} tool`}>
              <CurrentIcon />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>
          {current.label}
          <Kbd>{current.key}</Kbd>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" sideOffset={12} className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Draw</DropdownMenuLabel>
          {TOOLS.map(({ id, label, key, icon: Icon }) => (
            <DropdownMenuItem key={id} onSelect={() => onTool(id)}>
              <Icon />
              <span className="flex-1">{label}</span>
              {id === tool && <Check />}
              <Kbd>{key}</Kbd>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The building type; the swatch on the button and in the list is the type's massing colour. */
function TypeMenu({ type, onType, onRemove }: { type: BuildingTypeId | null; onType(t: BuildingTypeId): void; onRemove(): void }) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={type ? `Building type: ${BUILDING_TYPES[type].name}` : 'Building type'}
              className="relative"
            >
              <Building2 />
              {type && (
                <span
                  className="absolute right-1 bottom-1 size-1.5 rounded-full ring-2 ring-card"
                  style={{ background: TYPE_COLORS[type] }}
                  aria-hidden="true"
                />
              )}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Building type</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" sideOffset={12} className="w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Building type</DropdownMenuLabel>
          {TYPE_ORDER.map((id) => (
            <DropdownMenuItem key={id} onSelect={() => onType(id)}>
              <span
                className="size-2.5 rounded-full"
                style={{ background: TYPE_COLORS[id] }}
                aria-hidden="true"
              />
              <span className="flex-1">{BUILDING_TYPES[id].name}</span>
              {id === type && <Check />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {type && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onRemove}>
              <X />
              <span className="flex-1">Remove building</span>
              <Kbd>Esc</Kbd>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The transit station the site analysis found near the plot, and whether the rules may count it. */
function StationPopover({
  station,
  onStation,
  found,
  near,
}: {
  station: RuleChoices['station'];
  onStation(s: RuleChoices['station']): void;
  found: Station | null;
  near: boolean;
}) {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant={near ? 'secondary' : 'ghost'}
              size="icon"
              aria-label="Station within 500 m"
            >
              <TrainFront />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Station within 500 m</TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="start" sideOffset={12} className="w-64 gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <PopoverTitle className="text-xs">Station</PopoverTitle>
          <span className="text-xs text-muted-foreground tabular-nums">500 m</span>
        </div>
        <div className="rounded-md bg-muted/60 px-2 py-1.5">
          {found ? (
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-xs">{found.name ?? 'Unnamed station'}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {formatMetres(found.distanceM)}
              </span>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">None found near the plot.</span>
          )}
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={station}
          onValueChange={(value) => value && onStation(value as RuleChoices['station'])}
          className="w-full"
          aria-label="Count the station"
        >
          <ToggleGroupItem value="auto" className="flex-1">
            Auto
          </ToggleGroupItem>
          <ToggleGroupItem value="yes" className="flex-1">
            Yes
          </ToggleGroupItem>
          <ToggleGroupItem value="no" className="flex-1">
            No
          </ToggleGroupItem>
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  );
}

/** Length of each plot edge, longest read like a schedule row. */
function EdgeLengthsPopover({
  metrics,
  disabled,
}: {
  metrics: EditorState['metrics'];
  disabled: boolean;
}) {
  const lengths = metrics?.edgeLengthsM ?? [];
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label="Edge lengths" disabled={disabled}>
              <Ruler />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Edge lengths</TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="start" sideOffset={12} className="w-48 gap-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <PopoverTitle className="text-xs">Edge lengths</PopoverTitle>
          <span className="text-xs text-muted-foreground tabular-nums">
            {metrics ? formatMetres(metrics.perimeterM) : '—'}
          </span>
        </div>
        <Table className="text-xs">
          <TableHeader>
            <TableRow>
              <TableHead className="h-6 px-1 text-xs">Edge</TableHead>
              <TableHead className="h-6 px-1 text-right text-xs">m</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lengths.map((length, index) => (
              <TableRow key={index}>
                <TableCell className="px-1 py-1 tabular-nums">{index + 1}</TableCell>
                <TableCell className="px-1 py-1 text-right tabular-nums">
                  {metreFormatter.format(length)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </PopoverContent>
    </Popover>
  );
}
