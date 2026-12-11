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
