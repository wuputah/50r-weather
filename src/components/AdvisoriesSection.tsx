import { HOME_AIRPORT, type AirportEntry } from '~/config/station';
import { getAdvisories } from '~/lib/advisories';
import type { WeatherCache } from '~/types/weather';

interface AdvisoriesSectionProps {
  data: WeatherCache;
  nowMs: number;
  activeAirport?: AirportEntry;
}

export function AdvisoriesSection({
  data,
  nowMs,
  activeAirport = HOME_AIRPORT,
}: AdvisoriesSectionProps) {
  const { items, unknownFeeds } = getAdvisories(data, nowMs, {
    lat: activeAirport.lat,
    lon: activeAirport.lon,
  });
  const hasAny = items.length > 0 || unknownFeeds.length > 0;
  const color = hasAny ? '#f0c675' : '#76ce91';

  return (
    <section className="advisory">
      <h2>Aviation advisories · 50 NM</h2>
      <span style={{ color }}>
        {items.map((item, idx) => (
          <span key={`${item.kind}-${item.detail}-${idx}`}>
            {idx > 0 && ' • '}
            {item.kind === 'SIGMET' ? (
              <span className="sigmet">SIGMET</span>
            ) : item.kind === 'TFR' ? (
              <span className="tfr">TFR</span>
            ) : (
              item.kind
            )}{' '}
            · {item.detail}
          </span>
        ))}
        {unknownFeeds.length > 0 && (
          <>
            {items.length > 0 ? ' • ' : ''}
            Coverage incomplete — verify ({unknownFeeds.join(', ')})
          </>
        )}
        {!hasAny && 'No matching advisories within 50 NM'}
      </span>
    </section>
  );
}
