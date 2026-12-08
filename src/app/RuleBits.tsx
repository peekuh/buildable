import type { CSSProperties } from 'react';
import { CUT_COLORS } from '../massing/layer';
import { type Cite, SOURCES, type SourceId } from '../rules/data';
import type { CutId, Design } from '../rules/engine';
import type { RuleChoices } from '../rules/useRules';

const SHORT: Record<SourceId, string> = { plan: 'Plan 2556', mr33: 'MR33', mr55: 'MR55', mr7: 'MR7', eia: 'EIA' };
const fmt = (n: number, digits = 0) => n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });

/** Links to the clauses a rule or check comes from. */
export function Cites({ cite }: { cite: Cite[] }) {
  return (
    <span className="cites">
      {cite.map((c) => (
        <a key={`${c.source}${c.clause}`} href={SOURCES[c.source].url} target="_blank" rel="noreferrer" title={SOURCES[c.source].name}>
          {SHORT[c.source]} {c.clause}
        </a>
      ))}
    </span>
  );
}

/**
 * Shows one rule on the map: a setback's line on the ground, and as a wireframe the parts of the
 * selected design's floors the rule trims off. Hover previews it; a click pins it.
 */
export function CutToggle({ cutId, design, choices, onChange }: { cutId: CutId; design: Design; choices: RuleChoices; onChange: (next: Partial<RuleChoices>) => void }) {
  const cut = design.cuts[cutId];
  if (!cut) {
    return <span className="cut-none">{cutId === 'cap' && design.id === 'A' ? 'Applies to design B' : `No effect on design ${design.id}`}</span>;
  }
  const pinned = choices.cut === cutId;
  const effect =
    cutId === 'cap'
      ? 'ceiling at 23 m'
      : cut.removedM2 > 1
        ? `trims ${fmt(cut.removedM2)} m² of floor`
        : `doesn't trim design ${design.id}${cutId === 'plane' ? '' : ': another setback already holds it at least as far back'}`;
  return (
    <button
      type="button"
      className={pinned ? 'cut-toggle is-on' : 'cut-toggle'}
      style={{ '--cut': CUT_COLORS[cutId] } as CSSProperties}
      aria-pressed={pinned}
      onMouseEnter={() => onChange({ previewCut: cutId })}
      onMouseLeave={() => onChange({ previewCut: null })}
      onFocus={() => onChange({ previewCut: cutId })}
      onBlur={() => onChange({ previewCut: null })}
      onClick={() => onChange({ cut: pinned ? null : cutId })}
    >
      <span className="cut-swatch" />
      {pinned ? 'Shown' : 'Show'} · {effect}
    </button>
  );
}
