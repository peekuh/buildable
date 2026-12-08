import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

/** Nominatim's Bangkok viewbox: west, north, east, south. `bounded=0` only biases results. */
const BANGKOK_VIEWBOX = '100.327,13.955,100.938,13.494';
const MIN_QUERY_LENGTH = 2;
const DEBOUNCE_MS = 300; // Nominatim allows about one request a second
// Places in and around the central business district (zone พ.5) a developer would look up; the
// empty field cycles through them so it's clear what can be searched for.
const EXAMPLES = ['Asok', 'Nana', 'Phrom Phong', 'Sukhumvit Soi 21', 'Ploenchit', 'Chit Lom', 'Ratchadamri', 'Silom', 'Sathorn', 'Lumphini'];
const EXAMPLE_MS = 2200;

interface NominatimPlace {
  place_id: number;
  display_name: string;
  name?: string;
  lat: string;
  lon: string;
}

type SearchStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error' | 'picked';

interface SearchBoxProps {
  onPick(lngLat: [number, number]): void;
}

function placeTitle(place: NominatimPlace): string {
  const name = place.name?.trim();
  if (name) return name;
  const first = place.display_name.split(',')[0]?.trim();
  return first || place.display_name;
}

function searchUrl(query: string): string {
  const params = new URLSearchParams({
    format: 'jsonv2',
    countrycodes: 'th',
    limit: '5',
    q: query,
    viewbox: BANGKOK_VIEWBOX,
    bounded: '0',
    'accept-language': 'en',
  });
  return `https://nominatim.openstreetmap.org/search?${params.toString()}`;
}

export function SearchBox({ onPick }: SearchBoxProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<NominatimPlace[]>([]);
  const [status, setStatus] = useState<SearchStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const [example, setExample] = useState(0);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (query || focused) return;
    const t = window.setInterval(() => setExample((i) => (i + 1) % EXAMPLES.length), EXAMPLE_MS);
    return () => window.clearInterval(t);
  }, [query, focused]);

  const search = useCallback(async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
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
      const response = await fetch(searchUrl(trimmed), {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload: unknown = await response.json();
      if (controller.signal.aborted) return;

      const places = Array.isArray(payload)
        ? (payload as NominatimPlace[]).filter(
            (place) => typeof place?.lat === 'string' && typeof place?.lon === 'string',
          )
        : [];
      const seen = new Set<number>();
      const unique = places.filter((place) => {
        if (seen.has(place.place_id)) return false;
        seen.add(place.place_id);
        return true;
      });

      setResults(unique);
      setStatus(unique.length > 0 ? 'ready' : 'empty');
    } catch (cause) {
      if (controller.signal.aborted) return;
      setResults([]);
      setError(cause instanceof Error ? cause.message : 'Unknown error');
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < MIN_QUERY_LENGTH) {
      controllerRef.current?.abort();
      setResults([]);
      setStatus('idle');
      return;
    }

    const timer = window.setTimeout(() => {
      timerRef.current = null;
      void search(query);
    }, DEBOUNCE_MS);
    timerRef.current = timer;

    return () => {
      window.clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
      controllerRef.current?.abort();
    };
  }, [query, search]);

  useEffect(
    () => () => {
      controllerRef.current?.abort();
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    void search(query);
  };

  const handlePick = (place: NominatimPlace) => {
    const latitude = Number(place.lat);
    const longitude = Number(place.lon);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      setError('That place has no usable coordinates.');
      setStatus('error');
      return;
    }
    onPick([longitude, latitude]);
    setQuery(placeTitle(place));
    setResults([]);
    setStatus('picked');
    (document.activeElement as HTMLElement | null)?.blur();
  };

  const trimmed = query.trim();
  const message =
    status === 'loading'
      ? 'Searching…'
      : status === 'empty'
        ? `No places found for “${trimmed}”.`
        : status === 'error'
          ? `Search failed${error ? ` (${error})` : ''}.`
          : status === 'idle' && trimmed.length > 0 && trimmed.length < MIN_QUERY_LENGTH
            ? `Type at least ${MIN_QUERY_LENGTH} characters.`
            : null;

  // In the dock: results open above it, like Figma's dock menus.
  return (
    <form className="dock-search" onSubmit={handleSubmit} role="search">
      <svg className="dock-search-icon" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <input
        id="place-search"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={EXAMPLES[example]}
        aria-label="Search for a place"
        autoComplete="off"
        spellCheck={false}
      />
      {focused && (message || (status === 'ready' && results.length > 0)) && (
        <div className="dock-popup search-popup">
          {message && <p className="search-status">{message}</p>}
          {status === 'ready' && results.length > 0 && (
            <ul className="search-results" role="listbox">
              {results.map((place) => (
                <li key={place.place_id}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => handlePick(place)}>
                    <span className="search-result-title">{placeTitle(place)}</span>
                    <span className="search-result-sub">{place.display_name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </form>
  );
}
