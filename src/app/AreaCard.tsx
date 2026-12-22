import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { EditorState } from '../editor';
import { formatNumber, formatRaiNganWah } from './format';

interface AreaCardProps {
  state: EditorState;
}

/**
 * The plot's area, and what its setbacks leave to build on: one quiet line for the card both
 * readings sit in, with the area in Thai units on hover.
 */
export function AreaCard({ state }: AreaCardProps) {
  const { plot, metrics, issues } = state;
  if (!plot?.closed || !metrics) return null;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
              Plot <span className="font-medium text-foreground tabular-nums">{formatNumber(metrics.areaM2)} m²</span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom">{formatRaiNganWah(metrics.areaM2)}</TooltipContent>
        </Tooltip>
        <span aria-hidden="true">·</span>
        <span>
          Buildable{' '}
          <span className="font-medium text-foreground tabular-nums">
            {metrics.buildableM2 === null ? '—' : `${formatNumber(metrics.buildableM2)} m²`}
          </span>
        </span>
      </div>

      {issues.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-[11px] text-destructive" aria-label="Plot issues">
          {issues.map((issue, index) => (
            <li key={`${issue.kind}-${index}`}>{issue.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
