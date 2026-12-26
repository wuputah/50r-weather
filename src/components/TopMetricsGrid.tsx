import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Tile } from '~/components/Tile';
import { HOME_AIRPORT, type AirportEntry, type AirportRunwayPair } from '~/config/station';
import {
  classifyWindSeverity,
  computeRunwayCards,
  densityAltitude,
  formatWindReadout,
  parseClouds,
  relativeHumidity,
  resolveWeatherTile,
  selectActiveRunwayPair,
  windReadoutColor,
  windSeverityArrowColor,
  windSeverityReadoutColor,
  type RunwayCardModel,
} from '~/lib/aviation';
import { SolarEventIcon, WeatherIcon } from '~/components/WeatherIcon';
import { getSolarTimes } from '~/lib/solar';
import { fmt, num } from '~/lib/time';
import type { MetarObservation } from '~/types/weather';

interface TopMetricsGridProps {
  metar: MetarObservation | null;
  reports: MetarObservation[];
  nowMs: number;
  activeAirport?: AirportEntry;
}

function toFahrenheitLabel(c: number | null | undefined): string | undefined {
  return num(c) ? `${Math.round((c * 9) / 5 + 32)}°F` : undefined;
}

function fmtKtRange(base = 0, gust?: number): string {
  if (gust !== undefined && gust > base) {
    return `${base}–${gust} kt`;
  }
  return `${base} kt`;
}

function RunwayArrow({ dir }: { dir: 'up' | 'down' | 'left' | 'right' }) {
  const rot =
    dir === 'right' ? 0 : dir === 'down' ? 90 : dir === 'left' ? 180 : -90;
  return (
    <svg
      className="rwy-arrow"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      style={{ transform: `rotate(${rot}deg)` }}
    >
      <path d="M2 5.75h6.5V2.8L14.2 8l-5.7 5.2v-2.95H2z" />
    </svg>
  );
}

function SingleRunwayDiagram({
  rwy0,
  rwy1,
  rotationDeg,
  favoredRwy,
}: {
  rwy0: string | number;
  rwy1: string | number;
  rotationDeg: number;
  favoredRwy: string | number | null;
}) {
  const labelColor = (rwy: string | number) =>
    favoredRwy === rwy ? '#ffffff' : favoredRwy !== null ? '#7f99b0' : '#d8e6f3';

  return (
    <g transform={`rotate(${rotationDeg} 60 60)`}>
      <rect x="52" y="29" width="16" height="62" rx="2" fill="#213863" stroke="#6f8ec2" />
      {favoredRwy === rwy0 && (
        <rect x="52.5" y="29.5" width="15" height="2.2" rx="1" fill="#00c853" />
      )}
      {favoredRwy === rwy1 && (
        <rect x="52.5" y="88.3" width="15" height="2.2" rx="1" fill="#00c853" />
      )}
      <path d="M60 45V75" stroke="rgba(220, 234, 246, 0.55)" strokeWidth="1.2" strokeDasharray="4 4" />
      <g fontSize="10.5" fontWeight="bold" textAnchor="middle" dominantBaseline="central">
        <text
          x="60"
          y="38.5"
          fill={labelColor(rwy0)}
          transform={`rotate(${-rotationDeg} 60 38.5)`}
        >
          {rwy0}
        </text>
        <text
          x="60"
          y="81.5"
          fill={labelColor(rwy1)}
          transform={`rotate(${-rotationDeg} 60 81.5)`}
        >
          {rwy1}
        </text>
      </g>
    </g>
  );
}

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function RunwayDiagramOverlay({
  pairs,
  activePairIndex,
  favoredRwy,
  expanded = false,
}: {
  pairs: readonly AirportRunwayPair[];
  activePairIndex: number;
  favoredRwy: string | null;
  expanded?: boolean;
}) {
  const lats = pairs.flatMap((p) => [p.leLat, p.heLat]);
  const lons = pairs.flatMap((p) => [p.leLon, p.heLon]);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const midLon = (Math.min(...lons) + Math.max(...lons)) / 2;
  const cosLat = Math.max(0.1, Math.cos((midLat * Math.PI) / 180));

  const rawMaxR = Math.max(
    1e-6,
    ...pairs.flatMap((p) => [
      Math.hypot((p.leLon - midLon) * cosLat, p.leLat - midLat),
      Math.hypot((p.heLon - midLon) * cosLat, p.heLat - midLat),
    ])
  );
  // Keep multi-runway endpoints and outside labels inside the wind-arrow tip radius (33.5px)
  const scale = (expanded ? 26 : 23) / rawMaxR;
  const proj = (lat: number, lon: number) => ({
    x: 60 + (lon - midLon) * cosLat * scale,
    y: 60 - (lat - midLat) * scale,
  });

  const showAllLabels = expanded || pairs.length <= 3;

  // Project first so we can measure perpendicular gaps between close parallel runways
  const projected = pairs.map((pair, idx) => {
    const pLe = proj(pair.leLat, pair.leLon);
    const pHe = proj(pair.heLat, pair.heLon);
    const dx = pHe.x - pLe.x;
    const dy = pHe.y - pLe.y;
    const len = Math.max(1e-3, Math.hypot(dx, dy));
    return {
      pair,
      idx,
      isActive: idx === activePairIndex,
      pLe,
      pHe,
      dx,
      dy,
      len,
      ux: dx / len,
      uy: dy / len,
      cx: (pLe.x + pHe.x) / 2,
      cy: (pLe.y + pHe.y) / 2,
      angleDeg: (Math.atan2(dy, dx) * 180) / Math.PI,
    };
  });

  // Draw secondary runways first so the best-wind runway always renders on top
  const items = projected
    .map((it) => {
      let minParallelGap = Infinity;
      for (const other of projected) {
        if (other.idx === it.idx) continue;
        const hDiff = Math.abs(it.pair.leHdg - other.pair.leHdg) % 180;
        if (Math.min(hDiff, 180 - hDiff) > 6) continue;
        // Skip collinear/staggered runways whose projections don't overlap longitudinally
        const relX = other.cx - it.cx;
        const relY = other.cy - it.cy;
        const along = Math.abs(relX * it.ux + relY * it.uy);
        if (along > (it.len + other.len) / 2 + 2) continue;
        const perp = Math.abs(relX * -it.uy + relY * it.ux);
        if (perp < minParallelGap) minParallelGap = perp;
      }

      const baseSecondary = pairs.length > 4 ? 3.5 : 5;
      const baseActive = pairs.length > 4 ? 7 : 9;
      const stripWidth = it.isActive
        ? Number.isFinite(minParallelGap)
          ? Math.min(baseActive, Math.max(3.2, minParallelGap * 1.15))
          : baseActive
        : Number.isFinite(minParallelGap)
          ? Math.min(baseSecondary, Math.max(1.2, minParallelGap * 0.56))
          : baseSecondary;
      const secondaryStroke = Number.isFinite(minParallelGap)
        ? Math.max(0.55, Math.min(1.1, stripWidth * 0.3))
        : 1.1;
      const labelPad = it.isActive ? (expanded ? 6.5 : 7.5) : expanded ? 5.5 : 6.5;

      return {
        pair: it.pair,
        idx: it.idx,
        isActive: it.isActive,
        pLe: it.pLe,
        pHe: it.pHe,
        len: it.len,
        cx: it.cx,
        cy: it.cy,
        angleDeg: it.angleDeg,
        stripWidth,
        secondaryStroke,
        rx: it.isActive ? Math.min(1.6, stripWidth / 3) : Math.min(0.8, stripWidth / 2.2),
        favoredSide:
          favoredRwy === it.pair.le
            ? ('le' as const)
            : favoredRwy === it.pair.he
              ? ('he' as const)
              : null,
        leLabel: { text: it.pair.le, x: it.pLe.x - it.ux * labelPad, y: it.pLe.y - it.uy * labelPad },
        heLabel: { text: it.pair.he, x: it.pHe.x + it.ux * labelPad, y: it.pHe.y + it.uy * labelPad },
      };
    })
    .sort((a, b) => (a.isActive ? 1 : b.isActive ? -1 : 0));

  const activeItem = items.find((it) => it.isActive);
  const placedLabels: Array<{ x: number; y: number }> = [];
  if (activeItem) {
    placedLabels.push(activeItem.leLabel, activeItem.heLabel);
  }
  const minLabelGap = expanded ? 7.5 : 12;
  const activeStripClearance = expanded ? 3.5 : 5.5;
  const canPlaceSecondaryLabel = (lbl: { x: number; y: number }) => {
    if (!showAllLabels) return false;
    if (
      activeItem &&
      pointToSegmentDist(
        lbl.x,
        lbl.y,
        activeItem.pLe.x,
        activeItem.pLe.y,
        activeItem.pHe.x,
        activeItem.pHe.y
      ) <
        activeItem.stripWidth / 2 + activeStripClearance
    ) {
      return false;
    }
    if (placedLabels.some((p) => Math.hypot(lbl.x - p.x, lbl.y - p.y) < minLabelGap)) {
      return false;
    }
    placedLabels.push(lbl);
    return true;
  };

  const secondaryItems = items.filter((it) => !it.isActive);
  const labelEntries = items.map((it) => ({
    it,
    showLe: it.isActive || canPlaceSecondaryLabel(it.leLabel),
    showHe: it.isActive || canPlaceSecondaryLabel(it.heLabel),
  }));

  const labelColor = (it: (typeof items)[number], rwy: string) => {
    if (favoredRwy === rwy) return '#ffffff';
    if (it.isActive) return it.favoredSide ? '#7f99b0' : '#d8e6f3';
    return expanded ? '#8fb0df' : '#718bb5';
  };

  return (
    <g>
      {/* Pass 1: outer outline of all secondary runways */}
      {secondaryItems.map((it) => (
        <g key={`bg-${it.pair.le}-${it.pair.he}-${it.idx}`} transform={`translate(${it.cx} ${it.cy}) rotate(${it.angleDeg})`}>
          <rect
            x={-it.len / 2}
            y={-it.stripWidth / 2}
            width={it.len}
            height={it.stripWidth}
            rx={it.rx}
            fill="#324b78"
            stroke="#324b78"
            strokeWidth={it.secondaryStroke}
          />
        </g>
      ))}
      {/* Pass 2: seamless interior fill so secondary runway borders never overlap */}
      {secondaryItems.map((it) => (
        <g key={`fg-${it.pair.le}-${it.pair.he}-${it.idx}`} transform={`translate(${it.cx} ${it.cy}) rotate(${it.angleDeg})`}>
          <rect
            x={-it.len / 2}
            y={-it.stripWidth / 2}
            width={it.len}
            height={it.stripWidth}
            rx={it.rx}
            fill="#152748"
            stroke="none"
          />
        </g>
      ))}
      {/* Pass 3: active best-wind runway highlighted on top */}
      {activeItem && (
        <g transform={`translate(${activeItem.cx} ${activeItem.cy}) rotate(${activeItem.angleDeg})`}>
          <rect
            x={-activeItem.len / 2}
            y={-activeItem.stripWidth / 2}
            width={activeItem.len}
            height={activeItem.stripWidth}
            rx={activeItem.rx}
            fill="#213863"
            stroke="#6f8ec2"
            strokeWidth={0.9}
          />
          {activeItem.len > 14 && (
            <line
              x1={-activeItem.len / 2 + 5}
              y1={0}
              x2={activeItem.len / 2 - 5}
              y2={0}
              stroke="rgba(220, 234, 246, 0.55)"
              strokeWidth={1}
              strokeDasharray="3.2 3.2"
            />
          )}
          {activeItem.favoredSide && (
            <line
              x1={activeItem.favoredSide === 'le' ? -activeItem.len / 2 + 1.4 : activeItem.len / 2 - 1.4}
              y1={-activeItem.stripWidth / 2 + 1.1}
              x2={activeItem.favoredSide === 'le' ? -activeItem.len / 2 + 1.4 : activeItem.len / 2 - 1.4}
              y2={activeItem.stripWidth / 2 - 1.1}
              stroke="#00c853"
              strokeWidth={2}
              strokeLinecap="round"
            />
          )}
        </g>
      )}
      {/* Pass 4: labels rendered above all strips (secondary first, active last) */}
      {labelEntries.map(({ it, showLe, showHe }) =>
        showLe || showHe ? (
          <g
            key={`lbl-${it.pair.le}-${it.pair.he}-${it.idx}`}
            fontSize={it.isActive ? (expanded ? 7.4 : 8.2) : expanded && pairs.length > 4 ? 4.8 : 6.6}
            fontWeight={it.isActive ? 'bold' : '600'}
            textAnchor="middle"
            dominantBaseline="central"
            stroke="#06112b"
            strokeWidth={expanded ? 1.8 : 2.2}
            paintOrder="stroke"
          >
            {showLe && (
              <text x={it.leLabel.x} y={it.leLabel.y} fill={labelColor(it, it.pair.le)}>
                {it.leLabel.text}
              </text>
            )}
            {showHe && (
              <text x={it.heLabel.x} y={it.heLabel.y} fill={labelColor(it, it.pair.he)}>
                {it.heLabel.text}
              </text>
            )}
          </g>
        ) : null
      )}
    </g>
  );
}

function WindCompassSvg({
  runwayPairs,
  activePairIndex,
  favoredRwy,
  hasRunways,
  rwy0,
  rwy1,
  rwyRotation,
  metar,
  wc,
  expanded = false,
}: {
  runwayPairs: readonly AirportRunwayPair[];
  activePairIndex: number;
  favoredRwy: string | number | null;
  hasRunways: boolean;
  rwy0?: string | number;
  rwy1?: string | number;
  rwyRotation: number;
  metar: MetarObservation | null;
  wc: string;
  expanded?: boolean;
}) {
  return (
    <svg
      className={expanded ? 'windmodal-graphic' : 'windgraphic'}
      viewBox="-6 -6 132 132"
      aria-label="Wind from reported true direction"
    >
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
      {runwayPairs.length > 1 ? (
        <RunwayDiagramOverlay
          pairs={runwayPairs}
          activePairIndex={activePairIndex}
          favoredRwy={favoredRwy !== null ? String(favoredRwy) : null}
          expanded={expanded}
        />
      ) : (
        hasRunways && rwy0 !== undefined && rwy1 !== undefined && (
          <SingleRunwayDiagram
            rwy0={rwy0}
            rwy1={rwy1}
            rotationDeg={rwyRotation}
            favoredRwy={favoredRwy}
          />
        )
      )}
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
  );
}

function RunwayWindCard({
  card,
  headingTrue,
  showDetails = false,
}: {
  card: RunwayCardModel;
  headingTrue?: number;
  showDetails?: boolean;
}) {
  const isFavored = Boolean(card.favored || card.preferred);
  const crossText = fmtKtRange(card.crosswindKt, card.gustCrosswindKt);
  const headText = fmtKtRange(card.headwindKt, card.gustHeadwindKt);
  const hasCross = (card.crosswindKt ?? 0) > 0 || (card.gustCrosswindKt ?? 0) > 0;
  return (
    <div className="windcard">
      <div className="rwy-head">
        <b>
          {card.label}
          {card.lengthFt ? (
            <span className="rwy-len"> · {card.lengthFt.toLocaleString()}&apos;</span>
          ) : null}
          {showDetails && num(headingTrue) ? (
            <span className="rwy-len"> · {String(Math.round(headingTrue) || 360).padStart(3, '0')}°T</span>
          ) : null}
        </b>
        {isFavored && (
          <span className="rwy-badge">{card.preferred ? 'Preferred' : 'Best Wind'}</span>
        )}
      </div>
      {card.statusOnly ? (
        <div className="rwy-status">{card.statusOnly}</div>
      ) : (
        <div className="rwy-metrics">
          <span
            className="rwy-metric rwy-cross"
            style={{
              color: windReadoutColor(
                Math.max(card.crosswindKt ?? 0, card.gustCrosswindKt ?? 0)
              ),
            }}
          >
            {hasCross && (
              <RunwayArrow dir={card.crosswindFromRight ? 'left' : 'right'} />
            )}
            <span>
              {crossText}
              {showDetails ? card.crosswindSide ?? '' : ''}
            </span>
          </span>
          <span className={`rwy-metric ${card.tailwind ? 'rwy-tail' : 'rwy-headwind'}`}>
            <RunwayArrow dir={card.tailwind ? 'up' : 'down'} />
            <span>{headText}</span>
          </span>
        </div>
      )}
      {showDetails && card.gustText && <small className="windmodal-gust">{card.gustText}</small>}
    </div>
  );
}

export function TopMetricsGrid({
  metar,
  reports: _reports,
  nowMs,
  activeAirport = HOME_AIRPORT,
}: TopMetricsGridProps) {
  const [windZoomOpen, setWindZoomOpen] = useState(false);

  // Close the zoomed diagram if the active airport changes or the user presses Escape
  useEffect(() => {
    setWindZoomOpen(false);
  }, [activeAirport.id]);

  useEffect(() => {
    if (!windZoomOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWindZoomOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [windZoomOpen]);

  const clouds = parseClouds(metar);
  const { layers, ceiling, clear, status } = clouds;
  const wxTile = resolveWeatherTile(metar, clouds, nowMs);

  const visSub = metar
    ? metar.visib != null
      ? ''
      : 'Visibility unavailable'
    : 'Observation unavailable';

  const rh = relativeHumidity(metar);
  const tempSecondary = metar ? toFahrenheitLabel(metar.temp) : undefined;
  const dewpSecondary = metar ? toFahrenheitLabel(metar.dewp) : undefined;

  const tempLines = metar
    ? num(metar.temp)
      ? ''
      : 'Temperature unavailable'
    : 'Observation unavailable';

  const dewpLines = metar
    ? num(metar.dewp)
      ? [
          num(metar.temp) ? `Spread ${Math.round(metar.temp - metar.dewp)}°C` : '',
          rh !== null ? `Rel. humidity ${rh}%` : '',
        ]
      : 'Dewpoint unavailable'
    : 'Observation unavailable';

  const alt = num(metar?.altim) ? metar.altim * 0.02953 : null;
  const altSub = metar
    ? alt === null
      ? 'Altimeter unavailable'
      : 'inHg'
    : 'Observation unavailable';

  const da = densityAltitude(metar, activeAirport.elevFt ?? null);
  const daSub = metar
    ? num(da)
      ? 'MSL'
      : num(activeAirport.elevFt)
        ? 'Density alt unavailable'
        : 'Field elev unavailable'
    : 'Observation unavailable';

  const windReadout = formatWindReadout(metar);
  const runwayPairs = activeAirport.runwayPairs ?? [];
  const selectedPair = runwayPairs.length > 0 ? selectActiveRunwayPair(runwayPairs, metar) : null;
  const fallbackRunways = activeAirport.runways ?? [];
  const activeEnds = selectedPair ? selectedPair.ends : fallbackRunways;
  const hasRunways = activeEnds.length >= 2;
  const { cards, calmOrVariable } = computeRunwayCards(metar, activeEnds);
  const favoredRwy = cards.find((c) => c.favored || c.preferred)?.rwy ?? null;
  const rwyCard = cards.find((c) => c.rwy === favoredRwy) ?? cards[0];
  const maxCross =
    rwyCard && num(rwyCard.crosswindKt)
      ? Math.max(rwyCard.crosswindKt, rwyCard.gustCrosswindKt ?? 0)
      : metar?.wspd === 0
        ? 0
        : null;
  const windSeverity = classifyWindSeverity({
    crosswindKt: maxCross,
    wspd: metar?.wspd,
    wgst: metar?.wgst,
    isVariable: metar?.wdir === 'VRB',
  });
  const wc = windSeverityArrowColor(windSeverity);
  const readoutColor = windSeverityReadoutColor(windSeverity);
  const solarEvents = getSolarTimes(
    nowMs,
    0,
    activeAirport.lat,
    activeAirport.lon,
    activeAirport.timeZone
  );
  const rwy0 = activeEnds[0];
  const rwy1 = activeEnds[1];
  const rwyRotation = rwy0 ? (rwy0.headingTrue - 180) % 360 : 0;
  const preferredRwyNum = activeEnds.find((r) => r.preferredCalm)?.rwy;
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
            {metar?.icaoId && <span className="wind-tag">AT {metar.icaoId}</span>}
            <span className="wind-tag">TRUE</span>
          </div>
        </div>
        <div className="windlayout">
          <button
            type="button"
            className="windleft windzoom-btn"
            onClick={() => setWindZoomOpen(true)}
            title="Click to enlarge airport diagram & runway winds"
            aria-label={`Enlarge airport diagram and runway winds for ${activeAirport.id}`}
          >
            <WindCompassSvg
              runwayPairs={runwayPairs}
              activePairIndex={selectedPair?.pairIndex ?? 0}
              favoredRwy={selectedPair ? selectedPair.favoredRwy : favoredRwy}
              hasRunways={hasRunways}
              rwy0={rwy0?.rwy}
              rwy1={rwy1?.rwy}
              rwyRotation={rwyRotation}
              metar={metar}
              wc={wc}
            />
            <div className="windvalue" style={{ color: readoutColor }}>
              {windReadout}
            </div>
          </button>

          <div className="windcards">
            {hasRunways ? (
              <>
                {cards.map((card) => (
                  <RunwayWindCard key={card.rwy} card={card} />
                ))}
                {calmOrVariable && (
                  <small className="windnote">
                    {preferredRwyNum !== undefined ? (
                      <>
                        {preferredRwyNum} is preferred in calm winds.
                        <br />
                      </>
                    ) : null}
                    Check for traffic in the pattern.
                  </small>
                )}
              </>
            ) : (
              <div className="windcard windcard-empty">
                <div className="rwy-status">Runway data unavailable</div>
                <small className="windnote">
                  Showing wind from {metar?.icaoId ?? activeAirport.id} (true).
                </small>
              </div>
            )}
          </div>
        </div>
        {!metar && <small>No fresh wind observation</small>}
      </div>

      {windZoomOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="windmodal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={`${activeAirport.id} airport diagram and runway winds`}
            onClick={(e) => {
              if (e.target === e.currentTarget) setWindZoomOpen(false);
            }}
          >
            <div className="windmodal">
              <div className="windmodal-head">
                <div>
                  <h3>
                    {activeAirport.id} · {activeAirport.name}
                  </h3>
                  <div className="windmodal-meta">
                    {metar?.icaoId ? `Wind at ${metar.icaoId} (true)` : 'Wind observation unavailable'}
                    {num(activeAirport.elevFt) ? ` · ${activeAirport.elevFt.toLocaleString()}' MSL` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="tfr-modal-close"
                  aria-label="Close enlarged airport diagram"
                  onClick={() => setWindZoomOpen(false)}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              </div>
              <div className="windmodal-body">
                <div className="windmodal-left">
                  <WindCompassSvg
                    runwayPairs={runwayPairs}
                    activePairIndex={selectedPair?.pairIndex ?? 0}
                    favoredRwy={selectedPair ? selectedPair.favoredRwy : favoredRwy}
                    hasRunways={hasRunways}
                    rwy0={rwy0?.rwy}
                    rwy1={rwy1?.rwy}
                    rwyRotation={rwyRotation}
                    metar={metar}
                    wc={wc}
                    expanded
                  />
                  <div className="windmodal-value" style={{ color: readoutColor }}>
                    {windReadout}
                  </div>
                </div>
                <div className="windmodal-right">
                  {runwayPairs.length > 0 ? (
                    runwayPairs
                      .map((pair, idx) => ({ pair, idx }))
                      .sort((a, b) =>
                        a.idx === selectedPair?.pairIndex ? -1 : b.idx === selectedPair?.pairIndex ? 1 : a.idx - b.idx
                      )
                      .map(({ pair, idx }) => {
                        const isBestPair = idx === selectedPair?.pairIndex;
                        const pairEnds = [
                          {
                            rwy: pair.le,
                            headingTrue: pair.leHdg,
                            preferredCalm: pair.preferredCalm === pair.le,
                            lengthFt: pair.lengthFt,
                          },
                          {
                            rwy: pair.he,
                            headingTrue: pair.heHdg,
                            preferredCalm: pair.preferredCalm === pair.he,
                            lengthFt: pair.lengthFt,
                          },
                        ];
                        const pairRes = computeRunwayCards(metar, pairEnds);
                        return (
                          <div
                            key={`${pair.le}-${pair.he}-${idx}`}
                            className={`windmodal-pair${isBestPair ? ' active' : ''}`}
                          >
                            <div className="windmodal-pair-head">
                              <span>
                                RWY {pair.le}/{pair.he}
                                {pair.lengthFt ? ` · ${pair.lengthFt.toLocaleString()}'` : ''}
                              </span>
                              {isBestPair && runwayPairs.length > 1 && (
                                <span className="rwy-badge">Active Best</span>
                              )}
                            </div>
                            {pairRes.cards.map((card, cIdx) => (
                              <RunwayWindCard
                                key={`${pair.le}-${pair.he}-${card.rwy}`}
                                card={
                                  isBestPair
                                    ? card
                                    : { ...card, favored: false, preferred: false }
                                }
                                headingTrue={pairEnds[cIdx].headingTrue}
                                showDetails
                              />
                            ))}
                          </div>
                        );
                      })
                  ) : hasRunways ? (
                    <div className="windmodal-pair active">
                      {cards.map((card, cIdx) => (
                        <RunwayWindCard
                          key={card.rwy}
                          card={card}
                          headingTrue={activeEnds[cIdx]?.headingTrue}
                          showDetails
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="windmodal-pair">
                      <div className="rwy-status">Runway data unavailable</div>
                      <small className="windnote">
                        Showing wind from {metar?.icaoId ?? activeAirport.id} (true).
                      </small>
                    </div>
                  )}
                  {calmOrVariable && hasRunways && (
                    <small className="windnote">
                      {preferredRwyNum !== undefined
                        ? `${preferredRwyNum} is preferred in calm winds. `
                        : ''}
                      Check for traffic in the pattern.
                    </small>
                  )}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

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
