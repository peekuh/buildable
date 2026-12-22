import { Bell, BellOff, Check as CheckIcon, ChevronRight, Eye, Info } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Popover, PopoverAnchor, PopoverContent, PopoverTitle } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { CUT_COLORS } from '../massing/layer';
import { type Cite, SOURCES } from '../rules/data';
import type { Check, CheckFix, CutId, DesignId, Evaluation } from '../rules/engine';
import type { RuleChoices } from '../rules/useRules';
import { type SiteAnalysis, roadClassName } from '../site/analyze';
import type { WarningKey } from '../site/layers';

interface Props {
  evaluation: Evaluation | null;
  site: SiteAnalysis | null;
  /** A closed plot is on the map (designs may still wait for a building type). */
  plotDrawn: boolean;
  choices: RuleChoices;
  onChange(next: Partial<RuleChoices>): void;
  onFocusWarning(key: WarningKey | null): void;
  onShowWarning(key: WarningKey): void;
  /** Pulls the boundary off cut buildings and roads; null when there is nothing it can do. */
  onFixBoundary: (() => void) | null;
  onSetRoadWidth(edge: number, widthM: number): void;
  /** The user accepts the boundary cutting buildings and roads. */
  ignoreBoundary: boolean;
  onIgnoreBoundary(on: boolean): void;
}

interface FailingCheck {
  design: DesignId;
  check: Check;
}

interface Row {
  key: string;
  label: string;
  broken: boolean;
  /** The rule as stated, shown at the top of its popover. */
  value: string | null;
  /** Site conflicts the boundary row lists. */
  breaks: string[];
  /** The failing checks behind the row, per design. */
  checks: FailingCheck[];
  cite: Cite[];
  note: string | null;
  eye: { cut: CutId } | { warning: WarningKey } | null;
  fix: CheckFix | 'boundary' | null;
  boundary?: boolean;
  /** Muted and not counted: the user chose to ignore this conflict. */
  ignored?: boolean;
}

/**
 * The rules that apply, one row each, broken first. A row carries at most an eye (show the rule
 * on the map) and a Fix (pull the boundary back, widen a road, or build fewer floors); Fix all
 * applies every fix at once. One details panel holds every rule's wording, failures and
 * clauses; a rule's name opens it at that rule.
 */
export function RulesPanel({
  evaluation,
  site,
  plotDrawn,
  choices,
  onChange,
  onFocusWarning,
  onShowWarning,
  onFixBoundary,
  onSetRoadWidth,
  ignoreBoundary,
  onIgnoreBoundary,
}: Props) {
  const [details, setDetails] = useState<{ open: boolean; focus: string | null }>({ open: false, focus: null });
  // Kept here rather than in a child so it survives edits to the plot, when the panel briefly closes.
  const [allOpen, setAllOpen] = useState(false);
  if (!plotDrawn) return null;
  const designs = evaluation?.designs ?? [];
  const selected = designs.find((d) => d.id === choices.design) ?? null;
  const failing = designs.flatMap((d) => d.checks.filter((c) => c.status === 'fail').map((check) => ({ design: d.id, check })));

  const boundaryBreaks = site
    ? [
        ...(site.crossing.length ? [`Cuts through ${site.crossing.length === 1 ? 'a building' : `${site.crossing.length} buildings`}`] : []),
        ...site.roadsInside.map((r) => `Reaches ${r.overlapM.toFixed(1)} m onto ${r.name ?? `a ${roadClassName(r.roadClass)}`}`),
      ]
    : [];
  const boundaryBroken = boundaryBreaks.length > 0 && !ignoreBoundary;

  const rows: Row[] = [
    {
      key: 'boundary',
      label: 'Plot boundary',
      broken: boundaryBroken,
      ignored: boundaryBreaks.length > 0 && ignoreBoundary,
      value: null,
      breaks: boundaryBreaks,
      checks: [],
      cite: [],
      note: site && !site.complete ? 'Zoom in until the whole plot is on screen to check it.' : null,
      eye: boundaryBroken ? { warning: 'boundary' } : null,
      fix: boundaryBroken && onFixBoundary ? 'boundary' : null,
      boundary: true,
    },
    ...(evaluation?.rules ?? []).map((r): Row => {
      const breaks = failing.filter((f) => f.check.rule === r.rule);
      return {
        key: `rule:${r.rule}`,
        label: r.label,
        broken: breaks.length > 0,
        value: r.value,
        breaks: [],
        checks: breaks,
        cite: mergeCites([r.cite, ...breaks.map((f) => f.check.cite)]),
        note: null,
        eye: r.cut && selected?.cuts[r.cut] ? { cut: r.cut } : null,
        fix: breaks.find((f) => f.check.fix)?.check.fix ?? null,
      };
    }),
  ];

  // Failing checks with no rule line of their own still need a row, one per label.
  const shown = new Set((evaluation?.rules ?? []).map((r) => r.rule));
  const extra = new Map<string, FailingCheck[]>();
  for (const f of failing) {
    if (f.check.rule && shown.has(f.check.rule)) continue;
    extra.set(f.check.label, [...(extra.get(f.check.label) ?? []), f]);
  }
  for (const [label, checks] of extra) {
    rows.push({
      key: `check:${label}`,
      label,
      broken: true,
      value: null,
      breaks: [],
      checks,
      cite: mergeCites(checks.map((f) => f.check.cite)),
      note: null,
      eye: null,
      fix: checks.find((f) => f.check.fix)?.check.fix ?? null,
    });
  }

  const sorted = [...rows.filter((r) => r.broken), ...rows.filter((r) => !r.broken)];
  const broken = sorted.filter((r) => r.broken);
  // A muted boundary keeps its bell in reach rather than hiding it behind the fold.
  const ignoredBoundary = sorted.find((r) => r.boundary && r.ignored) ?? null;
  const summaryRows = ignoredBoundary ? [...broken, ignoredBoundary] : broken;
  const others = sorted.filter((r) => !summaryRows.includes(r));
  const fixes = broken.flatMap((r) => (r.fix ? [r.fix] : []));
  const designIds = designs.map((d) => d.id);

  const capFloors = (n: number) => selected && onChange({ maxFloors: { ...choices.maxFloors, [selected.id]: n } });
  const apply = (fix: CheckFix | 'boundary') => {
    if (fix === 'boundary') onFixBoundary?.();
    else if ('edge' in fix) onSetRoadWidth(fix.edge, fix.widthM);
    else capFloors(fix.maxFloors);
  };
  const fixAll = () => {
    // A new boundary brings new edges, so road widths set on the old ones would land on the wrong
    // edge: trim the boundary now and leave road fixes for the plot it produces.
    const trimming = fixes.includes('boundary');
    if (trimming) onFixBoundary?.();
    const roads = new Map<number, number>();
    const caps: number[] = [];
    for (const f of fixes) {
      if (f === 'boundary') continue;
      if ('edge' in f) roads.set(f.edge, Math.max(roads.get(f.edge) ?? 0, f.widthM));
      else caps.push(f.maxFloors);
    }
    if (!trimming) for (const [edge, w] of roads) onSetRoadWidth(edge, w);
    if (caps.length) capFloors(Math.min(...caps));
  };

  return (
    <Popover open={details.open} onOpenChange={(open) => setDetails((d) => ({ open, focus: open ? d.focus : null }))}>
      <PopoverAnchor asChild>
        <Card size="sm" className="w-full gap-0 overflow-hidden bg-card py-0 shadow-lg shadow-black/30 ring-foreground/15">
          <div className="flex items-center gap-2 px-2 py-1.5">
            <span className="text-xs font-medium">Rules</span>
            {broken.length > 0 && <Badge variant="destructive">{broken.length} broken</Badge>}
            <span className="ml-auto flex items-center gap-1">
              {fixes.length > 0 && (
                <Button variant="secondary" size="xs" className="active:scale-[0.97]" onClick={fixAll}>
                  Fix all
                </Button>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Rule details"
                    aria-expanded={details.open}
                    className={cn('text-muted-foreground hover:text-foreground active:scale-[0.97]', details.open && 'bg-muted text-foreground')}
                    onClick={() => setDetails((d) => ({ open: !d.open, focus: null }))}
                  >
                    <Info />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">Rule details</TooltipContent>
              </Tooltip>
            </span>
          </div>

          {!evaluation && broken.length === 0 && (
            <p className="px-2.5 pb-1.5 text-[11px] text-muted-foreground">Pick a building type in the dock.</p>
          )}

          {evaluation && broken.length === 0 && (
            <div className="flex items-center gap-1.5 px-2.5 pb-1.5 text-[11px] text-muted-foreground">
              <CheckIcon className="size-3.5 text-emerald-500" aria-hidden="true" />
              All rules pass
            </div>
          )}

          {summaryRows.length > 0 && (
            <div className="flex flex-col gap-0.5 px-1 pb-1">
              {summaryRows.map((row) => (
                <RuleRow
                  key={row.key}
                  row={row}
                  choices={choices}
                  ignoreBoundary={ignoreBoundary}
                  onIgnoreBoundary={onIgnoreBoundary}
                  onFocusWarning={onFocusWarning}
                  onShowWarning={onShowWarning}
                  onChange={onChange}
                  onApply={apply}
                  onOpenDetails={(key) => setDetails({ open: true, focus: key })}
                />
              ))}
            </div>
          )}

          {evaluation && (
            <>
              <div className="px-1">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-expanded={allOpen}
                  aria-controls="all-rules"
                  className="h-auto w-full justify-between px-1.5 py-1 text-[11px] font-normal text-muted-foreground hover:text-foreground"
                  onClick={() => setAllOpen((open) => !open)}
                >
                  <span>{summaryRows.length ? `${others.length} other rules` : `All ${others.length} rules`}</span>
                  <ChevronRight className={cn('size-3 transition-transform', allOpen && 'rotate-90')} aria-hidden="true" />
                </Button>
              </div>
              <div id="all-rules">
                {allOpen && (
                  <ScrollArea className="max-h-[min(46vh,26rem)] border-t border-border/60">
                    <div className="flex flex-col gap-0.5 p-1">
                      {others.map((row) => (
                        <RuleRow
                          key={row.key}
                          row={row}
                          choices={choices}
                          ignoreBoundary={ignoreBoundary}
                          onIgnoreBoundary={onIgnoreBoundary}
                          onFocusWarning={onFocusWarning}
                          onShowWarning={onShowWarning}
                          onChange={onChange}
                          onApply={apply}
                          onOpenDetails={(key) => setDetails({ open: true, focus: key })}
                        />
                      ))}
                    </div>
                  </ScrollArea>
                )}
              </div>
            </>
          )}
        </Card>
      </PopoverAnchor>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        className="w-[380px] gap-1 p-2 text-xs duration-200 ease-out data-[state=open]:slide-in-from-left-3 data-[state=closed]:duration-150"
      >
        <PopoverTitle className="px-1.5 pt-0.5 text-xs">Rule details</PopoverTitle>
        <RuleDetails rows={sorted} designIds={designIds} focus={details.focus} />
      </PopoverContent>
    </Popover>
  );
}

interface RuleRowProps {
  row: Row;
  choices: RuleChoices;
  ignoreBoundary: boolean;
  onIgnoreBoundary(on: boolean): void;
  onFocusWarning(key: WarningKey | null): void;
  onShowWarning(key: WarningKey): void;
  onChange(next: Partial<RuleChoices>): void;
  onApply(fix: CheckFix | 'boundary'): void;
  onOpenDetails(key: string): void;
}

function RuleRow({ row, choices, ignoreBoundary, onIgnoreBoundary, onFocusWarning, onShowWarning, onChange, onApply, onOpenDetails }: RuleRowProps) {
  const cut = row.eye && 'cut' in row.eye ? row.eye.cut : null;
  const warning = row.eye && 'warning' in row.eye ? row.eye.warning : null;
  const pinned = cut !== null && choices.cut === cut;
  const eyeLabel = cut && pinned ? 'Hide on the map' : 'Show on the map';
  const toggleEye = () => {
    if (cut) onChange({ cut: pinned ? null : cut });
    else if (warning) onShowWarning(warning);
  };
  const hoverEye = (on: boolean) => {
    if (cut) onChange({ previewCut: on ? cut : null });
    else if (warning) onFocusWarning(on ? warning : null);
  };
  const fix = row.fix;

  return (
    <div className={cn('flex items-center gap-0.5 rounded-md px-1 py-0.5', row.broken && 'bg-destructive/10')}>
      <Button
        variant="ghost"
        size="xs"
        className={cn(
          'h-auto min-w-0 flex-1 justify-start px-1 py-1 text-left text-xs font-normal',
          row.broken ? 'text-destructive' : row.ignored ? 'text-muted-foreground' : 'text-foreground',
        )}
        onClick={() => onOpenDetails(row.key)}
      >
        <span className="truncate">{row.label}</span>
      </Button>

      {row.eye && (
        <EyeToggle label={eyeLabel} pressed={pinned} color={cut ? CUT_COLORS[cut] : undefined} onHover={hoverEye} onClick={toggleEye} />
      )}
      {row.boundary && (row.broken || row.ignored) && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={ignoreBoundary ? 'Stop ignoring boundary conflicts' : 'Ignore boundary conflicts'}
              aria-pressed={ignoreBoundary}
              className={cn('shrink-0 text-muted-foreground hover:text-foreground active:scale-[0.97]', ignoreBoundary && 'bg-muted text-foreground')}
              onClick={() => onIgnoreBoundary(!ignoreBoundary)}
            >
              {ignoreBoundary ? <BellOff /> : <Bell />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">{ignoreBoundary ? 'Stop ignoring boundary conflicts' : 'Ignore boundary conflicts'}</TooltipContent>
        </Tooltip>
      )}
      {fix && (
        <Button
          variant="secondary"
          size="xs"
          className="shrink-0 active:scale-[0.97]"
          title={fix === 'boundary' ? 'Pull the boundary back to the wall and the road edge' : fix.detail}
          onClick={() => onApply(fix)}
        >
          Fix
        </Button>
      )}
    </div>
  );
}

/** Every rule in one place: what it says, what fails it per design, and where it comes from. */
function RuleDetails({ rows, designIds, focus }: { rows: Row[]; designIds: DesignId[]; focus: string | null }) {
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-rule="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focus]);

  return (
    <div ref={listRef} className="flex max-h-[min(70vh,36rem)] flex-col overflow-y-auto overscroll-contain pr-1">
        {rows.map((row) => (
          <section
            key={row.key}
            data-rule={row.key}
            className={cn('flex flex-col gap-1 rounded-md border-b border-border/60 px-1.5 py-2 last:border-b-0', focus === row.key && 'bg-muted/60')}
          >
            <h3 className="flex items-center gap-1.5 text-xs font-medium">
              <span className={cn('truncate', row.broken && 'text-destructive', row.ignored && 'text-muted-foreground')}>{row.label}</span>
              {row.ignored && <Badge variant="secondary">Ignored</Badge>}
              {row.cite.length > 0 && (
                <span className="ml-auto flex shrink-0 flex-wrap justify-end gap-1">
                  {row.cite.map((c) => {
                    const source = SOURCES[c.source];
                    return (
                      <a
                        key={`${c.source}:${c.clause}`}
                        href={source.url}
                        target="_blank"
                        rel="noreferrer"
                        title={source.name}
                        className="rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground transition-colors hover:text-foreground"
                      >
                        {c.clause}
                      </a>
                    );
                  })}
                </span>
              )}
            </h3>
            {row.value && <p className="text-[11px] leading-relaxed text-muted-foreground">{row.value}</p>}
            {row.breaks.map((why) => (
              <p key={why} className="text-[11px] leading-relaxed text-destructive">
                {why}
              </p>
            ))}
            {row.note && <p className="text-[11px] text-muted-foreground">{row.note}</p>}
            {designIds.map((id) =>
              row.checks
                .filter((f) => f.design === id)
                .map(({ check }) => (
                  <p key={`${id}:${check.label}`} className="text-[11px] leading-relaxed">
                    <span className="mr-1 font-medium text-destructive">{id}</span>
                    {check.detail}
                  </p>
                )),
            )}
          </section>
        ))}
    </div>
  );
}

function EyeToggle({ label, pressed, color, onHover, onClick }: { label: string; pressed: boolean; color?: string; onHover(on: boolean): void; onClick(): void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          aria-pressed={pressed}
          className={cn('shrink-0 text-muted-foreground hover:text-foreground', pressed && 'bg-muted')}
          style={color ? { color } : undefined}
          onMouseEnter={() => onHover(true)}
          onMouseLeave={() => onHover(false)}
          onFocus={() => onHover(true)}
          onBlur={() => onHover(false)}
          onClick={onClick}
        >
          <Eye />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

function mergeCites(lists: Cite[][]): Cite[] {
  const seen = new Map<string, Cite>();
  for (const list of lists) for (const cite of list) seen.set(`${cite.source}:${cite.clause}`, cite);
  return [...seen.values()];
}
