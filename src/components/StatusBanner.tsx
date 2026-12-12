import { flightCat } from '~/lib/aviation';
import { getSolarCountdown } from '~/lib/solar';
import type { MetarObservation, WeatherCache } from '~/types/weather';

interface StatusBannerProps {
  metar: MetarObservation | null;
  data: WeatherCache;
  nowMs: number;
}

export function StatusBanner({ metar, data, nowMs }: StatusBannerProps) {
  const nowSec = nowMs / 1000;
  const station = metar?.icaoId || '';
  const cat = metar ? flightCat(metar) : 'Unknown';
  const age = metar ? Math.round((nowSec - metar.obsTime) / 60) : null;
  const ageColor = age !== null ? (age > 60 ? '#ff5555' : age > 45 ? '#ffd740' : 'inherit') : 'inherit';
  const checkedMin = Math.max(0, Math.floor((nowSec - (data.metar?.fetched || 0)) / 60));
  const solar = getSolarCountdown(nowMs);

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
              · <span style={{ color: ageColor }}>{age} min old</span> · Feed checked {checkedMin} min ago
            </span>
          </>
        ) : (
          <span className="status-pill unknown">
            <span className="status-dot" aria-hidden="true" />
            <b>METAR</b>
            <span aria-hidden="true">·</span>
            <span>Current observation unavailable</span>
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
