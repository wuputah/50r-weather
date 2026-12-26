import { useMemo } from 'react';
import { HOME_AIRPORT, type AirportEntry } from '~/config/station';
import {
  FORECAST_DISPLAY_HOURS,
  FORECAST_LOAD_HOURS,
  forecastRowsFromColumns,
  loadForecastColumns,
  nextWholeHourMs,
  runwayPairsToEnds,
} from '~/lib/aviation';
import { fresh } from '~/lib/time';
import type { WeatherCache } from '~/types/weather';

interface ForecastSectionProps {
  data: WeatherCache;
  nowMs: number;
  anchorNowMs?: number;
  activeAirport?: AirportEntry;
  timeZone?: string;
  tafFallback?: {
    icaoId?: string;
    text?: string;
  };
}

function formatForecastCellText(rowLabel: string, text: string): string {
  if (rowLabel === 'Ceiling AGL') {
    const match = text.match(/^(\d+)\s*ft$/);
    if (match) return `${Number(match[1]).toLocaleString()}'`;
  }
  if (rowLabel === 'Visibility SM' && /^\d+\.0$/.test(text)) {
    return text.slice(0, -2);
  }
  return text;
}

function forecastCellClass(rowLabel: string, text: string, baseClass?: string): string | undefined {
  if (rowLabel === 'Ceiling AGL' && text === 'None') return 'cell-dim';
  if (rowLabel === 'Visibility SM' && baseClass === 'vfr') return undefined;
  if ((rowLabel === 'Precip %' || rowLabel === 'Thunder %') && text === '0%') return 'cell-dim';
  if (rowLabel === 'Wind speed (kt)' && text.includes('G')) return 'cell-strong';
  return baseClass || undefined;
}

export function ForecastSection({
  data,
  nowMs,
  anchorNowMs = nowMs,
  activeAirport = HOME_AIRPORT,
  timeZone,
  tafFallback,
}: ForecastSectionProps) {
  const startHourMs = nextWholeHourMs(anchorNowMs);
  const gridEntry = data.grid;
  const homeTafRaw = fresh(data, 'taf', 43200, nowMs);
  const fallbackTafText =
    tafFallback?.text?.trim() || (typeof homeTafRaw === 'string' ? homeTafRaw.trim() : '') || null;
  const fallbackTafIcao = tafFallback?.icaoId || (typeof homeTafRaw === 'string' ? 'KAUS' : undefined);
  const runways = useMemo(
    () =>
      activeAirport.runwayPairs?.length
        ? runwayPairsToEnds(activeAirport.runwayPairs)
        : (activeAirport.runways ?? []),
    [activeAirport.runwayPairs, activeAirport.runways]
  );
  const showBestRunway = runways.length > 0;
  const effectiveZone = timeZone ?? activeAirport.timeZone;

  // Load 7 hours ahead so top-of-hour rollover already has the next 6th column buffered.
  const loadedColumns = useMemo(
    () =>
      loadForecastColumns(
        data,
        nowMs,
        FORECAST_LOAD_HOURS,
        nowMs,
        runways,
        effectiveZone,
        fallbackTafText
      ),
    [data, gridEntry, nowMs, runways, effectiveZone, fallbackTafText]
  );

  const usedTafFallback = useMemo(
    () => Boolean(loadedColumns?.some((col) => col.usedTafFallback)),
    [loadedColumns]
  );

  const rows = useMemo(() => {
    const fromBuffer = forecastRowsFromColumns(
      loadedColumns,
      startHourMs,
      FORECAST_DISPLAY_HOURS,
      showBestRunway
    );
    if (fromBuffer) return fromBuffer;
    const fallbackCols = loadForecastColumns(
      data,
      nowMs,
      FORECAST_DISPLAY_HOURS,
      anchorNowMs,
      runways,
      effectiveZone,
      fallbackTafText
    );
    return forecastRowsFromColumns(fallbackCols, startHourMs, FORECAST_DISPLAY_HOURS, showBestRunway);
  }, [
    loadedColumns,
    startHourMs,
    data,
    nowMs,
    anchorNowMs,
    runways,
    showBestRunway,
    effectiveZone,
    fallbackTafText,
  ]);

  const headerRow = rows?.[0];
  const bodyRows = rows?.slice(1) ?? [];
  const isLoading = !data.grid?.fetched && !data.grid?.error;
  const skeletonRowLabels = [
    'Category',
    'Ceiling AGL',
    'Visibility SM',
    'Wind dir (true)',
    'Wind speed (kt)',
    ...(showBestRunway ? ['Best runway'] : []),
    'Precip %',
    'Thunder %',
    'Temp °C',
  ];

  return (
    <section>
      <h2>
        Next 6 hours · NWS forecast
        {usedTafFallback && fallbackTafIcao ? ` · Ceil/vis via TAF ${fallbackTafIcao}` : ''}
      </h2>
      {!rows || !headerRow ? (
        isLoading ? (
          <table className="forecast forecast-skeleton" aria-busy="true" aria-label="Loading forecast">
            <thead>
              <tr>
                <th>
                  <span className="skeleton-bar skeleton-sm" />
                </th>
                {Array.from({ length: FORECAST_DISPLAY_HOURS }, (_, i) => (
                  <th key={i}>
                    <span className="skeleton-bar skeleton-md" />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {skeletonRowLabels.map((label) => (
                <tr key={label}>
                  <th>{label}</th>
                  {Array.from({ length: FORECAST_DISPLAY_HOURS }, (_, i) => (
                    <td key={i}>
                      <span
                        className={`skeleton-bar ${label === 'Category' ? 'skeleton-pill' : 'skeleton-md'}`}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>Forecast unavailable</p>
        )
      ) : (
        <table className="forecast">
          <thead>
            <tr>
              <th>{headerRow.label}</th>
              {headerRow.cells.map((cell, i) => (
                <th key={i}>{cell.text}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.map((row) => (
              <tr key={row.label}>
                <th>{row.label}</th>
                {row.cells.map((cell, i) => {
                  if (row.label === 'Category') {
                    return (
                      <td key={i}>
                        {cell.className ? (
                          <span className={`fc-cat ${cell.className}`}>{cell.text}</span>
                        ) : (
                          cell.text
                        )}
                      </td>
                    );
                  }
                  return (
                    <td key={i} className={forecastCellClass(row.label, cell.text, cell.className)}>
                      {formatForecastCellText(row.label, cell.text)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
