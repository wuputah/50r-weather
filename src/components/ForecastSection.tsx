import { buildForecastModel } from '~/lib/aviation';
import type { WeatherCache } from '~/types/weather';

interface ForecastSectionProps {
  data: WeatherCache;
  nowMs: number;
}

export function ForecastSection({ data, nowMs }: ForecastSectionProps) {
  const rows = buildForecastModel(data, nowMs);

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
