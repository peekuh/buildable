import { useEffect, type ReactElement } from 'react';
import { Box, ChevronDown, Grid2x2, Map as MapIcon, Satellite, Scan, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Card } from '@/components/ui/card';
import { Kbd } from '@/components/ui/kbd';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Basemap, MapControls } from './MapView';

interface ViewCardProps {
  controls: MapControls | null;
  alerts: boolean;
  onAlerts(on: boolean): void;
  /** A plot to frame: Fit plot is dead without one. */
  hasPlot: boolean;
}

/** The filled segment of an attached outline group, as in the reference's 2D / 3D switch. */
const SEGMENT = 'px-2.5 text-xs data-[state=on]:bg-foreground! data-[state=on]:text-background! data-[state=on]:hover:bg-foreground!';

/** Basemap, camera, opacity and map-mark settings, as a compact control card over the map. */
export function ViewCard({ controls, alerts, onAlerts, hasPlot }: ViewCardProps) {
  // The alert marks answer to A, except while a field has the keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'a' || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      onAlerts(!alerts);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [alerts, onAlerts]);

  const basemap = controls?.basemap ?? 'default';
  const opacity = controls?.opacity ?? 100;

  return (
    <Card size="sm" className="w-full gap-2 bg-card p-3 shadow-lg shadow-black/30 ring-foreground/15">
      <div className="flex items-center gap-2">
        <ToggleGroup
          type="single"
          value={basemap}
          onValueChange={(next) => next && controls?.setBasemap(next as Basemap)}
          disabled={!controls}
          variant="outline"
          size="default"
          spacing={0}
          aria-label="Basemap"
        >
          {/* Plain titles: a Tooltip trigger would overwrite the data-state the segments style by. */}
          <ToggleGroupItem value="default" aria-label="Map" title="Map" className={SEGMENT}>
            <MapIcon />
          </ToggleGroupItem>
          <ToggleGroupItem value="street" aria-label="Street 3D" title="Map with 3D buildings" className={SEGMENT}>
            3D
          </ToggleGroupItem>
          <ToggleGroupItem value="satellite" aria-label="Satellite" title="Satellite" className={SEGMENT}>
            <Satellite />
          </ToggleGroupItem>
        </ToggleGroup>

        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              className="min-w-0 flex-1 justify-between gap-1 px-2.5 text-xs active:scale-[0.98]"
              aria-label={`Basemap opacity: ${opacity}%`}
              disabled={!controls}
            >
              <span className="tabular-nums">{opacity}%</span>
              <ChevronDown data-icon="inline-end" />
            </Button>
          </PopoverTrigger>
          <PopoverContent side="bottom" align="end" sideOffset={6} className="w-56 gap-2.5">
            <div className="flex items-baseline justify-between text-xs">
              <span className="text-muted-foreground">Basemap opacity</span>
              <span className="tabular-nums">{opacity}%</span>
            </div>
            <Slider
              className="[&_[data-slot=slider-thumb]]:size-2.5"
              value={[opacity]}
              min={0}
              max={100}
              step={5}
              aria-label="Basemap opacity"
              onValueChange={([next]) => controls?.setOpacity(next)}
            />
          </PopoverContent>
        </Popover>
      </div>

      <div className="flex items-center justify-between gap-2">
        <Hint label="Fit plot" side="bottom">
          <Button
            variant="outline"
            size="icon"
            aria-label="Fit plot"
            className="active:scale-[0.97]"
            disabled={!controls || !hasPlot}
            onClick={() => controls?.fitPlot()}
          >
            <Scan />
          </Button>
        </Hint>
        <div className="flex items-center gap-2">
          <ButtonGroup>
            <Hint label="Top view" side="bottom">
              <Button variant="outline" size="icon" className="active:scale-[0.97]" aria-label="Top view" disabled={!controls} onClick={() => controls?.topView()}>
                <Grid2x2 />
              </Button>
            </Hint>
            <Hint label="Tilted view" side="bottom">
              <Button variant="outline" size="icon" className="active:scale-[0.97]" aria-label="Tilted view" disabled={!controls} onClick={() => controls?.tiltedView()}>
                <Box />
              </Button>
            </Hint>
          </ButtonGroup>
          <Hint label={alerts ? 'Hide boundary conflicts' : 'Show boundary conflicts'} shortcut="A" side="bottom">
            <Button
              variant="outline"
              size="icon"
              aria-label={alerts ? 'Hide boundary conflicts (A)' : 'Show boundary conflicts (A)'}
              aria-pressed={alerts}
              className="active:scale-[0.97] aria-pressed:border-foreground/20 aria-pressed:bg-foreground! aria-pressed:text-background! aria-pressed:hover:bg-foreground! aria-pressed:hover:text-background!"
              onClick={() => onAlerts(!alerts)}
            >
              <TriangleAlert />
            </Button>
          </Hint>
        </div>
      </div>
    </Card>
  );
}

function Hint({ label, shortcut, side, children }: { label: string; shortcut?: string; side?: 'top' | 'bottom' | 'left' | 'right'; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side}>
        {label}
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}
