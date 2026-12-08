import { BUILDING_TYPES, type BuildingTypeId, type Cite, SOURCES, type SourceId, TYPE_ORDER, ZONES, type ZoneId } from '../rules/data';
import type { Design, Evaluation } from '../rules/engine';
import { type RuleChoices, STATION_RADIUS_M, TYPE_COLORS } from '../rules/useRules';
import type { Station } from '../site/analyze';

interface Props {
  evaluation: Evaluation | null;
  choices: RuleChoices;
  onChange: (next: Partial<RuleChoices>) => void;
  stationFound: Station | null;
  nearStation: boolean;
  computeMs: number;
}

const SHORT: Record<SourceId, string> = { plan: 'Plan 2556', mr33: 'MR33', mr55: 'MR55', mr7: 'MR7', eia: 'EIA' };
const fmt = (n: number, digits = 0) => n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });

function Cites({ cite }: { cite: Cite[] }) {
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

export function ResultsPanel({ evaluation, choices, onChange, stationFound, nearStation, computeMs }: Props) {
  return (
    <aside className="results" aria-label="Rules and designs">
      <section className="card" aria-labelledby="building-heading">
        <div className="card-heading">
          <h2 id="building-heading">Building</h2>
        </div>
        <div className="type-grid" role="radiogroup" aria-label="Building type">
          {TYPE_ORDER.map((id: BuildingTypeId) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={choices.type === id}
              className={choices.type === id ? 'type-option is-active' : 'type-option'}
              onClick={() => onChange({ type: id })}
            >
              <span className="type-swatch" style={{ background: TYPE_COLORS[id] }} />
              {BUILDING_TYPES[id].name}
            </button>
          ))}
        </div>
        <label className="field-row">
          <span>Zone</span>
          <select value={choices.zone} onChange={(e) => onChange({ zone: e.target.value as ZoneId })}>
            {Object.values(ZONES).map((z) => (
              <option key={z.id} value={z.id}>
                {z.code} · FAR {z.far} · {z.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field-row">
          <span>Station within {STATION_RADIUS_M} m</span>
          <select value={choices.station} onChange={(e) => onChange({ station: e.target.value as RuleChoices['station'] })}>
            <option value="auto">
              Auto: {stationFound ? `yes, ${stationFound.name ?? 'station'} ${fmt(stationFound.distanceM)} m` : 'none found on the map'}
            </option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </label>
        {choices.station !== 'auto' && <p className="field-note">Set by hand: {nearStation ? 'near a station' : 'no station nearby'}.</p>}
      </section>

      {!evaluation ? (
        <section className="card">
          <p className="empty-note">Draw a plot to see the rules that apply and the designs that fit.</p>
        </section>
      ) : (
        <>
          <section className="card" aria-labelledby="designs-heading">
            <div className="card-heading">
              <h2 id="designs-heading">Designs</h2>
              <label className="toggle">
                <input type="checkbox" checked={choices.showEnvelope} onChange={(e) => onChange({ showEnvelope: e.target.checked })} />
                Allowed space
              </label>
            </div>
            <div className="design-list">
              {evaluation.designs.map((d) => (
                <DesignCard key={d.id} design={d} selected={choices.design === d.id} onSelect={() => onChange({ design: d.id })} unitWord={evaluation.type.unitWord} />
              ))}
            </div>
            <p className="field-note">
              Plot {fmt(evaluation.plotAreaM2)} m². Updated in {fmt(computeMs)} ms.
            </p>
          </section>

          <section className="card" aria-labelledby="rules-heading">
            <div className="card-heading">
              <h2 id="rules-heading">Rules that apply</h2>
            </div>
            <dl className="rule-list">
              {evaluation.rules.map((r) => (
                <div key={r.label + r.value} className="rule-row">
                  <dt>{r.label}</dt>
                  <dd>
                    {r.value} <Cites cite={r.cite} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="card" aria-labelledby="assumptions-heading">
            <div className="card-heading">
              <h2 id="assumptions-heading">Assumptions</h2>
            </div>
            <ul className="assumption-list">
              {evaluation.assumptions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          </section>
        </>
      )}
    </aside>
  );
}

function DesignCard({ design: d, selected, onSelect, unitWord }: { design: Design; selected: boolean; onSelect: () => void; unitWord: string | null }) {
  const fails = d.checks.filter((c) => c.status === 'fail').length;
  return (
    <article className={selected ? 'design is-selected' : 'design'}>
      <button type="button" className="design-head" onClick={onSelect} aria-pressed={selected}>
        <span className="design-title">
          <span className="design-letter">{d.id}</span>
          {d.name}
        </span>
        <span className={d.pass ? 'verdict is-pass' : 'verdict is-fail'}>{d.pass ? 'Passes' : `${fails} fail${fails === 1 ? '' : 's'}`}</span>
      </button>
      {d.blocks.length > 0 && (
        <dl className="design-stats">
          <div>
            <dt>Height</dt>
            <dd>{fmt(d.heightM, 1)} m</dd>
          </div>
          <div>
            <dt>Floors</dt>
            <dd>{d.floorsAbove}</dd>
          </div>
          <div>
            <dt>Floor area</dt>
            <dd>{fmt(d.totalM2)} m²</dd>
          </div>
          <div>
            <dt>FAR</dt>
            <dd>{fmt(d.far, 2)}</dd>
          </div>
          {d.units != null && (
            <div>
              <dt>{unitWord}</dt>
              <dd>{fmt(d.units)}</dd>
            </div>
          )}
          <div>
            <dt>Parking</dt>
            <dd>
              {fmt(d.parkingProvided)} / {fmt(d.parkingRequired)}
            </dd>
          </div>
        </dl>
      )}
      {selected && (
        <ul className="checklist">
          {d.checks.map((c, i) => (
            <li key={i} className={`check is-${c.status}`}>
              <span className="check-mark" aria-label={c.status}>
                {c.status === 'pass' ? '✓' : c.status === 'fail' ? '✕' : 'i'}
              </span>
              <div>
                <strong>{c.label}</strong>
                <p>
                  {c.detail} <Cites cite={c.cite} />
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
