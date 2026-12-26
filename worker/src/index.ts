import {
  AWC_METAR_CSV_URL,
  AWC_STATION_INFO_URL,
  AWC_TAF_XML_URL,
  FIELD_LAT,
  FIELD_LON,
  WEATHER_FEED_KEYS,
  awcMetarJsonUrl,
  awcTafBboxUrl,
  awcTafUrl,
  extractStationNamesFromSnapshot,
  isNum,
  isValidIcaoId,
  mergeWeatherSnapshot,
  normalizeAwcMetarJson,
  parseMetarCsvAll,
  parseStationMetaJson,
  parseTafCacheXml,
  selectNearestAwcTaf,
  validateConusMetarObservations,
  validateMetarObservations,
  validateTafCacheEntries,
  type MetarObs,
  type ParsedMetarCsv,
  type StationMeta,
  type TafCacheEntry,
  type WeatherFeedKey,
  type WeatherSnapshotPayload,
} from './metar';
import {
  enrichTfrFeatureCollection,
  isValidTfrNotamId,
  tfrNotamTextUrl,
  tfrWebDetailUrl,
  type FeatureCollectionLike,
} from './tfr';

const USER_AGENT = 'LFC-TV clubhouse display';

const AWC_TAF_URL = 'https://aviationweather.gov/api/data/taf?ids=KAUS';
const AWC_SIGMET_URL = 'https://aviationweather.gov/api/data/airsigmet?format=geojson';
const AWC_AIRMET_URL = 'https://aviationweather.gov/api/data/gairmet?format=geojson';
const FAA_TFR_URL =
  'https://tfr.faa.gov/geoserver/TFR/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=TFR:V_TFR_LOC&outputFormat=json';

const DEFAULT_ADSB_URL = `https://opendata.adsb.fi/api/v3/lat/${FIELD_LAT}/lon/${FIELD_LON}/dist/30`;
const MAX_POS_AGE_SEC = 60;

const WEATHER_OBJECT_KEY = 'weather.json';
const CONUS_METAR_OBJECT_KEY = 'metars-conus.json';
const CONUS_TAF_OBJECT_KEY = 'tafs-conus.json';
const AIRPORTS_INDEX_OBJECT_KEY = 'airports-index.json';
const STATION_META_KEY = 'station-meta.json';
const STATION_META_TTL_SEC = 7 * 24 * 60 * 60;
const WEATHER_EDGE_CACHE_TTL_SEC = 60;
const WEATHER_CRON_INTERVAL_SEC = 300;
const TAF_CONUS_REFRESH_INTERVAL_SEC = 900;
const TAF_CONUS_EDGE_CACHE_TTL_SEC = 300;
const AIRPORTS_INDEX_CACHE_TTL_SEC = 300;
const METAR_DETAIL_CACHE_TTL_SEC = 60;
const TAF_DETAIL_CACHE_TTL_SEC = 300;
const TRAFFIC_CACHE_TTL_SEC = 10;
const TFR_TEXT_CACHE_TTL_SEC = 600;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, If-None-Match, If-Modified-Since',
  'Access-Control-Expose-Headers': 'ETag, X-Fetched-At, X-Source',
};

interface StationMetaCache {
  updatedAt: number;
  meta: Record<string, StationMeta>;
}

interface RefreshResult {
  snapshot: WeatherSnapshotPayload;
  allFailed: boolean;
  anySuccess: boolean;
  fallbacks: WeatherFeedKey[];
  metarCount: number;
  durationMs: number;
  wrote: boolean;
}

async function fetchUpstream(
  url: string,
  accept: string,
  extraHeaders: Record<string, string> = {}
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), 15_000);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: accept,
        ...extraHeaders,
      },
      signal: controller.signal,
    });
    if (!res.ok && res.status !== 204) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function readPrevSnapshot(bucket: R2Bucket): Promise<WeatherSnapshotPayload | null> {
  try {
    const obj = await bucket.get(WEATHER_OBJECT_KEY);
    if (!obj) return null;
    const parsed = (await obj.json()) as unknown;
    return typeof parsed === 'object' && parsed !== null ? (parsed as WeatherSnapshotPayload) : null;
  } catch {
    return null;
  }
}

async function readPrevConusCount(bucket: R2Bucket): Promise<number> {
  try {
    const obj = await bucket.get(CONUS_METAR_OBJECT_KEY);
    if (!obj) return 0;
    const parsed = (await obj.json()) as { data?: unknown };
    return Array.isArray(parsed?.data) ? parsed.data.length : 0;
  } catch {
    return 0;
  }
}

async function readPrevTafConusMeta(bucket: R2Bucket): Promise<{
  count: number;
  fetchedAt: number;
  etag?: string;
  lastModified?: string;
}> {
  try {
    const obj = await bucket.get(CONUS_TAF_OBJECT_KEY);
    if (!obj) return { count: 0, fetchedAt: 0 };
    const parsed = (await obj.json()) as { data?: unknown; fetched?: number };
    const count = Array.isArray(parsed?.data) ? parsed.data.length : 0;
    const fetchedAt =
      Number(obj.customMetadata?.fetchedAt) ||
      (isNum(parsed?.fetched) ? Math.floor(parsed.fetched) : 0);
    return {
      count,
      fetchedAt,
      etag: obj.customMetadata?.upstreamEtag,
      lastModified: obj.customMetadata?.upstreamLastModified,
    };
  } catch {
    return { count: 0, fetchedAt: 0 };
  }
}

type ConusTafFetchResult =
  | { status: 'not_modified' }
  | { status: 'skipped' }
  | { status: 'updated'; entries: TafCacheEntry[]; etag?: string; lastModified?: string };

async function fetchConusTafsFromXml(
  prevMeta: { count: number; fetchedAt: number; etag?: string; lastModified?: string },
  nowSec: number
): Promise<ConusTafFetchResult> {
  if (
    prevMeta.count >= 200 &&
    prevMeta.fetchedAt > 0 &&
    nowSec - prevMeta.fetchedAt < TAF_CONUS_REFRESH_INTERVAL_SEC
  ) {
    return { status: 'skipped' };
  }

  const conditionalHeaders: Record<string, string> = {};
  if (prevMeta.etag) conditionalHeaders['If-None-Match'] = prevMeta.etag;
  if (prevMeta.lastModified) conditionalHeaders['If-Modified-Since'] = prevMeta.lastModified;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), 15_000);
  try {
    const res = await fetch(AWC_TAF_XML_URL, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/xml, text/xml;q=0.9, */*;q=0.8',
        ...conditionalHeaders,
      },
      signal: controller.signal,
    });
    if (res.status === 304) {
      return { status: 'not_modified' };
    }
    if (!res.ok && res.status !== 204) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    if (res.status === 204) {
      throw new Error('Empty TAF cache XML response (HTTP 204)');
    }
    const xmlText = await res.text();
    const entries = parseTafCacheXml(xmlText);
    validateTafCacheEntries(entries, prevMeta.count);
    return {
      status: 'updated',
      entries,
      etag: res.headers.get('etag') ?? undefined,
      lastModified: res.headers.get('last-modified') ?? undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function loadStationMeta(
  bucket: R2Bucket,
  prevSnapshot: WeatherSnapshotPayload | null,
  nowSec: number
): Promise<Record<string, StationMeta>> {
  let cached: StationMetaCache | null = null;
  try {
    const obj = await bucket.get(STATION_META_KEY);
    if (obj) {
      const parsed = (await obj.json()) as Partial<StationMetaCache>;
      if (parsed && typeof parsed.meta === 'object' && parsed.meta !== null) {
        cached = {
          updatedAt: isNum(parsed.updatedAt) ? parsed.updatedAt : 0,
          meta: parsed.meta,
        };
      }
    }
  } catch {
    cached = null;
  }

  if (cached && nowSec - cached.updatedAt < STATION_META_TTL_SEC && Object.keys(cached.meta).length > 0) {
    return cached.meta;
  }

  try {
    const res = await fetchUpstream(AWC_STATION_INFO_URL, 'application/json');
    if (res.status !== 204) {
      const meta = parseStationMetaJson(await res.text());
      if (Object.keys(meta).length > 0) {
        await bucket.put(
          STATION_META_KEY,
          JSON.stringify({ updatedAt: nowSec, meta } satisfies StationMetaCache),
          {
            httpMetadata: {
              contentType: 'application/json; charset=utf-8',
              cacheControl: 'private, max-age=3600',
            },
          }
        );
        return meta;
      }
    }
  } catch (err) {
    console.log(
      JSON.stringify({
        level: 'warn',
        event: 'station_meta_refresh_failed',
        error: err instanceof Error ? err.message : String(err),
      })
    );
  }

  if (cached?.meta) return cached.meta;
  const fallbackNames = extractStationNamesFromSnapshot(prevSnapshot);
  const fallbackMeta: Record<string, StationMeta> = {};
  for (const [icao, name] of Object.entries(fallbackNames)) {
    fallbackMeta[icao] = { name };
  }
  return fallbackMeta;
}

async function fetchMetarsFromCsv(
  prevLocalCount: number,
  stationMeta: Readonly<Record<string, StationMeta>>
): Promise<ParsedMetarCsv> {
  const attempt = async (): Promise<ParsedMetarCsv> => {
    const res = await fetchUpstream(AWC_METAR_CSV_URL, 'text/csv, text/plain;q=0.9, */*;q=0.8');
    if (res.status === 204) {
      throw new Error('Empty METAR CSV response (HTTP 204)');
    }
    const csvText = await res.text();
    const parsed = parseMetarCsvAll(csvText, stationMeta);
    validateMetarObservations(parsed.local, prevLocalCount);
    return parsed;
  };

  try {
    return await attempt();
  } catch (firstErr) {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    try {
      return await attempt();
    } catch (secondErr) {
      throw secondErr instanceof Error ? secondErr : firstErr;
    }
  }
}

async function fetchAdvisory(url: string): Promise<{ type: string; features: unknown[] }> {
  const r = await fetchUpstream(url, 'application/json');
  if (r.status === 204) return { type: 'FeatureCollection', features: [] };
  const raw = await r.text();
  const parsed = raw ? (JSON.parse(raw) as unknown) : { type: 'FeatureCollection', features: [] };
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as { type?: unknown }).type !== 'FeatureCollection' ||
    !Array.isArray((parsed as { features?: unknown }).features)
  ) {
    throw new Error('Invalid advisory GeoJSON');
  }
  return parsed as { type: string; features: unknown[] };
}

function getLatestFetchedSec(snapshot: WeatherSnapshotPayload): number {
  let latest = 0;
  for (const key of WEATHER_FEED_KEYS) {
    const f = snapshot[key]?.fetched;
    if (isNum(f) && f > latest) latest = f;
  }
  return latest;
}

async function refreshWeatherSnapshot(env: Env, trigger: string): Promise<RefreshResult> {
  const startedMs = Date.now();
  const nowSec = startedMs / 1000;
  const [prev, prevConusCount, prevTafConusMeta] = await Promise.all([
    readPrevSnapshot(env.WEATHER_BUCKET),
    readPrevConusCount(env.WEATHER_BUCKET),
    readPrevTafConusMeta(env.WEATHER_BUCKET),
  ]);
  const prevMetarCount = Array.isArray(prev?.metar?.data) ? prev.metar.data.length : 0;
  const stationMeta = await loadStationMeta(env.WEATHER_BUCKET, prev, nowSec);

  const prevTfr =
    prev?.tfr?.data &&
    typeof prev.tfr.data === 'object' &&
    (prev.tfr.data as { type?: unknown }).type === 'FeatureCollection'
      ? (prev.tfr.data as FeatureCollectionLike)
      : null;

  const fetchEnrichedTfrs = async (): Promise<FeatureCollectionLike> => {
    const fc = (await fetchAdvisory(FAA_TFR_URL)) as FeatureCollectionLike;
    return enrichTfrFeatureCollection(fc, prevTfr, async (url) => {
      const r = await fetchUpstream(url, 'application/xml, text/xml;q=0.9, */*;q=0.8');
      return await r.text();
    });
  };

  const [metarRes, tafRes, tafConusRes, sigmetRes, airmetRes, tfrRes] = await Promise.allSettled([
    fetchMetarsFromCsv(prevMetarCount, stationMeta),
    fetchUpstream(AWC_TAF_URL, 'text/plain').then(async (r) =>
      (await r.text()).replace(/\r\n/g, '\n').trim()
    ),
    fetchConusTafsFromXml(prevTafConusMeta, nowSec),
    fetchAdvisory(AWC_SIGMET_URL),
    fetchAdvisory(AWC_AIRMET_URL),
    fetchEnrichedTfrs(),
  ]);

  let tafConusCount = prevTafConusMeta.count;
  let tafConusWrote = false;
  let tafConusStatus = 'error';
  if (tafConusRes.status === 'fulfilled') {
    tafConusStatus = tafConusRes.value.status;
    if (tafConusRes.value.status === 'updated') {
      try {
        await env.WEATHER_BUCKET.put(
          CONUS_TAF_OBJECT_KEY,
          JSON.stringify({ fetched: nowSec, data: tafConusRes.value.entries }),
          {
            httpMetadata: {
              contentType: 'application/json; charset=utf-8',
              cacheControl: `public, max-age=${TAF_CONUS_EDGE_CACHE_TTL_SEC}`,
            },
            customMetadata: {
              fetchedAt: String(Math.floor(nowSec)),
              ...(tafConusRes.value.etag ? { upstreamEtag: tafConusRes.value.etag } : {}),
              ...(tafConusRes.value.lastModified
                ? { upstreamLastModified: tafConusRes.value.lastModified }
                : {}),
            },
          }
        );
        tafConusCount = tafConusRes.value.entries.length;
        tafConusWrote = true;
      } catch (err) {
        console.log(
          JSON.stringify({
            level: 'warn',
            event: 'conus_taf_write_skipped',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }
    }
  } else {
    console.log(
      JSON.stringify({
        level: 'warn',
        event: 'conus_taf_refresh_failed',
        error:
          tafConusRes.reason instanceof Error
            ? tafConusRes.reason.message
            : String(tafConusRes.reason),
      })
    );
  }

  let conusCount = prevConusCount;
  let conusWrote = false;
  if (metarRes.status === 'fulfilled') {
    try {
      validateConusMetarObservations(metarRes.value.conus, prevConusCount);
      await env.WEATHER_BUCKET.put(
        CONUS_METAR_OBJECT_KEY,
        JSON.stringify({ fetched: nowSec, data: metarRes.value.conus }),
        {
          httpMetadata: {
            contentType: 'application/json; charset=utf-8',
            cacheControl: `public, max-age=${WEATHER_EDGE_CACHE_TTL_SEC}`,
          },
          customMetadata: {
            fetchedAt: String(Math.floor(nowSec)),
          },
        }
      );
      conusCount = metarRes.value.conus.length;
      conusWrote = true;
    } catch (err) {
      console.log(
        JSON.stringify({
          level: 'warn',
          event: 'conus_metar_write_skipped',
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  const localMetarRes: PromiseSettledResult<MetarObs[]> =
    metarRes.status === 'fulfilled'
      ? { status: 'fulfilled', value: metarRes.value.local }
      : metarRes;

  const merged = mergeWeatherSnapshot(
    prev,
    {
      metar: localMetarRes,
      taf: tafRes,
      sigmet: sigmetRes,
      airmet: airmetRes,
      tfr: tfrRes,
    },
    nowSec
  );

  if (merged.shouldWrite) {
    const body = JSON.stringify(merged.snapshot);
    await env.WEATHER_BUCKET.put(WEATHER_OBJECT_KEY, body, {
      httpMetadata: {
        contentType: 'application/json; charset=utf-8',
        cacheControl: `public, max-age=${WEATHER_EDGE_CACHE_TTL_SEC}`,
      },
      customMetadata: {
        fetchedAt: String(Math.floor(nowSec)),
      },
    });
  }

  const metarCount = Array.isArray(merged.snapshot.metar?.data)
    ? merged.snapshot.metar.data.length
    : 0;
  const durationMs = Date.now() - startedMs;

  const feedSummary: Record<string, string> = {};
  for (const key of WEATHER_FEED_KEYS) {
    const entry = merged.snapshot[key];
    if (entry?.error) {
      feedSummary[key] = merged.fallbacks.includes(key)
        ? `fallback:${entry.error}`
        : `error:${entry.error}`;
    } else {
      feedSummary[key] = 'ok';
    }
  }

  console.log(
    JSON.stringify({
      level: merged.allFailed ? 'error' : merged.fallbacks.length > 0 ? 'warn' : 'info',
      event: 'weather_snapshot_refresh',
      trigger,
      durationMs,
      metarCount,
      prevMetarCount,
      conusCount,
      conusWrote,
      tafConusCount,
      tafConusWrote,
      tafConusStatus,
      wrote: merged.shouldWrite,
      fallbacks: merged.fallbacks,
      feeds: feedSummary,
    })
  );

  return {
    snapshot: merged.snapshot,
    allFailed: merged.allFailed,
    anySuccess: merged.anySuccess,
    fallbacks: merged.fallbacks,
    metarCount,
    durationMs,
    wrote: merged.shouldWrite,
  };
}

async function handleWeather(env: Env): Promise<Response> {
  const obj = await env.WEATHER_BUCKET.get(WEATHER_OBJECT_KEY);
  if (obj) {
    const text = await obj.text();
    let latestFetchedSec = Number(obj.customMetadata?.fetchedAt);
    if (!Number.isFinite(latestFetchedSec) || latestFetchedSec <= 0) {
      try {
        latestFetchedSec = getLatestFetchedSec(JSON.parse(text) as WeatherSnapshotPayload);
      } catch {
        latestFetchedSec = 0;
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const remainingSec =
      latestFetchedSec > 0
        ? Math.max(0, Math.min(WEATHER_EDGE_CACHE_TTL_SEC, WEATHER_CRON_INTERVAL_SEC - (nowSec - Math.floor(latestFetchedSec))))
        : WEATHER_EDGE_CACHE_TTL_SEC;

    return new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${remainingSec}`,
        ...(latestFetchedSec > 0 ? { 'X-Fetched-At': String(Math.floor(latestFetchedSec)) } : {}),
        'X-Source': 'r2',
        ...CORS_HEADERS,
      },
    });
  }

  // Cold-start seed (e.g. first local `wrangler dev` run before cron has fired)
  const result = await refreshWeatherSnapshot(env, 'cold_start');
  return new Response(JSON.stringify(result.snapshot), {
    status: result.allFailed ? 502 : 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': result.allFailed ? 'no-store' : `public, max-age=${WEATHER_EDGE_CACHE_TTL_SEC}`,
      'X-Source': 'refresh',
      ...CORS_HEADERS,
    },
  });
}

function cleanText(value: unknown, uppercase = true): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return uppercase ? trimmed.toUpperCase() : trimmed;
}

function normalizeHeading(deg: number): number {
  const mod = ((deg % 360) + 360) % 360;
  return Math.round(mod * 10) / 10;
}

function parseAdsbPayload(payload: unknown, fetchedMs: number, source: string) {
  const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<
    string,
    unknown
  >;
  const rawNow = obj.now;
  const upstreamNowMs = isNum(rawNow) ? (rawNow > 1e12 ? rawNow : rawNow * 1000) : fetchedMs;
  const rawList = Array.isArray(obj.ac)
    ? obj.ac
    : Array.isArray(obj.aircraft)
      ? obj.aircraft
      : [];

  const byHex = new Map<string, Record<string, unknown>>();
  for (const item of rawList) {
    if (typeof item !== 'object' || item === null) continue;
    const raw = item as Record<string, unknown>;
    const hex = cleanText(raw.hex, false)?.toLowerCase();
    if (!hex || !isNum(raw.lat) || !isNum(raw.lon)) continue;
    if (raw.lat < -90 || raw.lat > 90 || raw.lon < -180 || raw.lon > 180) continue;
    if (raw.lat === 0 && raw.lon === 0) continue;

    const seenPosSec = isNum(raw.seen_pos)
      ? Math.max(0, raw.seen_pos)
      : isNum(raw.seen)
        ? Math.max(0, raw.seen)
        : 0;
    if (seenPosSec > MAX_POS_AGE_SEC) continue;

    const onGround = raw.alt_baro === 'ground';
    const altFt = onGround
      ? null
      : isNum(raw.alt_baro)
        ? Math.round(raw.alt_baro)
        : isNum(raw.alt_geom)
          ? Math.round(raw.alt_geom)
          : null;

    const flight = cleanText(raw.flight);
    const registration = cleanText(raw.r);
    const callsign = flight || registration || hex.toUpperCase();
    const gsKt = isNum(raw.gs) && raw.gs >= 0 ? Math.round(raw.gs * 10) / 10 : null;
    const rawTrack = isNum(raw.track)
      ? raw.track
      : isNum(raw.true_heading)
        ? raw.true_heading
        : isNum(raw.mag_heading)
          ? raw.mag_heading
          : null;
    const vertRateFpm = isNum(raw.baro_rate)
      ? Math.round(raw.baro_rate)
      : isNum(raw.geom_rate)
        ? Math.round(raw.geom_rate)
        : null;

    const parsed = {
      hex,
      callsign,
      registration,
      typeCode: cleanText(raw.t),
      description: cleanText(raw.desc, false),
      lat: raw.lat,
      lon: raw.lon,
      altFt,
      onGround,
      gsKt,
      trackDeg: rawTrack !== null ? normalizeHeading(rawTrack) : null,
      vertRateFpm,
      squawk: cleanText(raw.squawk),
      category: cleanText(raw.category),
      sourceType: cleanText(raw.type, false),
      seenPosSec: Math.round(seenPosSec * 10) / 10,
    };

    const prev = byHex.get(hex);
    if (!prev || parsed.seenPosSec < (prev.seenPosSec as number)) {
      byHex.set(hex, parsed);
    }
  }

  return {
    aircraft: Array.from(byHex.values()),
    fetchedMs,
    upstreamNowMs,
    source,
  };
}

function sourceLabel(url: string): string {
  try {
    const host = new URL(url).hostname;
    return host === 'opendata.adsb.fi' ? 'adsb.fi' : host || 'adsb';
  } catch {
    return 'adsb';
  }
}

async function handleTraffic(env: Env): Promise<Response> {
  const url = env.ADSB_API_URL?.trim() || DEFAULT_ADSB_URL;
  const extraHeaders: Record<string, string> = {};
  if (env.ADSB_API_KEY?.trim()) {
    extraHeaders['X-API-Key'] = env.ADSB_API_KEY.trim();
  }

  const res = await fetchUpstream(url, 'application/json', extraHeaders);
  const payload = await res.json();
  const fetchedMs = Date.now();
  const snapshot = parseAdsbPayload(payload, fetchedMs, sourceLabel(url));

  return new Response(JSON.stringify(snapshot), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${TRAFFIC_CACHE_TTL_SEC}`,
      'X-Fetched-At': String(Math.floor(fetchedMs / 1000)),
      ...CORS_HEADERS,
    },
  });
}

async function handleMetarsConus(env: Env): Promise<Response> {
  const obj = await env.WEATHER_BUCKET.get(CONUS_METAR_OBJECT_KEY);
  if (obj) {
    const text = await obj.text();
    const fetchedAtSec = Number(obj.customMetadata?.fetchedAt);
    const nowSec = Math.floor(Date.now() / 1000);
    const remainingSec =
      Number.isFinite(fetchedAtSec) && fetchedAtSec > 0
        ? Math.max(
            0,
            Math.min(
              WEATHER_EDGE_CACHE_TTL_SEC,
              WEATHER_CRON_INTERVAL_SEC - (nowSec - Math.floor(fetchedAtSec))
            )
          )
        : WEATHER_EDGE_CACHE_TTL_SEC;

    return new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${remainingSec}`,
        ...(Number.isFinite(fetchedAtSec) && fetchedAtSec > 0
          ? { 'X-Fetched-At': String(Math.floor(fetchedAtSec)) }
          : {}),
        'X-Source': 'r2',
        ...CORS_HEADERS,
      },
    });
  }

  await refreshWeatherSnapshot(env, 'cold_start_conus');
  const seeded = await env.WEATHER_BUCKET.get(CONUS_METAR_OBJECT_KEY);
  if (!seeded) {
    return new Response(JSON.stringify({ error: 'CONUS METAR snapshot unavailable' }), {
      status: 502,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...CORS_HEADERS,
      },
    });
  }
  return new Response(await seeded.text(), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${WEATHER_EDGE_CACHE_TTL_SEC}`,
      'X-Source': 'refresh',
      ...CORS_HEADERS,
    },
  });
}

async function handleTafsConus(env: Env, request: Request): Promise<Response> {
  const obj = await env.WEATHER_BUCKET.get(CONUS_TAF_OBJECT_KEY);
  if (obj) {
    const etag = obj.httpEtag;
    const fetchedAtSec = Number(obj.customMetadata?.fetchedAt);
    const nowSec = Math.floor(Date.now() / 1000);
    const remainingSec =
      Number.isFinite(fetchedAtSec) && fetchedAtSec > 0
        ? Math.max(
            0,
            Math.min(
              TAF_CONUS_EDGE_CACHE_TTL_SEC,
              TAF_CONUS_REFRESH_INTERVAL_SEC - (nowSec - Math.floor(fetchedAtSec))
            )
          )
        : TAF_CONUS_EDGE_CACHE_TTL_SEC;

    const baseHeaders: Record<string, string> = {
      'Cache-Control': `public, max-age=${remainingSec}`,
      ...(etag ? { ETag: etag } : {}),
      ...(Number.isFinite(fetchedAtSec) && fetchedAtSec > 0
        ? { 'X-Fetched-At': String(Math.floor(fetchedAtSec)) }
        : {}),
      'X-Source': 'r2',
      ...CORS_HEADERS,
    };

    const ifNoneMatch = request.headers.get('If-None-Match');
    if (etag && ifNoneMatch && ifNoneMatch.split(',').some((t) => t.trim() === etag || t.trim() === '*')) {
      return new Response(null, { status: 304, headers: baseHeaders });
    }

    return new Response(await obj.text(), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...baseHeaders,
      },
    });
  }

  await refreshWeatherSnapshot(env, 'cold_start_tafs_conus');
  const seeded = await env.WEATHER_BUCKET.get(CONUS_TAF_OBJECT_KEY);
  if (!seeded) {
    return new Response(JSON.stringify({ error: 'CONUS TAF snapshot unavailable' }), {
      status: 502,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...CORS_HEADERS,
      },
    });
  }
  return new Response(await seeded.text(), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${TAF_CONUS_EDGE_CACHE_TTL_SEC}`,
      ...(seeded.httpEtag ? { ETag: seeded.httpEtag } : {}),
      'X-Source': 'refresh',
      ...CORS_HEADERS,
    },
  });
}

async function handleAirportsIndex(env: Env, request: Request): Promise<Response> {
  const obj = await env.WEATHER_BUCKET.get(AIRPORTS_INDEX_OBJECT_KEY);
  if (!obj) {
    return new Response(
      JSON.stringify({ error: 'airports-index.json unavailable' }),
      {
        status: 404,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...CORS_HEADERS,
        },
      }
    );
  }

  const etag = obj.httpEtag;
  const baseHeaders: Record<string, string> = {
    'Cache-Control': `public, max-age=${AIRPORTS_INDEX_CACHE_TTL_SEC}`,
    ...(etag ? { ETag: etag } : {}),
    'X-Source': 'r2',
    ...CORS_HEADERS,
  };

  const ifNoneMatch = request.headers.get('If-None-Match');
  if (etag && ifNoneMatch && ifNoneMatch.split(',').some((t) => t.trim() === etag || t.trim() === '*')) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  return new Response(await obj.text(), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...baseHeaders,
    },
  });
}

async function handleMetarDetail(icaoParam: string | null): Promise<Response> {
  if (!isValidIcaoId(icaoParam)) {
    return new Response(JSON.stringify({ error: 'Invalid ICAO station id' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...CORS_HEADERS,
      },
    });
  }

  const icaoId = icaoParam.trim().toUpperCase();
  const res = await fetchUpstream(awcMetarJsonUrl(icaoId, 3), 'application/json');
  const fetched = Date.now() / 1000;
  let data: MetarObs[] = [];
  if (res.status !== 204) {
    const raw = await res.text();
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    data = normalizeAwcMetarJson(parsed);
  }

  return new Response(JSON.stringify({ icaoId, fetched, data }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${METAR_DETAIL_CACHE_TTL_SEC}`,
      'X-Fetched-At': String(Math.floor(fetched)),
      ...CORS_HEADERS,
    },
  });
}

async function handleTafDetail(searchParams: URLSearchParams): Promise<Response> {
  const icaoParam = searchParams.get('id');
  const latParam = searchParams.get('lat');
  const lonParam = searchParams.get('lon');

  const hasId = icaoParam !== null && icaoParam.trim() !== '';
  const hasCoords = latParam !== null && lonParam !== null;

  if (hasId && !isValidIcaoId(icaoParam)) {
    return new Response(JSON.stringify({ error: 'Invalid ICAO station id' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...CORS_HEADERS,
      },
    });
  }

  const lat = hasCoords ? Number(latParam) : NaN;
  const lon = hasCoords ? Number(lonParam) : NaN;
  const validCoords =
    hasCoords &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180;

  if ((hasCoords && !validCoords) || (!hasId && !validCoords)) {
    return new Response(JSON.stringify({ error: 'Invalid ICAO id or coordinates' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...CORS_HEADERS,
      },
    });
  }

  let icaoId = hasId ? icaoParam!.trim().toUpperCase() : '';
  let text = '';
  let distanceNm: number | null = hasId ? 0 : null;
  let isBorrowed = false;

  if (hasId) {
    const res = await fetchUpstream(awcTafUrl(icaoId), 'text/plain');
    text = res.status === 204 ? '' : (await res.text()).replace(/\r\n/g, '\n').trim();
  }

  if (!text && validCoords) {
    const bboxRes = await fetchUpstream(awcTafBboxUrl(lat, lon, 150), 'application/json');
    if (bboxRes.status !== 204) {
      const raw = await bboxRes.text();
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      const nearest = selectNearestAwcTaf(parsed, lat, lon, 150);
      if (nearest) {
        icaoId = nearest.icaoId;
        text = nearest.text;
        distanceNm = nearest.distanceNm;
        isBorrowed = !hasId || nearest.icaoId !== icaoParam!.trim().toUpperCase();
      }
    }
  }

  const fetched = Date.now() / 1000;
  return new Response(JSON.stringify({ icaoId, fetched, text, distanceNm, isBorrowed }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${TAF_DETAIL_CACHE_TTL_SEC}`,
      'X-Fetched-At': String(Math.floor(fetched)),
      ...CORS_HEADERS,
    },
  });
}

async function handleTfrDetail(notamId: string | null): Promise<Response> {
  if (!isValidTfrNotamId(notamId)) {
    return new Response(JSON.stringify({ error: 'Invalid TFR NOTAM id' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...CORS_HEADERS,
      },
    });
  }

  const trimmed = notamId.trim();
  const res = await fetchUpstream(tfrNotamTextUrl(trimmed), 'application/json');
  if (res.status === 204) {
    return new Response(
      JSON.stringify({ notamId: trimmed, text: '', url: tfrWebDetailUrl(trimmed) }),
      {
        status: 404,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...CORS_HEADERS,
        },
      }
    );
  }

  const payload = (await res.json()) as unknown;
  const entry = Array.isArray(payload) ? (payload[0] as Record<string, unknown> | undefined) : undefined;
  const text = typeof entry?.text === 'string' ? entry.text.replace(/\r\n/g, '\n').trim() : '';

  return new Response(
    JSON.stringify({
      notamId: trimmed,
      text,
      url: tfrWebDetailUrl(trimmed),
    }),
    {
      status: text ? 200 : 404,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': text ? `public, max-age=${TFR_TEXT_CACHE_TTL_SEC}` : 'no-store',
        ...CORS_HEADERS,
      },
    }
  );
}

export default {
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(refreshWeatherSnapshot(env, event.cron || 'scheduled'));
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (
      url.pathname !== '/api/weather' &&
      url.pathname !== '/api/metars-conus' &&
      url.pathname !== '/api/tafs-conus' &&
      url.pathname !== '/api/airports-index' &&
      url.pathname !== '/api/metar' &&
      url.pathname !== '/api/taf' &&
      url.pathname !== '/api/traffic' &&
      url.pathname !== '/api/tfr'
    ) {
      return new Response('Not Found', { status: 404, headers: CORS_HEADERS });
    }

    if (
      url.pathname === '/api/weather' ||
      url.pathname === '/api/metars-conus' ||
      url.pathname === '/api/tafs-conus' ||
      url.pathname === '/api/airports-index'
    ) {
      try {
        const response =
          url.pathname === '/api/weather'
            ? await handleWeather(env)
            : url.pathname === '/api/metars-conus'
              ? await handleMetarsConus(env)
              : url.pathname === '/api/tafs-conus'
                ? await handleTafsConus(env, request)
                : await handleAirportsIndex(env, request);
        return request.method === 'HEAD'
          ? new Response(null, { status: response.status, headers: response.headers })
          : response;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return new Response(JSON.stringify({ error: msg }), {
          status: 502,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...CORS_HEADERS,
          },
        });
      }
    }

    if (url.pathname === '/api/metar') {
      const icaoParam = url.searchParams.get('id');
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      const cached = await cache.match(cacheKey);
      if (cached) {
        return request.method === 'HEAD'
          ? new Response(null, { status: cached.status, headers: cached.headers })
          : cached;
      }
      try {
        const response = await handleMetarDetail(icaoParam);
        if (response.ok) {
          ctx.waitUntil(cache.put(cacheKey, response.clone()));
        }
        return request.method === 'HEAD'
          ? new Response(null, { status: response.status, headers: response.headers })
          : response;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return new Response(JSON.stringify({ error: msg }), {
          status: 502,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...CORS_HEADERS,
          },
        });
      }
    }

    if (url.pathname === '/api/taf') {
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      const cached = await cache.match(cacheKey);
      if (cached) {
        return request.method === 'HEAD'
          ? new Response(null, { status: cached.status, headers: cached.headers })
          : cached;
      }
      try {
        const response = await handleTafDetail(url.searchParams);
        if (response.ok) {
          ctx.waitUntil(cache.put(cacheKey, response.clone()));
        }
        return request.method === 'HEAD'
          ? new Response(null, { status: response.status, headers: response.headers })
          : response;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return new Response(JSON.stringify({ error: msg }), {
          status: 502,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...CORS_HEADERS,
          },
        });
      }
    }

    if (url.pathname === '/api/tfr') {
      const notamId = url.searchParams.get('id');
      const cache = (caches as unknown as { default: Cache }).default;
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      const cached = await cache.match(cacheKey);
      if (cached) {
        return request.method === 'HEAD'
          ? new Response(null, { status: cached.status, headers: cached.headers })
          : cached;
      }
      try {
        const response = await handleTfrDetail(notamId);
        if (response.ok) {
          ctx.waitUntil(cache.put(cacheKey, response.clone()));
        }
        return request.method === 'HEAD'
          ? new Response(null, { status: response.status, headers: response.headers })
          : response;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return new Response(JSON.stringify({ error: msg }), {
          status: 502,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...CORS_HEADERS,
          },
        });
      }
    }

    const cache = (caches as unknown as { default: Cache }).default;
    const cacheKey = new Request(url.toString(), { method: 'GET' });
    const cached = await cache.match(cacheKey);
    if (cached) {
      const fetchedAtSec = Number(cached.headers.get('X-Fetched-At'));
      const dateMs = cached.headers.get('Date') ? Date.parse(cached.headers.get('Date')!) : NaN;
      const originSec =
        Number.isFinite(fetchedAtSec) && fetchedAtSec > 0
          ? fetchedAtSec
          : Number.isFinite(dateMs)
            ? Math.floor(dateMs / 1000)
            : Math.floor(Date.now() / 1000);
      const elapsedSec = Math.max(0, Math.floor(Date.now() / 1000) - originSec);
      const remainingSec = Math.max(0, TRAFFIC_CACHE_TTL_SEC - elapsedSec);

      const headers = new Headers(cached.headers);
      headers.set('Cache-Control', `public, max-age=${remainingSec}`);

      return new Response(request.method === 'HEAD' ? null : cached.body, {
        status: cached.status,
        headers,
      });
    }

    try {
      const response = await handleTraffic(env);

      if (response.ok) {
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
      }

      return request.method === 'HEAD'
        ? new Response(null, { status: response.status, headers: response.headers })
        : response;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return new Response(JSON.stringify({ error: msg }), {
        status: 502,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...CORS_HEADERS,
        },
      });
    }
  },
} satisfies ExportedHandler<Env>;
