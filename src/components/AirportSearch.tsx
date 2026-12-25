import { useEffect, useMemo, useRef, useState } from 'react';
import { HOME_AIRPORT, type AirportEntry } from '~/config/station';
import { isHomeAirport, searchAirports } from '~/lib/airportSearch';
import { flightCat } from '~/lib/aviation';
import type { MetarObservation } from '~/types/weather';

const CAT_DOT_COLORS: Record<string, string> = {
  VFR: '#00c853',
  MVFR: '#2979ff',
  IFR: '#ff4545',
  LIFR: '#e040fb',
};

interface AirportSearchProps {
  activeAirport: AirportEntry;
  airports: readonly AirportEntry[];
  metarByIcao: ReadonlyMap<string, MetarObservation>;
  isLoadingIndex?: boolean;
  resetSignal?: number;
  onFocusSearch?: () => void;
  onSelectAirport: (airport: AirportEntry) => void;
  onResetAirport: () => void;
}

export function AirportSearch({
  activeAirport,
  airports,
  metarByIcao,
  isLoadingIndex = false,
  resetSignal = 0,
  onFocusSearch,
  onSelectAirport,
  onResetAirport,
}: AirportSearchProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(0);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isHome = isHomeAirport(activeAirport);

  const matches = useMemo(
    () => searchAirports(airports, query, 12, activeAirport),
    [airports, query, activeAirport]
  );

  // Clear input and close menu when parent triggers an idle or manual reset
  useEffect(() => {
    if (resetSignal === 0) return;
    setQuery('');
    setOpen(false);
    setHighlightedIdx(0);
    inputRef.current?.blur();
  }, [resetSignal]);

  // Reset highlighted option when match list changes
  useEffect(() => {
    setHighlightedIdx(0);
  }, [query]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const selectEntry = (airport: AirportEntry) => {
    onSelectAirport(airport);
    setQuery('');
    setOpen(false);
    setHighlightedIdx(0);
    inputRef.current?.blur();
  };

  const handleReturnHome = () => {
    setQuery('');
    setOpen(false);
    setHighlightedIdx(0);
    inputRef.current?.blur();
    onResetAirport();
  };

  const showDropdown = open && query.trim().length > 0;
  const activeOptionId =
    showDropdown && matches[highlightedIdx]
      ? `airport-option-${matches[highlightedIdx].id}`
      : undefined;

  return (
    <div className="airport-search" ref={rootRef}>
      <div className="airport-search-field">
        <svg
          className="airport-search-icon"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="7" cy="7" r="4.5" />
          <path d="m10.5 10.5 3.2 3.2" />
        </svg>
        <input
          ref={inputRef}
          type="search"
          className="airport-search-input"
          placeholder="Search ICAO / airport…"
          aria-label="Search airport by ICAO or name"
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls="airport-search-listbox"
          aria-autocomplete="list"
          aria-activedescendant={activeOptionId}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onFocus={() => {
            onFocusSearch?.();
            if (query.trim().length > 0) setOpen(true);
          }}
          onChange={(e) => {
            const next = e.target.value;
            setQuery(next);
            setOpen(next.trim().length > 0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              if (!showDropdown || !matches.length) return;
              e.preventDefault();
              setHighlightedIdx((prev) => (prev + 1) % matches.length);
            } else if (e.key === 'ArrowUp') {
              if (!showDropdown || !matches.length) return;
              e.preventDefault();
              setHighlightedIdx((prev) => (prev - 1 + matches.length) % matches.length);
            } else if (e.key === 'Enter') {
              if (!showDropdown) return;
              const picked = matches[highlightedIdx] ?? matches[0];
              if (picked) {
                e.preventDefault();
                selectEntry(picked);
              }
            } else if (e.key === 'Escape') {
              setOpen(false);
              setQuery('');
              inputRef.current?.blur();
            }
          }}
        />
        {showDropdown && (
          <ul
            id="airport-search-listbox"
            className="airport-search-menu"
            role="listbox"
            aria-label="Matching airports"
          >
            {matches.length === 0 ? (
              <li className="airport-search-empty">
                {isLoadingIndex ? 'Loading airport directory…' : 'No matching airports'}
              </li>
            ) : (
              matches.map((airport, idx) => {
                const metarKey = (airport.icaoId || airport.id).toUpperCase();
                const obs = metarByIcao.get(metarKey);
                const cat = obs ? flightCat(obs) : null;
                const dotColor = cat ? CAT_DOT_COLORS[cat] : undefined;
                const secondaryCode =
                  airport.faaId && airport.faaId.toUpperCase() !== airport.id.toUpperCase()
                    ? airport.faaId
                    : null;

                return (
                  <li
                    key={airport.id}
                    id={`airport-option-${airport.id}`}
                    role="option"
                    aria-selected={idx === highlightedIdx}
                    className={`airport-search-option${idx === highlightedIdx ? ' highlighted' : ''}`}
                    onPointerEnter={() => setHighlightedIdx(idx)}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      selectEntry(airport);
                    }}
                  >
                    <span
                      className="airport-option-dot"
                      style={{
                        backgroundColor: dotColor ?? 'transparent',
                        borderColor: dotColor ? 'transparent' : 'rgba(146, 175, 217, 0.35)',
                      }}
                      title={cat ? `${cat} METAR` : 'No direct METAR — will use nearest station'}
                      aria-hidden="true"
                    />
                    <span className="airport-option-id">{airport.id}</span>
                    {secondaryCode && <span className="airport-option-faa">{secondaryCode}</span>}
                    <span className="airport-option-name">{airport.name}</span>
                  </li>
                );
              })
            )}
          </ul>
        )}
      </div>
      <button
        type="button"
        className={`airport-reset-btn${!isHome ? ' active' : ''}`}
        disabled={isHome}
        title={isHome ? `Currently showing ${HOME_AIRPORT.id}` : `Return to ${HOME_AIRPORT.id}`}
        aria-label={`Return to ${HOME_AIRPORT.id}`}
        onClick={(e) => {
          e.stopPropagation();
          handleReturnHome();
        }}
      >
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 7.5 8 2.8l5.5 4.7" />
          <path d="M4.2 6.8v6.2h7.6V6.8" />
        </svg>
        <span>{HOME_AIRPORT.id}</span>
      </button>
    </div>
  );
}
