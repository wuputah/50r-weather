export interface Env {
  ADSB_API_URL?: string;
  ADSB_API_KEY?: string;
}

const USER_AGENT = 'LFC-TV clubhouse display';

const FIELD_LAT = 29.8503;
const FIELD_LON = -97.6724;
const RADAR_METAR_RADIUS_NM = 150;
const PRIMARY_METAR_IDS = ['KHYI', 'KAUS', 'KBAZ'] as const;
const PRIMARY_METAR_SET = new Set<string>(PRIMARY_METAR_IDS);

const METAR_BBOX_MARGIN_NM = RADAR_METAR_RADIUS_NM + 5;
const METAR_LAT_PAD = METAR_BBOX_MARGIN_NM / 60;
const METAR_MAX_LAT_RAD =
  (Math.max(Math.abs(FIELD_LAT - METAR_LAT_PAD), Math.abs(FIELD_LAT + METAR_LAT_PAD)) * Math.PI) /
  180;
const METAR_LON_PAD = METAR_BBOX_MARGIN_NM / (60 * Math.max(0.1, Math.cos(METAR_MAX_LAT_RAD)));
const METAR_MIN_LAT = (FIELD_LAT - METAR_LAT_PAD).toFixed(4);
const METAR_MID_LAT = FIELD_LAT.toFixed(4);
const METAR_MAX_LAT = (FIELD_LAT + METAR_LAT_PAD).toFixed(4);
const METAR_MIN_LON = (FIELD_LON - METAR_LON_PAD).toFixed(4);
const METAR_MAX_LON = (FIELD_LON + METAR_LON_PAD).toFixed(4);

const METAR_SOUTH_URL = `https://aviationweather.gov/api/data/metar?bbox=${METAR_MIN_LAT},${METAR_MIN_LON},${METAR_MID_LAT},${METAR_MAX_LON}&format=json&hours=2`;
const METAR_NORTH_URL = `https://aviationweather.gov/api/data/metar?bbox=${METAR_MID_LAT},${METAR_MIN_LON},${METAR_MAX_LAT},${METAR_MAX_LON}&format=json&hours=2`;
const METAR_PRIMARY_URL = `https://aviationweather.gov/api/data/metar?ids=${PRIMARY_METAR_IDS.join(',')}&format=json&hours=4`;

const AWC_TAF_URL = 'https://aviationweather.gov/api/data/taf?ids=KAUS';
const AWC_SIGMET_URL = 'https://aviationweather.gov/api/data/airsigmet?format=geojson';
const AWC_AIRMET_URL = 'https://aviationweather.gov/api/data/gairmet?format=geojson';
const FAA_TFR_URL =
  'https://tfr.faa.gov/geoserver/TFR/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=TFR:V_TFR_LOC&outputFormat=json';

const DEFAULT_ADSB_URL = `https://opendata.adsb.fi/api/v3/lat/${FIELD_LAT}/lon/${FIELD_LON}/dist/30`;
const MAX_POS_AGE_SEC = 60;
const WEATHER_CACHE_TTL_SEC = 300;
const TRAFFIC_CACHE_TTL_SEC = 10;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function distanceNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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

interface MetarObs {
  icaoId?: string;
  obsTime?: number;
  lat?: number | null;
  lon?: number | null;
  [key: string]: unknown;
}

function mergeMetars(bboxObs: MetarObs[], primaryObs: MetarObs[]): MetarObs[] {
  const dedup = new Map<string, MetarObs>();
  for (const obs of [...primaryObs, ...bboxObs]) {
    if (!obs || typeof obs.icaoId !== 'string' || !isNum(obs.obsTime)) continue;
    const icaoId = obs.icaoId.trim().toUpperCase();
    if (!icaoId) continue;

    const hasCoords = isNum(obs.lat) && isNum(obs.lon);
    if (
      hasCoords &&
      !PRIMARY_METAR_SET.has(icaoId) &&
      distanceNm(FIELD_LAT, FIELD_LON, obs.lat!, obs.lon!) > RADAR_METAR_RADIUS_NM
    ) {
      continue;
    }

    const key = `${icaoId}:${obs.obsTime}`;
    const prev = dedup.get(key);
    if (!prev || (!isNum(prev.lat) && hasCoords)) {
      dedup.set(key, icaoId === obs.icaoId ? obs : { ...obs, icaoId });
    }
  }
  return Array.from(dedup.values());
}

async function handleWeather(): Promise<Response> {
  const nowSec = Date.now() / 1000;

  const fetchJson = async (url: string, requireNonEmpty: boolean) => {
    const r = await fetchUpstream(url, 'application/json');
    if (requireNonEmpty && r.status === 204) {
      throw new Error('Empty METAR response (HTTP 204)');
    }
    const raw = await r.text();
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) throw new Error('Invalid METAR JSON');
    if (requireNonEmpty && parsed.length === 0) {
      throw new Error('Empty METAR response');
    }
    return parsed as MetarObs[];
  };

  const fetchBboxWithRetry = async (url: string) => {
    try {
      return await fetchJson(url, true);
    } catch {
      return await fetchJson(url, true);
    }
  };

  const fetchAdvisory = async (url: string) => {
    const r = await fetchUpstream(url, 'application/json');
    if (r.status === 204) return { type: 'FeatureCollection', features: [] };
    const raw = await r.text();
    return raw ? JSON.parse(raw) : { type: 'FeatureCollection', features: [] };
  };

  const [metarRes, tafRes, sigmetRes, airmetRes, tfrRes] = await Promise.allSettled([
    Promise.all([
      fetchBboxWithRetry(METAR_SOUTH_URL),
      fetchBboxWithRetry(METAR_NORTH_URL),
      fetchJson(METAR_PRIMARY_URL, false).catch(() => [] as MetarObs[]),
    ]).then(([south, north, primary]) => mergeMetars([...south, ...north], primary)),
    fetchUpstream(AWC_TAF_URL, 'text/plain').then(async (r) =>
      (await r.text()).replace(/\r\n/g, '\n').trim()
    ),
    fetchAdvisory(AWC_SIGMET_URL),
    fetchAdvisory(AWC_AIRMET_URL),
    fetchAdvisory(FAA_TFR_URL),
  ]);

  const toEntry = (r: PromiseSettledResult<unknown>) =>
    r.status === 'fulfilled'
      ? { data: r.value, fetched: nowSec }
      : { error: r.reason instanceof Error ? r.reason.message : String(r.reason), fetched: 0 };

  const body = {
    metar: toEntry(metarRes),
    taf: toEntry(tafRes),
    sigmet: toEntry(sigmetRes),
    airmet: toEntry(airmetRes),
    tfr: toEntry(tfrRes),
  };

  const allFailed =
    metarRes.status === 'rejected' &&
    tafRes.status === 'rejected' &&
    sigmetRes.status === 'rejected' &&
    airmetRes.status === 'rejected' &&
    tfrRes.status === 'rejected';

  const noCache = allFailed || metarRes.status === 'rejected';

  return new Response(JSON.stringify(body), {
    status: allFailed ? 502 : 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': noCache ? 'no-store' : `public, max-age=${WEATHER_CACHE_TTL_SEC}`,
      ...(noCache ? {} : { 'X-Fetched-At': String(Math.floor(nowSec)) }),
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

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (url.pathname !== '/api/weather' && url.pathname !== '/api/traffic') {
      return new Response('Not Found', { status: 404, headers: CORS_HEADERS });
    }

    const cache = (caches as unknown as { default: Cache }).default;
    const cacheKey = new Request(url.toString(), { method: 'GET' });
    const cached = await cache.match(cacheKey);
    if (cached) {
      const ttlSec =
        url.pathname === '/api/weather' ? WEATHER_CACHE_TTL_SEC : TRAFFIC_CACHE_TTL_SEC;
      const fetchedAtSec = Number(cached.headers.get('X-Fetched-At'));
      const dateMs = cached.headers.get('Date') ? Date.parse(cached.headers.get('Date')!) : NaN;
      const originSec =
        Number.isFinite(fetchedAtSec) && fetchedAtSec > 0
          ? fetchedAtSec
          : Number.isFinite(dateMs)
            ? Math.floor(dateMs / 1000)
            : Math.floor(Date.now() / 1000);
      const elapsedSec = Math.max(0, Math.floor(Date.now() / 1000) - originSec);
      const remainingSec = Math.max(0, ttlSec - elapsedSec);

      const headers = new Headers(cached.headers);
      headers.set('Cache-Control', `public, max-age=${remainingSec}`);

      return new Response(request.method === 'HEAD' ? null : cached.body, {
        status: cached.status,
        headers,
      });
    }

    try {
      const response =
        url.pathname === '/api/weather' ? await handleWeather() : await handleTraffic(env);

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
};
