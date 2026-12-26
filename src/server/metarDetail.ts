import type { MetarObservation } from '~/types/weather';

export const AWC_METAR_API_URL = 'https://aviationweather.gov/api/data/metar';
export const AWC_TAF_API_URL = 'https://aviationweather.gov/api/data/taf';
const VALID_ICAO_RE = /^[A-Z0-9]{4}$/;
const VRB_WIND_RE = /\bVRB\d{2,3}(?:G\d{2,3})?(?:KT|MPS)\b/;

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isValidIcaoId(raw: string | null | undefined): raw is string {
  if (typeof raw !== 'string') return false;
  return VALID_ICAO_RE.test(raw.trim().toUpperCase());
}

export function awcMetarJsonUrl(icaoId: string, hours = 3): string {
  const clean = icaoId.trim().toUpperCase();
  return `${AWC_METAR_API_URL}?ids=${encodeURIComponent(clean)}&format=json&hours=${hours}`;
}

export function awcTafUrl(icaoId: string): string {
  const clean = icaoId.trim().toUpperCase();
  return `${AWC_TAF_API_URL}?ids=${encodeURIComponent(clean)}`;
}

function calcDistanceNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function awcTafBboxUrl(lat: number, lon: number, radiusNm = 150): string {
  const latPad = radiusNm / 60;
  const minLat = Math.max(-90, lat - latPad);
  const maxLat = Math.min(90, lat + latPad);
  const maxLatRad = (Math.max(Math.abs(minLat), Math.abs(maxLat)) * Math.PI) / 180;
  const lonPad = radiusNm / (60 * Math.max(0.1, Math.cos(maxLatRad)));
  const minLon = Math.max(-180, lon - lonPad);
  const maxLon = Math.min(180, lon + lonPad);
  const bbox = [minLat, minLon, maxLat, maxLon].map((n) => n.toFixed(4)).join(',');
  return `${AWC_TAF_API_URL}?bbox=${bbox}&format=json`;
}

export interface NearestTafResult {
  icaoId: string;
  text: string;
  distanceNm: number;
}

export function selectNearestAwcTaf(
  payload: unknown,
  lat: number,
  lon: number,
  maxRadiusNm = 150
): NearestTafResult | null {
  if (!Array.isArray(payload)) return null;

  let best: NearestTafResult | null = null;
  let bestIssueMs = -Infinity;

  for (const item of payload) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const icaoId = typeof rec.icaoId === 'string' ? rec.icaoId.trim().toUpperCase() : '';
    const rawTaf = typeof rec.rawTAF === 'string' ? rec.rawTAF.replace(/\r\n/g, '\n').trim() : '';
    if (!VALID_ICAO_RE.test(icaoId) || !rawTaf) continue;
    if (!isFiniteNum(rec.lat) || !isFiniteNum(rec.lon)) continue;

    const dist = calcDistanceNm(lat, lon, rec.lat, rec.lon);
    if (dist > maxRadiusNm) continue;

    const issueMs =
      typeof rec.issueTime === 'string'
        ? Date.parse(rec.issueTime)
        : isFiniteNum(rec.issueTime)
          ? rec.issueTime > 1e12
            ? rec.issueTime
            : rec.issueTime * 1000
          : -Infinity;

    if (
      !best ||
      dist < best.distanceNm - 1e-6 ||
      (Math.abs(dist - best.distanceNm) <= 1e-6 && issueMs > bestIssueMs)
    ) {
      best = { icaoId, text: rawTaf, distanceNm: Math.round(dist * 10) / 10 };
      bestIssueMs = Number.isFinite(issueMs) ? issueMs : -Infinity;
    }
  }

  return best;
}

export function normalizeAwcMetarJson(payload: unknown): MetarObservation[] {
  if (!Array.isArray(payload)) return [];

  const byKey = new Map<string, MetarObservation>();
  for (const item of payload) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const icaoId = typeof rec.icaoId === 'string' ? rec.icaoId.trim().toUpperCase() : '';
    if (!VALID_ICAO_RE.test(icaoId) || !isFiniteNum(rec.obsTime)) continue;

    const obsTime = rec.obsTime > 1e12 ? Math.floor(rec.obsTime / 1000) : Math.floor(rec.obsTime);
    const rawOb = typeof rec.rawOb === 'string' ? rec.rawOb.trim() : '';
    const wspd = isFiniteNum(rec.wspd) ? rec.wspd : null;
    const wdir: number | 'VRB' | null =
      typeof rec.wdir === 'string' && rec.wdir.trim().toUpperCase() === 'VRB'
        ? 'VRB'
        : isFiniteNum(rec.wdir)
          ? rec.wdir === 0 && (wspd ?? 0) > 0 && VRB_WIND_RE.test(rawOb)
            ? 'VRB'
            : rec.wdir
          : null;
    const altim = isFiniteNum(rec.altim) ? Math.round(rec.altim * 10) / 10 : null;
    const visib: number | string | null =
      typeof rec.visib === 'number' && Number.isFinite(rec.visib)
        ? rec.visib
        : typeof rec.visib === 'string' && rec.visib.trim()
          ? rec.visib.trim()
          : null;
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined;
    const wxString =
      typeof rec.wxString === 'string' && rec.wxString.trim() ? rec.wxString.trim() : null;
    const fltCat =
      typeof rec.fltCat === 'string' &&
      rec.fltCat.trim() &&
      rec.fltCat.trim().toLowerCase() !== 'null'
        ? rec.fltCat.trim()
        : null;

    const clouds: Array<{ cover: string; base: number | null }> = [];
    if (Array.isArray(rec.clouds)) {
      for (const layer of rec.clouds) {
        if (!layer || typeof layer !== 'object') continue;
        const l = layer as Record<string, unknown>;
        const cover = typeof l.cover === 'string' ? l.cover.trim().toUpperCase() : '';
        if (!cover) continue;
        const base = isFiniteNum(l.base) ? l.base : null;
        clouds.push({ cover, base });
      }
    }

    const key = `${icaoId}:${obsTime}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        icaoId,
        obsTime,
        lat: isFiniteNum(rec.lat) ? rec.lat : null,
        lon: isFiniteNum(rec.lon) ? rec.lon : null,
        ...(name ? { name } : {}),
        temp: isFiniteNum(rec.temp) ? rec.temp : null,
        dewp: isFiniteNum(rec.dewp) ? rec.dewp : null,
        altim,
        wdir,
        wspd,
        wgst: isFiniteNum(rec.wgst) ? rec.wgst : null,
        visib,
        wxString,
        clouds,
        fltCat,
        rawOb: rawOb || null,
      });
    }
  }

  return Array.from(byKey.values()).sort((a, b) => b.obsTime - a.obsTime);
}
