export const FIELD_LAT = 29.8503;
export const FIELD_LON = -97.6724;
export const RADAR_METAR_RADIUS_NM = 150;
export const PRIMARY_METAR_IDS = ['KHYI', 'KAUS', 'KBAZ'] as const;
export const PRIMARY_METAR_SET = new Set<string>(PRIMARY_METAR_IDS);

const METAR_BBOX_MARGIN_NM = RADAR_METAR_RADIUS_NM + 5;
const METAR_LAT_PAD = METAR_BBOX_MARGIN_NM / 60;
const METAR_MAX_LAT_RAD =
  (Math.max(Math.abs(FIELD_LAT - METAR_LAT_PAD), Math.abs(FIELD_LAT + METAR_LAT_PAD)) * Math.PI) /
  180;
const METAR_LON_PAD = METAR_BBOX_MARGIN_NM / (60 * Math.max(0.1, Math.cos(METAR_MAX_LAT_RAD)));

export const METAR_MIN_LAT = FIELD_LAT - METAR_LAT_PAD;
export const METAR_MAX_LAT = FIELD_LAT + METAR_LAT_PAD;
export const METAR_MIN_LON = FIELD_LON - METAR_LON_PAD;
export const METAR_MAX_LON = FIELD_LON + METAR_LON_PAD;

export const CONUS_MIN_LAT = 24;
export const CONUS_MAX_LAT = 50;
export const CONUS_MIN_LON = -125;
export const CONUS_MAX_LON = -66;

export const METAR_STATION_INFO_BBOX = [
  METAR_MIN_LAT.toFixed(4),
  METAR_MIN_LON.toFixed(4),
  METAR_MAX_LAT.toFixed(4),
  METAR_MAX_LON.toFixed(4),
].join(',');

export const AWC_METAR_CSV_URL = 'https://aviationweather.gov/data/cache/metars.cache.csv';
export const AWC_STATION_INFO_URL = 'https://aviationweather.gov/data/cache/stations.cache.json';
export const AWC_METAR_API_URL = 'https://aviationweather.gov/api/data/metar';
export const AWC_TAF_API_URL = 'https://aviationweather.gov/api/data/taf';
export const AWC_TAF_XML_URL = 'https://aviationweather.gov/data/cache/tafs.cache.xml';
export const MIN_CONUS_TAF_STATIONS = 200;
const US_TAF_MIN_LAT = 18;
const US_TAF_MAX_LAT = 72;
const US_TAF_MIN_LON = -172;
const US_TAF_MAX_LON = -64;

export interface TafCacheEntry {
  icaoId: string;
  lat: number;
  lon: number;
  issueTime: number;
  text: string;
}

function extractXmlTag(block: string, tag: string): string {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const start = block.indexOf(open);
  if (start === -1) return '';
  const valStart = start + open.length;
  const end = block.indexOf(close, valStart);
  if (end === -1) return '';
  let raw = block.slice(valStart, end).trim();
  if (raw.startsWith('<![CDATA[') && raw.endsWith(']]>')) {
    raw = raw.slice(9, -3).trim();
  } else if (raw.includes('&')) {
    raw = raw
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }
  return raw;
}

/**
 * Fast-scans AWC's global `tafs.cache.xml` (~2.7k TAFs, ~300 KB gzipped) in a single pass
 * using indexOf (no DOM parser / regex backtracking), keeping US/North America TAFs (AK, HI, CONUS).
 */
export function parseTafCacheXml(xmlText: string): TafCacheEntry[] {
  if (!xmlText || (!xmlText.includes('<TAF>') && !xmlText.includes('<data '))) {
    throw new Error('Invalid TAF cache XML');
  }

  const byIcao = new Map<string, TafCacheEntry>();
  let pos = 0;

  while (true) {
    const start = xmlText.indexOf('<TAF>', pos);
    if (start === -1) break;
    const end = xmlText.indexOf('</TAF>', start + 5);
    if (end === -1) break;

    const block = xmlText.slice(start + 5, end);
    pos = end + 6;

    const icaoId = extractXmlTag(block, 'station_id').toUpperCase();
    if (!VALID_ICAO_RE.test(icaoId)) continue;

    const lat = Number(extractXmlTag(block, 'latitude'));
    const lon = Number(extractXmlTag(block, 'longitude'));
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < US_TAF_MIN_LAT ||
      lat > US_TAF_MAX_LAT ||
      lon < US_TAF_MIN_LON ||
      lon > US_TAF_MAX_LON
    ) {
      continue;
    }

    const text = extractXmlTag(block, 'raw_text').replace(/\r\n/g, '\n').trim();
    if (!text) continue;

    const issueMs = Date.parse(extractXmlTag(block, 'issue_time'));
    const issueTime = Number.isFinite(issueMs) ? Math.floor(issueMs / 1000) : 0;

    const prev = byIcao.get(icaoId);
    if (!prev || issueTime > prev.issueTime) {
      byIcao.set(icaoId, {
        icaoId,
        lat: Math.round(lat * 10000) / 10000,
        lon: Math.round(lon * 10000) / 10000,
        issueTime,
        text,
      });
    }
  }

  return Array.from(byIcao.values());
}

export function validateTafCacheEntries(
  entries: readonly TafCacheEntry[],
  prevCount = 0
): void {
  if (entries.length < MIN_CONUS_TAF_STATIONS) {
    throw new Error(
      `TAF cache sanity check failed: got ${entries.length} stations (min ${MIN_CONUS_TAF_STATIONS})`
    );
  }
  if (prevCount >= MIN_CONUS_TAF_STATIONS) {
    const minFromPrev = Math.floor(prevCount * MIN_METAR_RATIO_OF_PREV);
    if (entries.length < minFromPrev) {
      throw new Error(
        `TAF cache sanity check failed: station count dropped from ${prevCount} to ${entries.length} (min ${minFromPrev})`
      );
    }
  }
}
const VALID_ICAO_RE = /^[A-Z0-9]{4}$/;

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
    if (!isNum(rec.lat) || !isNum(rec.lon)) continue;

    const dist = distanceNm(lat, lon, rec.lat, rec.lon);
    if (dist > maxRadiusNm) continue;

    const issueMs =
      typeof rec.issueTime === 'string'
        ? Date.parse(rec.issueTime)
        : isNum(rec.issueTime)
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

export function normalizeAwcMetarJson(payload: unknown): MetarObs[] {
  if (!Array.isArray(payload)) return [];

  const byKey = new Map<string, MetarObs>();
  for (const item of payload) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const icaoId = typeof rec.icaoId === 'string' ? rec.icaoId.trim().toUpperCase() : '';
    if (!VALID_ICAO_RE.test(icaoId) || !isNum(rec.obsTime)) continue;

    const obsTime = rec.obsTime > 1e12 ? Math.floor(rec.obsTime / 1000) : Math.floor(rec.obsTime);
    const rawOb = typeof rec.rawOb === 'string' ? rec.rawOb.trim() : '';
    const wspd = isNum(rec.wspd) ? rec.wspd : null;
    const wdir: number | 'VRB' | null =
      typeof rec.wdir === 'string' && rec.wdir.trim().toUpperCase() === 'VRB'
        ? 'VRB'
        : isNum(rec.wdir)
          ? rec.wdir === 0 && (wspd ?? 0) > 0 && VRB_WIND_RE.test(rawOb)
            ? 'VRB'
            : rec.wdir
          : null;
    const altim = isNum(rec.altim) ? Math.round(rec.altim * 10) / 10 : null;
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
      typeof rec.fltCat === 'string' && rec.fltCat.trim() && rec.fltCat.trim().toLowerCase() !== 'null'
        ? rec.fltCat.trim()
        : null;

    const clouds: MetarCloudLayer[] = [];
    if (Array.isArray(rec.clouds)) {
      for (const layer of rec.clouds) {
        if (!layer || typeof layer !== 'object') continue;
        const l = layer as Record<string, unknown>;
        const cover = typeof l.cover === 'string' ? l.cover.trim().toUpperCase() : '';
        if (!cover) continue;
        const base = isNum(l.base) ? l.base : null;
        clouds.push({ cover, base });
      }
    }

    const key = `${icaoId}:${obsTime}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        icaoId,
        obsTime,
        lat: isNum(rec.lat) ? rec.lat : null,
        lon: isNum(rec.lon) ? rec.lon : null,
        ...(name ? { name } : {}),
        temp: isNum(rec.temp) ? rec.temp : null,
        dewp: isNum(rec.dewp) ? rec.dewp : null,
        altim,
        wdir,
        wspd,
        wgst: isNum(rec.wgst) ? rec.wgst : null,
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

export const MIN_METAR_STATIONS = 40;
export const MIN_CONUS_METAR_STATIONS = 1000;
export const MIN_METAR_RATIO_OF_PREV = 0.6;
const ALTIM_INHG_TO_HPA = 33.86389;
const VRB_WIND_RE = /\bVRB\d{2,3}(?:G\d{2,3})?(?:KT|MPS)\b/;

export type WeatherFeedKey = 'metar' | 'taf' | 'sigmet' | 'airmet' | 'tfr';
export const WEATHER_FEED_KEYS: readonly WeatherFeedKey[] = [
  'metar',
  'taf',
  'sigmet',
  'airmet',
  'tfr',
];

export interface MetarCloudLayer {
  cover: string;
  base: number | null;
}

export interface StationMeta {
  name?: string;
  priority?: number;
}

export interface MetarObs {
  icaoId: string;
  obsTime: number;
  lat: number | null;
  lon: number | null;
  name?: string | null;
  priority?: number | null;
  temp?: number | null;
  dewp?: number | null;
  altim?: number | null;
  wdir?: number | 'VRB' | null;
  wspd?: number | null;
  wgst?: number | null;
  visib?: number | string | null;
  wxString?: string | null;
  clouds?: MetarCloudLayer[];
  fltCat?: string | null;
  rawOb?: string | null;
}

export interface ParsedMetarCsv {
  local: MetarObs[];
  conus: MetarObs[];
}

export interface CacheEntry<T = unknown> {
  data?: T;
  fetched: number;
  error?: string;
}

export type WeatherSnapshotPayload = Partial<Record<WeatherFeedKey, CacheEntry>>;

export interface SnapshotMergeResult {
  snapshot: WeatherSnapshotPayload;
  allFailed: boolean;
  anySuccess: boolean;
  fallbacks: WeatherFeedKey[];
  shouldWrite: boolean;
}

export function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function distanceNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseOptionalNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseVisibility(raw: string | undefined): number | string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.endsWith('+')) return trimmed;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : trimmed;
}

function extractLeadingQuotedField(line: string): { value: string; restStart: number } {
  if (line.charCodeAt(0) !== 34) {
    const comma = line.indexOf(',');
    if (comma === -1) return { value: line, restStart: line.length };
    return { value: line.slice(0, comma), restStart: comma + 1 };
  }

  let i = 1;
  let value = '';
  let segStart = 1;
  while (i < line.length) {
    const q = line.indexOf('"', i);
    if (q === -1) {
      value += line.slice(segStart);
      return { value, restStart: line.length };
    }
    if (line.charCodeAt(q + 1) === 34) {
      value += line.slice(segStart, q + 1);
      i = q + 2;
      segStart = i;
      continue;
    }
    value += line.slice(segStart, q);
    const restStart = line.charCodeAt(q + 1) === 44 ? q + 2 : q + 1;
    return { value, restStart };
  }
  return { value, restStart: line.length };
}

function getColumnIndex(header: readonly string[], name: string): number {
  return header.indexOf(name);
}

/**
 * Fast-scans AWC's global `metars.cache.csv` (~5k rows, ~1.1 MB) in a single pass,
 * returning both:
 *  - `local`: full observations within `RADAR_METAR_RADIUS_NM` (+ pinned primaries)
 *  - `conus`: compact observations across CONUS for viewport-based radar display
 */
export function parseMetarCsvAll(
  csvText: string,
  stationMeta?: Readonly<Record<string, StationMeta>>
): ParsedMetarCsv {
  const firstNl = csvText.indexOf('\n');
  if (firstNl === -1) {
    throw new Error('Invalid METAR CSV: missing header');
  }

  const headerLine = csvText.slice(0, firstNl).replace(/\r$/, '');
  if (!headerLine.startsWith('raw_text,station_id,observation_time,')) {
    throw new Error('Invalid METAR CSV header');
  }

  const header = headerLine.split(',');
  const idxStation = getColumnIndex(header, 'station_id');
  const idxObsTime = getColumnIndex(header, 'observation_time');
  const idxLat = getColumnIndex(header, 'latitude');
  const idxLon = getColumnIndex(header, 'longitude');
  const idxTemp = getColumnIndex(header, 'temp_c');
  const idxDewp = getColumnIndex(header, 'dewpoint_c');
  const idxWdir = getColumnIndex(header, 'wind_dir_degrees');
  const idxWspd = getColumnIndex(header, 'wind_speed_kt');
  const idxWgst = getColumnIndex(header, 'wind_gust_kt');
  const idxVis = getColumnIndex(header, 'visibility_statute_mi');
  const idxAltim = getColumnIndex(header, 'altim_in_hg');
  const idxWx = getColumnIndex(header, 'wx_string');
  const idxFltCat = getColumnIndex(header, 'flight_category');
  const idxVertVis = getColumnIndex(header, 'vert_vis_ft');

  if (idxStation < 1 || idxObsTime < 1 || idxLat < 1 || idxLon < 1) {
    throw new Error('Invalid METAR CSV: missing required columns');
  }

  const cloudPairs: Array<[number, number]> = [];
  for (let i = 0; i < header.length - 1; i++) {
    if (header[i] === 'sky_cover' && header[i + 1] === 'cloud_base_ft_agl') {
      cloudPairs.push([i, i + 1]);
    }
  }

  const tStation = idxStation - 1;
  const tObsTime = idxObsTime - 1;
  const tLat = idxLat - 1;
  const tLon = idxLon - 1;

  const localByIcao = new Map<string, MetarObs>();
  const conusByIcao = new Map<string, MetarObs>();
  let pos = firstNl + 1;
  const len = csvText.length;

  while (pos < len) {
    const nl = csvText.indexOf('\n', pos);
    const end = nl === -1 ? len : nl;
    let lineEnd = end;
    if (lineEnd > pos && csvText.charCodeAt(lineEnd - 1) === 13) {
      lineEnd--;
    }

    if (lineEnd > pos) {
      const line = csvText.slice(pos, lineEnd);
      const { value: rawOb, restStart } = extractLeadingQuotedField(line);

      const c1 = line.indexOf(',', restStart);
      if (c1 !== -1) {
        const stationRaw = line.slice(restStart, c1).trim().toUpperCase();
        const isPrimary = PRIMARY_METAR_SET.has(stationRaw);

        const c2 = line.indexOf(',', c1 + 1);
        const c3 = c2 !== -1 ? line.indexOf(',', c2 + 1) : -1;
        const c4 = c3 !== -1 ? line.indexOf(',', c3 + 1) : -1;

        if (stationRaw && c2 !== -1 && c3 !== -1 && c4 !== -1) {
          const lat = parseOptionalNumber(line.slice(c2 + 1, c3));
          const lon = parseOptionalNumber(line.slice(c3 + 1, c4));

          const inConus =
            lat !== null &&
            lon !== null &&
            lat >= CONUS_MIN_LAT &&
            lat <= CONUS_MAX_LAT &&
            lon >= CONUS_MIN_LON &&
            lon <= CONUS_MAX_LON;

          const inLocalBbox =
            inConus &&
            lat >= METAR_MIN_LAT &&
            lat <= METAR_MAX_LAT &&
            lon >= METAR_MIN_LON &&
            lon <= METAR_MAX_LON;

          if (isPrimary || inConus) {
            const tail = line.slice(restStart).split(',');
            const icaoId = (tail[tStation] || '').trim().toUpperCase();
            const obsTimeMs = Date.parse(tail[tObsTime] || '');
            const obsLat = parseOptionalNumber(tail[tLat]);
            const obsLon = parseOptionalNumber(tail[tLon]);

            if (icaoId && Number.isFinite(obsTimeMs)) {
              const obsTime = Math.floor(obsTimeMs / 1000);
              const meta = stationMeta?.[icaoId];
              const name = meta?.name ?? null;
              const priority = isNum(meta?.priority) ? meta.priority : null;

              const wantConus = isPrimary || inConus;
              const prevConus = wantConus ? conusByIcao.get(icaoId) : undefined;
              const needConusUpdate = wantConus && (!prevConus || obsTime > prevConus.obsTime);

              const wantLocal =
                isPrimary ||
                (inLocalBbox &&
                  obsLat !== null &&
                  obsLon !== null &&
                  distanceNm(FIELD_LAT, FIELD_LON, obsLat, obsLon) <= RADAR_METAR_RADIUS_NM);
              const prevLocal = wantLocal ? localByIcao.get(icaoId) : undefined;
              const needLocalUpdate = wantLocal && (!prevLocal || obsTime > prevLocal.obsTime);

              if (needConusUpdate || needLocalUpdate) {
                const wspd = idxWspd > 0 ? parseOptionalNumber(tail[idxWspd - 1]) : null;
                const rawWdir = idxWdir > 0 ? parseOptionalNumber(tail[idxWdir - 1]) : null;
                const wdir: number | 'VRB' | null =
                  rawWdir === 0 && (wspd ?? 0) > 0 && VRB_WIND_RE.test(rawOb) ? 'VRB' : rawWdir;
                const wgst = idxWgst > 0 ? parseOptionalNumber(tail[idxWgst - 1]) : null;
                const fltRaw = idxFltCat > 0 ? (tail[idxFltCat - 1] || '').trim() : '';
                const fltCat = fltRaw && fltRaw.toLowerCase() !== 'null' ? fltRaw : null;

                if (needConusUpdate) {
                  conusByIcao.set(icaoId, {
                    icaoId,
                    obsTime,
                    lat: obsLat,
                    lon: obsLon,
                    ...(name ? { name } : {}),
                    ...(priority !== null ? { priority } : {}),
                    wdir,
                    wspd,
                    wgst,
                    fltCat,
                    rawOb: rawOb || null,
                  });
                }

                if (needLocalUpdate) {
                  const altimInHg = idxAltim > 0 ? parseOptionalNumber(tail[idxAltim - 1]) : null;
                  const altim =
                    altimInHg !== null ? Math.round(altimInHg * ALTIM_INHG_TO_HPA * 10) / 10 : null;
                  const wxRaw = idxWx > 0 ? (tail[idxWx - 1] || '').trim() : '';
                  const vertVisHundreds =
                    idxVertVis > 0 ? parseOptionalNumber(tail[idxVertVis - 1]) : null;

                  const clouds: MetarCloudLayer[] = [];
                  for (const [coverIdx, baseIdx] of cloudPairs) {
                    const cover = (tail[coverIdx - 1] || '').trim().toUpperCase();
                    if (!cover) continue;
                    let base = parseOptionalNumber(tail[baseIdx - 1]);
                    if (base === null && cover === 'OVX' && vertVisHundreds !== null) {
                      base = vertVisHundreds * 100;
                    }
                    clouds.push({ cover, base });
                  }

                  localByIcao.set(icaoId, {
                    icaoId,
                    obsTime,
                    lat: obsLat,
                    lon: obsLon,
                    ...(name ? { name } : {}),
                    ...(priority !== null ? { priority } : {}),
                    temp: idxTemp > 0 ? parseOptionalNumber(tail[idxTemp - 1]) : null,
                    dewp: idxDewp > 0 ? parseOptionalNumber(tail[idxDewp - 1]) : null,
                    altim,
                    wdir,
                    wspd,
                    wgst,
                    visib: idxVis > 0 ? parseVisibility(tail[idxVis - 1]) : null,
                    wxString: wxRaw || null,
                    clouds,
                    fltCat,
                    rawOb: rawOb || null,
                  });
                }
              }
            }
          }
        }
      }
    }

    if (nl === -1) break;
    pos = nl + 1;
  }

  return {
    local: Array.from(localByIcao.values()),
    conus: Array.from(conusByIcao.values()),
  };
}

/**
 * Convenience wrapper returning only the 150 NM local observations.
 */
export function parseMetarCsv(
  csvText: string,
  stationNames?: Readonly<Record<string, string>>
): MetarObs[] {
  const meta: Record<string, StationMeta> = {};
  if (stationNames) {
    for (const [icao, name] of Object.entries(stationNames)) {
      meta[icao] = { name };
    }
  }
  return parseMetarCsvAll(csvText, meta).local;
}

export function validateMetarObservations(
  observations: readonly MetarObs[],
  prevCount = 0
): void {
  if (observations.length < MIN_METAR_STATIONS) {
    throw new Error(
      `METAR sanity check failed: got ${observations.length} stations (min ${MIN_METAR_STATIONS})`
    );
  }

  let hasPrimary = false;
  for (const obs of observations) {
    if (PRIMARY_METAR_SET.has(obs.icaoId)) {
      hasPrimary = true;
      break;
    }
  }
  if (!hasPrimary) {
    throw new Error(
      `METAR sanity check failed: missing all primary stations (${PRIMARY_METAR_IDS.join(', ')})`
    );
  }

  if (prevCount >= MIN_METAR_STATIONS) {
    const minFromPrev = Math.floor(prevCount * MIN_METAR_RATIO_OF_PREV);
    if (observations.length < minFromPrev) {
      throw new Error(
        `METAR sanity check failed: station count dropped from ${prevCount} to ${observations.length} (min ${minFromPrev})`
      );
    }
  }
}

export function attachStationNames(
  observations: readonly MetarObs[],
  stationNames: Readonly<Record<string, string>>
): MetarObs[] {
  return observations.map((obs) => {
    const name = obs.name || stationNames[obs.icaoId];
    return name && name !== obs.name ? { ...obs, name } : obs;
  });
}

export function validateConusMetarObservations(
  observations: readonly MetarObs[],
  prevCount = 0
): void {
  if (observations.length < MIN_CONUS_METAR_STATIONS) {
    throw new Error(
      `CONUS METAR sanity check failed: got ${observations.length} stations (min ${MIN_CONUS_METAR_STATIONS})`
    );
  }
  if (prevCount >= MIN_CONUS_METAR_STATIONS) {
    const minFromPrev = Math.floor(prevCount * MIN_METAR_RATIO_OF_PREV);
    if (observations.length < minFromPrev) {
      throw new Error(
        `CONUS METAR sanity check failed: station count dropped from ${prevCount} to ${observations.length} (min ${minFromPrev})`
      );
    }
  }
}

export function extractStationNamesFromSnapshot(
  snapshot: WeatherSnapshotPayload | null
): Record<string, string> {
  const names: Record<string, string> = {};
  const list = snapshot?.metar?.data;
  if (!Array.isArray(list)) return names;
  for (const item of list as MetarObs[]) {
    if (item && typeof item.icaoId === 'string' && typeof item.name === 'string' && item.name) {
      names[item.icaoId] = item.name;
    }
  }
  return names;
}

const STATION_LAT_RE = /"lat":(-?\d+(?:\.\d+)?)/;
const STATION_LON_RE = /"lon":(-?\d+(?:\.\d+)?)/;

/**
 * Extracts ICAO station names and AWC `priority` ranks (0 = major hub, 9 = small strip)
 * for CONUS stations (plus pinned primaries) from AWC's global `stations.cache.json`.
 */
export function parseStationMetaJson(jsonText: string): Record<string, StationMeta> {
  const trimmed = jsonText.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error('Invalid stations JSON');
  }

  const meta: Record<string, StationMeta> = {};
  const addStation = (rec: Record<string, unknown>) => {
    const icao = typeof rec.icaoId === 'string' ? rec.icaoId.trim().toUpperCase() : '';
    const site = typeof rec.site === 'string' ? rec.site.trim() : '';
    if (!icao) return;

    const isPrimary = PRIMARY_METAR_SET.has(icao);
    const lat = isNum(rec.lat) ? rec.lat : null;
    const lon = isNum(rec.lon) ? rec.lon : null;
    if (
      !isPrimary &&
      (lat === null ||
        lon === null ||
        lat < CONUS_MIN_LAT ||
        lat > CONUS_MAX_LAT ||
        lon < CONUS_MIN_LON ||
        lon > CONUS_MAX_LON)
    ) {
      return;
    }

    const state = typeof rec.state === 'string' ? rec.state.trim() : '';
    const country = typeof rec.country === 'string' ? rec.country.trim() : '';
    const name = site ? [site, state, country].filter(Boolean).join(', ') : undefined;
    const priority = isNum(rec.priority) ? rec.priority : undefined;
    if (!name && priority === undefined) return;

    meta[icao] = {
      ...(name ? { name } : {}),
      ...(priority !== undefined ? { priority } : {}),
    };
  };

  let pos = trimmed.indexOf('{');
  while (pos !== -1) {
    const next = trimmed.indexOf('},{', pos);
    const objEnd = next !== -1 ? next + 1 : trimmed.lastIndexOf('}') + 1;
    if (objEnd <= pos) break;

    const chunk = trimmed.slice(pos, objEnd);
    let checkParse = false;
    for (const primary of PRIMARY_METAR_IDS) {
      if (chunk.includes(`"${primary}"`)) {
        checkParse = true;
        break;
      }
    }
    if (!checkParse) {
      const latMatch = STATION_LAT_RE.exec(chunk);
      const lonMatch = STATION_LON_RE.exec(chunk);
      if (latMatch && lonMatch) {
        const lat = Number(latMatch[1]);
        const lon = Number(lonMatch[1]);
        if (
          lat >= CONUS_MIN_LAT &&
          lat <= CONUS_MAX_LAT &&
          lon >= CONUS_MIN_LON &&
          lon <= CONUS_MAX_LON
        ) {
          checkParse = true;
        }
      }
    }

    if (checkParse) {
      try {
        const rec = JSON.parse(chunk) as unknown;
        if (rec && typeof rec === 'object') {
          addStation(rec as Record<string, unknown>);
        }
      } catch {
        const parsed = JSON.parse(trimmed) as unknown;
        if (!Array.isArray(parsed)) throw new Error('Invalid stations JSON');
        for (const item of parsed) {
          if (item && typeof item === 'object') addStation(item as Record<string, unknown>);
        }
        return meta;
      }
    }

    if (next === -1) break;
    pos = next + 2;
  }

  return meta;
}

/**
 * Extracts ICAO station names within the METAR bbox (plus pinned primaries) from
 * AWC's global `stations.cache.json`.
 */
export function parseStationNamesJson(jsonText: string): Record<string, string> {
  const trimmed = jsonText.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error('Invalid stations JSON');
  }

  const names: Record<string, string> = {};
  const addStation = (rec: Record<string, unknown>) => {
    const icao = typeof rec.icaoId === 'string' ? rec.icaoId.trim().toUpperCase() : '';
    const site = typeof rec.site === 'string' ? rec.site.trim() : '';
    if (!icao || !site) return;

    const isPrimary = PRIMARY_METAR_SET.has(icao);
    const lat = isNum(rec.lat) ? rec.lat : null;
    const lon = isNum(rec.lon) ? rec.lon : null;
    if (
      !isPrimary &&
      (lat === null ||
        lon === null ||
        lat < METAR_MIN_LAT ||
        lat > METAR_MAX_LAT ||
        lon < METAR_MIN_LON ||
        lon > METAR_MAX_LON)
    ) {
      return;
    }

    const state = typeof rec.state === 'string' ? rec.state.trim() : '';
    const country = typeof rec.country === 'string' ? rec.country.trim() : '';
    names[icao] = [site, state, country].filter(Boolean).join(', ');
  };

  let pos = trimmed.indexOf('{');
  while (pos !== -1) {
    const next = trimmed.indexOf('},{', pos);
    const objEnd = next !== -1 ? next + 1 : trimmed.lastIndexOf('}') + 1;
    if (objEnd <= pos) break;

    const chunk = trimmed.slice(pos, objEnd);
    let checkParse = false;
    for (const primary of PRIMARY_METAR_IDS) {
      if (chunk.includes(`"${primary}"`)) {
        checkParse = true;
        break;
      }
    }
    if (!checkParse) {
      const latMatch = STATION_LAT_RE.exec(chunk);
      const lonMatch = STATION_LON_RE.exec(chunk);
      if (latMatch && lonMatch) {
        const lat = Number(latMatch[1]);
        const lon = Number(lonMatch[1]);
        if (
          lat >= METAR_MIN_LAT &&
          lat <= METAR_MAX_LAT &&
          lon >= METAR_MIN_LON &&
          lon <= METAR_MAX_LON
        ) {
          checkParse = true;
        }
      }
    }

    if (checkParse) {
      try {
        const rec = JSON.parse(chunk) as unknown;
        if (rec && typeof rec === 'object') {
          addStation(rec as Record<string, unknown>);
        }
      } catch {
        // Fallback to full parse if an unexpected nested object breaks chunking
        const parsed = JSON.parse(trimmed) as unknown;
        if (!Array.isArray(parsed)) throw new Error('Invalid stations JSON');
        for (const item of parsed) {
          if (item && typeof item === 'object') addStation(item as Record<string, unknown>);
        }
        return names;
      }
    }

    if (next === -1) break;
    pos = next + 2;
  }

  return names;
}

export function mergeWeatherSnapshot(
  prev: WeatherSnapshotPayload | null,
  results: Record<WeatherFeedKey, PromiseSettledResult<unknown>>,
  nowSec: number
): SnapshotMergeResult {
  const snapshot: WeatherSnapshotPayload = {};
  const fallbacks: WeatherFeedKey[] = [];
  let anySuccess = false;
  let allFailed = true;
  let prevHasAnyData = false;

  for (const key of WEATHER_FEED_KEYS) {
    const prevEntry = prev?.[key];
    if (prevEntry && prevEntry.data !== undefined) {
      prevHasAnyData = true;
    }

    const res = results[key];
    if (res.status === 'fulfilled') {
      anySuccess = true;
      allFailed = false;
      snapshot[key] = { data: res.value, fetched: nowSec };
    } else {
      const error = res.reason instanceof Error ? res.reason.message : String(res.reason);
      if (prevEntry && prevEntry.data !== undefined) {
        snapshot[key] = { ...prevEntry, error };
        fallbacks.push(key);
      } else {
        snapshot[key] = { error, fetched: 0 };
      }
    }
  }

  return {
    snapshot,
    allFailed,
    anySuccess,
    fallbacks,
    shouldWrite: anySuccess || !prevHasAnyData,
  };
}
