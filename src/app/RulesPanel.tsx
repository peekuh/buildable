import { useState } from 'react';
import type { Check, Design, Evaluation, RuleLine } from '../rules/engine';
import type { RuleChoices } from '../rules/useRules';
import { type SiteAnalysis, roadClassName } from '../site/analyze';
import type { WarningKey } from '../site/layers';
import { Cites, CutToggle } from './RuleBits';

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
}

interface Row {
  key: string;
  label: string;
  broken: boolean;
  /** One line saying what breaks it, shown even when folded. */
  summary: string | null;
  fix: (() => void) | null;
  fixLabel: string | null;
  details: React.ReactNode;
}

/**
 * The rules that apply, as a compact list: one line per rule, details on click. Broken rules come
 * first with what breaks them, and a Fix button where the tool can fix it (pull the boundary off
 * a building or road, or build fewer floors); Fix all applies every fix at once.
 */
export function RulesPanel({ evaluation, site, plotDrawn, choices, onChange, onFocusWarning, onShowWarning, onFixBoundary }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  if (!plotDrawn) return null;
  const design = evaluation?.designs.find((d) => d.id === choices.design) ?? null;
  const failing = design?.checks.filter((c) => c.status === 'fail') ?? [];
  const capTo = (n: number) => () => design && onChange({ maxFloors: { ...choices.maxFloors, [design.id]: n } });

  const warningProps = (key: WarningKey) => ({
    type: 'button' as const,
    className: 'issue-link',
    onMouseEnter: () => onFocusWarning(key),
    onMouseLeave: () => onFocusWarning(null),
    onClick: () => onShowWarning(key),
  });
  const boundaryBreaks = site
    ? [
        ...(site.crossing.length ? [{ key: 'crossing' as WarningKey, text: `Cuts through ${site.crossing.length === 1 ? 'a building' : `${site.crossing.length} buildings`}` }] : []),
        ...site.roadsInside.map((r, i) => ({ key: `road:${i}` as WarningKey, text: `Reaches ${r.overlapM.toFixed(1)} m onto ${r.name ?? `a ${roadClassName(r.roadClass)}`}` })),
      ]
    : [];

  const rows: Row[] = [
    {
      key: 'boundary',
      label: 'Plot boundary',
      broken: boundaryBreaks.length > 0,
      summary: boundaryBreaks.map((b) => b.text).join(' · ') || null,
      fix: boundaryBreaks.length ? onFixBoundary : null,
      fixLabel: 'Pull the boundary back to the wall and the road edge',
      details: (
        <>
          <p>Stays clear of existing buildings and the road carriageway.</p>
          {boundaryBreaks.length > 0 && (
            <ul className="rule-breaks">
              {boundaryBreaks.map((b) => (
                <li key={b.key}>
                  <button {...warningProps(b.key)}>{b.text} — show on the map</button>
                </li>
              ))}
            </ul>
          )}
          {site && !site.complete && <p className="field-note">Zoom in until the whole plot is on screen to check all of its surroundings.</p>}
        </>
      ),
    },
    ...(evaluation?.rules ?? []).map((r): Row => {
      const breaks = failing.filter((c) => c.rule === r.rule);
      const fix = breaks.find((c) => c.fix)?.fix ?? null;
      return {
        key: r.label + r.value,
        label: r.label,
        broken: breaks.length > 0,
        summary: breaks.length ? breaks.map((c) => c.detail).join(' ') : null,
        fix: fix ? capTo(fix.maxFloors) : null,
        fixLabel: fix?.detail ?? null,
        details: <RuleDetails rule={r} design={design} breaks={breaks} choices={choices} onChange={onChange} />,
      };
    }),
  ];
  // Failing checks with no rule line of their own still need a row.
  const shown = new Set(evaluation?.rules.map((r) => r.rule));
  const orphans = failing.filter((c) => !c.rule || !shown.has(c.rule));
  if (design && orphans.length) {
    rows.push({
      key: 'orphans',
      label: `Design ${design.id}`,
      broken: true,
      summary: orphans.map((c) => c.label).join(' · '),
      fix: null,
      fixLabel: null,
      details: (
        <ul className="rule-breaks">
          {orphans.map((c) => (
            <li key={c.label + c.detail}>
              <strong>{c.label}.</strong> {c.detail}
            </li>
          ))}
        </ul>
      ),
    });
  }
  const sorted = [...rows.filter((r) => r.broken), ...rows.filter((r) => !r.broken)];
  const broken = sorted.filter((r) => r.broken);
  const fixable = broken.filter((r) => r.fix);
  const fixAll = () => {
    // A lower building and a trimmed boundary don't conflict: apply the boundary, then the
    // tightest floor cap among the design fixes.
    if (fixable.some((r) => r.key === 'boundary')) onFixBoundary?.();
    const caps = failing.flatMap((c) => (c.fix ? [c.fix.maxFloors] : []));
    if (design && caps.length) onChange({ maxFloors: { ...choices.maxFloors, [design.id]: Math.min(...caps) } });
  };

  return (
    <section className="card rules-card" aria-labelledby="rules-heading">
      <div className="card-heading">
        <h2 id="rules-heading">Rules</h2>
        {broken.length > 0 && <span className="badge is-danger">{broken.length} broken</span>}
        {fixable.length > 0 && (
          <button type="button" className="fix-all" onClick={fixAll}>
            Fix all
          </button>
        )}
      </div>
      <ul className="rule-rows">
        {sorted.map((r) => {
          const isOpen = open === r.key;
          return (
            <li key={r.key} className={r.broken ? 'rule-item is-broken' : 'rule-item'}>
              <div className="rule-line">
                <button type="button" className="rule-toggle" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.key)}>
                  <span className="rule-chevron" aria-hidden="true" />
                  <span className="rule-name">{r.label}</span>
                </button>
                {r.fix && (
                  <button type="button" className="fix-one" title={r.fixLabel ?? 'Fix'} onClick={r.fix}>
                    Fix
                  </button>
                )}
              </div>
              {r.broken && r.summary && !isOpen && <p className="rule-summary">{r.summary}</p>}
              {isOpen && <div className="rule-details">{r.details}</div>}
            </li>
          );
        })}
      </ul>
      {!evaluation && <p className="field-note">Pick a building type in the dock to see the rules for it.</p>}
    </section>
  );
}

function RuleDetails({ rule: r, design, breaks, choices, onChange }: { rule: RuleLine; design: Design | null; breaks: Check[]; choices: RuleChoices; onChange(next: Partial<RuleChoices>): void }) {
  return (
    <>
      <p>
        {r.value} <Cites cite={r.cite} />
      </p>
      {breaks.length > 0 && (
        <ul className="rule-breaks">
          {breaks.map((c) => (
            <li key={c.label + c.detail}>
              Design {design?.id}: {c.detail}
            </li>
          ))}
        </ul>
      )}
      {r.cut && design && <CutToggle cutId={r.cut} design={design} choices={choices} onChange={onChange} />}
    </>
  );
}
