import { FIELD_LAT, FIELD_LON } from '~/config/station';
import { fresh, localTime, num, tzAbbr } from '~/lib/time';
import type { WeatherCache } from '~/types/weather';

export interface AdvisoryItem {
  kind: 'SIGMET' | 'G-AIRMET';
  detail: string;
}

export interface AdvisoriesResult {
  items: AdvisoryItem[];
  unknownFeeds: Array<'SIGMET' | 'G-AIRMET'>;
}

export interface ActiveSigmet {
  id: string;
  hazard: string;
  severity?: string;
  qualifier?: string;
  label: string;
  level?: string;
  validFromSec?: number;
  validToSec?: number;
  isConvective: boolean;
  rings: Array<Array<[number, number]>>;
}

function epochSeconds(x: unknown): number {
  if (typeof x === 'number') return x;
  if (typeof x === 'string') return Date.parse(x) / 1000;
  return NaN;
}

export function getAdvisories(data: WeatherCache, nowMs = Date.now()): AdvisoriesResult {
  const items: AdvisoryItem[] = [];
  const seen = new Set<string>();
  const unknown: Array<'sigmet' | 'airmet'> = [];
  const now = nowMs / 1000;
  const cosLat = Math.cos((FIELD_LAT * Math.PI) / 180);

  for (const k of ['sigmet', 'airmet'] as const) {
    const a = fresh(data, k, 900, nowMs);
    if (data[k]?.error) unknown.push(k);
    if (!a || a.type !== 'FeatureCollection' || !Array.isArray(a.features)) {
      unknown.push(k);
      continue;
    }

    for (const f of a.features) {
      const r = f.properties || {};
      const g = f.geometry;
      const polys =
        g?.type === 'Polygon'
          ? [g.coordinates as number[][][]]
          : g?.type === 'MultiPolygon'
            ? (g.coordinates as number[][][][])
            : null;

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

      let near = false;
      for (const poly of polys) {
        const ring = poly?.[0];
        if (
          !Array.isArray(ring) ||
          ring.length < 3 ||
          !ring.every((p) => Array.isArray(p) && num(p[0]) && num(p[1]))
        ) {
          unknown.push(k);
          continue;
        }

        const pts = ring.map((p) => [(p[0] - FIELD_LON) * 60 * cosLat, (p[1] - FIELD_LAT) * 60]);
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
        if (inside || dist <= 50) near = true;
      }
      if (!near) continue;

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

  const unknownFeeds = [...new Set(unknown)].map((k) => (k === 'airmet' ? 'G-AIRMET' : 'SIGMET'));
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
    const levelParts = [r.base ?? r.minFt, r.top ?? r.maxFt].filter(
      (x) => x != null && String(x).trim() !== ''
    );
    const level = levelParts.length ? levelParts.join('–') : undefined;
    const isConvective = /CONV|TS|THUNDER/i.test(hazard);

    const firstPt = rings[0][0];
    const id = `${label}|${level ?? ''}|${firstPt[0].toFixed(3)},${firstPt[1].toFixed(3)}|${num(start) ? start : ''}`;
    if (seen.has(id)) continue;
    seen.add(id);

    result.push({
      id,
      hazard,
      severity: typeof r.severity === 'string' ? r.severity : undefined,
      qualifier: typeof r.qualifier === 'string' ? r.qualifier : undefined,
      label,
      level,
      validFromSec: num(start) ? start : undefined,
      validToSec: num(end) ? end : undefined,
      isConvective,
      rings,
    });
  }

  return result;
}
