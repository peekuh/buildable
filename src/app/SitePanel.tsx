import { useEffect, useState } from 'react';
import type { EditorState, PlotEditor } from '../editor';
import { type SiteAnalysis, roadClassName } from '../site/analyze';
import type { WarningKey } from '../site/layers';
import { formatSquareMetres } from './format';

interface SitePanelProps {
  editor: PlotEditor | null;
  state: EditorState;
  site: SiteAnalysis | null;
  kept: ReadonlySet<number>;
  onToggleKeep(id: number): void;
  /** Hovering a warning makes its building or road glow brighter on the map. */
  onFocusWarning(key: WarningKey | null): void;
  /** Clicking a warning frames its building or road on the map. */
  onShowWarning(key: WarningKey): void;
}

/** What the plot sits on and next to: roads it fronts, buildings on it, and boundary conflicts. */
export function SitePanel({ editor, state, site, kept, onToggleKeep, onFocusWarning, onShowWarning }: SitePanelProps) {
  const warningProps = (key: WarningKey) => ({
    type: 'button' as const,
    className: 'issue-link',
    onMouseEnter: () => onFocusWarning(key),
    onMouseLeave: () => onFocusWarning(null),
    onFocus: () => onFocusWarning(key),
    onBlur: () => onFocusWarning(null),
    onClick: () => onShowWarning(key),
  });
  const plot = state.plot?.closed ? state.plot : null;
  return (
    <section className="card" aria-labelledby="site-heading">
      <div className="card-heading">
        <h2 id="site-heading">Surroundings</h2>
      </div>

      {!plot || !site ? (
        <p className="empty">{plot ? 'Reading the map around the plot…' : 'Close a plot to see the roads and buildings on and around it.'}</p>
      ) : (
        <>
          {!site.complete && (
            <p className="site-note">Zoom in until the whole plot is on screen (zoom 14 or closer) to read all of its surroundings.</p>
          )}

          {(site.crossing.length > 0 || site.roadsInside.length > 0) && (
            <ul className="issues" aria-label="Boundary conflicts">
              {site.crossing.length > 0 && (
                <li>
                  <button {...warningProps('crossing')}>
                    The boundary cuts through {site.crossing.length === 1 ? 'a building' : `${site.crossing.length} buildings`}{' '}
                    (glowing on the map). Move the boundary to the wall, or take in the whole building.
                  </button>
                </li>
              )}
              {site.roadsInside.map((r, i) => (
                <li key={`${r.roadClass}-${r.name}`}>
                  <button {...warningProps(`road:${i}`)}>
                    The plot reaches {r.overlapM.toFixed(1)} m onto {r.name ?? 'a road'} ({roadClassName(r.roadClass)}, about {r.widthM} m wide).
                    Move the boundary back to the road's edge.
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="site-group">
            <h3>Roads along the plot</h3>
            {plot.edgeKinds.some((k, i) => k === 'front' || site.frontage[i]) ? (
              <ol className="site-list">
                {plot.edgeKinds.map((kind, i) => {
                  const road = site.frontage[i];
                  if (kind !== 'front' && !road) return null;
                  return (
                    <li key={i}>
                      <div className="site-row">
                        <span>
                          Edge {i + 1} <span className="site-kind">{kind}</span>
                        </span>
                        <span className="site-width-label">
                          Road width
                          <WidthInput
                            value={plot.edgeRoadWidths[i]}
                            placeholder={road?.estimatedWidthM ?? null}
                            onChange={(m) => editor?.setEdgeRoadWidth(i, m)}
                          />
                        </span>
                      </div>
                      <p className="site-sub">
                        {state.metrics ? `Frontage ${state.metrics.edgeLengthsM[i].toFixed(1)} m · ` : ''}
                        {road
                          ? `${road.name ?? 'Unnamed road'} · ${roadClassName(road.roadClass)}, centre line ${road.distanceM.toFixed(1)} m away`
                          : 'No road found along this edge'}
                        {plot.edgeRoadWidths[i] === null && road ? ` · width estimated from road type` : ''}
                      </p>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="site-sub">No road found along any edge. Set an edge to front and enter its road width if the plot has access.</p>
            )}
          </div>

          <div className="site-group">
            <h3>Buildings on the plot</h3>
            {site.onPlot.length === 0 && site.partsOnPlot.length === 0 ? (
              <p className="site-sub">None on the map.</p>
            ) : (
              <>
                {site.onPlot.length > 0 && (
                  <p className="site-sub">Treated as demolished unless kept; kept buildings stay in place and in 3D.</p>
                )}
                <ul className="site-list">
                  {site.onPlot.map((b, i) => (
                    <li key={b.id} className="site-row">
                      <span>
                        Building {i + 1}
                        <span className="site-sub-inline">
                          {' '}
                          · {formatSquareMetres(b.areaM2)} · ~{Math.round(b.heightM)} m
                        </span>
                      </span>
                      <label className="site-keep">
                        <input type="checkbox" checked={kept.has(b.id)} onChange={() => onToggleKeep(b.id)} /> Keep
                      </label>
                    </li>
                  ))}
                </ul>
                {site.partsOnPlot.length > 0 && (
                  <p className="site-sub">
                    {site.partsOnPlot.length === 1 ? 'One part' : `${site.partsOnPlot.length} parts`} of a larger mapped building lie on the
                    plot (outlined in amber). The rest of that building is outside, so it stays on the map.
                  </p>
                )}
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** Road width field: empty means "use the estimate", shown as the placeholder. */
function WidthInput({ value, placeholder, onChange }: { value: number | null; placeholder: number | null; onChange(m: number | null): void }) {
  const [text, setText] = useState(value === null ? '' : String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(value === null ? '' : String(value));
  }, [value, focused]);
  return (
    <label className="site-width">
      <input
        type="number"
        min={0}
        step={0.5}
        value={text}
        placeholder={placeholder === null ? '—' : String(placeholder)}
        aria-label="Road width in metres"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setText(e.target.value);
          const raw = e.target.value.trim();
          if (raw === '') return onChange(null);
          const m = Number(raw);
          if (Number.isFinite(m) && m >= 0) onChange(m);
        }}
      />
      <span className="setback-unit">m</span>
    </label>
  );
}
