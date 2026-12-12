import { FIELD_ELEV_FT } from '~/config/station';
import { Tile } from '~/components/Tile';
import {
  computeRunwayCards,
  condensationAltitude,
  densityAltitude,
  formatWindReadout,
  freezingAltitude,
  parseClouds,
  resolveWeatherTile,
  trend,
  windColor,
  windReadoutColor,
} from '~/lib/aviation';
import { SolarEventIcon, WeatherIcon } from '~/components/WeatherIcon';
import { getSolarTimes } from '~/lib/solar';
import { fmt, num } from '~/lib/time';
import type { MetarObservation } from '~/types/weather';

interface TopMetricsGridProps {
  metar: MetarObservation | null;
  reports: MetarObservation[];
  nowMs: number;
}

function fmtEstAlt(z: number): string {
  return z <= FIELD_ELEV_FT ? 'Surface' : `${z.toLocaleString()}'`;
}

function toFahrenheitLabel(c: number | null | undefined): string | undefined {
  return num(c) ? `${Math.round((c * 9) / 5 + 32)}°F` : undefined;
}

export function TopMetricsGrid({ metar, reports, nowMs }: TopMetricsGridProps) {
  const clouds = parseClouds(metar);
  const { layers, ceiling, clear, status } = clouds;
  const wxTile = resolveWeatherTile(metar, clouds, nowMs);

  const visSub = metar
    ? metar.visib != null
      ? ''
      : 'Visibility unavailable'
    : 'Observation unavailable';

  const condAlt = condensationAltitude(metar);
  const freezeAlt = freezingAltitude(metar);
  const tempSecondary = metar ? toFahrenheitLabel(metar.temp) : undefined;
  const dewpSecondary = metar ? toFahrenheitLabel(metar.dewp) : undefined;

  const tempLines = metar
    ? num(metar.temp)
      ? freezeAlt !== null && freezeAlt <= 18000
        ? `Est. freezing alt: ${fmtEstAlt(freezeAlt)}`
        : ''
      : 'Temperature unavailable'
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
  const readoutColor = windReadoutColor(windMax);
  const { cards, calmOrVariable } = computeRunwayCards(metar);
  const favoredRwy = cards.find((c) => c.favored || c.preferred)?.rwy ?? null;
  const solarEvents = getSolarTimes(nowMs);
  const sunriseTs = solarEvents[1]?.timestampMs;
  const sunsetTs = solarEvents[2]?.timestampMs;
  const daylightMin =
    num(sunriseTs) && num(sunsetTs) && sunsetTs > sunriseTs
      ? Math.round((sunsetTs - sunriseTs) / 60_000)
      : null;
  const daylightSpan =
    daylightMin !== null ? `${Math.floor(daylightMin / 60)}h ${daylightMin % 60}m` : '';
  const nextSolarLabel = solarEvents.find((ev) => ev.timestampMs > nowMs)?.label ?? null;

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

      <div className={`tilestack${wxTile ? ' compact-top' : ''}`}>
        <Tile title="Visibility" value={metar?.visib != null ? `${metar.visib} SM` : '—'} sublines={visSub} />
        {wxTile && (
          <div className={`tile weathertile${wxTile.serious ? ' wx-serious' : ''}`}>
            <div className="wxhead">
              <h2>Weather</h2>
              <span className={`wx-code${wxTile.serious ? ' serious' : ''}`}>{wxTile.codeTag}</span>
            </div>
            <div className="wxbody">
              <WeatherIcon kind={wxTile.icon} className="wxgraphic" />
              <div className="wxtext">{wxTile.label}</div>
            </div>
          </div>
        )}
      </div>

      <div className="tile windtile">
        <div className="windhead">
          <h2>Wind</h2>
          <div className="windmeta">
            {num(metar?.wgst) && <span className="wind-gust-tag">GUST {metar!.wgst} KT</span>}
            <span className="wind-tag">TRUE</span>
          </div>
        </div>
        <div className="windlayout">
          <div className="windleft">
            <svg className="windgraphic" viewBox="-6 -6 132 132" aria-label="Wind from reported true direction">
              <circle cx="60" cy="60" r="47" fill="#06112b" stroke="rgba(122, 162, 232, 0.35)" />
              {Array.from({ length: 36 }, (_, i) => {
                const major = i % 3 === 0;
                return (
                  <path
                    key={i}
                    d={`M60 13V${major ? 19 : 16}`}
                    stroke={major ? '#96b6e8' : '#436094'}
                    strokeWidth={major ? 1.25 : 1}
                    transform={`rotate(${i * 10} 60 60)`}
                  />
                );
              })}
              <g fill="#e4eeff" fontSize="9.5" fontWeight="600" textAnchor="middle">
                <text x="60" y="9">
                  N
                </text>
                <text x="116" y="63.5">
                  E
                </text>
                <text x="60" y="118.5">
                  S
                </text>
                <text x="4" y="63.5">
                  W
                </text>
              </g>
              <g transform="rotate(2 60 60)">
                <rect x="52" y="29" width="16" height="62" rx="2" fill="#213863" stroke="#6f8ec2" />
                {favoredRwy === 18 && <rect x="52.5" y="29.5" width="15" height="2.2" rx="1" fill="#00c853" />}
                {favoredRwy === 36 && <rect x="52.5" y="88.3" width="15" height="2.2" rx="1" fill="#00c853" />}
                <path d="M60 45V75" stroke="rgba(220, 234, 246, 0.55)" strokeWidth="1.2" strokeDasharray="4 4" />
                <g fontSize="10.5" fontWeight="bold" textAnchor="middle">
                  <text
                    x="60"
                    y="40.5"
                    fill={favoredRwy === 18 ? '#ffffff' : favoredRwy === 36 ? '#7f99b0' : '#d8e6f3'}
                  >
                    18
                  </text>
                  <text
                    x="60"
                    y="87"
                    fill={favoredRwy === 36 ? '#ffffff' : favoredRwy === 18 ? '#7f99b0' : '#d8e6f3'}
                  >
                    36
                  </text>
                </g>
              </g>
              {num(metar?.wdir) && (metar?.wspd ?? 0) > 0 ? (
                <g
                  transform={`rotate(${metar!.wdir} 60 60)`}
                  stroke={wc}
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  fill="none"
                >
                  <path d="M60 11.5V20.5" />
                  <path d="M55.2 19L60 26.5L64.8 19Z" fill={wc} stroke="none" />
                </g>
              ) : metar?.wspd === 0 ? (
                <circle cx="60" cy="60" r="6" stroke="#5ee3ff" strokeWidth="1.8" fill="none" />
              ) : null}
            </svg>
            <div className="windvalue" style={{ color: readoutColor }}>
              {windReadout}
            </div>
          </div>

          <div className="windcards">
            {cards.map((card) => {
              const isFavored = Boolean(card.favored || card.preferred);
              const isUnfavored = Boolean(card.tailwind || (!card.statusOnly && !isFavored));
              const cardClass = `windcard${isFavored ? ' favored-card' : isUnfavored ? ' unfavored-card' : ''}`;
              return (
                <div className={cardClass} key={card.rwy}>
                  <div className="rwy-head">
                    <b>{card.label}</b>
                    {card.preferred && <span className="rwy-badge preferred">PREFERRED</span>}
                    {card.favored && <span className="rwy-badge favored">FAVORED</span>}
                  </div>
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
              );
            })}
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
          secondaryValue={tempSecondary}
          sublines={tempLines}
        />
        <Tile
          title="Dewpoint"
          value={metar && num(metar.dewp) ? fmt(metar.dewp, '°C') : '—'}
          secondaryValue={dewpSecondary}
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
        <div className="solarhead">
          <h2>Daylight</h2>
          {daylightSpan && <span className="solar-span">{daylightSpan}</span>}
        </div>
        <div className="solarlist">
          {solarEvents.map((ev) => {
            const stateClass =
              ev.label === nextSolarLabel ? ' next' : ev.timestampMs <= nowMs ? ' past' : '';
            return (
              <div className={`solarline${stateClass}`} key={ev.label}>
                <span className="solarkind">
                  <SolarEventIcon label={ev.label} className="solaricon" />
                  <span>{ev.label}</span>
                </span>
                <b>{ev.timeFormatted}</b>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
