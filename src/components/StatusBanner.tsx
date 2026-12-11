import { flightCat } from '~/lib/aviation';
import type { MetarObservation, WeatherCache } from '~/types/weather';

interface StatusBannerProps {
  metar: MetarObservation | null;
  data: WeatherCache;
  nowMs: number;
}

export function StatusBanner({ metar, data, nowMs }: StatusBannerProps) {
  const nowSec = nowMs / 1000;
  const station = metar?.icaoId || 'No fresh observation';
  const cat = flightCat(metar);
  const age = metar ? Math.round((nowSec - metar.obsTime) / 60) : null;
  const ageColor = age !== null ? (age > 60 ? '#ff5555' : age > 45 ? '#ffd740' : 'inherit') : 'inherit';
  const checkedMin = Math.max(0, Math.floor((nowSec - (data.metar?.fetched || 0)) / 60));

  return (
    <div className="muted">
      {metar ? (
        <>
          <span className="stationlabel">{station} Weather</span>{' '}
          <span className={`flightbadge ${cat.toLowerCase()}`}>{cat}</span>{' '}
          • <span style={{ color: ageColor }}>{age} min old</span> • Feed checked {checkedMin} min ago
        </>
      ) : (
        <>{station} • Current METAR unavailable</>
      )}
    </div>
  );
}
