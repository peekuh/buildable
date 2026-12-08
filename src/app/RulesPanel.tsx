import type { CSSProperties } from 'react';
import { CUT_COLORS } from '../massing/layer';
import type { CheckFix, CutId, Evaluation } from '../rules/engine';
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
}

interface Row {
  key: string;
  label: string;
  broken: boolean;
  /** What breaks it, as the heading's tooltip. */
  why: string | null;
  eye: { cut: CutId } | { warning: WarningKey } | null;
  fix: CheckFix | 'boundary' | null;
}

/**
 * The rules that apply, one heading each, broken first. A row carries at most an eye (show the
 * rule on the map) and a Fix (pull the boundary back, widen a road, or build fewer floors); Fix
 * all applies every fix at once.
 */
export function RulesPanel({ evaluation, site, plotDrawn, choices, onChange, onFocusWarning, onShowWarning, onFixBoundary, onSetRoadWidth }: Props) {
  if (!plotDrawn) return null;
  const design = evaluation?.designs.find((d) => d.id === choices.design) ?? null;
  const failing = design?.checks.filter((c) => c.status === 'fail') ?? [];

  const boundaryBreaks = site
    ? [
        ...(site.crossing.length ? [`Cuts through ${site.crossing.length === 1 ? 'a building' : `${site.crossing.length} buildings`}`] : []),
        ...site.roadsInside.map((r) => `Reaches ${r.overlapM.toFixed(1)} m onto ${r.name ?? `a ${roadClassName(r.roadClass)}`}`),
      ]
    : [];

  const rows: Row[] = [
    {
      key: 'boundary',
      label: 'Plot boundary',
      broken: boundaryBreaks.length > 0,
      why: boundaryBreaks.join(' · ') || (site && !site.complete ? 'Zoom in until the whole plot is on screen to check it' : null),
      eye: boundaryBreaks.length ? { warning: 'boundary' } : null,
      fix: boundaryBreaks.length && onFixBoundary ? 'boundary' : null,
    },
    ...(evaluation?.rules ?? []).map((r): Row => {
      const breaks = failing.filter((c) => c.rule === r.rule);
      return {
        key: r.label + r.value,
        label: r.label,
        broken: breaks.length > 0,
        why: breaks.length ? breaks.map((c) => c.detail).join(' ') : r.value,
        eye: r.cut && design?.cuts[r.cut] ? { cut: r.cut } : null,
        fix: breaks.find((c) => c.fix)?.fix ?? null,
      };
    }),
  ];
  // Failing checks with no rule line of their own still need a row.
  const shown = new Set(evaluation?.rules.map((r) => r.rule));
  for (const c of failing) {
    if (c.rule && shown.has(c.rule)) continue;
    rows.push({ key: `check:${c.label}`, label: c.label, broken: true, why: c.detail, eye: null, fix: c.fix ?? null });
  }
  const sorted = [...rows.filter((r) => r.broken), ...rows.filter((r) => !r.broken)];
  const broken = sorted.filter((r) => r.broken);
  const fixes = broken.flatMap((r) => (r.fix ? [r.fix] : []));

  const capFloors = (n: number) => design && onChange({ maxFloors: { ...choices.maxFloors, [design.id]: n } });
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
    <section className="card rules-card" aria-labelledby="rules-heading">
      <div className="card-heading">
        <h2 id="rules-heading">Rules</h2>
        {broken.length > 0 && <span className="badge is-danger">{broken.length} broken</span>}
        {fixes.length > 0 && (
          <button type="button" className="fix-all" onClick={fixAll}>
            Fix all
          </button>
        )}
      </div>
      <ul className="rule-rows">
        {sorted.map((r) => {
          const warning = r.eye && 'warning' in r.eye ? r.eye.warning : null;
          const fix = r.fix;
          return (
            <li key={r.key} className={r.broken ? 'rule-item is-broken' : 'rule-item'}>
              <span className="rule-name" title={r.why ?? undefined}>
                {r.label}
              </span>
              {r.eye && 'cut' in r.eye && <CutEye cut={r.eye.cut} choices={choices} onChange={onChange} />}
              {warning && (
                <EyeButton label="Show on the map" pressed={false} onHover={(on) => onFocusWarning(on ? warning : null)} onClick={() => onShowWarning(warning)} />
              )}
              {fix && (
                <button type="button" className="fix-one" title={fix === 'boundary' ? 'Pull the boundary back to the wall and the road edge' : fix.detail} onClick={() => apply(fix)}>
                  Fix
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!evaluation && <p className="field-note">Pick a building type in the dock.</p>}
    </section>
  );
}

/** Shows one rule's cut on the selected design: hover previews it, a click pins it. */
function CutEye({ cut, choices, onChange }: { cut: CutId; choices: RuleChoices; onChange(next: Partial<RuleChoices>): void }) {
  const pinned = choices.cut === cut;
  return (
    <EyeButton
      label={pinned ? 'Hide on the map' : 'Show on the map'}
      pressed={pinned}
      color={CUT_COLORS[cut]}
      onHover={(on) => onChange({ previewCut: on ? cut : null })}
      onClick={() => onChange({ cut: pinned ? null : cut })}
    />
  );
}

function EyeButton({ label, pressed, color, onHover, onClick }: { label: string; pressed: boolean; color?: string; onHover(on: boolean): void; onClick(): void }) {
  return (
    <button
      type="button"
      className="rule-eye"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      style={color ? ({ '--eye': color } as CSSProperties) : undefined}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      onFocus={() => onHover(true)}
      onBlur={() => onHover(false)}
      onClick={onClick}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        <circle cx="8" cy="8" r="2" fill="currentColor" />
      </svg>
    </button>
  );
}
