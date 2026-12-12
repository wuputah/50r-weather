import { FIELD_ELEV_FT } from '~/config/station';
import { Tile } from '~/components/Tile';
import {
  computeRunwayCards,
  condensationAltitude,
  densityAltitude,
  formatWindReadout,
  freezingAltitude,
  parseClouds,
  trend,
  windColor,
} from '~/lib/aviation';
import { getSolarTimes } from '~/lib/solar';
import { fmt, num } from '~/lib/time';
import { decodeWeather } from '~/lib/wxDecode';
import type { MetarObservation } from '~/types/weather';

interface TopMetricsGridProps {
  metar: MetarObservation | null;
  reports: MetarObservation[];
  nowMs: number;
}

function fmtEstAlt(z: number): string {
  return z <= FIELD_ELEV_FT ? 'Surface' : `${z.toLocaleString()}'`;
}

export function TopMetricsGrid({ metar, reports, nowMs }: TopMetricsGridProps) {
  const { layers, ceiling, clear, status } = parseClouds(metar);
  const wxRaw = typeof metar?.wxString === 'string' ? metar.wxString.trim() : '';
  const hasWeatherTile = Boolean(wxRaw) && wxRaw.toUpperCase() !== 'NSW';
  const wxDecoded = hasWeatherTile ? decodeWeather(wxRaw) : '';

  const visSub = metar
    ? hasWeatherTile
      ? metar.visib != null
        ? ''
        : 'Visibility unavailable'
      : metar.visib != null
        ? 'No weather reported'
        : 'Visibility unavailable'
    : 'Observation unavailable';

  const condAlt = condensationAltitude(metar);
  const freezeAlt = freezingAltitude(metar);
  const tempLines = metar
    ? [
        num(metar.temp) ? `${Math.round((metar.temp * 9) / 5 + 32)}°F` : 'Temperature unavailable',
        freezeAlt !== null && freezeAlt <= 18000 ? `Est. freezing alt: ${fmtEstAlt(freezeAlt)}` : '',
      ]
    : 'Observation unavailable';

  const dewpLines = metar
    ? num(metar.dewp)
      ? [
          num(metar.temp) ? `Spread ${Math.round(metar.temp - metar.dewp)}°C` : '',
          condAlt !== null ? `Est. cloud base: ${fmtEstAlt(condAlt)}` : '',
        ]
      : 'Dewpoint unavailable'
    : 'Observation unavailable';

  const alt = num(metar?.altim) ? metar.altim * 0.02953 : null;
  const altSub = metar
    ? alt === null
      ? 'Altimeter unavailable'
      : `inHg${trend(metar, reports)}`
    : 'Observation unavailable';

  const da = densityAltitude(metar);
  const daSub = metar
    ? num(da)
      ? 'MSL'
      : 'Density alt unavailable'
    : 'Observation unavailable';

  const windReadout = formatWindReadout(metar);
  const windMax = num(metar?.wspd) ? Math.max(metar.wspd, metar.wgst || 0) : null;
  const wc = windColor(windMax);
  const { cards, calmOrVariable } = computeRunwayCards(metar);
  const solarEvents = getSolarTimes(nowMs);

  return (
    <div className="grid">
      {!layers.length ? (
        <Tile title="Clouds" value={clear || '—'} sublines={status} />
      ) : (
        <div className="tile cloudtile">
          <h2>Clouds</h2>
          <div className="cloudlist">
            {layers.map((layer, idx) => {
              const isCeiling = layer === ceiling;
              const baseText = `${layer.base.toLocaleString()}' AGL${layer.type ? ' ' + layer.type : ''}`;
              if (isCeiling) {
                return (
                  <div className="cloudlayer ceiling" key={`${layer.cover}-${layer.base}-${idx}`}>
                    <div className="cloudhead">
                      <span className="cloudcover">{layer.cover}</span>
                      <span className="cloudtag">Ceiling</span>
                    </div>
                    <div className="cloudbase">{baseText}</div>
                  </div>
                );
              }
              return (
                <div className="cloudlayer" key={`${layer.cover}-${layer.base}-${idx}`}>
                  <span className="cloudcover">{layer.cover}</span>
                  <span className="cloudbase">{baseText}</span>
                </div>
              );
            })}
          </div>
          {!ceiling && <small>No ceiling</small>}
        </div>
      )}

      <div className={`tilestack${hasWeatherTile ? ' compact-top' : ''}`}>
        <Tile title="Visibility" value={metar?.visib != null ? `${metar.visib} SM` : '—'} sublines={visSub} />
        {hasWeatherTile && (
          <div className="tile weathertile">
            <h2>Weather</h2>
            <div className="wxtext">{wxDecoded || wxRaw}</div>
            {wxDecoded && wxDecoded.toLowerCase() !== wxRaw.toLowerCase() && <small>{wxRaw}</small>}
          </div>
        )}
      </div>

      <div className="tile windtile">
        <h2>Wind</h2>
        <div className="windlayout">
          <div className="windleft">
            <svg className="windgraphic" viewBox="-6 -6 132 132" aria-label="Wind from reported true direction">
              <circle cx="60" cy="60" r="47" fill="#081523" stroke="rgba(138, 178, 210, 0.45)" />
              {Array.from({ length: 36 }, (_, i) => (
                <path
                  key={i}
                  d={`M60 13V${i % 3 === 0 ? 19 : 16}`}
                  stroke="#8299ad"
                  transform={`rotate(${i * 10} 60 60)`}
                />
              ))}
              <g fill="white" fontSize="10" textAnchor="middle">
                <text x="60" y="10">
                  N
                </text>
                <text x="114" y="64">
                  E
                </text>
                <text x="60" y="118">
                  S
                </text>
                <text x="6" y="64">
                  W
                </text>
              </g>
              <g transform="rotate(2 60 60)">
                <rect x="50" y="23" width="20" height="74" rx="2" fill="#64798a" stroke="#b6cadd" />
                <path d="M60 40V80" stroke="white" strokeDasharray="5 5" />
                <g fill="white" fontSize="12" fontWeight="bold" textAnchor="middle">
                  <text x="60" y="35">
                    18
                  </text>
                  <text x="60" y="93">
                    36
                  </text>
                </g>
              </g>
              {num(metar?.wdir) && (metar?.wspd ?? 0) > 0 ? (
                <g
                  transform={`rotate(${metar!.wdir} 60 60)`}
                  stroke={wc}
                  strokeWidth="4"
                  strokeLinecap="round"
                  fill="none"
                >
                  <path d="M60 14V43" />
                  <path d="M51 40L60 55L69 40Z" fill={wc} stroke="none" />
                </g>
              ) : metar?.wspd === 0 ? (
                <circle cx="60" cy="60" r="7" stroke="#5ee3ff" fill="none" />
              ) : null}
            </svg>
            <div className="windvalue" style={{ color: wc }}>
              {windReadout}
            </div>
          </div>

          <div className="windcards">
            {cards.map((card) => (
              <div className="windcard" key={card.rwy}>
                <b>
                  {card.label}
                  {card.preferred && (
                    <>
                      {' '}
                      · <span className="favored">PREFERRED</span>
                    </>
                  )}
                  {card.favored && (
                    <>
                      {' '}
                      · <span className="favored">FAVORED</span>
                    </>
                  )}
                </b>
                {card.statusOnly ? (
                  <strong>{card.statusOnly}</strong>
                ) : (
                  <>
                    <strong className={card.tailwind ? 'tailwind' : 'headwind'}>
                      {card.headwindKt} kt {card.tailwind ? 'tailwind' : 'headwind'}
                    </strong>
                    <span style={{ color: card.crosswindColor }}>
                      {card.crosswindKt} kt crosswind{card.crosswindSide}
                    </span>
                    {card.gustText && <small>{card.gustText}</small>}
                  </>
                )}
              </div>
            ))}
            {calmOrVariable && (
              <small className="windnote">
                18 is preferred in calm winds.
                <br />
                Check for traffic in the pattern.
              </small>
            )}
          </div>
        </div>
        {!metar && <small>No fresh wind observation</small>}
      </div>

      <div className="tilestack">
        <Tile
          title="Temp"
          value={metar && num(metar.temp) ? fmt(metar.temp, '°C') : '—'}
          sublines={tempLines}
        />
        <Tile
          title="Dewpoint"
          value={metar && num(metar.dewp) ? fmt(metar.dewp, '°C') : '—'}
          sublines={dewpLines}
        />
      </div>

      <div className="tilestack">
        <Tile
          title="Altimeter"
          value={alt === null ? '—' : `${alt.toFixed(2)}"`}
          sublines={altSub}
        />
        <Tile title="Est. density alt" value={fmt(da, "'")} sublines={daSub} />
      </div>

      <div className="tile daylight">
        <h2>Daylight</h2>
        <div>
          {solarEvents.map((ev) => (
            <div className="solarline" key={ev.label}>
              <span>{ev.label}</span>
              <b>{ev.timeFormatted}</b>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
