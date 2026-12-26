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
  tafOverride?: {
    icaoId?: string;
    text?: string;
    distanceNm?: number | null;
    isBorrowed?: boolean;
    loading?: boolean;
    error?: string;
  };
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
  tafOverride,
}: RawReportsSectionProps) {
  const metarRaw = typeof metar?.rawOb === 'string' ? metar.rawOb.trim() : '';
  const isHome = isHomeAirport(activeAirport);

  const tafRaw = fresh(data, 'taf', 43200, nowMs);
  const homeTaf = typeof tafRaw === 'string' ? tafRaw.trim() : '';

  const usingOverride = !isHome && tafOverride !== undefined;
  const taf = usingOverride ? (tafOverride.text || '').trim() : homeTaf;
  const tafFallback = usingOverride
    ? tafOverride.error && !tafOverride.text
      ? 'TAF feed error — retrying'
      : tafOverride.loading
        ? 'Loading TAF…'
        : `${tafOverride.icaoId || activeAirport.id} TAF unavailable`
    : data.taf?.error
      ? 'TAF feed error — retrying'
      : !data.taf?.fetched
        ? 'Loading TAF…'
        : 'KAUS TAF unavailable';

  const tafDistText =
    usingOverride &&
    typeof tafOverride.distanceNm === 'number' &&
    Number.isFinite(tafOverride.distanceNm) &&
    tafOverride.distanceNm >= 1
      ? ` (${Math.round(tafOverride.distanceNm)} NM)`
      : '';
  const tafSourceLabel =
    usingOverride &&
    tafOverride.icaoId &&
    taf &&
    (tafOverride.isBorrowed ||
      (tafOverride.icaoId.toUpperCase() !== activeAirport.id.toUpperCase() &&
        tafOverride.icaoId.toUpperCase() !== (activeAirport.icaoId || '').toUpperCase()))
      ? ` · TAF ${tafOverride.icaoId}${tafDistText}`
      : '';

  return (
    <section className="reportbox">
      <h2>Raw aviation reports{tafSourceLabel}</h2>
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
