import type { EditorState } from '../editor';
import { type SiteAnalysis, roadClassName } from '../site/analyze';
import type { WarningKey } from '../site/layers';
import { formatSquareMetres } from './format';

interface SitePanelProps {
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
export function SitePanel({ state, site, kept, onToggleKeep, onFocusWarning, onShowWarning }: SitePanelProps) {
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
