import { ALOFT_PRESSURE_LEVELS, FIELD_LAT, FIELD_LON } from '~/config/station';
import type { AloftData, NwsGridData, RadarMetaData, WeatherCache } from '~/types/weather';

export type ClientFeedKey = 'grid' | 'radar' | 'aloft';
export type ClientWeatherCache = Pick<WeatherCache, ClientFeedKey>;

export interface ClientFeedSpec {
  url: string;
  intervalMs: number;
  timeoutMs: number;
}

const ALOFT_VARS = ['wind_speed', 'wind_direction', 'geopotential_height', 'temperature'] as const;
const ALOFT_HOURLY = ALOFT_PRESSURE_LEVELS.flatMap((h) => ALOFT_VARS.map((v) => `${v}_${h}hPa`)).join(',');

export const CLIENT_FEEDS: Record<ClientFeedKey, ClientFeedSpec> = {
  grid: {
    url: `https://api.weather.gov/points/${FIELD_LAT},${FIELD_LON}`,
    intervalMs: 900_000,
    timeoutMs: 20_000,
  },
  radar: {
    url: 'https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json',
    intervalMs: 300_000,
    timeoutMs: 20_000,
  },
  aloft: {
    url:
      `https://api.open-meteo.com/v1/forecast?latitude=${FIELD_LAT}&longitude=${FIELD_LON}` +
      `&models=gfs_seamless&wind_speed_unit=kn&forecast_hours=3&past_hours=1&hourly=${ALOFT_HOURLY}`,
    intervalMs: 1_800_000,
    timeoutMs: 20_000,
  },
};

export const CLIENT_ERROR_RETRY_MS = 30_000;

async function fetchJsonWithTimeout(
  url: string,
  accept: string,
  timeoutMs: number,
  parentSignal: AbortSignal,
  fetchImpl: typeof fetch
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
  const onParentAbort = () => controller.abort(parentSignal.reason);
  parentSignal.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetchImpl(url, {
      headers: { Accept: accept },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

export async function fetchClientFeed(
  key: 'grid',
  signal: AbortSignal,
  fetchImpl?: typeof fetch
): Promise<NwsGridData>;
export async function fetchClientFeed(
  key: 'radar',
  signal: AbortSignal,
  fetchImpl?: typeof fetch
): Promise<RadarMetaData>;
export async function fetchClientFeed(
  key: 'aloft',
  signal: AbortSignal,
  fetchImpl?: typeof fetch
): Promise<AloftData>;
export async function fetchClientFeed(
  key: ClientFeedKey,
  signal: AbortSignal,
  fetchImpl?: typeof fetch
): Promise<NwsGridData | RadarMetaData | AloftData>;
export async function fetchClientFeed(
  key: ClientFeedKey,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<NwsGridData | RadarMetaData | AloftData> {
  const spec = CLIENT_FEEDS[key];
  const data = await fetchJsonWithTimeout(spec.url, 'application/json', spec.timeoutMs, signal, fetchImpl);

  if (key === 'grid') {
    const gridUrl = (data as { properties?: { forecastGridData?: string } })?.properties?.forecastGridData;
    if (!gridUrl) {
      throw new Error('Missing forecastGridData URL');
    }
    return (await fetchJsonWithTimeout(
      gridUrl,
      'application/geo+json',
      25_000,
      signal,
      fetchImpl
    )) as NwsGridData;
  }

  return data as RadarMetaData | AloftData;
}
