import {
  ALOFT_DISPLAY_ALTITUDES,
  ALOFT_PRESSURE_LEVELS,
  FIELD_ELEV_FT,
  PRIMARY_METAR_PRIORITY,
  RUNWAY_ENDS,
  type AirportRunwayEnd,
  type AirportRunwayPair,
} from '~/config/station';
import { isSolarNight } from '~/lib/solar';
import { getTafConditionsAt, parseTafTimeline } from '~/lib/tafParser';
import { fmt, fresh, localTime, num, tzAbbr } from '~/lib/time';
import {
  classifyWeatherVisual,
  decodeWeather,
  isSeriousWxToken,
  parseWxToken,
  type WeatherIconKind,
} from '~/lib/wxDecode';
import type { CloudLayer, FlightCategory, MetarObservation, WeatherCache } from '~/types/weather';

const CEILING_COVERS = ['BKN', 'OVC', 'OVX', 'VV'] as const;
const CLEAR_COVERS = ['CLR', 'SKC', 'NSC', 'NCD', 'CAVOK'] as const;
const CEILING_LIMITS = [500, 1000, 3000] as const;
const VISIBILITY_LIMITS = [1, 3, 5] as const;
const CAT_SEVERITY_ORDER = ['vfr', 'mvfr', 'ifr', 'lifr'] as const;

export type FlightCategoryClass = (typeof CAT_SEVERITY_ORDER)[number];

const CLASS_TO_CATEGORY: Record<FlightCategoryClass, FlightCategory> = {
  vfr: 'VFR',
  mvfr: 'MVFR',
  ifr: 'IFR',
  lifr: 'LIFR',
};

function classifyByLimits(
  value: number | null | undefined,
  limits: readonly [number, number, number]
): FlightCategoryClass | '' {
  if (!num(value)) return '';
  if (value < limits[0]) return 'lifr';
  if (value < limits[1]) return 'ifr';
  if (value <= limits[2]) return 'mvfr';
  return 'vfr';
}

function worstCategoryClass(...classes: Array<FlightCategoryClass | ''>): FlightCategoryClass | '' {
  let bestIdx = -1;
  for (const c of classes) {
    if (!c) continue;
    const idx = CAT_SEVERITY_ORDER.indexOf(c);
    if (idx > bestIdx) bestIdx = idx;
  }
  return bestIdx >= 0 ? CAT_SEVERITY_ORDER[bestIdx] : '';
}

export interface ParsedClouds {
  layers: CloudLayer[];
  ceiling: CloudLayer | null;
  clear: string | null;
  status: string;
}

export function parseClouds(m: MetarObservation | null | undefined): ParsedClouds {
  if (!m) return { layers: [], ceiling: null, clear: null, status: 'Observation unavailable' };

  let layers: CloudLayer[] = (m.clouds || [])
    .filter((x): x is { cover: string; base: number; type?: string | null } => Boolean(x.cover) && num(x.base))
    .map((x) => ({ cover: x.cover, base: x.base, type: x.type || '' }));

  const raw = (m.rawOb || '').split(/\bRMK\b/)[0] || '';
  if (!layers.length && raw) {
    layers = [...raw.matchAll(/\b(FEW|SCT|BKN|OVC|OVX|VV)(\d{3})(CB|TCU)?\b/g)].map((match) => ({
      cover: match[1],
      base: Number(match[2]) * 100,
      type: match[3] || '',
    }));
  }

  layers.sort((a, b) => a.base - b.base);
  const ceiling = layers.find((x) => (CEILING_COVERS as readonly string[]).includes(x.cover)) || null;
  if (layers.length) {
    return { layers, ceiling, clear: null, status: ceiling ? '' : 'No ceiling' };
  }

  const clearCloud = (m.clouds || []).find(
    (x) => x.cover && (CLEAR_COVERS as readonly string[]).includes(x.cover)
  )?.cover;
  const clearRaw = raw.match(/\b(CLR|SKC|NSC|NCD|CAVOK)\b/)?.[1];
  const clear = clearCloud || clearRaw || null;
  if (clear) {
    return { layers: [], ceiling: null, clear, status: 'No ceiling' };
  }

  return { layers: [], ceiling: null, clear: null, status: 'Clouds unavailable' };
}

export interface WeatherTileModel {
  codeTag: string;
  label: string;
  icon: WeatherIconKind;
  serious: boolean;
}

const SKY_COVER_RANK: Record<string, number> = {
  FEW: 1,
  SCT: 2,
  BKN: 3,
  OVC: 4,
  VV: 4,
  OVX: 4,
};

const SKY_VISUALS: ReadonlyArray<{
  day: { icon: WeatherIconKind; label: string };
  night: { icon: WeatherIconKind; label: string };
}> = [
  { day: { icon: 'clear-day', label: 'Sunny' }, night: { icon: 'clear-night', label: 'Clear' } },
  {
    day: { icon: 'mostly-sunny-day', label: 'Mostly sunny' },
    night: { icon: 'mostly-clear-night', label: 'Mostly clear' },
  },
  {
    day: { icon: 'partly-day', label: 'Partly sunny' },
    night: { icon: 'partly-night', label: 'Partly cloudy' },
  },
  {
    day: { icon: 'mostly-cloudy-day', label: 'Mostly cloudy' },
    night: { icon: 'mostly-cloudy-night', label: 'Mostly cloudy' },
  },
  { day: { icon: 'overcast', label: 'Overcast' }, night: { icon: 'overcast', label: 'Overcast' } },
];

export function resolveWeatherTile(
  metar: MetarObservation | null | undefined,
  clouds: ParsedClouds,
  nowMs = Date.now()
): WeatherTileModel | null {
  if (!metar) return null;

  const wxRaw = typeof metar.wxString === 'string' ? metar.wxString.trim() : '';
  if (wxRaw && wxRaw.toUpperCase() !== 'NSW') {
    const visual = classifyWeatherVisual(wxRaw);
    return {
      codeTag: wxRaw,
      label: decodeWeather(wxRaw) || wxRaw,
      icon: visual.icon,
      serious: visual.serious,
    };
  }

  const maxRank = clouds.layers.reduce((max, layer) => Math.max(max, SKY_COVER_RANK[layer.cover] || 0), 0);
  const night = isSolarNight(nowMs);
  const codeTag = wxRaw.toUpperCase() === 'NSW' ? 'NSW' : 'NO WX';

  if (maxRank === 0 && !clouds.clear) {
    return {
      codeTag,
      label: 'No weather',
      icon: 'generic',
      serious: false,
    };
  }

  const spec = SKY_VISUALS[maxRank][night ? 'night' : 'day'];
  return {
    codeTag,
    label: spec.label,
    icon: spec.icon,
    serious: false,
  };
}

export function flightCat(m: MetarObservation | null | undefined): FlightCategory {
  if (!m) return 'Unknown';
  if (m.fltCat === 'VFR' || m.fltCat === 'MVFR' || m.fltCat === 'IFR' || m.fltCat === 'LIFR') {
    return m.fltCat;
  }

  const v = typeof m.visib === 'string' ? parseFloat(m.visib) : m.visib;
  const { ceiling, clear, layers } = parseClouds(m);
  const vc = classifyByLimits(v, VISIBILITY_LIMITS);
  const cc = ceiling ? classifyByLimits(ceiling.base, CEILING_LIMITS) : clear || layers.length ? 'vfr' : '';

  if (!vc || !cc) return 'Unknown';
  const worst = worstCategoryClass(vc, cc) as FlightCategoryClass;
  return CLASS_TO_CATEGORY[worst];
}

export function trend(m: MetarObservation | null | undefined, reports: MetarObservation[]): string {
  if (!m || !num(m.altim)) return '';
  const r = reports
    .filter(
      (x) =>
        x.icaoId === m.icaoId &&
        num(x.altim) &&
        m.obsTime - x.obsTime >= 9000 &&
        m.obsTime - x.obsTime <= 12960
    )
    .sort((a, b) => Math.abs(m.obsTime - a.obsTime - 10800) - Math.abs(m.obsTime - b.obsTime - 10800))[0];

  if (!r || !num(r.altim)) return ' • Trend unavailable';
  const d = (m.altim - r.altim) * 0.02953;
  if (Math.abs(d) < 0.005) return ' • Steady (3h)';
  const arrow = d >= 0.02 ? '↑' : d <= -0.02 ? '↓' : '→';
  return ` • ${arrow} ${d >= 0 ? '+' : ''}${d.toFixed(2)} in 3h`;
}

function saturationVaporPressure(tempC: number): number {
  return 6.1121 * Math.pow(10, (7.5 * tempC) / (237.3 + tempC));
}

export function densityAltitude(
  m: MetarObservation | null | undefined,
  elevFt: number | null = FIELD_ELEV_FT
): number | null {
  if (
    !num(elevFt) ||
    !num(m?.altim) ||
    !num(m?.temp) ||
    m.altim < 850 ||
    m.altim > 1100 ||
    m.temp < -80 ||
    m.temp > 60
  ) {
    return null;
  }
  const pressureAlt = elevFt + 145442.16 * (1 - Math.pow(m.altim / 1013.25, 0.190263));
  const stationPress = 1013.25 * Math.pow(1 - pressureAlt / 145442.16, 5.25588);
  let vaporPress = 0;
  if (num(m.dewp) && m.dewp >= -80 && m.dewp <= 60) {
    vaporPress = saturationVaporPressure(Math.min(m.dewp, m.temp));
  }
  const virtualTempK = (m.temp + 273.15) / (1 - (vaporPress / stationPress) * 0.378);
  const densityAlt = 145442.16 * (1 - Math.pow(stationPress / 1013.25 / (virtualTempK / 288.15), 0.234969));
  return Math.round(densityAlt);
}

/** Estimate relative humidity (%) from temperature and dewpoint using the Magnus-Tetens formula. */
export function relativeHumidity(m: MetarObservation | null | undefined): number | null {
  if (!num(m?.temp) || !num(m?.dewp) || m.temp < -80 || m.temp > 60 || m.dewp < -80 || m.dewp > 60) {
    return null;
  }
  const dewp = Math.min(m.dewp, m.temp);
  const rh = (saturationVaporPressure(dewp) / saturationVaporPressure(m.temp)) * 100;
  return Math.max(0, Math.min(100, Math.round(rh)));
}

/** Estimate lifted condensation altitude (ft MSL) from temp/dewpoint spread at 2.5°C/1,000 ft. */
export function condensationAltitude(m: MetarObservation | null | undefined): number | null {
  if (!num(m?.temp) || !num(m?.dewp) || m.temp < -80 || m.temp > 60 || m.dewp < -80 || m.dewp > 60) {
    return null;
  }
  const spread = Math.max(0, m.temp - m.dewp);
  if (spread === 0) return FIELD_ELEV_FT;
  return Math.round((FIELD_ELEV_FT + (spread / 2.5) * 1000) / 100) * 100;
}

/** Estimate freezing altitude (ft MSL) from surface temperature at 2°C/1,000 ft. */
export function freezingAltitude(m: MetarObservation | null | undefined): number | null {
  if (!num(m?.temp) || m.temp < -80 || m.temp > 60) {
    return null;
  }
  if (m.temp <= 0) return FIELD_ELEV_FT;
  return Math.round((FIELD_ELEV_FT + (m.temp / 2) * 1000) / 100) * 100;
}

function windSeverityColor(
  n: number | null | undefined,
  palette: { missing: string; low: string; mid: string; high: string },
): string {
  if (!num(n)) return palette.missing;
  return n <= 10 ? palette.low : n < 20 ? palette.mid : palette.high;
}

export type WindSeverity = 'missing' | 'low' | 'mid' | 'high';

export function classifyWindSeverity(params: {
  crosswindKt: number | null | undefined;
  wspd?: number | null;
  wgst?: number | null;
  isVariable?: boolean;
}): WindSeverity {
  const { crosswindKt, wspd, wgst, isVariable } = params;
  const hasTotal = num(wspd);
  const totalMax = hasTotal ? Math.max(wspd, num(wgst) ? wgst : 0) : null;
  const gustSpread = hasTotal && num(wgst) ? Math.max(0, wgst - wspd) : 0;
  const effectiveCross = num(crosswindKt) ? crosswindKt : isVariable ? totalMax : null;

  if (effectiveCross === null && totalMax === null) return 'missing';

  if (
    (effectiveCross !== null && effectiveCross >= 20) ||
    gustSpread >= 15 ||
    (totalMax !== null && totalMax > 30)
  ) {
    return 'high';
  }

  if ((effectiveCross !== null && effectiveCross > 10) || gustSpread >= 10) {
    return 'mid';
  }

  return 'low';
}

const WIND_ARROW_COLORS: Record<WindSeverity, string> = {
  missing: '#aab5bf',
  low: '#00c853',
  mid: '#ffd740',
  high: '#ff4545',
};

const WIND_READOUT_COLORS: Record<WindSeverity, string> = {
  missing: '#aab5bf',
  low: '#eef4f9',
  mid: '#ffd740',
  high: '#ff5555',
};

export function windSeverityArrowColor(severity: WindSeverity): string {
  return WIND_ARROW_COLORS[severity];
}

export function windSeverityReadoutColor(severity: WindSeverity): string {
  return WIND_READOUT_COLORS[severity];
}

export function windColor(n: number | null | undefined): string {
  return windSeverityColor(n, {
    missing: '#aab5bf',
    low: '#00c853',
    mid: '#ffd740',
    high: '#ff4545',
  });
}

export function crosswindColor(n: number | null | undefined): string {
  return windSeverityColor(n, {
    missing: '#8da8bf',
    low: '#a9c2d8',
    mid: '#ffd740',
    high: '#ff4545',
  });
}

export function windReadoutColor(n: number | null | undefined): string {
  return windSeverityColor(n, {
    missing: '#aab5bf',
    low: '#eef4f9',
    mid: '#ffd740',
    high: '#ff5555',
  });
}

function latestFreshStationReport(
  reports: readonly MetarObservation[],
  icaoId: string,
  nowSec: number
): MetarObservation | undefined {
  return reports
    .filter((x) => x.icaoId === icaoId && num(x.obsTime) && nowSec - x.obsTime >= -300 && nowSec - x.obsTime <= 5400)
    .sort((a, b) => b.obsTime - a.obsTime)[0];
}

export function selectPrimaryMetar(
  data: WeatherCache,
  nowMs = Date.now()
): { metar: MetarObservation | null; reports: MetarObservation[] } {
  const now = nowMs / 1000;
  const reports = fresh(data, 'metar', 10800, nowMs) || [];

  for (const id of PRIMARY_METAR_PRIORITY) {
    const r = latestFreshStationReport(reports, id, now);
    if (r) return { metar: r, reports };
  }
  return { metar: null, reports };
}

export function formatWindReadout(m: MetarObservation | null | undefined): string {
  if (m?.wspd === 0) return 'Calm';
  if (num(m?.wdir) && num(m?.wspd)) {
    return `${String(m.wdir || 360).padStart(3, '0')}° ${m.wspd}${num(m.wgst) ? 'G' + m.wgst : ''} kt`;
  }
  if (m?.wdir === 'VRB') {
    return `VRB ${m.wspd ?? '—'}${num(m.wgst) ? 'G' + m.wgst : ''} kt`;
  }
  return '—';
}

export interface RunwayCardModel {
  rwy: number | string;
  label: string;
  lengthFt?: number;
  preferred?: boolean;
  favored?: boolean;
  statusOnly?: 'CALM' | 'VARIABLE' | 'UNAVAILABLE';
  headwindKt?: number;
  tailwind?: boolean;
  crosswindKt?: number;
  crosswindSide?: string;
  crosswindColor?: string;
  crosswindFromRight?: boolean;
  gustHeadwindKt?: number;
  gustCrosswindKt?: number;
  gustText?: string;
}

export function runwayPairsToEnds(pairs: readonly AirportRunwayPair[]): AirportRunwayEnd[] {
  const ends: AirportRunwayEnd[] = [];
  for (const p of pairs) {
    ends.push({
      rwy: p.le,
      headingTrue: p.leHdg,
      preferredCalm: p.preferredCalm === p.le,
      lengthFt: p.lengthFt,
    });
    ends.push({
      rwy: p.he,
      headingTrue: p.heHdg,
      preferredCalm: p.preferredCalm === p.he,
      lengthFt: p.lengthFt,
    });
  }
  return ends;
}

export interface SelectedRunwayPair {
  pair: AirportRunwayPair;
  pairIndex: number;
  favoredRwy: string | null;
  preferredRwy: string | null;
  ends: [AirportRunwayEnd, AirportRunwayEnd];
}

/**
 * Selects the single best-wind runway pair for an airport:
 * - Active wind: highest headwind component, tie-breaking by lowest crosswind then longest runway.
 * - Calm / variable / missing wind: `preferredCalm` if defined, else longest runway.
 */
export function selectActiveRunwayPair(
  pairs: readonly AirportRunwayPair[],
  m: MetarObservation | null | undefined
): SelectedRunwayPair | null {
  if (!pairs.length) return null;

  const pairToSelected = (idx: number, favoredRwy: string | null): SelectedRunwayPair => {
    const pair = pairs[idx];
    return {
      pair,
      pairIndex: idx,
      favoredRwy,
      preferredRwy: pair.preferredCalm ?? null,
      ends: [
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
      ],
    };
  };

  const hasWind = m?.wspd !== 0 && m?.wdir !== 'VRB' && num(m?.wdir) && num(m?.wspd);
  if (!hasWind) {
    const prefIdx = pairs.findIndex((p) => Boolean(p.preferredCalm));
    if (prefIdx >= 0) return pairToSelected(prefIdx, null);
    let longestIdx = 0;
    for (let i = 1; i < pairs.length; i++) {
      if ((pairs[i].lengthFt ?? 0) > (pairs[longestIdx].lengthFt ?? 0)) {
        longestIdx = i;
      }
    }
    return pairToSelected(longestIdx, null);
  }

  let bestIdx = 0;
  let bestRwy = pairs[0].le;
  let bestHw = -Infinity;
  let bestXw = Infinity;
  let bestLen = -1;

  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    const len = p.lengthFt ?? 0;
    for (const end of [
      { rwy: p.le, hdg: p.leHdg },
      { rwy: p.he, hdg: p.heHdg },
    ]) {
      const a = (((m!.wdir as number) - end.hdg) * Math.PI) / 180;
      const hw = Math.round((m!.wspd as number) * Math.cos(a));
      const xw = Math.round((m!.wspd as number) * Math.abs(Math.sin(a)));
      if (
        hw > bestHw ||
        (hw === bestHw && xw < bestXw) ||
        (hw === bestHw && xw === bestXw && len > bestLen)
      ) {
        bestIdx = i;
        bestRwy = end.rwy;
        bestHw = hw;
        bestXw = xw;
        bestLen = len;
      }
    }
  }

  return pairToSelected(bestIdx, bestHw >= 2 ? bestRwy : null);
}

export function computeRunwayCards(
  m: MetarObservation | null | undefined,
  runways: readonly AirportRunwayEnd[] = RUNWAY_ENDS
): {
  cards: RunwayCardModel[];
  calmOrVariable: boolean;
} {
  const calm = m?.wspd === 0;
  const vrb = !calm && m?.wdir === 'VRB';
  const calmOrVariable = calm || vrb;

  const cards: RunwayCardModel[] = runways.map(({ rwy, headingTrue, preferredCalm, lengthFt }) => {
    const label = `RWY ${rwy}`;
    if (calmOrVariable) {
      return {
        rwy,
        label,
        ...(lengthFt ? { lengthFt } : {}),
        preferred: preferredCalm,
        statusOnly: calm ? 'CALM' : 'VARIABLE',
      };
    }
    if (!num(m?.wdir) || !num(m?.wspd)) {
      return { rwy, label, ...(lengthFt ? { lengthFt } : {}), statusOnly: 'UNAVAILABLE' };
    }

    const a = ((m.wdir - headingTrue) * Math.PI) / 180;
    const hc = Math.cos(a);
    const xc = Math.sin(a);
    const H = Math.round(m.wspd * Math.abs(hc));
    const X = Math.round(m.wspd * Math.abs(xc));
    const hasGust = num(m.wgst);
    const side = xc > 0 ? 'from right' : 'from left';
    const tailwind = hc < 0;
    const gustHead = hasGust ? Math.round((m.wgst as number) * Math.abs(hc)) : undefined;
    const gustCross = hasGust ? Math.round((m.wgst as number) * Math.abs(xc)) : undefined;
    const maxCross = Math.max(X, gustCross ?? 0);

    return {
      rwy,
      label,
      ...(lengthFt ? { lengthFt } : {}),
      favored: H >= 2 && !tailwind,
      headwindKt: H,
      tailwind,
      crosswindKt: X,
      crosswindSide: X ? ` · ${side}` : '',
      crosswindColor: crosswindColor(maxCross),
      crosswindFromRight: xc > 0,
      gustHeadwindKt: gustHead,
      gustCrosswindKt: gustCross,
      gustText: hasGust
        ? `Gust: ${gustHead} ${tailwind ? 'tail' : 'head'} / ${gustCross} cross kt`
        : undefined,
    };
  });

  return { cards, calmOrVariable };
}

export const FORECAST_LOAD_HOURS = 7;
export const FORECAST_DISPLAY_HOURS = 6;

export function nextWholeHourMs(nowMs = Date.now()): number {
  return (Math.floor(nowMs / 3600000) + 1) * 3600000;
}

export interface ForecastCell {
  text: string;
  className?: string;
}

export interface ForecastRow {
  label: string;
  cells: ForecastCell[];
}

export interface ForecastColumn {
  timestampMs: number;
  zoneAbbr: string;
  cells: ForecastCell[];
  usedTafFallback?: boolean;
}

export function forecastBestRunway(
  windDirTrue: number | null | undefined,
  windKt: number | null | undefined,
  runways: readonly AirportRunwayEnd[] = RUNWAY_ENDS
): string {
  if (!runways.length) return '—';
  if (windKt === 0) return 'Calm';
  if (!num(windKt) || !num(windDirTrue)) return '—';

  let bestRwy: string | null = null;
  let bestHw = -Infinity;
  let bestXw = Infinity;
  let bestLen = -1;

  for (const r of runways) {
    const a = ((windDirTrue - r.headingTrue) * Math.PI) / 180;
    const hw = Math.round(windKt * Math.cos(a));
    const xw = Math.round(windKt * Math.abs(Math.sin(a)));
    const len = r.lengthFt ?? 0;
    if (
      hw > bestHw ||
      (hw === bestHw && xw < bestXw) ||
      (hw === bestHw && xw === bestXw && len > bestLen)
    ) {
      bestRwy = String(r.rwy);
      bestHw = hw;
      bestXw = xw;
      bestLen = len;
    }
  }
  return bestHw >= 2 && bestRwy ? bestRwy : 'Neither';
}

export function loadForecastColumns(
  data: WeatherCache,
  nowMs = Date.now(),
  hours = FORECAST_LOAD_HOURS,
  anchorMs = nowMs,
  runways: readonly AirportRunwayEnd[] = RUNWAY_ENDS,
  timeZone?: string,
  tafFallbackText?: string | null
): ForecastColumn[] | null {
  const gridObj = fresh(data, 'grid', 3600, nowMs);
  const g = gridObj?.properties;
  if (!g) return null;
  const zone = timeZone || gridObj?.timeZone || undefined;
  const tafTimeline = tafFallbackText ? parseTafTimeline(tafFallbackText, anchorMs) : null;

  const props = g;
  function at(k: keyof NonNullable<typeof props>, t: number): number | null {
    const a = props[k]?.values || [];
    for (const x of a) {
      const [start, d] = x.validTime.split('/');
      if (!start || !d) continue;
      const m = d.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/);
      if (!m) continue;
      const b = Date.parse(start);
      const e = b + (Number(m[1] || 0) * 24 * 60 + Number(m[2] || 0) * 60 + Number(m[3] || 0)) * 60000;
      if (t >= b && t < e) return x.value;
    }
    return null;
  }

  const baseHour = nextWholeHourMs(anchorMs);

  return Array.from({ length: hours }, (_, i) => {
    const t = baseHour + i * 3600000;
    const c = at('ceilingHeight', t);
    const v = at('visibility', t);
    const w = at('windSpeed', t);
    const dir = at('windDirection', t);
    const gust = at('windGust', t);
    const th = at('probabilityOfThunder', t);
    const pop = at('probabilityOfPrecipitation', t);
    const temp = at('temperature', t);

    const tafAt =
      tafTimeline && (!num(c) || !num(v)) ? getTafConditionsAt(tafTimeline, t) : null;

    let noCeiling = num(c) && c < 0;
    let cf = num(c) && c >= 0 ? c / 0.3048 : null;
    let vs = num(v) ? v / 1609.344 : null;
    let vsLabel: string | undefined;
    let usedTafFallback = false;

    if (!num(c) && tafAt && tafAt.ceilingFt !== null) {
      usedTafFallback = true;
      if (tafAt.ceilingFt < 0) {
        noCeiling = true;
        cf = null;
      } else {
        noCeiling = false;
        cf = tafAt.ceilingFt;
      }
    }
    if (!num(v) && tafAt && tafAt.visSm !== null) {
      usedTafFallback = true;
      vs = tafAt.visSm;
      vsLabel = tafAt.visLabel;
    }

    const windKt = num(w) ? Math.round(w * 0.539957) : null;
    const gustKt = num(gust) ? Math.round(gust * 0.539957) : null;
    const showGust = windKt !== null && gustKt !== null && gustKt - windKt >= 5;
    const windDir = num(dir) ? String(Math.round(dir) || 360).padStart(3, '0') + '°' : '—';
    const windSpeed = windKt !== null ? `${windKt}${showGust ? 'G' + gustKt : ''}` : '—';

    const cc = noCeiling ? 'vfr' : classifyByLimits(cf, CEILING_LIMITS);
    const vc = classifyByLimits(vs, VISIBILITY_LIMITS);
    const fc = cc && vc ? worstCategoryClass(cc, vc) : '';

    return {
      timestampMs: t,
      zoneAbbr: tzAbbr(t, zone),
      ...(usedTafFallback ? { usedTafFallback: true } : {}),
      cells: [
        { text: localTime(t, zone) },
        { text: fc ? fc.toUpperCase() : '—', className: fc },
        {
          text: noCeiling ? 'None' : num(cf) ? `${Math.round(cf / 100) * 100} ft` : '—',
          className: cc,
        },
        { text: vsLabel ?? (num(vs) ? vs.toFixed(1) : '—'), className: vc },
        { text: windDir },
        { text: windSpeed },
        { text: forecastBestRunway(num(dir) ? dir : null, windKt, runways) },
        { text: fmt(pop, '%'), className: num(pop) && pop >= 40 ? 'precip' : '' },
        { text: fmt(th, '%'), className: num(th) && th >= 20 ? 'thunder' : '' },
        { text: fmt(temp, '°C') },
      ],
    };
  });
}

export function forecastRowsFromColumns(
  columns: ForecastColumn[] | null,
  startHourMs: number,
  displayHours = FORECAST_DISPLAY_HOURS,
  showBestRunway = true
): ForecastRow[] | null {
  if (!columns || !columns.length) return null;
  const startIdx = columns.findIndex((col) => col.timestampMs >= startHourMs);
  if (startIdx < 0) return null;
  const visible = columns.slice(startIdx, startIdx + displayHours);
  if (visible.length < displayHours) return null;

  const zoneLabel = [...new Set(visible.map((col) => col.zoneAbbr))].join('/');
  const rowSpecs: Array<{ label: string; cellIdx: number }> = [
    { label: zoneLabel, cellIdx: 0 },
    { label: 'Category', cellIdx: 1 },
    { label: 'Ceiling AGL', cellIdx: 2 },
    { label: 'Visibility SM', cellIdx: 3 },
    { label: 'Wind dir (true)', cellIdx: 4 },
    { label: 'Wind speed (kt)', cellIdx: 5 },
    ...(showBestRunway ? [{ label: 'Best runway', cellIdx: 6 }] : []),
    { label: 'Precip %', cellIdx: 7 },
    { label: 'Thunder %', cellIdx: 8 },
    { label: 'Temp °C', cellIdx: 9 },
  ];

  return rowSpecs.map(({ label, cellIdx }) => ({
    label,
    cells: visible.map((col) => col.cells[cellIdx]),
  }));
}

export function buildForecastModel(
  data: WeatherCache,
  nowMs = Date.now(),
  displayAnchorMs = nowMs
): ForecastRow[] | null {
  const startHourMs = nextWholeHourMs(displayAnchorMs);
  const loaded = loadForecastColumns(data, nowMs, FORECAST_LOAD_HOURS, nowMs);
  const rows = forecastRowsFromColumns(loaded, startHourMs, FORECAST_DISPLAY_HOURS);
  if (rows) return rows;

  const fallback = loadForecastColumns(data, nowMs, FORECAST_DISPLAY_HOURS, displayAnchorMs);
  return forecastRowsFromColumns(fallback, startHourMs, FORECAST_DISPLAY_HOURS);
}

export interface AloftRow {
  altitudeFt: number;
  dirDeg: number | null;
  speedKt: number | null;
  tempC: number | null;
}

export function computeAloftRows(data: WeatherCache, nowMs = Date.now()): AloftRow[] | null {
  const h = fresh(data, 'aloft', 3600, nowMs)?.hourly;
  if (!h || !Array.isArray(h.time) || !h.time.length) return null;

  const i = h.time.reduce(
    (best, x, j) =>
      Math.abs(Date.parse(x + 'Z') - nowMs) < Math.abs(Date.parse(h.time[best] + 'Z') - nowMs) ? j : best,
    0
  );

  const points = ALOFT_PRESSURE_LEVELS.map((p) => {
    const get = (k: string) => (h[`${k}_${p}hPa`] as Array<number | null> | undefined)?.[i];
    const z = get('geopotential_height');
    const s = get('wind_speed');
    const d = get('wind_direction');
    const t = get('temperature');
    return num(z) && num(s) && num(d) && num(t)
      ? {
          z: z * 3.28084,
          u: s * Math.sin((d * Math.PI) / 180),
          v: s * Math.cos((d * Math.PI) / 180),
          t,
        }
      : null;
  })
    .filter((x): x is { z: number; u: number; v: number; t: number } => x !== null)
    .sort((x, y) => x.z - y.z);

  return ALOFT_DISPLAY_ALTITUDES.map((z) => {
    const j = points.findIndex((x) => x.z >= z);
    if (j < 1) {
      return { altitudeFt: z, dirDeg: null, speedKt: null, tempC: null };
    }
    const l = points[j - 1];
    const r = points[j];
    const q = (z - l.z) / (r.z - l.z);
    const mix = (k: 'u' | 'v' | 't') => l[k] + q * (r[k] - l[k]);
    const u = mix('u');
    const v = mix('v');
    const d = Math.round((((Math.atan2(u, v) * 180) / Math.PI + 360) % 360) / 10) * 10 || 360;
    return {
      altitudeFt: z,
      dirDeg: d,
      speedKt: Math.round(Math.hypot(u, v)),
      tempC: Math.round(mix('t')),
    };
  });
}

export type ReportHighlightClass = FlightCategoryClass | 'wx-alert';

export interface ReportSegment {
  text: string;
  className?: ReportHighlightClass;
}

const REPORT_VISIBILITY_RE =
  /(?:^|\s)((?:[1-9]\d*\s+\d+\/\d+|(?:P|M)?(?:\d+\/\d+|\d+(?:\.\d+)?))SM|CAVOK)(?=\s|$)/g;
const REPORT_SKY_RE =
  /(?:^|\s)((?:(FEW|SCT|BKN|OVC|OVX|VV)(\d{3}|\/{3})(?:CB|TCU|\/{3})?)|SKC|CLR|NSC|NCD)(?=\s|$)/g;
const REPORT_WS_TOKEN_RE = /^WS\d{3}\/(?:VRB|\d{3})\d{2,3}(?:G\d{2,3})?(?:KT|MPS)$/i;
const REPORT_WS_PHRASE_RE = /\bWS\s+(?:ALL\s+RWY|R(?:WY)?\s*\d{2}[LRC]?)(?=\s|$)/gi;

function parseReportVisibilitySm(token: string): number | null {
  if (token === 'CAVOK') return 10;
  if (!token.endsWith('SM')) return null;

  const body = token.slice(0, -2);
  const prefix = body[0] === 'P' || body[0] === 'M' ? body[0] : '';
  const rest = prefix ? body.slice(1) : body;

  let value: number | null = null;
  const mixed = rest.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) {
    const den = Number(mixed[3]);
    value = den > 0 ? Number(mixed[1]) + Number(mixed[2]) / den : null;
  } else {
    const frac = rest.match(/^(\d+)\/(\d+)$/);
    if (frac) {
      const den = Number(frac[2]);
      value = den > 0 ? Number(frac[1]) / den : null;
    } else if (/^\d+(?:\.\d+)?$/.test(rest)) {
      value = Number(rest);
    }
  }

  if (!num(value)) return null;
  if (prefix === 'P') return value + 1e-6;
  if (prefix === 'M') return Math.max(0, value - 1e-6);
  return value;
}

interface TextSpan {
  start: number;
  end: number;
  className?: ReportHighlightClass;
}

function collectCategorySpans(scan: string): TextSpan[] {
  const spans: TextSpan[] = [];
  let visClass: FlightCategoryClass | '' = '';
  let hasCavok = false;

  for (const match of scan.matchAll(REPORT_VISIBILITY_RE)) {
    const token = match[1];
    if (token === 'CAVOK') hasCavok = true;
    const visSm = parseReportVisibilitySm(token);
    const cls = classifyByLimits(visSm, VISIBILITY_LIMITS);
    if (!cls) continue;
    visClass = worstCategoryClass(visClass, cls);
    const start = (match.index ?? 0) + (match[0].length - token.length);
    spans.push({ start, end: start + token.length });
  }

  let hasSky = hasCavok;
  let lowestCeilingFt: number | null = null;
  let hasUnknownSky = false;

  for (const match of scan.matchAll(REPORT_SKY_RE)) {
    const token = match[1];
    const cover = match[2];
    const heightDigits = match[3];
    const start = (match.index ?? 0) + (match[0].length - token.length);
    spans.push({ start, end: start + token.length });

    if (cover && (CEILING_COVERS as readonly string[]).includes(cover)) {
      if (heightDigits === '///') {
        hasUnknownSky = true;
      } else {
        hasSky = true;
        const baseFt = Number(heightDigits) * 100;
        if (lowestCeilingFt === null || baseFt < lowestCeilingFt) {
          lowestCeilingFt = baseFt;
        }
      }
    } else {
      hasSky = true;
    }
  }

  const skyClass: FlightCategoryClass | '' =
    lowestCeilingFt !== null
      ? classifyByLimits(lowestCeilingFt, CEILING_LIMITS)
      : hasSky && !hasUnknownSky
        ? 'vfr'
        : '';

  const lineClass = worstCategoryClass(visClass, skyClass);
  if (!lineClass || !spans.length) return [];

  spans.sort((a, b) => a.start - b.start);
  const merged: TextSpan[] = [];
  for (const span of spans) {
    const prev = merged[merged.length - 1];
    if (prev && span.start >= prev.end && /^\s+$/.test(scan.slice(prev.end, span.start))) {
      prev.end = span.end;
    } else if (!prev || span.start >= prev.end) {
      merged.push({ ...span, className: lineClass });
    }
  }
  return merged;
}

function collectAlertSpans(scan: string): TextSpan[] {
  const alerts: TextSpan[] = [];
  let wxRun: { start: number; end: number; hasSerious: boolean } | null = null;

  const flushWxRun = () => {
    if (wxRun?.hasSerious) {
      alerts.push({ start: wxRun.start, end: wxRun.end, className: 'wx-alert' });
    }
    wxRun = null;
  };

  for (const match of scan.matchAll(/\S+/g)) {
    const token = match[0];
    const start = match.index ?? 0;
    const end = start + token.length;

    if (parseWxToken(token)) {
      const serious = isSeriousWxToken(token);
      if (wxRun) {
        wxRun.end = end;
        wxRun.hasSerious ||= serious;
      } else {
        wxRun = { start, end, hasSerious: serious };
      }
      continue;
    }

    flushWxRun();
    if (REPORT_WS_TOKEN_RE.test(token)) {
      alerts.push({ start, end, className: 'wx-alert' });
    }
  }
  flushWxRun();

  for (const match of scan.matchAll(REPORT_WS_PHRASE_RE)) {
    const start = match.index ?? 0;
    alerts.push({ start, end: start + match[0].length, className: 'wx-alert' });
  }

  return alerts;
}

function parseReportLine(line: string): ReportSegment[] {
  if (!line) return [{ text: '' }];

  const rmkIdx = line.search(/(?:^|\s)RMK(?=\s|$)/);
  const scan = rmkIdx === -1 ? line : line.slice(0, rmkIdx);
  const spans = [...collectCategorySpans(scan), ...collectAlertSpans(scan)];
  if (!spans.length) return [{ text: line }];

  spans.sort((a, b) => a.start - b.start || (a.className === 'wx-alert' ? -1 : 1));

  const segments: ReportSegment[] = [];
  let cursor = 0;

  for (const span of spans) {
    if (span.start < cursor) continue;
    if (span.start > cursor) {
      segments.push({ text: line.slice(cursor, span.start) });
    }
    segments.push({ text: line.slice(span.start, span.end), className: span.className });
    cursor = span.end;
  }

  if (cursor < line.length) {
    segments.push({ text: line.slice(cursor) });
  }

  return segments;
}

/**
 * Restores standard indented line breaks before TAF change groups (`FM`, `BECMG`, `TEMPO`, `PROBxx`)
 * when given a single-line raw TAF (e.g. from AWC's `tafs.cache.xml`). Leaves METARs and already
 * formatted multi-line TAFs intact, and keeps `PROBxx TEMPO` together on one line.
 */
export function formatTafLines(report: string): string {
  const trimmed = report.trim();
  if (!/^TAF\b/i.test(trimmed)) return report;
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/(?<!\bPROB\d{2})(?<=\S)[ \t]+(?=(?:FM\d{6}|BECMG|TEMPO|PROB\d{2})\b)/g, '\n  ');
}

/** Parse each METAR/TAF line, coloring vis/sky flight categories and alerting on serious weather and wind shear. */
export function parseReportLines(report: string): ReportSegment[][] {
  return formatTafLines(report).split(/\r?\n/).map(parseReportLine);
}
