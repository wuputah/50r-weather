import { computeAloftRows } from '~/lib/aviation';
import type { WeatherCache } from '~/types/weather';

interface WindsAloftSectionProps {
  data: WeatherCache;
  nowMs: number;
  homeScopedLabel?: string;
}

export function WindsAloftSection({ data, nowMs, homeScopedLabel }: WindsAloftSectionProps) {
  const rows = computeAloftRows(data, nowMs);

  return (
    <section className="aloftbox">
      <h2>
        Winds aloft · GFS / MSL{homeScopedLabel ? ` (${homeScopedLabel})` : ''}
      </h2>
      <div>
        {!rows ? (
          !data.aloft?.fetched && !data.aloft?.error ? (
            'Loading…'
          ) : (
            'Unavailable'
          )
        ) : (
          <table className="alofttable">
            <thead>
              <tr>
                <th>MSL ft</th>
                <th>°T</th>
                <th>kt</th>
                <th>°C</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) =>
                row.dirDeg === null ? (
                  <tr key={row.altitudeFt}>
                    <td>{row.altitudeFt.toLocaleString()}</td>
                    <td colSpan={3} className="cell-dim">
                      Unavailable
                    </td>
                  </tr>
                ) : (
                  <tr key={row.altitudeFt}>
                    <td>{row.altitudeFt.toLocaleString()}</td>
                    <td>{String(row.dirDeg).padStart(3, '0')}°</td>
                    <td>{row.speedKt}</td>
                    <td>
                      {row.tempC !== null && row.tempC <= 5 ? (
                        <span className="aloft-cold">{row.tempC}°</span>
                      ) : (
                        `${row.tempC}°`
                      )}
                    </td>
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
