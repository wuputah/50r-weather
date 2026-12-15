import {
  FIELD_LAT,
  FIELD_LON,
  LOCAL_TIMEZONE,
  PRIMARY_METAR_PRIORITY,
  RADAR_METAR_RADIUS_NM,
} from '~/config/station';
import { distanceNm } from '~/lib/radarMath';
import type { AdvisoryFeatureCollection, MetarObservation, WeatherCache } from '~/types/weather';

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
const METAR_MIN_LAT = (FIELD_LAT - METAR_BBOX_LAT_PAD).toFixed(4);
const METAR_MID_LAT = FIELD_LAT.toFixed(4);
const METAR_MAX_LAT = (FIELD_LAT + METAR_BBOX_LAT_PAD).toFixed(4);
const METAR_MIN_LON = (FIELD_LON - METAR_BBOX_LON_PAD).toFixed(4);
const METAR_MAX_LON = (FIELD_LON + METAR_BBOX_LON_PAD).toFixed(4);

const METAR_BBOX = [METAR_MIN_LAT, METAR_MIN_LON, METAR_MAX_LAT, METAR_MAX_LON].join(',');
const METAR_SOUTH_BBOX = [METAR_MIN_LAT, METAR_MIN_LON, METAR_MID_LAT, METAR_MAX_LON].join(',');
const METAR_NORTH_BBOX = [METAR_MID_LAT, METAR_MIN_LON, METAR_MAX_LAT, METAR_MAX_LON].join(',');

export const METAR_PRIMARY_HISTORY_URL = `https://aviationweather.gov/api/data/metar?ids=${PRIMARY_METAR_PRIORITY.join(',')}&format=json&hours=4`;

const PRIMARY_METAR_SET = new Set<string>(PRIMARY_METAR_PRIORITY);

export const AVIATION_FEEDS: Record<ServerFeedKey, FeedSpec> = {
  metar: {
    url: `https://aviationweather.gov/api/data/metar?bbox=${METAR_BBOX}&format=json&hours=2`,
    intervalMs: 300_000,
    timeoutMs: 20_000,
  },
  taf: {
    url: 'https://aviationweather.gov/api/data/taf?ids=KAUS',
    intervalMs: 600_000,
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
  started: boolean;
  timers: Map<ServerFeedKey, ReturnType<typeof setTimeout>>;
  abortController: AbortController;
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
    };
  }
  return globalThis.__lfcWeatherRuntime;
}

async function fetchWithTimeout(
  url: string,
  accept: string,
  timeoutMs: number,
  parentSignal: AbortSignal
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
      },
      signal: controller.signal,
    });
    if (!res.ok && res.status !== 204) {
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

export async function fetchServerFeed(
  key: ServerFeedKey,
  spec: FeedSpec,
  signal: AbortSignal
): Promise<unknown> {
  if (key === 'metar') {
    const fetchJson = async (url: string, requireNonEmpty: boolean): Promise<MetarObservation[]> => {
      const r = await fetchWithTimeout(url, 'application/json', spec.timeoutMs, signal);
      if (requireNonEmpty && r.status === 204) {
        throw new Error('Empty METAR response (HTTP 204)');
      }
      const raw = await r.text();
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) {
        throw new Error('Invalid METAR JSON');
      }
      if (requireNonEmpty && parsed.length === 0) {
        throw new Error('Empty METAR response');
      }
      return parsed as MetarObservation[];
    };

    const fetchBboxWithRetry = async (url: string): Promise<MetarObservation[]> => {
      try {
        return await fetchJson(url, true);
      } catch (err) {
        if (signal.aborted) throw err;
        return await fetchJson(url, true);
      }
    };

    const southUrl = `https://aviationweather.gov/api/data/metar?bbox=${METAR_SOUTH_BBOX}&format=json&hours=2`;
    const northUrl = `https://aviationweather.gov/api/data/metar?bbox=${METAR_NORTH_BBOX}&format=json&hours=2`;

    const [southObs, northObs, primaryObs] = await Promise.all([
      fetchBboxWithRetry(southUrl),
      fetchBboxWithRetry(northUrl),
      fetchJson(METAR_PRIMARY_HISTORY_URL, false).catch(() => [] as MetarObservation[]),
    ]);
    return mergeMetarObservations([...southObs, ...northObs], primaryObs);
  }

  const res = await fetchWithTimeout(
    spec.url,
    key === 'taf' ? 'text/plain' : 'application/json',
    spec.timeoutMs,
    signal
  );

  if (key === 'taf') {
    const text = await res.text();
    return text.replace(/\r\n/g, '\n').trim();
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
    const data = await fetchServerFeed(key, spec, rt.abortController.signal);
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

export { LOCAL_TIMEZONE };
