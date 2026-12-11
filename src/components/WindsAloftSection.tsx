import { computeAloftRows } from '~/lib/aviation';
import type { WeatherCache } from '~/types/weather';

interface WindsAloftSectionProps {
  data: WeatherCache;
  nowMs: number;
}

export function WindsAloftSection({ data, nowMs }: WindsAloftSectionProps) {
  const rows = computeAloftRows(data, nowMs);

  return (
    <section>
      <h2>Winds aloft • GFS / MSL</h2>
      <div>
        {!rows ? (
          !data.aloft?.fetched && !data.aloft?.error ? (
            'Loading…'
          ) : (
            'Unavailable'
          )
        ) : (
          <table>
            <tbody>
              <tr>
                <th>MSL ft</th>
                <th>°T</th>
                <th>kt</th>
                <th>°C</th>
              </tr>
              {rows.map((row) =>
                row.dirDeg === null ? (
                  <tr key={row.altitudeFt}>
                    <td>{row.altitudeFt.toLocaleString()}</td>
                    <td colSpan={3}>Unavailable</td>
                  </tr>
                ) : (
                  <tr key={row.altitudeFt}>
                    <td>{row.altitudeFt.toLocaleString()}</td>
                    <td>{row.dirDeg}°</td>
                    <td>{row.speedKt}</td>
                    <td>{row.tempC}°</td>
                  </tr>
                )
              )}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
