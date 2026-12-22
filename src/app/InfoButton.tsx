import { CircleHelp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { HelpPanel } from './HelpPanel';

interface InfoButtonProps {
  open: boolean;
  onOpenChange(open: boolean): void;
}

/** The '?' button: opens the help panel, with the zone and map data at its foot. */
export function InfoButton({ open, onOpenChange }: InfoButtonProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              aria-label="Help"
              className="bg-card shadow-lg dark:bg-card dark:hover:bg-muted shadow-black/30 ring-foreground/15 active:scale-[0.97]"
            >
              <CircleHelp />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">
          Help
          <Kbd>?</Kbd>
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="w-[min(21rem,calc(100vw-1.5rem))] gap-0 p-0"
        onKeyDown={(e) => {
          // Escape is the help panel's first: it closes here instead of reaching the editor or dock.
          if (e.key === 'Escape') e.stopPropagation();
        }}
      >
        <HelpPanel onClose={() => onOpenChange(false)} />
      </PopoverContent>
    </Popover>
  );
}
