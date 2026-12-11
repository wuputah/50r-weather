import { LOCAL_TIMEZONE } from '~/config/station';
import type { AdvisoryFeatureCollection, WeatherCache } from '~/types/weather';

export type ServerFeedKey = 'metar' | 'taf' | 'sigmet' | 'airmet';

export interface FeedSpec {
  url: string;
  intervalMs: number;
  timeoutMs: number;
}

export const AVIATION_FEEDS: Record<ServerFeedKey, FeedSpec> = {
  metar: {
    url: 'https://aviationweather.gov/api/data/metar?ids=KHYI,KAUS,KBAZ,KEDC,KGTU,KSSF,KSAT,KT20,K3T5,KGYB&format=json&hours=4',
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

async function fetchServerFeed(
  key: ServerFeedKey,
  spec: FeedSpec,
  signal: AbortSignal
): Promise<unknown> {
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
  if ((key === 'airmet' || key === 'sigmet') && res.status === 204) {
    data = { type: 'FeatureCollection', features: [] };
  } else {
    const raw = await res.text();
    data = raw ? JSON.parse(raw) : [];
  }

  if ((key === 'airmet' || key === 'sigmet') && !isAdvisoryFeatureCollection(data)) {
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
  if (rt.started) return;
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
