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

export const METAR_STATION_INFO_BBOX = [
  METAR_MIN_LAT.toFixed(4),
  METAR_MIN_LON.toFixed(4),
  METAR_MAX_LAT.toFixed(4),
  METAR_MAX_LON.toFixed(4),
].join(',');

export const AWC_METAR_CSV_URL = 'https://aviationweather.gov/data/cache/metars.cache.csv';
export const AWC_STATION_INFO_URL = 'https://aviationweather.gov/data/cache/stations.cache.json';

export const MIN_METAR_STATIONS = 40;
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

export interface MetarObs {
  icaoId: string;
  obsTime: number;
  lat: number | null;
  lon: number | null;
  name?: string | null;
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
 * Fast-scans AWC's global `metars.cache.csv` (~5k rows, ~1.1 MB) keeping only the
 * latest observation per station within `RADAR_METAR_RADIUS_NM` (plus pinned primaries).
 */
export function parseMetarCsv(
  csvText: string,
  stationNames?: Readonly<Record<string, string>>
): MetarObs[] {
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

  // Offset within tail string (fields after index 0 `raw_text`)
  const tStation = idxStation - 1;
  const tObsTime = idxObsTime - 1;
  const tLat = idxLat - 1;
  const tLon = idxLon - 1;

  const latestByIcao = new Map<string, MetarObs>();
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

      // Cheap pre-filter on station_id, lat, lon before splitting the entire row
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

          const inFastBbox =
            lat !== null &&
            lon !== null &&
            lat >= METAR_MIN_LAT &&
            lat <= METAR_MAX_LAT &&
            lon >= METAR_MIN_LON &&
            lon <= METAR_MAX_LON;

          if (isPrimary || inFastBbox) {
            const tail = line.slice(restStart).split(',');
            const icaoId = (tail[tStation] || '').trim().toUpperCase();
            const obsTimeMs = Date.parse(tail[tObsTime] || '');
            const obsLat = parseOptionalNumber(tail[tLat]);
            const obsLon = parseOptionalNumber(tail[tLon]);

            if (icaoId && Number.isFinite(obsTimeMs)) {
              const withinRadius =
                isPrimary ||
                (obsLat !== null &&
                  obsLon !== null &&
                  distanceNm(FIELD_LAT, FIELD_LON, obsLat, obsLon) <= RADAR_METAR_RADIUS_NM);

              if (withinRadius) {
                const obsTime = Math.floor(obsTimeMs / 1000);
                const prev = latestByIcao.get(icaoId);
                if (!prev || obsTime > prev.obsTime) {
                  const wspd = idxWspd > 0 ? parseOptionalNumber(tail[idxWspd - 1]) : null;
                  const rawWdir = idxWdir > 0 ? parseOptionalNumber(tail[idxWdir - 1]) : null;
                  const wdir: number | 'VRB' | null =
                    rawWdir === 0 && (wspd ?? 0) > 0 && VRB_WIND_RE.test(rawOb)
                      ? 'VRB'
                      : rawWdir;

                  const altimInHg = idxAltim > 0 ? parseOptionalNumber(tail[idxAltim - 1]) : null;
                  const altim =
                    altimInHg !== null ? Math.round(altimInHg * ALTIM_INHG_TO_HPA * 10) / 10 : null;

                  const wxRaw = idxWx > 0 ? (tail[idxWx - 1] || '').trim() : '';
                  const fltRaw = idxFltCat > 0 ? (tail[idxFltCat - 1] || '').trim() : '';
                  const fltCat = fltRaw && fltRaw.toLowerCase() !== 'null' ? fltRaw : null;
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

                  const name = stationNames?.[icaoId] ?? null;

                  latestByIcao.set(icaoId, {
                    icaoId,
                    obsTime,
                    lat: obsLat,
                    lon: obsLon,
                    ...(name ? { name } : {}),
                    temp: idxTemp > 0 ? parseOptionalNumber(tail[idxTemp - 1]) : null,
                    dewp: idxDewp > 0 ? parseOptionalNumber(tail[idxDewp - 1]) : null,
                    altim,
                    wdir,
                    wspd,
                    wgst: idxWgst > 0 ? parseOptionalNumber(tail[idxWgst - 1]) : null,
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

  return Array.from(latestByIcao.values());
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
 * Extracts ICAO station names within the METAR bbox (plus pinned primaries) from
 * AWC's global `stations.cache.json` (~10k rows, ~1.9 MB). Pre-filters by lat/lon
 * before `JSON.parse` on each matching object to stay well inside Workers CPU limits.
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
