import { HOME_AIRPORT, type AirportEntry } from '~/config/station';
import { DEFAULT_NEAREST_METAR_MAX_NM } from '~/lib/airportSearch';
import { flightCat } from '~/lib/aviation';
import { getSolarCountdown } from '~/lib/solar';
import { num } from '~/lib/time';
import type { MetarObservation, WeatherCache } from '~/types/weather';

interface StatusBannerProps {
  metar: MetarObservation | null;
  data: WeatherCache;
  nowMs: number;
  activeAirport?: AirportEntry;
  distanceNm?: number | null;
  isBorrowed?: boolean;
  metarFetchedSec?: number | null;
  loadingRemote?: boolean;
}

export function StatusBanner({
  metar,
  data,
  nowMs,
  activeAirport = HOME_AIRPORT,
  distanceNm = null,
  isBorrowed = false,
  metarFetchedSec,
  loadingRemote = false,
}: StatusBannerProps) {
  const nowSec = nowMs / 1000;
  const station = metar?.icaoId || '';
  const cat = metar ? flightCat(metar) : 'Unknown';
  const age = metar ? Math.round((nowSec - metar.obsTime) / 60) : null;
  const ageColor = age !== null ? (age > 60 ? '#ff5555' : age > 45 ? '#ffd740' : 'inherit') : 'inherit';
  const checkedAt = num(metarFetchedSec) && metarFetchedSec > 0 ? metarFetchedSec : data.metar?.fetched || 0;
  const checkedMin = Math.max(0, Math.floor((nowSec - checkedAt) / 60));
  const solar = getSolarCountdown(nowMs, activeAirport.lat, activeAirport.lon, activeAirport.timeZone);
  const showDistance = isBorrowed && num(distanceNm) && distanceNm >= 1;

  return (
    <div className="muted statusstrip">
      <div className="status-primary">
        {metar ? (
          <>
            <span className={`status-pill ${cat.toLowerCase()}`}>
              <span className="status-dot" aria-hidden="true" />
              <b>{station}</b>
              <span aria-hidden="true">·</span>
              <span className="status-cat">{cat}</span>
            </span>
            <span>
              · <span style={{ color: ageColor }}>{age} min old</span>
              {showDistance && (
                <>
                  {' '}
                  · {Math.round(distanceNm)} NM from {activeAirport.id}
                </>
              )}
              {' '}
              · Feed checked {checkedMin} min ago
              {loadingRemote ? ' · Loading full METAR…' : ''}
            </span>
          </>
        ) : (
          <span className="status-pill unknown">
            <span className="status-dot" aria-hidden="true" />
            <b>METAR</b>
            <span aria-hidden="true">·</span>
            <span>
              {loadingRemote
                ? `Loading METAR for ${activeAirport.id}…`
                : `No fresh observation within ${DEFAULT_NEAREST_METAR_MAX_NM} NM`}
            </span>
          </span>
        )}
      </div>
      <div className="status-secondary" aria-label="Solar phase and countdown">
        <span className={`status-pill solar-${solar.tone}`}>
          <span className="status-dot" aria-hidden="true" />
          <b>{solar.phaseLabel}</b>
          <span aria-hidden="true">·</span>
          <span>{solar.countdownText}</span>
        </span>
      </div>
    </div>
  );
}
