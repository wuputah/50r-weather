import { Fragment } from 'react';
import { HOME_AIRPORT, type AirportEntry } from '~/config/station';
import { isHomeAirport } from '~/lib/airportSearch';
import { parseReportLines } from '~/lib/aviation';
import { fresh } from '~/lib/time';
import type { MetarObservation, WeatherCache } from '~/types/weather';

interface RawReportsSectionProps {
  metar: MetarObservation | null;
  data: WeatherCache;
  nowMs: number;
  activeAirport?: AirportEntry;
}

export function FormattedReport({
  text,
  fallback,
  className,
}: {
  text: string;
  fallback: string;
  className?: string;
}) {
  if (!text) return <pre className={className}>{fallback}</pre>;

  const lines = parseReportLines(text);
  return (
    <pre className={className}>
      {lines.map((segments, lineIdx) => (
        <Fragment key={lineIdx}>
          {lineIdx > 0 ? '\n' : null}
          {segments.map((seg, segIdx) =>
            seg.className ? (
              <span key={segIdx} className={seg.className}>
                {seg.text}
              </span>
            ) : (
              <Fragment key={segIdx}>{seg.text}</Fragment>
            )
          )}
        </Fragment>
      ))}
    </pre>
  );
}

export function RawReportsSection({
  metar,
  data,
  nowMs,
  activeAirport = HOME_AIRPORT,
}: RawReportsSectionProps) {
  const metarRaw = typeof metar?.rawOb === 'string' ? metar.rawOb.trim() : '';
  const tafRaw = fresh(data, 'taf', 43200, nowMs);
  const taf = typeof tafRaw === 'string' ? tafRaw.trim() : '';
  const isHome = isHomeAirport(activeAirport);

  const tafFallback = data.taf?.error
    ? 'TAF feed error — retrying'
    : !data.taf?.fetched
      ? 'Loading TAF…'
      : 'KAUS TAF unavailable';

  return (
    <section className="reportbox">
      <h2>Raw aviation reports{!isHome ? ' · TAF is KAUS (home field)' : ''}</h2>
      <div className="report-wells">
        <div className="report-well">
          <FormattedReport text={metarRaw} fallback="METAR unavailable" />
        </div>
        <div className="report-well">
          <FormattedReport text={taf} fallback={tafFallback} />
        </div>
      </div>
    </section>
  );
}
