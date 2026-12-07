import { useEffect, useState } from 'react';
import { EDGE_KINDS, type EdgeKind, type EditorState, type PlotEditor } from '../editor';
import { formatRaiNganWah, formatSquareMetres } from './format';

const MODE_HINTS: Record<EditorState['mode'], string> = {
  drawing:
    'Click to add corners · click the first corner or press Enter to close · Backspace removes the last corner · Esc cancels',
  editing:
    "Drag corners · drag an edge to curve it · drag a straight edge's square to move it · double-click an edge to add a corner · click an edge to set its kind and setback · drag an orange dot to change that edge's setback · right-click an edge to straighten it",
  idle: 'Press Draw plot, then click the map to place corners.',
};

interface PlotPanelProps {
  editor: PlotEditor | null;
  state: EditorState;
}

export function PlotPanel({ editor, state }: PlotPanelProps) {
  // A drawing session starts with an empty plot; don't present readouts until a corner exists.
  const plot = state.plot && state.plot.vertices.length > 0 ? state.plot : null;
  const metrics = plot ? state.metrics : null;
  const numberOfEdges = plot ? (plot.closed ? plot.vertices.length : Math.max(0, plot.vertices.length - 1)) : 0;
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

      <p className={`mode-hint mode-${state.mode}`}>{MODE_HINTS[state.mode]}</p>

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
            <div className="readout">
              <dt>Perimeter</dt>
              <dd>{metrics ? `${metrics.perimeterM.toFixed(1)} m` : '—'}</dd>
            </div>
            <div className="readout">
              <dt>Corners</dt>
              <dd>{plot.vertices.length}</dd>
            </div>
          </dl>

          {plot.closed && (
            <div className="setbacks">
              <h3>Setbacks by edge kind</h3>
              {EDGE_KINDS.map((kind) => (
                <SetbackInput
                  key={kind}
                  kind={kind}
                  value={plot.setbacks[kind]}
                  edges={plot.edgeKinds.filter((k) => k === kind).length}
                  onChange={(metres) => editor?.setSetbacks({ [kind]: metres })}
                />
              ))}
              <p className="setbacks-buildable">
                Buildable area{' '}
                <strong>{metrics?.buildableM2 != null ? formatSquareMetres(metrics.buildableM2) : '—'}</strong>
              </p>
            </div>
          )}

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
              <p className="edges-count">
                {numberOfEdges} {numberOfEdges === 1 ? 'edge' : 'edges'}
              </p>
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

interface SetbackInputProps {
  kind: EdgeKind;
  value: number;
  edges: number;
  onChange: (metres: number) => void;
}

/** A setback distance field that lets the user type freely and applies every valid number. */
function SetbackInput({ kind, value, edges, onChange }: SetbackInputProps) {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(String(value));
  }, [value, focused]);
  return (
    <label className="setback-row">
      <span className="setback-kind">
        {kind[0].toUpperCase() + kind.slice(1)} <span className="setback-count">({edges})</span>
      </span>
      <input
        type="number"
        min={0}
        step={0.5}
        value={text}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setText(e.target.value);
          const metres = Number(e.target.value);
          if (e.target.value.trim() !== '' && Number.isFinite(metres) && metres >= 0) onChange(metres);
        }}
      />
      <span className="setback-unit">m</span>
    </label>
  );
}
