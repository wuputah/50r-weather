import { FIELD_LAT, FIELD_LON } from '~/config/station';
import { fresh, localTime, num, tzAbbr } from '~/lib/time';
import type { WeatherCache } from '~/types/weather';

export interface AdvisoryItem {
  kind: 'SIGMET' | 'G-AIRMET' | 'TFR';
  detail: string;
}

export interface AdvisoriesResult {
  items: AdvisoryItem[];
  unknownFeeds: Array<'SIGMET' | 'G-AIRMET' | 'TFR'>;
}

export interface ActiveSigmet {
  id: string;
  hazard: string;
  seriesId?: string;
  office?: string;
  severity?: string;
  qualifier?: string;
  label: string;
  level?: string;
  movement?: string;
  rawText?: string;
  validFromSec?: number;
  validToSec?: number;
  isConvective: boolean;
  rings: Array<Array<[number, number]>>;
}

export interface ActiveTfr {
  id: string;
  notamId: string;
  legal?: string;
  title?: string;
  state?: string;
  facility?: string;
  localName?: string;
  issued?: string;
  effective?: string;
  expires?: string;
  lowerAlt?: string;
  upperAlt?: string;
  radiusNm?: number;
  rings: Array<Array<[number, number]>>;
}

function epochSeconds(x: unknown): number {
  if (typeof x === 'number') return x;
  if (typeof x === 'string') return Date.parse(x) / 1000;
  return NaN;
}

function extractPolygons(g: { type?: string; coordinates?: unknown } | null | undefined): number[][][][] | null {
  if (g?.type === 'Polygon') return [g.coordinates as number[][][]];
  if (g?.type === 'MultiPolygon') return g.coordinates as number[][][][];
  return null;
}

function extractRings(polys: number[][][][]): { rings: Array<Array<[number, number]>>; hasInvalid: boolean } {
  const rings: Array<Array<[number, number]>> = [];
  let hasInvalid = false;
  for (const poly of polys) {
    const ring = poly?.[0];
    if (
      Array.isArray(ring) &&
      ring.length >= 3 &&
      ring.every((p) => Array.isArray(p) && num(p[0]) && num(p[1]))
    ) {
      rings.push(ring.map((p) => [p[0], p[1]] as [number, number]));
    } else {
      hasInvalid = true;
    }
  }
  return { rings, hasInvalid };
}

function isRingsNearField(
  rings: Array<Array<[number, number]>>,
  cosLat: number,
  radiusNm = 50,
  center: { lat: number; lon: number } = { lat: FIELD_LAT, lon: FIELD_LON }
): boolean {
  for (const ring of rings) {
    const pts = ring.map((p) => [(p[0] - center.lon) * 60 * cosLat, (p[1] - center.lat) * 60]);
    let inside = false;
    let dist = Infinity;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [x, y] = pts[i];
      const [u, v] = pts[j];
      if ((y > 0) !== (v > 0) && 0 < ((u - x) * -y) / (v - y) + x) inside = !inside;
      const dx = u - x;
      const dy = v - y;
      const q = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
      dist = Math.min(dist, Math.hypot(x + q * dx, y + q * dy));
    }
    if (inside || dist <= radiusNm) return true;
  }
  return false;
}

function parseTfrNotamId(id: unknown, notamKey: unknown): string {
  if (typeof notamKey === 'string' && notamKey.trim()) {
    return notamKey.trim().split('-')[0];
  }
  if (typeof id === 'string' && id.trim()) {
    return id.trim().replace(/^V_TFR_LOC\./, '');
  }
  return 'TFR';
}

export function getAdvisories(
  data: WeatherCache,
  nowMs = Date.now(),
  center: { lat: number; lon: number } = { lat: FIELD_LAT, lon: FIELD_LON }
): AdvisoriesResult {
  const items: AdvisoryItem[] = [];
  const seen = new Set<string>();
  const unknown: Array<'sigmet' | 'airmet' | 'tfr'> = [];
  const now = nowMs / 1000;
  const cosLat = Math.cos((center.lat * Math.PI) / 180);

  for (const k of ['sigmet', 'airmet', 'tfr'] as const) {
    const a = fresh(data, k, 900, nowMs);
    if (data[k]?.error) unknown.push(k);
    if (!a || a.type !== 'FeatureCollection' || !Array.isArray(a.features)) {
      unknown.push(k);
      continue;
    }

    for (const f of a.features) {
      const r = f.properties || {};
      const g = f.geometry;
      const polys = extractPolygons(g);

      if (!polys) {
        if (
          k === 'airmet' &&
          /FZL|FREEZ/i.test(String(r.hazard ?? r.type ?? '')) &&
          (g?.type === 'LineString' || g?.type === 'MultiLineString')
        ) {
          continue;
        }
        unknown.push(k);
        continue;
      }

      const { rings, hasInvalid } = extractRings(polys);
      if (hasInvalid) unknown.push(k);
      if (!rings.length || !isRingsNearField(rings, cosLat, 50, center)) continue;

      if (k === 'tfr') {
        const notamId = parseTfrNotamId(f.id, r.NOTAM_KEY);
        const legal = typeof r.LEGAL === 'string' && r.LEGAL.trim() ? r.LEGAL.trim() : undefined;
        const title = typeof r.TITLE === 'string' && r.TITLE.trim() ? r.TITLE.trim() : undefined;
        const detail = [notamId, legal, title].filter(Boolean).join(' · ') || 'Temporary Flight Restriction';
        const key = `TFR · ${detail}`;
        if (!seen.has(key)) {
          seen.add(key);
          items.push({ kind: 'TFR', detail });
        }
        continue;
      }

      const start = epochSeconds(r.validTimeFrom ?? r.validTime ?? r.forecastTime);
      const end = epochSeconds(r.validTimeTo);
      if (k === 'sigmet' && num(end) && end < now) continue;
      if (k === 'sigmet' && num(start) && start > now) continue;
      if (k === 'airmet' && num(start) && Math.abs(now - start) > 5400) continue;
      if (!num(start)) {
        unknown.push(k);
        continue;
      }

      const label = [r.hazard ?? r.airSigmetType ?? r.type, r.severity, r.qualifier]
        .filter((x): x is string => typeof x === 'string')
        .join(' ');
      const level = [r.base ?? r.minFt, r.top ?? r.maxFt].filter((x) => x != null).join('–');
      const kind: AdvisoryItem['kind'] = k === 'airmet' ? 'G-AIRMET' : 'SIGMET';
      const detail =
        (label.replace(/\bICE MOD\b/i, 'Moderate icing').replace(/\bTURB MOD\b/i, 'Moderate turbulence') ||
          'Advisory') +
        (level ? ` · Levels ${level}` : '') +
        ` · ${localTime(start * 1000)} ${tzAbbr(start * 1000)}`;
      const key = `${kind} · ${detail}`;
      if (!seen.has(key)) {
        seen.add(key);
        items.push({ kind, detail });
      }
    }
  }

  const feedLabel: Record<'sigmet' | 'airmet' | 'tfr', 'SIGMET' | 'G-AIRMET' | 'TFR'> = {
    sigmet: 'SIGMET',
    airmet: 'G-AIRMET',
    tfr: 'TFR',
  };
  const unknownFeeds = [...new Set(unknown)].map((k) => feedLabel[k]);
  return { items, unknownFeeds };
}

function formatAdvisoryLabel(
  hazard?: string,
  airSigmetType?: string,
  type?: string,
  severity?: string,
  qualifier?: string
): string {
  const raw = [hazard ?? airSigmetType ?? type, severity, qualifier]
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .join(' ');
  return raw
    .replace(/\bICE MOD\b/i, 'Moderate icing')
    .replace(/\bTURB MOD\b/i, 'Moderate turbulence');
}

export function getActiveSigmets(data: WeatherCache, nowMs = Date.now()): ActiveSigmet[] {
  const fc = fresh(data, 'sigmet', 900, nowMs);
  if (!fc || fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) {
    return [];
  }

  const now = nowMs / 1000;
  const result: ActiveSigmet[] = [];
  const seen = new Set<string>();

  for (const f of fc.features) {
    const r = f.properties || {};
    if (typeof r.airSigmetType === 'string' && /OUTLOOK/i.test(r.airSigmetType)) {
      continue;
    }

    const start = epochSeconds(r.validTimeFrom ?? r.validTime ?? r.forecastTime);
    const end = epochSeconds(r.validTimeTo);
    if (num(end) && end < now) continue;
    if (num(start) && start > now) continue;

    const g = f.geometry;
    const polys =
      g?.type === 'Polygon'
        ? [g.coordinates as number[][][]]
        : g?.type === 'MultiPolygon'
          ? (g.coordinates as number[][][][])
          : null;
    if (!polys) continue;

    const rings: Array<Array<[number, number]>> = [];
    for (const poly of polys) {
      const ring = poly?.[0];
      if (
        Array.isArray(ring) &&
        ring.length >= 3 &&
        ring.every((p) => Array.isArray(p) && num(p[0]) && num(p[1]))
      ) {
        rings.push(ring.map((p) => [p[0], p[1]] as [number, number]));
      }
    }
    if (!rings.length) continue;

    const hazard =
      typeof r.hazard === 'string' && r.hazard.trim()
        ? r.hazard.trim()
        : typeof r.airSigmetType === 'string' && r.airSigmetType.trim()
          ? r.airSigmetType.trim()
          : typeof r.type === 'string' && r.type.trim()
            ? r.type.trim()
            : 'SIGMET';
    const label = formatAdvisoryLabel(
      r.hazard,
      r.airSigmetType,
      r.type,
      r.severity,
      r.qualifier
    ) || 'SIGMET';
    const formatSigmetAlt = (ft: unknown): string | null => {
      if (ft == null || String(ft).trim() === '') return null;
      const val = Number(ft);
      if (!Number.isFinite(val)) return String(ft).trim();
      if (val >= 18_000) return `FL${Math.round(val / 100)}`;
      if (val === 0) return 'SFC';
      return `${Math.round(val).toLocaleString()}'`;
    };
    const lowRaw = r.base ?? r.minFt ?? r.altitudeLow1 ?? r.altitudeLow2;
    const hiRaw = r.top ?? r.maxFt ?? r.altitudeHi1 ?? r.altitudeHi2;
    const lowText = formatSigmetAlt(lowRaw);
    const hiText = formatSigmetAlt(hiRaw);
    const level =
      lowText && hiText
        ? `${lowText}–${hiText}`
        : hiText
          ? `Tops ${hiText}`
          : lowText
            ? `From ${lowText}`
            : undefined;

    const movement =
      num(r.movementSpd) && r.movementSpd === 0
        ? 'Stationary'
        : num(r.movementDir) && num(r.movementSpd)
          ? `From ${String(Math.round(r.movementDir)).padStart(3, '0')}° at ${Math.round(r.movementSpd)} kt`
          : undefined;
    const seriesId =
      typeof r.seriesId === 'string' && r.seriesId.trim() ? r.seriesId.trim() : undefined;
    const office =
      typeof r.icaoId === 'string' && r.icaoId.trim() ? r.icaoId.trim() : undefined;
    const rawText =
      typeof r.rawAirSigmet === 'string' && r.rawAirSigmet.trim()
        ? r.rawAirSigmet.replace(/\r\n/g, '\n').trim()
        : undefined;
    const isConvective = /CONV|TS|THUNDER/i.test(hazard);

    const firstPt = rings[0][0];
    const id = `${seriesId ?? label}|${level ?? ''}|${firstPt[0].toFixed(3)},${firstPt[1].toFixed(3)}|${num(start) ? start : ''}`;
    if (seen.has(id)) continue;
    seen.add(id);

    result.push({
      id,
      hazard,
      seriesId,
      office,
      severity: typeof r.severity === 'string' ? r.severity : undefined,
      qualifier: typeof r.qualifier === 'string' ? r.qualifier : undefined,
      label,
      level,
      movement,
      rawText,
      validFromSec: num(start) ? start : undefined,
      validToSec: num(end) ? end : undefined,
      isConvective,
      rings,
    });
  }

  return result;
}

export function getActiveTfrs(data: WeatherCache, nowMs = Date.now()): ActiveTfr[] {
  const fc = fresh(data, 'tfr', 900, nowMs);
  if (!fc || fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) {
    return [];
  }

  const result: ActiveTfr[] = [];
  const seen = new Set<string>();

  for (const f of fc.features) {
    const r = f.properties || {};
    const polys = extractPolygons(f.geometry);
    if (!polys) continue;

    const { rings } = extractRings(polys);
    if (!rings.length) continue;

    const notamId = parseTfrNotamId(f.id, r.NOTAM_KEY);
    const legal = typeof r.LEGAL === 'string' && r.LEGAL.trim() ? r.LEGAL.trim() : undefined;
    const title = typeof r.TITLE === 'string' && r.TITLE.trim() ? r.TITLE.trim() : undefined;
    const state = typeof r.STATE === 'string' && r.STATE.trim() ? r.STATE.trim() : undefined;
    const facility =
      typeof r.CNS_LOCATION_ID === 'string' && r.CNS_LOCATION_ID.trim()
        ? r.CNS_LOCATION_ID.trim()
        : undefined;
    const localName =
      typeof r.localName === 'string' && r.localName.trim() ? r.localName.trim() : undefined;
    const issued = typeof r.issued === 'string' && r.issued.trim() ? r.issued.trim() : undefined;
    const effective =
      typeof r.effective === 'string' && r.effective.trim() ? r.effective.trim() : undefined;
    const expires =
      typeof r.expires === 'string' && r.expires.trim() ? r.expires.trim() : undefined;
    const lowerAlt =
      typeof r.lowerAlt === 'string' && r.lowerAlt.trim() ? r.lowerAlt.trim() : undefined;
    const upperAlt =
      typeof r.upperAlt === 'string' && r.upperAlt.trim() ? r.upperAlt.trim() : undefined;
    const radiusNm = num(r.radiusNm) && r.radiusNm > 0 ? r.radiusNm : undefined;

    const firstPt = rings[0][0];
    const id = `${notamId}|${firstPt[0].toFixed(3)},${firstPt[1].toFixed(3)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    result.push({
      id,
      notamId,
      legal,
      title,
      state,
      facility,
      localName,
      issued,
      effective,
      expires,
      lowerAlt,
      upperAlt,
      radiusNm,
      rings,
    });
  }

  return result;
}
