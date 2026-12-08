import { Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { SOURCES, ZONES } from '../rules/data';

/** The zone the plot sits in, and where the map data comes from. */
export function InfoButton() {
  const zone = ZONES.P5;
  const source = SOURCES[zone.cite.source];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          aria-label="Zone and map sources"
          className="bg-card/90 shadow-lg shadow-black/30 ring-foreground/15 backdrop-blur-md active:scale-[0.97]"
        >
          <Info />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-72 gap-2.5 text-xs">
        <PopoverHeader>
          <PopoverTitle className="text-xs">
            Zone {zone.code} · {zone.name}
          </PopoverTitle>
        </PopoverHeader>
        <div className="flex flex-col gap-1">
          <Row label="Floor area ratio" value={`${zone.far} : 1`} />
          <Row label="Open space" value={`${zone.osr * 100}% of floor area`} />
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">{source.name}</span>
            <a href={source.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
              {zone.cite.clause}
            </a>
          </div>
        </div>
        <Separator />
        <PopoverDescription className="text-[10px] leading-relaxed">
          Basemap © OpenFreeMap · data © OpenStreetMap contributors. Satellite imagery © Esri, Maxar, Earthstar Geographics, the GIS User Community.
        </PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right tabular-nums">{value}</span>
    </div>
  );
}
