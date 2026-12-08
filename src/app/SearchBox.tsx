import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

/** Nominatim's Bangkok viewbox: west, north, east, south. `bounded=0` only biases results. */
const BANGKOK_VIEWBOX = '100.327,13.955,100.938,13.494';
const MIN_QUERY_LENGTH = 2;
const DEBOUNCE_MS = 300; // Nominatim allows about one request a second
// Examples the empty field cycles through, so it's clear what can be searched for.
const EXAMPLES = ['Asok', 'Sukhumvit Soi 24', 'Benchasiri Park', 'Thong Lo', 'Siam Paragon', 'Ari', 'Sathorn', 'Ekkamai'];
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
  const [pickedLabel, setPickedLabel] = useState('');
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
    const label = placeTitle(place);
    onPick([longitude, latitude]);
    setPickedLabel(label);
    setResults([]);
    setStatus('picked');
  };

  const trimmed = query.trim();

  return (
    <section className="card search-card" aria-labelledby="search-heading">
      <h2 id="search-heading">Find a place</h2>
      <div className="search-field">
        <form className="search-form" onSubmit={handleSubmit} role="search">
          <label className="visually-hidden" htmlFor="place-search">
            Search Bangkok places
          </label>
          <input
            id="place-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={`Search Bangkok, e.g. ${EXAMPLES[example]}`}
            autoComplete="off"
            spellCheck={false}
          />
        </form>
        {focused && results.length > 0 && status === 'ready' && (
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

      {status === 'loading' && <p className="search-status">Searching…</p>}
      {status === 'empty' && (
        <p className="search-status">
          No places found for <strong>“{trimmed}”</strong>.
        </p>
      )}
      {status === 'error' && (
        <p className="search-status search-error">
          Search failed{error ? ` (${error})` : ''}. Check your connection and try again.
        </p>
      )}
      {status === 'picked' && <p className="search-status">Flying to {pickedLabel}.</p>}
      {status === 'idle' && trimmed.length > 0 && trimmed.length < MIN_QUERY_LENGTH && (
        <p className="search-status">Type at least {MIN_QUERY_LENGTH} characters.</p>
      )}
    </section>
  );
}
