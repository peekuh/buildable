import { Card } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { EditorState } from '../editor';
import { formatNumber, formatRaiNganWah } from './format';

interface AreaCardProps {
  state: EditorState;
}

/**
 * The plot's area, and what its setbacks leave to build on: two whole numbers side by side, with
 * the area in Thai units on hover. Nothing shows until the plot is closed and has an area.
 */
export function AreaCard({ state }: AreaCardProps) {
  const { plot, metrics, issues } = state;
  if (!plot?.closed || !metrics) return null;

  return (
    <Card size="sm" className="w-full gap-2 bg-card px-2.5 py-2 shadow-lg shadow-black/30 ring-foreground/15">
      <dl className="grid grid-cols-2 gap-3">
        <Tooltip>
          <TooltipTrigger asChild>
            <div tabIndex={0} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Figure label="Plot" m2={metrics.areaM2} />
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom">{formatRaiNganWah(metrics.areaM2)}</TooltipContent>
        </Tooltip>
        <Figure label="Buildable" m2={metrics.buildableM2} />
      </dl>

      {issues.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-[11px] text-destructive" aria-label="Plot issues">
          {issues.map((issue, index) => (
            <li key={`${issue.kind}-${index}`}>{issue.message}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Figure({ label, m2 }: { label: string; m2: number | null }) {
  return (
    <div>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">
        {m2 === null ? '—' : formatNumber(m2)}
        {m2 !== null && <span className="ml-1 text-[11px] font-normal text-muted-foreground">m²</span>}
      </dd>
    </div>
  );
}
