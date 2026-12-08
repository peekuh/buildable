import { Card } from '@/components/ui/card';
import type { EditorState } from '../editor';
import { formatRaiNganWah, formatSquareMetres } from './format';

interface AreaCardProps {
  state: EditorState;
}

/** The plot's area, and what the rules leave buildable. Escape cancels a drawing; no button for it. */
export function AreaCard({ state }: AreaCardProps) {
  // A drawing session starts with an empty plot; don't present readouts until a corner exists.
  const plot = state.plot && state.plot.vertices.length > 0 ? state.plot : null;
  const metrics = plot ? state.metrics : null;
  const drawing = state.mode === 'drawing';
  // With no plot and no drawing session there is nothing to say: leave the column to the cards above.
  if (!plot && !drawing) return null;

  return (
    <Card size="sm" className="w-full gap-1.5 bg-card/90 p-2 shadow-lg shadow-black/30 ring-foreground/15 backdrop-blur-md">
      {plot ? (
        <>
          <Row label="Area" value={metrics ? formatSquareMetres(metrics.areaM2) : '—'} sub={metrics ? formatRaiNganWah(metrics.areaM2) : 'pending'} />
          {plot.closed && <Row label="Buildable" value={metrics?.buildableM2 != null ? formatSquareMetres(metrics.buildableM2) : '—'} />}
        </>
      ) : (
        <p className="px-0.5 text-xs text-muted-foreground">Click the map to set the first corner.</p>
      )}

      {drawing && state.blockedReason !== null && (
        <p className="px-0.5 text-[11px] text-destructive" role="status">
          {state.blockedReason}
        </p>
      )}

      {plot && state.issues.length > 0 && (
        <ul className="flex flex-col gap-0.5 px-0.5 text-[11px] text-destructive" aria-label="Plot issues">
          {state.issues.map((issue, index) => (
            <li key={`${issue.kind}-${index}`}>{issue.message}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Row({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-0.5 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right leading-tight tabular-nums">
        {value}
        {sub && <span className="block text-[11px] font-normal text-muted-foreground">{sub}</span>}
      </span>
    </div>
  );
}
