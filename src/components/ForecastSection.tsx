import { useMemo } from 'react';
import {
  FORECAST_DISPLAY_HOURS,
  FORECAST_LOAD_HOURS,
  forecastRowsFromColumns,
  loadForecastColumns,
  nextWholeHourMs,
} from '~/lib/aviation';
import type { WeatherCache } from '~/types/weather';

interface ForecastSectionProps {
  data: WeatherCache;
  nowMs: number;
  anchorNowMs?: number;
}

export function ForecastSection({ data, nowMs, anchorNowMs = nowMs }: ForecastSectionProps) {
  const startHourMs = nextWholeHourMs(anchorNowMs);
  const gridEntry = data.grid;

  // Load 7 hours ahead so top-of-hour rollover already has the next 6th column buffered.
  const loadedColumns = useMemo(
    () => loadForecastColumns(data, nowMs, FORECAST_LOAD_HOURS, nowMs),
    [data, gridEntry, nowMs]
  );

  const rows = useMemo(() => {
    const fromBuffer = forecastRowsFromColumns(loadedColumns, startHourMs, FORECAST_DISPLAY_HOURS);
    if (fromBuffer) return fromBuffer;
    const fallbackCols = loadForecastColumns(data, nowMs, FORECAST_DISPLAY_HOURS, anchorNowMs);
    return forecastRowsFromColumns(fallbackCols, startHourMs, FORECAST_DISPLAY_HOURS);
  }, [loadedColumns, startHourMs, data, nowMs, anchorNowMs]);

  return (
    <section>
      <h2>Next 6 hours • NWS forecast</h2>
      {!rows ? (
        <p>{!data.grid?.fetched && !data.grid?.error ? 'Loading forecast…' : 'Forecast unavailable'}</p>
      ) : (
        <table className="forecast">
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <th>{row.label}</th>
                {row.cells.map((cell, i) => (
                  <td key={i} className={cell.className || undefined}>
                    {cell.text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
