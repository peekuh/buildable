import { useEffect, useState } from 'react';
import { PARKING_SPACE_M2, ZONES, type ZoneId } from '../rules/data';
import type { Check, Design, DesignId, Evaluation } from '../rules/engine';
import { type RuleChoices, STATION_RADIUS_M } from '../rules/useRules';
import type { Station } from '../site/analyze';
import { Cites, CutToggle } from './RuleBits';

interface Props {
  evaluation: Evaluation | null;
  choices: RuleChoices;
  onChange: (next: Partial<RuleChoices>) => void;
  stationFound: Station | null;
  nearStation: boolean;
  computeMs: number;
  error: string | null;
  hasPlot: boolean;
}

const fmt = (n: number, digits = 0) => n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });


export function ResultsPanel({ evaluation, choices, onChange, stationFound, nearStation, computeMs, error, hasPlot }: Props) {
  return (
    <aside className="results" aria-label="Rules and designs">
      <section className="card" aria-labelledby="building-heading">
        <div className="card-heading">
          <h2 id="building-heading">Zone</h2>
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
        (error || hasPlot) && (
          <section className="card">
            <p className={error ? 'empty-note is-error' : 'empty-note'}>
              {error ? `Couldn't work out the designs for this plot: ${error}` : 'Working out the rules and designs…'}
            </p>
          </section>
        )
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
                <DesignCard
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
            </div>
            <p className="field-note">
              Plot {fmt(evaluation.plotAreaM2)} m². Updated in {fmt(computeMs)} ms.
            </p>
          </section>


          <details className="card fold">
            <summary>
              <h2>Assumptions</h2>
              <span className="fold-count">{evaluation.assumptions.length}</span>
            </summary>
            <ul className="assumption-list">
              {evaluation.assumptions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </aside>
  );
}

function withCap(caps: RuleChoices['maxFloors'], id: DesignId, cap: number | null): RuleChoices['maxFloors'] {
  const next = { ...caps };
  if (cap == null) delete next[id];
  else next[id] = cap;
  return next;
}

interface DesignCardProps {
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

function DesignCard({ design: d, selected, onSelect, onFloorCap, unitWord, typeName, plotAreaM2, choices, onChange }: DesignCardProps) {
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
          <div>
            <dt>Top floor</dt>
            <dd>{fmt(d.blocks[d.blocks.length - 1].areaM2)} m²</dd>
          </div>
        </dl>
      )}
      {selected && d.legalFloors > 1 && <FloorSlider design={d} onFloorCap={onFloorCap} />}
      {selected && d.id === 'A' && d.blocks.length > 0 && (
        <PlateSlider design={d} chosen={choices.towerPlateM2} typeName={typeName} onChange={(v) => onChange({ towerPlateM2: v })} />
      )}
      {selected && d.blocks.length > 0 && <FloorSchedule design={d} typeName={typeName} plotAreaM2={plotAreaM2} />}
      {selected && (
        <>
          {d.checks.some((c) => c.status !== 'pass') && <ul className="checklist">
            {d.checks
              .filter((c) => c.status !== 'pass')
              .sort((a, b) => (a.status === b.status ? 0 : a.status === 'fail' ? -1 : 1))
              .map((c) => (
                <CheckItem key={c.label + c.detail} check={c} design={d} choices={choices} onChange={onChange} />
              ))}
          </ul>}
          <details className="passed">
            <summary>{d.checks.filter((c) => c.status === 'pass').length} rules met</summary>
            <ul className="checklist">
              {d.checks
                .filter((c) => c.status === 'pass')
                .map((c) => (
                  <CheckItem key={c.label + c.detail} check={c} design={d} choices={choices} onChange={onChange} />
                ))}
            </ul>
          </details>
        </>
      )}
    </article>
  );
}

function CheckItem({ check: c, design, choices, onChange }: { check: Check; design: Design; choices: RuleChoices; onChange: (next: Partial<RuleChoices>) => void }) {
  return (
    <li className={`check is-${c.status}`}>
      <span className="check-mark" aria-label={c.status}>
        {c.status === 'pass' ? '✓' : c.status === 'fail' ? '✕' : 'i'}
      </span>
      <div>
        <strong>{c.label}</strong>
        <p>
          {c.detail} <Cites cite={c.cite} />
          {c.cut && <CutToggle cutId={c.cut} design={design} choices={choices} onChange={onChange} />}
        </p>
      </div>
    </li>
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
    <details className="schedule">
      <summary>Floor schedule · {d.floorsAbove} floors add up to {fmt(sum)} m²</summary>
      <table>
        <thead>
          <tr>
            <th>Floor</th>
            <th>Use</th>
            <th>Each</th>
            <th>Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.floors}</td>
              <td>
                {r.use}
                {r.spaces != null && <span className="schedule-sub"> · {fmt(r.spaces)} spaces</span>}
              </td>
              <td>
                {r.count > 1 ? `${r.count} × ` : ''}
                {fmt(r.per)}
              </td>
              <td>{fmt(r.sub)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={3}>Total floor area</td>
            <td>{fmt(sum)}</td>
          </tr>
          <tr>
            <td colSpan={3}>
              ÷ plot {fmt(plotAreaM2)} m² = floor area ratio
            </td>
            <td>{fmt(sum / plotAreaM2, 2)}</td>
          </tr>
        </tfoot>
      </table>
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
  return (
    <div className="floor-control">
      <label>
        <span>Floors</span>
        <input
          type="range"
          min={1}
          max={d.legalFloors}
          step={1}
          value={Math.min(value, d.legalFloors)}
          onPointerDown={() => setDragging(true)}
          onPointerUp={() => setDragging(false)}
          onBlur={() => setDragging(false)}
          onChange={(e) => {
            const v = Number(e.target.value);
            setValue(v);
            onFloorCap(v >= d.legalFloors ? null : v);
          }}
        />
        <strong>
          {Math.min(value, d.legalFloors)} of {d.legalFloors}
        </strong>
      </label>
      <p className="field-note">
        {d.floorCap != null ? (
          <>
            Capped below what the rules allow.{' '}
            <button type="button" className="link-button" onClick={() => onFloorCap(null)}>
              Back to the maximum
            </button>
          </>
        ) : (
          'As tall as the rules allow. Drag to build lower.'
        )}
      </p>
    </div>
  );
}

/**
 * Sets design A's tower floor size. Wider floors hold the same total floor area in fewer storeys;
 * the largest setting fills the podium.
 */
function PlateSlider({ design: d, chosen, typeName, onChange }: { design: Design; chosen: number | null; typeName: string; onChange: (m2: number | null) => void }) {
  const max = Math.max(MIN_PLATE_SLIDER_M2, Math.floor(d.footprintM2 / 10) * 10);
  const shown = Math.min(max, chosen ?? d.towerPlateM2 ?? max);
  const [value, setValue] = useState(shown);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) setValue(shown);
  }, [shown, dragging]);
  return (
    <div className="floor-control">
      <label>
        <span>Tower floor</span>
        <input
          type="range"
          min={MIN_PLATE_SLIDER_M2}
          max={max}
          step={10}
          value={value}
          onPointerDown={() => setDragging(true)}
          onPointerUp={() => setDragging(false)}
          onBlur={() => setDragging(false)}
          onChange={(e) => {
            const v = Number(e.target.value);
            setValue(v);
            onChange(v);
          }}
        />
        <strong>{fmt(value)} m²</strong>
      </label>
      <p className="field-note">
        {chosen != null ? (
          <>
            {value >= max ? 'Fills the podium. ' : ''}
            <button type="button" className="link-button" onClick={() => onChange(null)}>
              Back to the typical size for {typeName.toLowerCase()}
            </button>
          </>
        ) : (
          'Typical floor size for this type. Drag to make the tower wider or slimmer; the total floor area stays within the limit.'
        )}
      </p>
    </div>
  );
}

const MIN_PLATE_SLIDER_M2 = 300;
