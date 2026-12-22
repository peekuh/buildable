import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { cn } from '@/lib/utils';

// Photon (komoot's OpenStreetMap geocoder) matches as you type, prefixes included ("sat" finds
// Sathon), which Nominatim does not. Results are kept to Bangkok and ranked near the city centre.
const PHOTON_URL = 'https://photon.komoot.io/api/';
const BANGKOK_BBOX = '100.327,13.494,100.938,13.955'; // west, south, east, north
const BIAS: [number, number] = [100.56, 13.74];
const MIN_QUERY_LENGTH = 2;
const DEBOUNCE_MS = 200;
// Places in and around the central business district (zone พ.5) a developer would look up; the
// empty field cycles through them, and the open panel suggests them.
const SUGGESTIONS = ['Asok', 'Nana', 'Phrom Phong', 'Sukhumvit Soi 21', 'Ploenchit', 'Chit Lom', 'Ratchadamri', 'Silom', 'Sathorn', 'Lumphini'];
const EXAMPLE_MS = 2200;
const RECENTS_KEY = 'buildable-recent-places';
const MAX_RECENTS = 4;

interface Place {
  id: string;
  title: string;
  sub: string;
  lngLat: [number, number];
}

interface Recent {
  title: string;
  sub: string;
  lngLat: [number, number];
}

type SearchStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: { osm_type?: string; osm_id?: number; name?: string; street?: string; district?: string; city?: string; state?: string };
}

async function fetchPlaces(query: string, signal?: AbortSignal): Promise<Place[]> {
  const params = new URLSearchParams({ q: query, limit: '7', lang: 'en', bbox: BANGKOK_BBOX, lon: String(BIAS[0]), lat: String(BIAS[1]) });
  const response = await fetch(`${PHOTON_URL}?${params}`, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = (await response.json()) as { features?: PhotonFeature[] };
  const seen = new Set<string>();
  const places: Place[] = [];
  for (const f of payload.features ?? []) {
    const p = f.properties;
    const title = p.name ?? p.street;
    if (!title) continue;
    const sub = [p.name ? p.street : null, p.district, p.city ?? p.state].filter(Boolean).join(', ');
    // The same place often comes back as several OSM objects (a node and its building).
    const key = `${title}|${sub}`;
    if (seen.has(key)) continue;
    seen.add(key);
    places.push({ id: `${p.osm_type}${p.osm_id}`, title, sub, lngLat: f.geometry.coordinates });
  }
  return places;
}

function loadRecents(): Recent[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENTS_KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as Recent[]).slice(0, MAX_RECENTS) : [];
  } catch {
    return [];
  }
}

/**
 * Fixed-width place search in the dock. Focusing it opens a panel above the dock, as wide as the
 * dock, like Figma's actions menu: recent places and suggestions while empty, live results while
 * typing.
 */
export function SearchBox({ onPick }: { onPick(lngLat: [number, number]): void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [status, setStatus] = useState<SearchStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [recents, setRecents] = useState<Recent[]>(loadRecents);
  const [example, setExample] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (query || open) return;
    const t = window.setInterval(() => setExample((i) => (i + 1) % SUGGESTIONS.length), EXAMPLE_MS);
    return () => window.clearInterval(t);
  }, [query, open]);

  const search = useCallback(async (raw: string) => {
    const trimmed = raw.trim();
    controllerRef.current?.abort();
    if (trimmed.length < MIN_QUERY_LENGTH) {
      setResults([]);
      setStatus('idle');
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    setStatus('loading');
    setError(null);
    try {
      const places = await fetchPlaces(trimmed, controller.signal);
      if (controller.signal.aborted) return;
      setResults(places);
      setActive(0);
      setStatus(places.length ? 'ready' : 'empty');
    } catch (cause) {
      if (controller.signal.aborted) return;
      setResults([]);
      setError(cause instanceof Error ? cause.message : 'Unknown error');
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void search(query), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, search]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const go = (recent: Recent) => {
    onPick(recent.lngLat);
    const next = [recent, ...recents.filter((r) => r.title !== recent.title)].slice(0, MAX_RECENTS);
    setRecents(next);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
    setQuery('');
    setOpen(false);
    inputRef.current?.blur();
  };
  const pickPlace = (place: Place) => go({ title: place.title, sub: place.sub, lngLat: place.lngLat });
  const pickSuggestion = async (name: string) => {
    setStatus('loading');
    try {
      const [first] = await fetchPlaces(name);
      if (first) pickPlace(first);
      else setStatus('empty');
    } catch {
      setStatus('error');
    }
  };

  const typing = query.trim().length >= MIN_QUERY_LENGTH;
  // Areas of this zone that match what is typed show at once, before the geocoder answers.
  const needle = query.trim().toLowerCase();
  const areaMatches = needle ? SUGGESTIONS.filter((n) => n.toLowerCase().includes(needle)) : [];
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (typing && results[active]) pickPlace(results[active]);
  };

  return (
    <>
      <form className="w-[clamp(5.5rem,30vw,13.75rem)] shrink-0" onSubmit={onSubmit} role="search">
        <InputGroup>
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            ref={inputRef}
            id="place-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') inputRef.current?.blur();
              if (!typing || !results.length) return;
              if (e.key === 'ArrowDown') setActive((i) => (i + 1) % results.length);
              if (e.key === 'ArrowUp') setActive((i) => (i - 1 + results.length) % results.length);
            }}
            placeholder={SUGGESTIONS[example]}
            aria-label="Search for a place"
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
      </form>
      {open && (
        // Buttons keep focus in the field (mousedown is prevented) so the panel stays open.
        <div
          className="absolute inset-x-0 bottom-full z-20 mb-2 flex flex-col gap-1 overflow-hidden rounded-xl border border-border/70 bg-popover p-1.5 shadow-xl shadow-black/25 ring-1 ring-foreground/5 transition-[opacity,transform] duration-150 ease-out starting:translate-y-1 starting:scale-[0.98] starting:opacity-0 motion-reduce:transition-none"
          onMouseDown={(e) => e.preventDefault()}
        >
          {typing ? (
            <>
              {areaMatches.length > 0 && (
                <Section title="Areas">
                  <div className="flex flex-wrap gap-1 px-1.5 pb-2">
                    {areaMatches.map((name) => (
                      <Button
                        key={name}
                        type="button"
                        variant="secondary"
                        size="xs"
                        onClick={() => void pickSuggestion(name)}
                      >
                        {name}
                      </Button>
                    ))}
                  </div>
                </Section>
              )}
              {status === 'loading' && <Status>Searching…</Status>}
              {status === 'empty' && <Status>No places found for “{query.trim()}”.</Status>}
              {status === 'error' && <Status error>Search failed{error ? ` (${error})` : ''}.</Status>}
              {status === 'ready' && (
                <ul role="listbox" className="flex flex-col">
                  {results.map((place, i) => (
                    <ResultRow
                      key={place.id}
                      title={place.title}
                      sub={place.sub}
                      active={i === active}
                      option
                      onHover={() => setActive(i)}
                      onClick={() => pickPlace(place)}
                    />
                  ))}
                </ul>
              )}
            </>
          ) : (
            <>
              {recents.length > 0 && (
                <Section title="Recent">
                  <ul className="flex flex-col">
                    {recents.map((r) => (
                      <ResultRow key={r.title} title={r.title} sub={r.sub} onClick={() => go(r)} />
                    ))}
                  </ul>
                </Section>
              )}
              <Section title="Suggestions">
                <div className="flex flex-wrap gap-1 px-1.5 pb-2">
                  {SUGGESTIONS.map((name) => (
                    <Button
                      key={name}
                      type="button"
                      variant="secondary"
                      size="xs"
                      onClick={() => void pickSuggestion(name)}
                    >
                      {name}
                    </Button>
                  ))}
                </div>
              </Section>
              {status === 'loading' && <Status>Finding…</Status>}
            </>
          )}
        </div>
      )}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="px-1.5 pt-1 text-[11px] font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Status({ error, children }: { error?: boolean; children: ReactNode }) {
  return (
    <p className={cn('px-1.5 py-1 text-xs', error ? 'text-destructive' : 'text-muted-foreground')}>
      {children}
    </p>
  );
}

function ResultRow({
  title,
  sub,
  active,
  option,
  onHover,
  onClick,
}: {
  title: string;
  sub: string;
  active?: boolean;
  option?: boolean;
  onHover?(): void;
  onClick(): void;
}) {
  return (
    <li>
      <button
        type="button"
        role={option ? 'option' : undefined}
        aria-selected={option ? active : undefined}
        onMouseEnter={onHover}
        onClick={onClick}
        className={cn(
          'flex w-full flex-col items-start gap-px rounded-md px-1.5 py-1.5 text-left transition-colors',
          active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
        )}
      >
        <span className="w-full truncate text-sm">{title}</span>
        {sub && <span className="w-full truncate text-xs text-muted-foreground">{sub}</span>}
      </button>
    </li>
  );
}
