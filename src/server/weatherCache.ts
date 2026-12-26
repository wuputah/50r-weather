import {
  FIELD_LAT,
  FIELD_LON,
  LOCAL_TIMEZONE,
  PRIMARY_METAR_PRIORITY,
  RADAR_METAR_RADIUS_NM,
} from '~/config/station';
import { distanceNm } from '~/lib/radarMath';
import { AWC_TAF_XML_URL, parseTafCacheXml } from '~/server/metarDetail';
import { enrichTfrFeatureCollection } from '~/server/tfrDetail';
import type {
  AdvisoryFeatureCollection,
  MetarObservation,
  TafEntry,
  WeatherCache,
} from '~/types/weather';

export type ServerFeedKey = 'metar' | 'taf' | 'sigmet' | 'airmet' | 'tfr';

export interface FeedSpec {
  url: string;
  intervalMs: number;
  timeoutMs: number;
}

const METAR_BBOX_MARGIN_NM = RADAR_METAR_RADIUS_NM + 5;
const METAR_BBOX_LAT_PAD = METAR_BBOX_MARGIN_NM / 60;
const METAR_BBOX_MAX_LAT_RAD =
  (Math.max(Math.abs(FIELD_LAT - METAR_BBOX_LAT_PAD), Math.abs(FIELD_LAT + METAR_BBOX_LAT_PAD)) *
    Math.PI) /
  180;
const METAR_BBOX_LON_PAD =
  METAR_BBOX_MARGIN_NM / (60 * Math.max(0.1, Math.cos(METAR_BBOX_MAX_LAT_RAD)));
const METAR_MIN_LAT = FIELD_LAT - METAR_BBOX_LAT_PAD;
const METAR_MAX_LAT = FIELD_LAT + METAR_BBOX_LAT_PAD;
const METAR_MIN_LON = FIELD_LON - METAR_BBOX_LON_PAD;
const METAR_MAX_LON = FIELD_LON + METAR_BBOX_LON_PAD;

const METAR_STATION_INFO_BBOX = [
  METAR_MIN_LAT.toFixed(4),
  METAR_MIN_LON.toFixed(4),
  METAR_MAX_LAT.toFixed(4),
  METAR_MAX_LON.toFixed(4),
].join(',');

export const AWC_METAR_CSV_URL = 'https://aviationweather.gov/data/cache/metars.cache.csv';
export const AWC_STATION_INFO_URL = 'https://aviationweather.gov/data/cache/stations.cache.json';
export const CONUS_MIN_LAT = 24;
export const CONUS_MAX_LAT = 50;
export const CONUS_MIN_LON = -125;
export const CONUS_MAX_LON = -66;
export const MIN_METAR_STATIONS = 40;
export const MIN_CONUS_METAR_STATIONS = 1000;
export const MIN_METAR_RATIO_OF_PREV = 0.6;
const ALTIM_INHG_TO_HPA = 33.86389;
const STATION_NAMES_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const VRB_WIND_RE = /\bVRB\d{2,3}(?:G\d{2,3})?(?:KT|MPS)\b/;

interface StationMeta {
  name?: string;
  priority?: number;
}

const PRIMARY_METAR_SET = new Set<string>(PRIMARY_METAR_PRIORITY);

export const AVIATION_FEEDS: Record<ServerFeedKey, FeedSpec> = {
  metar: {
    url: AWC_METAR_CSV_URL,
    intervalMs: 300_000,
    timeoutMs: 20_000,
  },
  taf: {
    url: AWC_TAF_XML_URL,
    intervalMs: 900_000,
    timeoutMs: 20_000,
  },
  sigmet: {
    url: 'https://aviationweather.gov/api/data/airsigmet?format=geojson',
    intervalMs: 300_000,
    timeoutMs: 20_000,
  },
  airmet: {
    url: 'https://aviationweather.gov/api/data/gairmet?format=geojson',
    intervalMs: 300_000,
    timeoutMs: 20_000,
  },
  tfr: {
    url: 'https://tfr.faa.gov/geoserver/TFR/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=TFR:V_TFR_LOC&outputFormat=json',
    intervalMs: 300_000,
    timeoutMs: 20_000,
  },
};

const ERROR_RETRY_MS = 30_000;
const USER_AGENT = 'LFC-TV clubhouse display';

interface WeatherRuntime {
  cache: Pick<WeatherCache, ServerFeedKey>;
  metarConus?: { data: MetarObservation[]; fetched: number };
  tafConus?: { data: TafEntry[]; fetched: number };
  tafXmlEtag?: string;
  tafXmlLastModified?: string;
  started: boolean;
  timers: Map<ServerFeedKey, ReturnType<typeof setTimeout>>;
  abortController: AbortController;
  stationMeta: Record<string, StationMeta>;
  stationNamesUpdatedAtMs: number;
}

declare global {
  var __lfcWeatherRuntime: WeatherRuntime | undefined;
}

function getRuntime(): WeatherRuntime {
  if (!globalThis.__lfcWeatherRuntime) {
    globalThis.__lfcWeatherRuntime = {
      cache: {},
      started: false,
      timers: new Map(),
      abortController: new AbortController(),
      stationMeta: {},
      stationNamesUpdatedAtMs: 0,
    };
  }
  return globalThis.__lfcWeatherRuntime;
}

async function fetchWithTimeout(
  url: string,
  accept: string,
  timeoutMs: number,
  parentSignal: AbortSignal,
  extraHeaders: Record<string, string> = {}
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
  const onParentAbort = () => controller.abort(parentSignal.reason);
  parentSignal.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: accept,
        ...extraHeaders,
      },
      signal: controller.signal,
    });
    if (!res.ok && res.status !== 204 && res.status !== 304) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return res;
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

function isAdvisoryFeatureCollection(data: unknown): data is AdvisoryFeatureCollection {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { type?: unknown }).type === 'FeatureCollection' &&
    Array.isArray((data as { features?: unknown }).features)
  );
}

export function mergeMetarObservations(
  bboxObs: readonly MetarObservation[],
  primaryObs: readonly MetarObservation[] = []
): MetarObservation[] {
  const dedup = new Map<string, MetarObservation>();

  for (const obs of [...primaryObs, ...bboxObs]) {
    if (!obs || typeof obs.icaoId !== 'string') continue;
    if (typeof obs.obsTime !== 'number' || !Number.isFinite(obs.obsTime)) continue;

    const icaoId = obs.icaoId.trim().toUpperCase();
    if (!icaoId) continue;

    const hasCoords =
      typeof obs.lat === 'number' &&
      Number.isFinite(obs.lat) &&
      typeof obs.lon === 'number' &&
      Number.isFinite(obs.lon);
    if (
      hasCoords &&
      !PRIMARY_METAR_SET.has(icaoId) &&
      distanceNm(FIELD_LAT, FIELD_LON, obs.lat!, obs.lon!) > RADAR_METAR_RADIUS_NM
    ) {
      continue;
    }

    const key = `${icaoId}:${obs.obsTime}`;
    const prev = dedup.get(key);
    if (!prev || (!Number.isFinite(prev.lat) && hasCoords)) {
      dedup.set(key, icaoId === obs.icaoId ? obs : { ...obs, icaoId });
    }
  }

  return Array.from(dedup.values());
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

export function parseMetarCsvAll(
  csvText: string,
  stationMeta?: Readonly<Record<string, StationMeta>>
): { local: MetarObservation[]; conus: MetarObservation[] } {
  const firstNl = csvText.indexOf('\n');
  if (firstNl === -1) {
    throw new Error('Invalid METAR CSV: missing header');
  }

  const headerLine = csvText.slice(0, firstNl).replace(/\r$/, '');
  if (!headerLine.startsWith('raw_text,station_id,observation_time,')) {
    throw new Error('Invalid METAR CSV header');
  }

  const header = headerLine.split(',');
  const idxStation = header.indexOf('station_id');
  const idxObsTime = header.indexOf('observation_time');
  const idxLat = header.indexOf('latitude');
  const idxLon = header.indexOf('longitude');
  const idxTemp = header.indexOf('temp_c');
  const idxDewp = header.indexOf('dewpoint_c');
  const idxWdir = header.indexOf('wind_dir_degrees');
  const idxWspd = header.indexOf('wind_speed_kt');
  const idxWgst = header.indexOf('wind_gust_kt');
  const idxVis = header.indexOf('visibility_statute_mi');
  const idxAltim = header.indexOf('altim_in_hg');
  const idxWx = header.indexOf('wx_string');
  const idxFltCat = header.indexOf('flight_category');
  const idxVertVis = header.indexOf('vert_vis_ft');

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

  const localByIcao = new Map<string, MetarObservation>();
  const conusByIcao = new Map<string, MetarObservation>();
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
              const priority =
                typeof meta?.priority === 'number' && Number.isFinite(meta.priority)
                  ? meta.priority
                  : null;

              const wantConus = isPrimary || inConus;
              const prevConus = wantConus ? conusByIcao.get(icaoId) : undefined;
              const needConus = wantConus && (!prevConus || obsTime > prevConus.obsTime);

              const wantLocal =
                isPrimary ||
                (inLocalBbox &&
                  obsLat !== null &&
                  obsLon !== null &&
                  distanceNm(FIELD_LAT, FIELD_LON, obsLat, obsLon) <= RADAR_METAR_RADIUS_NM);
              const prevLocal = wantLocal ? localByIcao.get(icaoId) : undefined;
              const needLocal = wantLocal && (!prevLocal || obsTime > prevLocal.obsTime);

              if (needConus || needLocal) {
                const wspd = idxWspd > 0 ? parseOptionalNumber(tail[idxWspd - 1]) : null;
                const rawWdir = idxWdir > 0 ? parseOptionalNumber(tail[idxWdir - 1]) : null;
                const wdir: number | 'VRB' | null =
                  rawWdir === 0 && (wspd ?? 0) > 0 && VRB_WIND_RE.test(rawOb) ? 'VRB' : rawWdir;
                const wgst = idxWgst > 0 ? parseOptionalNumber(tail[idxWgst - 1]) : null;
                const fltRaw = idxFltCat > 0 ? (tail[idxFltCat - 1] || '').trim() : '';
                const fltCat = fltRaw && fltRaw.toLowerCase() !== 'null' ? fltRaw : null;

                if (needConus) {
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

                if (needLocal) {
                  const altimInHg = idxAltim > 0 ? parseOptionalNumber(tail[idxAltim - 1]) : null;
                  const altim =
                    altimInHg !== null ? Math.round(altimInHg * ALTIM_INHG_TO_HPA * 10) / 10 : null;
                  const wxRaw = idxWx > 0 ? (tail[idxWx - 1] || '').trim() : '';
                  const vertVisHundreds =
                    idxVertVis > 0 ? parseOptionalNumber(tail[idxVertVis - 1]) : null;

                  const clouds: Array<{ cover: string; base: number | null }> = [];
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

export function parseMetarCsv(
  csvText: string,
  stationNames?: Readonly<Record<string, string>>
): MetarObservation[] {
  const meta: Record<string, StationMeta> = {};
  if (stationNames) {
    for (const [icao, name] of Object.entries(stationNames)) {
      meta[icao] = { name };
    }
  }
  return parseMetarCsvAll(csvText, meta).local;
}

export function validateMetarObservations(
  observations: readonly MetarObservation[],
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
      `METAR sanity check failed: missing all primary stations (${PRIMARY_METAR_PRIORITY.join(', ')})`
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

async function ensureStationMeta(signal: AbortSignal): Promise<Record<string, StationMeta>> {
  const rt = getRuntime();
  const nowMs = Date.now();
  if (
    Object.keys(rt.stationMeta).length > 0 &&
    nowMs - rt.stationNamesUpdatedAtMs < STATION_NAMES_TTL_MS
  ) {
    return rt.stationMeta;
  }

  try {
    const res = await fetchWithTimeout(AWC_STATION_INFO_URL, 'application/json', 15_000, signal);
    if (res.status !== 204) {
      const parsed = (await res.json()) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        const meta: Record<string, StationMeta> = {};
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const icao = typeof rec.icaoId === 'string' ? rec.icaoId.trim().toUpperCase() : '';
          const site = typeof rec.site === 'string' ? rec.site.trim() : '';
          if (!icao) continue;
          const isPrimary = PRIMARY_METAR_SET.has(icao);
          const lat = typeof rec.lat === 'number' && Number.isFinite(rec.lat) ? rec.lat : null;
          const lon = typeof rec.lon === 'number' && Number.isFinite(rec.lon) ? rec.lon : null;
          if (
            !isPrimary &&
            (lat === null ||
              lon === null ||
              lat < CONUS_MIN_LAT ||
              lat > CONUS_MAX_LAT ||
              lon < CONUS_MIN_LON ||
              lon > CONUS_MAX_LON)
          ) {
            continue;
          }
          const state = typeof rec.state === 'string' ? rec.state.trim() : '';
          const country = typeof rec.country === 'string' ? rec.country.trim() : '';
          const name = site ? [site, state, country].filter(Boolean).join(', ') : undefined;
          const priority =
            typeof rec.priority === 'number' && Number.isFinite(rec.priority)
              ? rec.priority
              : undefined;
          if (!name && priority === undefined) continue;
          meta[icao] = {
            ...(name ? { name } : {}),
            ...(priority !== undefined ? { priority } : {}),
          };
        }
        if (Object.keys(meta).length > 0) {
          rt.stationMeta = meta;
          rt.stationNamesUpdatedAtMs = nowMs;
        }
      }
    }
  } catch (err) {
    if (!signal.aborted) {
      console.warn('[weather] stationinfo:', err instanceof Error ? err.message : String(err));
    }
  }

  return rt.stationMeta;
}

export interface FetchServerFeedOptions {
  prevMetarCount?: number;
  prevTfr?: AdvisoryFeatureCollection | null;
  stationNames?: Readonly<Record<string, string>>;
  onConusMetars?: (obs: MetarObservation[]) => void;
  onConusTafs?: (tafs: TafEntry[]) => void;
}

export async function fetchServerFeed(
  key: ServerFeedKey,
  spec: FeedSpec,
  signal: AbortSignal,
  options?: FetchServerFeedOptions
): Promise<unknown> {
  if (key === 'metar') {
    const prevCount = options?.prevMetarCount ?? 0;
    let stationMeta: Readonly<Record<string, StationMeta>>;
    if (options?.stationNames) {
      const m: Record<string, StationMeta> = {};
      for (const [icao, name] of Object.entries(options.stationNames)) {
        m[icao] = { name };
      }
      stationMeta = m;
    } else {
      stationMeta = await ensureStationMeta(signal);
    }

    const attempt = async (): Promise<{ local: MetarObservation[]; conus: MetarObservation[] }> => {
      const res = await fetchWithTimeout(
        spec.url,
        'text/csv, text/plain;q=0.9, */*;q=0.8',
        spec.timeoutMs,
        signal
      );
      if (res.status === 204) {
        throw new Error('Empty METAR CSV response (HTTP 204)');
      }
      const csvText = await res.text();
      const parsed = parseMetarCsvAll(csvText, stationMeta);
      validateMetarObservations(parsed.local, prevCount);
      return parsed;
    };

    let result: { local: MetarObservation[]; conus: MetarObservation[] };
    try {
      result = await attempt();
    } catch (err) {
      if (signal.aborted) throw err;
      result = await attempt();
    }
    if (options?.onConusMetars && result.conus.length >= MIN_CONUS_METAR_STATIONS) {
      options.onConusMetars(result.conus);
    }
    return result.local;
  }

  const conditionalHeaders: Record<string, string> = {};
  if (key === 'taf') {
    const rt = getRuntime();
    if (rt.tafXmlEtag) conditionalHeaders['If-None-Match'] = rt.tafXmlEtag;
    if (rt.tafXmlLastModified) conditionalHeaders['If-Modified-Since'] = rt.tafXmlLastModified;
  }

  const res = await fetchWithTimeout(
    spec.url,
    key === 'taf' ? 'application/xml, text/xml;q=0.9, text/plain;q=0.8, */*;q=0.7' : 'application/json',
    spec.timeoutMs,
    signal,
    conditionalHeaders
  );

  if (key === 'taf') {
    const rt = getRuntime();
    if (res.status === 304) {
      return rt.cache.taf?.data ?? '';
    }
    const etag = res.headers.get('etag');
    const lastModified = res.headers.get('last-modified');
    if (etag) rt.tafXmlEtag = etag;
    if (lastModified) rt.tafXmlLastModified = lastModified;

    const raw = await res.text();
    if (raw.includes('<TAF>')) {
      const entries = parseTafCacheXml(raw);
      if (options?.onConusTafs && entries.length >= 200) {
        options.onConusTafs(entries);
      }
      const kaus = entries.find((e) => e.icaoId === 'KAUS');
      return kaus?.text ?? '';
    }
    return raw.replace(/\r\n/g, '\n').trim();
  }

  let data: unknown;
  const isAdvisoryFeed = key === 'airmet' || key === 'sigmet' || key === 'tfr';
  if (isAdvisoryFeed && res.status === 204) {
    data = { type: 'FeatureCollection', features: [] };
  } else {
    const raw = await res.text();
    data = raw ? JSON.parse(raw) : [];
  }

  if (isAdvisoryFeed && !isAdvisoryFeatureCollection(data)) {
    throw new Error('Invalid advisory GeoJSON');
  }

  if (key === 'tfr') {
    return enrichTfrFeatureCollection(
      data as AdvisoryFeatureCollection,
      options?.prevTfr,
      async (xmlUrl) => {
        const xmlRes = await fetchWithTimeout(
          xmlUrl,
          'application/xml, text/xml;q=0.9, */*;q=0.8',
          spec.timeoutMs,
          signal
        );
        return await xmlRes.text();
      }
    );
  }

  return data;
}

function scheduleFeed(key: ServerFeedKey, spec: FeedSpec, delayMs: number): void {
  const rt = getRuntime();
  if (!rt.started || rt.abortController.signal.aborted) return;

  const existing = rt.timers.get(key);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(() => {
    void pollOne(key, spec);
  }, delayMs);
  rt.timers.set(key, timer);
}

async function pollOne(key: ServerFeedKey, spec: FeedSpec): Promise<void> {
  const rt = getRuntime();
  if (!rt.started || rt.abortController.signal.aborted) return;

  let nextDelay = spec.intervalMs;
  try {
    const prevMetar = rt.cache.metar?.data;
    const prevTfr = rt.cache.tfr?.data;
    const fetchedSec = Date.now() / 1000;
    const data = await fetchServerFeed(
      key,
      spec,
      rt.abortController.signal,
      key === 'metar'
        ? {
            prevMetarCount: Array.isArray(prevMetar) ? prevMetar.length : 0,
            onConusMetars: (conus) => {
              const prevConus = rt.metarConus?.data.length ?? 0;
              if (
                prevConus < MIN_CONUS_METAR_STATIONS ||
                conus.length >= Math.floor(prevConus * MIN_METAR_RATIO_OF_PREV)
              ) {
                rt.metarConus = { data: conus, fetched: fetchedSec };
              }
            },
          }
        : key === 'taf'
          ? {
              onConusTafs: (tafs) => {
                const prevTafs = rt.tafConus?.data.length ?? 0;
                if (prevTafs < 200 || tafs.length >= Math.floor(prevTafs * MIN_METAR_RATIO_OF_PREV)) {
                  rt.tafConus = { data: tafs, fetched: fetchedSec };
                }
              },
            }
          : key === 'tfr' && prevTfr
            ? { prevTfr }
            : undefined
    );
    (rt.cache as Record<string, unknown>)[key] = {
      data,
      fetched: Date.now() / 1000,
    };
  } catch (err) {
    if (rt.abortController.signal.aborted) return;
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[weather] ${key}:`, message);
    nextDelay = ERROR_RETRY_MS;
    const prev = rt.cache[key];
    if (prev) {
      (rt.cache as Record<string, unknown>)[key] = { ...prev, error: message };
    } else {
      (rt.cache as Record<string, unknown>)[key] = { error: message, fetched: 0 };
    }
  }

  scheduleFeed(key, spec, nextDelay);
}

export function ensureWeatherPollerStarted(): void {
  const rt = getRuntime();
  if (rt.started) {
    for (const [key, spec] of Object.entries(AVIATION_FEEDS) as Array<[ServerFeedKey, FeedSpec]>) {
      if (!rt.timers.has(key) && !(key in rt.cache)) {
        void pollOne(key, spec);
      }
    }
    return;
  }
  if (rt.abortController.signal.aborted) {
    rt.abortController = new AbortController();
  }
  rt.started = true;
  for (const [key, spec] of Object.entries(AVIATION_FEEDS) as Array<[ServerFeedKey, FeedSpec]>) {
    void pollOne(key, spec);
  }
}

export function stopWeatherPoller(): void {
  const rt = globalThis.__lfcWeatherRuntime;
  if (!rt || !rt.started) return;
  rt.started = false;
  rt.abortController.abort();
  for (const timer of rt.timers.values()) {
    clearTimeout(timer);
  }
  rt.timers.clear();
}

export function getWeatherCacheSnapshot(): Pick<WeatherCache, ServerFeedKey> {
  ensureWeatherPollerStarted();
  return { ...getRuntime().cache };
}

export function getConusMetarSnapshot(): { data: MetarObservation[]; fetched: number } {
  ensureWeatherPollerStarted();
  return getRuntime().metarConus ?? { data: [], fetched: 0 };
}

export function getConusTafSnapshot(): { data: TafEntry[]; fetched: number } {
  ensureWeatherPollerStarted();
  return getRuntime().tafConus ?? { data: [], fetched: 0 };
}

export { LOCAL_TIMEZONE };
