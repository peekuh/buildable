import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import type { Design } from '../rules/engine';
import type { FormId } from '../rules/forms';
import { formatNumber } from './format';

/** Each form as a small drawing: from the side where its height tells it apart, else from above. */
const GLYPHS: Record<FormId, ReactNode> = {
  stepped: <path d="M3 21V4h5v4h4v4h4v4h5v5z" />,
  bar: <path d="M2 21V9h20v12z" />,
  tower: <path d="M8 17V2h8v15M3 21v-4h18v4z" />,
  twin: <path d="M4 17V3h5v14M15 17V7h5v10M2 21v-4h20v4z" />,
  ell: <path d="M4 3h7v11h10v7H4z" />,
  court: <path d="M3 3h6v11h6V3h6v18H3z" />,
  block: <path d="M3 5h18v16H3zM3 10.5h18M3 16h18" />,
  max: <path d="M4 7 17 3l4 14-14 4zM8.5 9.5l6-1.8 2 6.8-6 1.8z" />,
};

interface Props {
  design: Design;
  onPick: (form: FormId) => void;
}

/** The building forms that fit this plot, with how much floor area each holds next to the roomiest. */
export function FormPicker({ design, onPick }: Props) {
  if (design.options.length < 2) return null;
  return (
    <div role="group" aria-label="Building form" className="grid grid-cols-3 gap-1">
      {design.options.map((o) => {
        const picked = o.id === design.form && !design.edited;
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={picked}
            title={`${o.name}: ${o.floors} floors, ${formatNumber(o.usableM2)} m² besides parking`}
            onClick={() => onPick(o.id)}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[11px] leading-tight ring-1 ring-transparent transition-[transform,background-color] duration-150 ease-out outline-none hover:bg-muted focus-visible:ring-ring active:scale-[0.97]',
              picked ? 'bg-secondary text-foreground ring-foreground/40' : 'text-muted-foreground',
            )}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4.5 shrink-0 fill-current/15 stroke-current" strokeWidth={1.6} strokeLinejoin="round">
              {GLYPHS[o.id]}
            </svg>
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{o.name}</span>
              <span className="text-[10px] text-muted-foreground tabular-nums">{Math.round(o.share * 100)}%</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
