import { useMemo, useState } from 'react';
import { ArrowUpRight, Shapes } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { type Solid, boxAround } from '../studio/model';
import { buildingsOf } from '../studio/own';
import { picturesOf } from '../studio/pictures';
import { formatNumber } from './format';
import { loadSolids } from './saved';

interface Props {
  /** Whether there is a plot to put one on. */
  hasPlot: boolean;
  onPick(solids: Solid[]): void;
  onStudio(): void;
}

const PICTURE_PX = 84;

/** The buildings made in the Studio, to put on the plot. */
export function OwnMenu({ hasPlot, onPick, onStudio }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label="Your buildings">
              <Shapes />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Your buildings</TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="start" sideOffset={12} className="w-[19.5rem] gap-2">
        <div className="flex items-center justify-between gap-3">
          <PopoverTitle className="text-xs">Your buildings</PopoverTitle>
          <Button variant="ghost" size="xs" className="-mr-1" onClick={onStudio}>
            Open the Studio
            <ArrowUpRight />
          </Button>
        </div>
        {open && (
          <Buildings
            hasPlot={hasPlot}
            onPick={(solids) => {
              setOpen(false);
              onPick(solids);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function Buildings({ hasPlot, onPick }: Pick<Props, 'hasPlot' | 'onPick'>) {
  const { buildings, pictures } = useMemo(() => {
    const buildings = buildingsOf(loadSolids());
    return { buildings, pictures: buildings.length ? picturesOf(buildings, PICTURE_PX) : [] };
  }, []);
  if (!buildings.length) return <p className="py-1 text-xs text-muted-foreground">Nothing here yet. Buildings you make in the Studio show up here.</p>;
  return (
    <>
      {!hasPlot && <p className="text-xs text-muted-foreground">Draw a plot first, then pick a building to stand on it.</p>}
      <div className="grid max-h-[min(22rem,50dvh)] grid-cols-3 gap-1.5 overflow-y-auto overscroll-contain [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin]">
        {buildings.map((b, i) => {
          const { min, max } = boxAround(b);
          return (
            <button
              key={b[0].id}
              type="button"
              disabled={!hasPlot}
              onClick={() => onPick(b)}
              className="flex flex-col items-center rounded-lg bg-muted/50 p-1 text-[10px] text-muted-foreground tabular-nums transition-[transform,background-color] outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50"
            >
              <img src={pictures[i]} alt={`Building ${i + 1}`} width={PICTURE_PX} height={PICTURE_PX} />
              {formatNumber(max[0] - min[0])} × {formatNumber(max[1] - min[1])} × {formatNumber(max[2] - min[2])} m
            </button>
          );
        })}
      </div>
    </>
  );
}
