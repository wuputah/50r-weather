import { ALOFT_DISPLAY_ALTITUDES } from '~/config/station';
import { computeAloftRows } from '~/lib/aviation';
import type { WeatherCache } from '~/types/weather';

interface WindsAloftSectionProps {
  data: WeatherCache;
  nowMs: number;
}

export function WindsAloftSection({ data, nowMs }: WindsAloftSectionProps) {
  const rows = computeAloftRows(data, nowMs);
  const isLoading = !data.aloft?.fetched && !data.aloft?.error;

  return (
    <section className="aloftbox">
      <h2>Winds aloft · GFS / MSL</h2>
      <div>
        {!rows ? (
          isLoading ? (
            <table className="alofttable aloft-skeleton" aria-busy="true" aria-label="Loading winds aloft">
              <thead>
                <tr>
                  <th>MSL ft</th>
                  <th>°T</th>
                  <th>kt</th>
                  <th>°C</th>
                </tr>
              </thead>
              <tbody>
                {ALOFT_DISPLAY_ALTITUDES.map((alt) => (
                  <tr key={alt}>
                    <td>{alt.toLocaleString()}</td>
                    <td>
                      <span className="skeleton-bar skeleton-md" />
                    </td>
                    <td>
                      <span className="skeleton-bar skeleton-sm" />
                    </td>
                    <td>
                      <span className="skeleton-bar skeleton-sm" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
