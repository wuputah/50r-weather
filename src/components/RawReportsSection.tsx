import { fresh } from '~/lib/time';
import type { MetarObservation, WeatherCache } from '~/types/weather';

interface RawReportsSectionProps {
  metar: MetarObservation | null;
  data: WeatherCache;
  nowMs: number;
}

export function RawReportsSection({ metar, data, nowMs }: RawReportsSectionProps) {
  const tafRaw = fresh(data, 'taf', 43200, nowMs);
  const taf = typeof tafRaw === 'string' ? tafRaw.trim() : '';

  const tafText =
    taf ||
    (data.taf?.error
      ? 'TAF feed error — retrying'
      : !data.taf?.fetched
        ? 'Loading TAF…'
        : 'KAUS TAF unavailable');

  return (
    <section className="reportbox">
      <h2>Raw aviation reports</h2>
      <pre>{metar?.rawOb || 'METAR unavailable'}</pre>
      <pre>{tafText}</pre>
    </section>
  );
}
