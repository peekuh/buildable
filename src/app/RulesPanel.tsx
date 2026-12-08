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
}

/**
 * The rules that apply to the plot. A broken rule is highlighted in place, with what breaks it:
 * the plot boundary (cut buildings, roads it reaches onto) and the selected design's failing checks.
 */
export function RulesPanel({ evaluation, site, plotDrawn, choices, onChange, onFocusWarning, onShowWarning }: Props) {
  if (!plotDrawn) return null;
  const design = evaluation?.designs.find((d) => d.id === choices.design) ?? null;
  const failing = design?.checks.filter((c) => c.status === 'fail') ?? [];
  const shownRules = new Set(evaluation?.rules.map((r) => r.rule));
  // Failing checks whose rule has no line of its own still need a place to show.
  const orphans = failing.filter((c) => !c.rule || !shownRules.has(c.rule));
  const boundaryBroken = !!site && (site.crossing.length > 0 || site.roadsInside.length > 0);
  const warningProps = (key: WarningKey) => ({
    type: 'button' as const,
    className: 'issue-link',
    onMouseEnter: () => onFocusWarning(key),
    onMouseLeave: () => onFocusWarning(null),
    onFocus: () => onFocusWarning(key),
    onBlur: () => onFocusWarning(null),
    onClick: () => onShowWarning(key),
  });

  return (
    <section className="card" aria-labelledby="rules-heading">
      <div className="card-heading">
        <h2 id="rules-heading">Rules that apply</h2>
        {(failing.length > 0 || boundaryBroken) && <span className="badge is-danger">{failing.length + (boundaryBroken ? 1 : 0)} broken</span>}
      </div>
      <dl className="rule-list">
        <div className={boundaryBroken ? 'rule-row is-broken' : 'rule-row'}>
          <dt>Plot boundary</dt>
          <dd>
            stays clear of existing buildings and the road carriageway
            {site && !site.complete && <p className="field-note">Zoom in until the whole plot is on screen to check all of its surroundings.</p>}
            {site && boundaryBroken && (
              <ul className="rule-breaks">
                {site.crossing.length > 0 && (
                  <li>
                    <button {...warningProps('crossing')}>
                      Cuts through {site.crossing.length === 1 ? 'a building' : `${site.crossing.length} buildings`}: move it to the wall, or take in the whole building.
                    </button>
                  </li>
                )}
                {site.roadsInside.map((r, i) => (
                  <li key={`${r.roadClass}-${r.name}`}>
                    <button {...warningProps(`road:${i}`)}>
                      Reaches {r.overlapM.toFixed(1)} m onto {r.name ?? 'a road'} ({roadClassName(r.roadClass)}, about {r.widthM} m wide).
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
        {evaluation?.rules.map((r) => (
          <RuleRow key={r.label + r.value} rule={r} design={design} breaks={failing.filter((c) => c.rule === r.rule)} choices={choices} onChange={onChange} />
        ))}
        {design && orphans.length > 0 && (
          <div className="rule-row is-broken">
            <dt>Design {design.id}</dt>
            <dd>
              <ul className="rule-breaks">
                {orphans.map((c) => (
                  <li key={c.label + c.detail}>
                    <strong>{c.label}.</strong> {c.detail}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
      </dl>
      {!evaluation && <p className="field-note">Pick a building type in the dock to see the rules for it.</p>}
    </section>
  );
}

function RuleRow({ rule: r, design, breaks, choices, onChange }: { rule: RuleLine; design: Design | null; breaks: Check[]; choices: RuleChoices; onChange(next: Partial<RuleChoices>): void }) {
  return (
    <div className={breaks.length ? 'rule-row is-broken' : 'rule-row'}>
      <dt>{r.label}</dt>
      <dd>
        {r.value} <Cites cite={r.cite} />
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
      </dd>
    </div>
  );
}
