import type { EditorState, PlotEditor } from '../editor';
import { formatRaiNganWah, formatSquareMetres } from './format';

interface PlotPanelProps {
  editor: PlotEditor | null;
  state: EditorState;
}

export function PlotPanel({ editor, state }: PlotPanelProps) {
  // A drawing session starts with an empty plot; don't present readouts until a corner exists.
  const plot = state.plot && state.plot.vertices.length > 0 ? state.plot : null;
  const metrics = plot ? state.metrics : null;
  const disabled = editor === null;

  return (
    <section className="card" aria-labelledby="plot-heading">
      <div className="card-heading">
        <h2 id="plot-heading">Plot</h2>
        {plot && <span className="badge">{plot.closed ? 'Closed' : 'Open'}</span>}
      </div>

      <div className="button-row">
        <button type="button" className="btn btn-primary" onClick={() => editor?.startDrawing()} disabled={disabled}>
          Draw plot
        </button>
        {state.mode === 'drawing' && (
          <button type="button" className="btn" onClick={() => editor?.cancelDrawing()} disabled={disabled}>
            Cancel
          </button>
        )}
        <button type="button" className="btn" onClick={() => editor?.undo()} disabled={disabled || !state.canUndo}>
          Undo
        </button>
        <button type="button" className="btn" onClick={() => editor?.redo()} disabled={disabled || !state.canRedo}>
          Redo
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => editor?.clear()} disabled={disabled || !plot}>
          Clear
        </button>
      </div>

      {state.mode === 'drawing' && state.blockedReason !== null && (
        <p className="blocked" role="status">
          {state.blockedReason}
        </p>
      )}

      {plot ? (
        <>
          <dl className="readouts">
            <div className="readout">
              <dt>Area</dt>
              <dd>
                {metrics ? formatSquareMetres(metrics.areaM2) : '—'}
                <span className="readout-sub">{metrics ? formatRaiNganWah(metrics.areaM2) : 'area pending'}</span>
              </dd>
            </div>
            {plot.closed && (
              <div className="readout">
                <dt>Buildable</dt>
                <dd>{metrics?.buildableM2 != null ? formatSquareMetres(metrics.buildableM2) : '—'}</dd>
              </div>
            )}
          </dl>

          {state.issues.length > 0 && (
            <ul className="issues" aria-label="Plot issues">
              {state.issues.map((issue, index) => (
                <li key={`${issue.kind}-${index}`}>{issue.message}</li>
              ))}
            </ul>
          )}

          {metrics && metrics.edgeLengthsM.length > 0 && (
            <div className="edges">
              <h3>Edge lengths</h3>
              <ol>
                {metrics.edgeLengthsM.map((length, index) => (
                  <li key={index}>
                    <span>Edge {index + 1}</span>
                    <span className="edge-length">{length.toFixed(1)} m</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </>
      ) : (
        state.mode !== 'drawing' && (
          <p className="empty">
            No plot yet. Choose <strong>Draw plot</strong>, then click the map to place the first corner.
          </p>
        )
      )}
    </section>
  );
}
