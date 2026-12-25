import clubLogoUrl from '~/assets/club-logo.png?url';
import { AirportSearch } from '~/components/AirportSearch';
import { HOME_AIRPORT, type AirportEntry } from '~/config/station';
import { formatHeaderClockParts, num } from '~/lib/time';
import type { MetarObservation } from '~/types/weather';

interface HeaderBarProps {
  clockNowMs: number;
  timeZone?: string;
  activeAirport?: AirportEntry;
  airports?: readonly AirportEntry[];
  metarByIcao?: ReadonlyMap<string, MetarObservation>;
  isLoadingIndex?: boolean;
  searchResetSignal?: number;
  onFocusSearch?: () => void;
  onSelectAirport?: (airport: AirportEntry) => void;
  onResetAirport?: () => void;
  onRefreshSweep: () => void;
  onSleepScreen: () => void;
}

export function HeaderBrand({ activeAirport = HOME_AIRPORT }: { activeAirport?: AirportEntry }) {
  return (
    <div className="header-brand">
      <img
        className="header-logo"
        src={clubLogoUrl}
        alt="Lockhart Flying Club logo"
        width={100}
        height={100}
      />
      <b className="header-title" title={`${activeAirport.id} · ${activeAirport.name}`}>
        {activeAirport.id} · {activeAirport.name.toUpperCase()}
      </b>
      {num(activeAirport.elevFt) && (
        <span className="header-elev">· {Math.round(activeAirport.elevFt).toLocaleString()}&apos; MSL</span>
      )}
    </div>
  );
}

const EMPTY_METAR_MAP = new Map<string, MetarObservation>();

export function HeaderBar({
  clockNowMs,
  timeZone,
  activeAirport = HOME_AIRPORT,
  airports = [],
  metarByIcao = EMPTY_METAR_MAP,
  isLoadingIndex = false,
  searchResetSignal = 0,
  onFocusSearch,
  onSelectAirport,
  onResetAirport,
  onRefreshSweep,
  onSleepScreen,
}: HeaderBarProps) {
  const { local, zulu } = formatHeaderClockParts(clockNowMs, timeZone ?? activeAirport.timeZone);

  return (
    <header>
      <HeaderBrand activeAirport={activeAirport} />
      {onSelectAirport && onResetAirport && (
        <AirportSearch
          activeAirport={activeAirport}
          airports={airports}
          metarByIcao={metarByIcao}
          isLoadingIndex={isLoadingIndex}
          resetSignal={searchResetSignal}
          onFocusSearch={onFocusSearch}
          onSelectAirport={onSelectAirport}
          onResetAirport={onResetAirport}
        />
      )}
      <div id="controls">
        <button
          id="sweepBtn"
          type="button"
          title="Run LCD screen refresh sweep"
          onClick={(e) => {
            e.stopPropagation();
            onRefreshSweep();
          }}
        >
          Screen Refresh
        </button>
        <button
          id="sleepBtn"
          type="button"
          title="Blank display until clicked or key pressed"
          onClick={(e) => {
            e.stopPropagation();
            onSleepScreen();
          }}
        >
          Sleep Screen
        </button>
      </div>
      <span id="clock">
        <span className="clock-local">{local}</span>
        <span className="clock-zulu">{zulu}</span>
      </span>
    </header>
  );
}
